import React from 'react';
import Svg, {Path} from 'react-native-svg';
import {colors, type ColorName} from '../design/tokens';
import {MATERIAL_FILLED_SYMBOL, MATERIAL_PATHS, MATERIAL_SYMBOL, MATERIAL_VIEWBOX} from './material-icons';

export type IconName =
  | 'dial'
  | 'create'
  | 'device'
  | 'profile'
  | 'search'
  | 'heart'
  | 'back'
  | 'forward'
  | 'close'
  | 'more'
  | 'share'
  | 'download'
  | 'check'
  | 'trash'
  | 'eye'
  | 'eyeOff'
  | 'undo'
  | 'redo'
  | 'plus'
  | 'minus'
  | 'refresh'
  | 'sliders'
  | 'battery'
  | 'layers'
  | 'folder'
  | 'info'
  | 'settings'
  | 'bluetooth'
  | 'offline'
  | 'image'
  | 'clock'
  | 'text'
  | 'shape'
  | 'rotate'
  | 'lock'
  | 'copy'
  | 'star'
  | 'cloud'
  | 'chevronDown'
  | 'chevronRight'
  | 'compass'
  | 'pen';

type Props = {
  name: IconName;
  size?: number;
  color?: ColorName | string;
  /** 保留旧接口：Material Symbols 是实心轮廓，线宽不再生效。 */
  strokeWidth?: number;
  /** 只对 heart / star 有效：换成实心变体（选中态）。 */
  filled?: boolean;
};

/**
 * 全站唯一图标组件 —— 直接用**网页端同一套 Material Symbols Rounded**
 * （`src/web/components/material-symbols.js` 生成到 `./material-icons.ts`）。
 *
 * 为什么换掉手绘 SVG：手绘那套线条不统一、分享和返回长得像；Material Symbols 是
 * Google 官方图标集（Apache-2.0），两端同一套语义、同一个视觉重量。
 */
export function Icon({name, size = 24, color = 'text', filled = false}: Props) {
  const c = color in colors ? colors[color as ColorName] : color;
  const symbol = (filled && MATERIAL_FILLED_SYMBOL[name]) || MATERIAL_SYMBOL[name] || 'help';
  const d = MATERIAL_PATHS[symbol];
  if (!d) return null;
  return (
    <Svg width={size} height={size} viewBox={MATERIAL_VIEWBOX} accessibilityElementsHidden>
      <Path d={d} fill={c} />
    </Svg>
  );
}
