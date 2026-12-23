import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {AppState, Image, Pressable as RNPressable, StyleSheet, View} from 'react-native';
import {DecodedImage} from './StableImage';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
} from 'react-native-reanimated';
import {Gesture, GestureDetector} from 'react-native-gesture-handler';
import {colors, radius} from '../../../design/tokens';
import type {EditorDesign, Layer} from '../../../domain/types';
import {
  boxSizeOfLayer,
  DRAG_ACTIVATE_DP,
  hitSizeOfLayer,
  hitZIndexOf,
  INTERACTION_PHASE,
  movePatchFromCanvas,
  nearestSameSize,
  nearestSnapWithHysteresis,
  SNAP_ENTER_DP,
  SNAP_RELEASE_DP,
  snapTargetsFor,
  shouldCommitMove,
  transformPatchFromValues,
} from '../../../editor-core/SimpleHit.mjs';

type Patch = Partial<Pick<Layer, 'x' | 'y' | 'scale' | 'rotation' | 'w' | 'h' | 'fontSize'>>;

type Props = {
  design: EditorDesign;
  size: number;
  selectedId: string | null;
  /** light（默认）= 亮屏图层；aod = 息屏图层。 */
  scope?: 'light' | 'aod';
  /** false = 隐藏选中虚线（网页「显示把手」关闭态）。 */
  handles?: boolean;
  /** true = 不画自己的底色。 */
  transparentBase?: boolean;
  onSelect: (id: string | null) => void;
  onChange: (id: string, patch: Patch) => void;
  /** 只挂这一层的热区/选框（其它层不响应）。 */
  onlyLayerId?: string | null;
  /** 第 13 轮：每层实际绘制者埋点（内容与选框命中分离）。 */
  contentProvider?: string;
  /** 选中层的真实引擎切片（透明底整图）；静止时也传入用于隐藏预解码。 */
  dragSpriteUri?: string | null;
  /** FX-2751：切片生成时冻结的几何元数据（渲染时快照，不是当前 layer 属性）。 */
  dragSpriteMeta?: {
    uri: string;
    layerId: string;
    x: number;
    y: number;
    w: number;
    h: number;
    scale: number;
    rotation: number;
    fontSize: number;
    screen?: number;
  } | null;
  /** true = 底图和切片都已解码，允许把切片显示出来（之前保持隐藏，绝不露半张图）。 */
  dragSpriteActive?: boolean;
  /** FX-2751：拖动手势是否允许开始移动画面（false 时框与内容一起冻结，禁止只有复选框跑）。 */
  dragContentReady?: boolean;
  /** FX-2751：选中层上方透明层（保持原遮挡层级），放在选框/把手之下。 */
  dragOverUri?: string | null;
  dragOverActive?: boolean;
  onDragOverDecoded?: (uri: string | null) => void;
  /** 切片 onLoad 后回报当前已解码 URI（父层用来决定底图+切片何时同帧切换）。 */
  onSpriteDecoded?: (uri: string | null) => void;
  /** 松手/改尺寸后新整帧还没上屏：保持当前缩放冻结，等新整帧显示再撤。 */
  settleActive?: boolean;
  /** FX-2658：对齐吸附（边缘/中心 + 同尺寸）；网格本身在画布外叠加层画。 */
  snap?: boolean;
  onDragStart?: (id: string) => void;
  onDragEnd?: (dx: number, dy: number) => void;
  onDragCancel?: () => void;
};

/**
 * 编辑器叠加层（selection-only）。
 *
 * 表盘内容（图形 / 文字 / 图标 / 控件几何 / 字体）一律由统一引擎帧提供，
 * 这里只保留：点选热区、选框、四角把手、缩放 / 旋转 / 位置变换。
 * 拖动/改尺寸期选中层的像素来自引擎真实切片贴图（`dragSpriteUri`），不再自绘。
 */
export function EditorCanvas({
  design,
  size,
  selectedId,
  scope = 'light',
  handles = true,
  transparentBase = false,
  onSelect,
  onChange,
  onlyLayerId = null,
  contentProvider = 'selection-only',
  dragSpriteUri = null,
  dragSpriteMeta = null,
  dragSpriteActive = false,
  dragContentReady = false,
  dragOverUri = null,
  dragOverActive = false,
  onDragOverDecoded,
  onSpriteDecoded,
  settleActive = false,
  snap = false,
  onDragStart,
  onDragEnd,
  onDragCancel,
}: Props) {
  const cb = useRef({onSelect, onChange, onDragStart, onDragEnd, onDragCancel, onSpriteDecoded, onDragOverDecoded});
  cb.current = {onSelect, onChange, onDragStart, onDragEnd, onDragCancel, onSpriteDecoded, onDragOverDecoded};
  const stableDragOverDecoded = useCallback((uri: string | null) => cb.current.onDragOverDecoded?.(uri), []);
  const stableSelect = useCallback((id: string | null) => cb.current.onSelect(id), []);
  const stableChange = useCallback((id: string, patch: Patch) => cb.current.onChange(id, patch), []);
  const stableStart = useCallback((id: string) => cb.current.onDragStart?.(id), []);
  const stableEnd = useCallback((dx: number, dy: number) => cb.current.onDragEnd?.(dx, dy), []);
  const stableCancel = useCallback(() => cb.current.onDragCancel?.(), []);
  const stableSpriteDecoded = useCallback((uri: string | null) => cb.current.onSpriteDecoded?.(uri), []);
  const layers = scope === 'aod' ? design.aod.layers : design.layers;
  /* FX-2664：触摸层级 —— 小面积元素在前（zIndex 高），大面积底/时间长盒在后；
     点哪儿就先由落在手指下的最小元素接住，同面积再按图层层次。 */
  const layerZ = useMemo<Record<string, number>>(
    () => hitZIndexOf(layers, (layer: Layer) => (
      layer.imageLayer === 'background' || layer.kind === 'bgImage' ? 0
        : layer.imageLayer === 'foreground' ? 2 : 1
    )) as Record<string, number>,
    [layers],
  );
  /* FX-2658：把可见图层换算成画布 px 盒子，供拖动/改尺寸吸附（边缘/中心 + 同尺寸）。
     不按 selectedId 过滤（选择变化不能让 gestures 重建中断正在拖的手势）；在 worklet 里按当前层 id 排除自己。 */
  const snapInfo = useMemo(() => {
    const boxes: Array<{id: string; cx: number; cy: number; w: number; h: number}> = [];
    for (const item of layers) {
      if (!item || item.visible === false) continue;
      /* 第一轮重构：吸附目标用引擎真实设计盒（不是触摸热区估算），与选框/提交同口径。 */
      const box = boxSizeOfLayer(item);
      const w = Math.max(1, box.w * size);
      const h = Math.max(1, box.h * size);
      const rawX = Number(item.x);
      const rawY = Number(item.y);
      boxes.push({
        id: String(item.id || ''),
        cx: (Number.isFinite(rawX) ? Math.min(1, Math.max(0, rawX)) : 0.5) * size,
        cy: (Number.isFinite(rawY) ? Math.min(1, Math.max(0, rawY)) : 0.5) * size,
        w,
        h,
      });
    }
    return {size, boxes};
  }, [layers, size]);
  /* 稳定的 shared 引用：编辑某层时不换 snapInfo 对象身份，避免全部图层的手势/组件每帧重建。 */
  const snapInfoShared = useSharedValue(snapInfo);
  snapInfoShared.value = snapInfo;

  return (
    <View style={{width: size, height: size}}>
      <View
        style={[
          StyleSheet.absoluteFillObject,
          styles.base,
          {borderRadius: size / 2},
          transparentBase && styles.baseTransparent,
        ]}
      />
      {/* 空白处取消选择必须用原生 Pressable：带按压缩放的 Pressable 会让整个画布莫名缩一下。 */}
      <RNPressable
        onPress={() => stableSelect(null)}
        accessibilityLabel="取消选择"
        style={[StyleSheet.absoluteFillObject, styles.deselect]}
      />
      {layers
        .slice()
        .filter(layer => !onlyLayerId || layer.id === onlyLayerId)
        .map((layer, index) => ({layer, index, z: layerZ[String(layer.id || '')] ?? 20}))
        /* FX-2664：大面积透明热区先挂（在下）、小元素热区后挂（在上），手指点小图标/小数字时
           不会再被大透明框接走；zIndex 同时给选框/把手让到最上层。 */
        .sort((a, b) => (a.z !== b.z ? a.z - b.z : a.index - b.index))
        .map(({layer, z}) => (
          <MemoLayer
            key={`${scope}:${layer.id}`}
            layer={layer}
            size={size}
            zIndex={z}
            selected={selectedId === layer.id}
            handles={handles}
            contentProvider={contentProvider}
            dragSpriteUri={selectedId === layer.id ? dragSpriteUri : null}
            dragSpriteMeta={selectedId === layer.id ? dragSpriteMeta : null}
            dragSpriteActive={selectedId === layer.id ? dragSpriteActive : false}
            dragContentReady={selectedId === layer.id ? dragContentReady : false}
            settleActive={selectedId === layer.id ? settleActive : false}
            snap={snap}
            snapInfo={snapInfoShared}
            onSpriteDecoded={stableSpriteDecoded}
            onSelect={stableSelect}
            onChange={stableChange}
            onDragStart={stableStart}
            onDragEnd={stableEnd}
            onDragCancel={stableCancel}
          />
        ))}
      {/* FX-2751：上层透明图位于活动切片之上、选框/把手之下（99999 < frame 的 100000）。 */}
      <DecodedImage
        uri={dragOverUri}
        active={dragOverActive && Boolean(dragOverUri)}
        style={[StyleSheet.absoluteFillObject, styles.dragOver]}
        resizeMode="contain"
        accessibilityLabel={dragOverActive && dragOverUri ? 'canvas-drag-over' : undefined}
        onDecoded={stableDragOverDecoded}
      />
    </View>
  );
}

type ResizeFreeze = {
  boxW: number;
  boxH: number;
  kx: number;
  ky: number;
  nx: number;
  ny: number;
};

type SnapInfo = {size: number; boxes: Array<{id: string; cx: number; cy: number; w: number; h: number}>};

/** 手势 worklet 的 catch 统一回到 JS 线程记录，不静默吞异常（FX-2680 崩溃防线 + 第一轮收口）。 */
function reportGestureError(message: string) {
  if (typeof console !== 'undefined' && typeof console.warn === 'function') {
    console.warn('[EditorCanvas] gesture callback failed:', message);
  }
}

/**
 * FX-2691：选框四角把手跟着选框的 transform 缩放时，抵消父层 scale，保持 12px 圆形不忽大忽小。
 * 只做 transform，不读写 layout（width/height/left/top），避免每帧触发原生 layout。
 */
function ResizeHandle({
  gesture,
  positionStyle,
  boxLayer,
  liveW,
  liveH,
  liveFont,
  scale,
}: {
  gesture: any;
  positionStyle: any;
  boxLayer: boolean;
  liveW: {value: number};
  liveH: {value: number};
  liveFont: {value: number};
  scale: {value: number};
}) {
  const counterScale = useAnimatedStyle(() => {
    const kx = boxLayer ? liveW.value : liveFont.value;
    const ky = boxLayer ? liveH.value : liveFont.value;
    const sx = Math.max(0.05, Math.abs(kx * scale.value));
    const sy = Math.max(0.05, Math.abs(ky * scale.value));
    return {transform: [{scaleX: 1 / sx}, {scaleY: 1 / sy}]};
  });
  /* FX-2706：视觉小圆点仍是 12px，但外层触摸区扩大到 44×44（以角点为中心），
     并保留反向缩放，手指更容易点中四角把手。 */
  return (
    <GestureDetector gesture={gesture}>
      <Animated.View style={[styles.handleTouch, positionStyle, counterScale]}>
        <View style={styles.handle} />
      </Animated.View>
    </GestureDetector>
  );
}

function DraggableLayer({
  layer,
  size,
  zIndex = 20,
  selected,
  contentProvider = 'selection-only',
  dragSpriteUri = null,
  dragSpriteMeta = null,
  dragSpriteActive = false,
  dragContentReady = false,
  settleActive = false,
  snap = false,
  snapInfo,
  onSpriteDecoded,
  onSelect,
  onChange,
  onDragStart,
  onDragEnd,
  onDragCancel,
  handles = true,
}: {
  layer: Layer;
  size: number;
  zIndex?: number;
  selected: boolean;
  handles?: boolean;
  contentProvider?: string;
  dragSpriteUri?: string | null;
  dragSpriteMeta?: Props['dragSpriteMeta'];
  dragSpriteActive?: boolean;
  dragContentReady?: boolean;
  settleActive?: boolean;
  snap?: boolean;
  snapInfo: {value: SnapInfo};
  onSpriteDecoded?: (uri: string | null) => void;
  onSelect: (id: string | null) => void;
  onChange: (id: string, patch: Patch) => void;
  onDragStart: (id: string) => void;
  onDragEnd: (dx: number, dy: number) => void;
  onDragCancel: () => void;
}) {
  const initialX = (Number.isFinite(Number(layer.x)) ? Math.min(1, Math.max(0, Number(layer.x))) : 0.5) * size;
  const initialY = (Number.isFinite(Number(layer.y)) ? Math.min(1, Math.max(0, Number(layer.y))) : 0.5) * size;
  const x = useSharedValue(initialX);
  const y = useSharedValue(initialY);
  const scale = useSharedValue(Number.isFinite(Number(layer.scale)) ? Number(layer.scale) : 1);
  const rotation = useSharedValue(Number.isFinite(Number(layer.rotation)) ? Number(layer.rotation) : 0);
  const dragging = useSharedValue(false);
  const startX = useSharedValue(initialX);
  const startY = useSharedValue(initialY);
  const startScale = useSharedValue(1);
  const startRotation = useSharedValue(0);
  /* 第一轮重构（2026-12-23）：选框/拖动/缩放/吸附/提交共用引擎真实设计盒；
     估算命中尺寸只用于扩大触摸热区（hitSlop）与点选层级排序。 */
  const box = boxSizeOfLayer(layer);
  const normW = box.w;
  const normH = box.h;
  const touchBox = hitSizeOfLayer(layer);
  const hitSlopX = Math.max(0, (touchBox.w - normW) * size / 2);
  const hitSlopY = Math.max(0, (touchBox.h - normH) * size / 2);
  const boxLayer = layer.kind === 'image' || layer.kind === 'bgImage' || layer.kind === 'shape' || layer.iconOnly === true;
  const boxW = normW * size;
  const boxH = normH * size;
  const startW = useSharedValue(normW);
  const startH = useSharedValue(normH);
  const startFont = useSharedValue(layer.fontSize);
  const startBoxW = useSharedValue(boxW);
  const startBoxH = useSharedValue(boxH);
  const liveW = useSharedValue(1);
  const liveH = useSharedValue(1);
  const liveFont = useSharedValue(1);
  /* FX-2657：四角把手改尺寸时选框绕中心缩放会歪；按「拖哪个角就钉住对角」记中心偏移，
     拖完后选框和元素本体落在同一处（不再出现放手后框和数字对不上）。 */
  const liveShiftX = useSharedValue(0);
  const liveShiftY = useSharedValue(0);
  /* FX-2657：底图+真实切片没解码完之前，选框先别跑出去（否则只剩框在动、数字还在原位闪一下）。 */
  const sliceReady = useSharedValue(dragContentReady ? 1 : 0);
  const dragRawX = useSharedValue(0);
  const dragRawY = useSharedValue(0);
  const dragOriginTx = useSharedValue(0);
  const dragOriginTy = useSharedValue(0);
  const resizeRawX = useSharedValue(0);
  const resizeRawY = useSharedValue(0);
  const resizeSx = useSharedValue(1);
  const resizeSy = useSharedValue(1);
  /* 0 = idle；1 = 拖动；2 = 改尺寸；3 = 双指缩放；4 = 旋转（切片晚到兜底按当前手势补）。 */
  const gestureMode = useSharedValue(0);
  /* 互斥所有权：同一时刻只让一个手势驱动会话（单指拖/双指缩放/旋转/四角把手互不打架）。 */
  const gestureOwner = useSharedValue(0);
  /* 显式生命周期状态：IDLE / PRESSED / SELECTED / DRAGGING / RESIZING / TRANSFORMING / SETTLING / CANCELLED。 */
  const phase = useSharedValue<number>(INTERACTION_PHASE.IDLE);
  /* 双指缩放/旋转可能同时进行：谁先松手先别结束拖动会话，等另一个也松手再一次性提交。 */
  const pinchActive = useSharedValue(0);
  const rotateActive = useSharedValue(0);
  /* FX-2706：手势已经开始更新 x/y 或 liveW/H（不再等切片就绪才动框）。 */
  const gestureLive = useSharedValue(0);
  /* FX-2658：位置吸附参考线（画布 px；-1 = 不显示）+ 每轴目标锁定（滞回）。 */
  const guideV = useSharedValue(-1);
  const guideH = useSharedValue(-1);
  const snapLockVLine = useSharedValue(-1);
  const snapLockVEdge = useSharedValue(-1);
  const snapLockHLine = useSharedValue(-1);
  const snapLockHEdge = useSharedValue(-1);

  /* 撤销/重做、外部布局修正、切步骤后 layer props 会变；只在没有活动手势时同步回 shared value，
     防止 React props 更新在手势进行中覆盖当前坐标/缩放/角度。 */
  useEffect(() => {
    if (gestureOwner.value !== 0 || dragging.value) return;
    const nx = Number(layer.x);
    const ny = Number(layer.y);
    x.value = (Number.isFinite(nx) ? Math.min(1, Math.max(0, nx)) : 0.5) * size;
    y.value = (Number.isFinite(ny) ? Math.min(1, Math.max(0, ny)) : 0.5) * size;
    const ns = Number(layer.scale);
    const nr = Number(layer.rotation);
    scale.value = Number.isFinite(ns) ? ns : 1;
    rotation.value = Number.isFinite(nr) ? nr : 0;
  }, [layer.x, layer.y, layer.scale, layer.rotation, size, x, y, scale, rotation, gestureOwner, dragging]);

  /* 切后台/锁屏：若系统未及时回调 onFinalize，也立即清除参考线/锁定并恢复手势起点，
     同时通知父层退出拖动会话；不写设计稿、不产生历史。 */
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state !== 'background' && state !== 'inactive') return;
      if (gestureOwner.value === 0 && !dragging.value) return;
      gestureOwner.value = 0;
      dragging.value = false;
      gestureMode.value = 0;
      phase.value = INTERACTION_PHASE.CANCELLED;
      guideV.value = -1;
      guideH.value = -1;
      snapLockVLine.value = -1;
      snapLockVEdge.value = -1;
      snapLockHLine.value = -1;
      snapLockHEdge.value = -1;
      x.value = startX.value;
      y.value = startY.value;
      scale.value = startScale.value;
      rotation.value = startRotation.value;
      liveW.value = 1;
      liveH.value = 1;
      liveFont.value = 1;
      liveShiftX.value = 0;
      liveShiftY.value = 0;
      dragRawX.value = 0;
      dragRawY.value = 0;
      onDragCancel();
    });
    return () => sub.remove();
  }, [
    gestureOwner, dragging, gestureMode, phase, guideV, guideH,
    snapLockVLine, snapLockVEdge, snapLockHLine, snapLockHEdge,
    x, y, startX, startY, scale, startScale, rotation, startRotation,
    liveW, liveH, liveFont, liveShiftX, liveShiftY, dragRawX, dragRawY, onDragCancel,
  ]);
  const [decodedSpriteUri, setDecodedSpriteUri] = useState<string | null>(null);
  /* 切片是哪一份几何渲染出来的：拖完 commit 后 layer.x/w 会变，但旧切片还是按旧几何画，
     必须继续用切片自己的原点定位，否则松手到新整帧回来之间内容会错位/消失。 */
  const validatedSpriteMeta = dragSpriteMeta
    && dragSpriteUri
    && dragSpriteMeta.uri === dragSpriteUri
    && dragSpriteMeta.layerId === layer.id
    ? dragSpriteMeta
    : null;
  /* FX-2751：切片几何只认生成时冻结的元数据，绝不用「图片晚到时的当前 layer 属性」补造旧切片位置；
     没有合法元数据就完全不显示切片，保持完整引擎帧，避免文字跑位/切片错位。 */
  const origin = validatedSpriteMeta ?? {
    uri: dragSpriteUri || '',
    layerId: layer.id,
    x: layer.x,
    y: layer.y,
    w: normW,
    h: normH,
    scale: layer.scale,
    rotation: layer.rotation,
    fontSize: layer.fontSize,
    screen: size,
  };
  /* 改尺寸松手后的「冻结」：新整帧上屏前，继续用旧盒子×最终缩放绘制（=新尺寸），
     避免松手瞬间先缩回旧尺寸再跳到新尺寸。 */
  const [resizeFreeze, setResizeFreeze] = useState<ResizeFreeze | null>(null);
  const sawSettleRef = useRef(false);
  const renderBoxW = resizeFreeze ? resizeFreeze.boxW : boxW;
  const renderBoxH = resizeFreeze ? resizeFreeze.boxH : boxH;

  const resetLiveResize = useCallback(() => {
    liveW.value = 1;
    liveH.value = 1;
    liveFont.value = 1;
    liveShiftX.value = 0;
    liveShiftY.value = 0;
  }, [liveW, liveH, liveFont, liveShiftX, liveShiftY]);

  useEffect(() => {
    const wasReady = sliceReady.value > 0;
    sliceReady.value = dragContentReady ? 1 : 0;
    if (!dragContentReady && !wasReady) return;
    if (dragContentReady && !wasReady) {
      /* FX-2751：切片就绪前手势画面保持冻结（禁止仅选框移动）；就绪后一次性追上已累计位移。 */
      if (gestureLive.value === 0) {
        if (gestureMode.value === 1) {
          x.value = Math.min(size, Math.max(0, startX.value + dragRawX.value));
          y.value = Math.min(size, Math.max(0, startY.value + dragRawY.value));
          gestureLive.value = 1;
        } else if (gestureMode.value === 2) {
        const tx = resizeRawX.value * resizeSx.value;
        const ty = resizeRawY.value * resizeSy.value;
        if (boxLayer) {
          liveW.value = Math.max(0.15, 1 + tx / size / Math.max(0.05, startW.value));
          liveH.value = Math.max(0.15, 1 + ty / size / Math.max(0.05, startH.value));
          liveShiftX.value = resizeSx.value * (startBoxW.value / 2) * (liveW.value - 1);
          liveShiftY.value = resizeSy.value * (startBoxH.value / 2) * (liveH.value - 1);
        } else {
          const hx = 1 + tx / 2 / Math.max(8, startFont.value);
          const hy = 1 + ty / 2 / Math.max(8, startFont.value);
          const k = Math.max(0.4, Math.abs(ty) > Math.abs(tx) ? hy : hx);
          liveFont.value = k;
          liveShiftX.value = resizeSx.value * (startBoxW.value / 2) * (k - 1);
          liveShiftY.value = resizeSy.value * (startBoxH.value / 2) * (k - 1);
        }
          gestureLive.value = 1;
      }
      }
    }
  }, [dragContentReady, sliceReady, gestureMode, x, y, startX, startY, dragRawX, dragRawY,
    resizeRawX, resizeRawY, resizeSx, resizeSy, liveW, liveH, liveFont, liveShiftX, liveShiftY,
    startBoxW, startBoxH, startW, startH, startFont, size, boxLayer, gestureLive]);

  /* 冻结期间：等 layer 新坐标同步回来，把中心偏移归零（此时 layer.x/y 已经是新中心）。 */
  useEffect(() => {
    if (!resizeFreeze) return;
    if (Math.abs(layer.x - resizeFreeze.nx) < 1e-4 && Math.abs(layer.y - resizeFreeze.ny) < 1e-4) {
      liveShiftX.value = 0;
      liveShiftY.value = 0;
    }
  }, [resizeFreeze, layer.x, layer.y, liveShiftX, liveShiftY]);

  /* 归一化后的冻结盒已与目标尺寸等大、live 也都是 1：留在原位保持画面稳定；
     只有外部又改了尺寸（滑杆等）时才撤掉，让新尺寸立即生效。 */
  useEffect(() => {
    if (!resizeFreeze) return;
    if (Math.abs(resizeFreeze.kx - 1) > 1e-4 || Math.abs(resizeFreeze.ky - 1) > 1e-4) return;
    if (Math.abs(boxW - resizeFreeze.boxW) >= 0.75 || Math.abs(boxH - resizeFreeze.boxH) >= 0.75) {
      setResizeFreeze(null);
    }
  }, [resizeFreeze, boxW, boxH]);

  /* 冻结结束：父层新整帧真正上屏（settleActive true→false）才撤；没有父层 settle 的场景兜底超时。 */
  useEffect(() => {
    if (!resizeFreeze) return;
    const settleFreeze = () => {
      const f = resizeFreeze;
      if (Math.abs(f.kx - 1) > 1e-4 || Math.abs(f.ky - 1) > 1e-4) {
        setResizeFreeze({...f, boxW: f.boxW * f.kx, boxH: f.boxH * f.ky, kx: 1, ky: 1});
      }
      /* 与上面 state 更新同一时刻归 1：此刻冻结盒已是目标尺寸，不再叠一次 live 缩放。 */
      liveW.value = 1;
      liveH.value = 1;
      liveFont.value = 1;
      if (Math.abs(layer.x - f.nx) < 1e-4 && Math.abs(layer.y - f.ny) < 1e-4) {
        liveShiftX.value = 0;
        liveShiftY.value = 0;
      }
    };
    if (settleActive) {
      sawSettleRef.current = true;
      return;
    }
    if (sawSettleRef.current) {
      sawSettleRef.current = false;
      settleFreeze();
      return;
    }
    const timer = setTimeout(() => {
      if (sawSettleRef.current) return;
      settleFreeze();
    }, 600);
    return () => clearTimeout(timer);
  }, [settleActive, resizeFreeze, boxW, boxH, layer.x, layer.y, liveW, liveH, liveFont, liveShiftX, liveShiftY]);

  const layerId = layer.id;
  const layerLocked = Boolean(layer.locked);
  /* 普通平移提交：只写 x/y，绝不携带 scale/rotation/w/h/fontSize，也不做强制居中。 */
  const commitPosition = useCallback(() => {
    onChange(layerId, movePatchFromCanvas(x.value, y.value, size) as Patch);
  }, [layerId, size, x, y, onChange]);

  /* 主动缩放/旋转提交：只写 scale/rotation（若双指接管前单指已移动，则连同当前位置一次提交）。 */
  const commitTransform = useCallback(() => {
    const patch = transformPatchFromValues(scale.value, rotation.value) as Patch;
    const movedPx = Math.max(Math.abs(x.value - startX.value), Math.abs(y.value - startY.value));
    if (movedPx >= 0.5) {
      Object.assign(patch, movePatchFromCanvas(x.value, y.value, size));
    }
    onChange(layerId, patch);
  }, [layerId, size, x, y, scale, rotation, startX, startY, onChange]);

  const finishResize = useCallback((patch: Patch, info: ResizeFreeze) => {
    sawSettleRef.current = false;
    setResizeFreeze(info);
    onDragEnd(0, 0);
    onChange(layerId, patch);
  }, [layerId, onChange, onDragEnd]);

  const beginTransform = useCallback(() => {
    sawSettleRef.current = false;
    setResizeFreeze(null);
    resetLiveResize();
  }, [resetLiveResize]);

const gestures = useMemo(() => {
    const withSlop = (g: any) => (hitSlopX > 0 || hitSlopY > 0
      ? g.hitSlop({left: hitSlopX, right: hitSlopX, top: hitSlopY, bottom: hitSlopY})
      : g);
    const resize = (sx: 1 | -1, sy: 1 | -1) =>
      withSlop(Gesture.Pan()
        /* 用户明确拖四角把手：按住即动，不等系统 touchSlop。 */
        .minDistance(1)
        .onStart(() => {
          try {
          if (layerLocked || gestureOwner.value !== 0) return;
          dragging.value = true;
          gestureMode.value = 2;
          gestureOwner.value = 2;
          phase.value = INTERACTION_PHASE.RESIZING;
          gestureLive.value = 0;
          guideV.value = -1;
          guideH.value = -1;
          snapLockVLine.value = -1;
          snapLockVEdge.value = -1;
          snapLockHLine.value = -1;
          snapLockHEdge.value = -1;
          resizeSx.value = sx;
          resizeSy.value = sy;
          startX.value = x.value;
          startY.value = y.value;
          startScale.value = scale.value;
          startRotation.value = rotation.value;
          startW.value = normW;
          startH.value = normH;
          startFont.value = layer.fontSize;
          startBoxW.value = boxW;
          startBoxH.value = boxH;
          liveW.value = 1;
          liveH.value = 1;
          liveFont.value = 1;
          liveShiftX.value = 0;
          liveShiftY.value = 0;
          resizeRawX.value = 0;
          resizeRawY.value = 0;
          runOnJS(beginTransform)();
          runOnJS(onDragStart)(layerId);
        } catch (err) {
            runOnJS(reportGestureError)(String(err));
          }})
        .onUpdate(e => {
          try {
          if (gestureOwner.value !== 2) return;
          resizeRawX.value = e.translationX;
          resizeRawY.value = e.translationY;
          /* FX-2751：切片未就绪时不缩放选框；就绪后从手势起点一次性补上。 */
          if (sliceReady.value === 0) return;
          gestureLive.value = 1;
          let vLine = -1;
          let hLine = -1;
          if (boxLayer) {
            liveW.value = Math.max(0.15, 1 + (e.translationX * sx) / size / Math.max(0.05, startW.value));
            liveH.value = Math.max(0.15, 1 + (e.translationY * sy) / size / Math.max(0.05, startH.value));
            if (snap) {
              /* 只有用户主动拖四角缩放才做同尺寸/边缘辅助；普通平移完全不调用这里。 */
              const sizeTh = Math.max(SNAP_ENTER_DP, 6);
              const targets = snapTargetsFor(snapInfo.value.boxes, layerId, size);
              const rawW = startBoxW.value * liveW.value;
              const rawH = startBoxH.value * liveH.value;
              const sameW = nearestSameSize(rawW, targets.widths, sizeTh);
              const sameH = nearestSameSize(rawH, targets.heights, sizeTh);
              if (sameW > 0) {
                liveW.value = Math.max(0.15, sameW / Math.max(1, startBoxW.value));
                vLine = sx > 0 ? x.value - startBoxW.value / 2 + sameW : x.value + startBoxW.value / 2 - sameW;
                snapLockVLine.value = -1;
                snapLockVEdge.value = -1;
              } else {
                const edgeX = x.value + sx * startBoxW.value * (liveW.value - 0.5);
                const hitX = nearestSnapWithHysteresis(
                  edgeX, 0, targets.vLines, snapLockVLine.value, snapLockVEdge.value,
                  SNAP_ENTER_DP, SNAP_RELEASE_DP,
                );
                if (hitX.line >= 0) {
                  liveW.value = Math.max(0.15, ((edgeX + hitX.delta - x.value) * sx) / Math.max(1, startBoxW.value) + 0.5);
                  vLine = hitX.line;
                  snapLockVLine.value = hitX.line;
                  snapLockVEdge.value = hitX.edge;
                } else {
                  snapLockVLine.value = -1;
                  snapLockVEdge.value = -1;
                }
              }
              if (sameH > 0) {
                liveH.value = Math.max(0.15, sameH / Math.max(1, startBoxH.value));
                hLine = sy > 0 ? y.value - startBoxH.value / 2 + sameH : y.value + startBoxH.value / 2 - sameH;
                snapLockHLine.value = -1;
                snapLockHEdge.value = -1;
              } else {
                const edgeY = y.value + sy * startBoxH.value * (liveH.value - 0.5);
                const hitY = nearestSnapWithHysteresis(
                  edgeY, 0, targets.hLines, snapLockHLine.value, snapLockHEdge.value,
                  SNAP_ENTER_DP, SNAP_RELEASE_DP,
                );
                if (hitY.line >= 0) {
                  liveH.value = Math.max(0.15, ((edgeY + hitY.delta - y.value) * sy) / Math.max(1, startBoxH.value) + 0.5);
                  hLine = hitY.line;
                  snapLockHLine.value = hitY.line;
                  snapLockHEdge.value = hitY.edge;
                } else {
                  snapLockHLine.value = -1;
                  snapLockHEdge.value = -1;
                }
              }
            }
            liveShiftX.value = sx * (startBoxW.value / 2) * (liveW.value - 1);
            liveShiftY.value = sy * (startBoxH.value / 2) * (liveH.value - 1);
          } else {
            liveFont.value = Math.max(0.4, 1 + (e.translationX * sx) / 2 / Math.max(8, startFont.value));
            if (Math.abs(e.translationY * sy) > Math.abs(e.translationX * sx)) {
              liveFont.value = Math.max(0.4, 1 + (e.translationY * sy) / 2 / Math.max(8, startFont.value));
            }
            if (snap) {
              const sizeTh = Math.max(SNAP_ENTER_DP, 6);
              const targets = snapTargetsFor(snapInfo.value.boxes, layerId, size);
              const rawW = startBoxW.value * liveFont.value;
              const rawH = startBoxH.value * liveFont.value;
              const sameW = nearestSameSize(rawW, targets.widths, sizeTh);
              const sameH = nearestSameSize(rawH, targets.heights, sizeTh);
              const dW = sameW > 0 ? Math.abs(sameW - rawW) : sizeTh + 1;
              const dH = sameH > 0 ? Math.abs(sameH - rawH) : sizeTh + 1;
              if (sameW > 0 && dW <= dH) {
                liveFont.value = Math.max(0.4, sameW / Math.max(1, startBoxW.value));
                vLine = sx > 0 ? x.value - startBoxW.value / 2 + sameW : x.value + startBoxW.value / 2 - sameW;
                snapLockVLine.value = -1;
                snapLockVEdge.value = -1;
              } else if (sameH > 0) {
                liveFont.value = Math.max(0.4, sameH / Math.max(1, startBoxH.value));
                hLine = sy > 0 ? y.value - startBoxH.value / 2 + sameH : y.value + startBoxH.value / 2 - sameH;
                snapLockHLine.value = -1;
                snapLockHEdge.value = -1;
              } else if (Math.abs(e.translationX) * 2 >= Math.abs(e.translationY)) {
                const edgeX = x.value + sx * startBoxW.value * (liveFont.value - 0.5);
                const hitX = nearestSnapWithHysteresis(
                  edgeX, 0, targets.vLines, snapLockVLine.value, snapLockVEdge.value,
                  SNAP_ENTER_DP, SNAP_RELEASE_DP,
                );
                if (hitX.line >= 0) {
                  liveFont.value = Math.max(0.4, ((edgeX + hitX.delta - x.value) * sx) / Math.max(1, startBoxW.value) + 0.5);
                  vLine = hitX.line;
                  snapLockVLine.value = hitX.line;
                  snapLockVEdge.value = hitX.edge;
                } else {
                  snapLockVLine.value = -1;
                  snapLockVEdge.value = -1;
                }
              } else {
                const edgeY = y.value + sy * startBoxH.value * (liveFont.value - 0.5);
                const hitY = nearestSnapWithHysteresis(
                  edgeY, 0, targets.hLines, snapLockHLine.value, snapLockHEdge.value,
                  SNAP_ENTER_DP, SNAP_RELEASE_DP,
                );
                if (hitY.line >= 0) {
                  liveFont.value = Math.max(0.4, ((edgeY + hitY.delta - y.value) * sy) / Math.max(1, startBoxH.value) + 0.5);
                  hLine = hitY.line;
                  snapLockHLine.value = hitY.line;
                  snapLockHEdge.value = hitY.edge;
                } else {
                  snapLockHLine.value = -1;
                  snapLockHEdge.value = -1;
                }
              }
            }
            liveShiftX.value = sx * (startBoxW.value / 2) * (liveFont.value - 1);
            liveShiftY.value = sy * (startBoxH.value / 2) * (liveFont.value - 1);
          }
          guideV.value = vLine;
          guideH.value = hLine;
        } catch (err) {
            runOnJS(reportGestureError)(String(err));
          }})
        .onEnd((e, success) => {
          try {
          if (!success || gestureOwner.value !== 2) return;
          if (sliceReady.value === 0) {
            gestureOwner.value = 0;
            dragging.value = false;
            gestureMode.value = 0;
            phase.value = INTERACTION_PHASE.CANCELLED;
            guideV.value = -1;
            guideH.value = -1;
            snapLockVLine.value = -1;
            snapLockVEdge.value = -1;
            snapLockHLine.value = -1;
            snapLockHEdge.value = -1;
            x.value = startX.value;
            y.value = startY.value;
            liveW.value = 1;
            liveH.value = 1;
            liveFont.value = 1;
            liveShiftX.value = 0;
            liveShiftY.value = 0;
            runOnJS(onDragCancel)();
            return;
          }
          gestureOwner.value = 0;
          dragging.value = false;
          gestureMode.value = 0;
          phase.value = INTERACTION_PHASE.SETTLING;
          guideV.value = -1;
          guideH.value = -1;
          snapLockVLine.value = -1;
          snapLockVEdge.value = -1;
          snapLockHLine.value = -1;
          snapLockHEdge.value = -1;
          const tx = e.translationX * sx;
          const ty = e.translationY * sy;
          if (Math.abs(tx) < 0.5 && Math.abs(ty) < 0.5) {
            liveW.value = 1;
            liveH.value = 1;
            liveFont.value = 1;
            liveShiftX.value = 0;
            liveShiftY.value = 0;
            phase.value = INTERACTION_PHASE.CANCELLED;
            runOnJS(onDragCancel)();
            return;
          }
          /* 始终使用逐帧更新的 live 值（含吸附结果）。 */
          if (boxLayer) {
            const kxLive = liveW.value;
            const kyLive = liveH.value;
            const nw = Math.min(1, Math.max(0.05, startW.value * kxLive));
            const nh = Math.min(1, Math.max(0.05, startH.value * kyLive));
            const kx = nw / Math.max(0.0001, startW.value);
            const ky = nh / Math.max(0.0001, startH.value);
            const ncx = Math.min(1, Math.max(0, (startX.value + sx * (startBoxW.value / 2) * (kx - 1)) / size));
            const ncy = Math.min(1, Math.max(0, (startY.value + sy * (startBoxH.value / 2) * (ky - 1)) / size));
            liveW.value = kx;
            liveH.value = ky;
            liveShiftX.value = sx * (startBoxW.value / 2) * (kx - 1);
            liveShiftY.value = sy * (startBoxH.value / 2) * (ky - 1);
            const patch = {x: ncx, y: ncy, w: nw, h: nh};
            runOnJS(finishResize)(patch, {boxW: startBoxW.value, boxH: startBoxH.value, kx, ky, nx: ncx, ny: ncy});
          } else {
            const kRaw = liveFont.value;
            const fs = Math.min(200, Math.max(8, startFont.value * kRaw));
            const k = fs / Math.max(1, startFont.value);
            const nw = Math.min(1, Math.max(0.05, startW.value * k));
            const nh = Math.min(1, Math.max(0.05, startH.value * k));
            const ncx = Math.min(1, Math.max(0, (startX.value + sx * (startBoxW.value / 2) * (k - 1)) / size));
            const ncy = Math.min(1, Math.max(0, (startY.value + sy * (startBoxH.value / 2) * (k - 1)) / size));
            liveFont.value = k;
            liveShiftX.value = sx * (startBoxW.value / 2) * (k - 1);
            liveShiftY.value = sy * (startBoxH.value / 2) * (k - 1);
            const patch = {x: ncx, y: ncy, w: nw, h: nh, fontSize: fs};
            runOnJS(finishResize)(patch, {boxW: startBoxW.value, boxH: startBoxH.value, kx: k, ky: k, nx: ncx, ny: ncy});
          }
        } catch (err) {
            runOnJS(reportGestureError)(String(err));
          }})
        .onFinalize((_e, success) => {
          try {
          if (!success && gestureOwner.value === 2) {
            gestureOwner.value = 0;
            dragging.value = false;
            gestureMode.value = 0;
            phase.value = INTERACTION_PHASE.CANCELLED;
            guideV.value = -1;
            guideH.value = -1;
            snapLockVLine.value = -1;
            snapLockVEdge.value = -1;
            snapLockHLine.value = -1;
            snapLockHEdge.value = -1;
            x.value = startX.value;
            y.value = startY.value;
            scale.value = startScale.value;
            rotation.value = startRotation.value;
            liveW.value = 1;
            liveH.value = 1;
            liveFont.value = 1;
            liveShiftX.value = 0;
            liveShiftY.value = 0;
            runOnJS(onDragCancel)();
          }
        } catch (err) {
            runOnJS(reportGestureError)(String(err));
          }}));

    const pan = withSlop(Gesture.Pan()
      /* 单指拖动：3~5dp 启动；轻触留给 Tap，不触发拖动提交。 */
      .minDistance(DRAG_ACTIVATE_DP)
      .maxPointers(1)
      .onBegin(() => {
          try {
        if (gestureOwner.value === 0 && phase.value === INTERACTION_PHASE.IDLE) {
          phase.value = INTERACTION_PHASE.PRESSED;
        }
      } catch (err) {
            runOnJS(reportGestureError)(String(err));
          }})
      .onStart(e => {
          try {
        if (layerLocked || gestureOwner.value !== 0) return;
        dragging.value = true;
        gestureMode.value = 1;
        gestureOwner.value = 1;
        phase.value = INTERACTION_PHASE.DRAGGING;
        gestureLive.value = 0;
        guideV.value = -1;
        guideH.value = -1;
        snapLockVLine.value = -1;
        snapLockVEdge.value = -1;
        snapLockHLine.value = -1;
        snapLockHEdge.value = -1;
        startX.value = x.value;
        startY.value = y.value;
        startScale.value = scale.value;
        startRotation.value = rotation.value;
        startW.value = normW;
        startH.value = normH;
        startFont.value = layer.fontSize;
        startBoxW.value = boxW;
        startBoxH.value = boxH;
        dragOriginTx.value = e.translationX;
        dragOriginTy.value = e.translationY;
        dragRawX.value = 0;
        dragRawY.value = 0;
        resizeRawX.value = 0;
        resizeRawY.value = 0;
        liveW.value = 1;
        liveH.value = 1;
        liveFont.value = 1;
        liveShiftX.value = 0;
        liveShiftY.value = 0;
        /* 只有真正进入拖动才选中/建立拖动会话；轻触由 Tap 单独负责。 */
        runOnJS(onSelect)(layerId);
        runOnJS(beginTransform)();
        runOnJS(onDragStart)(layerId);
      } catch (err) {
            runOnJS(reportGestureError)(String(err));
          }})
      .onUpdate(e => {
          try {
        if (gestureOwner.value !== 1) return;
        /* 以激活瞬间为起点：激活前 4dp 的 touchSlop 不一次性补进来，起步不跳。 */
        const tx = e.translationX - dragOriginTx.value;
        const ty = e.translationY - dragOriginTy.value;
        dragRawX.value = tx;
        dragRawY.value = ty;
        /* FX-2751：底图+切片+上层未解码完成前，选框与内容一起冻结，绝不出现「只剩框在走」。 */
        if (sliceReady.value === 0) return;
        gestureLive.value = 1;
        const rawX = Math.min(size, Math.max(0, startX.value + tx));
        const rawY = Math.min(size, Math.max(0, startY.value + ty));
        let nx = rawX;
        let ny = rawY;
        let vLine = -1;
        let hLine = -1;
        if (snap) {
          const targets = snapTargetsFor(snapInfo.value.boxes, layerId, size);
          const hitX = nearestSnapWithHysteresis(
            rawX, renderBoxW / 2, targets.vLines,
            snapLockVLine.value, snapLockVEdge.value,
            SNAP_ENTER_DP, SNAP_RELEASE_DP,
          );
          if (hitX.locked) {
            nx = rawX + hitX.delta;
            vLine = hitX.line;
            snapLockVLine.value = hitX.line;
            snapLockVEdge.value = hitX.edge;
          } else {
            snapLockVLine.value = -1;
            snapLockVEdge.value = -1;
          }
          const hitY = nearestSnapWithHysteresis(
            rawY, renderBoxH / 2, targets.hLines,
            snapLockHLine.value, snapLockHEdge.value,
            SNAP_ENTER_DP, SNAP_RELEASE_DP,
          );
          if (hitY.locked) {
            ny = rawY + hitY.delta;
            hLine = hitY.line;
            snapLockHLine.value = hitY.line;
            snapLockHEdge.value = hitY.edge;
          } else {
            snapLockHLine.value = -1;
            snapLockHEdge.value = -1;
          }
        } else {
          snapLockVLine.value = -1;
          snapLockVEdge.value = -1;
          snapLockHLine.value = -1;
          snapLockHEdge.value = -1;
        }
        /* 普通移动只改 x/y；w/h/fontSize/scale/rotation 一个字节都不碰。 */
        x.value = Math.min(size, Math.max(0, nx));
        y.value = Math.min(size, Math.max(0, ny));
        guideV.value = vLine;
        guideH.value = hLine;
      } catch (err) {
            runOnJS(reportGestureError)(String(err));
          }})
      .onEnd((_e, success) => {
          try {
        if (!success || gestureOwner.value !== 1) return;
        if (sliceReady.value === 0) {
          gestureOwner.value = 0;
          dragging.value = false;
          gestureMode.value = 0;
          phase.value = INTERACTION_PHASE.CANCELLED;
          guideV.value = -1;
          guideH.value = -1;
          snapLockVLine.value = -1;
          snapLockVEdge.value = -1;
          snapLockHLine.value = -1;
          snapLockHEdge.value = -1;
          x.value = startX.value;
          y.value = startY.value;
          dragRawX.value = 0;
          dragRawY.value = 0;
          runOnJS(onDragCancel)();
          return;
        }
        gestureOwner.value = 0;
        dragging.value = false;
        gestureMode.value = 0;
        phase.value = INTERACTION_PHASE.SETTLING;
        guideV.value = -1;
        guideH.value = -1;
        snapLockVLine.value = -1;
        snapLockVEdge.value = -1;
        snapLockHLine.value = -1;
        snapLockHEdge.value = -1;
        const dx = (x.value - startX.value) / size;
        const dy = (y.value - startY.value) / size;
        if (shouldCommitMove(startX.value, startY.value, x.value, y.value)) {
          /* 直接提交最后一帧可见坐标；不重新吸附、不强制居中、不写其它属性。 */
          runOnJS(onDragEnd)(dx, dy);
          runOnJS(commitPosition)();
        } else {
          phase.value = INTERACTION_PHASE.CANCELLED;
          x.value = startX.value;
          y.value = startY.value;
          runOnJS(onDragCancel)();
        }
      } catch (err) {
            runOnJS(reportGestureError)(String(err));
          }})
      .onFinalize((_e, success) => {
          try {
        if (!success && gestureOwner.value === 1) {
          gestureOwner.value = 0;
          dragging.value = false;
          gestureMode.value = 0;
          phase.value = INTERACTION_PHASE.CANCELLED;
          guideV.value = -1;
          guideH.value = -1;
          snapLockVLine.value = -1;
          snapLockVEdge.value = -1;
          snapLockHLine.value = -1;
          snapLockHEdge.value = -1;
          x.value = startX.value;
          y.value = startY.value;
          scale.value = startScale.value;
          rotation.value = startRotation.value;
          liveW.value = 1;
          liveH.value = 1;
          liveFont.value = 1;
          liveShiftX.value = 0;
          liveShiftY.value = 0;
          dragRawX.value = 0;
          dragRawY.value = 0;
          runOnJS(onDragCancel)();
        } else if (gestureOwner.value === 0 && phase.value === INTERACTION_PHASE.PRESSED) {
          phase.value = INTERACTION_PHASE.IDLE;
        }
      } catch (err) {
            runOnJS(reportGestureError)(String(err));
          }}));

    const pinch = Gesture.Pinch()
      .onStart(() => {
          try {
        if (layerLocked || gestureOwner.value === 2) return;
        const owner = gestureOwner.value;
        if (owner === 0 || owner === 1) {
          if (owner === 0) {
            startX.value = x.value;
            startY.value = y.value;
            startScale.value = scale.value;
            startRotation.value = rotation.value;
            startW.value = normW;
            startH.value = normH;
            startFont.value = layer.fontSize;
            startBoxW.value = boxW;
            startBoxH.value = boxH;
            liveW.value = 1;
            liveH.value = 1;
            liveFont.value = 1;
            liveShiftX.value = 0;
            liveShiftY.value = 0;
            runOnJS(beginTransform)();
            runOnJS(onSelect)(layerId);
            runOnJS(onDragStart)(layerId);
          } else {
            startScale.value = scale.value;
            startRotation.value = rotation.value;
          }
          pinchActive.value = 1;
          gestureOwner.value = 3;
          gestureMode.value = 3;
          gestureLive.value = 1;
          dragging.value = true;
          phase.value = INTERACTION_PHASE.TRANSFORMING;
          guideV.value = -1;
          guideH.value = -1;
          snapLockVLine.value = -1;
          snapLockVEdge.value = -1;
          snapLockHLine.value = -1;
          snapLockHEdge.value = -1;
        } else if (owner === 4) {
          /* 旋转先开始，缩放后加入：不重置旋转起点，只记录缩放起点。 */
          pinchActive.value = 1;
          startScale.value = scale.value;
          phase.value = INTERACTION_PHASE.TRANSFORMING;
        }
      } catch (err) {
            runOnJS(reportGestureError)(String(err));
          }})
      .onUpdate(e => {
          try {
        if (gestureOwner.value !== 3 && gestureOwner.value !== 4) return;
        if (pinchActive.value !== 1) return;
        if (sliceReady.value === 0) return;
        scale.value = Math.min(3, Math.max(0.5, startScale.value * e.scale));
      } catch (err) {
            runOnJS(reportGestureError)(String(err));
          }})
      .onEnd((_e, success) => {
          try {
        if (!success || pinchActive.value !== 1) return;
        if (sliceReady.value === 0) {
          pinchActive.value = 0;
          if (gestureOwner.value === 3) {
            rotateActive.value = 0;
            gestureOwner.value = 0;
            gestureMode.value = 0;
            dragging.value = false;
            phase.value = INTERACTION_PHASE.CANCELLED;
            guideV.value = -1;
            guideH.value = -1;
            x.value = startX.value;
            y.value = startY.value;
            scale.value = startScale.value;
            rotation.value = startRotation.value;
            liveW.value = 1;
            liveH.value = 1;
            liveFont.value = 1;
            liveShiftX.value = 0;
            liveShiftY.value = 0;
            runOnJS(onDragCancel)();
          }
          return;
        }
        if (gestureOwner.value === 4) {
          pinchActive.value = 0; // 旋转仍在进行，由旋转结束时统一提交
          return;
        }
        if (gestureOwner.value !== 3) return;
        if (rotateActive.value === 1) {
          gestureOwner.value = 4;
          pinchActive.value = 0;
          return;
        }
        pinchActive.value = 0;
        gestureOwner.value = 0;
        gestureMode.value = 0;
        dragging.value = false;
        phase.value = INTERACTION_PHASE.SETTLING;
        guideV.value = -1;
        guideH.value = -1;
        runOnJS(onDragEnd)(0, 0);
        runOnJS(commitTransform)();
      } catch (err) {
            runOnJS(reportGestureError)(String(err));
          }})
      .onFinalize((_e, success) => {
          try {
        const wasPinch = pinchActive.value === 1;
        pinchActive.value = 0;
        if (!success && wasPinch) {
          if (gestureOwner.value === 3) {
            if (rotateActive.value === 1) {
              gestureOwner.value = 4;
              scale.value = startScale.value;
            } else {
              gestureOwner.value = 0;
              gestureMode.value = 0;
              dragging.value = false;
              phase.value = INTERACTION_PHASE.CANCELLED;
              guideV.value = -1;
              guideH.value = -1;
              x.value = startX.value;
              y.value = startY.value;
              scale.value = startScale.value;
              rotation.value = startRotation.value;
              liveW.value = 1;
              liveH.value = 1;
              liveFont.value = 1;
              liveShiftX.value = 0;
              liveShiftY.value = 0;
              runOnJS(onDragCancel)();
            }
          } else if (gestureOwner.value === 4) {
            scale.value = startScale.value;
          }
        }
      } catch (err) {
            runOnJS(reportGestureError)(String(err));
          }});

    const rotate = Gesture.Rotation()
      .onStart(() => {
          try {
        if (layerLocked || gestureOwner.value === 2) return;
        const owner = gestureOwner.value;
        if (owner === 0 || owner === 1) {
          if (owner === 0) {
            startX.value = x.value;
            startY.value = y.value;
            startScale.value = scale.value;
            startRotation.value = rotation.value;
            startW.value = normW;
            startH.value = normH;
            startFont.value = layer.fontSize;
            startBoxW.value = boxW;
            startBoxH.value = boxH;
            liveW.value = 1;
            liveH.value = 1;
            liveFont.value = 1;
            liveShiftX.value = 0;
            liveShiftY.value = 0;
            runOnJS(beginTransform)();
            runOnJS(onSelect)(layerId);
            runOnJS(onDragStart)(layerId);
          } else {
            startRotation.value = rotation.value;
            startScale.value = scale.value;
          }
          rotateActive.value = 1;
          gestureOwner.value = 4;
          gestureMode.value = 4;
          gestureLive.value = 1;
          dragging.value = true;
          phase.value = INTERACTION_PHASE.TRANSFORMING;
          guideV.value = -1;
          guideH.value = -1;
          snapLockVLine.value = -1;
          snapLockVEdge.value = -1;
          snapLockHLine.value = -1;
          snapLockHEdge.value = -1;
        } else if (owner === 3) {
          /* 缩放先开始，旋转后加入：保留缩放起点，只记录旋转起点。 */
          rotateActive.value = 1;
          startRotation.value = rotation.value;
          phase.value = INTERACTION_PHASE.TRANSFORMING;
        }
      } catch (err) {
            runOnJS(reportGestureError)(String(err));
          }})
      .onUpdate(e => {
          try {
        if (gestureOwner.value !== 3 && gestureOwner.value !== 4) return;
        if (rotateActive.value !== 1) return;
        if (sliceReady.value === 0) return;
        const raw = startRotation.value + (e.rotation * 180) / Math.PI;
        const snapped = Math.round(raw / 15) * 15;
        rotation.value = Math.abs(raw - snapped) < 6 ? snapped : raw;
      } catch (err) {
            runOnJS(reportGestureError)(String(err));
          }})
      .onEnd((_e, success) => {
          try {
        if (!success || rotateActive.value !== 1) return;
        if (sliceReady.value === 0) {
          rotateActive.value = 0;
          if (gestureOwner.value === 4) {
            pinchActive.value = 0;
            gestureOwner.value = 0;
            gestureMode.value = 0;
            dragging.value = false;
            phase.value = INTERACTION_PHASE.CANCELLED;
            guideV.value = -1;
            guideH.value = -1;
            x.value = startX.value;
            y.value = startY.value;
            scale.value = startScale.value;
            rotation.value = startRotation.value;
            liveW.value = 1;
            liveH.value = 1;
            liveFont.value = 1;
            liveShiftX.value = 0;
            liveShiftY.value = 0;
            runOnJS(onDragCancel)();
          }
          return;
        }
        if (gestureOwner.value === 3) {
          rotateActive.value = 0; // 缩放仍在进行，由缩放结束时统一提交
          return;
        }
        if (gestureOwner.value !== 4) return;
        if (pinchActive.value === 1) {
          gestureOwner.value = 3;
          rotateActive.value = 0;
          return;
        }
        rotateActive.value = 0;
        gestureOwner.value = 0;
        gestureMode.value = 0;
        dragging.value = false;
        phase.value = INTERACTION_PHASE.SETTLING;
        guideV.value = -1;
        guideH.value = -1;
        runOnJS(onDragEnd)(0, 0);
        runOnJS(commitTransform)();
      } catch (err) {
            runOnJS(reportGestureError)(String(err));
          }})
      .onFinalize((_e, success) => {
          try {
        const wasRotate = rotateActive.value === 1;
        rotateActive.value = 0;
        if (!success && wasRotate) {
          if (gestureOwner.value === 4) {
            if (pinchActive.value === 1) {
              gestureOwner.value = 3;
              rotation.value = startRotation.value;
            } else {
              gestureOwner.value = 0;
              gestureMode.value = 0;
              dragging.value = false;
              phase.value = INTERACTION_PHASE.CANCELLED;
              guideV.value = -1;
              guideH.value = -1;
              x.value = startX.value;
              y.value = startY.value;
              scale.value = startScale.value;
              rotation.value = startRotation.value;
              liveW.value = 1;
              liveH.value = 1;
              liveFont.value = 1;
              liveShiftX.value = 0;
              liveShiftY.value = 0;
              runOnJS(onDragCancel)();
            }
          } else if (gestureOwner.value === 3) {
            rotation.value = startRotation.value;
          }
        }
      } catch (err) {
            runOnJS(reportGestureError)(String(err));
          }});

    const tap = withSlop(Gesture.Tap()
      .maxDuration(600)
      .maxDistance(8)
      .onEnd((_e, success) => {
          try {
        if (!success || gestureOwner.value !== 0) return;
        phase.value = INTERACTION_PHASE.SELECTED;
        runOnJS(onSelect)(layerId);
      } catch (err) {
            runOnJS(reportGestureError)(String(err));
          }}));

    const lockedTap = withSlop(Gesture.Tap()
      .maxDuration(600)
      .maxDistance(8)
      .onEnd((_e, success) => {
          try {
        if (!success) return;
        phase.value = INTERACTION_PHASE.SELECTED;
        runOnJS(onSelect)(layerId);
      } catch (err) {
            runOnJS(reportGestureError)(String(err));
          }}));

    return {
      gesture: layer.locked ? lockedTap : Gesture.Simultaneous(Gesture.Race(pan, tap), pinch, rotate),
      gTL: layer.locked ? null : resize(-1, -1),
      gTR: layer.locked ? null : resize(1, -1),
      gBL: layer.locked ? null : resize(-1, 1),
      gBR: layer.locked ? null : resize(1, 1),
    };
  }, [
    layerId, layerLocked, layer.w, layer.h, layer.fontSize, size, boxLayer, boxW, boxH,
    normW, normH, renderBoxW, renderBoxH, hitSlopX, hitSlopY, snap, snapInfo,
    guideV, guideH, snapLockVLine, snapLockVEdge, snapLockHLine, snapLockHEdge,
    dragging, startW, startH, startFont, startBoxW, startBoxH, liveW, liveH, liveFont,
    liveShiftX, liveShiftY, sliceReady, dragRawX, dragRawY, dragOriginTx, dragOriginTy,
    resizeRawX, resizeRawY, resizeSx, resizeSy, gestureMode, gestureOwner, phase,
    pinchActive, rotateActive, gestureLive,
    startX, startY, x, y, startScale, scale, startRotation, rotation,
    onSelect, onDragStart, onDragEnd, onDragCancel, commitPosition, commitTransform,
    beginTransform, finishResize,
  ]);
  const {gesture, gTL, gTR, gBL, gBR} = gestures;

  /* FX-2691：只动 transform（GPU/UI 线程合成），不再每帧改 left/top/width/height 布局属性。
     以前 left/top 落在 layout 阶段，选框（轻）先刷新、装着整张切片的元素（重）后刷新，
     真机上就表现为「框先过去了，元素过一会才到」；改尺寸时选框 width/height 每帧 layout 也卡。
     translate 放最外层（父坐标像素），后面的 scale/rotate/scaleX/scaleY 都绕自身中心，
     与旧 left/top + transform 的几何完全等价。 */
  const anim = useAnimatedStyle(() => {
    /* 切片已经把烘焙时的 scale/rotation 画进像素里了：外层只叠加「相对烘焙值的变化量」，
       否则选中时元素会被再放大/旋转一次，取消选择或松手又缩回去。 */
    const bakedScale = origin.scale || 1;
    const relScale = scale.value / bakedScale;
    const relRotation = rotation.value - (origin.rotation || 0);
    /* 外部滑杆正在实时改 w/h/字号、引擎新帧还没回来时：旧切片继续显示，
       按「新几何 / 烘焙几何」即时缩放，做到拖动条跟手预览；手势/冻结期间仍走 liveW/H。 */
    const externalGeom = !dragging.value && !settleActive;
    const geomX = externalGeom
      ? (boxLayer
          ? normW / Math.max(1e-6, origin.w || normW)
          : (Number(layer.fontSize) || 1) / Math.max(1, Number(origin.fontSize) || Number(layer.fontSize) || 1))
      : 1;
    const geomY = externalGeom
      ? (boxLayer
          ? normH / Math.max(1e-6, origin.h || normH)
          : (Number(layer.fontSize) || 1) / Math.max(1, Number(origin.fontSize) || Number(layer.fontSize) || 1))
      : 1;
    const liveKx = (boxLayer ? liveW.value : liveFont.value) * geomX;
    const liveKy = (boxLayer ? liveH.value : liveFont.value) * geomY;
    return {
      transform: [
        {translateX: x.value - renderBoxW / 2 + liveShiftX.value},
        {translateY: y.value - renderBoxH / 2 + liveShiftY.value},
        {scale: relScale},
        {rotate: `${relRotation}deg`},
        {scaleX: liveKx},
        {scaleY: liveKy},
      ],
    };
  });

  /* FX-2657：选框和四角把手单独一层，不跟元素一起被 scaleX/scaleY 拉大拉扁
     （以前拖把手时把手越拖越大、边框变粗；放手后框又缩回原尺寸和数字对不上）。
     FX-2691：选框也改纯 transform（translate + rotate + scaleX/scaleY），不再每帧改
     left/top/width/height —— 与元素层同一组 shared value、同一帧提交，不再脱节。 */
  const frameAnim = useAnimatedStyle(() => {
    const kx = boxLayer ? liveW.value : liveFont.value;
    const ky = boxLayer ? liveH.value : liveFont.value;
    const gw = renderBoxW * kx * scale.value;
    const gh = renderBoxH * ky * scale.value;
    const cx = x.value + liveShiftX.value;
    const cy = y.value + liveShiftY.value;
    return {
      position: 'absolute',
      left: 0,
      top: 0,
      width: renderBoxW,
      height: renderBoxH,
      transform: [
        {translateX: cx - renderBoxW / 2},
        {translateY: cy - renderBoxH / 2},
        {rotate: `${rotation.value}deg`},
        {scaleX: gw / Math.max(0.0001, renderBoxW)},
        {scaleY: gh / Math.max(0.0001, renderBoxH)},
      ],
    };
  });

  /* FX-2658：对齐参考线（画布 px；未命中时 translate 到 -1 且 opacity 0）。 */
  const guideVStyle = useAnimatedStyle(() => ({
    opacity: guideV.value >= 0 ? 1 : 0,
    transform: [{translateX: guideV.value}, {translateY: 0}],
  }));
  const guideHStyle = useAnimatedStyle(() => ({
    opacity: guideH.value >= 0 ? 1 : 0,
    transform: [{translateX: 0}, {translateY: guideH.value}],
  }));

  /* 切片预解码：选中后就把切片 Image 常驻挂载（opacity 0），onLoad 才允许显示；
     避免拖动第一帧才解码导致「半张图 / 空白一帧」。 */
  useEffect(() => {
    if (!selected) {
      setDecodedSpriteUri(null);
      return;
    }
    if (!dragSpriteUri) {
      setDecodedSpriteUri(null);
      onSpriteDecoded?.(null);
      return;
    }
    if (decodedSpriteUri === dragSpriteUri) onSpriteDecoded?.(dragSpriteUri);
  }, [selected, dragSpriteUri, decodedSpriteUri, onSpriteDecoded]);

  /* FX-2319：所有 hooks 必须在 `if (!layer.visible) return null` 之前调用。 */
  if (!layer.visible) return null;

  const showSprite = Boolean(selected && dragSpriteUri && validatedSpriteMeta);
  const spriteReady = Boolean(showSprite && decodedSpriteUri === dragSpriteUri);
  return (
    <>
      <GestureDetector gesture={gesture}>
        <Animated.View
          style={[
            styles.layer,
            {width: renderBoxW, height: renderBoxH, zIndex},
            anim,
          ]}
          accessibilityLabel={`canvas-layer:${layerId}:${contentProvider}`}>
          {showSprite ? (
            /* FX-2657：透明切片是整张画布大小（只有当前层有像素），直接整张对齐叠上去、不裁窗：
               以前裁窗只盖住盒子+8%余量，日期/长文字比默认盒子宽时选中/拖动会被裁掉一截；
               整张对齐既逐像素不裁切，也能在位移/缩放时和底图始终对得上。 */
            /* FX-2664：透明整画布切片只负责显示，绝不参与触摸 —— 以前选中一层后它盖满整块画布，
               手指点哪儿都被这一层接走，必须切页重挂画布才恢复。 */
            <View
              pointerEvents="none"
              style={{
                position: 'absolute',
                left: -((origin.x - origin.w / 2) * size) + (renderBoxW - origin.w * size) / 2,
                top: -((origin.y - origin.h / 2) * size) + (renderBoxH - origin.h * size) / 2,
                width: size,
                height: size,
              }}>
              <Image
                key={dragSpriteUri ?? 'none'}
                source={{uri: dragSpriteUri ?? undefined}}
                fadeDuration={0}
                resizeMode="stretch"
                onLoad={() => {
                  if (dragSpriteUri) setDecodedSpriteUri(dragSpriteUri);
                }}
                style={{
                  width: size,
                  height: size,
                  opacity: dragSpriteActive && spriteReady ? 1 : 0,
                }}
              />
            </View>
          ) : null}
        </Animated.View>
      </GestureDetector>
      {selected ? (
        <Animated.View
          pointerEvents="box-none"
          style={[styles.frame, selected && styles.selected, frameAnim]}
          accessibilityLabel={`canvas-selection:${layerId}:selection-only`}>
          {handles && !layerLocked ? (
            <>
              <ResizeHandle gesture={gTL} positionStyle={styles.hTL} boxLayer={boxLayer} liveW={liveW} liveH={liveH} liveFont={liveFont} scale={scale} />
              <ResizeHandle gesture={gTR} positionStyle={styles.hTR} boxLayer={boxLayer} liveW={liveW} liveH={liveH} liveFont={liveFont} scale={scale} />
              <ResizeHandle gesture={gBL} positionStyle={styles.hBL} boxLayer={boxLayer} liveW={liveW} liveH={liveH} liveFont={liveFont} scale={scale} />
              <ResizeHandle gesture={gBR} positionStyle={styles.hBR} boxLayer={boxLayer} liveW={liveW} liveH={liveH} liveFont={liveFont} scale={scale} />
            </>
          ) : null}
        </Animated.View>
      ) : null}
      {selected && snap ? (
        <>
          <Animated.View pointerEvents="none" style={[styles.guideV, {height: size}, guideVStyle]} />
          <Animated.View pointerEvents="none" style={[styles.guideH, {width: size}, guideHStyle]} />
        </>
      ) : null}
    </>
  );
}

const MemoLayer = React.memo(DraggableLayer, (a, b) => (
  a.layer === b.layer && a.size === b.size && a.selected === b.selected && a.handles === b.handles
  && a.zIndex === b.zIndex
  && a.contentProvider === b.contentProvider && a.dragSpriteUri === b.dragSpriteUri
  && a.dragSpriteMeta === b.dragSpriteMeta
  && a.dragSpriteActive === b.dragSpriteActive && a.dragContentReady === b.dragContentReady
  && a.settleActive === b.settleActive
  && a.snap === b.snap && a.snapInfo === b.snapInfo
  && a.onSpriteDecoded === b.onSpriteDecoded
));

const styles = StyleSheet.create({
  base: {backgroundColor: colors.panel2, overflow: 'hidden'},
  baseTransparent: {backgroundColor: 'transparent'},
  /* FX-2664：取消选择底层永远在元素热区（zIndex >= 20）之下，且外层 RNPressable 真正铺满画布。 */
  deselect: {zIndex: 1},
  dragOver: {zIndex: 99999},
  layer: {position: 'absolute', left: 0, top: 0},
  /* FX-2664：选框/四角把手永远压在所有透明热区之上，小元素再密也抢不走把手。 */
  frame: {position: 'absolute', zIndex: 100000},
  guideV: {position: 'absolute', left: 0, top: 0, width: 2, backgroundColor: colors.accent},
  guideH: {position: 'absolute', left: 0, top: 0, height: 2, backgroundColor: colors.accent},
  selected: {
    borderWidth: 1.5,
    borderColor: colors.accent,
    borderRadius: radius.md,
  },
  handleTouch: {position: 'absolute', width: 44, height: 44, alignItems: 'center', justifyContent: 'center'},
  handle: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: colors.surface,
    borderWidth: 2,
    borderColor: colors.accent,
  },
  hTL: {left: -22, top: -22},
  hTR: {right: -22, top: -22},
  hBL: {left: -22, bottom: -22},
  hBR: {right: -22, bottom: -22},
});
