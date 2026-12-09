/**
 * ProCanvas.tsx — 完整模式画布（react-native-svg，ADR 结论）
 *
 * 只画 `editor-core/scene.mjs` 给的东西：
 *   · 几何/显隐/层序来自 ParityScene（与编译同源），这里不算坐标；
 *   · 手势只产出「画布坐标的位移」，落模型由 `useProEditor` 发内核命令；
 *   · 吸附用 `EditorSnap.snapMove()`（唯一实现），本文件不写第二套阈值。
 */
import React, {useMemo, useRef, useState} from 'react';
import {PanResponder, StyleSheet, View} from 'react-native';
import Svg, {Circle, Defs, Ellipse, G, ClipPath, Image as SvgImage, Line, LinearGradient, RadialGradient, Rect, Stop, Text as SvgText} from 'react-native-svg';
import {snapMove} from '../../../../src/watchfaces/editor/EditorSnap.mjs';
import {glyphLayout} from '../../data/remote/officialFonts';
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
  /** 常亮预览亮度 0.25–1（只影响预览）。 */
  aodDim?: number;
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

function layerNode(layer: SceneLayer, scale: number) {
  if (!layer.visible) return null;
  if (layer.type === 'analog') return renderAnalog(layer, scale);
  if (layer.imageUri) {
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
  if (layer.type === 'shape') return renderShape(layer, scale);
  const text = String(layer.text ?? '');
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

  if (layer.glyphFrames && layer.glyphFrames.length && /^[0-9:]+$/.test(text)) {
    const glyphHeight = Math.max(6, Number(layer.style?.fontSize ?? 40) * scale);
    const boxes = glyphLayout(text, layer.glyphFrames, glyphHeight);
    const colonWidth = glyphHeight * 0.34;
    const total = boxes.reduce((sum, box) => sum + (box ? box.w : colonWidth), 0);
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
          cursor += box ? box.w : colonWidth;
          if (!box) {
            const char = text[index];
            return char === ':' ? (
              <SvgText key={`g${index}`} x={at + colonWidth / 2} y={top + glyphHeight * 0.68} fill={layer.color ?? '#ffffff'} fontSize={glyphHeight * 0.9} textAnchor="middle">
                :
              </SvgText>
            ) : null;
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

export function ProCanvas({scene, size, selectedId, zoom, onSelect, onDragEnd, onZoom, aodDim = 1, onLongPress, onGroup}: Props) {
  const [drag, setDrag] = useState<{dx: number; dy: number; guides: {v: number[]; h: number[]}} | null>(null);
  const tapRef = useRef<{id: string; at: number} | null>(null);
  const longTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragRef = useRef({started: false, dx: 0, dy: 0, pinch: 0, zoom});
  const selected = scene.layers.find(layer => layer.id === selectedId) ?? null;
  const bg = scene.background ?? {color: "#000000", opacity: 1, gradient: null, imageUri: null};
  const gradient = bg.gradient && bg.gradient.enabled !== false ? bg.gradient : null;
  const faceFrom = gradient ? String(gradient.from || bg.color) : String(bg.color);
  const faceTo = gradient ? String(gradient.to || bg.color) : String(bg.color);
  const radial = Boolean(gradient && gradient.kind === 'radial');
  const scale = (size / scene.target) * zoom;

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: event => {
          const touch = event.nativeEvent;
          const hit = hitTest(scene, touch.locationX / scale, touch.locationY / scale);
          onSelect(hit?.id ?? null);
          dragRef.current = {started: Boolean(hit), dx: 0, dy: 0, pinch: 0, zoom};
          if (hit?.id) {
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
          const snapped = snapDrag(scene, selected, gesture.dx / scale, gesture.dy / scale);
          dragRef.current.dx = snapped.dx;
          dragRef.current.dy = snapped.dy;
          setDrag({dx: snapped.dx, dy: snapped.dy, guides: snapped.guides});
        },
        onPanResponderRelease: () => {
          if (longTimer.current) {
            clearTimeout(longTimer.current);
            longTimer.current = null;
          }
          if (dragRef.current.started && (Math.abs(dragRef.current.dx) > 0.4 || Math.abs(dragRef.current.dy) > 0.4)) {
            onDragEnd(dragRef.current.dx, dragRef.current.dy);
          }
          dragRef.current = {started: false, dx: 0, dy: 0, pinch: 0, zoom};
          setDrag(null);
        },
        onPanResponderTerminate: () => {
          if (longTimer.current) {
            clearTimeout(longTimer.current);
            longTimer.current = null;
          }
          dragRef.current = {started: false, dx: 0, dy: 0, pinch: 0, zoom};
          setDrag(null);
        },
      }),
    [scene, scale, zoom, selected, onSelect, onDragEnd, onZoom],
  );

  return (
    <View style={[styles.wrap, {width: size, height: size}]} {...responder.panHandlers}>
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
          {scene.layers
            .slice()
            .sort((a, b) => a.order - b.order)
            .map(layer => (
              <G key={layer.id}>{layerNode(layer, scene.target / 800)}</G>
            ))}
          {scene.mode === 'aod' ? (
            <Circle cx={size / 2} cy={size / 2} r={size / 2 - size * 0.035} fill="#000000" opacity={Math.max(0, 1 - aodDim)} />
          ) : null}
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
            />
          ) : null}
          {drag?.guides.v.map((line, index) => (
            <Line key={`v${index}`} x1={line} y1={0} x2={line} y2={scene.target} stroke={colors.accent} strokeWidth={1} />
          ))}
          {drag?.guides.h.map((line, index) => (
            <Line key={`h${index}`} x1={0} y1={line} x2={scene.target} y2={line} stroke={colors.accent} strokeWidth={1} />
          ))}
        </G>
      </Svg>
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
