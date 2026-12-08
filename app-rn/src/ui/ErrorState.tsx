import React from 'react';
import {StyleSheet, View} from 'react-native';
import {colors, radius, space} from '../design/tokens';
import {Button} from './Button';
import {Icon} from './Icon';
import {Text} from './Text';

type Props = {
  title?: string;
  reason?: string;
  onRetry?: () => void;
};

/** 错误态：必须说人话 + 给下一步，不许只显示英文码（契约 §8.7）。 */
export function ErrorState({title = '加载失败', reason, onRetry}: Props) {
  return (
    <View style={styles.wrap} accessibilityRole="alert">
      <View style={styles.badge}>
        <Icon name="info" size={22} color="err" />
      </View>
      <Text variant="headline" align="center" style={styles.title}>
        {title}
      </Text>
      <Text variant="caption" color="muted" align="center" style={styles.reason}>
        {reason ?? '网络或服务端暂时不可用'}
      </Text>
      {onRetry ? <Button label="重试" variant="secondary" size="small" onPress={onRetry} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {alignItems: 'center', paddingVertical: space.xxxl, paddingHorizontal: space.xl},
  badge: {
    width: 48,
    height: 48,
    borderRadius: radius.pill,
    backgroundColor: colors.panel2,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: space.l,
  },
  title: {marginBottom: space.xs},
  reason: {maxWidth: 300, marginBottom: space.l},
});
