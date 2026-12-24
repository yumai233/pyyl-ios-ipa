/**
 * ProCanvas.tsx — 完整模式画布（selection-only 叠加层）
 *
 * 表盘内容（几何 / 图片 / 文字 / 图标 / 槽位 / 字体 / 动画帧）一律由统一引擎帧
 * （`renderUri` / `previewFrameUri`）提供；本组件只保留编辑器交互层：
 *   · 点选热区、选框、多选框、四角把手；
 *   · 网格 / 标尺 / 安全区 / 用户参考线；
 *   · 拖动位移（Reanimated shared value）与真实切片贴图（`dragSpriteUri`）。
 *
 * FX-2716：拖动 / 双指缩放全部改成 RNGH Gesture + Reanimated worklet（UI 线程），
 * 逐帧不再回 JS 线程；缩放统一作用于「内容 + 叠加层」同一层，
 * 手指位移按当前缩放换算，保证放大缩小时画面与选框、贴图始终 1:1 跟手。
 *
 * 不再自绘图层：没有引擎帧时统一进入等待态（waiting），不画默认表盘 / 系统字 / 矢量图标。
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {ActivityIndicator, Image, Pressable, StyleSheet, Text, View} from 'react-native';
import {Gesture, GestureDetector} from 'react-native-gesture-handler';
import Animated, {runOnJS, useAnimatedStyle, useSharedValue} from 'react-native-reanimated';
import Svg, {Circle, G, Line, Rect, Text as SvgText} from 'react-native-svg';
import {snapMove} from '../../../../src/watchfaces/editor/EditorSnap.mjs';
import type {Scene, SceneLayer} from '../../editor-core';
import {colors} from '../../design/tokens';
import {DecodedImage, StableImage} from '../editor/canvas/StableImage';

type Props = {
  scene: Scene;
  size: number;
  selectedId: string | null;
  zoom: number;
  onSelect: (id: string | null) => void;
  onDragEnd: (dx: number, dy: number) => void;
  onZoom: (zoom: number) => void;
  /** 长按部件（C-LINK：长按锁定/解锁）。 */
  onLongPress?: (id: string) => void;
  /** 点 A 再双击 B（C-LINK：依次双击编组）。 */
  onGroup?: (baseId: string, otherId: string) => void;
  /** 拖动开始（上层把「选中层」从静态渲染里拿掉，改由画布跟手画）。 */
  onDragStart?: (id: string) => void;
  /** 拖动中（当前位移，scene 坐标）。 */
  onDragMove?: (dx: number, dy: number) => void;
  /** 没有真正移动就松手（点选 / 长按），上层清掉拖动底图。 */
  onDragCancel?: () => void;
  /** 松手后到整张新图回来之前，选中层继续保持这个位移。 */
  settleDrag?: {dx: number; dy: number} | null;
  /** 当前画面提供者（engine-current / engine-last-same-page / waiting / engine-drag-slice）。 */
  frameProvider?: string;
  /** 引擎帧未就绪时明确等待，绝不闪默认矢量自绘。 */
  frameWaiting?: boolean;
  /** 连续重试仍失败：显示真实错误与人工重试入口。 */
  frameError?: boolean;
  onRetryFrame?: () => void;
  /** 动画预览帧（data URI 或 file URI）；null = 不覆盖。 */
  previewFrameUri?: string | null;
  /** 引擎用网页同源 DesignRender 渲出的整张 PNG（拖动期可能是底图）；有它就不再自绘图层。 */
  renderUri?: string | null;
  /** FX-2663：刚进入工程、首帧还没渲好时先显示草稿已有封面（不再转圈圈等首帧）。 */
  coverUri?: string | null;
  /** 当前完整整帧（不随拖动切成底图）；用于 StableImage 不闪换帧。 */
  frameUri?: string | null;
  /** 拖动底图（静止时也传入用于隐藏预解码）。 */
  dragBaseUri?: string | null;
  /** 父层判定底图/切片键与当前帧一致（不匹配时不得把旧底图/旧切片盖上去）。 */
  dragVisualKeysReady?: boolean;
  /** 完整整帧真正 onLoad 上屏后回调（父层据此撤掉松手后的底图+切片）。 */
  onFrameShown?: (uri: string | null) => void;
  /** 常亮预览亮度 0.25–1（只影响预览）。 */
  aodDim?: number;
  /** 拖动时用「整图里裁下这一层」来跟手，保证和松手后的像素一致（所见即所得）。 */
  dragSpriteUri?: string | null;
  /** 多选时把每一个选中层都画虚线框（拖动仍只作用于 selectedId）。 */
  selectedIds?: string[];
  /** 网格（与网页端的「网格」开关同一件事）。 */
  grid?: boolean;
  /** 网格间距（scene 单位，默认 8px）。 */
  gridSize?: number;
  /** 标尺：每 25 一格、每 100 标数字（网页「标尺」）。 */
  ruler?: boolean;
  /** 吸附开关（网页「吸附」）。 */
  snap?: boolean;
  /** 安全区：圆屏边缘提醒圈的内缩比例（0–0.2）；null = 不画。 */
  safeInset?: number | null;
  /** 用户拖出来的参考线（scene 坐标）。 */
  guideLines?: {v: number[]; h: number[]};
  /** 拖动参考线时上报新位置（网页「拖出竖线/横线」可在画布上按住拖）。 */
  onGuideChange?: (kind: 'v' | 'h', index: number, value: number) => void;
};

type HitLayer = {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  visible: boolean;
  order: number;
};

/** FX-2757：所有手势 worklet 异常统一回 JS 记录（gesture/phase/layerId/sessionId/message/stack），禁止 catch {}。 */
function reportProGestureError(detail: {
  gesture: string;
  phase: string;
  layerId?: string;
  sessionId?: number;
  message: string;
}) {
  try {
    const stack = new Error().stack || '';
    if (typeof console !== 'undefined' && typeof console.warn === 'function') {
      console.warn('[ProCanvas] gesture callback failed:', JSON.stringify({...detail, stack}));
    }
  } catch {
    /* 日志失败不影响恢复 */
  }
}

/** UI 线程命中：可见 + 包含落点，面积最小优先，同面积按 order 从上到下。 */
function hitLayerWorklet(layers: HitLayer[], x: number, y: number): HitLayer | null {
  'worklet';
  let best: HitLayer | null = null;
  let bestArea = Number.MAX_SAFE_INTEGER;
  for (let i = 0; i < layers.length; i += 1) {
    const item = layers[i];
    if (!item || !item.visible) continue;
    if (x < item.x || x > item.x + item.w || y < item.y || y > item.y + item.h) continue;
    const area = Math.max(1, item.w) * Math.max(1, item.h);
    if (!best || area < bestArea || (area === bestArea && item.order > best.order)) {
      best = item;
      bestArea = area;
    }
  }
  return best;
}

function layerBoxWorklet(layers: HitLayer[], id: string): HitLayer | null {
  'worklet';
  for (let i = 0; i < layers.length; i += 1) {
    if (layers[i] && layers[i].id === id) return layers[i];
  }
  return null;
}

/** UI 线程吸附：与 EditorSnap.snapMove 同口径（画布边/中线 + 其它层边/中线）。 */
function snapDragWorklet(
  layers: HitLayer[],
  excludeId: string,
  box: HitLayer,
  dx: number,
  dy: number,
  threshold: number,
  master: number,
): {dx: number; dy: number; gv: number; gh: number} {
  'worklet';
  let bestX = 0;
  let bestXAbs = threshold + 1;
  let gv = -1;
  let bestY = 0;
  let bestYAbs = threshold + 1;
  let gh = -1;
  const x = box.x;
  const y = box.y;
  const w = Math.max(1, box.w);
  const h = Math.max(1, box.h);
  const vLines = [0, master / 2, master];
  const hLines = [0, master / 2, master];
  for (let i = 0; i < layers.length; i += 1) {
    const item = layers[i];
    if (!item || item.id === excludeId || !item.visible) continue;
    const ow = Math.max(1, item.w);
    const oh = Math.max(1, item.h);
    vLines.push(item.x, item.x + ow / 2, item.x + ow);
    hLines.push(item.y, item.y + oh / 2, item.y + oh);
  }
  const candX = [x + dx, x + dx + w / 2, x + dx + w];
  const candY = [y + dy, y + dy + h / 2, y + dy + h];
  for (let i = 0; i < vLines.length; i += 1) {
    for (let j = 0; j < candX.length; j += 1) {
      const delta = vLines[i] - candX[j];
      const abs = delta < 0 ? -delta : delta;
      if (abs <= threshold && abs < bestXAbs) {
        bestX = delta;
        bestXAbs = abs;
        gv = vLines[i];
      }
    }
  }
  for (let i = 0; i < hLines.length; i += 1) {
    for (let j = 0; j < candY.length; j += 1) {
      const delta = hLines[i] - candY[j];
      const abs = delta < 0 ? -delta : delta;
      if (abs <= threshold && abs < bestYAbs) {
        bestY = delta;
        bestYAbs = abs;
        gh = hLines[i];
      }
    }
  }
  return {dx: dx + bestX, dy: dy + bestY, gv, gh};
}

export function ProCanvas({scene, size, selectedId, selectedIds, zoom, onSelect, onDragEnd, onZoom, aodDim = 1, onLongPress, onGroup, onDragStart, onDragMove, onDragCancel, coverUri, settleDrag, previewFrameUri, renderUri, frameUri, dragBaseUri, dragVisualKeysReady = true, onFrameShown, frameProvider = 'engine-current', frameWaiting = false, frameError = false, onRetryFrame, grid = false, gridSize = 8, ruler = false, snap = true, safeInset = null, guideLines, onGuideChange, dragSpriteUri = null}: Props) {
  const [dragActive, setDragActive] = useState(false);
  const [baseDecodedUri, setBaseDecodedUri] = useState<string | null>(null);
  const [spriteDecodedUri, setSpriteDecodedUri] = useState<string | null>(null);
  const latestSpriteUri = useRef<string | null>(dragSpriteUri);
  latestSpriteUri.current = dragSpriteUri;
  const dragX = useSharedValue(0);
  const dragY = useSharedValue(0);
  const zoomSV = useSharedValue(Math.max(0.5, Math.min(4, Number(zoom) || 1)));
  const pinchStartZoom = useSharedValue(1);
  const hitIdSV = useSharedValue('');
  const dragStartedSV = useSharedValue(0);
  const guideKindSV = useSharedValue(0);
  const guideIndexSV = useSharedValue(0);
  const guidePosSV = useSharedValue(0);
  const snapV = useSharedValue(-1);
  const snapH = useSharedValue(-1);
  const gestureSessionSeq = useSharedValue(0);
  const gestureSessionId = useSharedValue(0);
  const tapRef = useRef<{id: string; at: number} | null>(null);
  const dragRef = useRef<{started: boolean; dx: number; dy: number; others: {box: {x: number; y: number; w: number; h: number}; visible: boolean}[]; guide?: {kind: 'v' | 'h'; index: number} | null}>({started: false, dx: 0, dy: 0, others: [], guide: null});
  const dragStartBoxRef = useRef<{x: number; y: number; w: number; h: number} | null>(null);
  const selected = scene.layers.find(layer => layer.id === selectedId) ?? null;
  /* 多选时每个选中层都画虚线框（拖动只动 selectedId 那一层）。 */
  const extraSelected = (selectedIds ?? [])
    .filter(id => id !== selectedId)
    .map(id => scene.layers.find(layer => layer.id === id))
    .filter(Boolean) as SceneLayer[];
  useEffect(() => {
    if (!settleDrag) {
      dragX.value = 0;
      dragY.value = 0;
      snapV.value = -1;
      snapH.value = -1;
    }
  }, [settleDrag, dragX, dragY, snapV, snapH]);
  useEffect(() => {
    const z = Math.max(0.5, Math.min(4, Number(zoom) || 1));
    if (Math.abs(zoomSV.value - z) > 1e-4) zoomSV.value = z;
  }, [zoom, zoomSV]);
  const scale = size / scene.target;
  /* 画布手势只在 UI 线程用到的数据提前拍平成纯数字数组，避免 worklet 里碰 scene / layer 对象方法。 */
  const hitLayers = useMemo<HitLayer[]>(() => scene.layers.map(layer => ({
    id: String(layer.id || ''),
    x: Number(layer.box?.x) || 0,
    y: Number(layer.box?.y) || 0,
    w: Math.max(1, Number(layer.box?.w) || 1),
    h: Math.max(1, Number(layer.box?.h) || 1),
    visible: layer.visible !== false,
    order: Number((layer as {order?: number}).order) || 0,
  })), [scene]);
  const guideVals = useMemo(() => ({v: guideLines?.v ?? [], h: guideLines?.h ?? []}), [guideLines]);
  const canDragGuide = Boolean(guideLines && onGuideChange);
  const sceneTarget = scene.target;
  const sizePx = size;
  const hasDragMove = Boolean(onDragMove);
  /* 网格（间距可调，默认 8px，与网页的「网格间距」一致）。 */
  const gridInner = (() => {
    if (!grid) return null;
    const step = Math.max(2, Number(gridSize) || 8);
    const lines = [];
    let i = 0;
    for (let at = step; at < scene.target; at += step) {
      i += 1;
      lines.push(<Line key={`gv${i}`} x1={at} y1={0} x2={at} y2={scene.target} stroke="rgba(255,255,255,0.14)" strokeWidth={1} />);
      lines.push(<Line key={`gh${i}`} x1={0} y1={at} x2={scene.target} y2={at} stroke="rgba(255,255,255,0.14)" strokeWidth={1} />);
    }
    return lines;
  })();
  /* 标尺 —— 每 25 一格、每 100 标数字（网页「标尺」同一口径）。 */
  const rulerInner = (() => {
    if (!ruler) return null;
    const out = [];
    for (let at = 25; at < scene.target; at += 25) {
      const major = at % 100 === 0;
      out.push(<Line key={`rv${at}`} x1={at} y1={0} x2={at} y2={scene.target} stroke={major ? 'rgba(120,200,255,0.35)' : 'rgba(120,200,255,0.16)'} strokeWidth={major ? 1.4 : 1} />);
      out.push(<Line key={`rh${at}`} x1={0} y1={at} x2={scene.target} y2={at} stroke={major ? 'rgba(120,200,255,0.35)' : 'rgba(120,200,255,0.16)'} strokeWidth={major ? 1.4 : 1} />);
    }
    for (let at = 100; at < scene.target; at += 100) {
      out.push(<SvgText key={`rt${at}`} x={6} y={at - 4} fill="rgba(120,200,255,0.75)" fontSize={16}>{String(at)}</SvgText>);
      out.push(<SvgText key={`rt2${at}`} x={at + 4} y={16} fill="rgba(120,200,255,0.75)" fontSize={16}>{String(at)}</SvgText>);
    }
    return out;
  })();
  /* 安全区（圆屏边缘提醒圈，内缩比例来自「辅助线」）。 */
  const safeInner = safeInset === null || safeInset === undefined
    ? null
    : (
      <Circle
        cx={scene.target / 2}
        cy={scene.target / 2}
        r={(scene.target / 2) * (1 - Math.max(0, Math.min(0.2, safeInset)))}
        fill="none"
        stroke="rgba(255,150,60,0.6)"
        strokeWidth={2}
        strokeDasharray="10 8"
      />
    );
  /* 用户参考线。 */
  const guideInner = (() => {
    if (!guideLines) return null;
    return (
      <G>
        {(guideLines.v || []).map((x, index) => (
          <Line key={`uv${index}`} x1={x} y1={0} x2={x} y2={scene.target} stroke="rgba(255,120,60,0.75)" strokeWidth={1.5} />
        ))}
        {(guideLines.h || []).map((y, index) => (
          <Line key={`uh${index}`} x1={0} y1={y} x2={scene.target} y2={y} stroke="rgba(255,120,60,0.75)" strokeWidth={1.5} />
        ))}
      </G>
    );
  })();
  const overlayInner = (
    <>
      {gridInner}
      {rulerInner}
      {safeInner}
      {guideInner}
    </>
  );
  /* 不闪切换：整帧永远走 StableImage（新帧解码完成才换）；底图/切片都解码完成才同帧盖上去。 */
  const stableRenderUri: string | null = ((frameUri !== undefined ? frameUri : renderUri) ?? renderUri) ?? null;
  const shownMainUri = previewFrameUri ?? stableRenderUri ?? null;
  const overlayBaseUri = dragBaseUri !== undefined
    ? dragBaseUri
    : (renderUri && renderUri !== shownMainUri ? renderUri : null);
  const dragVisualReady = Boolean(
    dragVisualKeysReady &&
    (dragActive || settleDrag) &&
    selected &&
    dragSpriteUri &&
    overlayBaseUri &&
    baseDecodedUri === overlayBaseUri &&
    spriteDecodedUri === dragSpriteUri,
  );
  /* 松手那一刻模型里这一层的位置已经变了；把「松手瞬间的框」冻住，等新整帧回来再解冻。 */
  const frozenBoxRef = useRef<{x: number; y: number; w: number; h: number} | null>(null);
  const dragMoveStyle = useAnimatedStyle(() => ({
    transform: [{translateX: dragX.value * scale}, {translateY: dragY.value * scale}],
  }));
  /* 双指缩放只改 UI 线程共享值；内容与叠加层（含选框/贴图）共用一个缩放层。 */
  const zoomStyle = useAnimatedStyle(() => ({
    transform: [{scale: zoomSV.value}],
  }));
  const snapVStyle = useAnimatedStyle(() => ({
    opacity: snapV.value >= 0 ? 1 : 0,
    transform: [{translateX: snapV.value >= 0 ? snapV.value * scale : -10000}],
  }));
  const snapHStyle = useAnimatedStyle(() => ({
    opacity: snapH.value >= 0 ? 1 : 0,
    transform: [{translateY: snapH.value >= 0 ? snapH.value * scale : -10000}],
  }));
  const guideDragVStyle = useAnimatedStyle(() => ({
    opacity: guideKindSV.value === 1 ? 1 : 0,
    transform: [{translateX: guidePosSV.value * scale}],
  }));
  const guideDragHStyle = useAnimatedStyle(() => ({
    opacity: guideKindSV.value === 2 ? 1 : 0,
    transform: [{translateY: guidePosSV.value * scale}],
  }));

  /* 上层每次渲染都会传新的内联回调；用 ref 承接，手势对象不因选中/切页签重渲染而重建。 */
  const callbacksRef = useRef({onSelect, onGroup, onDragStart, onDragMove, onDragEnd, onDragCancel, onGuideChange, onLongPress, onZoom, sceneTarget: scene.target, selectedBox: null as {x: number; y: number; w: number; h: number} | null});
  callbacksRef.current = {onSelect, onGroup, onDragStart, onDragMove, onDragEnd, onDragCancel, onGuideChange, onLongPress, onZoom, sceneTarget: scene.target, selectedBox: selected ? selected.box : null};
  /* ---------------- JS 回调：只在按下 / 松手 / 参考线落点时跑，逐帧不跨桥 ---------------- */
  const handlePressHit = useCallback((hit: {id: string} | null) => {
    const cb = callbacksRef.current;
    if (!hit) {
      cb.onSelect(null);
      return;
    }
    cb.onSelect(hit.id);
    const now = Date.now();
    const last = tapRef.current;
    if (last && last.id !== hit.id && now - last.at < 320 && cb.onGroup) {
      cb.onGroup(last.id, hit.id);
      tapRef.current = null;
    } else {
      tapRef.current = {id: hit.id, at: now};
    }
  }, []);
  const beginDrag = useCallback((hit: {id: string; box: {x: number; y: number; w: number; h: number}}) => {
    dragRef.current = {started: true, dx: 0, dy: 0, others: [], guide: null};
    dragStartBoxRef.current = hit.box;
    setDragActive(true);
    callbacksRef.current.onDragStart?.(hit.id);
  }, []);
  const reportDragMove = useCallback((dx: number, dy: number) => {
    const snapped = {dx, dy};
    callbacksRef.current.onDragMove?.(snapped.dx, snapped.dy);
  }, []);
  const finishDrag = useCallback((dx: number, dy: number) => {
    dragRef.current.started = false;
    dragRef.current.dx = dx;
    dragRef.current.dy = dy;
    frozenBoxRef.current = dragStartBoxRef.current ?? (callbacksRef.current.selectedBox ? {...(callbacksRef.current.selectedBox as {x: number; y: number; w: number; h: number})} : null);
    setDragActive(false);
    callbacksRef.current.onDragEnd?.(dx, dy);
  }, []);
  const cancelDragJs = useCallback(() => {
    dragRef.current.started = false;
    dragRef.current.dx = 0;
    dragRef.current.dy = 0;
    frozenBoxRef.current = null;
    setDragActive(false);
    callbacksRef.current.onDragCancel?.();
  }, []);
  const prepareGuide = useCallback((kind: 'v' | 'h', index: number) => {
    dragRef.current.guide = {kind, index};
  }, []);
  const commitGuide = useCallback((kind: 'v' | 'h', index: number, value: {v: number; h: number}) => {
    const cb = callbacksRef.current;
    const guide = dragRef.current.guide;
    if (!guide || !cb.onGuideChange) return;
    const finalValue = dragRef.current.guide && dragRef.current.guide.kind === 'v' ? value.v : value.h;
    cb.onGuideChange(guide.kind, guide.index, Math.max(0, Math.min(cb.sceneTarget, Math.round(finalValue))));
    dragRef.current.guide = null;
  }, []);
  const triggerLongPress = useCallback((id: string) => {
    const hit = {id};
    callbacksRef.current.onLongPress?.(hit.id);
  }, []);
  const syncZoom = useCallback((next: number) => {
    callbacksRef.current.onZoom?.(next);
  }, []);

  /* ---------------- 手势：全部 UI 线程 worklet；每帧只写 shared value ---------------- */
  const gestures = useMemo(() => {
    const pan = Gesture.Pan()
      .minDistance(1)
      .maxPointers(1)
      .onBegin(e => {
        try {
          gestureSessionSeq.value += 1;
          gestureSessionId.value = gestureSessionSeq.value;
          const z = Math.max(0.05, zoomSV.value);
          const sx = ((e.x - sizePx / 2) / z + sizePx / 2) / scale;
          const sy = ((e.y - sizePx / 2) / z + sizePx / 2) / scale;
          const tol = Math.max(6, 14 / Math.max(0.05, scale * z));
          let guideKind = 0;
          let guideIndex = -1;
          let guidePos = 0;
          let best = tol;
          if (canDragGuide) {
            for (let i = 0; i < guideVals.v.length; i += 1) {
              const d = sx > guideVals.v[i] ? sx - guideVals.v[i] : guideVals.v[i] - sx;
              if (d <= best) { best = d; guideKind = 1; guideIndex = i; guidePos = guideVals.v[i]; }
            }
            best = tol;
            for (let i = 0; i < guideVals.h.length; i += 1) {
              const d = sy > guideVals.h[i] ? sy - guideVals.h[i] : guideVals.h[i] - sy;
              if (d <= best) { best = d; guideKind = 2; guideIndex = i; guidePos = guideVals.h[i]; }
            }
          }
          if (guideKind !== 0) {
            guideKindSV.value = guideKind;
            guideIndexSV.value = guideIndex;
            guidePosSV.value = guidePos;
            hitIdSV.value = '';
            dragStartedSV.value = 0;
            runOnJS(prepareGuide)(guideKind === 1 ? 'v' : 'h', guideIndex);
            return;
          }
          guideKindSV.value = 0;
          const found = hitLayerWorklet(hitLayers, sx, sy);
          hitIdSV.value = found ? found.id : '';
          dragStartedSV.value = 0;
          runOnJS(handlePressHit)(found ? {id: found.id} : null);
        } catch (err) {
          hitIdSV.value = '';
          dragStartedSV.value = 0;
          snapV.value = -1;
          snapH.value = -1;
          runOnJS(reportProGestureError)({
            gesture: 'pan', phase: 'begin', layerId: hitIdSV.value, sessionId: gestureSessionId.value, message: String(err),
          });
        }
      })
      .onStart(() => {
        try {
          if (guideKindSV.value !== 0) return;
          const id = hitIdSV.value;
          if (!id) return;
          const box = layerBoxWorklet(hitLayers, id);
          if (!box) return;
          dragX.value = 0;
          dragY.value = 0;
          snapV.value = -1;
          snapH.value = -1;
          dragStartedSV.value = 1;
          runOnJS(beginDrag)({id, box: {x: box.x, y: box.y, w: box.w, h: box.h}});
        } catch (err) {
          dragStartedSV.value = 0;
          dragX.value = 0;
          dragY.value = 0;
          snapV.value = -1;
          snapH.value = -1;
          runOnJS(reportProGestureError)({
            gesture: 'pan', phase: 'start', layerId: hitIdSV.value, sessionId: gestureSessionId.value, message: String(err),
          });
        }
      })
      .onUpdate(e => {
        try {
          const z = Math.max(0.05, zoomSV.value);
          const base = Math.max(0.05, scale * z);
          if (guideKindSV.value !== 0) {
            const sx = ((e.x - sizePx / 2) / z + sizePx / 2) / scale;
            const sy = ((e.y - sizePx / 2) / z + sizePx / 2) / scale;
            const raw = guideKindSV.value === 1 ? sx : sy;
            guidePosSV.value = raw < 0 ? 0 : (raw > sceneTarget ? sceneTarget : raw);
            return;
          }
          const id = hitIdSV.value;
          if (!id) return;
          const box = layerBoxWorklet(hitLayers, id);
          if (!box) return;
          const rawDx = e.translationX / base;
          const rawDy = e.translationY / base;
          const snapped = snap
            ? snapDragWorklet(hitLayers, id, box, rawDx, rawDy, 4, sceneTarget)
            : {dx: rawDx, dy: rawDy, gv: -1, gh: -1};
          dragX.value = snapped.dx;
          dragY.value = snapped.dy;
          snapV.value = snapped.gv;
          snapH.value = snapped.gh;
          if (hasDragMove) runOnJS(reportDragMove)(snapped.dx, snapped.dy);
        } catch (err) {
          dragStartedSV.value = 0;
          dragX.value = 0;
          dragY.value = 0;
          snapV.value = -1;
          snapH.value = -1;
          const layerId = hitIdSV.value;
          hitIdSV.value = '';
          runOnJS(reportProGestureError)({
            gesture: 'pan', phase: 'update', layerId, sessionId: gestureSessionId.value, message: String(err),
          });
          runOnJS(cancelDragJs)();
        }
      })
      .onEnd((_e, success) => {
        try {
          if (!success) return;
          const guideKind = guideKindSV.value;
          if (guideKind !== 0) {
            const pos = guidePosSV.value;
            const guideIndex = guideIndexSV.value;
            guideKindSV.value = 0;
            guideIndexSV.value = 0;
            runOnJS(commitGuide)(guideKind === 1 ? 'v' : 'h', guideIndex, {v: guideKind === 1 ? pos : 0, h: guideKind === 2 ? pos : 0});
            return;
          }
          const id = hitIdSV.value;
          if (!id) return;
          const dx = dragX.value;
          const dy = dragY.value;
          const moveEps = (sceneTarget / Math.max(1, sizePx)) * 2.5;
          const moved = Math.abs(dx) > moveEps || Math.abs(dy) > moveEps;
          dragStartedSV.value = 0;
          snapV.value = -1;
          snapH.value = -1;
          if (moved) {
            runOnJS(finishDrag)(dx, dy);
          } else {
            dragX.value = 0;
            dragY.value = 0;
            runOnJS(cancelDragJs)();
          }
        } catch (err) {
          dragStartedSV.value = 0;
          hitIdSV.value = '';
          dragX.value = 0;
          dragY.value = 0;
          snapV.value = -1;
          snapH.value = -1;
          runOnJS(reportProGestureError)({
            gesture: 'pan', phase: 'end', layerId: hitIdSV.value, sessionId: gestureSessionId.value, message: String(err),
          });
          runOnJS(cancelDragJs)();
        }
      })
      .onFinalize((_e, success) => {
        try {
          if (!success) {
            if (guideKindSV.value !== 0) {
              guideKindSV.value = 0;
              guideIndexSV.value = 0;
            } else if (dragStartedSV.value === 1) {
              dragStartedSV.value = 0;
              dragX.value = 0;
              dragY.value = 0;
              snapV.value = -1;
              snapH.value = -1;
              runOnJS(cancelDragJs)();
            }
            hitIdSV.value = '';
          }
        } catch (err) {
          dragStartedSV.value = 0;
          dragX.value = 0;
          dragY.value = 0;
          snapV.value = -1;
          snapH.value = -1;
          runOnJS(reportProGestureError)({
            gesture: 'pan', phase: 'finalize', layerId: hitIdSV.value, sessionId: gestureSessionId.value, message: String(err),
          });
          runOnJS(cancelDragJs)();
        }
      });

    const pinch = Gesture.Pinch()
      .onBegin(() => {
        try {
          gestureSessionSeq.value += 1;
          gestureSessionId.value = gestureSessionSeq.value;
          pinchStartZoom.value = zoomSV.value;
        } catch (err) {
          runOnJS(reportProGestureError)({
            gesture: 'pinch', phase: 'begin', sessionId: gestureSessionId.value, message: String(err),
          });
        }
      })
      .onUpdate(e => {
        try {
          const next = pinchStartZoom.value * e.scale;
          zoomSV.value = next < 0.5 ? 0.5 : (next > 4 ? 4 : next);
        } catch (err) {
          zoomSV.value = pinchStartZoom.value;
          runOnJS(reportProGestureError)({
            gesture: 'pinch', phase: 'update', sessionId: gestureSessionId.value, message: String(err),
          });
        }
      })
      .onEnd((_e, success) => {
        try {
          if (success) runOnJS(syncZoom)(zoomSV.value);
        } catch (err) {
          zoomSV.value = pinchStartZoom.value;
          runOnJS(reportProGestureError)({
            gesture: 'pinch', phase: 'end', sessionId: gestureSessionId.value, message: String(err),
          });
        }
      });

    const longPress = Gesture.LongPress()
      .minDuration(550)
      .maxDistance(6)
      .onStart(e => {
        try {
          const z = Math.max(0.05, zoomSV.value);
          const sx = ((e.x - sizePx / 2) / z + sizePx / 2) / scale;
          const sy = ((e.y - sizePx / 2) / z + sizePx / 2) / scale;
          const found = hitLayerWorklet(hitLayers, sx, sy);
          if (found) runOnJS(triggerLongPress)(found.id);
        } catch (err) {
          runOnJS(reportProGestureError)({
            gesture: 'longPress', phase: 'start', layerId: hitIdSV.value, sessionId: gestureSessionId.value, message: String(err),
          });
        }
      });

    return Gesture.Simultaneous(pan, pinch, longPress);
  }, [hitLayers, guideVals, canDragGuide, sizePx, scale, sceneTarget, snap, hasDragMove,
    handlePressHit, beginDrag, reportDragMove, finishDrag, cancelDragJs, prepareGuide, commitGuide,
    triggerLongPress, syncZoom, zoomSV, pinchStartZoom, hitIdSV, dragStartedSV, guideKindSV, guideIndexSV,
    guidePosSV, dragX, dragY, snapV, snapH, gestureSessionSeq, gestureSessionId]);

  return (
    <View style={[styles.wrap, {width: size, height: size}]}>
      <GestureDetector gesture={gestures}>
        <Animated.View style={[{width: size, height: size}, zoomStyle]}>
          {previewFrameUri ? (
            <StableImage
              uri={previewFrameUri}
              onShownUri={onFrameShown}
              accessibilityLabel={`canvas-content:${frameProvider}`}
              style={StyleSheet.absoluteFillObject}
              resizeMode="contain" />
          ) : renderUri ? (
            <StableImage
              uri={stableRenderUri}
              onShownUri={onFrameShown}
              accessibilityLabel={`canvas-content:${frameProvider}`}
              style={StyleSheet.absoluteFillObject}
              resizeMode="contain" />
          ) : coverUri ? (
            <StableImage
              uri={coverUri}
              onShownUri={onFrameShown}
              accessibilityLabel={`canvas-content:${frameProvider}`}
              style={StyleSheet.absoluteFillObject}
              resizeMode="contain" />
          ) : frameError ? (
            <View accessibilityLabel="canvas-content:error" style={styles.waiting}>
              <Text style={{color: colors.err, fontSize: 12}}>表盘画面生成失败</Text>
              <Pressable accessibilityLabel="重试生成表盘画面" onPress={onRetryFrame} style={{marginTop: 8, paddingHorizontal: 18, paddingVertical: 8}}>
                <Text style={{color: colors.accent, fontSize: 13, fontWeight: '700'}}>重试</Text>
              </Pressable>
            </View>
          ) : (
            <View pointerEvents="none" accessibilityLabel="canvas-content:waiting" style={styles.waiting}>
              <ActivityIndicator color={colors.accent} />
            </View>
          )}
          {/* 拖动底图：静止时也隐藏挂载预解码；底图+切片都解码完成才盖到整帧上。 */}
          <DecodedImage
            uri={overlayBaseUri}
            active={dragVisualReady}
            resizeMode="contain"
            onDecoded={setBaseDecodedUri}
          />
          {/* 切片隐藏预解码：选中后立刻解码，起手拖动不用等新 Image 加载。 */}
          {selected && dragSpriteUri ? (
            <View pointerEvents="none" style={styles.preloadImage}>
              <Image
                source={{uri: dragSpriteUri}}
                fadeDuration={0}
                style={{width: size, height: size, opacity: 0}}
                onLoad={() => {
                  if (latestSpriteUri.current === dragSpriteUri) setSpriteDecodedUri(dragSpriteUri);
                }}
              />
            </View>
          ) : null}
          {renderUri ? (
            <Svg accessibilityLabel="canvas-selection:selection-only" width={size} height={size} style={StyleSheet.absoluteFillObject} pointerEvents="none">
              <G transform={`scale(${scale})`}>
                {overlayInner}
                {extraSelected.map(layer => (
                  <Rect
                    key={`rsel-${layer.id}`}
                    x={layer.box.x}
                    y={layer.box.y}
                    width={layer.box.w}
                    height={layer.box.h}
                    fill="none"
                    stroke={colors.accent}
                    strokeWidth={1.5}
                    strokeDasharray="4 3"
                  />
                ))}
                {selected ? (
                  <Rect
                    x={selected.box.x}
                    y={selected.box.y}
                    width={selected.box.w}
                    height={selected.box.h}
                    fill="none"
                    stroke={colors.accent}
                    strokeWidth={2}
                    strokeDasharray="6 4"
                    opacity={dragActive || settleDrag ? 0 : 1}
                  />
                ) : null}
              </G>
            </Svg>
          ) : null}
          {/* 吸附参考线：UI 线程共享值直接驱动，不触发 React 重渲。 */}
          {(dragActive || settleDrag) && snap ? (
            <>
              <Animated.View pointerEvents="none" style={[styles.snapV, {height: size}, snapVStyle]} />
              <Animated.View pointerEvents="none" style={[styles.snapH, {width: size}, snapHStyle]} />
            </>
          ) : null}
          {/* 用户参考线拖动中的实时线（UI 线程跟手，松手才写回父层）。 */}
          {guideLines && onGuideChange ? (
            <>
              <Animated.View pointerEvents="none" style={[styles.guideV, {height: size}, guideDragVStyle]} />
              <Animated.View pointerEvents="none" style={[styles.guideH, {width: size}, guideDragHStyle]} />
            </>
          ) : null}
          {/* 拖动只带着元素本身（透明底贴图 dragSpriteUri）；位移走 Reanimated，React 不每帧重渲。 */}
          {(dragActive || settleDrag) && selected && dragSpriteUri ? (() => {
            const pad = 0.08;
            const box = settleDrag ? (frozenBoxRef.current ?? selected.box) : selected.box;
            const px = box.w * pad;
            const py = box.h * pad;
            return (
              <Animated.View
                pointerEvents="none"
                style={[
                  {
                    position: 'absolute',
                    left: (box.x - px) * scale,
                    top: (box.y - py) * scale,
                    width: Math.max(1, (box.w + px * 2) * scale),
                    height: Math.max(1, (box.h + py * 2) * scale),
                    overflow: 'hidden',
                    opacity: dragVisualReady ? 1 : 0,
                  },
                  dragMoveStyle,
                ]}>
                <Image
                  source={{uri: dragSpriteUri}}
                  fadeDuration={0}
                  resizeMode="stretch"
                  onLoad={() => {
                    if (latestSpriteUri.current === dragSpriteUri) setSpriteDecodedUri(dragSpriteUri);
                  }}
                  style={{
                    position: 'absolute',
                    left: -(box.x - px) * scale,
                    top: -(box.y - py) * scale,
                    width: size,
                    height: size,
                  }}
                />
              </Animated.View>
            );
          })() : null}
          {(dragActive || settleDrag) && selected ? (() => {
            const box = settleDrag ? (frozenBoxRef.current ?? selected.box) : selected.box;
            return (
            <Animated.View
              pointerEvents="none"
              style={[
                {
                  position: 'absolute',
                  left: box.x * scale,
                  top: box.y * scale,
                  width: Math.max(1, box.w * scale),
                  height: Math.max(1, box.h * scale),
                  borderWidth: 2,
                  borderColor: colors.accent,
                  borderStyle: 'dashed',
                },
                dragMoveStyle,
              ]}
            />
            );
          })() : null}
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

/** 供测试与手势层共用：把一个画布位移吸附到中线/其它层（单位=target 坐标）。 */
export function snapDrag(scene: Scene, layer: SceneLayer, dx: number, dy: number) {
  const others = scene.layers.filter(item => item.id !== layer.id && item.visible).map(item => ({box: item.box, visible: true}));
  return snapMove({box: layer.box, others, dx, dy, snap: 4, master: scene.target});
}

const styles = StyleSheet.create({
  waiting: {position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center'},
  wrap: {alignSelf: 'center', borderRadius: 999, overflow: 'hidden'},
  preloadImage: {position: 'absolute', left: 0, top: 0, opacity: 0},
  snapV: {position: 'absolute', left: 0, top: 0, width: 2, backgroundColor: colors.accent},
  snapH: {position: 'absolute', left: 0, top: 0, height: 2, backgroundColor: colors.accent},
  guideV: {position: 'absolute', left: 0, top: 0, width: 2, backgroundColor: 'rgba(255,120,60,0.95)'},
  guideH: {position: 'absolute', left: 0, top: 0, height: 2, backgroundColor: 'rgba(255,120,60,0.95)'},
});