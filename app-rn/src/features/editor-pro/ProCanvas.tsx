/**
 * ProCanvas.tsx — 完整模式画布（react-native-svg，ADR 结论）
 *
 * 只画 `editor-core/scene.mjs` 给的东西：
 *   · 几何/显隐/层序来自 ParityScene（与编译同源），这里不算坐标；
 *   · 手势只产出「画布坐标的位移」，落模型由 `useProEditor` 发内核命令；
 *   · 吸附用 `EditorSnap.snapMove()`（唯一实现），本文件不写第二套阈值。
 */
import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Image, PanResponder, StyleSheet, View} from 'react-native';
import Animated, {useAnimatedStyle, useSharedValue} from 'react-native-reanimated';
import Svg, {Circle, Defs, Ellipse, G, ClipPath, Image as SvgImage, Line, LinearGradient, Path, RadialGradient, Rect, Stop, Text as SvgText} from 'react-native-svg';
import {getIconPaint} from '../../../../src/watchfaces/editor/FaceIconCatalog.mjs';
import {snapMove} from '../../../../src/watchfaces/editor/EditorSnap.mjs';
import {glyphLayout, glyphPunctWidth} from '../../data/remote/officialFonts';
import {hitTest, type Scene, type SceneLayer} from '../../editor-core';
import {colors} from '../../design/tokens';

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
  /** FX-2237o：拖动开始（上层把「选中层」从静态渲染里拿掉，改由画布跟手画）。 */
  onDragStart?: (id: string) => void;
  /** FX-2237o：拖动中（当前位移，scene 坐标）。 */
  onDragMove?: (dx: number, dy: number) => void;
  /** FX-2237o：没有真正移动就松手（点选 / 长按），上层清掉拖动底图。 */
  onDragCancel?: () => void;
  /** FX-2237o：松手后到整张新图回来之前，选中层继续保持这个位移。 */
  settleDrag?: {dx: number; dy: number} | null;
  /** 动画预览帧（data URI 或 file URI）；null = 不覆盖。 */
  previewFrameUri?: string | null;
  /** FX-2184：引擎用网页同源 DesignRender 渲出的整张 PNG；有它就不再自绘图层。 */
  renderUri?: string | null;
  /** 常亮预览亮度 0.25–1（只影响预览）。 */
  aodDim?: number;
  /** FX-2237ca：拖动时用「整图里裁下这一层」来跟手，保证和松手后的像素一致（所见即所得）。 */
  dragSpriteUri?: string | null;
  /** FX-2237at：多选时把每一个选中层都画虚线框（拖动仍只作用于 selectedId）。 */
  selectedIds?: string[];
  /** FX-2237bm：网格（与网页端的「网格」开关同一件事）。 */
  grid?: boolean;
  /** FX-2237cf（对齐网页「辅助线」）：网格间距（scene 单位，默认 8px）。 */
  gridSize?: number;
  /** 标尺：每 25 一格、每 100 标数字（网页「标尺」）。 */
  ruler?: boolean;
  /** 吸附开关（网页「吸附」）。 */
  snap?: boolean;
  /** 安全区：圆屏边缘提醒圈的内缩比例（0–0.2）；null = 不画。 */
  safeInset?: number | null;
  /** 用户拖出来的参考线（scene 坐标）。 */
  guideLines?: {v: number[]; h: number[]};
  /** FX-2237cg：拖动参考线时上报新位置（网页「拖出竖线/横线」可在画布上按住拖）。 */
  onGuideChange?: (kind: 'v' | 'h', index: number, value: number) => void;
};

const MASTER = 800;

function renderShape(layer: SceneLayer, scale: number) {
  const {box} = layer;
  const kind = String(layer.binding?.kind ?? 'rect');
  const radius = Number(layer.style?.cornerRadius ?? layer.binding?.radius ?? 0) * scale;
  const fill = layer.color ?? String(layer.style?.color ?? '#ffffff');
  const opacity = Math.max(0, Math.min(1, layer.opacity));
  if (kind === 'ellipse' || kind === 'circle') {
    return <Ellipse cx={box.x + box.w / 2} cy={box.y + box.h / 2} rx={box.w / 2} ry={box.h / 2} fill={fill} opacity={opacity} />;
  }
  if (kind === 'line') {
    return <Line x1={box.x} y1={box.y + box.h / 2} x2={box.x + box.w} y2={box.y + box.h / 2} stroke={fill} strokeWidth={Math.max(1, Number(layer.style?.strokeWidth ?? 4) * scale)} opacity={opacity} />;
  }
  return <Rect x={box.x} y={box.y} width={box.w} height={box.h} rx={radius} fill={fill} opacity={opacity} />;
}

function renderAnalog(layer: SceneLayer, scale: number) {
  const cx = layer.box.x + layer.box.w / 2;
  const cy = layer.box.y + layer.box.h / 2;
  const radius = Math.min(layer.box.w, layer.box.h) / 2;
  const color = layer.color ?? '#ffffff';
  const hourAngle = ((10 + 8 / 60) / 12) * Math.PI * 2;
  const minuteAngle = (8 / 60) * Math.PI * 2;
  const hand = (angle: number, length: number, width: number, key: string) => (
    <Line
      key={key}
      x1={cx}
      y1={cy}
      x2={cx + Math.sin(angle) * length}
      y2={cy - Math.cos(angle) * length}
      stroke={color}
      strokeWidth={Math.max(1, width * scale)}
      strokeLinecap="round"
    />
  );
  return (
    <G>
      {hand(hourAngle, radius * 0.52, 7, 'h')}
      {hand(minuteAngle, radius * 0.78, 4, 'm')}
      <Circle cx={cx} cy={cy} r={Math.max(2, 6 * scale)} fill={color} />
    </G>
  );
}

/** 数据图标：官方 PNG 用图片，Material/开源用矢量 paint（与网页同一份）。 */
function layerIcon(layer: SceneLayer, scale: number) {
  const style = layer.style ?? {};
  const glyph = String(style.iconGlyph || '');
  const assetId = String(style.iconAssetId || '');
  if (!glyph && !assetId && layer.binding?.showIcon !== true) return null;
  /* FX-2237am：控件槽的源包图标有**绝对位置 + 原尺寸**（`style.iconAt`，源包 800 母版坐标）；
     以前一律放到文字盒左边、尺寸按 box.h × 0.9 —— 看起来就是「比官方小、还会多一枚」。
     有 iconAt 就按原位置原尺寸贴（Link 就是这么贴的）。 */
  const at = style.iconAt && typeof style.iconAt === 'object'
    && Number.isFinite(Number((style.iconAt as any).x))
    && Number.isFinite(Number((style.iconAt as any).y))
    ? (style.iconAt as {x: number; y: number; size?: number})
    : null;
  const atSize = Number(at?.size) > 0 ? Number(at!.size) * scale : 0;
  const size = Math.max(8, atSize || layer.box.h * 0.9);
  const offsetX = (Number(style.iconOffsetX) || 0) * scale;
  const offsetY = (Number(style.iconOffsetY) || 0) * scale;
  const x = at ? Number(at.x) * scale + offsetX : layer.box.x - size - layer.box.w * 0.02 + offsetX;
  const y = at ? Number(at.y) * scale + offsetY : layer.box.y + (layer.box.h - size) / 2 + offsetY;
  const color = String(style.iconColor || layer.color || style.color || "#ffffff");
  if (layer.iconUri) {
    return (
      <SvgImage
        x={x}
        y={y}
        width={size}
        height={size}
        href={{uri: layer.iconUri}}
        preserveAspectRatio="xMidYMid meet"
        opacity={Math.max(0, Math.min(1, layer.opacity))}
      />
    );
  }
  if (!glyph) return null;
  const paint = getIconPaint(glyph);
  if (!paint) return null;
  return (
    <Svg x={x} y={y} width={size} height={size} viewBox={paint.viewBox || "0 0 24 24"} opacity={Math.max(0, Math.min(1, layer.opacity))}>
      {(paint.paths || []).map((path: any, index: number) => {
        const stroke = String(path.mode || '').includes('stroke');
        return (
          <Path
            key={`ip${index}`}
            d={path.d}
            fill={stroke ? "none" : color}
            fillRule={path.fillRule || "nonzero"}
            stroke={stroke ? color : undefined}
            strokeWidth={stroke ? Number(path.strokeWidth) || 1 : undefined}
            strokeLinecap={path.linecap || "round"}
            strokeLinejoin={path.linejoin || "round"}
          />
        );
      })}
    </Svg>
  );
}

function layerNode(layer: SceneLayer, scale: number) {
  if (!layer.visible) return null;
  if (layer.type === 'analog') return renderAnalog(layer, scale);
  if (layer.imageUri) {
    const crop = (layer.style?.crop ?? null) as {x?: number; y?: number; w?: number; h?: number} | null;
    const cw = Math.max(0.02, Number(crop?.w ?? 1));
    const ch = Math.max(0.02, Number(crop?.h ?? 1));
    const cx = Math.max(0, Math.min(1 - cw, Number(crop?.x ?? 0)));
    const cy = Math.max(0, Math.min(1 - ch, Number(crop?.y ?? 0)));
    const cropped = crop && (cw < 0.999 || ch < 0.999 || cx > 0.001 || cy > 0.001);
    if (!cropped) {
      return (
        <SvgImage
          x={layer.box.x}
          y={layer.box.y}
          width={layer.box.w}
          height={layer.box.h}
          href={{uri: layer.imageUri}}
          opacity={Math.max(0, Math.min(1, layer.opacity))}
          preserveAspectRatio={String(layer.binding?.fit ?? 'xMidYMid meet')}
        />
      );
    }
    /* 裁剪窗口填满 box：整图按 1/crop 放大后平移，再用 box 做 clip。 */
    const clipId = `crop_${String(layer.id).replace(/[^a-zA-Z0-9_-]/g, "")}`;
    const fullW = layer.box.w / cw;
    const fullH = layer.box.h / ch;
    return (
      <G>
        <Defs>
          <ClipPath id={clipId}>
            <Rect x={layer.box.x} y={layer.box.y} width={layer.box.w} height={layer.box.h} />
          </ClipPath>
        </Defs>
        <G clipPath={`url(#${clipId})`}>
          <SvgImage
            x={layer.box.x - cx * fullW}
            y={layer.box.y - cy * fullH}
            width={fullW}
            height={fullH}
            href={{uri: layer.imageUri}}
            opacity={Math.max(0, Math.min(1, layer.opacity))}
            preserveAspectRatio="none"
          />
        </G>
      </G>
    );
  }
  if (layer.type === 'shape') return renderShape(layer, scale);
  const chartPage = layer.binding?.chartPage ? String(layer.binding.chartPage) : '';
  if (chartPage) {
    const seed = chartPage.split('').reduce((sum, ch) => sum + ch.charCodeAt(0), 0);
    const bars = Array.from({length: 7}, (_, index) => 0.25 + (((seed + index * 37) % 61) / 100));
    const gap = layer.box.w * 0.02;
    const barW = (layer.box.w - gap * (bars.length - 1)) / bars.length;
    const color = layer.color ?? String(layer.style?.color ?? '#8CE1C0');
    return (
      <G opacity={Math.max(0, Math.min(1, layer.opacity))}>
        <Rect x={layer.box.x} y={layer.box.y} width={layer.box.w} height={layer.box.h} rx={layer.box.w * 0.05} fill="#00000033" />
        {bars.map((value, index) => (
          <Rect
            key={`bar${index}`}
            x={layer.box.x + index * (barW + gap)}
            y={layer.box.y + layer.box.h * (1 - value)}
            width={barW}
            height={layer.box.h * value}
            fill={color}
          />
        ))}
        <SvgText
          x={layer.box.x + layer.box.w / 2}
          y={layer.box.y + layer.box.h / 2 + Math.max(6, layer.box.h * 0.06)}
          fill={color}
          fontSize={Math.max(6, layer.box.h * 0.14)}
          fontWeight="700"
          textAnchor="middle">
          {chartPage}
        </SvgText>
      </G>
    );
  }
  /* FX-2237bo：场景里的 `text` 只对「文字层」有值；时间/日期/数字这类是**由渲染器按样例算的**，
     所以自绘画布上它们以前会整块空白（导入的官方模板尤其明显：只有背景和一个名字）。
     这里按类型给一个样例文本，保证自绘也不会「什么都没有」。 */
  const sampleText = (() => {
    const type = String(layer.type ?? '');
    if (type === 'time') return layer.binding?.showSeconds ? '10:24:36' : '10:24';
    if (type === 'date') return '12/31';
    if (type === 'heartRate') return '82';
    if (type === 'battery') return '82%';
    if (type === 'number') return '8420';
    if (type === 'progress') return '60%';
    if (type === 'text') return '';
    return '';
  })();
  const text = String(layer.text ?? '') || sampleText;
  if (!text) return null;

  /* 官方字模：按帧渲染（数字 0-9 用图，冒号仍用文字），与网页的「字模」一致 */
  if (layer.glyphFrameIndex != null && layer.glyphFrames && layer.glyphFrames[layer.glyphFrameIndex]) {
    const frame = layer.glyphFrames[layer.glyphFrameIndex];
    const height = Math.max(6, Math.min(layer.box.h, layer.box.w)) * 0.9;
    const width = frame.h ? (frame.w / frame.h) * height : height;
    return (
      <SvgImage
        x={layer.box.x + (layer.box.w - width) / 2}
        y={layer.box.y + (layer.box.h - height) / 2}
        width={width}
        height={height}
        href={{uri: frame.dataUrl}}
        preserveAspectRatio="xMidYMid meet"
        opacity={Math.max(0, Math.min(1, layer.opacity))}
      />
    );
  }

  if (layer.glyphFrames && layer.glyphFrames.length && /[0-9]/.test(text)) {
    const glyphHeight = Math.max(6, Number(layer.style?.fontSize ?? 40) * scale);
    const boxes = glyphLayout(text, layer.glyphFrames, glyphHeight);
    /* FX-2237bk：非数字（冒号 / 汉字「月日」/ 星期）也要能画出来 —— 以前只认冒号，日期里的汉字会被丢掉。 */
    const punct = (char: string) => glyphPunctWidth(char ?? '', glyphHeight);
    const total = boxes.reduce((sum, box, index) => sum + (box ? box.w : punct(text[index])), 0);
    const anchorX =
      layer.style?.align === 'left' ? layer.box.x : layer.style?.align === 'right' ? layer.box.x + layer.box.w : layer.box.x + layer.box.w / 2;
    let cursor = anchorX - total / 2;
    if (layer.style?.align === 'left') cursor = layer.box.x;
    if (layer.style?.align === 'right') cursor = layer.box.x + layer.box.w - total;
    const top = layer.box.y + (layer.box.h - glyphHeight) / 2;
    return (
      <G opacity={Math.max(0, Math.min(1, layer.opacity))}>
        {boxes.map((box, index) => {
          const at = cursor;
          const char = text[index];
          cursor += box ? box.w : punct(char);
          if (!box) {
            if (/\s/.test(char ?? '')) return null;
            return (
              <SvgText
                key={`g${index}`}
                x={at + punct(char) / 2}
                y={top + glyphHeight * 0.7}
                fill={layer.color ?? '#ffffff'}
                fontSize={glyphHeight * (char === '%' ? 0.62 : 0.86)}
                textAnchor="middle">
                {char}
              </SvgText>
            );
          }
          return (
            <SvgImage
              key={`g${index}`}
              x={at}
              y={top}
              width={box.w}
              height={glyphHeight}
              href={{uri: layer.glyphFrames![box.index].dataUrl}}
              preserveAspectRatio="xMidYMid meet"
            />
          );
        })}
      </G>
    );
  }
  const style = layer.style ?? {};
  const fontSize = Math.max(4, Number(style.fontSize ?? 40) * scale);
  const weight = String(style.fontWeight ?? '600');
  const anchor = style.align === 'left' ? 'start' : style.align === 'right' ? 'end' : 'middle';
  const x = anchor === 'start' ? layer.box.x : anchor === 'end' ? layer.box.x + layer.box.w : layer.box.x + layer.box.w / 2;
  const y = layer.box.y + layer.box.h / 2 + fontSize * 0.36;
  return (
    <SvgText
      x={x}
      y={y}
      fill={layer.color ?? String(style.color ?? '#ffffff')}
      fontSize={fontSize}
      fontWeight={weight as any}
      textAnchor={anchor}
      opacity={Math.max(0, Math.min(1, layer.opacity))}
      letterSpacing={Number(style.letterSpacing ?? 0) * scale}>
      {text}
    </SvgText>
  );
}

export function ProCanvas({scene, size, selectedId, selectedIds, zoom, onSelect, onDragEnd, onZoom, aodDim = 1, onLongPress, onGroup, onDragStart, onDragMove, onDragCancel, settleDrag, previewFrameUri, renderUri, grid = false, gridSize = 8, ruler = false, snap = true, safeInset = null, guideLines, onGuideChange, dragSpriteUri = null}: Props) {
  const [dragActive, setDragActive] = useState(false);
  const [dragGuides, setDragGuides] = useState<{v: number[]; h: number[]} | null>(null);
  /* 拿不到「透明底元素贴图」时的兜底位移（正常不会用到，见 dragSpriteUri）。 */
  const [fallbackDrag, setFallbackDrag] = useState<{dx: number; dy: number} | null>(null);
  const dragX = useSharedValue(0);
  const dragY = useSharedValue(0);
  const guidesKeyRef = useRef('');
  const tapRef = useRef<{id: string; at: number} | null>(null);
  const longTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragRef = useRef<{started: boolean; dx: number; dy: number; pinch: number; zoom: number; guide?: {kind: 'v' | 'h'; index: number} | null}>({started: false, dx: 0, dy: 0, pinch: 0, zoom});
  const selected = scene.layers.find(layer => layer.id === selectedId) ?? null;
  /* FX-2237at：多选时每个选中层都画虚线框（拖动只动 selectedId 那一层）。 */
  const extraSelected = (selectedIds ?? [])
    .filter(id => id !== selectedId)
    .map(id => scene.layers.find(layer => layer.id === id))
    .filter(Boolean) as SceneLayer[];
  /* 2026-12-14（站长「很卡顿」）：拖动位移不再每帧 setState —— 直接写 Reanimated
     的 shared value（UI 线程平移贴图和虚线框），React 只在开始/结束各渲一次。 */
  useEffect(() => {
    if (!settleDrag) {
      dragX.value = 0;
      dragY.value = 0;
    }
  }, [settleDrag, dragX, dragY]);
  /* FX-2237bm：网格（间距可调，默认 8px，与网页的「网格间距」一致）。 */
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
  /* FX-2237cf：标尺 —— 每 25 一格、每 100 标数字（网页「标尺」同一口径）。 */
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
  /* FX-2237cf：安全区（圆屏边缘提醒圈，内缩比例来自「辅助线」）。 */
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
  /* FX-2237cf：用户参考线。 */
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
  const bg = scene.background ?? {color: "#000000", opacity: 1, gradient: null, imageUri: null};
  const gradient = bg.gradient && bg.gradient.enabled !== false ? bg.gradient : null;
  const faceFrom = gradient ? String(gradient.from || bg.color) : String(bg.color);
  const faceTo = gradient ? String(gradient.to || bg.color) : String(bg.color);
  const radial = Boolean(gradient && gradient.kind === 'radial');
  const scale = (size / scene.target) * zoom;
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
          /* FX-2237cg：先看是不是按在参考线上（网页可以按住拖）。 */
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
              dragRef.current = {started: false, dx: 0, dy: 0, pinch: 0, zoom, guide: found};
              return;
            }
          }
          const hit = hitTest(scene, sceneX, sceneY);
          onSelect(hit?.id ?? null);
          dragRef.current = {started: Boolean(hit), dx: 0, dy: 0, pinch: 0, zoom, guide: null};
          dragX.value = 0;
          dragY.value = 0;
          setFallbackDrag(null);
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
          /* FX-2237cg：拖动参考线（不写设计稿，只改辅助线）。 */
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
          // 画布像素 → scene 坐标（ParityScene 的目标坐标），再交给唯一吸附实现
          const raw = {dx: gesture.dx / scale, dy: gesture.dy / scale};
          const snapped = snap
            ? snapDrag(scene, selected, raw.dx, raw.dy)
            : {...raw, guides: {v: [] as number[], h: [] as number[]}};
          dragRef.current.dx = snapped.dx;
          dragRef.current.dy = snapped.dy;
          /* UI 线程直接平移（不 setState）——这是「拖起来像 Link 一样跟手」的关键。 */
          dragX.value = snapped.dx;
          dragY.value = snapped.dy;
          const key = `${snapped.guides.v.join(',')}|${snapped.guides.h.join(',')}`;
          if (key !== guidesKeyRef.current) {
            guidesKeyRef.current = key;
            setDragGuides(snapped.guides);
          }
          /* 透明底元素贴图还没回来时，退回旧的「整图重画」兜底（会 setState，但只在极短的这一小段）。 */
          if (!dragSpriteUri) setFallbackDrag({dx: snapped.dx, dy: snapped.dy});
          onDragMove?.(snapped.dx, snapped.dy);
        },
        onPanResponderRelease: () => {
          if (dragRef.current.guide) {
            dragRef.current = {started: false, dx: 0, dy: 0, pinch: 0, zoom, guide: null};
            return;
          }
          if (longTimer.current) {
            clearTimeout(longTimer.current);
            longTimer.current = null;
          }
          const moved = dragRef.current.started
            && (Math.abs(dragRef.current.dx) > 0.4 || Math.abs(dragRef.current.dy) > 0.4);
          if (moved) onDragEnd(dragRef.current.dx, dragRef.current.dy);
          else {
            onDragCancel?.();
            dragX.value = 0;
            dragY.value = 0;
          }
          dragRef.current = {started: false, dx: 0, dy: 0, pinch: 0, zoom};
          setDragActive(false);
          setDragGuides(null);
          guidesKeyRef.current = '';
          setFallbackDrag(null);
        },
        onPanResponderTerminate: () => {
          if (dragRef.current.guide) {
            dragRef.current = {started: false, dx: 0, dy: 0, pinch: 0, zoom, guide: null};
            return;
          }
          if (longTimer.current) {
            clearTimeout(longTimer.current);
            longTimer.current = null;
          }
          onDragCancel?.();
          dragX.value = 0;
          dragY.value = 0;
          dragRef.current = {started: false, dx: 0, dy: 0, pinch: 0, zoom};
          setDragActive(false);
          setDragGuides(null);
          guidesKeyRef.current = '';
          setFallbackDrag(null);
        },
      }),
    [scene, scale, zoom, selected, onSelect, onDragEnd, onZoom, onDragStart, onDragMove, onDragCancel, guideLines, onGuideChange, dragSpriteUri],
  );

  return (
    <View style={[styles.wrap, {width: size, height: size}]} {...responder.panHandlers}>
      {renderUri ? (
        <Image
        fadeDuration={0}
        source={{uri: renderUri}} style={StyleSheet.absoluteFillObject} resizeMode="contain" />
      ) : null}
      {renderUri ? null : (
      <Svg width={size} height={size}>
        <Defs>
          <LinearGradient id="faceBg" x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor={faceFrom} />
            <Stop offset="1" stopColor={faceTo} />
          </LinearGradient>
          <RadialGradient id="faceGlow" cx="50%" cy="45%" r="70%">
            <Stop offset="0" stopColor={faceFrom} />
            <Stop offset="1" stopColor={faceTo} />
          </RadialGradient>
          <ClipPath id="faceClip">
            <Circle cx={size / 2} cy={size / 2} r={size / 2 - size * 0.035} />
          </ClipPath>
        </Defs>
        {/* 表圈 */}
        <Circle cx={size / 2} cy={size / 2} r={size / 2 - 1} fill="#111417" />
        <Circle cx={size / 2} cy={size / 2} r={size / 2 - size * 0.035} fill={radial ? 'url(#faceGlow)' : 'url(#faceBg)'} />
        {bg.imageUri ? (
          <SvgImage
            x={size * 0.035}
            y={size * 0.035}
            width={size * 0.93}
            height={size * 0.93}
            href={{uri: bg.imageUri}}
            preserveAspectRatio="xMidYMid slice"
            clipPath="url(#faceClip)"
          />
        ) : null}
        {previewFrameUri ? (
          <SvgImage
            x={size * 0.035}
            y={size * 0.035}
            width={size * 0.93}
            height={size * 0.93}
            href={{uri: previewFrameUri}}
            preserveAspectRatio="xMidYMid meet"
            clipPath="url(#faceClip)"
            opacity={Math.max(0, Math.min(1, aodDim))}
          />
        ) : null}

        {/* 60 格刻度（与真表一致，让空白稿也有「表盘」） */}
        {Array.from({length: 60}, (_, i) => {
          const angle = (i / 60) * Math.PI * 2 - Math.PI / 2;
          const outer = size / 2 - size * 0.055;
          const inner = outer - (i % 5 === 0 ? size * 0.035 : size * 0.016);
          return (
            <Line
              key={`tick-${i}`}
              x1={size / 2 + Math.cos(angle) * inner}
              y1={size / 2 + Math.sin(angle) * inner}
              x2={size / 2 + Math.cos(angle) * outer}
              y2={size / 2 + Math.sin(angle) * outer}
              stroke="rgba(255,255,255,0.55)"
              strokeWidth={i % 5 === 0 ? 2 : 1}
            />
          );
        })}
        <G transform={`scale(${scale / 1})`}>
          {overlayInner}
          {scene.layers
            .slice()
            .sort((a, b) => a.order - b.order)
            .map(layer => (
              <G key={layer.id}>{layerIcon(layer, scene.target / 800)}{layerNode(layer, scene.target / 800)}</G>
            ))}
          {/* FX-2187：有引擎渲染图时，息屏已经由引擎按 Link 的 AOD 投影出像素，
              这里再压一层黑就会暗两次。只有自绘（无 renderUri）才做这层压暗。 */}
          {scene.mode === 'aod' && !renderUri ? (
            <Circle cx={size / 2} cy={size / 2} r={size / 2 - size * 0.035} fill="#000000" opacity={Math.max(0, 1 - aodDim)} />
          ) : null}
          {extraSelected.map(layer => (
            <Rect
              key={`sel-${layer.id}`}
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
            <Line key={`v${index}`} x1={line} y1={0} x2={line} y2={scene.target} stroke={colors.accent} strokeWidth={1} />
          ))}
          {(dragGuides?.h || []).map((line, index) => (
            <Line key={`h${index}`} x1={0} y1={line} x2={scene.target} y2={line} stroke={colors.accent} strokeWidth={1} />
          ))}
        </G>
      </Svg>
      )}
      {renderUri ? (
        <Svg width={size} height={size} style={StyleSheet.absoluteFillObject} pointerEvents="none">
          {/* FX-2237bl：这里以前用 `scene.target / 800` 当缩放 —— 但 scene 的 box/fontSize 已经在
              target 空间（466）了，于是拖动时选中层被画成 0.58 倍、还往左上角跑。
              现在用和主画布同一套 `scale`（size/target × zoom），拖动位移也在同一空间里。 */}
          <G transform={`scale(${scale})`}>
            {overlayInner}
            {/* FX-2237ca（站长 2026-12-13）：「手指放上去字体就变了，为什么不是所见即所得？」
                以前拖动时用矢量重画选中层（`layerNode`）——它和引擎渲染的字体不是同一套。
                现在改成：从**上一张整图**里把这一层的像素裁下来平移（`dragSpriteUri`），
                底图是不含这一层的渲染图 ⇒ 拖动过程与松手后的像素完全一致。
                只有拿不到整图时才退回矢量重画。 */}
            {fallbackDrag && selected && !dragSpriteUri ? (
              <G transform={`translate(${fallbackDrag.dx}, ${fallbackDrag.dy})`}>
                {layerIcon(selected, scene.target / 800)}
                {layerNode(selected, scene.target / 800)}
              </G>
            ) : null}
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
      {/* 2026-12-14（站长）：
          ① 拖动只带着**元素本身**（透明底贴图，`dragSpriteUri`），不会把框里那块背景一起搬走；
          ② 位移走 Reanimated（UI 线程），React 不再每帧重渲染整个画布 ⇒ 跟手不卡；
          ③ 虚线框也用同一层 Animated View 跟手，松手后由模型里的新位置接管。 */}
      {(dragActive || settleDrag) && selected && dragSpriteUri ? (() => {
        const pad = 0.08;
        const box = selected.box;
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
              },
              dragMoveStyle,
            ]}>
            <Image
              source={{uri: dragSpriteUri}}
              fadeDuration={0}
              resizeMode="stretch"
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
      {(dragActive || settleDrag) && selected ? (
        <Animated.View
          pointerEvents="none"
          style={[
            {
              position: 'absolute',
              left: selected.box.x * scale,
              top: selected.box.y * scale,
              width: Math.max(1, selected.box.w * scale),
              height: Math.max(1, selected.box.h * scale),
              borderWidth: 2,
              borderColor: colors.accent,
              borderStyle: 'dashed',
            },
            dragMoveStyle,
          ]}
        />
      ) : null}
    </View>
  );
}

/** 供测试与手势层共用：把一个画布位移吸附到中线/其它层（单位=target 坐标）。 */
export function snapDrag(scene: Scene, layer: SceneLayer, dx: number, dy: number) {
  const others = scene.layers.filter(item => item.id !== layer.id && item.visible).map(item => ({box: item.box, visible: true}));
  return snapMove({box: layer.box, others, dx, dy, snap: 4, master: scene.target});
}

const styles = StyleSheet.create({
  wrap: {alignSelf: 'center', borderRadius: 999, overflow: 'hidden'},
});
