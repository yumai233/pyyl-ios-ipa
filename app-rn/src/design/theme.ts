/**
 * theme.ts —— 把 token 聚成一个对象，组件只 import 这里。
 */
import {colors, dur, fontSize, layout, radius, shadow, space, springConfig, CANVAS_SIZE} from './tokens';
import {type} from './typography';

export const theme = {
  colors,
  radius,
  space,
  fontSize,
  shadow,
  dur,
  spring: springConfig,
  layout,
  type,
  canvas: CANVAS_SIZE,
} as const;

export type Theme = typeof theme;
