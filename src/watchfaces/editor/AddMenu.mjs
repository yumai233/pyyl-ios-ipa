/* AddMenu.mjs — Add 菜单模型（CorosLink WatchfaceAddMenu.tsx 同构，0.1.48 组件顺序一致性）
 *
 * 纯算法模型，无 DOM、无全局 EDITOR 依赖：
 * · 可加项清单（模板合成件 + 原生数据字段 + 图表数据源）
 * · 每项的能力判定（seconds / week / month / day / hands / tempRange / native present）
 * · 分类与组件顺序在所有表盘上一致（官方 categories 顺序：All / Time / Calendar /
 *   Weather / Health / Training / Device / Astronomy / Charts）
 *
 * 浏览器端通过 /editor-core/AddMenu.mjs 导入（server.mjs /editor-core/ 白名单已登记）。
 * 注意：本模块只产出模型；写入 config 键由 EditorPack / 用户端 `/editor` 负责（唯一出口）。
 */
export const ADD_CATEGORY_ORDER = ["Time", "Calendar", "Weather", "Health", "Training", "Device", "Astronomy", "Charts"];
export const ADD_CATEGORY_LABELS = {
  Time: "时间", Calendar: "日历", Weather: "天气", Health: "健康",
  Training: "训练", Device: "设备", Astronomy: "天文", Charts: "图表",
};
/** Add 菜单分类 tab（id → 中文标签），顺序与官方 categories 一致。 */
export const ED_ADD_CATS = [
  ["all", "全部"], ["time", "时间"], ["calendar", "日历"], ["weather", "天气"],
  ["health", "健康"], ["training", "训练"], ["device", "设备"],
  ["astronomy", "天文"], ["charts", "图表"],
];

/* ============================================================
   P41：Add 分类与 C-LINK 对齐（Artwork / Time / Date / Status / Live / Selectable / Charts）
   ------------------------------------------------------------
   只做**投影**：普通条目仍是既有 addPickerGroups() 的 item（key/group），
   这里把 (key, group) 映射到 C-LINK 的七个分类，UI 只据此筛行 —— 不重建菜单数据。
   ============================================================ */
export const CLINK_ADD_GROUPS = Object.freeze([
  ["all", "全部"],
  ["artwork", "Artwork 图案"],
  ["time", "Time 时间"],
  ["date", "Date 日期"],
  ["status", "Status 状态"],
  ["live", "Live 实时数据"],
  ["selectable", "Selectable 可切换"],
  ["charts", "Charts 图表"],
]);

/** 一条 Add 条目属于哪个 C-LINK 分类（item = { key, group }）。 */
export function clinkAddCategoryOf(item = {}) {
  const key = String(item.key || "");
  const group = String(item.group || "");
  if (group === "息屏") return "aod";
  if (key === "chart_page") return "charts";
  if (key.startsWith("status_")) return "status";
  if (key === "complication" || /控件槽|可切换/.test(group)) return "selectable";
  if (group === "设计" || /^(text|image|shape|progress|foreground|aod_foreground)$/.test(key)) return "artwork";
  if (group === "时钟") return "time";
  if (group === "日期") return "date";
  /* 其余（健康/训练/天气/电量/负号/年份等）都是「实时数据」这一类。 */
  return "live";
}

/** 某分类下有哪些条目（给 UI 计数；不含 all）。 */
export function clinkAddCategoryCounts(items = []) {
  const counts = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const id = clinkAddCategoryOf(item);
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  return CLINK_ADD_GROUPS.filter(([id]) => id !== "all").map(([id, label]) => ({ id, label, count: counts.get(id) || 0 }));
}

/** 按分类过滤（category="" 或 "all" = 不过滤）。 */
export function filterAddItemsByCategory(items = [], category = "") {
  const wanted = String(category || "");
  if (!wanted || wanted === "all") return Array.isArray(items) ? items.slice() : [];
  return (Array.isArray(items) ? items : []).filter((item) => clinkAddCategoryOf(item) === wanted);
}
/* 日期部件定义与 CorosLink WATCHFACE_DATE_PARTS 同构：缺省使用 english 槽。
   显式中文语言仍由语言表写出，不能把新建星期默认锁成中文。 */
export const DATE_PART_DEFS = {
  week: { key: "week", label: "星期", rectKey: "english_date_week_rect", fontKey: "english_date_week_font" },
  month: { key: "month", label: "月", rectKey: "english_date_month_rect", fontKey: "english_date_month_font" },
  day: { key: "day", label: "日", rectKey: "english_date_day_rect", fontKey: "english_date_day_font" },
};
/* 添加日期部件时同步写入语言键；顺序与 Link 一样以 english 为缺省。 */
export const ADD_LANG_KEYS = ["english", "chinese"];

/* 原生数据目录（CorosLink electron/watchfaceNativeCatalog.ts 同构，键名一致）。
   保持顺序稳定 —— 这是 Add 菜单在每个表盘上渲染顺序的唯一真源。 */
export const NATIVE_FIELDS = [
  { id: "date_year", label: "年份 Year", cat: "calendar", kind: "num", sample: "2026", cfg: "control_number_date_year", digits: 4, note: "独立可放置年份；与月/日不同，存共享 control 容器，导出自动换算坐标" },
  { id: "weather_temp", label: "当前温度 Current weather", cat: "weather", kind: "num", sample: "18", unit: "°" },
  /* V2 10：按冻结参考 watchfaceNativeCatalog.ts 补全最低/最高温（同读一组读数，缺一不可）。 */
  { id: "weather_temp_min", label: "最低温 Minimum temperature", cat: "weather", kind: "num", sample: "12", unit: "°", note: "与最高温同读一组：最低温、分隔、最高温、单位由最低温层定位" },
  { id: "weather_temp_max", label: "最高温 Maximum temperature", cat: "weather", kind: "num", sample: "24", unit: "°", note: "最高温自己的位置会被忽略，跟随最低温层" },
  { id: "weather_wind", label: "风速 Wind speed", cat: "weather", kind: "num", sample: "14" },
  { id: "weather_direction", label: "风向 Wind direction", cat: "weather", kind: "state", sample: "2", stateCount: 8, dirKey: "weather_direction_icon_dir", posKey: "weather_direction_icon_pos" },
  { id: "weather_rainfall", label: "降雨概率 Rain probability", cat: "weather", kind: "num", sample: "35", unit: "%", percentKey: "weather_rainfall_percent_icon" },
  { id: "weather_humidity", label: "湿度 Humidity", cat: "weather", kind: "num", sample: "62", unit: "%", percentKey: "weather_humidity_percent_icon" },
  { id: "weather_uv", label: "紫外线 UV index", cat: "weather", kind: "state", sample: "4", stateCount: 6, dirKey: "weather_uv_level_icon", posKey: "weather_uv_level_pos" },
  { id: "weather_aqi", label: "空气质量 Air quality index", cat: "weather", kind: "state", sample: "32", stateCount: 7, dirKey: "weather_aqi_level_icon", posKey: "weather_aqi_level_pos", note: "0=无数据；US EPA ≤50/≤100/≤150/≤200/≤300/其余；当前 PACE Pro 实测实时 AQI 不可用" },
  { id: "baro", label: "气压 Barometer", cat: "weather", kind: "num", sample: "1013" },
  { id: "week_tl", label: "周训练负荷 Weekly training load", cat: "training", kind: "num", sample: "420", stateKey: "week_tl_level_icon", statePosKey: "week_tl_level_pos", stateCount: 7, note: "7 帧=无数据+6档；档位含义未真机确认" },
  { id: "today_run", label: "今日跑步 Today's run", cat: "training", kind: "num", sample: "12.34", unitKey: "today_run_unit_icon", decimalKey: "today_run_point_icon" },
  { id: "today_bike", label: "今日骑行 Today's cycling", cat: "training", kind: "num", sample: "12.34", unitKey: "today_bike_unit_icon", decimalKey: "today_bike_point_icon" },
  { id: "today_swim", label: "今日游泳 Today's swimming", cat: "training", kind: "num", sample: "1.85", unitKey: "today_swim_unit_icon", decimalKey: "today_swim_point_icon", decimalShown: true },
  { id: "today_elev", label: "今日爬升 Today's elevation", cat: "training", kind: "num", sample: "240", unitKey: "today_elev_unit_icon" },
  { id: "week_run", label: "本周跑步 Weekly running", cat: "training", kind: "num", sample: "12.34", unitKey: "week_run_unit_icon", decimalKey: "week_run_point_icon" },
  { id: "week_bike", label: "本周骑行 Weekly cycling", cat: "training", kind: "num", sample: "12.34", unitKey: "week_bike_unit_icon", decimalKey: "week_bike_point_icon" },
  { id: "week_swim", label: "本周游泳 Weekly swimming", cat: "training", kind: "num", sample: "1.85", unitKey: "week_swim_unit_icon", decimalKey: "week_swim_point_icon", decimalShown: true },
  { id: "week_elev", label: "本周爬升 Weekly elevation", cat: "training", kind: "num", sample: "240", unitKey: "week_elev_unit_icon" },
  { id: "stamina", label: "体能 Stamina", cat: "health", kind: "num", sample: "82", unit: "%", percentKey: "stamina_percent_icon", stateKey: "stamina_level_icon", statePosKey: "stamina_level_pos", stateCount: 11 },
  { id: "stress", label: "压力 Stress", cat: "health", kind: "num", sample: "28", stateKey: "stress_level_icon", statePosKey: "stress_level_icon_pos", stateCount: 5, note: "5 帧=无数据+≤25/≤50/≤75/>75" },
  { id: "sleep_score", label: "睡眠评分 Sleep score", cat: "health", kind: "num", sample: "86" },
  { id: "sleep_hrv_level", label: "睡眠 HRV 状态 Sleep HRV status", cat: "health", kind: "state", sample: "1", stateCount: 8, dirKey: "sleep_hrv_level_icon", posKey: "sleep_hrv_level_pos" },
  { id: "sedentary", label: "久坐提醒 Sedentary reminder", cat: "health", kind: "state", sample: "2", stateCount: 7, dirKey: "sedentary_icon_dir", posKey: "sedentary_icon_pos" },
  { id: "sunriseset", label: "日出/日落 Sunrise / sunset", cat: "astronomy", kind: "solar", sample: "06:24" },
  { id: "chart_sun_angle", label: "太阳角度 Solar angle", cat: "astronomy", kind: "num", sample: "36", unit: "°", percentKey: "chart_dgree_icon" },
  { id: "chart", label: "原生图表 Native chart", cat: "charts", kind: "chart", sample: "28" },
];
/* 图表数据源（CorosLink NATIVE_CHART_SOURCES 同构） */
export const CHART_SOURCES = [
  ["chart_stress", "压力 Stress"], ["chart_stamina", "体能 Stamina"],
  ["chart_step", "步数 Steps"], ["chart_kcal", "热量 Calories"],
  ["chart_elevation", "海拔 Elevation"], ["chart_baro", "气压 Barometer"],
  ["chart_sunrise", "日出/日落"], ["chart_moonrise", "月出/月落"],
  ["chart_moon", "月相"], ["chart_tide", "潮汐"],
  ["chart_sun_angle", "太阳角度"], ["chart_moon_percent", "月照"],
];
export function nativeField(id) { return NATIVE_FIELDS.find((x) => x.id === id); }
export function chartSourceLabel(src) { const hit = CHART_SOURCES.find(([s]) => s === src); return hit ? hit[1] : src; }

/**
 * 能力判定（官方 buildAddedSecondsOverrides / BuildAddedDateOverrides 同构的"能不能加"）。
 * 纯函数：不依赖 EDITOR 全局，由调用方传入当前 config 值表与数字目录可用性。
 * @param {{ values: Map<string,string>, digitFolderAvailable: boolean }} ctx
 */
export function evaluateAddCapabilities({ values, digitFolderAvailable }) {
  const has = (k) => { const v = values.get(k); return v !== undefined && String(v).trim() !== ""; };
  const seconds = !has("time_second_high_pos") && !has("time_second_low_pos") && (has("time_minute_low_font") || has("time_minute_high_font") || has("autoalign_time_font"));
  const week = !has(DATE_PART_DEFS.week.fontKey) && !has(DATE_PART_DEFS.week.rectKey);
  const month = !has(DATE_PART_DEFS.month.fontKey) && !has(DATE_PART_DEFS.month.rectKey);
  const day = !has(DATE_PART_DEFS.day.fontKey) && !has(DATE_PART_DEFS.day.rectKey);
  const hands = !has("time_hour_icon") && !has("time_minute_icon");
  const tempRange = !has("weather_temp_min_rect") && !has("weather_temp_min_font");
  const canDate = Boolean(digitFolderAvailable);
  return { seconds, week, month, day, hands, tempRange, canDate };
}

/** 某原生数据字段是否已存在于当前 config（按状态/图表/太阳/数值分判）。 */
export function nativeKeyPresent({ values, id }) {
  const has = (k) => values.has(k) && String(values.get(k) || "").trim() !== "";
  const d = nativeField(id);
  if (!d) return false;
  if (d.kind === "state") return has(d.posKey) || has(d.dirKey);
  if (d.kind === "chart") return has("chart_pos") || has(`${d.id}_rect`);
  if (d.kind === "solar") return has("sunriseset_hour_rect") || has("sunriseset_font");
  const cfg = d.cfg || d.id;
  return has(`${cfg}_rect`) || has(`${cfg}_font`);
}
