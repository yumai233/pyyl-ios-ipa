import React, {useCallback, useEffect, useMemo, useRef} from 'react';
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
import {LayerVisual, SlotGlyph, SlotIcon, slotIconHasAt, slotIconSize} from './WatchCanvas';

type Patch = Partial<Pick<Layer, 'x' | 'y' | 'scale' | 'rotation' | 'w' | 'h' | 'fontSize'>>;

type Props = {
  design: EditorDesign;
  size: number;
  selectedId: string | null;
  /** light（默认）= 亮屏图层；aod = 息屏图层（2026-12-14：息屏编辑也要能点选/拖动）。 */
  scope?: 'light' | 'aod';
  /** false = 隐藏选中虚线（网页「显示把手」关闭态）。 */
  handles?: boolean;
  /** true = 不画自己的底色（由外层 WatchCanvas 提供壁纸）。 */
  transparentBase?: boolean;
  onSelect: (id: string | null) => void;
  onChange: (id: string, patch: Patch) => void;
  /** FX-2237bu：只画这一层（引擎渲染做底图时，叠加层只负责被选中的那一层）。 */
  onlyLayerId?: string | null;
  /** 2026-12-14：没有选中时把图层画成透明（仍可点选）—— 否则引擎图上没有可点的层，重进草稿看起来像烘焙死了。 */
  ghostWhenUnselected?: boolean;
};

/** 编辑器画布：拖动直接映射（无 withTiming 迟滞），松手弹簧，双指缩放 0.5~3，旋转吸附 15°。 */
export function EditorCanvas({design, size, selectedId, scope = 'light', handles = true, transparentBase = false, onSelect, onChange, onlyLayerId = null, ghostWhenUnselected = false}: Props) {
  /* FX-2237bj：把回调换成稳定引用 —— 这样「只有被改的那一层」会重渲染，
     其余层连手势对象都不重建（之前改一个字号，30 层全跑一遍）。 */
  const cb = useRef({onSelect, onChange});
  cb.current = {onSelect, onChange};
  const stableSelect = useCallback((id: string | null) => cb.current.onSelect(id), []);
  const stableChange = useCallback((id: string, patch: Patch) => cb.current.onChange(id, patch), []);
  /* 2026-12-14：息屏编辑复用同一块画布（可点选 / 拖动 / 缩放手柄），只是图层集合不同。 */
  const layers = scope === 'aod' ? design.aod.layers : design.layers;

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
        onPress={() => stableSelect(null)}
        accessibilityLabel="取消选择"
        style={StyleSheet.absoluteFillObject}
      />
      {layers
        .slice()
        .filter(layer => !onlyLayerId || layer.id === onlyLayerId)
        .sort((a, b) => {
          const rank = (l: Layer) =>
            l.imageLayer === 'background' || l.kind === 'bgImage' ? 0 : l.imageLayer === 'foreground' ? 2 : 1;
          return rank(a) - rank(b);
        })
        .map(layer => (
        <MemoLayer
          /* FX-2319：亮屏层和息屏层常共用组件 id（官方稿同 id 覆盖）；key 带 scope，
             亮屏→息屏切换时按新实例挂载，绝不把亮屏的 hook/状态串到息屏隐藏层上。 */
          key={`${scope}:${layer.id}`}
          layer={layer}
          size={size}
          selected={selectedId === layer.id}
          handles={handles}
          ghost={ghostWhenUnselected && selectedId !== layer.id}
          onSelect={stableSelect}
          onChange={stableChange}
        />
      ))}
    </View>
  );
}

function DraggableLayer({
  layer,
  size,
  selected,
  ghost = false,
  onSelect,
  onChange,
  handles = true,
}: {
  layer: Layer;
  size: number;
  selected: boolean;
  handles?: boolean;
  ghost?: boolean;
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
  /* FX-2237bn：模型里 x/y 是元素中心；这里按实测尺寸居中（与网页渲染器一致）。 */
  const boxW = useSharedValue(0);
  const boxH = useSharedValue(0);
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
    opacity: ghost ? 0 : 1,
    left: x.value - boxW.value / 2,
    top: y.value - boxH.value / 2,
    transform: [
      {scale: scale.value},
      {rotate: `${rotation.value}deg`},
      {scaleX: boxLayer ? liveW.value : liveFont.value},
      {scaleY: boxLayer ? liveH.value : liveFont.value},
    ],
  }));

  const gTL = resize(-1, -1);
  const gTR = resize(1, -1);
  const gBL = resize(-1, 1);
  const gBR = resize(1, 1);

  /* FX-2319：所有 hooks 必须在 `if (!layer.visible) return null` 之前调用。
     亮屏层与息屏层共用同一 id 时 React 会复用同一个 DraggableLayer 实例；息屏里同一 id
     可能是 visible:false（官方稿的 AOD 覆盖层），以前可见→隐藏会少调 2 个 useMemo，
     直接抛 hooks 数量不一致并被 CanvasStage 兜成「预览画布出了点问题」；切回亮屏也修不好。 */
  /* FX-2237bj：只重画「这一层」—— 以前改一个元素的字号，整块画布上每一层都要重新构建 SVG。
     层的对象身份在 patch 里只有被改的那一层会变（其余保持引用），所以这里记忆化能真正生效。 */
  const visual = useMemo(() => <LayerVisual layer={layer} size={size} scale={size / 466} />, [layer, size]);
  const inlineSlotIcon = layer.kind === 'slot' && layer.slotShowIcon !== false && !slotIconHasAt(layer);
  const slotIcon = useMemo(
    () => (layer.kind === 'slot' && layer.slotShowIcon !== false ? (
      inlineSlotIcon ? (
        <View style={{marginRight: Math.max(2, layer.fontSize * (size / 466) * 0.06)}}>
          <SlotGlyph layer={layer} size={size} scale={size / 466} dim={1} iconSize={slotIconSize(layer, size / 466)} />
        </View>
      ) : (
        <SlotIcon
          layer={layer}
          size={size}
          scale={size / 466}
          dim={1}
          centerX={((layer.w ?? 0.3) * size) / 2}
          centerY={((layer.h ?? 0.12) * size) / 2}
        />
      )
    ) : null),
    [layer, size, inlineSlotIcon],
  );

  if (!layer.visible) return null;

  return (
    <GestureDetector gesture={gesture}>
      <Animated.View
        style={[
          styles.layer,
          inlineSlotIcon && styles.slotRow,
          anim,
          selected && styles.selected,
        ]}
        onLayout={e => {
          const {width, height} = e.nativeEvent.layout;
          if (Math.abs(width - boxW.value) > 0.5 || Math.abs(height - boxH.value) > 0.5) {
            boxW.value = width;
            boxH.value = height;
          }
        }}>
        {visual}
        {slotIcon}
        {selected && handles ? (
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

/**
 * FX-2237bj：只有「这一层真的变了」才重渲染。
 * 回调用上面那两个稳定引用传进来，所以比较器可以放心忽略它们。
 */
const MemoLayer = React.memo(DraggableLayer, (a, b) => (
  a.layer === b.layer && a.size === b.size && a.selected === b.selected && a.handles === b.handles && a.ghost === b.ghost
));

const styles = StyleSheet.create({
  base: {backgroundColor: colors.panel2, overflow: 'hidden'},
  baseTransparent: {backgroundColor: 'transparent'},
  layer: {alignItems: 'center', justifyContent: 'center', padding: 2},
  slotRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center'},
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
