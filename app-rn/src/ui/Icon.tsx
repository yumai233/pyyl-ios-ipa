import React from 'react';
import {SvgXml} from 'react-native-svg';
import {colors, type ColorName} from '../design/tokens';
import {APP_ICON_MAP, TABLER_ICONS, TABLER_VERSION} from './tabler-icons';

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
  | 'dots'
  | 'maximize';

type Props = {
  name: IconName;
  size?: number;
  color?: ColorName | string;
  /** 描边粗细（Tabler 线框，默认 1.75；选中/激活可略粗）。 */
  strokeWidth?: number;
  /** 选中 / 激活态：只加粗描边，不换成填充（保持同一套线框语言）。 */
  filled?: boolean;
};

/**
 * App 唯一静态图标组件 —— Tabler Icons（MIT），与网页同一套。
 *
 * 数据来自 `tabler-icons.ts`（由 tools/build-tabler-icons.mjs 从 Tabler 官方
 * v3.58.0 outline SVG 生成）。语义名到 Tabler 的映射在 `APP_ICON_MAP`，
 * 业务页面只写这里的 IconName，不写原始 SVG。
 *
 * 「图标之间形变」仍走 `MorphIcon`（独立动画组件，不参与本图标系统的语义映射）。
 */
/* 2026-12-16（FX-2329）：图标都是纯静态 SVG，memo 后父级（tab 栏 / 列表行）重渲时
   不再重复构建 SvgXml 子树，切 tab 与列表滚动少一层 JS 协调开销。 */
export const Icon = React.memo(function Icon({name, size = 24, color = 'text', filled = false, strokeWidth}: Props) {
  const c = color in colors ? colors[color as ColorName] : color;
  const tabler = APP_ICON_MAP[name];
  const body = tabler ? TABLER_ICONS[tabler] : undefined;
  if (!body) {
    if (__DEV__) console.error(`[Icon] 未映射的图标：${name}（Tabler ${TABLER_VERSION}）`);
    return <SvgXml xml={wrap('<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 4 2c-.8.6-1.5 1.2-1.5 2.5"/><path d="M12 17.5v.01"/>', size, c, 1.75)} width={size} height={size} />;
  }
  const weight = strokeWidth ?? (filled ? 2.2 : 1.75);
  /* 选中 / 收藏：Tabler 是线框，但「实心」本身承载语义（收藏星/心），
     这里给闭合轮廓补 fill —— 只有显式 filled=true 的调用点会走到。 */
  return <SvgXml xml={wrap(body, size, c, weight, filled ? c : 'none')} width={size} height={size} />;
});
Icon.displayName = 'AppIcon';

function wrap(body: string, size: number, color: string, weight: number, fill: string = 'none'): string {
  const stroke = String(color).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const fillAttr = String(fill).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="${fillAttr}" stroke="${stroke}" stroke-width="${weight}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
}

/** 兼容旧调用：现在所有 IconName 都有 Tabler 映射。 */
export function hasOwnIcon(name: IconName): boolean {
  return Boolean(APP_ICON_MAP[name]);
}
