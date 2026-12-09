/* ============================================================
   R02 · 组件注册表（组件箱的唯一数据源）
   ------------------------------------------------------------
   为什么必须有这张表：R02 §2.5 的原话是"R09 的组件箱面板直接遍历它渲染 —— 不要每加一个组件就去改 UI 代码"。
   所以这张表是**面板 / 检查器 / 渲染分派 / 服务端**共同读的那一份；
   任何一处自己写"有哪些组件"，就是本仓出事最多的那个形状（两份名单）。

   三条防漂移纪律（都由 test/fx750 钉住，不靠自觉）：
     ① `type` 必须与 R01 的 `DESIGN_COMPONENT_TYPES` **一一对应**（枚举 ⇄ 默认表 ⇄ 本表 ⇄ FORMAT.md 四处一致）；
     ② `category` 只能取**已有分类表** `AddMenu.mjs` 的 `ED_ADD_CATS` 里的 id —— 不另发明一套分类；
     ③ `capabilities` 的键名只能取上游 `EditorLayerCapabilities` 的那套词
        （`CorosLink-0.1.68/src/watchfaces/watchfaceEditorModel.ts:69-86`）—— 不给同一个概念起第二个名字。

   ⚠ 同构模块：零 Node 依赖、不碰 DOM；浏览器引用写根绝对 `/editor-core/DesignComponents.mjs`。
   ============================================================ */
import { ED_ADD_CATS } from "./AddMenu.mjs";
import { DESIGN_COMPONENT_TYPES, DESIGN_MASTER } from "./DesignSchema.mjs";
import {
  DESIGN_ARTWORK_MAX_EDGE,
  DESIGN_METRICS,
  DESIGN_TYPE_DEFAULTS,
} from "./DesignComponentDefaults.mjs";

/** 上游 `EditorLayerCapabilities` 的字段（前四个在上游是必填，后六个可选）—— 我们照抄词表，不改名。 */
export const DESIGN_CAPABILITY_KEYS = [
  "position", "color", "scale", "font",
  "resize", "rotate", "crop", "skew", "opacity", "grouping", "effects", "stroke",
];

/** 谁画（R02 §2.2）。只有两个值，判定不清的组件**不进组件箱**。 */
export const DESIGN_RENDER_MODES = ["firmware", "baked"];

/**
 * 组件箱分类的合法取值。
 * 前八个 = **既有分类表** `AddMenu.mjs` 的 `ED_ADD_CATS`（去掉 "all"）—— 沿用不另发明。
 * 后两个是**本 IR 的显式扩展**，各自都有理由，且只在这里声明一次：
 *   · `design` 上游的 Add 菜单只放"手表数据项"，没有"文字/形状/图片"这一组
 *     （那三样在上游是画布上的美术件，见 doc :202-203），可我们的组件箱必须有；
 *   · `dynamic` 给 `number` —— 它的分类随 `binding.metric` 变（见 `METRIC_CATEGORY`），
 *     注册表里不许写死一个错分类。
 */
export const DESIGN_CATEGORY_EXTENSIONS = [
  { id: "design", label: "设计元素", why: "上游 Add 菜单没有这一组：文字/形状/图片是美术件不是数据项（doc :202-203）" },
  { id: "dynamic", label: "随指标决定", why: "number 的分类由 binding.metric 决定，注册表不能写死" },
];

export const DESIGN_CATEGORIES = [
  ...ED_ADD_CATS.map(([id]) => id).filter((id) => id !== "all"),
  ...DESIGN_CATEGORY_EXTENSIONS.map((e) => e.id),
];

/** 面板用的 (id → 中文) 表：既有分类表的标签 + 我们的两个扩展。R09 只读这张。 */
export function componentCategoryLabels() {
  const map = {};
  for (const [id, label] of ED_ADD_CATS) if (id !== "all") map[id] = label;
  for (const e of DESIGN_CATEGORY_EXTENSIONS) map[e.id] = e.label;
  return map;
}

/**
 * FX-1234：能不能整块旋转，只认注册表里的 `capabilities.rotate`。
 * 固件组件（time/number/heartRate/date/battery/progress）是逐帧贴字模，整块旋转在表上不成立；
 * **不要再写第二份类型清单**（UI / 渲染 / 图层 / 编译都从这里读）。
 */
/* P43：Inspector 的「文字类」控件集合（time/date/live data/selectable slot 同一套）。
   selectable slot 在编辑器里有两种形态：`type:"complication"` 或 `type:"number"` + `metric:"complication"`。 */
export const INSPECTOR_TEXT_TYPES = Object.freeze(["time", "number", "heartRate", "date", "text", "battery", "complication"]);
export function isInspectorTextType(type) {
  return INSPECTOR_TEXT_TYPES.includes(String(type || ""));
}

/** 控件 → 真正写入的字段（与 C-LINK 的字段名一致；一个控件一行，别在 UI 里再写第二份）。 */
export const INSPECTOR_FIELDS = Object.freeze({
  font: "style.fontFamily",
  size: "style.fontSize",
  weight: "style.fontWeight",
  style: "style.fontStyle",
  italicAngle: "style.italicAngle",
  tracking: "style.letterSpacing",
  align: "style.align",
  color: "style.color",
  rotation: "rotation",
  stroke: "style.strokeWidth",
  strokeColor: "style.strokeColor",
  shadow: "style.shadowBlur",
  shadowColor: "style.shadowColor",
  opacity: "opacity",
});

/* P44：第二组 Inspector（图片 / 形状 / 文字 / 天气 / 电量 / 模板图 / 动画 / 图表）
   把「每类元素必须有的控件」写成一张表；UI 的 id 由测试对账（缺一个就红）。 */
export const INSPECTOR2_GROUPS = Object.freeze({
  image: ["feImgPick", "feImgLibrary", "feImgCrop", "feImgNative", "feFlipX", "feFlipY", "feSkewX", "feSkewY", "feTint", "feTintColor", "feTransformReset"],
  shape: ["feShapeKind", "feShapeHollow", "feShapeRadius", "feShapeFillOpacity", "feShapeFill", "feShapeGradientOn", "feShapeStrokeColor", "feShapeStrokeWidth"],
  text: ["feContent", "feFont", "feFontUpload", "feSize", "feItalic", "feWeight", "feAlign", "feColor"],
  weather: ["feWeatherIcon", "feWeatherTint", "feWeatherImport", "feWeatherNightImport", "feWeatherReset"],
  battery: ["feBatteryImport", "feBatteryFromLibrary", "feBatteryOne", "feBatterySizingScale", "feBatteryNumberSize"],
  animation: ["feAnimStrip", "feAnimX", "feAnimY", "feAnimDelay", "feAnimAllDelay", "feAnimReplace", "feAnimAddMore", "feAnimMip", "feAnimDelete"],
  chart: ["feChartPage", "feChartBarsOnly", "feChartNoData", "feChartSun"],
  templateImage: ["feImgPick", "feImgCrop"],
});

export function supportsRotation(type) {
  const spec = COMPONENTS.find((item) => item.type === String(type));
  return spec?.capabilities?.rotate === true;
}

/**
 * FX-1277：能不能在画布上拖斜切手柄 —— 只认烘焙类（`renderMode === "baked"`）里
 * 真的会做 skew 的类型。渲染器（DesignRenderPainters）对 baked 的 text/image/shape
 * 都实现了 `style.skewX/skewY`，固件类逐帧贴字模没有 skew 键。
 * 与 `supportsRotation` 同文件同口径 —— 面板/手柄/渲染不要再各写一份清单。
 */
export function supportsSkew(type) {
  const spec = COMPONENTS.find((item) => item.type === String(type));
  if (!spec || spec.renderMode !== "baked") return false;
  return ["text", "image", "shape"].includes(spec.type);
}

const TEXT_CAPS = { position: true, color: true, scale: true, font: true, opacity: true };

/**
 * 注册表。**顺序即组件箱默认顺序**（R09 不许再排一次）。
 * `inV1: false` = 已登记（校验器认得、服务端能读），但 v1 组件箱不放出来 ——
 * R02 §3 明令 v1 只做"点名的四个 + 通用数字"，`battery` / `progress` 证据充分但留到 v2 露面。
 */
export const COMPONENTS = [
  {
    type: "time", label: "时间", icon: "schedule", category: "time",
    renderMode: "firmware", capabilities: TEXT_CAPS, inV1: true,
    /* 上游形状是 hours/minutes/seconds × 每位 high/low 两槽（watchfaceStudio.ts:4544-4569），
       整块 HH:MM 是固件 autoTime（:4728-4735）；12/24 不是层属性，只有 AM/PM 精灵（doc :407-408）。 */
    evidence: "CorosLink-0.1.68/src/watchfaces/watchfaceStudio.ts:4544-4569, 4728-4735; docs/watch-face-studio.md:405-408",
    notes: "固件按 config 坐标 + 位图字库自己画，数值是活的",
  },
  {
    /* FX-1288：指针时钟。上游用 `time_hour_icon` / `time_minute_icon` / `time_second_icon`
       + `time_center_pos`，固件把每张 PNG 绕**图片中心**旋转（watchfaceAiChat.ts 的契约原话：
       "Firmware rotates each PNG around its center: draw it pointing at 12, pivot at the canvas center"）。
       我们本机抓到的官方包里已有 70/68/101 组真实手部 PNG 与 344 处 time_center_pos。 */
    type: "analog", label: "指针时钟", icon: "schedule", category: "time",
    renderMode: "firmware",
    capabilities: { position: true, scale: true, color: true, opacity: true, rotate: false },
    inV1: true,
    evidence: "CorosLink-0.1.68/electron/watchfaceAiChat.ts（analog hand 契约）; electron/watchfaceCompiler/fields.ts (time_hour_icon 0x300); 本机 443 个官方表盘：time_hour_icon 70 / minute 68 / second 101 / time_center_pos 344",
    notes: "固件按 time_center_pos 旋转三根 PNG；AOD 只给时/分针；手部图随包发（hands/<id>-*.png）",
  },
  {
    type: "number", label: "数字", icon: "pin", category: "dynamic",
    renderMode: "firmware", capabilities: TEXT_CAPS, inV1: true,
    /* 固定指标 7 项 watchfaceStudio.ts:4614-4692；可选槽 11 项 :4571-4582。
       `date_year` 是独立 native 层（doc :431），所以"年份"走 number 而不是 date.part。 */
    evidence: "CorosLink-0.1.68/src/watchfaces/watchfaceStudio.ts:4571-4582, 4614-4692; docs/watch-face-studio.md:431",
    notes: "通用数值：具体含义由 binding.metric 决定；单位在上游是**另一个精灵**（unit icon）",
  },
  {
    type: "heartRate", label: "心率", icon: "monitor_heart", category: "health",
    renderMode: "firmware", capabilities: TEXT_CAPS, inV1: true,
    evidence: "CorosLink-0.1.68/src/watchfaces/watchfaceStudio.ts:5111-5159（sampleValue 96）; docs/watch-face-studio.md:470-477",
    /* 上游样例值是 96，我们默认给 72（更常见的静息心率）；固件键拼写是 `heartreate_level_rect`（:4630）—— R12 必须照抄。 */
    notes: "上游默认样例 96；我们取 72。固件键拼写少一个 t，是历史事实不是笔误",
  },
  {
    type: "date", label: "日期", icon: "calendar_month", category: "calendar",
    renderMode: "firmware", capabilities: TEXT_CAPS, inV1: true,
    /* 部件只有 weekday / month / day（watchfaceStudio.ts:4190-4212）；
       数字 vs 文字在上游是 `monthFormat: "digits"|"labels"`（:4119）且**日永远是数字**（doc :423-425）。 */
    evidence: "CorosLink-0.1.68/src/watchfaces/watchfaceStudio.ts:4119, 4190-4212; docs/watch-face-studio.md:423-434",
    notes: "星期索引 Monday=0（watchfaceSpritePreview.ts:16-17）；翻译按手表语言（doc :426-428）",
  },
  {
    type: "text", label: "文字", icon: "format_size", category: "design",
    renderMode: "baked", capabilities: { ...TEXT_CAPS, resize: true, rotate: true, stroke: true }, inV1: true,
    evidence: "CorosLink-0.1.68/docs/watch-face-studio.md:202-203（Text and shapes are baked into the face's artwork: they don't change on the watch）",
    notes: "烘焙 = 表上不变；改内容必须重新导出整张背景",
  },
  {
    type: "image", label: "图片", icon: "image", category: "design",
    renderMode: "baked", capabilities: { position: true, scale: true, resize: true, rotate: true, crop: false, opacity: true }, inV1: true,
    evidence: "CorosLink-0.1.68/src/watchfaces/watchfaceStudio.ts:3838 MAX_ARTWORK_DIMENSION=1400; :3841-3845 downscaleArtwork",
    maxEdge: DESIGN_ARTWORK_MAX_EDGE,
    notes: "引用键必须叫 imageId（R01 FORMAT §4.7 按这个键名查资源存在性）",
  },
  {
    type: "shape", label: "形状", icon: "crop_square", category: "design",
    renderMode: "baked", capabilities: { position: true, scale: true, resize: true, rotate: true, color: true, opacity: true, stroke: true }, inV1: true,
    evidence: "CorosLink-0.1.68/docs/watch-face-studio.md:202-203",
    notes: "rect / ellipse / line；渐变与描边精度属 R15 外观增强",
  },
  {
    type: "battery", label: "电量", icon: "battery_full", category: "device",
    renderMode: "firmware", capabilities: TEXT_CAPS, inV1: false,
    evidence: "CorosLink-0.1.68/src/watchfaces/watchfaceDefaultIndicators.ts:76-135; docs/watch-face-studio.md:446-449",
    notes: "12 帧图标；**百分比数字是另一件**（battery_level_rect/font）⇒ showPercent 为真时 R12 要生成两个元素",
  },
  {
    type: "progress", label: "目标进度", icon: "donut_large", category: "training",
    renderMode: "firmware", capabilities: { position: true, scale: true, color: true, stroke: true }, inV1: false,
    evidence: "CorosLink-0.1.68/docs/watch-face-studio.md:536-540（arc 与 bar 都在；目标只有 exercise / calorie）",
    notes: "arc 有 startDeg/endDeg/thickness/drawRemaining；bar 有边与 fillDirection；`percent` 只是预览采样",
  },
  {
    /* FX-1520m：固件状态图标（蓝牙 / 勿扰）。官方键是 `*_icon_pos` + `*_icon` / `*_off_icon`，
       两帧原图由固件按状态贴；我们只存两张 PNG + 位置（不画进背景）。 */
    type: "stateIcon", label: "状态图标", icon: "bluetooth", category: "device",
    renderMode: "firmware", capabilities: { position: true, scale: true, opacity: true }, inV1: false,
    evidence: "CorosLink-0.1.68/electron/watchfaceCompiler/fields.ts（bluetooth_icon 0x2e / bluetooth_off_icon 0x32 / battery 0x5e…）；真实归档 400 份：bluetooth 129 / no_disturb 125",
    notes: "kind: bluetooth | no_disturb；`binding.frames.on/off` 是两张 PNG（本机素材）；`binding.state` 只影响预览",
  },
];

export const COMPONENT_BY_TYPE = COMPONENTS.reduce((acc, c) => { acc[c.type] = c; return acc; }, {});

/** v1 组件箱真正放出来的条目（R09 只遍历这个，别自己筛）。 */
export function v1Components() { return COMPONENTS.filter((c) => c.inV1 === true); }

/** 点名的四类必须在 v1 里（R02 §2.1"需求方点名"）—— 也是 R09 的默认排序锚点。 */
export const DESIGN_MUST_HAVE_V1 = ["time", "number", "heartRate", "date"];

/**
 * `number` 的分类按 metric 落到**已有分类表**里（上游把指标分在 固定/可选 两组、
 * 分类词表沿用我们仓既有的 `ED_ADD_CATS`）—— 这样组件箱分组只有一份事实。
 */
export const METRIC_CATEGORY = {
  battery: "device", heartRate: "health", steps: "training", calories: "training",
  exercise: "training", elevation: "training", floors: "training", temperature: "weather",
  barometer: "weather", sunrise: "astronomy", sunset: "astronomy", date_year: "calendar",
};

/** 某条组件在组件箱里该归哪一类（`dynamic` 的 number 按 metric 决定）。 */
export function categoryOf(component, fallback = "time") {
  const entry = COMPONENT_BY_TYPE[component?.type];
  if (!entry) return fallback;
  if (entry.category !== "dynamic") return entry.category;
  const metric = component?.binding?.metric;
  return METRIC_CATEGORY[metric] || fallback;
}

/**
 * 铸一个组件（**客户端铸 id，服务端只读**，见 FORMAT §4.8）。
 * 编号 = **同类型现有最大编号 + 1**（不是"找第一个空号"）：
 * 中间挖洞不回收 ⇒ `删掉 c_time_1`（2、3 还在）之后新建拿到 4，不是 1。
 * ⚠ 已知边界：**只删到剩最大号那一个**时（[1,2] 删 2 ⇒ 新建又是 2），单看当前 design 无法知道 2 用过 ——
 *   要真正永不复用，调用方（R07 的撤销栈 / 回收站）必须把**含已删除组件的 id 列表**一起传进 `existing`。
 *   服务端一侧的兜底纪律：素材缓存的键必须带内容哈希，不许只用 `(designId, componentId)`
 *   （理由与"为什么编号不回收"是同一件事）。
 */
export function createComponent({ type, existing = [], name, z, box, binding, style }) {
  const def = DESIGN_TYPE_DEFAULTS[type];
  if (!COMPONENT_BY_TYPE[type] || !def) return null;
  let n = 0;
  for (const c of existing) {
    if (!c || c.type !== type) continue;
    const m = /^c_[A-Za-z0-9._-]+_(\d+)$/.exec(String(c.id || ""));
    if (m) n = Math.max(n, Number(m[1]));
  }
  const maxZ = existing.reduce((m, c) => Math.max(m, Number.isFinite(c?.z) ? c.z : 0), 0);
  return {
    id: `c_${type}_${n + 1}`,
    type,
    name: typeof name === "string" ? name : COMPONENT_BY_TYPE[type].label,
    box: { ...(box || def.box) },
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    z: Number.isFinite(z) ? z : (existing.length ? maxZ + 1 : 0),
    binding: { ...def.binding, ...(binding || {}) },
    style: { ...def.style, ...(style || {}) },
  };
}

/** 母版尺寸（渲染与 R04 的包围盒对照都要用；不放第二份常量）。 */
export const DESIGN_CANVAS_MASTER = DESIGN_MASTER;

/** 已知 metric 列表从这里出，别在 UI 里再抄一份（R08 检查器的下拉选项也用它）。 */
export function knownMetrics() { return [...DESIGN_METRICS]; }
