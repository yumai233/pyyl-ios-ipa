import React, {useEffect, useState} from 'react';
import {Image, Platform, StyleSheet, View, type ViewStyle} from 'react-native';
import Animated, {useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import {colors, radius} from '../design/tokens';
import {dur, motionMs} from '../design/motion';
import {CoverArt} from './CoverArt';

type Props = {
  coverUrl?: string;
  palette?: [string, string];
  seed?: string;
  size: number;
  /** 宽高可以不同（详情头图）；不给就正方形。 */
  height?: number;
  rounded?: boolean | number;
  style?: ViewStyle | ViewStyle[];
  detail?: boolean;
  /** 图片填充方式：表盘是正圆，用 cover 会切边；需要完整圆形时传 contain。 */
  fit?: 'cover' | 'contain';
};

/**
 * 作品封面：线上有 coverUrl 就用真图（失败自动退回程序化表盘），断网 / 示例数据仍能看。
 * 唯一封面组件，卡片/首页/详情共用。
 *
 * 加载观感（站长 2026-12-09「图片要模糊加载出来」）：
 *   · 沙色底先占位，不会出现「白洞」；
 *   · iOS 先铺一层同一张图的模糊版（blurRadius），图到了再淡入清晰版 —— 模糊→清晰；
 *   · Android 没有稳定的 blurRadius，改为「沙色底 → 淡入」，同样不闪白；
 *   · 解码仍按显示尺寸（resizeMethod=resize / fadeDuration=0），滚动不卡。
 */
export function Cover({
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
  const fade = useSharedValue(0);
  const h = height ?? size;
  const borderRadius = rounded === true ? Math.min(size, h) / 2 : rounded === false ? 0 : rounded;

  useEffect(() => {
    fade.value = 0;
  }, [coverUrl, fade]);

  const fadeStyle = useAnimatedStyle(() => {
    try {
      return {opacity: fade.value};
    } catch {
      return {};
    }
  });

  if (coverUrl && !failed) {
    return (
      <View style={[{width: size, height: h, borderRadius, overflow: 'hidden', backgroundColor: colors.sand}, style]}>
        {Platform.OS === 'ios' ? (
          <Image
            source={{uri: coverUrl}}
            style={StyleSheet.absoluteFill}
            resizeMode={fit}
            blurRadius={18}
            fadeDuration={0}
            resizeMethod="resize"
            accessibilityIgnoresInvertColors
          />
        ) : null}
        <Animated.Image
          source={{uri: coverUrl}}
          style={[StyleSheet.absoluteFill, fadeStyle]}
          resizeMode={fit}
          fadeDuration={0}
          resizeMethod="resize"
          onLoad={() => {
            fade.value = withTiming(1, {duration: motionMs(dur.normal)});
          }}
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

export const coverRadius = radius;
