import React from 'react';
import Svg, {Path} from 'react-native-svg';
import {colors, type ColorName} from '../design/tokens';
import {MATERIAL_FILLED_SYMBOL, MATERIAL_PATHS, MATERIAL_SYMBOL, MATERIAL_VIEWBOX} from './material-icons';
import {customPaintFor} from './morph-icons';
import {KEYLINE_VIEWBOX, keylinePaintOf} from './keyline-icons';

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
  | 'chevronUp'
  | 'chevronRight'
  | 'compass'
  | 'pen'
  | 'play'
  | 'pause'
  | 'menu'
  | 'dots';

type Props = {
  name: IconName;
  size?: number;
  color?: ColorName | string;
  /** 保留旧接口（自家图标是填充路径，线宽不生效）。 */
  strokeWidth?: number;
  /** 只对 heart / star 有效：实心变体。 */
  filled?: boolean;
};

/**
 * 全站唯一静态图标组件。
 *
 * 站长 2026-12-09：不要 Google Material 那套。现在分两层：
 *   ① 自有路径（`morph-icons.ts`）—— 这些同时参与形变（+ / × / ⌄ / ♥ / ☆ / ▶ / ⏸ / ☰ / 👁）；
 *   ② 没自绘的语义仍走 Material Symbols（同 web 一份），保证不缺图标。
 * 需要「图标之间形变」的场合请直接用 `MorphIcon`（progress 驱动）。
 */
export function Icon({name, size = 24, color = 'text', filled = false, strokeWidth = 2}: Props) {
  const c = color in colors ? colors[color as ColorName] : color;
  /* 站长 2026-12-09：内置图标统一用 Keyline Icons（MIT）；默认描边，filled=填充。 */
  const keyline = keylinePaintOf(name === 'dots' ? 'more' : name, filled);
  if (keyline) {
    return (
      <Svg width={size} height={size} viewBox={KEYLINE_VIEWBOX} accessibilityElementsHidden>
        <Path
          d={keyline.d}
          fill={filled ? c : 'none'}
          fillRule={(keyline.fillRule as any) || 'nonzero'}
          stroke={filled ? undefined : c}
          strokeWidth={filled ? undefined : strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </Svg>
    );
  }
  const custom = customPaintFor(name, filled);
  if (custom) {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" accessibilityElementsHidden>
        <Path d={custom.d} fill={c} fillRule={custom.fillRule ?? 'nonzero'} />
      </Svg>
    );
  }
  const symbol = (filled && MATERIAL_FILLED_SYMBOL[name]) || MATERIAL_SYMBOL[name] || 'help';
  const d = MATERIAL_PATHS[symbol];
  if (!d) return null;
  return (
    <Svg width={size} height={size} viewBox={MATERIAL_VIEWBOX} accessibilityElementsHidden>
      <Path d={d} fill={c} />
    </Svg>
  );
}

/** 这个语义是否已经有自家路径（没有就说明回退 Material）。 */
export function hasOwnIcon(name: IconName): boolean {
  return Boolean(customPaintFor(name));
}
