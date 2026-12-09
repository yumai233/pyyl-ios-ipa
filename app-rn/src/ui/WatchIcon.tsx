import React from 'react';
import Svg, {Circle, Rect} from 'react-native-svg';

/**
 * 手表图标（矢量）—— 列表里的「设备」用它，比通用 device 图标更像一块表。
 * 表带 + 表壳 + 圆形表盘 + 侧边表冠，一本正经。
 */
export function WatchIcon({size = 24, color = '#8A6450', opacity = 1}: {size?: number; color?: string; opacity?: number}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" opacity={opacity}>
      {/* 上下表带 */}
      <Rect x="8.4" y="1.4" width="7.2" height="5.2" rx="2" fill={color} opacity={0.45} />
      <Rect x="8.4" y="17.4" width="7.2" height="5.2" rx="2" fill={color} opacity={0.45} />
      {/* 表壳 */}
      <Rect x="5.4" y="4.9" width="13.2" height="14.2" rx="4.4" fill="none" stroke={color} strokeWidth="1.7" />
      {/* 表盘 */}
      <Circle cx="12" cy="12" r="3.4" fill="none" stroke={color} strokeWidth="1.6" />
      {/* 表冠 */}
      <Rect x="19" y="10.1" width="1.7" height="3.8" rx="0.85" fill={color} />
    </Svg>
  );
}
