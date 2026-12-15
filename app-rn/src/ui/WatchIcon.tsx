import React from 'react';
import {View} from 'react-native';
import {Icon} from './Icon';

/**
 * 手表图标 —— 统一走 App 图标库（Tabler `device-watch`，与底栏「设备」同一枚），
 * 2026-12-15 站长：「手表的图标好像也没有被替换为最新的那种图标，库里面的图标」。
 * 以前是手写的一套旧 SVG，跟全 App 的 Tabler 线框图标不一致。
 */
export function WatchIcon({
  size = 24,
  color = '#8A6450',
  opacity = 1,
}: {
  size?: number;
  color?: string;
  opacity?: number;
}) {
  return (
    <View style={{width: size, height: size, opacity}}>
      <Icon name="device" size={size} color={color} strokeWidth={1.65} />
    </View>
  );
}
