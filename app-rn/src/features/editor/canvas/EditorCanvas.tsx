import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {AppState, Image, Pressable as RNPressable, StyleSheet, View} from 'react-native';
import {DecodedImage} from './StableImage';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
} from 'react-native-reanimated';
import {Gesture, GestureDetector} from 'react-native-gesture-handler';
import {colors} from '../../../design/tokens';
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
import {SELECTION_PADDING_DP} from '../../../editor-core/CanvasGeometry.mjs';

type Patch = Partial<Pick<Layer, 'x' | 'y' | 'scale' | 'rotation' | 'w' | 'h' | 'fontSize'>>;
type Bounds = {x: number; y: number; w: number; h: number};
type PaintBounds = {x: number; y: number; w: number; h: number};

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
  /** FX-2751：切片生成时冻结的几何元数据（渲染时快照，不是当前 layer 属性）。
   *  FX-2752：新增 paintBounds（归一化真实可见像素边界）。 */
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
    paintBounds?: Bounds | null;
  } | null;
  /** FX-2752：当前完整高清帧里选中层的真实可见绘制边界（归一化 0~1）。 */
  paintBounds?: PaintBounds | null;
  /** FX-2752：当前完整高清帧里全部图层的可见边界（吸附目标与选框同口径）。 */
  layerBounds?: Record<string, Bounds> | null;
  /** true = 底图和切片都已解码，允许把切片显示出来（之前保持隐藏，绝不露半张图）。 */
  dragSpriteActive?: boolean;
  /** true = 当前 bundle 已就绪且允许手势移动（未就绪时框与内容一起冻结）。 */
  dragContentReady?: boolean;
  /** FX-2751：选中层上方透明层（保持原遮挡层级），放在选框/把手之下。 */
  dragOverUri?: string | null;
  dragOverActive?: boolean;
  onDragOverDecoded?: (uri: string | null) => void;
  /** 切片 onLoad 后回报当前已解码 URI（父层用来决定底图+切片何时同帧切换）。 */
  onSpriteDecoded?: (uri: string | null) => void;
  /** 松手/改尺寸后新高清整帧还没上屏：保持当前缩放冻结，等新整帧显示再撤。 */
  settleActive?: boolean;
  /** FX-2658：对齐吸附（边缘/中心 + 同尺寸）；网格本身在画布外叠加层画。 */
  snap?: boolean;
  onDragStart?: (id: string) => void;
  onDragEnd?: (dx: number, dy: number) => void;
  onDragCancel?: () => void;
};

function finiteClamp(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function validBounds(b: any): b is Bounds {
  return Boolean(b) && [b.x, b.y, b.w, b.h].every((v: unknown) => Number.isFinite(Number(v))) && Number(b.w) > 0 && Number(b.h) > 0;
}

/**
 * 编辑器叠加层（selection-only）。
 *
 * 表盘内容（时间/文字/图标/数字/控件/字体）全部由统一引擎帧提供；
 * 这里只保留：触摸热区、与真实可见像素一致的选框、四角把手、缩放/旋转/位置变换。
 * 静止状态 = 完整引擎帧 + 独立交互覆盖层；选中/取消选中绝不切换内容来源。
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
  paintBounds = null,
  layerBounds = null,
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
  /* FX-2664：触摸层级 —— 小面积元素在前（zIndex 高），大面积底/时间长盒在后。 */
  const layerZ = useMemo<Record<string, number>>(
    () => hitZIndexOf(layers, (layer: Layer) => (
      layer.imageLayer === 'background' || layer.kind === 'bgImage' ? 0
        : layer.imageLayer === 'foreground' ? 2 : 1
    )) as Record<string, number>,
    [layers],
  );
  /* FX-2752：吸附目标/参考线用完整高清帧里的真实可见边界（layerBounds），
     不按 selectedId 过滤（选择变化不能让手势重建中断正在拖的手势）。 */
  const snapInfo = useMemo(() => {
    const boxes: Array<{id: string; cx: number; cy: number; w: number; h: number}> = [];
    for (const item of layers) {
      if (!item || item.visible === false) continue;
      const id = String(item.id || '');
      const b = layerBounds && validBounds(layerBounds[id]) ? layerBounds[id] : null;
      if (b) {
        boxes.push({
          id,
          cx: (b.x + b.w / 2) * size,
          cy: (b.y + b.h / 2) * size,
          w: Math.max(1, b.w * size),
          h: Math.max(1, b.h * size),
        });
      } else {
        const box = boxSizeOfLayer(item);
        const rawX = Number(item.x);
        const rawY = Number(item.y);
        boxes.push({
          id,
          cx: (Number.isFinite(rawX) ? Math.min(1, Math.max(0, rawX)) : 0.5) * size,
          cy: (Number.isFinite(rawY) ? Math.min(1, Math.max(0, rawY)) : 0.5) * size,
          w: Math.max(1, box.w * size),
          h: Math.max(1, box.h * size),
        });
      }
    }
    return {size, boxes};
  }, [layers, size, layerBounds]);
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
            paintBounds={selectedId === layer.id ? paintBounds : null}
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
      {/* FX-2751：上层透明图位于活动切片之上、选框/把手之下。 */}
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

type SnapInfo = {size: number; boxes: Array<{id: string; cx: number; cy: number; w: number; h: number}>};
type FrameMetrics = {cx: number; cy: number; w: number; h: number; deg: number};

/** 手势 worklet 的 catch 统一回到 JS 线程记录，不静默吞异常。 */
function reportGestureError(message: string) {
  if (typeof console !== 'undefined' && typeof console.warn === 'function') {
    console.warn('[EditorCanvas] gesture callback failed:', message);
  }
}

/** 四角把手：独立 44×44 触摸区 + 12px 圆点，位置来自与内容同一份 frameMetrics，不随缩放变大变粗。 */
function CornerHandle({
  gesture,
  metrics,
  sx,
  sy,
}: {
  gesture: any;
  metrics: {value: FrameMetrics};
  sx: 1 | -1;
  sy: 1 | -1;
}) {
  const style = useAnimatedStyle(() => {
    const f = metrics.value;
    const lx = sx * f.w / 2;
    const ly = sy * f.h / 2;
    const rad = f.deg * Math.PI / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const cx = f.cx + lx * cos - ly * sin;
    const cy = f.cy + lx * sin + ly * cos;
    return {transform: [{translateX: cx - 22}, {translateY: cy - 22}]};
  });
  return (
    <GestureDetector gesture={gesture}>
      <Animated.View style={[styles.handleTouch, style]}>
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
  paintBounds = null,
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
  paintBounds?: PaintBounds | null;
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
  const initialX = finiteClamp(layer.x, 0, 1, 0.5) * size;
  const initialY = finiteClamp(layer.y, 0, 1, 0.5) * size;
  const x = useSharedValue(initialX);
  const y = useSharedValue(initialY);
  const scale = useSharedValue(Number.isFinite(Number(layer.scale)) ? Number(layer.scale) : 1);
  const rotation = useSharedValue(Number.isFinite(Number(layer.rotation)) ? Number(layer.rotation) : 0);
  const dragging = useSharedValue(false);
  const startX = useSharedValue(initialX);
  const startY = useSharedValue(initialY);
  const startScale = useSharedValue(1);
  const startRotation = useSharedValue(0);

  const box = boxSizeOfLayer(layer);
  const normW = box.w;
  const normH = box.h;
  const boxW = normW * size;
  const boxH = normH * size;
  const touchBox = hitSizeOfLayer(layer);
  const hitSlopX = Math.max(0, (touchBox.w - normW) * size / 2);
  const hitSlopY = Math.max(0, (touchBox.h - normH) * size / 2);
  /* FX-2752 三类几何：
     - fixedBoxLayer（图片/形状/前景背景图）：保留设计编辑盒与锚点，允许按轴缩放；
     - uniformResizeLayer（文字/数字/日期/时间/独立图标）：真实可见边界 + 等比例缩放；
     - boxLayer（fixedBox || iconOnly）只决定提交时写 w/h 还是 x/y/fontSize。 */
  const fixedBoxLayer = layer.kind === 'image' || layer.kind === 'bgImage' || layer.kind === 'shape';
  const iconOnlyLayer = layer.iconOnly === true;
  const boxLayer = fixedBoxLayer || iconOnlyLayer;
  const uniformResize = !fixedBoxLayer;
  const selectionPad = fixedBoxLayer ? 0 : SELECTION_PADDING_DP;

  const startW = useSharedValue(normW);
  const startH = useSharedValue(normH);
  const startFont = useSharedValue(layer.fontSize);
  const startBoxW = useSharedValue(boxW);
  const startBoxH = useSharedValue(boxH);
  const liveW = useSharedValue(1);
  const liveH = useSharedValue(1);
  /* 等比图层（文字/数字/图标）的统一缩放因子；固定盒图层只写 liveW/H。 */
  const liveFont = useSharedValue(1);
  const liveShiftX = useSharedValue(0);
  const liveShiftY = useSharedValue(0);
  const sliceReady = useSharedValue(dragContentReady ? 1 : 0);
  const dragRawX = useSharedValue(0);
  const dragRawY = useSharedValue(0);
  const dragOriginTx = useSharedValue(0);
  const dragOriginTy = useSharedValue(0);
  const resizeLastX = useSharedValue(0);
  const resizeLastY = useSharedValue(0);
  const resizeOriginX = useSharedValue(0);
  const resizeOriginY = useSharedValue(0);
  const resizeSx = useSharedValue(1);
  const resizeSy = useSharedValue(1);
  const resizeVisW = useSharedValue(Math.max(1, boxW));
  const resizeVisH = useSharedValue(Math.max(1, boxH));
  const resizeAnchorRelX = useSharedValue(-boxW / 2);
  const resizeAnchorRelY = useSharedValue(-boxH / 2);
  const pinchRawScale = useSharedValue(1);
  const pinchBaseRaw = useSharedValue(1);
  const rotateRawDeg = useSharedValue(0);
  const rotateBaseDeg = useSharedValue(0);
  /* 0 = idle；1 = 拖动；2 = 改尺寸；3 = 双指缩放；4 = 旋转。 */
  const gestureMode = useSharedValue(0);
  const gestureOwner = useSharedValue(0);
  const phase = useSharedValue<number>(INTERACTION_PHASE.IDLE);
  const pinchActive = useSharedValue(0);
  const rotateActive = useSharedValue(0);
  const gestureLive = useSharedValue(0);
  const guideV = useSharedValue(-1);
  const guideH = useSharedValue(-1);
  const snapLockVLine = useSharedValue(-1);
  const snapLockVEdge = useSharedValue(-1);
  const snapLockHLine = useSharedValue(-1);
  const snapLockHEdge = useSharedValue(-1);

  /* 选框/内容共用的冻结几何快照（画布 dp；不是当前 layer 的实时反推）：
     geomO=设计盒中心/宽高；geomV=真实可见边界（固定盒=设计盒）。 */
  const geomOX = useSharedValue(initialX);
  const geomOY = useSharedValue(initialY);
  const geomOW = useSharedValue(boxW);
  const geomOH = useSharedValue(boxH);
  const geomVX = useSharedValue(initialX - boxW / 2);
  const geomVY = useSharedValue(initialY - boxH / 2);
  const geomVW = useSharedValue(boxW);
  const geomVH = useSharedValue(boxH);

  const [decodedSpriteUri, setDecodedSpriteUri] = useState<string | null>(null);
  const validatedSpriteMeta = dragSpriteMeta
    && dragSpriteUri
    && dragSpriteMeta.uri === dragSpriteUri
    && dragSpriteMeta.layerId === layer.id
    ? dragSpriteMeta
    : null;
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
    paintBounds: null as Bounds | null,
  };
  /* 切片只按自己的渲染快照尺寸定位，commit 后 layer 新尺寸不会把旧切片 double-scale。 */
  const renderBoxW = validatedSpriteMeta ? Math.max(1, Number(origin.w) * size) : boxW;
  const renderBoxH = validatedSpriteMeta ? Math.max(1, Number(origin.h) * size) : boxH;

  /* 静止几何：永远来自当前真正上屏的完整高清帧（layer 属性 + paintBounds）；
     不因选中/属性面板/切片预热而改变内容来源或布局。 */
  const restOriginX = finiteClamp(layer.x, 0, 1, 0.5) * size;
  const restOriginY = finiteClamp(layer.y, 0, 1, 0.5) * size;
  const restVis = !fixedBoxLayer && validBounds(paintBounds)
    ? {x: Number(paintBounds.x) * size, y: Number(paintBounds.y) * size, w: Number(paintBounds.w) * size, h: Number(paintBounds.h) * size}
    : {x: restOriginX - boxW / 2, y: restOriginY - boxH / 2, w: boxW, h: boxH};

  /* 手势/冻结期快照几何：来自切片生成时冻结的元数据（真实 alpha 边界 / 设计盒）。 */
  const sliceGeom = validatedSpriteMeta ? (() => {
    const ox = Number(origin.x) * size;
    const oy = Number(origin.y) * size;
    const ow = Math.max(1, Number(origin.w) * size);
    const oh = Math.max(1, Number(origin.h) * size);
    const pb = validatedSpriteMeta.paintBounds;
    if (!fixedBoxLayer && validBounds(pb)) {
      return {
        ox, oy, ow, oh,
        vx: Number(pb.x) * size,
        vy: Number(pb.y) * size,
        vw: Number(pb.w) * size,
        vh: Number(pb.h) * size,
      };
    }
    return {ox, oy, ow, oh, vx: ox - ow / 2, vy: oy - oh / 2, vw: ow, vh: oh};
  })() : null;
  const sg = sliceGeom;
  const sgReady = Boolean(sliceGeom);
  const sgOX = sliceGeom ? sliceGeom.ox : 0;
  const sgOY = sliceGeom ? sliceGeom.oy : 0;
  const sgOW = sliceGeom ? sliceGeom.ow : 0;
  const sgOH = sliceGeom ? sliceGeom.oh : 0;
  const sgVX = sliceGeom ? sliceGeom.vx : 0;
  const sgVY = sliceGeom ? sliceGeom.vy : 0;
  const sgVW = sliceGeom ? sliceGeom.vw : 0;
  const sgVH = sliceGeom ? sliceGeom.vh : 0;
  const restGeom = {
    ox: restOriginX, oy: restOriginY, ow: boxW, oh: boxH,
    vx: restVis.x, vy: restVis.y, vw: restVis.w, vh: restVis.h,
  };

  /* worklet 只捕获标量/共享值，不捕获每次渲染新建的对象 ⇒ 手势 useMemo 身份保持稳定。 */
  const resetGestureVisuals = useCallback(() => {
    'worklet';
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
    resizeLastX.value = 0;
    resizeLastY.value = 0;
    resizeOriginX.value = 0;
    resizeOriginY.value = 0;
    pinchRawScale.value = 1;
    pinchBaseRaw.value = 1;
    rotateRawDeg.value = 0;
    rotateBaseDeg.value = 0;
    /* 取消手势回到当前完整帧的静止几何；不残留切片快照的旧坐标。 */
    geomOX.value = restOriginX;
    geomOY.value = restOriginY;
    geomOW.value = boxW;
    geomOH.value = boxH;
    geomVX.value = restVis.x;
    geomVY.value = restVis.y;
    geomVW.value = restVis.w;
    geomVH.value = restVis.h;
  }, [
    gestureOwner, dragging, gestureMode, phase, guideV, guideH,
    snapLockVLine, snapLockVEdge, snapLockHLine, snapLockHEdge,
    x, y, startX, startY, scale, startScale, rotation, startRotation,
    liveW, liveH, liveFont, liveShiftX, liveShiftY, dragRawX, dragRawY,
    resizeLastX, resizeLastY, resizeOriginX, resizeOriginY,
    pinchRawScale, pinchBaseRaw, rotateRawDeg, rotateBaseDeg,
    geomOX, geomOY, geomOW, geomOH, geomVX, geomVY, geomVW, geomVH,
    restOriginX, restOriginY, boxW, boxH, restVis.x, restVis.y, restVis.w, restVis.h,
  ]);

  const enterSliceGeometry = useCallback(() => {
    'worklet';
    if (!sgReady) return;
    geomOX.value = sgOX;
    geomOY.value = sgOY;
    geomOW.value = sgOW;
    geomOH.value = sgOH;
    geomVX.value = sgVX;
    geomVY.value = sgVY;
    geomVW.value = sgVW;
    geomVH.value = sgVH;
  }, [
    sgReady, sgOX, sgOY, sgOW, sgOH, sgVX, sgVY, sgVW, sgVH,
    geomOX, geomOY, geomOW, geomOH, geomVX, geomVY, geomVW, geomVH,
  ]);

  /* 空闲时同步当前完整帧几何/属性；手势中与 settle 冻结期一律不被 props 覆盖。 */
  useEffect(() => {
    if (gestureOwner.value !== 0 || dragging.value || settleActive) return;
    x.value = restOriginX;
    y.value = restOriginY;
    scale.value = Number.isFinite(Number(layer.scale)) ? Number(layer.scale) : 1;
    rotation.value = Number.isFinite(Number(layer.rotation)) ? Number(layer.rotation) : 0;
    liveW.value = 1;
    liveH.value = 1;
    liveFont.value = 1;
    liveShiftX.value = 0;
    liveShiftY.value = 0;
    dragRawX.value = 0;
    dragRawY.value = 0;
    resizeLastX.value = 0;
    resizeLastY.value = 0;
    resizeOriginX.value = 0;
    resizeOriginY.value = 0;
    geomOX.value = restGeom.ox;
    geomOY.value = restGeom.oy;
    geomOW.value = restGeom.ow;
    geomOH.value = restGeom.oh;
    geomVX.value = restGeom.vx;
    geomVY.value = restGeom.vy;
    geomVW.value = restGeom.vw;
    geomVH.value = restGeom.vh;
  }, [
    layer.x, layer.y, layer.scale, layer.rotation, size,
    restOriginX, restOriginY, restVis.x, restVis.y, restVis.w, restVis.h,
    boxW, boxH, settleActive,
    gestureOwner, dragging, x, y, scale, rotation, liveW, liveH, liveFont,
    liveShiftX, liveShiftY, dragRawX, dragRawY, resizeLastX, resizeLastY,
    resizeOriginX, resizeOriginY, geomOX, geomOY, geomOW, geomOH, geomVX, geomVY, geomVW, geomVH,
  ]);

  /* FX-2752：切片就绪前冻结手势画面（禁止只有框动）；就绪瞬间只重定基准，
     绝不把未就绪期间累计的一大段位移一次性套上去造成瞬移。 */
  useEffect(() => {
    const wasReady = sliceReady.value > 0;
    sliceReady.value = dragContentReady ? 1 : 0;
    if (!dragContentReady || wasReady) return;
    if (gestureOwner.value === 0 || gestureLive.value !== 0) return;
    if (sgReady) {
      geomOX.value = sgOX;
      geomOY.value = sgOY;
      geomOW.value = sgOW;
      geomOH.value = sgOH;
      geomVX.value = sgVX;
      geomVY.value = sgVY;
      geomVW.value = sgVW;
      geomVH.value = sgVH;
    }
    const mode = gestureMode.value;
    if (mode === 1) {
      dragOriginTx.value = dragOriginTx.value + dragRawX.value;
      dragOriginTy.value = dragOriginTy.value + dragRawY.value;
      dragRawX.value = 0;
      dragRawY.value = 0;
    } else if (mode === 2) {
      resizeOriginX.value = resizeLastX.value;
      resizeOriginY.value = resizeLastY.value;
      resizeLastX.value = 0;
      resizeLastY.value = 0;
      resizeSx.value = resizeSx.value;
    } else if (mode === 3 || mode === 4) {
      pinchBaseRaw.value = pinchRawScale.value || 1;
      rotateBaseDeg.value = rotateRawDeg.value;
    }
    gestureLive.value = mode === 0 ? 0 : 1;
  }, [
    dragContentReady, sliceReady, sgReady, sgOX, sgOY, sgOW, sgOH, sgVX, sgVY, sgVW, sgVH,
    gestureOwner, gestureLive, gestureMode, dragOriginTx, dragOriginTy, dragRawX, dragRawY,
    resizeOriginX, resizeOriginY, resizeLastX, resizeLastY, resizeSx,
    pinchBaseRaw, pinchRawScale, rotateBaseDeg, rotateRawDeg,
    geomOX, geomOY, geomOW, geomOH, geomVX, geomVY, geomVW, geomVH,
  ]);

  /* 切后台/锁屏：若系统未及时回调 onFinalize，也立即清除参考线/锁定并恢复手势起点。 */
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state !== 'background' && state !== 'inactive') return;
      if (gestureOwner.value === 0 && !dragging.value) return;
      resetGestureVisuals();
      onDragCancel();
    });
    return () => sub.remove();
  }, [gestureOwner, dragging, resetGestureVisuals, onDragCancel]);

  const layerId = layer.id;
  const layerLocked = Boolean(layer.locked);
  const commitPosition = useCallback(() => {
    onChange(layerId, movePatchFromCanvas(x.value, y.value, size) as Patch);
  }, [layerId, size, x, y, onChange]);

  const commitTransform = useCallback(() => {
    const patch = transformPatchFromValues(scale.value, rotation.value) as Patch;
    const movedPx = Math.max(Math.abs(x.value - startX.value), Math.abs(y.value - startY.value));
    if (movedPx >= 0.5) {
      Object.assign(patch, movePatchFromCanvas(x.value, y.value, size));
    }
    onChange(layerId, patch);
  }, [layerId, size, x, y, scale, rotation, startX, startY, onChange]);

  /* FX-2752：缩放结束时共享值已经带上最终字号/边界/取整/吸附结果；这里只提交同一组数值，不再二次修正。 */
  const finishResize = useCallback((patch: Patch) => {
    onDragEnd(0, 0);
    onChange(layerId, patch);
  }, [layerId, onChange, onDragEnd]);

  const beginTransform = useCallback(() => {
    liveW.value = 1;
    liveH.value = 1;
    liveFont.value = 1;
    liveShiftX.value = 0;
    liveShiftY.value = 0;
  }, [liveW, liveH, liveFont, liveShiftX, liveShiftY]);

  const gestures = useMemo(() => {
    const withSlop = (g: any) => (hitSlopX > 0 || hitSlopY > 0
      ? g.hitSlop({left: hitSlopX, right: hitSlopX, top: hitSlopY, bottom: hitSlopY})
      : g);
    const resize = (sx: 1 | -1, sy: 1 | -1) =>
      withSlop(Gesture.Pan()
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
            if (sliceReady.value === 1) enterSliceGeometry();
            const gvx = geomVX.value;
            const gvy = geomVY.value;
            const gvw = Math.max(1, geomVW.value);
            const gvh = Math.max(1, geomVH.value);
            resizeVisW.value = gvw;
            resizeVisH.value = gvh;
            resizeAnchorRelX.value = (sx > 0 ? gvx : gvx + gvw) - geomOX.value;
            resizeAnchorRelY.value = (sy > 0 ? gvy : gvy + gvh) - geomOY.value;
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
            resizeLastX.value = 0;
            resizeLastY.value = 0;
            resizeOriginX.value = 0;
            resizeOriginY.value = 0;
            runOnJS(beginTransform)();
            runOnJS(onDragStart)(layerId);
          } catch (err) {
            runOnJS(reportGestureError)(String(err));
          }
        })
        .onUpdate(e => {
          try {
            if (gestureOwner.value !== 2) return;
            resizeLastX.value = e.translationX;
            resizeLastY.value = e.translationY;
            if (sliceReady.value === 0) return;
            gestureLive.value = 1;
            const tx = e.translationX - resizeOriginX.value;
            const ty = e.translationY - resizeOriginY.value;
            const visW = Math.max(1, resizeVisW.value);
            const visH = Math.max(1, resizeVisH.value);
            const anchorRelX = resizeAnchorRelX.value;
            const anchorRelY = resizeAnchorRelY.value;
            let vLine = -1;
            let hLine = -1;
            let kx = 1;
            let ky = 1;
            if (fixedBoxLayer) {
              kx = Math.min(1 / Math.max(0.0001, startW.value), Math.max(0.05 / Math.max(0.0001, startW.value), (startBoxW.value + tx * sx) / Math.max(1, startBoxW.value)));
              ky = Math.min(1 / Math.max(0.0001, startH.value), Math.max(0.05 / Math.max(0.0001, startH.value), (startBoxH.value + ty * sy) / Math.max(1, startBoxH.value)));
              if (snap) {
                const sizeTh = Math.max(SNAP_ENTER_DP, 6);
                const targets = snapTargetsFor(snapInfo.value.boxes, layerId, size);
                const sameW = nearestSameSize(visW * kx, targets.widths, sizeTh);
                const sameH = nearestSameSize(visH * ky, targets.heights, sizeTh);
                if (sameW > 0) {
                  kx = Math.min(1 / Math.max(0.0001, startW.value), Math.max(1e-4, sameW / Math.max(1, visW)));
                  vLine = anchorRelX + sx * visW * kx + startX.value;
                  snapLockVLine.value = -1;
                  snapLockVEdge.value = -1;
                } else {
                  const edgeX = startX.value + anchorRelX + sx * visW * kx;
                  const hitX = nearestSnapWithHysteresis(edgeX, 0, targets.vLines, snapLockVLine.value, snapLockVEdge.value, SNAP_ENTER_DP, SNAP_RELEASE_DP);
                  if (hitX.line >= 0) {
                    kx = ((edgeX + hitX.delta - startX.value - anchorRelX) * sx) / Math.max(1, visW);
                    kx = Math.min(1 / Math.max(0.0001, startW.value), Math.max(0.05 / Math.max(0.0001, startW.value), kx));
                    vLine = hitX.line;
                    snapLockVLine.value = hitX.line;
                    snapLockVEdge.value = hitX.edge;
                  } else {
                    snapLockVLine.value = -1;
                    snapLockVEdge.value = -1;
                  }
                }
                if (sameH > 0) {
                  ky = Math.min(1 / Math.max(0.0001, startH.value), Math.max(1e-4, sameH / Math.max(1, visH)));
                  hLine = anchorRelY + sy * visH * ky + startY.value;
                  snapLockHLine.value = -1;
                  snapLockHEdge.value = -1;
                } else {
                  const edgeY = startY.value + anchorRelY + sy * visH * ky;
                  const hitY = nearestSnapWithHysteresis(edgeY, 0, targets.hLines, snapLockHLine.value, snapLockHEdge.value, SNAP_ENTER_DP, SNAP_RELEASE_DP);
                  if (hitY.line >= 0) {
                    ky = ((edgeY + hitY.delta - startY.value - anchorRelY) * sy) / Math.max(1, visH);
                    ky = Math.min(1 / Math.max(0.0001, startH.value), Math.max(0.05 / Math.max(0.0001, startH.value), ky));
                    hLine = hitY.line;
                    snapLockHLine.value = hitY.line;
                    snapLockHEdge.value = hitY.edge;
                  } else {
                    snapLockHLine.value = -1;
                    snapLockHEdge.value = -1;
                  }
                }
              }
              let shx = (1 - kx) * anchorRelX;
              let shy = (1 - ky) * anchorRelY;
              let cxNorm = Math.min(1, Math.max(0, (startX.value + shx) / size));
              let cyNorm = Math.min(1, Math.max(0, (startY.value + shy) / size));
              liveW.value = kx;
              liveH.value = ky;
              liveShiftX.value = cxNorm * size - startX.value;
              liveShiftY.value = cyNorm * size - startY.value;
            } else {
              /* 文字/数字/独立图标：对角向量投影，等比例连续缩放；横纵主方向不再突变。 */
              const vx = sx * visW;
              const vy = sy * visH;
              const denom = Math.max(1e-6, vx * vx + vy * vy);
              const rawK = 1 + (tx * vx + ty * vy) / denom;
              const minK = Math.max(
                0.05 / Math.max(0.0001, startW.value),
                0.05 / Math.max(0.0001, startH.value),
                boxLayer ? 0.0001 : 8 / Math.max(1, startFont.value),
              );
              const maxK = Math.min(
                1 / Math.max(0.0001, startW.value),
                1 / Math.max(0.0001, startH.value),
                boxLayer ? 100 : 200 / Math.max(1, startFont.value),
              );
              let k = Math.min(maxK, Math.max(minK, rawK));
              if (snap) {
                const sizeTh = Math.max(SNAP_ENTER_DP, 6);
                const targets = snapTargetsFor(snapInfo.value.boxes, layerId, size);
                const rawW = visW * k;
                const rawH = visH * k;
                const sameW = nearestSameSize(rawW, targets.widths, sizeTh);
                const sameH = nearestSameSize(rawH, targets.heights, sizeTh);
                const dW = sameW > 0 ? Math.abs(sameW - rawW) : sizeTh + 1;
                const dH = sameH > 0 ? Math.abs(sameH - rawH) : sizeTh + 1;
                if (sameW > 0 && dW <= dH) {
                  k = Math.min(maxK, Math.max(minK, sameW / Math.max(1, visW)));
                  vLine = startX.value + anchorRelX + sx * visW * k;
                  snapLockVLine.value = -1;
                  snapLockVEdge.value = -1;
                } else if (sameH > 0) {
                  k = Math.min(maxK, Math.max(minK, sameH / Math.max(1, visH)));
                  hLine = startY.value + anchorRelY + sy * visH * k;
                  snapLockHLine.value = -1;
                  snapLockHEdge.value = -1;
                } else if (Math.abs(tx) * 2 >= Math.abs(ty)) {
                  const edgeX = startX.value + anchorRelX + sx * visW * k;
                  const hitX = nearestSnapWithHysteresis(edgeX, 0, targets.vLines, snapLockVLine.value, snapLockVEdge.value, SNAP_ENTER_DP, SNAP_RELEASE_DP);
                  if (hitX.line >= 0) {
                    k = ((edgeX + hitX.delta - startX.value - anchorRelX) * sx) / Math.max(1, visW);
                    k = Math.min(maxK, Math.max(minK, k));
                    vLine = hitX.line;
                    snapLockVLine.value = hitX.line;
                    snapLockVEdge.value = hitX.edge;
                  } else {
                    snapLockVLine.value = -1;
                    snapLockVEdge.value = -1;
                  }
                } else {
                  const edgeY = startY.value + anchorRelY + sy * visH * k;
                  const hitY = nearestSnapWithHysteresis(edgeY, 0, targets.hLines, snapLockHLine.value, snapLockHEdge.value, SNAP_ENTER_DP, SNAP_RELEASE_DP);
                  if (hitY.line >= 0) {
                    k = ((edgeY + hitY.delta - startY.value - anchorRelY) * sy) / Math.max(1, visH);
                    k = Math.min(maxK, Math.max(minK, k));
                    hLine = hitY.line;
                    snapLockHLine.value = hitY.line;
                    snapLockHEdge.value = hitY.edge;
                  } else {
                    snapLockHLine.value = -1;
                    snapLockHEdge.value = -1;
                  }
                }
              }
              const shx = (1 - k) * anchorRelX;
              const shy = (1 - k) * anchorRelY;
              const cxNorm = Math.min(1, Math.max(0, (startX.value + shx) / size));
              const cyNorm = Math.min(1, Math.max(0, (startY.value + shy) / size));
              liveFont.value = k;
              liveShiftX.value = cxNorm * size - startX.value;
              liveShiftY.value = cyNorm * size - startY.value;
            }
            guideV.value = vLine;
            guideH.value = hLine;
          } catch (err) {
            runOnJS(reportGestureError)(String(err));
          }
        })
        .onEnd((_e, success) => {
          try {
            if (!success || gestureOwner.value !== 2) return;
            if (sliceReady.value === 0) {
              resetGestureVisuals();
              runOnJS(onDragCancel)();
              return;
            }
            const moved = Math.max(Math.abs(resizeLastX.value - resizeOriginX.value), Math.abs(resizeLastY.value - resizeOriginY.value));
            if (moved < 0.5) {
              resetGestureVisuals();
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
            if (fixedBoxLayer) {
              const kx = liveW.value;
              const ky = liveH.value;
              const nw = Math.min(1, Math.max(0.05, startW.value * kx));
              const nh = Math.min(1, Math.max(0.05, startH.value * ky));
              const ncx = Math.min(1, Math.max(0, (startX.value + liveShiftX.value) / size));
              const ncy = Math.min(1, Math.max(0, (startY.value + liveShiftY.value) / size));
              runOnJS(finishResize)({x: ncx, y: ncy, w: nw, h: nh});
            } else {
              const k = liveFont.value;
              const fs = boxLayer
                ? Math.max(1, startFont.value)
                : Math.min(200, Math.max(8, startFont.value * k));
              const kApplied = boxLayer ? k : fs / Math.max(1, startFont.value);
              const nw = Math.min(1, Math.max(0.05, startW.value * kApplied));
              const nh = Math.min(1, Math.max(0.05, startH.value * kApplied));
              const ncx = Math.min(1, Math.max(0, (startX.value + liveShiftX.value) / size));
              const ncy = Math.min(1, Math.max(0, (startY.value + liveShiftY.value) / size));
              liveFont.value = kApplied;
              const patch: Patch = boxLayer
                ? {x: ncx, y: ncy, w: nw, h: nh}
                : {x: ncx, y: ncy, w: nw, h: nh, fontSize: fs};
              runOnJS(finishResize)(patch);
            }
          } catch (err) {
            runOnJS(reportGestureError)(String(err));
          }
        })
        .onFinalize((_e, success) => {
          try {
            if (!success && gestureOwner.value === 2) {
              resetGestureVisuals();
              runOnJS(onDragCancel)();
            }
          } catch (err) {
            runOnJS(reportGestureError)(String(err));
          }
        }));

    const pan = withSlop(Gesture.Pan()
      .minDistance(DRAG_ACTIVATE_DP)
      .maxPointers(1)
      .onBegin(() => {
        try {
          if (gestureOwner.value === 0 && phase.value === INTERACTION_PHASE.IDLE) {
            phase.value = INTERACTION_PHASE.PRESSED;
          }
        } catch (err) {
          runOnJS(reportGestureError)(String(err));
        }
      })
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
          if (sliceReady.value === 1) enterSliceGeometry();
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
          resizeLastX.value = 0;
          resizeLastY.value = 0;
          liveW.value = 1;
          liveH.value = 1;
          liveFont.value = 1;
          liveShiftX.value = 0;
          liveShiftY.value = 0;
          runOnJS(onSelect)(layerId);
          runOnJS(beginTransform)();
          runOnJS(onDragStart)(layerId);
        } catch (err) {
          runOnJS(reportGestureError)(String(err));
        }
      })
      .onUpdate(e => {
        try {
          if (gestureOwner.value !== 1) return;
          const tx = e.translationX - dragOriginTx.value;
          const ty = e.translationY - dragOriginTy.value;
          dragRawX.value = tx;
          dragRawY.value = ty;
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
            /* 吸附用同一份可见几何：选框中心/边缘 = 设计中心 + 可见边界相对设计中心的偏移。 */
            const visCenterOffX = geomVX.value + geomVW.value / 2 - geomOX.value;
            const visCenterOffY = geomVY.value + geomVH.value / 2 - geomOY.value;
            const halfW = Math.max(0.5, geomVW.value / 2);
            const halfH = Math.max(0.5, geomVH.value / 2);
            const hitX = nearestSnapWithHysteresis(
              rawX + visCenterOffX, halfW, targets.vLines,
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
              rawY + visCenterOffY, halfH, targets.hLines,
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
          x.value = Math.min(size, Math.max(0, nx));
          y.value = Math.min(size, Math.max(0, ny));
          guideV.value = vLine;
          guideH.value = hLine;
        } catch (err) {
          runOnJS(reportGestureError)(String(err));
        }
      })
      .onEnd((_e, success) => {
        try {
          if (!success || gestureOwner.value !== 1) return;
          if (sliceReady.value === 0) {
            resetGestureVisuals();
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
        }
      })
      .onFinalize((_e, success) => {
        try {
          if (!success && gestureOwner.value === 1) {
            resetGestureVisuals();
            runOnJS(onDragCancel)();
          } else if (gestureOwner.value === 0 && phase.value === INTERACTION_PHASE.PRESSED) {
            phase.value = INTERACTION_PHASE.IDLE;
          }
        } catch (err) {
          runOnJS(reportGestureError)(String(err));
        }
      }));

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
              if (sliceReady.value === 1) enterSliceGeometry();
              runOnJS(beginTransform)();
              runOnJS(onSelect)(layerId);
              runOnJS(onDragStart)(layerId);
            } else {
              startScale.value = scale.value;
              startRotation.value = rotation.value;
            }
          }
          pinchRawScale.value = 1;
          pinchBaseRaw.value = 1;
          rotateRawDeg.value = 0;
          rotateBaseDeg.value = 0;
          pinchActive.value = 1;
          gestureOwner.value = 3;
          gestureMode.value = 3;
          gestureLive.value = 0;
          dragging.value = true;
          phase.value = INTERACTION_PHASE.TRANSFORMING;
          guideV.value = -1;
          guideH.value = -1;
          snapLockVLine.value = -1;
          snapLockVEdge.value = -1;
          snapLockHLine.value = -1;
          snapLockHEdge.value = -1;
        } catch (err) {
          runOnJS(reportGestureError)(String(err));
        }
      })
      .onUpdate(e => {
        try {
          if (gestureOwner.value !== 3 && gestureOwner.value !== 4) return;
          if (pinchActive.value !== 1) return;
          pinchRawScale.value = e.scale;
          if (sliceReady.value === 0) return;
          gestureLive.value = 1;
          const factor = e.scale / Math.max(0.01, pinchBaseRaw.value);
          scale.value = Math.min(3, Math.max(0.5, startScale.value * factor));
        } catch (err) {
          runOnJS(reportGestureError)(String(err));
        }
      })
      .onEnd((_e, success) => {
        try {
          if (!success || pinchActive.value !== 1) return;
          if (sliceReady.value === 0) {
            pinchActive.value = 0;
            if (gestureOwner.value === 3) {
              rotateActive.value = 0;
              resetGestureVisuals();
              runOnJS(onDragCancel)();
            }
            return;
          }
          if (gestureOwner.value === 4) {
            pinchActive.value = 0;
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
        }
      })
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
                resetGestureVisuals();
                runOnJS(onDragCancel)();
              }
            } else if (gestureOwner.value === 4) {
              scale.value = startScale.value;
            }
          }
        } catch (err) {
          runOnJS(reportGestureError)(String(err));
        }
      });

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
              if (sliceReady.value === 1) enterSliceGeometry();
              runOnJS(beginTransform)();
              runOnJS(onSelect)(layerId);
              runOnJS(onDragStart)(layerId);
            } else {
              startRotation.value = rotation.value;
              startScale.value = scale.value;
            }
            rotateRawDeg.value = 0;
            rotateBaseDeg.value = 0;
          } else if (owner === 3) {
            startRotation.value = rotation.value;
            rotateRawDeg.value = 0;
            rotateBaseDeg.value = 0;
          }
          rotateActive.value = 1;
          gestureOwner.value = 4;
          gestureMode.value = 4;
          gestureLive.value = 0;
          dragging.value = true;
          phase.value = INTERACTION_PHASE.TRANSFORMING;
          guideV.value = -1;
          guideH.value = -1;
          snapLockVLine.value = -1;
          snapLockVEdge.value = -1;
          snapLockHLine.value = -1;
          snapLockHEdge.value = -1;
        } catch (err) {
          runOnJS(reportGestureError)(String(err));
        }
      })
      .onUpdate(e => {
        try {
          if (gestureOwner.value !== 3 && gestureOwner.value !== 4) return;
          if (rotateActive.value !== 1) return;
          const rawDeg = (e.rotation * 180) / Math.PI;
          rotateRawDeg.value = rawDeg;
          if (sliceReady.value === 0) return;
          gestureLive.value = 1;
          const raw = startRotation.value + (rawDeg - rotateBaseDeg.value);
          const snapped = Math.round(raw / 15) * 15;
          rotation.value = Math.abs(raw - snapped) < 6 ? snapped : raw;
        } catch (err) {
          runOnJS(reportGestureError)(String(err));
        }
      })
      .onEnd((_e, success) => {
        try {
          if (!success || rotateActive.value !== 1) return;
          if (sliceReady.value === 0) {
            rotateActive.value = 0;
            if (gestureOwner.value === 4) {
              pinchActive.value = 0;
              resetGestureVisuals();
              runOnJS(onDragCancel)();
            }
            return;
          }
          if (gestureOwner.value === 3) {
            rotateActive.value = 0;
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
        }
      })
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
                resetGestureVisuals();
                runOnJS(onDragCancel)();
              }
            } else if (gestureOwner.value === 3) {
              rotation.value = startRotation.value;
            }
          }
        } catch (err) {
          runOnJS(reportGestureError)(String(err));
        }
      });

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
        }
      }));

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
        }
      }));

    return {
      gesture: layer.locked ? lockedTap : Gesture.Simultaneous(Gesture.Race(pan, tap), pinch, rotate),
      gTL: layer.locked ? null : resize(-1, -1),
      gTR: layer.locked ? null : resize(1, -1),
      gBL: layer.locked ? null : resize(-1, 1),
      gBR: layer.locked ? null : resize(1, 1),
    };
  }, [
    layerId, layerLocked, layer.fontSize, size, fixedBoxLayer, boxLayer, uniformResize,
    boxW, boxH, normW, normH, hitSlopX, hitSlopY, snap, snapInfo,
    guideV, guideH, snapLockVLine, snapLockVEdge, snapLockHLine, snapLockHEdge,
    dragging, startW, startH, startFont, startBoxW, startBoxH, liveW, liveH, liveFont,
    liveShiftX, liveShiftY, sliceReady, dragRawX, dragRawY, dragOriginTx, dragOriginTy,
    resizeLastX, resizeLastY, resizeOriginX, resizeOriginY, resizeSx, resizeSy,
    resizeVisW, resizeVisH, resizeAnchorRelX, resizeAnchorRelY,
    pinchRawScale, pinchBaseRaw, rotateRawDeg, rotateBaseDeg, gestureMode, gestureOwner, phase,
    pinchActive, rotateActive, gestureLive,
    geomOX, geomOY, geomOW, geomOH, geomVX, geomVY, geomVW, geomVH,
    startX, startY, x, y, startScale, scale, startRotation, rotation,
    onSelect, onDragStart, onDragEnd, onDragCancel, commitPosition, commitTransform,
    beginTransform, finishResize, resetGestureVisuals, enterSliceGeometry,
  ]);
  const {gesture, gTL, gTR, gBL, gBR} = gestures;

  /* 内容切片变换：与选框共用 x/y/liveShift/liveK/scale/rotation；不再有 externalGeom/resizeFreeze
     两套额外几何叠加（避免双倍缩放、松手回弹和新旧 props 交错）。 */
  const anim = useAnimatedStyle(() => {
    const bakedScale = origin.scale || 1;
    const relScale = scale.value / bakedScale;
    const relRotation = rotation.value - (origin.rotation || 0);
    const liveKx = fixedBoxLayer ? liveW.value : liveFont.value;
    const liveKy = fixedBoxLayer ? liveH.value : liveFont.value;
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

  /* 选框几何：唯一真源 frameMetrics（与内容同一变换矩阵；四边固定 2.5dp 留白，形状/图片 0 留白）。 */
  const frameMetrics = useDerivedValue<FrameMetrics>(() => {
    const bakedScale = origin.scale || 1;
    const relScale = scale.value / bakedScale;
    const relRot = rotation.value - (origin.rotation || 0);
    const scaleX = (fixedBoxLayer ? liveW.value : liveFont.value) * relScale;
    const scaleY = (fixedBoxLayer ? liveH.value : liveFont.value) * relScale;
    const ox = geomOX.value;
    const oy = geomOY.value;
    const vx = geomVX.value;
    const vy = geomVY.value;
    const vw = geomVW.value;
    const vh = geomVH.value;
    const vcx = vx + vw / 2;
    const vcy = vy + vh / 2;
    const dx = (vcx - ox) * scaleX;
    const dy = (vcy - oy) * scaleY;
    const rad = relRot * Math.PI / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const cx = x.value + liveShiftX.value + dx * cos - dy * sin;
    const cy = y.value + liveShiftY.value + dx * sin + dy * cos;
    return {
      cx,
      cy,
      w: Math.max(1, Math.abs(vw * scaleX) + selectionPad * 2),
      h: Math.max(1, Math.abs(vh * scaleY) + selectionPad * 2),
      deg: relRot,
    };
  });

  /* 选框四边：长度随框变，粗细永远 1.5px、不圆角夸张；不用 width/height layout 动画。 */
  const topEdgeStyle = useAnimatedStyle(() => {
    const f = frameMetrics.value;
    const rad = f.deg * Math.PI / 180;
    const sin = Math.sin(rad);
    const cos = Math.cos(rad);
    return {transform: [
      {translateX: f.cx + (f.h / 2) * sin - 0.5},
      {translateY: f.cy - (f.h / 2) * cos - 0.75},
      {rotate: `${f.deg}deg`},
      {scaleX: Math.max(1, f.w)},
    ]};
  });
  const bottomEdgeStyle = useAnimatedStyle(() => {
    const f = frameMetrics.value;
    const rad = f.deg * Math.PI / 180;
    const sin = Math.sin(rad);
    const cos = Math.cos(rad);
    return {transform: [
      {translateX: f.cx - (f.h / 2) * sin - 0.5},
      {translateY: f.cy + (f.h / 2) * cos - 0.75},
      {rotate: `${f.deg}deg`},
      {scaleX: Math.max(1, f.w)},
    ]};
  });
  const leftEdgeStyle = useAnimatedStyle(() => {
    const f = frameMetrics.value;
    const rad = f.deg * Math.PI / 180;
    const sin = Math.sin(rad);
    const cos = Math.cos(rad);
    return {transform: [
      {translateX: f.cx - (f.w / 2) * cos - 0.75},
      {translateY: f.cy - (f.w / 2) * sin - 0.5},
      {rotate: `${f.deg}deg`},
      {scaleY: Math.max(1, f.h)},
    ]};
  });
  const rightEdgeStyle = useAnimatedStyle(() => {
    const f = frameMetrics.value;
    const rad = f.deg * Math.PI / 180;
    const sin = Math.sin(rad);
    const cos = Math.cos(rad);
    return {transform: [
      {translateX: f.cx + (f.w / 2) * cos - 0.75},
      {translateY: f.cy + (f.w / 2) * sin - 0.5},
      {rotate: `${f.deg}deg`},
      {scaleY: Math.max(1, f.h)},
    ]};
  });

  const guideVStyle = useAnimatedStyle(() => ({
    opacity: guideV.value >= 0 ? 1 : 0,
    transform: [{translateX: guideV.value}, {translateY: 0}],
  }));
  const guideHStyle = useAnimatedStyle(() => ({
    opacity: guideH.value >= 0 ? 1 : 0,
    transform: [{translateX: 0}, {translateY: guideH.value}],
  }));

  /* 切片预解码：选中后就把切片 Image 常驻挂载（opacity 0），onLoad 才允许显示。 */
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
        <View
          pointerEvents="none"
          style={[StyleSheet.absoluteFillObject, styles.selectionOverlay]}
          accessibilityLabel={`canvas-selection:${layerId}:selection-only`}>
          <Animated.View style={[styles.edgeH, topEdgeStyle]} />
          <Animated.View style={[styles.edgeH, bottomEdgeStyle]} />
          <Animated.View style={[styles.edgeV, leftEdgeStyle]} />
          <Animated.View style={[styles.edgeV, rightEdgeStyle]} />
        </View>
      ) : null}
      {selected && handles && !layerLocked ? (
        <>
          <CornerHandle gesture={gTL} metrics={frameMetrics} sx={-1} sy={-1} />
          <CornerHandle gesture={gTR} metrics={frameMetrics} sx={1} sy={-1} />
          <CornerHandle gesture={gBL} metrics={frameMetrics} sx={-1} sy={1} />
          <CornerHandle gesture={gBR} metrics={frameMetrics} sx={1} sy={1} />
        </>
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
  && a.paintBounds === b.paintBounds
  && a.dragSpriteActive === b.dragSpriteActive && a.dragContentReady === b.dragContentReady
  && a.settleActive === b.settleActive
  && a.snap === b.snap && a.snapInfo === b.snapInfo
  && a.onSpriteDecoded === b.onSpriteDecoded
));

const styles = StyleSheet.create({
  base: {backgroundColor: colors.panel2, overflow: 'hidden'},
  baseTransparent: {backgroundColor: 'transparent'},
  deselect: {zIndex: 1},
  dragOver: {zIndex: 99999},
  layer: {position: 'absolute', left: 0, top: 0},
  selectionOverlay: {zIndex: 100000},
  edgeH: {position: 'absolute', left: 0, top: 0, width: 1, height: 1.5, backgroundColor: colors.accent},
  edgeV: {position: 'absolute', left: 0, top: 0, width: 1.5, height: 1, backgroundColor: colors.accent},
  guideV: {position: 'absolute', left: 0, top: 0, width: 2, backgroundColor: colors.accent, zIndex: 100002},
  guideH: {position: 'absolute', left: 0, top: 0, height: 2, backgroundColor: colors.accent, zIndex: 100002},
  handleTouch: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 100001,
  },
  handle: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: colors.surface,
    borderWidth: 2,
    borderColor: colors.accent,
  },
});