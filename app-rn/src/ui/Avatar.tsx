import React, {useEffect, useState} from 'react';
import {Image, StyleSheet, View} from 'react-native';
import {colors} from '../design/tokens';
import {Text} from './Text';

type Props = {
  name?: string;
  size?: number;
  /** 真实头像（网页账号 profile.avatarUrl）；没有/加载失败才退回首字。 */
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
          variant="caption"
          weight="700"
          color={initial ? 'muted' : 'muted2'}
          style={{fontSize: Math.max(11, size * 0.38)}}>
          {initial || '·'}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  base: {
    backgroundColor: colors.panel2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line2,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
});
