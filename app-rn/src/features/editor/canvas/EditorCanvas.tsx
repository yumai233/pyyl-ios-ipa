import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Image, Pressable as RNPressable, StyleSheet, View} from 'react-native';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
} from 'react-native-reanimated';
import {Gesture, GestureDetector} from 'react-native-gesture-handler';
import {colors, radius} from '../../../design/tokens';
import type {EditorDesign, Layer} from '../../../domain/types';
import {hitSizeOfLayer, hitZIndexOf, nearestDragSizeTarget} from '../../../editor-core/SimpleHit.mjs';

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
  /** true = 底图和切片都已解码，允许把切片显示出来（之前保持隐藏，绝不露半张图）。 */
  dragSpriteActive?: boolean;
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
  dragSpriteActive = false,
  onSpriteDecoded,
  settleActive = false,
  snap = false,
  onDragStart,
  onDragEnd,
  onDragCancel,
}: Props) {
  const cb = useRef({onSelect, onChange, onDragStart, onDragEnd, onDragCancel, onSpriteDecoded});
  cb.current = {onSelect, onChange, onDragStart, onDragEnd, onDragCancel, onSpriteDecoded};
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
      const hit = hitSizeOfLayer(item);
      const w = Math.max(1, hit.w * size);
      const h = Math.max(1, hit.h * size);
      boxes.push({
        id: String(item.id || ''),
        cx: item.x * size,
        cy: item.y * size,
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
            dragSpriteActive={selectedId === layer.id ? dragSpriteActive : false}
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

/** FX-2658：当次手势的吸附目标（画布边/中心 + 其它可见层的边/中心 + 同尺寸宽高）。 */
function snapTargetsFor(
  boxes: SnapInfo['boxes'],
  excludeId: string,
  size: number,
): {vLines: number[]; hLines: number[]; widths: number[]; heights: number[]} {
  'worklet';
  const vLines: number[] = [size / 2, 0, size];
  const hLines: number[] = [size / 2, 0, size];
  const widths: number[] = [];
  const heights: number[] = [];
  for (let i = 0; i < boxes.length; i += 1) {
    const b = boxes[i];
    if (!b || b.id === excludeId) continue;
    vLines.push(b.cx - b.w / 2, b.cx, b.cx + b.w / 2);
    hLines.push(b.cy - b.h / 2, b.cy, b.cy + b.h / 2);
    widths.push(b.w);
    heights.push(b.h);
  }
  return {vLines, hLines, widths, heights};
}

/** FX-2658：吸附线命中（在 UI 线程 worklet 里跑，保证拖动/改尺寸实时跟手）。 */
function nearestSnapDelta(candidates: number[], lines: number[], threshold: number): {delta: number; line: number} {
  'worklet';
  let delta = 0;
  let best = threshold + 1;
  let line = -1;
  for (let i = 0; i < candidates.length; i += 1) {
    for (let j = 0; j < lines.length; j += 1) {
      const diff = lines[j] - candidates[i];
      const abs = diff < 0 ? -diff : diff;
      if (abs <= threshold && abs < best) {
        best = abs;
        delta = diff;
        line = lines[j];
      }
    }
  }
  return {delta, line};
}

/** FX-2658：同尺寸吸附（对齐其它元素的宽/高）。 */
function nearestSameSize(proposed: number, sizes: number[], threshold: number): number {
  'worklet';
  let best = 0;
  let bestAbs = threshold + 1;
  for (let i = 0; i < sizes.length; i += 1) {
    const diff = sizes[i] - proposed;
    const abs = diff < 0 ? -diff : diff;
    if (abs <= threshold && abs < bestAbs) {
      bestAbs = abs;
      best = sizes[i];
    }
  }
  return best;
}

function DraggableLayer({
  layer,
  size,
  zIndex = 20,
  selected,
  contentProvider = 'selection-only',
  dragSpriteUri = null,
  dragSpriteActive = false,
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
  dragSpriteActive?: boolean;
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
  const x = useSharedValue(layer.x * size);
  const y = useSharedValue(layer.y * size);
  const scale = useSharedValue(layer.scale);
  const rotation = useSharedValue(layer.rotation);
  /* 2026-12-19：撤销/重做、外部布局修正、第 3↔4 步切换后 layer props 会变；
     shared value 只在挂载时读一次会让选框停在旧位置、和引擎里的元素分家。
     props 同步回 shared value（拖动结束时 commit 也会落到同一坐标，不跳）。 */
  useEffect(() => {
    x.value = layer.x * size;
    y.value = layer.y * size;
    scale.value = layer.scale;
    rotation.value = layer.rotation;
  }, [layer.x, layer.y, layer.scale, layer.rotation, size, x, y, scale, rotation]);
  const dragging = useSharedValue(false);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);
  const startScale = useSharedValue(1);
  const startRotation = useSharedValue(0);
  /* FX-2664：命中盒/选框/拖动提交共用同一套「真实内容尺寸」（缺 w/h 的时间/日期/文字不再固定 0.22）。 */
  const hitBox = hitSizeOfLayer(layer);
  const normW = hitBox.w;
  const normH = hitBox.h;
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
  const sliceReady = useSharedValue(dragSpriteActive ? 1 : 0);
  const dragRawX = useSharedValue(0);
  const dragRawY = useSharedValue(0);
  const resizeRawX = useSharedValue(0);
  const resizeRawY = useSharedValue(0);
  const resizeSx = useSharedValue(1);
  const resizeSy = useSharedValue(1);
  /* 0 = idle；1 = 拖动；2 = 改尺寸（切片晚到好时按当前手势补上位移/缩放） */
  const gestureMode = useSharedValue(0);
  /* FX-2716：同一时刻只让一个手势驱动父层拖动状态（单指拖/双指缩放/旋转/四角把手互不打架）。
     0 = 无；1 = 拖动；2 = 改尺寸；3 = 双指缩放；4 = 旋转。 */
  const gestureOwner = useSharedValue(0);
  /* 双指缩放/旋转可能同时进行：谁先松手先别结束拖动会话，等另一个也松手再一次性提交。 */
  const pinchActive = useSharedValue(0);
  const rotateActive = useSharedValue(0);
  /* FX-2706：手势已经开始更新 x/y 或 liveW/H（不再等切片就绪才动框）。 */
  const gestureLive = useSharedValue(0);
  /* FX-2658：吸附参考线（画布 px；-1 = 不显示）。 */
  const guideV = useSharedValue(-1);
  const guideH = useSharedValue(-1);
  const [decodedSpriteUri, setDecodedSpriteUri] = useState<string | null>(null);
  /* 切片是哪一份几何渲染出来的：拖完 commit 后 layer.x/w 会变，但旧切片还是按旧几何画，
     必须继续用切片自己的原点定位，否则松手到新整帧回来之间内容会错位/消失。 */
  const [spriteMeta, setSpriteMeta] = useState<{uri: string; x: number; y: number; w: number; h: number; scale: number; rotation: number; fontSize: number} | null>(null);
  const latestSpriteUri = useRef<string | null>(dragSpriteUri);
  latestSpriteUri.current = dragSpriteUri;
  useEffect(() => {
    if (!dragSpriteUri) {
      setSpriteMeta(null);
      return;
    }
    setSpriteMeta(prev => (prev && prev.uri === dragSpriteUri
      ? prev
      : {uri: dragSpriteUri, x: layer.x, y: layer.y, w: normW, h: normH, scale: layer.scale, rotation: layer.rotation, fontSize: layer.fontSize}));
  }, [dragSpriteUri, layer.x, layer.y, normW, normH, layer.scale, layer.rotation, layer.fontSize]);
  const origin = spriteMeta && spriteMeta.uri === dragSpriteUri
    ? spriteMeta
    : {uri: dragSpriteUri || '', x: layer.x, y: layer.y, w: normW, h: normH, scale: layer.scale, rotation: layer.rotation, fontSize: layer.fontSize};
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
    sliceReady.value = dragSpriteActive ? 1 : 0;
    if (!dragSpriteActive && !wasReady) return;
    if (dragSpriteActive && !wasReady) {
      /* 切片晚到：把已经累计的手指位移/缩放一次性补上（仅当手势还没有逐帧更新过时）。
         FX-2706：onUpdate 已经不再等待切片，因此正常拖动不会再走到这里，框从第一帧就跟手。 */
      if (gestureLive.value === 0) {
        if (gestureMode.value === 1) {
          x.value = startX.value + dragRawX.value;
          y.value = startY.value + dragRawY.value;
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
      }
      }
    }
  }, [dragSpriteActive, sliceReady, gestureMode, x, y, startX, startY, dragRawX, dragRawY,
    resizeRawX, resizeRawY, resizeSx, resizeSy, liveW, liveH, liveFont, liveShiftX, liveShiftY,
    startBoxW, startBoxH, startW, startH, startFont, size, boxLayer]);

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
  const commit = useCallback(() => {
    const nx = x.value / size;
    const ny = y.value / size;
    onChange(layerId, {
      x: Math.abs(nx - 0.5) < 0.02 ? 0.5 : Math.min(1, Math.max(0, nx)),
      y: Math.abs(ny - 0.5) < 0.02 ? 0.5 : Math.min(1, Math.max(0, ny)),
      scale: scale.value,
      rotation: rotation.value,
    });
  }, [layerId, size, x, y, scale, rotation, onChange]);

  const finishResize = useCallback((patch: Patch, info: ResizeFreeze) => {
    sawSettleRef.current = false;
    setResizeFreeze(info);
    onDragEnd(0, 0);
    onChange(layerId, patch);
  }, [layerId, onChange, onDragEnd]);

  /* FX-2664：对齐开启后拖动时吸附了同尺寸 —— 松手把 w/h（文字类连 fontSize）一并落盘，
     并复用改尺寸那套「冻结旧盒 × 最终缩放」等新整帧上屏，避免先缩回旧尺寸再跳一下。 */
  const finishDragSnap = useCallback((dx: number, dy: number) => {
    const nx = x.value / size;
    const ny = y.value / size;
    const cx = Math.abs(nx - 0.5) < 0.02 ? 0.5 : Math.min(1, Math.max(0, nx));
    const cy = Math.abs(ny - 0.5) < 0.02 ? 0.5 : Math.min(1, Math.max(0, ny));
    const baseW = startBoxW.value;
    const baseH = startBoxH.value;
    let kx = boxLayer ? liveW.value : liveFont.value;
    let ky = boxLayer ? liveH.value : liveFont.value;
    let patch: Patch = {x: cx, y: cy, scale: scale.value, rotation: rotation.value};
    if (boxLayer) {
      const nw = Math.min(1, Math.max(0.05, startW.value * liveW.value));
      const nh = Math.min(1, Math.max(0.05, startH.value * liveH.value));
      kx = nw / Math.max(0.0001, startW.value);
      ky = nh / Math.max(0.0001, startH.value);
      liveW.value = kx;
      liveH.value = ky;
      patch = {...patch, w: nw, h: nh};
    } else {
      const fs = Math.min(200, Math.max(8, startFont.value * liveFont.value));
      const k = fs / Math.max(1, startFont.value);
      const nw = Math.min(1, Math.max(0.05, startW.value * k));
      const nh = Math.min(1, Math.max(0.05, startH.value * k));
      kx = k;
      ky = k;
      liveFont.value = k;
      patch = {...patch, w: nw, h: nh, fontSize: fs};
    }
    sawSettleRef.current = false;
    setResizeFreeze({boxW: baseW, boxH: baseH, kx, ky, nx: cx, ny: cy});
    onDragEnd(dx, dy);
    onChange(layerId, patch);
  }, [boxLayer, layerId, onChange, onDragEnd, liveFont, liveH, liveW, rotation, scale, size,
    startBoxH, startBoxW, startFont, startH, startW, x, y]);

  const beginTransform = useCallback(() => {
    sawSettleRef.current = false;
    setResizeFreeze(null);
    resetLiveResize();
  }, [resetLiveResize]);

  const gestures = useMemo(() => {
    const resize = (sx: 1 | -1, sy: 1 | -1) =>
      Gesture.Pan()
        /* FX-2691：把手改尺寸故意按住就动，不要等系统 touchSlop（约 8dp）才更新 —— 以前前几像素
           框完全不动、然后一跳，主观就是「调整框大小有延迟」。 */
        .minDistance(1)
        .onBegin(() => {
      try {
          runOnJS(onSelect)(layerId);
        } catch {}
    })
        .onStart(() => {
      try {
          dragging.value = true;
          gestureMode.value = 2;
          gestureOwner.value = 2;
          gestureLive.value = 0;
          guideV.value = -1;
          guideH.value = -1;
          resizeSx.value = sx;
          resizeSy.value = sy;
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
        } catch {}
    })
        .onUpdate(e => {
      try {
          resizeRawX.value = e.translationX;
          resizeRawY.value = e.translationY;
          /* FX-2706：框不等切片解码 —— 一跟手就更新 liveW/H/偏移，元素像素切片到了会
             按同一组 shared value 直接绘制，不再「按半天把手框不动」。 */
          gestureLive.value = 1;
          {
            let vLine = -1;
            let hLine = -1;
            if (boxLayer) {
              liveW.value = Math.max(0.15, 1 + (e.translationX * sx) / size / Math.max(0.05, startW.value));
              liveH.value = Math.max(0.15, 1 + (e.translationY * sy) / size / Math.max(0.05, startH.value));
              if (snap) {
                const th = Math.max(6, size * 0.03);
                const targets = snapTargetsFor(snapInfo.value.boxes, layerId, size);
                const rawW = startBoxW.value * liveW.value;
                const rawH = startBoxH.value * liveH.value;
                const sameW = nearestSameSize(rawW, targets.widths, th);
                const sameH = nearestSameSize(rawH, targets.heights, th);
                if (sameW > 0) {
                  liveW.value = Math.max(0.15, sameW / Math.max(1, startBoxW.value));
                  vLine = sx > 0 ? x.value - startBoxW.value / 2 + sameW : x.value + startBoxW.value / 2 - sameW;
                } else {
                  const edgeX = x.value + sx * startBoxW.value * (liveW.value - 0.5);
                  const hitX = nearestSnapDelta([edgeX], targets.vLines, th);
                  if (hitX.line >= 0) {
                    liveW.value = Math.max(0.15, ((edgeX + hitX.delta - x.value) * sx) / Math.max(1, startBoxW.value) + 0.5);
                    vLine = hitX.line;
                  }
                }
                if (sameH > 0) {
                  liveH.value = Math.max(0.15, sameH / Math.max(1, startBoxH.value));
                  hLine = sy > 0 ? y.value - startBoxH.value / 2 + sameH : y.value + startBoxH.value / 2 - sameH;
                } else {
                  const edgeY = y.value + sy * startBoxH.value * (liveH.value - 0.5);
                  const hitY = nearestSnapDelta([edgeY], targets.hLines, th);
                  if (hitY.line >= 0) {
                    liveH.value = Math.max(0.15, ((edgeY + hitY.delta - y.value) * sy) / Math.max(1, startBoxH.value) + 0.5);
                    hLine = hitY.line;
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
                const th = Math.max(6, size * 0.03);
                const targets = snapTargetsFor(snapInfo.value.boxes, layerId, size);
                const rawW = startBoxW.value * liveFont.value;
                const rawH = startBoxH.value * liveFont.value;
                const sameW = nearestSameSize(rawW, targets.widths, th);
                const sameH = nearestSameSize(rawH, targets.heights, th);
                const dW = sameW > 0 ? Math.abs(sameW - rawW) : th + 1;
                const dH = sameH > 0 ? Math.abs(sameH - rawH) : th + 1;
                if (sameW > 0 && dW <= dH) {
                  liveFont.value = Math.max(0.4, sameW / Math.max(1, startBoxW.value));
                  vLine = sx > 0 ? x.value - startBoxW.value / 2 + sameW : x.value + startBoxW.value / 2 - sameW;
                } else if (sameH > 0) {
                  liveFont.value = Math.max(0.4, sameH / Math.max(1, startBoxH.value));
                  hLine = sy > 0 ? y.value - startBoxH.value / 2 + sameH : y.value + startBoxH.value / 2 - sameH;
                } else if (Math.abs(e.translationX) * 2 >= Math.abs(e.translationY)) {
                  const edgeX = x.value + sx * startBoxW.value * (liveFont.value - 0.5);
                  const hitX = nearestSnapDelta([edgeX], targets.vLines, th);
                  if (hitX.line >= 0) {
                    liveFont.value = Math.max(0.4, ((edgeX + hitX.delta - x.value) * sx) / Math.max(1, startBoxW.value) + 0.5);
                    vLine = hitX.line;
                  }
                } else {
                  const edgeY = y.value + sy * startBoxH.value * (liveFont.value - 0.5);
                  const hitY = nearestSnapDelta([edgeY], targets.hLines, th);
                  if (hitY.line >= 0) {
                    liveFont.value = Math.max(0.4, ((edgeY + hitY.delta - y.value) * sy) / Math.max(1, startBoxH.value) + 0.5);
                    hLine = hitY.line;
                  }
                }
              }
              liveShiftX.value = sx * (startBoxW.value / 2) * (liveFont.value - 1);
              liveShiftY.value = sy * (startBoxH.value / 2) * (liveFont.value - 1);
            }
            guideV.value = vLine;
            guideH.value = hLine;
          }
        } catch {}
    })
        .onEnd((e, success) => {
      try {
          if (!success) return;
          gestureOwner.value = 0;
          dragging.value = false;
          gestureMode.value = 0;
          guideV.value = -1;
          guideH.value = -1;
          const tx = e.translationX * sx;
          const ty = e.translationY * sy;
          if (Math.abs(tx) < 0.5 && Math.abs(ty) < 0.5) {
            liveW.value = 1;
            liveH.value = 1;
            liveFont.value = 1;
            liveShiftX.value = 0;
            liveShiftY.value = 0;
            runOnJS(onDragCancel)();
            return;
          }
          /* 始终优先使用逐帧更新的 live 值（含吸附结果），不等切片晚到再重算。 */
          if (boxLayer) {
            const kxLive = liveW.value;
            const kyLive = liveH.value;
            const nw = Math.min(1, Math.max(0.05, startW.value * kxLive));
            const nh = Math.min(1, Math.max(0.05, startH.value * kyLive));
            const kx = nw / Math.max(0.0001, startW.value);
            const ky = nh / Math.max(0.0001, startH.value);
            const ncx = Math.min(1, Math.max(0, (x.value + sx * (startBoxW.value / 2) * (kx - 1)) / size));
            const ncy = Math.min(1, Math.max(0, (y.value + sy * (startBoxH.value / 2) * (ky - 1)) / size));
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
            const ncx = Math.min(1, Math.max(0, (x.value + sx * (startBoxW.value / 2) * (k - 1)) / size));
            const ncy = Math.min(1, Math.max(0, (y.value + sy * (startBoxH.value / 2) * (k - 1)) / size));
            liveFont.value = k;
            liveShiftX.value = sx * (startBoxW.value / 2) * (k - 1);
            liveShiftY.value = sy * (startBoxH.value / 2) * (k - 1);
            const patch = {x: ncx, y: ncy, w: nw, h: nh, fontSize: fs};
            runOnJS(finishResize)(patch, {boxW: startBoxW.value, boxH: startBoxH.value, kx: k, ky: k, nx: ncx, ny: ncy});
          }
        } catch {}
    })
        .onFinalize((_e, success) => {
      try {
          if (!success && gestureOwner.value === 2) {
            gestureOwner.value = 0;
            dragging.value = false;
            gestureMode.value = 0;
            guideV.value = -1;
            guideH.value = -1;
            liveW.value = 1;
            liveH.value = 1;
            liveFont.value = 1;
            liveShiftX.value = 0;
            liveShiftY.value = 0;
            runOnJS(onDragCancel)();
          }
        } catch {}
    });

    const pan = Gesture.Pan()
      .minDistance(1)
      .maxPointers(1)
      .onBegin(() => {
      try {
        runOnJS(onSelect)(layerId);
      } catch {}
    })
      .onStart(() => {
      try {
        dragging.value = true;
        gestureMode.value = 1;
        gestureOwner.value = 1;
        gestureLive.value = 0;
        guideV.value = -1;
        guideH.value = -1;
        startX.value = x.value;
        startY.value = y.value;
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
        dragRawX.value = 0;
        dragRawY.value = 0;
        runOnJS(onDragStart)(layerId);
      } catch {}
    })
      .onUpdate(e => {
      try {
        dragRawX.value = e.translationX;
        dragRawY.value = e.translationY;
        /* FX-2706：拖动不再等切片解码才走框 —— 第一帧手指位移就更新 x/y，切片晚到会按同一份
           shared value 绘制；以前没预热好时整段拖动框和元素都不动，主观就是「很卡」。 */
        if (gestureOwner.value !== 1) return;
        gestureLive.value = 1;
        {
          let nx = startX.value + e.translationX;
          let ny = startY.value + e.translationY;
          let vLine = -1;
          let hLine = -1;
          if (snap) {
            const th = Math.max(6, size * 0.03);
            const targets = snapTargetsFor(snapInfo.value.boxes, layerId, size);
            const hitX = nearestSnapDelta(
              [nx - renderBoxW / 2, nx, nx + renderBoxW / 2],
              targets.vLines,
              th,
            );
            if (hitX.line >= 0) {
              nx += hitX.delta;
              vLine = hitX.line;
            }
            const hitY = nearestSnapDelta(
              [ny - renderBoxH / 2, ny, ny + renderBoxH / 2],
              targets.hLines,
              th,
            );
            if (hitY.line >= 0) {
              ny += hitY.delta;
              hLine = hitY.line;
            }
            /* FX-2664：拖动也做同尺寸引导 —— 拖分针靠近/对齐时针时，如果两者宽高已接近
               （sizeTh 内），把分针的宽高/字号实时吸附成和时针一致并画参考线；松手落盘。 */
            const sizeTh = Math.max(10, size * 0.06);
            const same = nearestDragSizeTarget(
              snapInfo.value.boxes, layerId, nx, ny, renderBoxW, renderBoxH, th, sizeTh,
            ) as {snapW: boolean; snapH: boolean; w: number; h: number; changed: boolean; gv: number; gh: number} | null;
            let sizeApplied = false;
            if (same) {
              if (boxLayer) {
                const nw = same.snapW ? same.w : renderBoxW;
                const nh = same.snapH ? same.h : renderBoxH;
                liveW.value = nw / Math.max(1, renderBoxW);
                liveH.value = nh / Math.max(1, renderBoxH);
                sizeApplied = true;
                if (same.changed) {
                  const fitX = nearestSnapDelta([nx - nw / 2, nx, nx + nw / 2], targets.vLines, th);
                  if (fitX.line >= 0) { nx += fitX.delta; vLine = fitX.line; } else if (same.gv >= 0) vLine = same.gv;
                  const fitY = nearestSnapDelta([ny - nh / 2, ny, ny + nh / 2], targets.hLines, th);
                  if (fitY.line >= 0) { ny += fitY.delta; hLine = fitY.line; } else if (same.gh >= 0) hLine = same.gh;
                }
              } else if (same.snapH) {
                const k = same.h / Math.max(1, renderBoxH);
                liveFont.value = k;
                sizeApplied = true;
                if (same.changed) {
                  const nw = renderBoxW * k;
                  const fitX = nearestSnapDelta([nx - nw / 2, nx, nx + nw / 2], targets.vLines, th);
                  if (fitX.line >= 0) { nx += fitX.delta; vLine = fitX.line; } else if (same.gv >= 0) vLine = same.gv;
                  const fitY = nearestSnapDelta([ny - same.h / 2, ny, ny + same.h / 2], targets.hLines, th);
                  if (fitY.line >= 0) { ny += fitY.delta; hLine = fitY.line; } else if (same.gh >= 0) hLine = same.gh;
                }
              }
            }
            if (!sizeApplied) {
              liveW.value = 1;
              liveH.value = 1;
              liveFont.value = 1;
            }
          }
          x.value = nx;
          y.value = ny;
          guideV.value = vLine;
          guideH.value = hLine;
        }
      } catch {}
    })
      .onEnd((_e, success) => {
      try {
        if (!success || gestureOwner.value !== 1) return;
        gestureOwner.value = 0;
        dragging.value = false;
        gestureMode.value = 0;
        guideV.value = -1;
        guideH.value = -1;
        const dx = (x.value - startX.value) / size;
        const dy = (y.value - startY.value) / size;
        const moved = Math.abs(dx) > 2.5 / size || Math.abs(dy) > 2.5 / size;
        if (moved) {
          const sizeTouched = Math.abs(liveW.value - 1) > 1e-4
            || Math.abs(liveH.value - 1) > 1e-4
            || Math.abs(liveFont.value - 1) > 1e-4;
          if (sizeTouched) {
            runOnJS(finishDragSnap)(dx, dy);
          } else {
            runOnJS(onDragEnd)(dx, dy);
            runOnJS(commit)();
          }
        } else {
          liveW.value = 1;
          liveH.value = 1;
          liveFont.value = 1;
          liveShiftX.value = 0;
          liveShiftY.value = 0;
          runOnJS(onDragCancel)();
        }
      } catch {}
    })
      .onFinalize((_e, success) => {
      try {
        if (!success && gestureOwner.value === 1) {
          gestureOwner.value = 0;
          dragging.value = false;
          gestureMode.value = 0;
          guideV.value = -1;
          guideH.value = -1;
          liveW.value = 1;
          liveH.value = 1;
          liveFont.value = 1;
          liveShiftX.value = 0;
          liveShiftY.value = 0;
          runOnJS(onDragCancel)();
        }
      } catch {}
    });

    const pinch = Gesture.Pinch()
      .onStart(() => {
      try {
        startScale.value = scale.value;
        pinchActive.value = 1;
        if (gestureOwner.value === 0) {
          gestureOwner.value = 3;
          gestureMode.value = 3;
          gestureLive.value = 1;
          dragging.value = true;
          runOnJS(onSelect)(layerId);
          runOnJS(onDragStart)(layerId);
        } else if (gestureOwner.value === 1) {
          gestureOwner.value = 3;
          gestureMode.value = 3;
          gestureLive.value = 1;
          dragging.value = true;
        }
      } catch {}
    })
      .onUpdate(e => {
      try {
        if (gestureOwner.value === 3 || gestureOwner.value === 4) {
          scale.value = Math.min(3, Math.max(0.5, startScale.value * e.scale));
        }
      } catch {}
    })
      .onEnd((_e, success) => {
      try {
        if (!success || gestureOwner.value !== 3) return;
        if (rotateActive.value === 1) {
          gestureOwner.value = 4;
          return;
        }
        gestureOwner.value = 0;
        gestureMode.value = 0;
        dragging.value = false;
        runOnJS(onDragEnd)(0, 0);
        runOnJS(commit)();
      } catch {}
    })
      .onFinalize((_e, success) => {
      try {
        pinchActive.value = 0;
        if (!success && gestureOwner.value === 3) {
          if (rotateActive.value === 1) {
            gestureOwner.value = 4;
            scale.value = layer.scale;
          } else {
            gestureOwner.value = 0;
            gestureMode.value = 0;
            dragging.value = false;
            scale.value = layer.scale;
            runOnJS(onDragCancel)();
          }
        }
      } catch {}
    });

    const rotate = Gesture.Rotation()
      .onStart(() => {
      try {
        startRotation.value = rotation.value;
        rotateActive.value = 1;
        if (gestureOwner.value === 0) {
          gestureOwner.value = 4;
          gestureMode.value = 4;
          gestureLive.value = 1;
          dragging.value = true;
          runOnJS(onSelect)(layerId);
          runOnJS(onDragStart)(layerId);
        } else if (gestureOwner.value === 1) {
          gestureOwner.value = 4;
          gestureMode.value = 4;
          gestureLive.value = 1;
          dragging.value = true;
        }
      } catch {}
    })
      .onUpdate(e => {
      try {
        if (gestureOwner.value === 3 || gestureOwner.value === 4) {
          const raw = startRotation.value + (e.rotation * 180) / Math.PI;
          const snapped = Math.round(raw / 15) * 15;
          rotation.value = Math.abs(raw - snapped) < 6 ? snapped : raw;
        }
      } catch {}
    })
      .onEnd((_e, success) => {
      try {
        if (!success || gestureOwner.value !== 4) return;
        if (pinchActive.value === 1) {
          gestureOwner.value = 3;
          return;
        }
        gestureOwner.value = 0;
        gestureMode.value = 0;
        dragging.value = false;
        runOnJS(onDragEnd)(0, 0);
        runOnJS(commit)();
      } catch {}
    })
      .onFinalize((_e, success) => {
      try {
        rotateActive.value = 0;
        if (!success && gestureOwner.value === 4) {
          if (pinchActive.value === 1) {
            gestureOwner.value = 3;
            rotation.value = layer.rotation;
          } else {
            gestureOwner.value = 0;
            gestureMode.value = 0;
            dragging.value = false;
            rotation.value = layer.rotation;
            runOnJS(onDragCancel)();
          }
        }
      } catch {}
    });

    const tap = Gesture.Tap()
      .maxDuration(250)
      .onEnd(() => {
      try {
        runOnJS(onSelect)(layerId);
      } catch {}
    });

    const lockedTap = Gesture.Tap().onEnd(() => {
      try {
      runOnJS(onSelect)(layerId);
    } catch {}
    });

    return {
      gesture: layer.locked ? lockedTap : Gesture.Simultaneous(Gesture.Race(pan, tap), pinch, rotate),
      gTL: resize(-1, -1),
      gTR: resize(1, -1),
      gBL: resize(-1, 1),
      gBR: resize(1, 1),
    };
  }, [
    layerId, layerLocked, layer.w, layer.h, layer.fontSize, size, boxLayer, boxW, boxH,
    normW, normH, renderBoxW, renderBoxH, snap, snapInfo, guideV, guideH,
    dragging, startW, startH, startFont, startBoxW, startBoxH, liveW, liveH, liveFont,
    liveShiftX, liveShiftY, sliceReady, dragRawX, dragRawY, resizeRawX, resizeRawY,
    resizeSx, resizeSy, gestureMode, gestureOwner, pinchActive, rotateActive,
    startX, startY, x, y, startScale, scale, startRotation, rotation,
    layer.scale, layer.rotation,
    onSelect, onDragStart, onDragEnd, onDragCancel, commit, beginTransform, finishResize, finishDragSnap,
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

  const showSprite = Boolean(selected && dragSpriteUri);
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
                source={{uri: dragSpriteUri ?? undefined}}
                fadeDuration={0}
                resizeMode="stretch"
                onLoad={() => {
                  if (latestSpriteUri.current === dragSpriteUri) setDecodedSpriteUri(dragSpriteUri ?? null);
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
          {handles ? (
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
  && a.dragSpriteActive === b.dragSpriteActive && a.settleActive === b.settleActive
  && a.snap === b.snap && a.snapInfo === b.snapInfo
  && a.onSpriteDecoded === b.onSpriteDecoded
));

const styles = StyleSheet.create({
  base: {backgroundColor: colors.panel2, overflow: 'hidden'},
  baseTransparent: {backgroundColor: 'transparent'},
  /* FX-2664：取消选择底层永远在元素热区（zIndex >= 20）之下，且外层 RNPressable 真正铺满画布。 */
  deselect: {zIndex: 1},
  layer: {position: 'absolute', left: 0, top: 0, alignItems: 'center', justifyContent: 'center', padding: 2},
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
