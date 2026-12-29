import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {AppState, Image, StyleSheet, Text, View} from 'react-native';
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
  hitZIndexOf,
  INTERACTION_PHASE,
  movePatchFromCanvas,
  nearestFontMatch,
  nearestSameSize,
  nearestSnapWithHysteresisSorted,
  SNAP_ENTER_DP,
  SNAP_RELEASE_DP,
  snapTargetsFor,
  shouldCommitMove,
  transformPatchFromValues,
} from '../../../editor-core/SimpleHit.mjs';
import {recordEditorEvent} from '../../../editor-core/EditorDiagnostics.mjs';
import {
  buildLayerHitRects,
  displayBoundsOfLayer,
  geometryTokenOf,
  isValidBounds,
  SELECTION_PADDING_DP,
} from '../../../editor-core/CanvasGeometry.mjs';

type Patch = Partial<Pick<Layer, 'x' | 'y' | 'scale' | 'rotation' | 'w' | 'h' | 'fontSize'>>;
type Bounds = {x: number; y: number; w: number; h: number};
type PaintBounds = {x: number; y: number; w: number; h: number};
type EditorScope = 'light' | 'aod';

/** FX-2757（第 1 轮）：一次手势会话的身份，UI 线程开始/提交时生成并冻结。 */
export type GestureMeta = {
  sessionId: number;
  layerId: string;
  scope: EditorScope;
  kind: string;
  select?: boolean;
};
/** UI 线程松手瞬间冻结的终态载荷；JS 只消费这一份标量，绝不再读 SharedValue。 */
export type GestureResult = {
  sessionId: number;
  layerId: string;
  scope: EditorScope;
  kind: string;
  status: 'committed' | 'cancelled' | 'failed';
  phase?: string;
  message?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  hasFont?: boolean;
  fontSize?: number;
  scale?: number;
  rotation?: number;
  dx?: number;
  dy?: number;
  moved?: boolean;
};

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
  onChange: (id: string, patch: Patch, meta?: GestureMeta) => void;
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
  /** FX-2761：当前真正上屏那帧的身份（设计版本/帧 key），用于几何身份标记与诊断。 */
  displayedFrameKey?: string;
  designVersion?: string;
  /** FX-2752：当前完整高清帧里选中层的真实可见绘制边界（归一化 0~1）。 */
  paintBounds?: PaintBounds | null;
  /** FX-2752：当前完整高清帧里全部图层的可见边界（吸附目标与选框同口径）。 */
  layerBounds?: Record<string, Bounds> | null;
  /** FX-2755：当前设计是否已有真正上屏的完整帧；有帧但某层缺真实边界时先不画错误选框。 */
  framePainted?: boolean;
  /** true = 底图和切片都已解码，允许把切片显示出来（之前保持隐藏，绝不露半张图）。 */
  dragSpriteActive?: boolean;
  /** true = 当前 bundle 已就绪（仅用于可访问性/诊断；手势计算与提交不再依赖它）。 */
  dragContentReady?: boolean;
  /** FX-2760（第 2 轮）：UI 线程画面门闸，手势一启动即可零延迟切到预热好的底图+切片+上层。 */
  dragSceneVisibleSV?: {value: number};
  /** 当前选中层的底图+切片+上层是否已全部解码就绪（可安全切到拖动合成画面）。 */
  dragSceneReadySV?: {value: number};
  /** 选框/把手可见门闸：未就绪的拖动期隐藏选框，绝不出现「只有框跑、内容不动」。 */
  dragSelectionGateSV?: {value: number};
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
  /** 2026-12-26：安全区内缩百分比（对齐 Link 默认 10%；拖动/缩放吸附与画布参考线共用）。 */
  safeAreaInsetPercent?: number;
  /** FX-2762：亮/息屏或样式帧交接过渡期只读 —— 旧画面与新图层几何不一致，禁止误操作。 */
  readOnly?: boolean;
  onDragStart?: (id: string, meta?: GestureMeta) => void;
  onDragEnd?: (dx: number, dy: number, meta?: GestureMeta) => void;
  onDragCancel?: (meta?: GestureMeta & {reason?: string}) => void;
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
  displayedFrameKey = '',
  designVersion = '',
  paintBounds = null,
  layerBounds = null,
  framePainted = false,
  dragSpriteActive = false,
  dragContentReady = false,
  dragSceneVisibleSV,
  dragSceneReadySV,
  dragSelectionGateSV,
  dragOverUri = null,
  dragOverActive = false,
  onDragOverDecoded,
  onSpriteDecoded,
  settleActive = false,
  snap = false,
  safeAreaInsetPercent = 10,
  readOnly = false,
  onDragStart,
  onDragEnd,
  onDragCancel,
}: Props) {
  const cb = useRef({onSelect, onChange, onDragStart, onDragEnd, onDragCancel, onSpriteDecoded, onDragOverDecoded});
  cb.current = {onSelect, onChange, onDragStart, onDragEnd, onDragCancel, onSpriteDecoded, onDragOverDecoded};
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const frameIdentityRef = useRef({displayedFrameKey, designVersion, scope, size});
  frameIdentityRef.current = {displayedFrameKey, designVersion, scope, size};
  const stableDragOverDecoded = useCallback((uri: string | null) => cb.current.onDragOverDecoded?.(uri), []);
  const stableSelect = useCallback((id: string | null) => {
    if (readOnlyRef.current) return;
    const ident = frameIdentityRef.current;
    if (id) {
      recordEditorEvent('selection.hit', {
        layerId: String(id),
        scope: ident.scope,
        canvasSize: ident.size,
        designVersion: ident.designVersion,
        frameKeyTail: String(ident.displayedFrameKey || '').slice(-36),
      });
    } else {
      recordEditorEvent('selection.miss', {
        reason: 'background',
        scope: ident.scope,
        canvasSize: ident.size,
        frameKeyTail: String(ident.displayedFrameKey || '').slice(-36),
      });
    }
    cb.current.onSelect(id);
  }, []);
  const stableChange = useCallback((id: string, patch: Patch, meta?: GestureMeta) => {
    if (readOnlyRef.current) return;
    cb.current.onChange(id, patch, meta);
  }, []);
  const stableStart = useCallback((id: string, meta?: GestureMeta) => cb.current.onDragStart?.(id, meta), []);
  const stableEnd = useCallback((dx: number, dy: number, meta?: GestureMeta) => cb.current.onDragEnd?.(dx, dy, meta), []);
  const stableCancel = useCallback((meta?: GestureMeta & {reason?: string}) => cb.current.onDragCancel?.(meta), []);
  const stableSpriteDecoded = useCallback((uri: string | null) => cb.current.onSpriteDecoded?.(uri), []);
  const layers = scope === 'aod' ? design.aod.layers : design.layers;
  /* FX-2664：触摸层级 —— 小面积元素在前（zIndex 高），大面积底/时间长盒在后。
     FX-2761：选中/未选中使用同一 zIndex，不再因选中切换层级导致已选层热区被别的透明盒抢走。 */
  const layerZ = useMemo<Record<string, number>>(
    () => hitZIndexOf(layers, (layer: Layer) => (
      layer.imageLayer === 'background' || layer.kind === 'bgImage' ? 0
        : layer.imageLayer === 'foreground' ? 2 : 1
    )) as Record<string, number>,
    [layers],
  );
  /* FX-2761：统一画布命中框 —— 所有层共用同一份「当前上屏帧真实边界 + 邻层内容避让」，
     由同一纯函数生成，选中状态变化不改变任何层的 left/top/width/height。 */
  const hitRects = useMemo(
    () => buildLayerHitRects(layers, layerBounds, size) as Record<string, {left: number; top: number; width: number; height: number}>,
    [layers, layerBounds, size],
  );
  /* FX-2752：吸附目标/参考线用完整高清帧里的真实可见边界（layerBounds），
     不按 selectedId 过滤（选择变化不能让手势重建中断正在拖的手势）。
     FX-2761：非固定盒层缺真实边界时不再用设计盒估算吸附目标（避免覆盖相邻元素）。 */
  const snapInfo = useMemo(() => {
    const boxes: Array<{id: string; cx: number; cy: number; w: number; h: number}> = [];
    const fonts: Array<{id: string; name: string; fontSize: number}> = [];
    for (const item of layers) {
      if (!item || item.visible === false) continue;
      const id = String(item.id || '');
      const b = displayBoundsOfLayer(item, layerBounds);
      if (b) {
        boxes.push({
          id,
          cx: (b.x + b.w / 2) * size,
          cy: (b.y + b.h / 2) * size,
          w: Math.max(1, b.w * size),
          h: Math.max(1, b.h * size),
        });
      }
      const kind = String(item.kind || '');
      const fontSize = Number(item.fontSize);
      if (item.iconOnly !== true && kind !== 'shape' && kind !== 'image' && kind !== 'bgImage'
        && Number.isFinite(fontSize) && fontSize > 0) {
        fonts.push({id, name: String(item.name || kind || '元素'), fontSize});
      }
    }
    return {size, boxes, fonts, safeAreaInsetPercent};
  }, [layers, size, layerBounds, safeAreaInsetPercent]);
  const snapInfoShared = useSharedValue(snapInfo);
  /* FX-2761：禁止 render 期间写 SharedValue（快动画布会反复重渲）；effect 同步最新吸附目标即可。 */
  useEffect(() => {
    snapInfoShared.value = snapInfo;
  }, [snapInfo, snapInfoShared]);
  /* FX-2804：整张画布只维护一份「当前选中层的已排序吸附目标」，不再每个图层各自
     useDerivedValue 排序全部目标（图层多时那是 O(N² logN) 且每个图层各存 6N 条线）。
     图层/选中层边界变化时在 JS 侧排序一次写入 SharedValue，拖动每帧只做二分查找。 */
  const selectedSnapTargets = useMemo(() => {
    if (!snap) return {vLines: [] as number[], hLines: [] as number[], widths: [] as number[], heights: [] as number[]};
    const raw = snapTargetsFor(snapInfo.boxes, String(selectedId || ''), size, snapInfo.safeAreaInsetPercent ?? safeAreaInsetPercent);
    return {
      vLines: raw.vLines.slice().sort((a, b) => a - b),
      hLines: raw.hLines.slice().sort((a, b) => a - b),
      widths: raw.widths,
      heights: raw.heights,
    };
  }, [snap, snapInfo, selectedId, size, safeAreaInsetPercent]);
  const snapTargetsShared = useSharedValue(selectedSnapTargets);
  useEffect(() => {
    snapTargetsShared.value = selectedSnapTargets;
  }, [selectedSnapTargets, snapTargetsShared]);
  /* FX-2804：直接按住未选中图层拖动时，selectedId 同步到这次渲染前旧的吸附目标
     还包含该层自己（含自己的中心线），会被自己吸住；手势起手核对当前选中层，
     未同步前这次手势先不吸附，绝不出现「拖住不动」。 */
  const selectedIdSV = useSharedValue(String(selectedId || ''));
  useEffect(() => {
    selectedIdSV.value = String(selectedId || '');
  }, [selectedId, selectedIdSV]);
  const overVisibleStyle = useAnimatedStyle(() => {
    const gate = dragSceneVisibleSV ? dragSceneVisibleSV.value : (dragOverActive && dragOverUri ? 1 : 0);
    return {opacity: gate ? 1 : 0};
  });

  /* 2026-12-25 紧急修复：画布点击只允许一个裁决入口。
     过去背景 RNPressable 与元素 Gesture.Tap 相互竞争 —— 同一次触摸先由元素选中、几十毫秒后
     背景 Pressable 又补一个 onPress(null)，真实操作记录里 17 次选中全部在 116~240ms 后被清空。
     现在删除背景 Pressable 与每个图层各自的 Tap，统一由根部一个 Tap 按真实命中框裁决：
       · 点中可见元素 → 选中该元素（不取消）；
       · 点中已选元素的缩放把手区域 → 不改选中；
       · 只有点空白 → 取消选择；
       · 子层 Pan 一旦激活（移动超过阈值）会自动取消父 Tap，同一次触摸不会既拖动又误点选。 */
  const tapStateRef = useRef({layers, hitRects, layerZ, selectedId, handles, onlyLayerId, size});
  tapStateRef.current = {layers, hitRects, layerZ, selectedId, handles, onlyLayerId, size};
  const handleCanvasTap = useCallback((px: number, py: number) => {
    if (readOnlyRef.current) return;
    try {
      const st = tapStateRef.current;
      const ordered = (st.layers || [])
        .filter((l: any) => l && (!st.onlyLayerId || l.id === st.onlyLayerId))
        .filter((l: any) => l.visible !== false)
        /* 底图/背景图片不参与点选（与 CanvasGeometry.resolveCanvasHitTarget 的命中口径一致）。 */
        .filter((l: any) => l.kind !== 'bgImage' && l.imageLayer !== 'background')
        .map((l: any) => ({layer: l, id: String(l.id || ''), z: st.layerZ[String(l.id || '')] ?? 20}))
        .sort((a: any, b: any) => (a.z !== b.z ? a.z - b.z : 0));
      for (let i = ordered.length - 1; i >= 0; i -= 1) {
        const id = ordered[i].id;
        /* 严格只用真实命中框 hitRects（与图层透明热区同一份几何）；没有命中框就不参与点选，
           不用设计盒估算或扩大热区兜底。 */
        const r = st.hitRects[id];
        if (!r || r.width <= 0 || r.height <= 0) continue;
        if (px >= r.left && px <= r.left + r.width && py >= r.top && py <= r.top + r.height) {
          stableSelect(id);
          return;
        }
      }
      /* 已选元素的四角把手是 44×44 触摸区；点在把手上（即使没移动）不能当空白取消选中。 */
      if (st.selectedId && st.handles) {
        const sel = st.layers.find((l: any) => l && l.id === st.selectedId);
        const sr = st.hitRects[String(st.selectedId)];
        if (sel && !sel.locked && sr) {
          const corners = [
            [sr.left, sr.top],
            [sr.left + sr.width, sr.top],
            [sr.left, sr.top + sr.height],
            [sr.left + sr.width, sr.top + sr.height],
          ];
          for (const [cx, cy] of corners) {
            if (Math.hypot(px - cx, py - cy) <= 26) return;
          }
        }
      }
      stableSelect(null);
    } catch {
      /* 点击裁决失败不破坏当前选中 */
    }
  }, [stableSelect]);
  const canvasTap = useMemo(() => Gesture.Tap()
    .maxDuration(600)
    .maxDistance(8)
    .onEnd((e, success) => {
      try {
        if (!success) return;
        runOnJS(handleCanvasTap)(e.x, e.y);
      } catch (err) {
        runOnJS(reportGestureError)({
          gesture: 'canvas-tap', phase: 'end', layerId: '', sessionId: 0, scope, message: String(err),
        });
      }
    }), [handleCanvasTap, scope]);

  return (
    <GestureDetector gesture={canvasTap}>
    <View style={{width: size, height: size}}>
      <View
        style={[
          StyleSheet.absoluteFillObject,
          styles.base,
          {borderRadius: size / 2},
          transparentBase && styles.baseTransparent,
        ]}
      />
      <View pointerEvents={readOnly ? 'none' : 'box-none'} style={StyleSheet.absoluteFillObject}>
      {layers
        .slice()
        .filter(layer => !onlyLayerId || layer.id === onlyLayerId)
        /* FX-2756：隐藏图层完全不挂画布命中视图（仅保留已选中的隐藏层给属性面板/面板入口用），
           否则息屏源稿里看不见的控件槽用默认盒盖住时针/分针，点了会选中隐藏层再被自动选回首层 ⇒ 元素乱闪/选不中。 */
        .filter(layer => layer.visible !== false || layer.id === selectedId)
        .map((layer, index) => ({layer, index, z: layerZ[String(layer.id || '')] ?? 20}))
        .sort((a, b) => (a.z !== b.z ? a.z - b.z : a.index - b.index))
        .map(({layer, z}) => (
          <MemoLayer
            key={`${scope}:${layer.id}`}
            layer={layer}
            size={size}
            scope={scope}
            /* FX-2761：同一 zIndex（按真实内容面积/层级），选中不再降级；热区大小由统一 hitRects 决定。 */
            zIndex={z}
            hitRect={hitRects[String(layer.id || '')] ?? null}
            geometryToken={geometryTokenOf({
              layerId: String(layer.id || ''),
              designVersion,
              canvasSize: size,
              mode: scope,
              frameKey: displayedFrameKey,
            })}
            selected={selectedId === layer.id}
            handles={handles}
            contentProvider={contentProvider}
            dragSpriteUri={selectedId === layer.id ? dragSpriteUri : null}
            dragSpriteMeta={selectedId === layer.id ? dragSpriteMeta : null}
            paintBounds={selectedId === layer.id ? paintBounds : null}
            layerBounds={layerBounds}
            framePainted={framePainted}
            dragSpriteActive={selectedId === layer.id ? dragSpriteActive : false}
            dragContentReady={selectedId === layer.id ? dragContentReady : false}
            dragSceneVisibleSV={selectedId === layer.id ? dragSceneVisibleSV : undefined}
            dragSceneReadySV={selectedId === layer.id ? dragSceneReadySV : undefined}
            dragSelectionGateSV={selectedId === layer.id ? dragSelectionGateSV : undefined}
            settleActive={selectedId === layer.id ? settleActive : false}
            snap={snap}
            snapInfo={snapInfoShared}
            snapTargets={snapTargetsShared}
            selectedIdSV={selectedIdSV}
            readOnly={readOnly}
            onSpriteDecoded={stableSpriteDecoded}
            onSelect={stableSelect}
            onChange={stableChange}
            onDragStart={stableStart}
            onDragEnd={stableEnd}
            onDragCancel={stableCancel}
          />
        ))}
      </View>
      {/* FX-2751：上层透明图位于活动切片之上、选框/把手之下。 */}
      <DecodedImage
        uri={dragOverUri}
        active={dragOverActive && Boolean(dragOverUri)}
        visibleStyle={dragSceneVisibleSV && dragOverActive ? overVisibleStyle : undefined}
        style={[StyleSheet.absoluteFillObject, styles.dragOver]}
        resizeMode="contain"
        accessibilityLabel={dragOverActive && dragOverUri ? 'canvas-drag-over' : undefined}
        onDecoded={stableDragOverDecoded}
      />
    </View>
    </GestureDetector>
  );
}

type SnapInfo = {
  size: number;
  boxes: Array<{id: string; cx: number; cy: number; w: number; h: number}>;
  fonts?: Array<{id: string; name: string; fontSize: number}>;
  safeAreaInsetPercent?: number;
};
type FrameMetrics = {cx: number; cy: number; w: number; h: number; deg: number};

/** 手势异常统一在 JS 线程结构化记录（含 gesture/phase/layerId/sessionId/错误与可用调用栈），绝不静默吞掉。 */
let gestureSessionSeed = 0;
/** FX-2757：全局递增会话号段（每个图层实例 1,000,000 个号，足够单层终生手势）。 */
function nextSessionBase() {
  gestureSessionSeed += 1000000;
  return gestureSessionSeed;
}

function reportGestureError(detail: {
  gesture: string;
  phase: string;
  layerId: string;
  sessionId: number;
  scope?: string;
  message: string;
}) {
  try {
    const stack = new Error().stack || '';
    /* FX-2762：结构化手势异常事件（带会话/阶段/图层/调用栈，脱敏限长由诊断模块统一处理）。 */
    recordEditorEvent('gesture.error', {...detail, stack});
    if (typeof console !== 'undefined' && typeof console.warn === 'function') {
      console.warn('[EditorCanvas] gesture callback failed:', JSON.stringify({...detail, stack}));
    }
  } catch {
    /* 日志本身失败不影响手势恢复 */
  }
}

/** 四角把手：独立 44×44 触摸区 + 12px 圆点，位置来自与内容同一份 frameMetrics，不随缩放变大变粗。 */
function CornerHandle({
  gesture,
  metrics,
  sx,
  sy,
  gate,
}: {
  gesture: any;
  metrics: {value: FrameMetrics};
  sx: 1 | -1;
  sy: 1 | -1;
  gate?: {value: number};
}) {
  /* FX-2783：把手触摸区必须沿角点**向外**推，绝不能盖住元素内部。
     以前 44×44 的触摸区以角点为中心，小图标（约 40dp）四个角一铺就把整个元素盖满：
     用户以为在「拖动」，实际每次都命中角上的缩放手势 ⇒ 图标随手指忽大忽小，
     甚至被误拉成 0.39 屏宽的巨大控件槽图标（大迫杰 152px 心率图标即此原因）。
     视觉圆点仍贴在选框角点上；只有触摸区向外偏 18dp（内缘仅探入选框角内 4dp），
     元素内部留给 move/pan 手势。 */
  const style = useAnimatedStyle(() => {
    const f = metrics.value;
    const lx = sx * f.w / 2;
    const ly = sy * f.h / 2;
    const rad = f.deg * Math.PI / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const cx = f.cx + lx * cos - ly * sin;
    const cy = f.cy + lx * sin + ly * cos;
    return {
      opacity: gate ? gate.value : 1,
      transform: [{translateX: cx - 6}, {translateY: cy - 6}],
    };
  });
  const touchStyle = useAnimatedStyle(() => {
    const f = metrics.value;
    const HANDLE_TOUCH_OUTWARD = 18;
    const lx = sx * (f.w / 2 + HANDLE_TOUCH_OUTWARD);
    const ly = sy * (f.h / 2 + HANDLE_TOUCH_OUTWARD);
    const rad = f.deg * Math.PI / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const tx = f.cx + lx * cos - ly * sin;
    const ty = f.cy + lx * sin + ly * cos;
    return {
      opacity: gate ? gate.value : 1,
      transform: [{translateX: tx - 22}, {translateY: ty - 22}],
    };
  });
  return (
    <>
      <Animated.View pointerEvents="none" style={[styles.handleDot, style]}>
        <View style={styles.handle} />
      </Animated.View>
      <GestureDetector gesture={gesture}>
        <Animated.View collapsable={false} style={[styles.handleTouch, touchStyle]} />
      </GestureDetector>
    </>
  );
}

function DraggableLayer({
  layer,
  size,
  scope = 'light',
  zIndex = 20,
  selected,
  contentProvider = 'selection-only',
  dragSpriteUri = null,
  dragSpriteMeta = null,
  displayedFrameKey = '',
  paintBounds = null,
  layerBounds = null,
  framePainted = false,
  dragSpriteActive = false,
  dragContentReady = false,
  dragSceneVisibleSV,
  dragSceneReadySV,
  dragSelectionGateSV,
  settleActive = false,
  snap = false,
  snapInfo,
  snapTargets: snapTargetsProp,
  selectedIdSV,
  readOnly = false,
  onSpriteDecoded,
  onSelect,
  onChange,
  onDragStart,
  onDragEnd,
  onDragCancel,
  handles = true,
  hitRect = null,
  geometryToken = '',
}: {
  layer: Layer;
  size: number;
  scope?: EditorScope;
  zIndex?: number;
  selected: boolean;
  handles?: boolean;
  contentProvider?: string;
  dragSpriteUri?: string | null;
  dragSpriteMeta?: Props['dragSpriteMeta'];
  displayedFrameKey?: string;
  designVersion?: string;
  paintBounds?: PaintBounds | null;
  layerBounds?: Record<string, Bounds> | null;
  hitRect?: {left: number; top: number; width: number; height: number} | null;
  geometryToken?: string;
  framePainted?: boolean;
  dragSpriteActive?: boolean;
  dragContentReady?: boolean;
  dragSceneVisibleSV?: {value: number};
  dragSceneReadySV?: {value: number};
  dragSelectionGateSV?: {value: number};
  settleActive?: boolean;
  snap?: boolean;
  snapInfo: {value: SnapInfo};
  snapTargets?: {value: {vLines: number[]; hLines: number[]; widths: number[]; heights: number[]}};
  selectedIdSV?: {value: string};
  readOnly?: boolean;
  onSpriteDecoded?: (uri: string | null) => void;
  onSelect: (id: string | null) => void;
  onChange: (id: string, patch: Patch, meta?: GestureMeta) => void;
  onDragStart: (id: string, meta?: GestureMeta) => void;
  onDragEnd: (dx: number, dy: number, meta?: GestureMeta) => void;
  onDragCancel: (meta?: GestureMeta & {reason?: string}) => void;
}) {
  /* 每个图层实例一段全局唯一号段：不同元素/重挂载的 sessionId 永不碰撞。 */
  const sessionBaseRef = useRef<number | null>(null);
  if (sessionBaseRef.current === null) sessionBaseRef.current = nextSessionBase();
  const sessionBase = sessionBaseRef.current;
  const initialX = finiteClamp(layer.x, 0, 1, 0.5) * size;
  const initialY = finiteClamp(layer.y, 0, 1, 0.5) * size;
  const x = useSharedValue(initialX);
  const y = useSharedValue(initialY);
  const scale = useSharedValue(Number.isFinite(Number(layer.scale)) ? Number(layer.scale) : 1);
  const rotation = useSharedValue(Number.isFinite(Number(layer.rotation)) ? Number(layer.rotation) : 0);
  const dragging = useSharedValue(false);
  /* FX-2763（第 5 轮）：只读交接期必须挡在 UI 线程手势入口，不能只靠父容器 pointerEvents/JS 回调。
     渲染期不写 SharedValue；prop 变化由 effect 同步，手势 worklet 起手/终态均读取该闸。 */
  const readOnlySV = useSharedValue(readOnly ? 1 : 0);
  useEffect(() => {
    readOnlySV.value = readOnly ? 1 : 0;
  }, [readOnly, readOnlySV]);
  const startX = useSharedValue(initialX);
  const startY = useSharedValue(initialY);
  const startScale = useSharedValue(1);
  const startRotation = useSharedValue(0);

  const box = boxSizeOfLayer(layer);
  const normW = box.w;
  const normH = box.h;
  const boxW = normW * size;
  const boxH = normH * size;
  /* FX-2761：删除未选中/选中两套热区几何（旧双套定位 + 设计盒估算动画容器）。
     命中框统一由父级 buildLayerHitRects 从「当前上屏帧真实边界」生成，选中前后完全一致。 */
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
  const guideV = useSharedValue(-1);
  const guideH = useSharedValue(-1);
  const fontBadgeLast = useSharedValue('');
  const fontSnapId = useSharedValue('');
  const fontSnapSize = useSharedValue(0);
  const snapLockVLine = useSharedValue(-1);
  const snapLockVEdge = useSharedValue(-1);
  const snapLockHLine = useSharedValue(-1);
  const snapLockHEdge = useSharedValue(-1);
  const snapEligibleSV = useSharedValue(1);
  /* FX-2757（第 1 轮）：UI 线程会话序号/当前会话 id；JS 侧只接受当前活动会话的终态回调。 */
  const sessionSeq = useSharedValue(sessionBase);
  const sessionIdSV = useSharedValue(0);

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
  /* FX-2804：吸附目标由 EditorCanvas 父层统一预计算并排序（仅选中层一份），
     这里不再为每个图层创建 useDerivedValue 重复排序全部图层目标。 */
  const snapTargets = snapTargetsProp ?? {value: {vLines: [] as number[], hLines: [] as number[], widths: [] as number[], heights: [] as number[]}};

  const [fontBadge, setFontBadge] = useState('');
  const updateFontBadgeJs = useCallback((text: string) => setFontBadge(text), []);
  useEffect(() => {
    if (!selected) setFontBadge('');
  }, [selected]);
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

  /* 静止几何：唯一真源 = 当前真正上屏完整帧的 paintRects（layerBounds），
     固定图片/形状盒 = 设计盒；非固定层缺真实边界时保守隐藏选框/热区，绝不估算大盒。
     FX-2761：不再区分 selected 取 ownBounds（选中/取消必须同一份几何）。 */
  const ownBounds = (
    validBounds(layerBounds?.[String(layer.id)]) ? layerBounds![String(layer.id)] : null
  ) ?? displayBoundsOfLayer(layer, layerBounds)
    ?? (validBounds(paintBounds) ? paintBounds : null)
    ?? (validBounds(validatedSpriteMeta?.paintBounds) ? validatedSpriteMeta!.paintBounds! : null);
  const hasOwnBounds = validBounds(ownBounds);
  const restOriginX = finiteClamp(layer.x, 0, 1, 0.5) * size;
  const restOriginY = finiteClamp(layer.y, 0, 1, 0.5) * size;
  const restVis = hasOwnBounds
    ? {x: Number(ownBounds!.x) * size, y: Number(ownBounds!.y) * size, w: Number(ownBounds!.w) * size, h: Number(ownBounds!.h) * size}
    : {x: restOriginX - boxW / 2, y: restOriginY - boxH / 2, w: boxW, h: boxH};
  /* 真实几何没准备好时不画会错位的选框/把手；有同源切片快照边界时可用它兜底。 */
  const geometryReady = fixedBoxLayer || hasOwnBounds;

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
  const emptySliceGeom = {ready: 0, ox: 0, oy: 0, ow: 1, oh: 1, vx: 0, vy: 0, vw: 1, vh: 1};
  /* FX-2761：把静止几何/切片几何放进 SharedValue，由 effect 更新而不是 render 写；
     手势 worklet 只读 SV，切片预热完成不再改变 gesture useMemo 依赖 → 手势实例全程不重建。 */
  const restGeomSV = useSharedValue({
    ox: restOriginX, oy: restOriginY, ow: boxW, oh: boxH,
    vx: restVis.x, vy: restVis.y, vw: restVis.w, vh: restVis.h,
  });
  const sliceGeomSV = useSharedValue(
    sliceGeom ? {ready: 1, ox: sliceGeom.ox, oy: sliceGeom.oy, ow: sliceGeom.ow, oh: sliceGeom.oh, vx: sliceGeom.vx, vy: sliceGeom.vy, vw: sliceGeom.vw, vh: sliceGeom.vh} : emptySliceGeom,
  );
  const restGeom = {
    ox: restOriginX, oy: restOriginY, ow: boxW, oh: boxH,
    vx: restVis.x, vy: restVis.y, vw: restVis.w, vh: restVis.h,
  };
  useEffect(() => {
    restGeomSV.value = restGeom;
  }, [restOriginX, restOriginY, boxW, boxH, restVis.x, restVis.y, restVis.w, restVis.h, restGeomSV]);
  useEffect(() => {
    sliceGeomSV.value = sliceGeom
      ? {ready: 1, ox: sliceGeom.ox, oy: sliceGeom.oy, ow: sliceGeom.ow, oh: sliceGeom.oh, vx: sliceGeom.vx, vy: sliceGeom.vy, vw: sliceGeom.vw, vh: sliceGeom.vh}
      : emptySliceGeom;
  }, [sliceGeom?.ox, sliceGeom?.oy, sliceGeom?.ow, sliceGeom?.oh, sliceGeom?.vx, sliceGeom?.vy, sliceGeom?.vw, sliceGeom?.vh, sliceGeomSV]);

  /* worklet 只捕获标量/共享值，不捕获每次渲染新建的对象 ⇒ 手势 useMemo 身份保持稳定。 */
  const resetGestureVisuals = useCallback(() => {
    'worklet';
    sessionIdSV.value = 0;
    gestureOwner.value = 0;
    dragging.value = false;
    gestureMode.value = 0;
    phase.value = INTERACTION_PHASE.CANCELLED;
    guideV.value = -1;
    guideH.value = -1;
    if (fontBadgeLast.value !== '') {
      fontBadgeLast.value = '';
      runOnJS(updateFontBadgeJs)('');
    }
    fontSnapId.value = '';
    fontSnapSize.value = 0;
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
    resizeLastX.value = 0;
    resizeLastY.value = 0;
    resizeOriginX.value = 0;
    resizeOriginY.value = 0;
    pinchRawScale.value = 1;
    pinchBaseRaw.value = 1;
    rotateRawDeg.value = 0;
    rotateBaseDeg.value = 0;
    /* 取消手势回到当前完整帧的静止几何；不残留切片快照的旧坐标。 */
    const rest = restGeomSV.value;
    geomOX.value = rest.ox;
    geomOY.value = rest.oy;
    geomOW.value = rest.ow;
    geomOH.value = rest.oh;
    geomVX.value = rest.vx;
    geomVY.value = rest.vy;
    geomVW.value = rest.vw;
    geomVH.value = rest.vh;
  }, [
    sessionIdSV,
    gestureOwner, dragging, gestureMode, phase, guideV, guideH,
    fontBadgeLast, updateFontBadgeJs, fontSnapId, fontSnapSize,
    snapLockVLine, snapLockVEdge, snapLockHLine, snapLockHEdge,
    x, y, startX, startY, scale, startScale, rotation, startRotation,
    liveW, liveH, liveFont, liveShiftX, liveShiftY,
    resizeLastX, resizeLastY, resizeOriginX, resizeOriginY,
    pinchRawScale, pinchBaseRaw, rotateRawDeg, rotateBaseDeg,
    geomOX, geomOY, geomOW, geomOH, geomVX, geomVY, geomVW, geomVH,
    restGeomSV,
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
    liveShiftX, liveShiftY, resizeLastX, resizeLastY,
    resizeOriginX, resizeOriginY, geomOX, geomOY, geomOW, geomOH, geomVX, geomVY, geomVW, geomVH,
  ]);

  const layerId = layer.id;
  const layerLocked = Boolean(layer.locked);
  const activeSessionRef = useRef(0);
  const processedSessionsRef = useRef<Set<number>>(new Set());
  const mountedRef = useRef(true);
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const cancelRef = useRef(onDragCancel);
  cancelRef.current = onDragCancel;
  /* FX-2762：手势更新摘要节流采样（每 8 帧一条，仅诊断开启时写入事件环；关闭时零分配）。 */
  const diagFrameCounterSV = useSharedValue(0);
  const reportGestureUpdate = useCallback((detail: Record<string, unknown>) => {
    recordEditorEvent('gesture.update', detail);
  }, []);

  /* FX-2757（第 1 轮）唯一 JS 手势开始入口：登记当前 session，选择事件与 onDragStart 在同一入口里按顺序执行。 */
  const displayedFrameKeyRef = useRef(displayedFrameKey);
  displayedFrameKeyRef.current = displayedFrameKey;
  const startGestureJs = useCallback((meta: GestureMeta) => {
    if (!mountedRef.current) return;
    activeSessionRef.current = meta.sessionId;
    recordEditorEvent('gesture.begin', {
      sessionId: meta.sessionId,
      layerId: meta.layerId,
      scope,
      kind: meta.kind,
      select: Boolean(meta.select),
      canvasSize: size,
      frameKeyTail: String(displayedFrameKeyRef.current || '').slice(-36),
    });
    if (meta.select) onSelect(meta.layerId);
    onDragStart(meta.layerId, meta);
  }, [onSelect, onDragStart, scope, size]);

  /* FX-2757（第 1 轮）唯一 JS 手势终态入口：
     - 只消费 UI 线程在松手瞬间冻结的标量载荷，绝不再读取 SharedValue；
     - 每个 sessionId 仅接受一次终态（重复 onEnd/onFinalize/后台取消都会被丢弃）；
     - 迟到/旧会话回调不得覆盖下一次手势；
     - 异常统一带 gesture/phase/layerId/sessionId/stack 记录并清理。 */
  const finishGestureJs = useCallback((result: GestureResult) => {
    if (!mountedRef.current || !result || result.layerId !== layerId) return;
    /* FX-2763：只读交接期即使收到 UI 线程的迟到终态，也按取消处理，绝不写设计稿或选框。 */
    if (result.status === 'committed' && readOnlyRef.current) {
      result = {...result, status: 'cancelled', message: 'readonly'};
    }
    const processed = processedSessionsRef.current;
    if (result.status === 'failed') {
      reportGestureError({
        gesture: result.kind || 'unknown',
        phase: result.phase || 'unknown',
        layerId,
        sessionId: result.sessionId,
        scope: result.scope,
        message: String(result.message || 'unknown error'),
      });
    }
    if (processed.has(result.sessionId)) {
      recordEditorEvent('gesture.cancel', {
        sessionId: result.sessionId, layerId, scope, kind: result.kind, reason: 'duplicate-session', phase: result.phase,
      });
      return;
    }
    if (result.sessionId !== activeSessionRef.current) {
      recordEditorEvent('gesture.cancel', {
        sessionId: result.sessionId, layerId, scope, kind: result.kind, reason: 'stale-session', phase: result.phase,
      });
      return;
    }
    processed.add(result.sessionId);
    if (processed.size > 256) {
      const first = processed.values().next().value;
      if (first !== undefined) processed.delete(first);
    }
    activeSessionRef.current = 0;
    recordEditorEvent('gesture.end', {
      sessionId: result.sessionId, layerId, scope, kind: result.kind, status: result.status, phase: result.phase,
      x: result.x, y: result.y, w: result.w, h: result.h, fontSize: result.hasFont ? result.fontSize : undefined,
      scale: result.scale, rotation: result.rotation, dx: result.dx, dy: result.dy, moved: result.moved,
    });
    const meta: GestureMeta = {
      sessionId: result.sessionId,
      layerId,
      scope: result.scope,
      kind: result.kind,
    };
    if (result.status === 'failed') {
      recordEditorEvent('gesture.error', {
        sessionId: result.sessionId, layerId, scope, kind: result.kind, phase: result.phase,
        message: String(result.message || 'failed'),
      });
      recordEditorEvent('gesture.cancel', {
        sessionId: result.sessionId, layerId, scope, kind: result.kind, reason: String(result.message || 'failed'), phase: result.phase,
      });
      onDragCancel({...meta, reason: String(result.message || 'failed')});
      return;
    }
    if (result.status === 'cancelled') {
      recordEditorEvent('gesture.cancel', {
        sessionId: result.sessionId, layerId, scope, kind: result.kind, reason: result.message || 'cancelled', phase: result.phase,
      });
      onDragCancel({...meta, reason: result.message || 'cancelled'});
      return;
    }
    if (result.kind === 'move') {
      const patch = {x: result.x ?? 0, y: result.y ?? 0};
      recordEditorEvent('gesture.commit', {
        sessionId: result.sessionId, layerId, scope, kind: 'move',
        targetX: patch.x, targetY: patch.y, dx: result.dx, dy: result.dy,
      });
      onDragEnd(result.dx ?? 0, result.dy ?? 0, meta);
      onChange(layerId, patch, meta);
      return;
    }
    if (result.kind === 'resize') {
      const patch: Patch = {
        x: result.x ?? 0,
        y: result.y ?? 0,
        w: result.w ?? 0.05,
        h: result.h ?? 0.05,
      };
      if (result.hasFont) patch.fontSize = result.fontSize ?? 8;
      recordEditorEvent('gesture.commit', {
        sessionId: result.sessionId, layerId, scope, kind: 'resize',
        targetX: patch.x, targetY: patch.y, targetW: patch.w, targetH: patch.h,
        fontSize: patch.fontSize,
      });
      onDragEnd(0, 0, meta);
      onChange(layerId, patch, meta);
      return;
    }
    /* transform（pinch / rotate）：只写 scale/rotation；有可见位移时才附带 x/y。 */
    const patch: Patch = {
      scale: result.scale ?? 1,
      rotation: result.rotation ?? 0,
    };
    if (result.moved) {
      patch.x = result.x;
      patch.y = result.y;
    }
    recordEditorEvent('gesture.commit', {
      sessionId: result.sessionId, layerId, scope, kind: 'transform',
      targetScale: patch.scale, targetRotation: patch.rotation,
      targetX: patch.x, targetY: patch.y,
    });
    onDragEnd(0, 0, meta);
    onChange(layerId, patch, meta);
  }, [layerId, onChange, onDragCancel, onDragEnd, scope]);

  /* 系统中断（切后台/锁屏/组件卸载）：JS 侧也走幂等终态，UI 侧共享状态一起复位。 */
  const cancelActiveGesture = useCallback((reason: string) => {
    const sid = activeSessionRef.current;
    if (!sid || processedSessionsRef.current.has(sid)) return;
    processedSessionsRef.current.add(sid);
    activeSessionRef.current = 0;
    try {
      resetGestureVisuals();
    } catch {
      /* 清理异常不能阻断后续操作 */
    }
    if (dragSceneVisibleSV) dragSceneVisibleSV.value = 0;
    if (dragSelectionGateSV) dragSelectionGateSV.value = 1;
    recordEditorEvent('gesture.cancel', {sessionId: sid, layerId, scope, kind: 'system', reason});
    cancelRef.current?.({
      sessionId: sid,
      layerId,
      scope,
      kind: 'system',
      reason,
    });
  }, [resetGestureVisuals, layerId, scope, dragSceneVisibleSV, dragSelectionGateSV]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelActiveGesture('unmount');
    };
  }, [cancelActiveGesture]);

  /* 切后台/锁屏：若系统未及时回调 onFinalize，也立即清除参考线/锁定并恢复手势起点；同一会话只取消一次。 */
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state !== 'background' && state !== 'inactive') return;
      if (gestureOwner.value === 0 && !dragging.value && activeSessionRef.current === 0) return;
      cancelActiveGesture('appstate-background');
    });
    return () => sub.remove();
  }, [gestureOwner, dragging, cancelActiveGesture]);

  const gestures = useMemo(() => {
    const withSlop = (g: any) => g;
    /* FX-2761：切片几何从 SharedValue 读取（不再依赖入参变化重建手势）；
       起手冻结切片几何，但手势实例在选择/预热/解码状态变化时保持同一份。 */
    const applySliceGeometry = () => {
      'worklet';
      const s = sliceGeomSV.value;
      if (!s || !s.ready) return;
      geomOX.value = s.ox;
      geomOY.value = s.oy;
      geomOW.value = s.ow;
      geomOH.value = s.oh;
      geomVX.value = s.vx;
      geomVY.value = s.vy;
      geomVW.value = s.vw;
      geomVH.value = s.vh;
    };
    /* 以下全部是 UI 线程 worklet：只做标量/SharedValue 运算，跨线程只走 runOnJS 的单一 JS 入口。 */
    /* 画面门闸：预热好的 bundle 一启动就在 UI 线程切过去；未就绪则选框+切片一起先隐藏，
       绝不出现「选框单独移动、内容留在原地」。位移值仍照常每帧累计并提交。 */
    const beginSceneGate = () => {
      'worklet';
      /* FX-2803：选框/参考线永远是 UI 线程跟手的；只有整帧底图+切片未就绪时
         迟一步显示内容，绝不隐藏选框，也不再让用户以为「拖不动」。 */
      if (dragSelectionGateSV) dragSelectionGateSV.value = 1;
      if (!dragSceneVisibleSV) return;
      const ready = dragSceneReadySV ? dragSceneReadySV.value === 1 : false;
      dragSceneVisibleSV.value = ready ? 1 : 0;
    };
    const resetSceneGateOnCancel = () => {
      'worklet';
      if (dragSceneVisibleSV) dragSceneVisibleSV.value = 0;
      if (dragSelectionGateSV) dragSelectionGateSV.value = 1;
    };
    const setFontBadgeText = (text: string) => {
      'worklet';
      if (fontBadgeLast.value !== text) {
        fontBadgeLast.value = text;
        runOnJS(updateFontBadgeJs)(text);
      }
    };
    const claimSession = (kind: string, select: boolean, adoptExisting: boolean): number => {
      'worklet';
      let sid = adoptExisting ? sessionIdSV.value : 0;
      if (!sid) {
        sessionSeq.value += 1;
        sessionIdSV.value = sessionSeq.value;
        sid = sessionIdSV.value;
        runOnJS(startGestureJs)({sessionId: sid, layerId, scope, kind, select});
      }
      return sid;
    };
    const cancelSession = (sid: number, kind: string, reason: string, phaseName: string) => {
      'worklet';
      try {
        resetGestureVisuals();
        resetSceneGateOnCancel();
      } catch {
        /* 复位失败也必须通知 JS 侧终态 */
      }
      if (sid > 0) {
        runOnJS(finishGestureJs)({
          sessionId: sid, layerId, scope, kind,
          status: 'cancelled', phase: phaseName, message: reason,
        });
      }
    };
    const failSession = (sid: number, kind: string, phaseName: string, err: unknown) => {
      'worklet';
      try {
        resetGestureVisuals();
        resetSceneGateOnCancel();
      } catch {
        /* 恢复优先 */
      }
      const message = String(err);
      if (sid > 0) {
        runOnJS(finishGestureJs)({
          sessionId: sid, layerId, scope, kind,
          status: 'failed', phase: phaseName, message,
        });
      } else {
        runOnJS(reportGestureError)({
          gesture: kind, phase: phaseName, layerId, sessionId: 0, scope, message,
        });
      }
    };
    const commitTransformSession = (sid: number, phaseName: string) => {
      'worklet';
      if (readOnlySV.value) {
        cancelSession(sid, 'transform', 'readonly', phaseName);
        return;
      }
      const tp = transformPatchFromValues(scale.value, rotation.value) as {scale: number; rotation: number};
      const px = x.value;
      const py = y.value;
      const moved = Math.max(Math.abs(px - startX.value), Math.abs(py - startY.value)) >= 0.5;
      let nx = 0;
      let ny = 0;
      if (moved) {
        const mp = movePatchFromCanvas(px, py, size) as {x: number; y: number};
        nx = mp.x;
        ny = mp.y;
      }
      pinchActive.value = 0;
      rotateActive.value = 0;
      gestureOwner.value = 0;
      gestureMode.value = 0;
      dragging.value = false;
      phase.value = INTERACTION_PHASE.SETTLING;
      guideV.value = -1;
      guideH.value = -1;
      snapLockVLine.value = -1;
      snapLockVEdge.value = -1;
      snapLockHLine.value = -1;
      snapLockHEdge.value = -1;
      sessionIdSV.value = 0;
      runOnJS(finishGestureJs)({
        sessionId: sid, layerId, scope, kind: 'transform', status: 'committed', phase: phaseName,
        scale: tp.scale, rotation: tp.rotation, moved, x: nx, y: ny,
      });
    };
    const resize = (sx: 1 | -1, sy: 1 | -1) =>
      withSlop(Gesture.Pan()
        .minDistance(1)
        .onStart(() => {
          let sid = 0;
          try {
            if (readOnlySV.value || layerLocked || gestureOwner.value !== 0) return;
            sid = claimSession('resize', false, false);
            dragging.value = true;
            gestureMode.value = 2;
            gestureOwner.value = 2;
            phase.value = INTERACTION_PHASE.RESIZING;
            beginSceneGate();
            guideV.value = -1;
            guideH.value = -1;
            setFontBadgeText('');
            fontSnapId.value = '';
            fontSnapSize.value = 0;
            snapLockVLine.value = -1;
            snapLockVEdge.value = -1;
            snapLockHLine.value = -1;
            snapLockHEdge.value = -1;
            resizeSx.value = sx;
            resizeSy.value = sy;
            /* FX-2760：几何快照在起手瞬间冻结；切片位图是否解码完不再决定能否起手/算位移。 */
            applySliceGeometry();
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
          } catch (err) {
            failSession(sid, 'resize', 'start', err);
          }
        })
        .onUpdate(e => {
          try {
            if (gestureOwner.value !== 2) return;
            resizeLastX.value = e.translationX;
            resizeLastY.value = e.translationY;
            /* FX-2760：无论切片是否解码完成都持续算完整几何；画面门闸只决定可见性，不丢位移。 */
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
                const targets = snapTargets.value;
                /* FX-2755：删除默认自动同尺寸吸附（只保留位置辅助线）；普通用户不需要一拖就跳成别层尺寸。 */
                const sameW = 0;
                const sameH = 0;
                if (sameW > 0) {
                  kx = Math.min(1 / Math.max(0.0001, startW.value), Math.max(1e-4, sameW / Math.max(1, visW)));
                  vLine = anchorRelX + sx * visW * kx + startX.value;
                  snapLockVLine.value = -1;
                  snapLockVEdge.value = -1;
                } else {
                  const edgeX = startX.value + anchorRelX + sx * visW * kx;
                  const hitX = nearestSnapWithHysteresisSorted(edgeX, 0, targets.vLines, snapLockVLine.value, snapLockVEdge.value, SNAP_ENTER_DP, SNAP_RELEASE_DP);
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
                  const hitY = nearestSnapWithHysteresisSorted(edgeY, 0, targets.hLines, snapLockHLine.value, snapLockHEdge.value, SNAP_ENTER_DP, SNAP_RELEASE_DP);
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
              let fontSnapped = false;
              const startFontSize = Number(startFont.value);
              if (snap && !boxLayer && Number.isFinite(startFontSize) && startFontSize > 0) {
                const proposedFs = Math.min(200, Math.max(8, startFontSize * k));
                const match = nearestFontMatch(
                  proposedFs,
                  snapInfo.value.fonts || [],
                  layerId,
                  fontSnapId.value,
                );
                if (match.matched) {
                  k = Math.min(maxK, Math.max(minK, match.fontSize / startFontSize));
                  fontSnapId.value = match.id;
                  fontSnapSize.value = match.fontSize;
                  setFontBadgeText(`字号 ${Math.round(match.fontSize)}px · 与「${match.name}」一致`);
                  fontSnapped = true;
                } else {
                  fontSnapId.value = '';
                  fontSnapSize.value = 0;
                  setFontBadgeText(match.nearestName
                    ? `字号 ${Math.round(proposedFs)}px · 较「${match.nearestName}」${match.percent}%`
                    : `字号 ${Math.round(proposedFs)}px`);
                }
              }
              if (snap && !fontSnapped) {
                const sizeTh = Math.max(SNAP_ENTER_DP, 6);
                const targets = snapTargets.value;
                const rawW = visW * k;
                const rawH = visH * k;
                const sameW = 0;
                const sameH = 0;
                const dW = sizeTh + 1;
                const dH = sizeTh + 1;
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
                  const hitX = nearestSnapWithHysteresisSorted(edgeX, 0, targets.vLines, snapLockVLine.value, snapLockVEdge.value, SNAP_ENTER_DP, SNAP_RELEASE_DP);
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
                  const hitY = nearestSnapWithHysteresisSorted(edgeY, 0, targets.hLines, snapLockHLine.value, snapLockHEdge.value, SNAP_ENTER_DP, SNAP_RELEASE_DP);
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
            failSession(sessionIdSV.value, 'resize', 'update', err);
          }
        })
        .onEnd((_e, success) => {
          const sid = sessionIdSV.value;
          try {
            if (!success || gestureOwner.value !== 2) return;
            if (readOnlySV.value) {
              cancelSession(sid, 'resize', 'readonly', 'end');
              return;
            }
            /* FX-2760：有效手势松手即提交最终几何；图片尚未解码/解码失败都不再取消有效位移。 */
            const moved = Math.max(Math.abs(resizeLastX.value - resizeOriginX.value), Math.abs(resizeLastY.value - resizeOriginY.value));
            if (moved < 0.5) {
              cancelSession(sid, 'resize', 'zero-move', 'end');
              return;
            }
            if (fixedBoxLayer) {
              const kx = liveW.value;
              const ky = liveH.value;
              const nw = Math.min(1, Math.max(0.05, startW.value * kx));
              const nh = Math.min(1, Math.max(0.05, startH.value * ky));
              const ncx = Math.min(1, Math.max(0, (startX.value + liveShiftX.value) / size));
              const ncy = Math.min(1, Math.max(0, (startY.value + liveShiftY.value) / size));
              gestureOwner.value = 0;
              dragging.value = false;
              gestureMode.value = 0;
              phase.value = INTERACTION_PHASE.SETTLING;
              guideV.value = -1;
              guideH.value = -1;
              setFontBadgeText('');
              fontSnapId.value = '';
              fontSnapSize.value = 0;
              snapLockVLine.value = -1;
              snapLockVEdge.value = -1;
              snapLockHLine.value = -1;
              snapLockHEdge.value = -1;
              sessionIdSV.value = 0;
              runOnJS(finishGestureJs)({
                sessionId: sid, layerId, scope, kind: 'resize', status: 'committed', phase: 'end',
                x: ncx, y: ncy, w: nw, h: nh, hasFont: false,
              });
            } else {
              const k = liveFont.value;
              const snappedFont = fontSnapSize.value;
              const fs = boxLayer
                ? Math.max(1, startFont.value)
                : (snappedFont > 0
                  ? snappedFont
                  : Math.min(200, Math.max(8, (Number(startFont.value) || 16) * k)));
              const kApplied = boxLayer ? k : fs / Math.max(1, startFont.value);
              const nw = Math.min(1, Math.max(0.05, startW.value * kApplied));
              const nh = Math.min(1, Math.max(0.05, startH.value * kApplied));
              const ncx = Math.min(1, Math.max(0, (startX.value + liveShiftX.value) / size));
              const ncy = Math.min(1, Math.max(0, (startY.value + liveShiftY.value) / size));
              liveFont.value = kApplied;
              gestureOwner.value = 0;
              dragging.value = false;
              gestureMode.value = 0;
              phase.value = INTERACTION_PHASE.SETTLING;
              guideV.value = -1;
              guideH.value = -1;
              setFontBadgeText('');
              fontSnapId.value = '';
              fontSnapSize.value = 0;
              snapLockVLine.value = -1;
              snapLockVEdge.value = -1;
              snapLockHLine.value = -1;
              snapLockHEdge.value = -1;
              sessionIdSV.value = 0;
              runOnJS(finishGestureJs)({
                sessionId: sid, layerId, scope, kind: 'resize', status: 'committed', phase: 'end',
                x: ncx, y: ncy, w: nw, h: nh,
                hasFont: !boxLayer, fontSize: boxLayer ? 0 : fs,
              });
            }
          } catch (err) {
            failSession(sid, 'resize', 'end', err);
          }
        })
        .onFinalize((_e, success) => {
          const sid = sessionIdSV.value;
          try {
            if (!success && gestureOwner.value === 2) {
              cancelSession(sid, 'resize', 'finalize-failed', 'finalize');
            }
          } catch (err) {
            failSession(sid, 'resize', 'finalize', err);
          }
        }));

    const pan = withSlop(Gesture.Pan()
      .minDistance(DRAG_ACTIVATE_DP)
      .maxPointers(1)
      .onBegin(() => {
        try {
          if (readOnlySV.value) return;
          if (gestureOwner.value === 0 && phase.value === INTERACTION_PHASE.IDLE) {
            phase.value = INTERACTION_PHASE.PRESSED;
          }
        } catch (err) {
          failSession(0, 'press', 'begin', err);
        }
      })
      .onStart(e => {
        let sid = 0;
        try {
          if (readOnlySV.value || layerLocked || gestureOwner.value !== 0) return;
          sid = claimSession('move', true, false);
          dragging.value = true;
          gestureMode.value = 1;
          gestureOwner.value = 1;
          phase.value = INTERACTION_PHASE.DRAGGING;
          /* FX-2760：起手立即锁存画面门闸（UI 线程直接切预热好的 bundle；未就绪则框/内容一起先隐藏）。 */
          beginSceneGate();
          guideV.value = -1;
          guideH.value = -1;
          snapLockVLine.value = -1;
          snapLockVEdge.value = -1;
          snapLockHLine.value = -1;
          snapLockHEdge.value = -1;
          snapEligibleSV.value = !selectedIdSV || selectedIdSV.value === layerId ? 1 : 0;
          applySliceGeometry();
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
          resizeLastX.value = 0;
          resizeLastY.value = 0;
          liveW.value = 1;
          liveH.value = 1;
          liveFont.value = 1;
          liveShiftX.value = 0;
          liveShiftY.value = 0;
        } catch (err) {
          failSession(sid, 'move', 'start', err);
        }
      })
      .onUpdate(e => {
        try {
          if (gestureOwner.value !== 1) return;
          /* FX-2760：位移只以起手冻结的坐标/手指起点为基准，切片何时到都不重定基准、不清累计位移。 */
          const tx = e.translationX - dragOriginTx.value;
          const ty = e.translationY - dragOriginTy.value;
          const rawX = Math.min(size, Math.max(0, startX.value + tx));
          const rawY = Math.min(size, Math.max(0, startY.value + ty));
          let nx = rawX;
          let ny = rawY;
          let vLine = -1;
          let hLine = -1;
          const visCenterOffX = geomVX.value + geomVW.value / 2 - geomOX.value;
          const visCenterOffY = geomVY.value + geomVH.value / 2 - geomOY.value;
          if (snap && snapEligibleSV.value === 1) {
            const targets = snapTargets.value;
            /* 吸附用同一份可见几何：选框中心/边缘 = 设计中心 + 可见边界相对设计中心的偏移。 */
            const halfW = Math.max(0.5, geomVW.value / 2);
            const halfH = Math.max(0.5, geomVH.value / 2);
            const hitX = nearestSnapWithHysteresisSorted(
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
            const hitY = nearestSnapWithHysteresisSorted(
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
          /* FX-2803：拖动时始终画出穿过元素中心的十字参考线；命中吸附线时显示吸附线。
             全部在 UI 线程随 x/y 同帧更新，不再等 JS 渲染或只在吸附瞬间闪现。 */
          if (!(vLine >= 0)) vLine = Math.min(size, Math.max(0, x.value + visCenterOffX));
          if (!(hLine >= 0)) hLine = Math.min(size, Math.max(0, y.value + visCenterOffY));
          guideV.value = vLine;
          guideH.value = hLine;
        } catch (err) {
          failSession(sessionIdSV.value, 'move', 'update', err);
        }
      })
      .onEnd((_e, success) => {
        const sid = sessionIdSV.value;
        try {
          if (!success || gestureOwner.value !== 1) return;
          if (readOnlySV.value) {
            cancelSession(sid, 'move', 'readonly', 'end');
            return;
          }
          /* FX-2760：x/y 在每次 onUpdate 已按完整手指位移更新，哪怕切片还没回来；
             松手只要有效位移就提交同一套最终坐标，切片/画面是否就绪绝不影响提交。 */
          const sxp = startX.value;
          const syp = startY.value;
          const exp = x.value;
          const eyp = y.value;
          if (!shouldCommitMove(sxp, syp, exp, eyp)) {
            cancelSession(sid, 'move', 'zero-move', 'end');
            return;
          }
          const patch = movePatchFromCanvas(exp, eyp, size) as {x: number; y: number};
          const dx = (exp - sxp) / size;
          const dy = (eyp - syp) / size;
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
          sessionIdSV.value = 0;
          runOnJS(finishGestureJs)({
            sessionId: sid, layerId, scope, kind: 'move', status: 'committed', phase: 'end',
            dx, dy, x: patch.x, y: patch.y,
          });
        } catch (err) {
          failSession(sid, 'move', 'end', err);
        }
      })
      .onFinalize((_e, success) => {
        const sid = sessionIdSV.value;
        try {
          if (!success && gestureOwner.value === 1) {
            cancelSession(sid, 'move', 'finalize-failed', 'finalize');
          } else if (gestureOwner.value === 0 && phase.value === INTERACTION_PHASE.PRESSED) {
            phase.value = INTERACTION_PHASE.IDLE;
          }
        } catch (err) {
          failSession(sid, 'move', 'finalize', err);
        }
      }));

    const pinch = Gesture.Pinch()
      .onStart(() => {
        let sid = 0;
        try {
          if (readOnlySV.value || layerLocked || gestureOwner.value === 2) return;
          const owner = gestureOwner.value;
          if (owner === 0) {
            sid = claimSession('transform', true, false);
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
            applySliceGeometry();
          } else if (owner === 1) {
            /* 单指拖动中加第二指：沿用同一个会话，由双指/旋转最终只提交一次终态。 */
            sid = claimSession('transform', false, true);
            startScale.value = scale.value;
            startRotation.value = rotation.value;
          } else {
            sid = sessionIdSV.value;
          }
          if (!sid) return;
          pinchRawScale.value = 1;
          pinchBaseRaw.value = 1;
          rotateRawDeg.value = 0;
          rotateBaseDeg.value = 0;
          pinchActive.value = 1;
          gestureOwner.value = 3;
          gestureMode.value = 3;
          dragging.value = true;
          phase.value = INTERACTION_PHASE.TRANSFORMING;
          if (owner === 0) beginSceneGate();
          guideV.value = -1;
          guideH.value = -1;
          snapLockVLine.value = -1;
          snapLockVEdge.value = -1;
          snapLockHLine.value = -1;
          snapLockHEdge.value = -1;
        } catch (err) {
          failSession(sid || sessionIdSV.value, 'pinch', 'start', err);
        }
      })
      .onUpdate(e => {
        try {
          if (gestureOwner.value !== 3 && gestureOwner.value !== 4) return;
          if (pinchActive.value !== 1) return;
          pinchRawScale.value = e.scale;
          const factor = e.scale / Math.max(0.01, pinchBaseRaw.value);
          scale.value = Math.min(3, Math.max(0.5, startScale.value * factor));
        } catch (err) {
          failSession(sessionIdSV.value, 'pinch', 'update', err);
        }
      })
      .onEnd((_e, success) => {
        const sid = sessionIdSV.value;
        try {
          if (!success || pinchActive.value !== 1) return;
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
          commitTransformSession(sid, 'pinch-end');
        } catch (err) {
          failSession(sid, 'pinch', 'end', err);
        }
      })
      .onFinalize((_e, success) => {
        const sid = sessionIdSV.value;
        try {
          const wasPinch = pinchActive.value === 1;
          pinchActive.value = 0;
          if (!success && wasPinch) {
            if (gestureOwner.value === 3) {
              if (rotateActive.value === 1) {
                gestureOwner.value = 4;
                scale.value = startScale.value;
              } else {
                cancelSession(sid, 'transform', 'pinch-finalize-failed', 'finalize');
              }
            } else if (gestureOwner.value === 4) {
              scale.value = startScale.value;
            }
          }
        } catch (err) {
          failSession(sid, 'pinch', 'finalize', err);
        }
      });

    const rotate = Gesture.Rotation()
      .onStart(() => {
        let sid = 0;
        try {
          if (readOnlySV.value || layerLocked || gestureOwner.value === 2) return;
          const owner = gestureOwner.value;
          if (owner === 0) {
            sid = claimSession('transform', true, false);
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
            applySliceGeometry();
            rotateRawDeg.value = 0;
            rotateBaseDeg.value = 0;
          } else if (owner === 1) {
            sid = claimSession('transform', false, true);
            startRotation.value = rotation.value;
            startScale.value = scale.value;
            rotateRawDeg.value = 0;
            rotateBaseDeg.value = 0;
          } else if (owner === 3) {
            sid = sessionIdSV.value;
            startRotation.value = rotation.value;
            rotateRawDeg.value = 0;
            rotateBaseDeg.value = 0;
          } else {
            sid = sessionIdSV.value;
          }
          if (!sid) return;
          rotateActive.value = 1;
          gestureOwner.value = 4;
          gestureMode.value = 4;
          dragging.value = true;
          phase.value = INTERACTION_PHASE.TRANSFORMING;
          if (owner === 0) beginSceneGate();
          guideV.value = -1;
          guideH.value = -1;
          snapLockVLine.value = -1;
          snapLockVEdge.value = -1;
          snapLockHLine.value = -1;
          snapLockHEdge.value = -1;
        } catch (err) {
          failSession(sid || sessionIdSV.value, 'rotate', 'start', err);
        }
      })
      .onUpdate(e => {
        try {
          if (gestureOwner.value !== 3 && gestureOwner.value !== 4) return;
          if (rotateActive.value !== 1) return;
          const rawDeg = (e.rotation * 180) / Math.PI;
          rotateRawDeg.value = rawDeg;
          const raw = startRotation.value + (rawDeg - rotateBaseDeg.value);
          const snapped = Math.round(raw / 15) * 15;
          rotation.value = Math.abs(raw - snapped) < 6 ? snapped : raw;
        } catch (err) {
          failSession(sessionIdSV.value, 'rotate', 'update', err);
        }
      })
      .onEnd((_e, success) => {
        const sid = sessionIdSV.value;
        try {
          if (!success || rotateActive.value !== 1) return;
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
          commitTransformSession(sid, 'rotate-end');
        } catch (err) {
          failSession(sid, 'rotate', 'end', err);
        }
      })
      .onFinalize((_e, success) => {
        const sid = sessionIdSV.value;
        try {
          const wasRotate = rotateActive.value === 1;
          rotateActive.value = 0;
          if (!success && wasRotate) {
            if (gestureOwner.value === 4) {
              if (pinchActive.value === 1) {
                gestureOwner.value = 3;
                rotation.value = startRotation.value;
              } else {
                cancelSession(sid, 'transform', 'rotate-finalize-failed', 'finalize');
              }
            } else if (gestureOwner.value === 3) {
              rotation.value = startRotation.value;
            }
          }
        } catch (err) {
          failSession(sid, 'rotate', 'finalize', err);
        }
      });

    /* 2026-12-25：选中统一由画布根部 Tap 命中裁决（见 handleCanvasTap）；图层只保留拖动/双指/旋转手势，
       不再各自挂 Tap 与背景竞争。锁定图层由根部 Tap 命中后同样可选中。 */
    return {
      gesture: layerLocked ? null : Gesture.Simultaneous(pan, pinch, rotate),
      gTL: layerLocked ? null : resize(-1, -1),
      gTR: layerLocked ? null : resize(1, -1),
      gBL: layerLocked ? null : resize(-1, 1),
      gBR: layerLocked ? null : resize(1, 1),
    };
  }, [
    layerId, layerLocked, layer.fontSize, size, fixedBoxLayer, boxLayer, uniformResize,
    boxW, boxH, normW, normH, snap, snapInfo,
    guideV, guideH, fontBadgeLast, updateFontBadgeJs, fontSnapId, fontSnapSize, snapLockVLine, snapLockVEdge, snapLockHLine, snapLockHEdge,
    dragging, startW, startH, startFont, startBoxW, startBoxH, liveW, liveH, liveFont,
    liveShiftX, liveShiftY, dragOriginTx, dragOriginTy,
    dragSceneVisibleSV, dragSceneReadySV, dragSelectionGateSV,
    resizeLastX, resizeLastY, resizeOriginX, resizeOriginY, resizeSx, resizeSy,
    resizeVisW, resizeVisH, resizeAnchorRelX, resizeAnchorRelY,
    pinchRawScale, pinchBaseRaw, rotateRawDeg, rotateBaseDeg, gestureMode, gestureOwner, phase,
    pinchActive, rotateActive,
    geomOX, geomOY, geomOW, geomOH, geomVX, geomVY, geomVW, geomVH,
    startX, startY, x, y, startScale, scale, startRotation, rotation,
    onSelect, startGestureJs, finishGestureJs, resetGestureVisuals,
    sessionSeq, sessionIdSV, sliceGeomSV, readOnlySV,
  ]);
  const {gesture, gTL, gTR, gBL, gBR} = gestures;

  if (!layer.visible) return null;

  /* FX-2761：唯一命中容器 —— 由父级 buildLayerHitRects 生成的真实内容框（dp），
     选中/取消选中不切换定位体系（不再有 left/top ↔ transform 两套），不覆盖相邻真实内容。 */
  const hitStyle = hitRect
    ? {
        left: Math.max(0, Number(hitRect.left) || 0),
        top: Math.max(0, Number(hitRect.top) || 0),
        width: Math.max(1, Number(hitRect.width) || 1),
        height: Math.max(1, Number(hitRect.height) || 1),
        zIndex,
        backgroundColor: 'transparent',
      }
    : {
        left: 0,
        top: 0,
        width: 0,
        height: 0,
        zIndex,
        pointerEvents: 'none' as const,
      };
  const layerHitView = (
    <View
      collapsable={false}
      style={[styles.layer, hitStyle]}
      accessibilityLabel={`canvas-layer:${layerId}:${contentProvider}:${geometryToken}`} />
  );
  return (
    <>
      {gesture ? (
        <GestureDetector gesture={gesture}>
          {layerHitView}
        </GestureDetector>
      ) : layerHitView}
      {/* FX-2804：选框/切片/参考线的动画样式只挂在「当前选中层」一个子组件里；
          以前每个图层都无条件创建 ~10 个 useAnimatedStyle/useDerivedValue，图层越多
          UI 线程每帧要跑的 mapper 越多，直接导致元素多就卡。 */}
      {selected ? (
        <SelectionChrome
          selected={selected}
          size={size}
          layerId={layerId}
          layerLocked={layerLocked}
          handles={handles}
          snap={snap}
          geometryReady={geometryReady}
          fixedBoxLayer={fixedBoxLayer}
          selectionPad={selectionPad}
          dragSpriteUri={dragSpriteUri}
          dragSpriteActive={dragSpriteActive}
          dragSceneVisibleSV={dragSceneVisibleSV}
          dragSelectionGateSV={dragSelectionGateSV}
          validatedSpriteMeta={validatedSpriteMeta}
          origin={origin}
          renderBoxW={renderBoxW}
          renderBoxH={renderBoxH}
          fontBadge={fontBadge}
          onSpriteDecoded={onSpriteDecoded}
          x={x}
          y={y}
          scale={scale}
          rotation={rotation}
          liveW={liveW}
          liveH={liveH}
          liveFont={liveFont}
          liveShiftX={liveShiftX}
          liveShiftY={liveShiftY}
          geomOX={geomOX}
          geomOY={geomOY}
          geomVX={geomVX}
          geomVY={geomVY}
          geomVW={geomVW}
          geomVH={geomVH}
          guideV={guideV}
          guideH={guideH}
          gTL={gTL}
          gTR={gTR}
          gBL={gBL}
          gBR={gBR}
        />
      ) : null}
    </>
  );
}

/** FX-2804：只给当前选中层挂载的动画覆盖层（选框/把手/切片/参考线/字号徽标）。 */
function SelectionChrome({
  selected, size, layerId, layerLocked, handles, snap, geometryReady,
  fixedBoxLayer, selectionPad, dragSpriteUri, dragSpriteActive,
  dragSceneVisibleSV, dragSelectionGateSV, validatedSpriteMeta, origin,
  renderBoxW, renderBoxH, fontBadge, onSpriteDecoded,
  x, y, scale, rotation, liveW, liveH, liveFont, liveShiftX, liveShiftY,
  geomOX, geomOY, geomVX, geomVY, geomVW, geomVH, guideV, guideH,
  gTL, gTR, gBL, gBR,
}: {
  selected: boolean;
  size: number;
  layerId: string;
  layerLocked: boolean;
  handles: boolean;
  snap: boolean;
  geometryReady: boolean;
  fixedBoxLayer: boolean;
  selectionPad: number;
  dragSpriteUri: string | null;
  dragSpriteActive: boolean;
  dragSceneVisibleSV?: {value: number};
  dragSelectionGateSV?: {value: number};
  validatedSpriteMeta: any;
  origin: any;
  renderBoxW: number;
  renderBoxH: number;
  fontBadge: string;
  onSpriteDecoded?: (uri: string | null) => void;
  x: any; y: any; scale: any; rotation: any;
  liveW: any; liveH: any; liveFont: any; liveShiftX: any; liveShiftY: any;
  geomOX: any; geomOY: any; geomVX: any; geomVY: any; geomVW: any; geomVH: any;
  guideV: any; guideH: any;
  gTL: any; gTR: any; gBL: any; gBR: any;
}) {
  const [decodedSpriteUri, setDecodedSpriteUri] = useState<string | null>(null);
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
  const showSprite = Boolean(selected && dragSpriteUri && validatedSpriteMeta);
  const spriteReady = Boolean(showSprite && decodedSpriteUri === dragSpriteUri);
  /* FX-2760：切片/上层可见性由 UI 线程门闸驱动（不等 React state），起手即可与选框同帧出现。 */
  const spriteVisibleStyle = useAnimatedStyle(() => {
    const gate = dragSceneVisibleSV ? dragSceneVisibleSV.value : (dragSpriteActive ? 1 : 0);
    return {opacity: spriteReady && gate ? 1 : 0};
  });
  const selectionOverlayStyle = useAnimatedStyle(() => ({
    /* FX-2803：选框永远显示；拖动中不再被内容门闸一起隐藏。 */
    opacity: 1,
  }));

  /* 切片预解码：选中后就把切片 Image 常驻挂载（opacity 0），onLoad 才允许显示。 */
  useEffect(() => {
    if (!dragSpriteUri) {
      setDecodedSpriteUri(null);
      onSpriteDecoded?.(null);
      return;
    }
    if (decodedSpriteUri === dragSpriteUri) onSpriteDecoded?.(dragSpriteUri);
  }, [dragSpriteUri, decodedSpriteUri, onSpriteDecoded]);

  const showSelection = Boolean(selected && geometryReady);
  return (
    <>
      {showSprite ? (
        /* 临时切片画面独立于命中容器：只由同一份 x/y/liveShift/liveK/scale/rotation 矩阵驱动，
           松手后保留到新高清整帧真正上屏，命中容器位置全程不因选中/切片到达改变。 */
        <Animated.View
          pointerEvents="none"
          style={[
            styles.layer,
            {width: renderBoxW, height: renderBoxH, zIndex: 90},
            anim,
          ]}>
          <Animated.View
            pointerEvents="none"
            style={[{
              position: 'absolute',
              left: -((origin.x - origin.w / 2) * size) + (renderBoxW - origin.w * size) / 2,
              top: -((origin.y - origin.h / 2) * size) + (renderBoxH - origin.h * size) / 2,
              width: size,
              height: size,
            }, spriteVisibleStyle]}>
            <Image
              key={dragSpriteUri ?? 'none'}
              source={{uri: dragSpriteUri ?? undefined}}
              fadeDuration={0}
              resizeMode="stretch"
              onLoad={() => {
                if (dragSpriteUri) setDecodedSpriteUri(dragSpriteUri);
              }}
              style={{width: size, height: size}}
            />
          </Animated.View>
        </Animated.View>
      ) : null}
      {showSelection ? (
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFillObject, styles.selectionOverlay, selectionOverlayStyle]}
          accessibilityLabel={`canvas-selection:${layerId}:selection-only`}>
          <Animated.View style={[styles.edgeH, topEdgeStyle]} />
          <Animated.View style={[styles.edgeH, bottomEdgeStyle]} />
          <Animated.View style={[styles.edgeV, leftEdgeStyle]} />
          <Animated.View style={[styles.edgeV, rightEdgeStyle]} />
        </Animated.View>
      ) : null}
      {showSelection && handles && !layerLocked ? (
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
      {selected && fontBadge ? (
        <View pointerEvents="none" style={styles.fontBadgeWrap}>
          <View style={styles.fontBadgePill}>
            <Text style={styles.fontBadgeText} allowFontScaling={false}>{fontBadge}</Text>
          </View>
        </View>
      ) : null}
    </>
  );
}

const MemoLayer = React.memo(DraggableLayer, (a, b) => (
  a.layer === b.layer && a.size === b.size && a.selected === b.selected && a.handles === b.handles
  && a.zIndex === b.zIndex
  && a.hitRect === b.hitRect && a.geometryToken === b.geometryToken
  && a.contentProvider === b.contentProvider && a.dragSpriteUri === b.dragSpriteUri
  && a.dragSpriteMeta === b.dragSpriteMeta
  && a.paintBounds === b.paintBounds
  && a.layerBounds === b.layerBounds
  && a.framePainted === b.framePainted
  && a.dragSpriteActive === b.dragSpriteActive && a.dragContentReady === b.dragContentReady
  && a.dragSceneVisibleSV === b.dragSceneVisibleSV
  && a.dragSceneReadySV === b.dragSceneReadySV
  && a.dragSelectionGateSV === b.dragSelectionGateSV
  && a.settleActive === b.settleActive
  && a.readOnly === b.readOnly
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
  guideV: {position: 'absolute', left: 0, top: 0, width: 1, backgroundColor: colors.accent, opacity: 0.7, zIndex: 100002},
  guideH: {position: 'absolute', left: 0, top: 0, height: 1, backgroundColor: colors.accent, opacity: 0.7, zIndex: 100002},
  fontBadgeWrap: {position: 'absolute', top: 10, left: 12, right: 12, alignItems: 'center', zIndex: 100003},
  fontBadgePill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(18,18,22,0.9)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.24)',
  },
  fontBadgeText: {color: '#FFFFFF', fontSize: 12, fontWeight: '600'},
  handleDot: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: 12,
    height: 12,
    zIndex: 100001,
  },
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