import React, {useEffect} from 'react';
import {StyleSheet, View} from 'react-native';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
} from 'react-native-reanimated';
import {Gesture, GestureDetector} from 'react-native-gesture-handler';
import {colors, radius} from '../../../design/tokens';
import type {EditorDesign, Layer} from '../../../domain/types';
import {Pressable} from '../../../ui/Pressable';
import {LayerVisual, SlotIcon} from './WatchCanvas';

type Patch = Partial<Pick<Layer, 'x' | 'y' | 'scale' | 'rotation' | 'w' | 'h' | 'fontSize'>>;

type Props = {
  design: EditorDesign;
  size: number;
  selectedId: string | null;
  /** false = 隐藏选中虚线（网页「显示把手」关闭态）。 */
  handles?: boolean;
  /** true = 不画自己的底色（由外层 WatchCanvas 提供壁纸）。 */
  transparentBase?: boolean;
  onSelect: (id: string | null) => void;
  onChange: (id: string, patch: Patch) => void;
};

/** 编辑器画布：拖动直接映射（无 withTiming 迟滞），松手弹簧，双指缩放 0.5~3，旋转吸附 15°。 */
export function EditorCanvas({design, size, selectedId, handles = true, transparentBase = false, onSelect, onChange}: Props) {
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
      <Pressable
        onPress={() => onSelect(null)}
        accessibilityLabel="取消选择"
        style={StyleSheet.absoluteFillObject}
      />
      {design.layers
        .slice()
        .sort((a, b) => {
          const rank = (l: Layer) =>
            l.imageLayer === 'background' || l.kind === 'bgImage' ? 0 : l.imageLayer === 'foreground' ? 2 : 1;
          return rank(a) - rank(b);
        })
        .map(layer => (
        <DraggableLayer
          key={layer.id}
          layer={layer}
          size={size}
          selected={handles && selectedId === layer.id}
          onSelect={onSelect}
          onChange={onChange}
        />
      ))}
    </View>
  );
}

function DraggableLayer({
  layer,
  size,
  selected,
  onSelect,
  onChange,
}: {
  layer: Layer;
  size: number;
  selected: boolean;
  onSelect: (id: string | null) => void;
  onChange: (id: string, patch: Patch) => void;
}) {
  const x = useSharedValue(layer.x * size);
  const y = useSharedValue(layer.y * size);
  const scale = useSharedValue(layer.scale);
  const rotation = useSharedValue(layer.rotation);
  const dragging = useSharedValue(false);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);
  const startScale = useSharedValue(1);
  const startRotation = useSharedValue(0);
  const startW = useSharedValue(layer.w ?? 0.3);
  const startH = useSharedValue(layer.h ?? 0.3);
  const startFont = useSharedValue(layer.fontSize);
  /* FX-2206：把手拖动时先做实时预览（缩放变换），松手才写真实 w/h/字号。
     以前只 onEnd 提交 ⇒ 拖的时候画面完全不动，看起来像「把手没反应」。 */
  const liveW = useSharedValue(1);
  const liveH = useSharedValue(1);
  const liveFont = useSharedValue(1);
  const boxLayer = layer.kind === 'image' || layer.kind === 'bgImage' || layer.kind === 'shape';

  useEffect(() => {
    if (!dragging.value) {
      x.value = layer.x * size;
      y.value = layer.y * size;
      scale.value = layer.scale;
      rotation.value = layer.rotation;
    }
  }, [layer.x, layer.y, layer.scale, layer.rotation, size, x, y, scale, rotation, dragging]);

  const commit = () => {
    const nx = x.value / size;
    const ny = y.value / size;
    onChange(layer.id, {
      x: Math.abs(nx - 0.5) < 0.02 ? 0.5 : Math.min(1, Math.max(0, nx)),
      y: Math.abs(ny - 0.5) < 0.02 ? 0.5 : Math.min(1, Math.max(0, ny)),
      scale: scale.value,
      rotation: rotation.value,
    });
  };

  const resize = (sx: 1 | -1, sy: 1 | -1) =>
    Gesture.Pan()
      .onBegin(() => {
        dragging.value = true;
        startW.value = layer.w ?? 0.3;
        startH.value = layer.h ?? 0.3;
        startFont.value = layer.fontSize;
        liveW.value = 1;
        liveH.value = 1;
        liveFont.value = 1;
      })
      .onUpdate(e => {
        if (boxLayer) {
          liveW.value = Math.max(0.15, 1 + (e.translationX * sx) / size / Math.max(0.05, startW.value));
          liveH.value = Math.max(0.15, 1 + (e.translationY * sy) / size / Math.max(0.05, startH.value));
        } else {
          liveFont.value = Math.max(0.4, 1 + (e.translationX * sx) / 2 / Math.max(8, startFont.value));
        }
      })
      .onEnd(e => {
        dragging.value = false;
        if (boxLayer) {
          runOnJS(onChange)(layer.id, {
            w: Math.min(1, Math.max(0.05, startW.value + (e.translationX * sx) / size)),
            h: Math.min(1, Math.max(0.05, startH.value + (e.translationY * sy) / size)),
          });
        } else {
          runOnJS(onChange)(layer.id, {
            fontSize: Math.min(200, Math.max(8, startFont.value + (e.translationX * sx) / 2)),
          });
        }
        liveW.value = 1;
        liveH.value = 1;
        liveFont.value = 1;
      });

  const pan = Gesture.Pan()
    .onBegin(() => {
      dragging.value = true;
      startX.value = x.value;
      startY.value = y.value;
      runOnJS(onSelect)(layer.id);
    })
    .onUpdate(e => {
      // 直接映射，不经过 withTiming：这是「跟手」的关键。
      x.value = startX.value + e.translationX;
      y.value = startY.value + e.translationY;
    })
    .onEnd(() => {
      dragging.value = false;
      runOnJS(commit)();
    });

  const pinch = Gesture.Pinch()
    .onBegin(() => {
      startScale.value = scale.value;
      dragging.value = true;
    })
    .onUpdate(e => {
      scale.value = Math.min(3, Math.max(0.5, startScale.value * e.scale));
    })
    .onEnd(() => {
      dragging.value = false;
      runOnJS(commit)();
    });

  const rotate = Gesture.Rotation()
    .onBegin(() => {
      startRotation.value = rotation.value;
    })
    .onUpdate(e => {
      const raw = startRotation.value + (e.rotation * 180) / Math.PI;
      const snapped = Math.round(raw / 15) * 15;
      rotation.value = Math.abs(raw - snapped) < 6 ? snapped : raw;
    })
    .onEnd(() => {
      runOnJS(commit)();
    });

  const tap = Gesture.Tap()
    .maxDuration(250)
    .onEnd(() => {
      runOnJS(onSelect)(layer.id);
    });

  const gesture = layer.locked
    ? Gesture.Tap().onEnd(() => {
        runOnJS(onSelect)(layer.id);
      })
    : Gesture.Simultaneous(Gesture.Race(pan, tap), pinch, rotate);

  const anim = useAnimatedStyle(() => ({
    position: 'absolute',
    left: x.value,
    top: y.value,
    transform: [
      {scale: scale.value * (dragging.value ? 1.02 : 1)},
      {rotate: `${rotation.value}deg`},
      {scaleX: boxLayer ? liveW.value : liveFont.value},
      {scaleY: boxLayer ? liveH.value : liveFont.value},
    ],
  }));

  const gTL = resize(-1, -1);
  const gTR = resize(1, -1);
  const gBL = resize(-1, 1);
  const gBR = resize(1, 1);

  if (!layer.visible) return null;

  return (
    <GestureDetector gesture={gesture}>
      <Animated.View
        style={[
          styles.layer,
          anim,
          dragging.value && styles.dragging,
          selected && styles.selected,
        ]}>
        <LayerVisual layer={layer} size={size} scale={size / 466} />
        {layer.kind === 'slot' && layer.slotShowIcon !== false ? (
          <SlotIcon layer={layer} size={size} scale={size / 466} dim={1} />
        ) : null}
        {selected ? (
          <>
            <GestureDetector gesture={gTL}>
              <View style={[styles.handle, styles.hTL]} />
            </GestureDetector>
            <GestureDetector gesture={gTR}>
              <View style={[styles.handle, styles.hTR]} />
            </GestureDetector>
            <GestureDetector gesture={gBL}>
              <View style={[styles.handle, styles.hBL]} />
            </GestureDetector>
            <GestureDetector gesture={gBR}>
              <View style={[styles.handle, styles.hBR]} />
            </GestureDetector>
          </>
        ) : null}
      </Animated.View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  base: {backgroundColor: colors.panel2, overflow: 'hidden'},
  baseTransparent: {backgroundColor: 'transparent'},
  layer: {alignItems: 'center', justifyContent: 'center', padding: 2},
  dragging: {
    shadowColor: '#000000',
    shadowOpacity: 0.12,
    shadowRadius: 12,
    shadowOffset: {width: 0, height: 6},
    elevation: 4,
  },
  selected: {
    borderWidth: 1.5,
    borderColor: colors.accent,
    borderRadius: radius.md,
  },
  handle: {
    position: 'absolute',
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: colors.surface,
    borderWidth: 2,
    borderColor: colors.accent,
  },
  hTL: {left: -6, top: -6},
  hTR: {right: -6, top: -6},
  hBL: {left: -6, bottom: -6},
  hBR: {right: -6, bottom: -6},
});
