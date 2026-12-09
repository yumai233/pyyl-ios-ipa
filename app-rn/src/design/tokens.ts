/**
 * tokens.ts —— 唯一颜色/尺寸真源。
 * 逐字对照 src/web/styles/user-tokens.css 的 IVORY PACE 默认档（APK-UI-CONTRACT §4.1）。
 * 业务代码里不许出现 `#` 开头的一次性颜色，只能从这里取。
 */
export const colors = {
  bg: '#FFF8EF',
  bg2: '#F7EBDD',
  panel: '#FFFFFF',
  panel2: '#F3E7D8',
  panel3: '#EBD5C2',
  text: '#171311',
  muted: '#7A6B60',
  muted2: '#8B7F77',
  accent: '#FF5A1F',
  accent2: '#FF8A4D',
  accentSoft: 'rgba(255,90,31,0.10)',
  /** 底栏选中胶囊 / 需要比 accentSoft 更明显一档的浅橙底 */
  accentPill: 'rgba(255,90,31,0.16)',
  /** 动态 logo 流光的高光端（与网页 `#fdc711` 同一档）。 */
  brandGold: '#FDC711',
  onAccent: '#FFFFFF',
  ok: '#1F7A4D',
  warn: '#8A5A00',
  err: '#B3261E',
  heroRing: '#EFE6D6',
  line: '#EADFD2',
  line2: 'rgba(138,100,80,0.18)',
  /* Caramel Drawer：表面 / 文字 / 光晕（DESIGN.md） */
  canvas: '#FFF8EF',
  surface: '#FFFFFF',
  sand: '#F3E7D8',
  sandDeep: '#EBD5C2',
  cocoa: '#8A6450',
  cocoaDeep: '#6F4E3D',
  caramel: '#C9844F',
  ink: '#171311',
  secondary: '#8B7F77',
  tertiary: '#BDB2A9',
  glow: '#E8B79A',
} as const;

export type ColorName = keyof typeof colors;

export const radius = {
  sm: 10,
  md: 14,
  lg: 20,
  xl: 28,
  card: 22,
  thumb: 16,
  pill: 999,
} as const;

export const space = {
  xs: 4,
  s: 8,
  m: 12,
  l: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
  /** 页面左右留白（与网页 20px 一致）。 */
  screenPadding: 20,
} as const;

export const fontSize = {
  title: 28,
  headline: 22,
  body: 17,
  secondary: 15,
  caption: 13,
  label: 11,
} as const;

export const shadow = {
  sm: {
    shadowColor: '#000000',
    shadowOpacity: 0.05,
    shadowRadius: 2,
    shadowOffset: { width: 0, height: 1 },
    elevation: 1,
  },
  /* Caramel Drawer：卡片不是灰影，是被桃色光「从里面照亮」。 */
  card: {
    shadowColor: '#E8B79A',
    shadowOpacity: 0.38,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 5 },
    elevation: 3,
  },
  float: {
    shadowColor: '#000000',
    shadowOpacity: 0.06,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 8 },
    elevation: 6,
  },
} as const;

/** 兼容旧入口；唯一动效真源是 `design/motion.ts`（值与网页 user-page.css 对齐）。 */
export const dur = {
  fast: 120,
  normal: 180,
  accent: 260,
  transition: 380,
} as const;

export const springConfig = {
  damping: 18,
  stiffness: 180,
  mass: 0.9,
} as const;

export const layout = {
  tabBarHeight: 56,
  screenPadding: 20,
  cardGap: 16,
} as const;

/** 设计稿画布尺寸（与网页表盘编辑 466×466 一致）。 */
export const CANVAS_SIZE = 466;
