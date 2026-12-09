/* ============================================================
   officialAssets — 官方素材的「分类 / 角色 / 用途」规则（P20，按行为重写）
   ------------------------------------------------------------
   来源行为：C-LINK 的 officialAssetSets.ts（它自己注明 Rewritten from CorosLink），
   属 P01 §2.2 E 组 ⇒ 不复制表达，只复刻规则。
   范围：本模块只做**纯分类**（页面与 Node 都能用）；「从编译后表盘里切 set」
   （officialFaceSets）需要 BIN 解析，留给 P31/P32。
   ============================================================ */

/** 素材库的分类（键 → 英文标签）。 */
export const OFFICIAL_CATEGORIES = Object.freeze({
  fonts: "Digit fonts",
  battery: "Battery",
  weather: "Weather",
  "sun-moon": "Sun & moon",
  glyphs: "Glyphs & units",
  clock: "Clock",
  status: "Status icons",
  health: "Health",
  training: "Training & data",
  date: "Date",
  charts: "Charts",
  backgrounds: "Backgrounds",
  fish: "Fishing",
  other: "Other",
});

/** 数字字库被源表盘拿来画什么。 */
export const OFFICIAL_FONT_ROLES = Object.freeze({
  time: "Time digits",
  date: "Date digits",
  weather: "Temperature digits",
  complication: "Complication digits",
  battery: "Battery % digits",
  data: "Data-field digits",
});

const LANGUAGES = "english|chinese|germany|spanish|french|japanese|thai|polish|chinese_tw|portugal|italian|korean|russian";

/** 按布局元素 id 分类；顺序即优先级。 */
const ELEMENT_RULES = [
  ["battery", /battery/],
  ["weather", /^weather\./],
  ["sun-moon", /^sunriseset\.|^chart\.(sun|moon)|^control\.sun(rise|set)/],
  ["glyphs", /(^|\.)(colon|negativeSign|percent|unit|minus|degree|separator)$/i],
  ["clock", /^time\./],
  ["status", /^(bluetooth|doNotDisturb|sleepMode|airplane|sedentary)/],
  ["health", /^(stamina|stress|sleepHrv|sleepScore|heartRate|barometer)/],
  ["training", /^(steps|calories|elevation|exercise|weekLoad|todayElevation|weekElevation|(today|week)(Run|Swim|Bike)|control\.)/],
  ["date", /^date\./],
  ["charts", /^chart\./],
  ["backgrounds", /^(background|thumbnail|arcCut)$/],
  ["fish", /^fish\./],
];

/** 按配置键推断用途标签（id / 英文标签）。 */
const KEY_TAGS = [
  [/^weather_dark_icon_dir$/, "night", "Night"],
  [/^weather_icon_dir$/, "day", "Day"],
  [/^weather_temp_font$/, "temperature", "Temperature"],
  [/^weather_(wind|rainfall|humidity|uv|aqi)_icon$/, "conditions", "Conditions"],
  [/^battery_icon_dir$/, "battery-main", "Battery"],
  [/^control_battery_icon_dir$/, "battery-control", "Control battery"],
  [/^battery_level_font$/, "battery-percent", "Battery %"],
  [/^time_hour_(high|low)_font$/, "hours", "Hours"],
  [/^time_minute_(high|low)_font$/, "minutes", "Minutes"],
  [/^time_second_(high|low)_font$/, "seconds", "Seconds"],
  [/^time_(hour|minute|second)_icon$/, "hands", "Hands"],
  [/^am_icon$/, "am", "AM"],
  [/^pm_icon$/, "pm", "PM"],
  [/^colon_icon$/, "colon", "Colon"],
  [/^bluetooth_on_icon$/, "bt-on", "Bluetooth on"],
  [/^bluetooth_off_icon$/, "bt-off", "Bluetooth off"],
  [/^no_disturb_on_icon$/, "dnd-on", "DND on"],
  [/^no_disturb_off_icon$/, "dnd-off", "DND off"],
  [/^sleep_mode_icon$/, "sleep", "Sleep mode"],
  [/^airplane_icon$/, "airplane", "Airplane"],
  [/^sedentary_icon_dir$/, "activity-ring", "Activity ring"],
  [/^background_icon$/, "background", "Background"],
  [/^watchface_thmb_icon$/, "thumbnail", "Thumbnail"],
  [/^sunriseset_sunrise_icon$/, "sunrise", "Sunrise"],
  [/^sunriseset_sunset_icon$/, "sunset", "Sunset"],
  [new RegExp(`^(${LANGUAGES})_date_week_font$`), "weekday", "Weekday"],
  [new RegExp(`^(${LANGUAGES})_date_month_font$`), "month", "Month"],
  [new RegExp(`^(${LANGUAGES})_date_day_font$`), "day-of-month", "Day of month"],
  [/^control_(hr|step|kcal|elevation|floor|exercise|temperature|barometer)_icon$/, "complication-icon", "Complication icon"],
  [/^control_\w+_font$/, "complication-font", "Complication digits"],
];

/** 这组配置键对应的用途标签（同一 id 只出现一次）。 */
export function officialTags(configKeys) {
  const tags = new Map();
  for (const key of configKeys || []) {
    for (const [pattern, id, label] of KEY_TAGS) if (pattern.test(String(key))) tags.set(id, label);
  }
  return [...tags].map(([id, label]) => ({ id, label }));
}

/** 一组素材属于哪个分类：有 `_font` 键就是数字字库，否则按元素 id。 */
export function officialCategory(elementIds, configKeys) {
  if ((configKeys || []).some((key) => /_font$/.test(String(key)))) return "fonts";
  for (const id of elementIds || []) {
    for (const [category, pattern] of ELEMENT_RULES) if (pattern.test(String(id))) return category;
  }
  return "other";
}

/** 数字字库的角色：看它绑定的元素类型。 */
export function officialFontRole(elementIds) {
  const has = (pattern) => (elementIds || []).some((id) => pattern.test(String(id)));
  if (has(/^time\./)) return "time";
  if (has(/^date\./)) return "date";
  if (has(/^weather\./)) return "weather";
  if (has(/^control\./)) return "complication";
  if (has(/^battery\./)) return "battery";
  return "data";
}

/** 模板图片键 → 素材库该停在哪个分类（浏览器打开时用）。 */
export function officialCategoryForConfigKey(configKey) {
  const key = String(configKey || "").toLowerCase();
  if (/weather/.test(key)) return "weather";
  if (/battery/.test(key)) return "battery";
  if (/bluetooth|no_disturb|sleep_mode|airplane|sedentary/.test(key)) return "status";
  if (/^time_|colon|am_icon|pm_icon|_hour_icon|_minute_icon|_second_icon|center_polygon|arc_cut/.test(key)) return "clock";
  if (/background|thmb/.test(key)) return "backgrounds";
  if (/sunrise|sunset|sun_|moon/.test(key)) return "sun-moon";
  if (/negative|percent|unit|dgree|degree/.test(key)) return "glyphs";
  if (/stamina|stress|sleep|baro/.test(key)) return "health";
  if (/chart/.test(key)) return "charts";
  if (/control_|step|kcal|exercise|elev|floor|_hr_|heart/.test(key)) return "training";
  return undefined;
}
