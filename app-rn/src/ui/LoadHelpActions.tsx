/**
 * LoadHelpActions —— 服务器卡顿 / 加载失败时的统一引导按钮。
 *
 * 站长 2026-12-22：默认进表盘页，很久没加载出来不要让用户一直看加载图；
 * 提示服务器使用人数较多 / 可能有问题，并引导去「创作」或「设备页」。
 * 表盘页与社区页共用同一份，保证两处界面完全一致。
 */
import React from 'react';
import {StyleSheet, View} from 'react-native';
import {space} from '../design/tokens';
import {Button} from './Button';

export function LoadHelpActions({
  onCreate,
  onDevice,
  onRetry,
}: {
  onCreate: () => void;
  onDevice: () => void;
  onRetry: () => void;
}) {
  return (
    <View style={styles.wrap}>
      <Button label="去创作" full onPress={onCreate} />
      <Button label="去设备页" variant="secondary" full onPress={onDevice} />
      <Button label="重新加载" variant="ghost" full onPress={onRetry} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {width: '100%', maxWidth: 280, gap: space.s, marginTop: space.xl},
});