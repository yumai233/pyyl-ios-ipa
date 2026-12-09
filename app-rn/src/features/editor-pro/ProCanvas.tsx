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
import Svg, {Circle, Ellipse, G, Image as SvgImage, Line, Rect, Text as SvgText} from 'react-native-svg';
import {snapMove} from '../../../../src/watchfaces/editor/EditorSnap.mjs';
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

export function ProCanvas({scene, size, selectedId, zoom, onSelect, onDragEnd, onZoom}: Props) {
  const [drag, setDrag] = useState<{dx: number; dy: number; guides: {v: number[]; h: number[]}} | null>(null);
  const dragRef = useRef({started: false, dx: 0, dy: 0, pinch: 0, zoom});
  const selected = scene.layers.find(layer => layer.id === selectedId) ?? null;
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
          // 画布像素 → scene 坐标（ParityScene 的目标坐标），再交给唯一吸附实现
          const snapped = snapDrag(scene, selected, gesture.dx / scale, gesture.dy / scale);
          dragRef.current.dx = snapped.dx;
          dragRef.current.dy = snapped.dy;
          setDrag({dx: snapped.dx, dy: snapped.dy, guides: snapped.guides});
        },
        onPanResponderRelease: () => {
          if (dragRef.current.started && (Math.abs(dragRef.current.dx) > 0.4 || Math.abs(dragRef.current.dy) > 0.4)) {
            onDragEnd(dragRef.current.dx, dragRef.current.dy);
          }
          dragRef.current = {started: false, dx: 0, dy: 0, pinch: 0, zoom};
          setDrag(null);
        },
        onPanResponderTerminate: () => {
          dragRef.current = {started: false, dx: 0, dy: 0, pinch: 0, zoom};
          setDrag(null);
        },
      }),
    [scene, scale, zoom, selected, onSelect, onDragEnd, onZoom],
  );

  return (
    <View style={[styles.wrap, {width: size, height: size}]} {...responder.panHandlers}>
      <Svg width={size} height={size}>
        <Circle cx={size / 2} cy={size / 2} r={size / 2 - 1} fill="#0B0F14" />
        <G transform={`scale(${scale / 1})`}>
          {scene.layers
            .slice()
            .sort((a, b) => a.order - b.order)
            .map(layer => (
              <G key={layer.id}>{layerNode(layer, scene.target / 800)}</G>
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
