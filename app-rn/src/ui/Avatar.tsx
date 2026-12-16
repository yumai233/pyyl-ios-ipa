import React, {useEffect, useState} from 'react';
import {Image, StyleSheet, View} from 'react-native';
import Animated, {useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import {colors} from '../design/tokens';
import {dur, easing, motionEnabled, motionMs} from '../design/motion';
import {Pressable} from './Pressable';
import {Text} from './Text';

type Props = {
  name?: string;
  size?: number;
  /** 真实头像（引力号 profile.avatarUrl）；没有/加载失败才退回首字。 */
  uri?: string;
};

/** 全站唯一头像：有图用图，没图用首字母，绝不用 emoji 占位。 */
export function Avatar({name, size = 36, uri}: Props) {
  const initial = (name ?? '').trim().slice(0, 1).toUpperCase();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [uri]);

  const showImage = !!uri && !failed;
  return (
    <View style={[styles.base, {width: size, height: size, borderRadius: size / 2}]}>
      {showImage ? (
        <Image
          source={{uri}}
          style={{width: size, height: size, borderRadius: size / 2}}
          resizeMode="cover"
          onError={() => setFailed(true)}
          accessibilityIgnoresInvertColors
        />
      ) : (
        <Text
          weight="700"
          color={initial ? 'muted' : 'muted2'}
          style={[
            styles.avatarGlyph,
            {
              fontSize: Math.max(11, Math.round(size * 0.38)),
              lineHeight: size,
              width: size,
              height: size,
            },
          ]}>
          {initial || '·'}
        </Text>
      )}
    </View>
  );
}

type SpinProps = Props & {
  /** 无障碍标签（默认「点击头像转一圈」）。 */
  label?: string;
};

/**
 * 可点击转圈的头像（2026-12-16 站长：作者主页头像点一下转一圈）。
 * 复用唯一 Avatar 形态，只在外面加一层旋转动画；点一次 +360°，
 * 连点会在当前角度上继续转，不会跳回 0；关闭动效时不转。
 */
export function SpinningAvatar({name, size = 36, uri, label = '点击头像转一圈'}: SpinProps) {
  const spin = useSharedValue(0);
  const spinStyle = useAnimatedStyle(() => {
    try {
      return {transform: [{rotate: `${spin.value}deg`}]};
    } catch {
      return {};
    }
  });
  const spinOnce = () => {
    if (!motionEnabled()) return;
    spin.value = withTiming(spin.value + 360, {
      duration: motionMs(dur.sheet),
      easing: easing.decel,
    });
  };
  return (
    <Animated.View style={[{width: size, height: size, borderRadius: size / 2}, spinStyle]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint="点一下头像转一圈"
        onPress={spinOnce}
        hitSlop={6}>
        <Avatar name={name} size={size} uri={uri} />
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  /* FX-2226：首字必须落在圆心。以前只靠父容器 justifyContent:center ——
     Android 的字体上下留白（includeFontPadding）会把字往下顶 1~2px，看起来就是「字偏上/偏下」。
     现在给字一个和圆同尺寸的盒子 + lineHeight=size + includeFontPadding:false，
     并显式 textAlign/textAlignVertical 居中，三种平台同一口径。 */
  avatarGlyph: {
    textAlign: 'center',
    textAlignVertical: 'center',
    includeFontPadding: false,
    padding: 0,
    margin: 0,
  },
  base: {
    backgroundColor: colors.panel2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line2,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
});
