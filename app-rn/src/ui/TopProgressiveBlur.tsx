/**
 * TopProgressiveBlur.tsx — 顶部「渐进式模糊」遮罩层（与网页端 .top-fade 同一形态）
 *
 * 2026-12-15 站长：「APP 顶栏不是让你做渐进式模糊吗？为什么没有做呢？我 iOS 和安卓都看不到，
 * iOS 上面更惨，最上方的顶完全就是空白。」
 *
 * 根因（上一版）：
 *   · 组件只在 iOS 渲染（Android return null ⇒ 安卓永远看不到）；
 *   · iOS 用的是 `chromeMaterialLight` 不透明材质，而且被挂在 RootNavigator 最上层覆盖整个
 *     导航树 —— 顶栏内容（Logo/搜索按钮）也在那层下面，被整块乳白材质盖住 = 顶部一条空白；
 *   · 亮度渐变条本身最高 0.52，叠在不透明材质上几乎全白。
 *
 * 现在：
 *   · 两端都渲染；
 *   · **必须放在页面根节点里、顶栏内容之前/之下**（给顶栏加 zIndex），这样模糊/渐隐层在
 *     滚动内容之上、顶栏文字图标之下 —— 顶栏永远清晰、不被盖白；
 *   · iOS 用轻透的 `ultraThinMaterialLight` 做真实背景模糊；Android 没有稳定的原生背景模糊
 *     （FX-2191 实测 BlurView 会白块/花屏），用同一形态的分段渐变磨砂带（不闪白、性能稳）；
 *   · 渐隐：从顶到底由实色平滑衰减到透明，顶部实色区盖住状态栏/顶栏背景，下缘（fadeFrom 之后）
 *     逐渐露出滚动内容，形成网页同款「毛玻璃渐隐」。
 */
import React from 'react';
import {Platform, StyleSheet, View} from 'react-native';
import {BlurView} from '@react-native-community/blur';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors} from '../design/tokens';

const STRIPS = 20;

type Props = {
  /** 总高度；默认 = 安全区 + 56。 */
  height?: number;
  /** 从该 y 开始向透明衰减；默认安全区 + 32（即顶栏中部）。 */
  fadeFrom?: number;
  /** 顶部不透明度（默认 0.94，贴近网页 .top-fade 的实色顶边）。 */
  maxAlpha?: number;
};

/** #FFF8EF → rgba(...) 的一个小工具（不引第三方颜色库）。 */
function withAlpha(hex: string, alpha: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return `rgba(255,248,239,${alpha})`;
  const v = parseInt(m[1], 16);
  return `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${alpha})`;
}

export function TopProgressiveBlur({height, fadeFrom, maxAlpha = 0.94}: Props) {
  const insets = useSafeAreaInsets();
  const total = Math.max(24, Math.round(height ?? insets.top + 56));
  const solid = Math.max(0, Math.min(total, fadeFrom ?? insets.top + 32));
  const span = Math.max(1, total - solid);
  const step = total / STRIPS;
  const layers = Array.from({length: STRIPS}, (_, index) => {
    const top = index * step;
    const mid = top + step / 2;
    let alpha = maxAlpha;
    if (mid > solid) {
      const u = Math.max(0, Math.min(1, (mid - solid) / span));
      /* 二次衰减：上段柔和、下段归零更干净（网页 mask 的渐变手感）。 */
      alpha = maxAlpha * (1 - u) * (1 - u);
    }
    return {key: index, top, alpha};
  });
  return (
    <View pointerEvents="none" style={[styles.root, {height: total}]}>
      {Platform.OS === 'ios' ? (
        <BlurView
          pointerEvents="none"
          style={StyleSheet.absoluteFill}
          blurType="ultraThinMaterialLight"
          blurAmount={12}
          reducedTransparencyFallbackColor="transparent"
        />
      ) : null}
      {layers.map(layer => (
        <View
          key={layer.key}
          style={[
            styles.strip,
            {
              top: layer.top,
              height: step + 0.6,
              backgroundColor: withAlpha(colors.bg, Number(layer.alpha.toFixed(3))),
            },
          ]}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {position: 'absolute', top: 0, left: 0, right: 0, overflow: 'hidden', zIndex: 2},
  strip: {position: 'absolute', left: 0, right: 0},
});

TopProgressiveBlur.displayName = 'TopProgressiveBlur';
