/**
 * types.ts —— 领域模型（唯一真源：docs/NIGHT-RUN-PROMPTS.md PROMPT 02）。
 * 统计字段全部可选：未来后台迁移的接口位，允许现在没有值，但类型与展示位必须存在。
 */

export type DesignModel = {
  id: string;
  targetId: string;
  label: string;
  width: number;
  height: number;
  installable?: boolean;
  /** MIP 机型没有息屏。UNKNOWN 时按 true 处理并在 UI 标注待确认。 */
  hasAod?: boolean;
};

/** FX-2303：C-LINK 同形「一作品多包」——每个包声明它覆盖的机型（每机型只归一个包）。 */
export type DesignPackageInfo = {
  id: string;
  name?: string;
  format?: string;
  bytes?: number;
  sha256?: string;
  sourceResolution?: string;
  models?: {targetId: string; label?: string; modelCode?: string; firmwareType?: string; resolution?: string}[];
  createdAt?: string;
};

export type DesignStats = {
  users?: number;
  likes?: number;
  downloads?: number;
  installs?: number;
};

export type Design = {
  id: string;
  key?: string;
  name: string;
  author?: string;
  authorSlug?: string;
  authorSlugs?: string[];
  authors?: {name: string; slug?: string; avatarUrl?: string; verified?: boolean}[];
  authorVerified?: boolean;
  featured?: boolean;
  featuredAt?: string;
  coverUrl?: string;
  animationUrl?: string;
  /** 程序化封面配色（零图片资源）。 */
  palette?: [string, string];
  summary?: string;
  models?: DesignModel[];
  stats?: DesignStats;
  tags?: string[];
  groupIds?: string[];
  createdAt?: string;
  updatedAt?: string;
  listedAt?: string;
  /** 本站作品唯一序号（网页「表盘 · ID」同源；与 COROS 链接 ID 无关）。 */
  numId?: number | string;
  hasPackage?: boolean;
  packageBytes?: number;
  packageSha256?: string;
  /** 服务端安装口径：zip / legacy-bin / none。none ⇒ App 显示「等待适配」。 */
  installMode?: 'zip' | 'legacy-bin' | 'none';
  /** 本地工作台时期迁到云端的表盘：800 目录残缺，转换时须以 466 目录为母版。 */
  migratedFromLocal?: boolean;
  /** FX-2331：来自网页编辑器的老架构表盘 ⇒ 详情页显示老架构提示（联络站长抖音）。 */
  legacyArch?: boolean;
  /** 新后台的 BIN 表盘：按机型提供成品 BIN，不走设计包。 */
  binTargets?: string[];
  /** FX-2303：公开目录返回的设计包列表（按机型映射；App 下载时带 model 选包）。 */
  packages?: DesignPackageInfo[];
  hasPackages?: boolean;
};

export type DesignPackage = {
  designId: string;
  filePath: string;
  bytes: number;
  sha256: string;
};

export type MarketGroup = {
  id: string;
  name: string;
  coverUrl?: string;
  count: number;
  description?: string;
  keys?: string[];
};

/** 编辑器图层（与网页 design.json 同形的最小集合）。 */
export type LayerKind =
  | 'time'
  | 'hours'
  | 'minutes'
  | 'seconds'
  | 'date'
  | 'steps'
  | 'calories'
  | 'weekday'
  | 'heart'
  | 'battery'
  | 'progress'
  | 'slot'
  | 'text'
  | 'shape'
  | 'image'
  | 'bgImage';

export type Layer = {
  id: string;
  kind: LayerKind;
  /** FX-2631：简易编辑器 makeLayer 新建（区别于官方导入图层）——新层默认出随包自定义字库而非源模板内置小字模。 */
  added?: boolean;
  name: string;
  x: number;
  y: number;
  scale: number;
  rotation: number;
  opacity: number;
  visible: boolean;
  /** 锁定后不能拖动 / 删除（网页端的「锁定」）。 */
  locked?: boolean;
  fontSize: number;
  /** FX-2688：用户手动拖过字号（旧草稿迁移启发式收口：手动设成旧默认值也不自动放大）。 */
  fontSizeTouched?: boolean;
  color: string;
  align: 'left' | 'center' | 'right';
  /** 2026-12-15：导入官方稿保留纵向对齐（源 config 的 left|top 等），simple 编译不再全变居中。 */
  alignV?: 'top' | 'center' | 'bottom';
  strokeWidth: number;
  /** 描边颜色（网页 `style.strokeColor`）。 */
  strokeColor?: string;
  /** 字距（网页 `style.letterSpacing`，单位 em，-0.35..0.25）。 */
  letterSpacing?: number;
  /** 阴影 / 发光（网页 `style.shadow*` / `style.glow*`）。 */
  shadowBlur?: number;
  shadowColor?: string;
  shadowAlpha?: number;
  glow?: number;
  glowColor?: string;
  glowAlpha?: number;
  /** 形状：rect / circle + 圆角 + 填充 + 独立描边（网页 `binding.*`）。 */
  shape?: 'rect' | 'circle';
  radius?: number;
  fillColor?: string;
  shapeStrokeWidth?: number;
  shapeStrokeColor?: string;
  /** 自定义字体（网页字体库的 family 名）；只有文字层会被栅格化，动态组件固件仍用内置字体。 */
  fontFamily?: string;
  /** FX-2169：官方字模（数字/星期/月份）——帧已按目标高度归一化，进包时写 assets/fonts/<id>/。
   *  FX-2192：`frames` 是客户端的预览帧（简易编辑器画布直接贴帧；发布仍按 id 取整帧）。 */
  officialFont?: {
    id: string;
    kind: 'digits' | 'week' | 'month' | string;
    name: string;
    w: number;
    h: number;
    frames?: {dataUrl: string; w: number; h: number}[];
    /** 2026-12-15：导入官方字模的蒙版/来源标记（编译时按亮度当 alpha 再染色）。 */
    mask?: boolean;
    source?: string;
    sourceDir?: string;
    recolor?: boolean;
  };
  /** 位图字库的目录 id（发布时由 withFontIds 补齐；这里保存选中的那个）。 */
  fontId?: string;
  /** 字体文件（网页字体库 index.json 的 file 字段，如 open/anton.woff2）。 */
  fontFile?: string;
  fontWeight?: number;
  /** 分组 id（多选成组用）。 */
  group?: string;
  /** 时间层：是否显示秒。 */
  showSeconds?: boolean;
  /** 图片层内容；图片层为空，等真实素材接入（UNKNOWN）。 */
  text?: string;
  /** 2026-12-14：文字内容锁定（冒号这类部件只调样式，不允许改文字）。 */
  textLocked?: boolean;
  /** 图片层的 data URL（本地选图）与稳定 id（编译时作为资源 id）。 */
  imageData?: string;
  imageId?: string;
  /** 图片层：后景图 / 前景图（网页 binding.layer）。 */
  imageLayer?: 'background' | 'foreground';
  /** 图标颜色 / 大小 / 偏移（网页 style.iconColor / iconScale / iconOffsetX / iconOffsetY）。 */
  iconColor?: string;
  iconScale?: number;
  iconOffsetX?: number;
  iconOffsetY?: number;
  /** FX-2672：拆分后的独立图标层（只画图标，不写数字/百分比）。 */
  iconOnly?: boolean;
  /** FX-2672：拆分后的数据层是否还自带图标（新建拆分数据层显式 false；旧稿缺省沿用原口径）。 */
  showIcon?: boolean;
  /** FX-2630：独立数据元素（步数 / 心率 / 卡路里）自选图标 —— 内置/开源字形 id 或官方 PNG dataURL。 */
  iconGlyph?: string;
  iconImage?: string;
  /** FX-2631：自选字形绘制数据（远程开源图标/非内置字形发布时要栅格成 PNG；旧稿没有就按内置字形）。 */
  iconPaint?: {viewBox?: string; paths: Array<Record<string, any>>};
  /** FX-2630：电量层显示口径（从官方源稿 binding 读回；旧稿缺省 = 图标 + 数字都显示）。 */
  batteryShowPercent?: boolean;
  batteryShowIcon?: boolean;
  /** FX-2675（站长：电量图标像网页端一样可选 12 帧 / 一张图自动生成 12 帧）：
   *  独立电量图标层的自定义帧（1 张 = 自动展开成 12 帧；12 张 = 序列帧）。 */
  batteryFrames?: string[];
  /** 文字 / 图标 / 形状渐变（网页 style.gradient / style.iconGradient / binding.gradient）。 */
  textGradient?: {enabled: boolean; from: string; to: string; angle: number};
  iconGradient?: {enabled: boolean; from: string; to: string; angle: number};
  shapeGradient?: {enabled: boolean; from: string; to: string; angle: number};
  /** 倾斜 / 斜体（网页 style.skewX / skewY / italicAngle）。 */
  skewX?: number;
  skewY?: number;
  italicAngle?: number;
  /** 控件槽（网页 binding.controlMetrics / controlPreview / showIcon / controlIcons）。 */
  slotMetrics?: string[];
  slotPreview?: string;
  slotShowIcon?: boolean;
  slotIcons?: Record<string, {icon?: string; color?: string; image?: string; paint?: {viewBox?: string; paths: Array<Record<string, any>>}; size?: number; x?: number; y?: number}>;
  /** 导入稿的控件槽原值（逐项 rect / icon / 颜色）——原样发布时按 Link 的键写回。 */
  slotSource?: {slots?: unknown[]; showIcon?: boolean; box?: {x: number; y: number; w: number; h: number}};
  /** 时间 / 日期格式（网页 binding.timeFormat / dateFormat / showWeekday）。 */
  timeFormat?: '24' | '12';
  /** 12 小时制显示上午/下午图标（网页 binding.showAmPmIcon，固件原生 AM/PM 精灵）。 */
  showAmPmIcon?: boolean;
  timeGrouped?: boolean;
  dateFormat?: string;
  showWeekday?: boolean;
  /** 2026-12-15：官方稿的日期部件（month / day / weekday / monthDay）与语言、格式 ——
     以前所有 date 都当一整段「月日」，月份和日两层叠在一起、星期也掉回系统字体。 */
  datePart?: string;
  monthFormat?: string;
  dateLanguage?: string;
  dateLabelStyle?: string;
  /** 字体来源（网页 style.fontSource）。 */
  fontSource?: 'official' | 'open' | 'upload' | 'template';
  /** FX-2237：颜色/阴影仍是「按壁纸自动对比」生成的（手动改色后置 false，换壁纸不再覆盖）。 */
  autoContrast?: boolean;
  /** 相对画布的比例尺寸（0~1），渲染时乘以画布边长。 */
  w?: number;
  h?: number;
};

export type WatchTarget = {
  id: string;
  label: string;
  width: number;
  height: number;
  mip: boolean;
  /** 编译目标屏宽（watchfaceTargets.previewSize）。 */
  screen?: number;
  /** 固件硬件码（W336 / B19S…），用于从型号串认机型。 */
  hardware?: string;
};

export type EditorDesign = {
  id: string;
  name: string;
  /** 编译目标（底层共享/分辨率组）；用户可见的机型选项另存 modelOptionId，绝不拿 targetId 判断选中态。 */
  targetId: string;
  /** FX-2698：用户界面选中的具体机型选项（稳定 key，例如 PACE 2 与 PACE 3 共用 targetId=pace-3 但仍各自独立选中）。 */
  modelOptionId?: string;
  /**
   * 2026-12-14（Link 对齐）：这份稿从哪来。
   * `import` / `remix` / `gallery` 都不是"你自己做的"——安装自用可以，**不能投稿到社区**。
   * 缺省 = made（历史稿保持原行为）。
   */
  origin?: 'made' | 'import' | 'remix' | 'gallery';
  /** 从别人表盘导入时留下的来源（用于展示与审计；发布权属只看 origin/importMeta）。 */
  importMeta?: Record<string, unknown>;
  /** CLINK-G15：改编血缘（改编自哪款、源 sha、原表盘名）。 */
  remixOf?: {faceKey: string; sourceSha?: string; name?: string} | null;
  /** CLINK-G15：改编时被替换的原部件（{originalId,newId}）。 */
  replacedParts?: {originalId: string; newId: string}[];
  /** CLINK-G15：源包内容 sha（可选）。 */
  sourceSha?: string;
  palette: [string, string];
  layers: Layer[];
  /** 固件 14 行主题色（仅 MIP；`watchface_default_theme_color`）。 */
  watchThemeColor?: number;
  aod: {
    mode: 'follow' | 'custom';
    backgroundColor: string;
    layers: Layer[];
    /** FX-2657：用户确认烧屏风险后自选的息屏壁纸（data URL）；默认不设 = 纯黑。 */
    backgroundImage?: string;
    /** FX-2658：息屏壁纸在画布上拖动/双指缩放（与亮屏壁纸同一套背景几何）。 */
    backgroundZoom?: number;
    backgroundX?: number;
    backgroundY?: number;
    backgroundOverscan?: boolean;
  };
  updatedAt: string;
  /** FX-2237g：这张稿的真实封面（官方导入时保存官方预览；file:// 或 data:）。草稿瀑布流优先用它。 */
  coverUri?: string;
  /** 壁纸照片（data URL）。没有就用 palette 渐变。 */
  backgroundImage?: string;
  /** FX-2322：用户新选的照片带 15% 拖动余量（与第 3 步/打包同一倍率）。 */
  backgroundOverscan?: boolean;
  /** 照片缩放（FX-2628 起无上下限，仅要求 > 0）与归一化偏移（-0.3..0.3），与网页背景调整同一套。 */
  backgroundZoom?: number;
  backgroundX?: number;
  backgroundY?: number;
  /** 背景渐变（与网页 background.gradient 同义）：纯色关闭时用 palette/. */
  backgroundGradient?: {
    enabled: boolean;
    from: string;
    to: string;
    angle: number;
    type: 'linear' | 'radial' | 'mirror';
  };
  /** 来源市场作品（用这个做底稿时记录）。 */
  sourceDesignId?: string;
  /** FX-2721：旧日期/旧字模层迁移前的原稿日期部分备份（可回退；不存无关层）。 */
  legacyDateBackup?: Record<string, unknown>;
};

export type Draft = {
  id: string;
  name: string;
  targetId: string;
  /** 2026-12-28：第 1 步选的具体机型选项名（创作中心草稿卡显示用）。 */
  modelOptionId?: string;
  updatedAt: string;
  design: EditorDesign;
  /** 与网页 draft 同字段：简易模式 / 完整模式。 */
  editorMode?: 'wizard' | 'simple' | 'advanced';
  /** 简易模式停在哪一步（与网页 wizardStep 同名）。 */
  wizardStep?: string;
  /** 05 轮：草稿来源（import/remix/made/gallery），保存/重开保留。 */
  origin?: 'made' | 'import' | 'remix' | 'gallery';
};

export type OutboxItem = {
  id: string;
  kind: 'publish' | 'install';
  label: string;
  status: 'pending' | 'failed' | 'done';
  reason?: string;
  createdAt: string;
  updatedAt?: string;
  attempts?: number;
  /** 失败时留下足够重试的信息（只存本机；不含账号 token / 明文密码）。 */
  payload?: Record<string, unknown>;
};

export type InstalledRecord = {
  designId: string;
  designName: string;
  targetId: string;
  at: string;
  bytes: number;
};
