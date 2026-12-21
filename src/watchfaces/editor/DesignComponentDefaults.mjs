/* ============================================================
   R02 · 各组件的默认 binding / style / box（组件箱的数据底座之一）
   ------------------------------------------------------------
   为什么单独一个文件而不是写在注册表里：R01 的 `DesignDefaults.mjs` 已经是"缺字段补什么"的唯一入口，
   而"每种组件默认长什么样"是它的按类型展开。两处各写一份默认值 = 下一轮一定漂。
   所以本文件**被 DesignDefaults.mjs 反向引用**（它 re-export DESIGN_TYPE_DEFAULTS），全局仍只有一份。

   ★每个字段的出处都写在注释里（CorosLink-0.1.68 的 file:line —— 我们仓里同时躺着 0.1.43/0.1.51/0.1.68，
   不带版本号的行号引用等于埋雷）。查不到语义的一律不进默认值，改进 docs/R02-STATUS.md 的"未确认"清单。
   ============================================================ */

/**
 * `time.binding.parts` 的真实形状（`watchfaceStudio.ts:4544-4569` `WATCHFACE_TIME_PARTS`）：
 * 上游是 **hours / minutes / seconds 三个部件 × 每位 high/low 两槽**（键如 `time_hour_high_pos`），
 * 整块 `HH:MM` 是**固件形态** `autoTime`（`watchface_time_format === "1"` + `autoalign_time_rect`，:4728-4735）。
 * ⇒ R02 工单表里写的 `"hourMinute"` 不是上游的部件名，它是固件整块形态的产物 —— 我们 IR 里保留它，
 *   但含义钉死为"交给固件整块绘制"，见 FORMAT.md §4.3.1。
 */
import { PREVIEW_SAMPLES } from "./PreviewSamples.mjs";

import { DEFAULT_DATE_LANGUAGE } from './DateLanguageDefaults.mjs';
export const DESIGN_TIME_PARTS = ["hourMinute", "hours", "minutes", "seconds"];

/**
 * 12/24 **不是层属性**：上游文档里只有"AM/PM 精灵"（doc :407-408
 * "a sprite the watch swaps between AM and PM in 12-hour mode"，键 `am_pm_icon_pos` / `am_icon` / `pm_icon`，
 * 见 `compiledWatchfacePixels.ts:101-106`），而 12/24 本身是**手表设置**。
 * ⇒ binding 里**没有** `hour24`（那是"发明 COROS 不存在的语义"），只有 `showAmPmIcon`。
 */
export const DESIGN_DATE_PARTS = ["weekday", "month", "day"];
/**
 * 数字 / 文字的真实形状（`watchfaceStudio.ts:4119` `monthFormat?: "digits" | "labels"`，
 * doc :423-425 "Show as Number / Words… **The day is always a number**"）。
 * ⇒ 只有**月份**能在 digits/labels 之间切；星期本身就走 labels；**日永远是数字**（工单表里的
 *   `format: "number"|"words"` 对所有部件通用，这一点被证据否掉，见 R02-STATUS 偏差 ①）。
 */
export const DESIGN_MONTH_FORMATS = ["digits", "labels"];

/**
 * `number.binding.metric` 的确证清单（固定 7 项 `watchfaceStudio.ts:4614-4692`；
 * 可选槽 11 项 :4571-4582 与表 :5111-5159）。
 * ⚠ `date_year` 是**独立 native 层**（doc :431 "Year and the Lunar fields are separate calendar layers"、
 *   `nativeData.ts:24` `data.date_year`）⇒ 年份走 `number` + `metric:"date_year"`，不是 `date.part`。
 * ⚠ 固件键拼写有个坑：心率是 `heartreate_level_rect`（:4630，少个 t）—— R12 必须按这个拼，见 STATUS。
 */
export const DESIGN_METRICS = [
  "battery", "heartRate", "steps", "calories", "exercise", "elevation", "temperature",
  "floors", "barometer", "sunrise", "sunset", "date_year",
  /* FX-1232：Link nativeDataCatalog 已给出固件键与样例值（stress_rect/font、stamina_rect/font、
     sleep_score_rect/font、week_tl_rect/font），值由手表自己上报，不依赖我们的 API。 */
  "stress", "stamina", "sleep_score", "week_tl",
  /* FX-1242：nativeDataCatalog 的训练汇总（today/week × run/bike/swim/elev）。 */
  "today_run", "today_bike", "today_swim", "today_elev",
  "week_run", "week_bike", "week_swim", "week_elev",
  /* FX-1243：天气数值（direction 只有 state 图标，不在数字清单）。 */
  "weather_temp", "weather_temp_min", "weather_temp_max", "weather_wind",
  "weather_rainfall", "weather_humidity", "weather_uv", "weather_aqi",
  /* FX-1247：手表状态图标（不是数字；编译走状态键族，预览只画图标）。
     状态切换映射来自 CorosLink 实现 + 官方字段布局，未真机确认。 */
  "status_bluetooth", "status_dnd", "status_sedentary",
  /* FX-1365：sleep_hrv_level（5 帧）/ weather_direction（8 帧）—— 官方归档实测有真实帧。 */
  "status_sleep_hrv", "status_weather_direction",
  /* FX-1250：控件槽（complication）—— 一个槽在手表设置里切换指标。
     具体可选集合见 DESIGN_CONTROL_METRICS；不再单独占一个固定指标。 */
  "complication",
  /* FX-1251：原生图表页（一个组件 = 一页读数）。 */
  "chart_page",
];

/**
 * FX-1240：这四项在固件字段表里**没有** `*_font_color` 键。
 * 模板字模模式下颜色改不了（预览能改、表上不生效）；只有随包字模/官方字模才能把颜色烘进帧。
 * UI 用这一份清单决定是否显示颜色入口；不要在组件代码里再写第二份。
 */
export const DESIGN_METRICS_NO_FONT_COLOR = ["stress", "stamina", "sleep_score", "week_tl"];

/** 状态帧索引映射的确证值（`nativeData.ts:692-698`，注释 :686-691 自证）—— R03/R15 预览要按这个走。 */
export const DESIGN_STATE_RANGES = {  stamina: { frames: 11, rule: "floor(值 / 10)" },
  weather_uv: { frames: 6, rule: "WHO 档：<3→1 <6→2 <8→3 <11→4 其余 5" },
  stress: { frames: 5, rule: "no data / ≤25 / ≤50 / ≤75 / >75" },
  weather_aqi: { frames: 7, rule: "US EPA：≤50→1 … ≤300→5 其余 6（0 = 无数据）" },
  week_tl: { frames: 7, rule: "<1→0，否则 min(6, 1 + floor(值 / 150))（档位含义未确认，只步进预览）" },
};

/**
 * FX-1247：状态图标的样例状态（只用于预览切换；固件按真实手表状态选图）。
 * 语义来自 `watchfaceStatusPairs.ts`（第三方实现）与 `corosBinLayout.ts`（官方字段布局），
 * **未真机确认**；UI 必须如实标注。
 */
export const DESIGN_STATUS_STATES = {
  status_bluetooth: ["on", "off", "airplane"],
  status_dnd: ["on", "off", "sleep"],
  status_sedentary: ["0", "1", "2", "3", "4", "5", "6"],
  /* FX-1365：等级 0–4（5 帧）/ 方向 0–7（8 帧）；语义没有文档，界面只标「等级 N / 方向 N」。 */
  status_sleep_hrv: ["0", "1", "2", "3", "4"],
  status_weather_direction: ["0", "1", "2", "3", "4", "5", "6", "7"],
};

/**
 * FX-1250：控件槽（complication）固件真支持、且我们用「rect + font」就能写的指标。
 * 只列已确证字段：control_<prefix>_rect / _font / _font_color；
 * exercise 是 hour/minute 两段。battery（12 帧图标）、barometer（方向图标）、
 * sunrise/sunset（时段图 + 图标）暂不列入，避免半个实现。
 */
export const DESIGN_CONTROL_METRICS = [
  { id: "heartRate", label: "心率", prefix: "hr", sample: PREVIEW_SAMPLES.heartRate },
  { id: "steps", label: "步数", prefix: "step", sample: PREVIEW_SAMPLES.steps },
  { id: "calories", label: "卡路里", prefix: "kcal", sample: PREVIEW_SAMPLES.calories },
  { id: "floors", label: "爬楼", prefix: "floor", sample: PREVIEW_SAMPLES.floors },
  { id: "elevation", label: "海拔", prefix: "elevation", sample: PREVIEW_SAMPLES.elevation },
  { id: "exercise", label: "运动时长", prefix: "exercise", sample: PREVIEW_SAMPLES.exercise, split: true },
  { id: "temperature", label: "温度（表体传感器）", prefix: "temperature", sample: PREVIEW_SAMPLES.temperature },
  /* FX-1364：官方字段表里确实存在的三组控件槽键。
     电量 = control_battery_level_*；日出/日落 = control_sunrise_* / control_sunset_*（时分拆开）。
     图标只在源模板里有真实 PNG 时写；没有就只出数字/时间并告警，不造占位图。 */
  { id: "battery", label: "电量", prefix: "battery_level", sample: PREVIEW_SAMPLES.battery, iconPrefix: "battery_level" },
  { id: "sunrise", label: "日出时间", prefix: "sunrise", sample: PREVIEW_SAMPLES.sunrise, split: true, splitUnit: "hm", iconPrefix: "sunrise" },
  { id: "sunset", label: "日落时间", prefix: "sunset", sample: PREVIEW_SAMPLES.sunset, split: true, splitUnit: "hm", iconPrefix: "sunset" },
  /* FX-1638（S24）：日期 = control_<lang>_date_{month,day,week}_{rect,font}，
     每种语言 6 键（没有 font_color）。语言/几何/样例都在 ControlDate.mjs，
     这里只登记菜单项；`date:true` 让编译/清理走专门的 6 键分支。 */
  { id: "date", label: "日期", prefix: "date", sample: 0, date: true },
];

/**
 * FX-1251：13 个原生图表读数（CorosLink `NATIVE_CHART_SOURCES`）。
 * 每个读数核对过 `chart_<suffix>_rect/_font/_icon_pos/_icon`；
 * 但页面能否落地还取决于同页其它读数、图表素材与几何证据。
 */
export const DESIGN_CHART_SOURCES = [
  { id: "chart_stress", label: "压力", sample: 28 },
  { id: "chart_stamina", label: "体能", sample: 82 },
  { id: "chart_heart_rate", label: "心率", sample: 72, blocked: "`chart_heart_rate_*` 不在 fields.mjs；COROS 自带编译器会丢弃（CorosLink-only 键）" },
  { id: "chart_step", label: "步数", sample: 8200 },
  { id: "chart_kcal", label: "卡路里", sample: 420 },
  { id: "chart_elevation", label: "海拔", sample: 120 },
  { id: "chart_baro", label: "气压", sample: 1013 },
  { id: "chart_sunrise", label: "日出/日落", sample: "06:12" },
  { id: "chart_moonrise", label: "月出/月落", sample: "18:47" },
  { id: "chart_moon", label: "月相", sample: 7 },
  { id: "chart_tide", label: "潮汐", sample: 2.4 },
  { id: "chart_sun_angle", label: "太阳角度", sample: 36 },
  { id: "chart_moon_percent", label: "月面照明", sample: 62 },
];

/**
 * FX-1251：页面组。一次只做能完整发布的一组；其余写明 BLOCKED 原因。
 * daily-a 是“读数页”（官方也没有图线），只写 rect/font 就能被固件翻到。
 */
/* FX-1267：**数组顺序 = 固件 Back 翻页顺序**（上游 NATIVE_CHART_PAGES 原文顺序：
   barometer → tide → sun → moon → daily-a → daily-b）。UI 与测试都按这个顺序展示/断言，
   不要为了“把可用的排前面”再排一次。 */
export const DESIGN_CHART_PAGES = [
  {
    /* FX-1352：气压 / 潮汐 = 条件可用（本机真实图标 + 合法图层框）。柱状图背景/遮罩只能来自源模板。 */
    id: "barometer", label: "气压页（柱状图）", status: "conditional",
    sources: ["chart_baro"], required: [],
    requires: "baroPage",
    note: "需要 1 张真实图标 PNG（chart_baro_icon）；柱宽/间隔/颜色按恢复包默认写。数据由手机同步，预览是样例。",
    reason: "气压页需要 1 张真实图标（chart_baro_icon）或源模板；没有素材时不可用。",
  },
  {
    id: "tide", label: "潮汐页（柱状图）", status: "conditional",
    sources: ["chart_tide"], required: [],
    requires: "tidePage",
    note: "需要 1 张真实图标 PNG（chart_tide_icon）；潮汐值由手机同步，本机不计算，预览只用样例。",
    reason: "潮汐页需要 1 张真实图标（chart_tide_icon）或源模板；没有素材时不可用。",
  },
  {
    /* FX-1351：太阳页不再永久 BLOCKED —— 有真实素材（4 张 PNG）时可用；
       没有素材但有源模板时仍走 FX-1337 的源模板直通（实验）。
       `status:"conditional"` 的消费者必须同时看 `requires`（见 SunPage.mjs）。 */
    id: "sun", label: "太阳页（日出日落 / 太阳角度）", status: "conditional",
    sources: ["chart_sunrise", "chart_sun_angle"], required: ["chart_sunrise"],
    requires: "sunPage",
    note: "需要 4 张真实 PNG（太阳 / 角度 / 日出 / 日落）；几何按官方恢复包比例映射到图表页图层框，真机翻页与观感未确认。",
    reason: "太阳页需要 4 张真实图标（太阳 / 角度 / 日出 / 日落）；没有素材、也没有源模板时不可用。",
  },
  {
    /* FX-1365：月亮页从永久 BLOCKED 变**条件可用** —— 源模板里存在
       chart_moon_* 全套键与真实帧时按源模板直通（几何/图标/曲线跟随模板）。
       本机官方归档实测：official-0e1fe2e040a0b60a.zip 有完整月相/月升/月落。 */
    id: "moon", label: "月亮页（月出月落 / 月相 / 月面照明）", status: "conditional",
    sources: ["chart_moonrise", "chart_moon", "chart_moon_percent"], required: ["chart_moonrise"],
    requires: "moonPage",
    note: "需要源模板自带 chart_moon_icon / chart_moonrise_* / chart_moon_percent_* 与真实帧；几何/图标/曲线跟随源模板，界面不能改位置。",
    reason: "月亮页需要源模板的 chart_moon_* 全套键与真实帧；没有源模板时不可用。",
  },
  {
    id: "daily-a", label: "每日数据 A（压力 / 体能 / 海拔）", status: "done",
    sources: ["chart_stress", "chart_stamina", "chart_elevation"],
    required: ["chart_stress", "chart_stamina", "chart_elevation"],
    note: "读数页，无图线；只写 chart_*_rect/font。预览是样例数据，发布后由固件翻页。",
  },
  {
    id: "daily-b", label: "每日数据 B（卡路里 / 心率 / 步数）", status: "blocked",
    sources: ["chart_kcal", "chart_heart_rate", "chart_step"],
    required: ["chart_kcal", "chart_heart_rate", "chart_step"],
    reason: "`chart_heart_rate_*` 不在 fields.mjs，COROS 自带编译器会丢弃 ⇒ 这页无法完整发布。",
  },
];

/**
 * `battery` 的真实形状（`watchfaceDefaultIndicators.ts:76-135`）：
 * **12 帧**图标 = `00` 充电、`01` 空、`02–11` = 10%–100%（注释 :77-79 原文），
 * 且 `level = state <= 1 ? 0 : (state-1)/10`（:98）；百分比**文本**是另一件东西
 * （固定指标 `battery` 的 `battery_level_rect` / `battery_level_font`，`watchfaceStudio.ts:4616-4625`）。
 * ⇒ `showPercent:true` 在 R12 侧会**多生成一个数字元素**，不是给图标加开关（STATUS 偏差 ②）。
 */
export const DESIGN_BATTERY_STATES = 12;

/** `progress` 的确证（doc :536-540）：arc 与 bar **都存在**，目标只有 exercise / calorie 两种。 */
export const DESIGN_PROGRESS_KINDS = ["arc", "bar"];
export const DESIGN_PROGRESS_TARGETS = ["calories", "exercise"];

/** 导入素材的长边上限（`watchfaceStudio.ts:3838` `const MAX_ARTWORK_DIMENSION = 1400;`，:3845 downscaleArtwork）。 */
export const DESIGN_ARTWORK_MAX_EDGE = 1400;

/** `shape` 的确证种类（doc :202-203 文字与形状都是烘进素材的；rect/ellipse/line 是 Studio 的形状基元）。 */
/* FX-1500（站长 2026-11-23）：形状全部**烘进背景图**，不写固件键 ⇒ 可以自由扩充。
   一份清单（面板 / 校验器 / 渲染器都读它），不许在别处再抄第二份。 */
export const DESIGN_SHAPE_KINDS = [
  "rect", "capsule", "circle", "ellipse", "line", "dashedLine",
  "triangle", "diamond", "star", "pentagon", "hexagon", "ring",
  "semicircle", "arrow", "cross",
];

/**
 * `image.binding.fit` **当前只确证一种**：整图装进盒子、保持比例、中心对中心
 * （`watchfaceStudio.ts:3519-3523` "Fits a whole image, transparent padding included,
 * into a firmware canvas with its center kept on the canvas center"）。
 * ⇒ `cover` / `fill` 需要**裁切**语义，固件侧没有对应物（精灵按 PNG 宽高原样贴），
 *   列入未确认清单（docs/R02-STATUS.md）；R03 渲染器对别的取值**报警并按 contain 画**，
 *   不静默换语义。要加一种 fit，先拿出上游确证再进这个表。
 */
export const DESIGN_IMAGE_FITS = ["contain"];

/**
 * 每种组件的默认 binding / style / box。
 * `box` 全部是 **800 母版坐标**（铁律 3），默认**居中偏上**——放上去要一眼像个组件。
 */
export const DESIGN_TYPE_DEFAULTS = {
  time: {
    binding: { part: "hourMinute", digits: "paired", showSeconds: false, showAmPmIcon: false },
    /* FX-1321：默认就带一个**真实存在**的字族（原来空串 ⇒ 替补字族量出来的字宽会叠在一起）。
       FX-1924：字号对齐官方模板（416 的 `time_hour_high_font` 字模 92×133，可见墨迹 120 高）
       ⇒ 466 母版可见墨迹应 ≈134；本仓库默认矢量字在 140 号时墨迹 113，按比例换算 166 号。 */
    style: { fontFamily: "", fontSource: "template", fontId: null, fontSize: 166, fontWeight: 700, color: "#FFFFFF", letterSpacing: 0, align: "center" },
    box: { x: 200, y: 300, w: 400, h: 150 },
  },
  /* FX-1288：指针时钟（固件画：三根 PNG 绕 time_center_pos 旋转；AOD 只有时/分）。
     box 只决定**轴心**（box 中心）与命中区；handScale 是相对 466 母版的比例。 */
  analog: {
    binding: { showHour: true, showMinute: true, showSecond: true, handScale: 1, handStyle: "baton" },
    style: { color: "#FFFFFF", secondColor: "#51E0B5", capColor: "#FFFFFF" },
    box: { x: 133, y: 133, w: 200, h: 200 },
  },
  number: {
    binding: { metric: "steps", sampleValue: 8200, showIcon: true, showUnit: false, unit: "" },
    /* FX-1924：对齐 CorosLink 的实时数据默认值（800 母版）：
       `defaultNativeDataStyle` x/y 280,500；`nativePart()` 的 value 96×48、icon 36×48；
       文字字号 = 48 × `NATIVE_TEXT_EM` 0.75 = 36。换算到 466：value 56×28、icon 21×28、字号 21。
       FX-2003（站长 2026-12-05）：21 号在 466 上只有 15px 高、导出后大半是抗锯齿边，
       真机发虚/有噪点 ⇒ 默认字号提到 26、盒子放宽到 104×34（图标 + 4 位数也放得下）。
       已有稿不受影响：只在**新加**数据项时使用这份默认值。 */
    style: { fontFamily: "", fontSource: "template", fontId: null, fontSize: 26, fontWeight: 700, color: "#FFFFFF", letterSpacing: 0, align: "center" },
    box: { x: 300, y: 470, w: 104, h: 34 },
  },
  heartRate: {
    binding: { sampleValue: 72, showIcon: true },
    /* FX-1924：同 `number`（Link 的 value 96×48 + icon 36×48 @800 → 56×28 + 21×28 @466，字号 21）。
       FX-2003：同 `number` —— 默认 26 号、104×34 盒，避免真机小字发虚。 */
    style: { fontFamily: "", fontSource: "template", fontId: null, fontSize: 26, fontWeight: 700, color: "#FF6A2B", letterSpacing: 0, align: "center" },
    box: { x: 300, y: 540, w: 104, h: 34 },
  },
  date: {
    binding: { part: "monthDay", monthFormat: "digits", showWeekday: false, language: DEFAULT_DATE_LANGUAGE },
    /* 官方日期控件 32×37（日）/ 94×46（星期）@416 → 36×41 / 105×52 @466。 */
    style: { fontFamily: "", fontSource: "template", fontId: null, fontSize: 38, fontWeight: 600, color: "#FFFFFF", letterSpacing: 0, align: "center" },
    box: { x: 310, y: 240, w: 110, h: 46 },
  },
  text: {
    binding: { content: "文字" },
    /* Link 背景文字默认 64 @800 → 37 @466。 */
    style: { fontFamily: "", fontSource: "template", fontId: null, fontSize: 37, fontWeight: 600, color: "#FFFFFF", letterSpacing: 0, align: "center" },
    box: { x: 280, y: 640, w: 200, h: 50 },
  },
  image: {
    /* ★键名必须叫 imageId —— R01 校验器是按键名扫资源引用的（ FORMAT §4.7），
       工单表里写的 `assetId` 不会被查到存在性，等于绕开一整条检查。偏差记在 STATUS ③。 */
    binding: { imageId: null, fit: "contain" },
    style: { opacity: 1, rotation: 0 },
    box: { x: 300, y: 340, w: 200, h: 200 },
  },
  shape: {
    binding: { shape: "rect", radius: 0, fillColor: "#FFFFFF", fillOpacity: 1, strokeColor: null, strokeWidth: 0, gradient: null },
    style: {},
    box: { x: 320, y: 320, w: 160, h: 160 },
  },
  /* 下面两种是工单表里"可选，做了更好"的：确证充分，所以进默认表；
     但**不进组件箱**（v1 只做点名的四类 + 通用三类）—— 见 DESIGN_V1_TYPES 与 STATUS。 */
  battery: {
    /* FX-1913（站长 2026-12-03）：「加一块电池右边没有数字，表上也看不到」——
       新加的电量默认**显示百分比**（可视化编辑的最小要求）；不想要可以取消勾选。
       FX-1924：图标 7.5% 屏宽（FX-1661 已与 Link 同口径）+ 官方 `control_battery_level_rect`
       49×37 @416 → 41 高；466 罐版图标 35×18，盒子 80×40、字号 34 容纳“图标+两位数字”。 */
    binding: { percent: 62, showPercent: true, states: DESIGN_BATTERY_STATES },
    style: { color: "#FFFFFF", fontSize: 34 },
    box: { x: 360, y: 180, w: 80, h: 40 },
  },
  progress: {
    binding: { kind: "arc", target: "exercise", percent: 60, startDeg: -90, endDeg: 270, thickness: 10, drawRemaining: true, fillDirection: "bottomUp" },
    style: { color: "#FF6A2B", trackColor: "#333333" },
    box: { x: 280, y: 280, w: 240, h: 240 },
  },
  /* FX-1520m：固件状态图标（蓝牙 / 勿扰）。两帧原图（on/off）由固件按状态贴，
     我们只负责位置与两张图；`binding.state` 只影响预览画哪一帧。 */
  stateIcon: {
    binding: { kind: "bluetooth", state: 0 },
    style: {},
    box: { x: 360, y: 120, w: 40, h: 40 },
  },
};

/** 组件缺 `z` 时的分配步长（新组件叠在最上面，数组顺序破平见 FORMAT §4.6）。 */
export const DESIGN_Z_STEP = 1;

/** FX-1943：数据项（步数 / 心率 / 控件槽）在新增时默认跟随这张表已有的字号。
 *  空稿没有可继承的 → 用类型默认值（Link 21）；导入模板里常见 40/44，新加项不再突然变小。 */
export const DATA_FONT_TYPES = Object.freeze(["number", "heartRate"]);

export function inheritedDataFontSize(components, fallback = 0) {
  const counts = new Map();
  for (const c of Array.isArray(components) ? components : []) {
    if (!c || c.visible === false) continue;
    if (!DATA_FONT_TYPES.includes(String(c.type || ""))) continue;
    const size = Math.round(Number(c.style?.fontSize) || 0);
    if (size < 8 || size > 200) continue;
    counts.set(size, (counts.get(size) || 0) + 1);
  }
  if (!counts.size) return Math.max(0, Math.round(Number(fallback) || 0));
  /* 取出现最多的字号；并列时取更大的那个（模板里 44 的控件槽旁边不要再落一个 40 的小字）。 */
  return [...counts.entries()].sort((a, b) => (b[1] - a[1]) || (b[0] - a[0]))[0][0];
}
