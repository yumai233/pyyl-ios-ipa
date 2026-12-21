import React, {useState} from 'react';
import {Image, Platform, StyleSheet, View, type ViewStyle} from 'react-native';
import {colors, radius} from '../design/tokens';
import {CoverArt} from './CoverArt';

type Props = {
  coverUrl?: string;
  palette?: [string, string];
  seed?: string;
  size: number;
  /** 圆角可以不同于宽高（例如头条图是横向矩形）。 */
  height?: number;
  rounded?: boolean | number;
  style?: ViewStyle | ViewStyle[];
  detail?: boolean;
  /** 图片适配方式：封面是正方形圆盘用 cover，详情大图需要完整圆时用 contain。 */
  fit?: 'cover' | 'contain';
};

/**
 * 商品封面：有 coverUrl 就用网络图，失败自动回退到简化表盘（渐变 + 指针）。
 * 唯一样式来源：卡片 / 详情 / 收藏三家共用。
 *
 * 2026-12-15（站长：「快速上下滑会非常卡、白屏几秒」）：
 * 以前每张卡的封面都挂淡入动画（共享值 + 动画样式 + 额外动画图片层，onLoad 写动画值）——
 * 一屏 8~12 张卡就是十几套动画节点 + 每次图片解码都触发 JS 回调，快速滑过屏幕时卡顿/掉帧。
 * 现在直接原生 Image（fadeDuration=0、resizeMethod=resize），不再挂任何动画节点。
 */
function CoverImpl({
  coverUrl,
  palette,
  seed = 'pyyl',
  size,
  height,
  rounded = true,
  style,
  detail = false,
  fit = 'cover',
}: Props) {
  const [failed, setFailed] = useState(false);
  const h = height ?? size;
  const borderRadius = rounded === true ? Math.min(size, h) / 2 : rounded === false ? 0 : rounded;

  if (coverUrl && !failed) {
    return (
      <View style={[{width: size, height: h, borderRadius, overflow: 'hidden', backgroundColor: colors.sand}, style]}>
        <Image
          source={{uri: coverUrl}}
          style={StyleSheet.absoluteFill}
          resizeMode={fit}
          fadeDuration={0}
          resizeMethod="resize"
          progressiveRenderingEnabled={Platform.OS === 'android'}
          onError={() => setFailed(true)}
          accessibilityIgnoresInvertColors
        />
      </View>
    );
  }

  return (
    <CoverArt
      palette={palette}
      seed={seed}
      size={size}
      detail={detail}
      rounded={rounded !== false}
      style={[height ? {height} : null, style]}
    />
  );
}

/* FX-2700：列表/详情高频复用的封面做浅比较 memo；父级收藏/计数刷新不重挂 Image。 */
export const Cover = React.memo(CoverImpl);
Cover.displayName = 'Cover';

export const coverRadius = radius;
