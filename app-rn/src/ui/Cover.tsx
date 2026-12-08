import React, {useState} from 'react';
import {Image, StyleSheet, View, type ViewStyle} from 'react-native';
import {colors, radius} from '../design/tokens';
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
};

/**
 * 作品封面：线上有 coverUrl 就用真图（失败自动退回程序化表盘），
 * 断网 / 示例数据仍能看。唯一封面组件，卡片/首页/详情共用。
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
}: Props) {
  const [failed, setFailed] = useState(false);
  const h = height ?? size;
  const borderRadius = rounded === true ? Math.min(size, h) / 2 : rounded === false ? 0 : rounded;

  if (coverUrl && !failed) {
    return (
      <View style={[{width: size, height: h, borderRadius, overflow: 'hidden', backgroundColor: colors.panel2}, style]}>
        <Image
          source={{uri: coverUrl}}
          style={StyleSheet.absoluteFill}
          resizeMode="cover"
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
