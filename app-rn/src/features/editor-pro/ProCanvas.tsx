/**
 * ProCanvas.tsx — 完整模式画布（selection-only 叠加层）
 *
 * 表盘内容（几何 / 图片 / 文字 / 图标 / 槽位 / 字体 / 动画帧）一律由统一引擎帧
 * （`renderUri` / `previewFrameUri`）提供；本组件只保留编辑器交互层：
 *   · 点选热区、选框、多选框、四角把手；
 *   · 网格 / 标尺 / 安全区 / 用户参考线；
 *   · 拖动位移（Reanimated shared value）与真实切片贴图（`dragSpriteUri`）。
 *
 * 不再自绘图层：没有引擎帧时统一进入等待态（waiting），不画默认表盘 / 系统字 / 矢量图标。
 */
import React, {useEffect, useMemo, useRef, useState} from 'react';
import {ActivityIndicator, Image, PanResponder, Pressable, StyleSheet, Text, View} from 'react-native';
import Animated, {useAnimatedStyle, useSharedValue} from 'react-native-reanimated';
import Svg, {Circle, G, Line, Rect, Text as SvgText} from 'react-native-svg';
import {snapMove} from '../../../../src/watchfaces/editor/EditorSnap.mjs';
import {hitTest, type Scene, type SceneLayer} from '../../editor-core';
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

export function ProCanvas({scene, size, selectedId, selectedIds, zoom, onSelect, onDragEnd, onZoom, aodDim = 1, onLongPress, onGroup, onDragStart, onDragMove, onDragCancel, coverUri, settleDrag, previewFrameUri, renderUri, frameUri, dragBaseUri, dragVisualKeysReady = true, onFrameShown, frameProvider = 'engine-current', frameWaiting = false, frameError = false, onRetryFrame, grid = false, gridSize = 8, ruler = false, snap = true, safeInset = null, guideLines, onGuideChange, dragSpriteUri = null}: Props) {
  const [dragActive, setDragActive] = useState(false);
  const [dragGuides, setDragGuides] = useState<{v: number[]; h: number[]} | null>(null);
  const [baseDecodedUri, setBaseDecodedUri] = useState<string | null>(null);
  const [spriteDecodedUri, setSpriteDecodedUri] = useState<string | null>(null);
  const latestSpriteUri = useRef<string | null>(dragSpriteUri);
  latestSpriteUri.current = dragSpriteUri;
  const dragX = useSharedValue(0);
  const dragY = useSharedValue(0);
  const guidesKeyRef = useRef('');
  const tapRef = useRef<{id: string; at: number} | null>(null);
  const longTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragRef = useRef<{started: boolean; dx: number; dy: number; pinch: number; zoom: number; others: {box: {x: number; y: number; w: number; h: number}; visible: boolean}[]; guide?: {kind: 'v' | 'h'; index: number} | null}>({started: false, dx: 0, dy: 0, pinch: 0, zoom, others: [], guide: null});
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
    }
  }, [settleDrag, dragX, dragY]);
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
  const scale = (size / scene.target) * zoom;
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

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: event => {
          const touch = event.nativeEvent;
          const sceneX = touch.locationX / scale;
          const sceneY = touch.locationY / scale;
          if (guideLines && onGuideChange) {
            const tolerance = Math.max(6, 14 / scale);
            let found: {kind: 'v' | 'h'; index: number} | null = null;
            let best = tolerance;
            (guideLines.v || []).forEach((x, index) => {
              const distance = Math.abs(sceneX - x);
              if (distance <= best) { best = distance; found = {kind: 'v', index}; }
            });
            (guideLines.h || []).forEach((y, index) => {
              const distance = Math.abs(sceneY - y);
              if (distance <= best) { best = distance; found = {kind: 'h', index}; }
            });
            if (found) {
              dragRef.current = {started: false, dx: 0, dy: 0, pinch: 0, zoom, others: [], guide: found};
              return;
            }
          }
          const hit = hitTest(scene, sceneX, sceneY);
          onSelect(hit?.id ?? null);
          dragRef.current = {
            started: Boolean(hit),
            dx: 0,
            dy: 0,
            pinch: 0,
            zoom,
            others: hit
              ? scene.layers.filter(item => item.id !== hit.id && item.visible).map(item => ({box: item.box, visible: true}))
              : [],
            guide: null,
          };
          dragX.value = 0;
          dragY.value = 0;
          if (hit?.id) {
            setDragActive(true);
            onDragStart?.(hit.id);
            const now = Date.now();
            const last = tapRef.current;
            if (last && last.id !== hit.id && now - last.at < 320 && onGroup) {
              onGroup(last.id, hit.id);
              tapRef.current = null;
            } else {
              tapRef.current = {id: hit.id, at: now};
            }
            if (longTimer.current) clearTimeout(longTimer.current);
            longTimer.current = setTimeout(() => {
              const still = dragRef.current;
              if (still.started && Math.abs(still.dx) < 3 && Math.abs(still.dy) < 3) onLongPress?.(hit.id);
            }, 550);
          }
        },
        onPanResponderMove: (event, gesture) => {
          if (dragRef.current.guide && onGuideChange) {
            const touch = event.nativeEvent;
            const value = Math.max(0, Math.min(scene.target, dragRef.current.guide.kind === 'v' ? touch.locationX / scale : touch.locationY / scale));
            onGuideChange(dragRef.current.guide.kind, dragRef.current.guide.index, Math.round(value));
            return;
          }
          const touches = event.nativeEvent.touches;
          if (touches.length >= 2) {
            const [a, b] = touches;
            const distance = Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY);
            if (!dragRef.current.pinch) dragRef.current.pinch = distance;
            const ratio = distance / dragRef.current.pinch;
            onZoom(Math.max(0.5, Math.min(4, dragRef.current.zoom * ratio)));
            return;
          }
          if (!dragRef.current.started || !selected) return;
          if (longTimer.current && (Math.abs(gesture.dx) > 6 || Math.abs(gesture.dy) > 6)) {
            clearTimeout(longTimer.current);
            longTimer.current = null;
          }
          const raw = {dx: gesture.dx / scale, dy: gesture.dy / scale};
          const snapped = snap
            ? snapMove({box: selected.box, others: dragRef.current.others, dx: raw.dx, dy: raw.dy, snap: 4, master: scene.target})
            : {...raw, guides: {v: [] as number[], h: [] as number[]}};
          dragRef.current.dx = snapped.dx;
          dragRef.current.dy = snapped.dy;
          dragX.value = snapped.dx;
          dragY.value = snapped.dy;
          const key = `${snapped.guides.v.join(',')}|${snapped.guides.h.join(',')}`;
          if (key !== guidesKeyRef.current) {
            guidesKeyRef.current = key;
            setDragGuides(snapped.guides);
          }
          onDragMove?.(snapped.dx, snapped.dy);
        },
        onPanResponderRelease: () => {
          if (dragRef.current.guide) {
            dragRef.current = {started: false, dx: 0, dy: 0, pinch: 0, zoom, others: [], guide: null};
            return;
          }
          if (longTimer.current) {
            clearTimeout(longTimer.current);
            longTimer.current = null;
          }
          const moved = dragRef.current.started
            && (Math.abs(dragRef.current.dx) > 0.4 || Math.abs(dragRef.current.dy) > 0.4);
          if (moved) {
            frozenBoxRef.current = selected ? {...selected.box} : null;
            onDragEnd(dragRef.current.dx, dragRef.current.dy);
          } else {
            frozenBoxRef.current = null;
            onDragCancel?.();
            dragX.value = 0;
            dragY.value = 0;
          }
          dragRef.current = {started: false, dx: 0, dy: 0, pinch: 0, zoom, others: []};
          setDragActive(false);
          setDragGuides(null);
          guidesKeyRef.current = '';
        },
        onPanResponderTerminate: () => {
          if (dragRef.current.guide) {
            dragRef.current = {started: false, dx: 0, dy: 0, pinch: 0, zoom, others: [], guide: null};
            return;
          }
          if (longTimer.current) {
            clearTimeout(longTimer.current);
            longTimer.current = null;
          }
          onDragCancel?.();
          dragX.value = 0;
          dragY.value = 0;
          dragRef.current = {started: false, dx: 0, dy: 0, pinch: 0, zoom, others: []};
          setDragActive(false);
          setDragGuides(null);
          guidesKeyRef.current = '';
        },
      }),
    [scene, scale, zoom, selected, onSelect, onDragEnd, onZoom, onDragStart, onDragMove, onDragCancel, guideLines, onGuideChange, dragSpriteUri],
  );

  return (
    <View style={[styles.wrap, {width: size, height: size}]} {...responder.panHandlers}>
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
            style={StyleSheet.absoluteFillObject}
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
            {(dragGuides?.v || []).map((line, index) => (
              <Line key={`rv${index}`} x1={line} y1={0} x2={line} y2={scene.target} stroke={colors.accent} strokeWidth={1} />
            ))}
            {(dragGuides?.h || []).map((line, index) => (
              <Line key={`rh${index}`} x1={0} y1={line} x2={scene.target} y2={line} stroke={colors.accent} strokeWidth={1} />
            ))}
          </G>
        </Svg>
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
  preloadImage: {position: 'absolute', left: 0, top: 0, width: 1, height: 1, opacity: 0},
});
