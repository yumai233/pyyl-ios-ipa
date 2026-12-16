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
  /** 徽标（认证作者）的浅色底：与网页 `.au-badge` 同一档。 */
  okSoft: 'rgba(31,122,77,0.12)',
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
  /** Android 触摸波纹（系统反馈的唯一颜色；与 sandDeep 同族，两端观感一致）。 */
  ripple: 'rgba(138,100,80,0.16)',
  /** 全站浮层遮罩唯一色（Sheet / 模态）。 */
  overlay: 'rgba(26,26,26,0.28)',
  /** 图片上的轻遮罩（下载环 / 载入态），保证文字在任何封面上都读得清。 */
  veil: 'rgba(255,248,239,0.88)',
  /** 分享面板里的各 App 品牌色（只用于圆形图标底，不参与页面配色）。 */
  shareWechat: '#07C160',
  shareMoments: '#2BA245',
  shareQq: '#12B7F5',
  shareWeibo: '#E6162D',
} as const;

export type ColorName = keyof typeof colors;

export const radius = {
  /** 小控件 / 徽标 / 进度条 */
  sm: 10,
  /** 输入框 / toast / 次级按钮 */
  md: 14,
  /** 内层面板 / 行卡片（与主卡片同一档，避免同页 20/22 两种圆角） */
  lg: 22,
  /** 大面板 / 底部抽屉 */
  xl: 28,
  /** 市场/作品卡片（= lg，保留语义名） */
  card: 22,
  /** 封面缩略图 */
  thumb: 16,
  /** 胶囊 / 正圆 */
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
