/* ============================================================
   editor-core/labels.mjs — 键 → 中文标签（C-LINK zh-Hans 口径的派生器）
   ------------------------------------------------------------
   事实边界：`_pos` / `_rect` / `_icon` / `_dir` / `_font` / `_color` 是固件语法后缀；
   其余名词来自 `docs/clink-apk-editor-reference-2026-11-27.md` 的官方中文（时钟/日期/
   实时数据/可选槽/天气/电量/状态/图表/常亮…）与固件字段表自带的英文词根。
   派生不出来时**原样显示键名**（不猜含义）。
   ============================================================ */

const LANGUAGES = {
  english: "英文",
  chinese: "中文",
  chinese_tw: "繁体中文",
  germany: "德文",
  spanish: "西班牙文",
  french: "法文",
  japanese: "日文",
  thai: "泰文",
  polish: "波兰文",
  portugal: "葡萄牙文",
  italian: "意大利文",
  korean: "韩文",
  russian: "俄文",
};

const NOUNS = {
  // 时间
  time_hour: "小时",
  time_minute: "分钟",
  time_second: "秒钟",
  time_hour_high: "小时·十位",
  time_hour_low: "小时·个位",
  time_minute_high: "分钟·十位",
  time_minute_low: "分钟·个位",
  time_second_high: "秒钟·十位",
  time_second_low: "秒钟·个位",
  time_center_polygon: "表盘中心",
  time_center: "表盘中心",
  am: "上午标记",
  pm: "下午标记",
  clock: "时钟",
  clock_center: "时钟中心",
  // 日期
  english_date_month: "英文日期·月",
  english_date_day: "英文日期·日",
  english_date_week: "英文日期·星期",
  number_date_year: "年份",
  lunar: "农历",
  // 画布
  background: "背景",
  foreground: "前景",
  watchface: "表盘",
  watchface_default_theme: "表盘默认主题",
  watchface_id: "表盘 ID",
  // 实时数据
  battery_level: "电量数字",
  battery_icon: "电量图标",
  battery: "电量",
  temperature: "气温",
  step: "步数",
  elevation: "海拔",
  kcal: "卡路里",
  exercise: "运动时长",
  hr: "心率",
  floor: "楼层",
  distance: "距离",
  baro: "气压",
  stamina: "体力",
  stress: "压力",
  sleep: "睡眠",
  sleep_score: "睡眠分数",
  sleep_hrv: "睡眠 HRV",
  week_tl: "周训练负荷",
  today_run: "今日跑步",
  today_swim: "今日游泳",
  today_bike: "今日骑行",
  today_elev: "今日爬升",
  week_run: "本周跑步",
  week_swim: "本周游泳",
  week_bike: "本周骑行",
  week_elev: "本周爬升",
  sunriseset: "日出日落",
  sunrise: "日出",
  sunset: "日落",
  fish: "潮汐",
  // 可选槽
  control: "可选槽",
  // 天气
  weather: "天气",
  weather_icon: "天气图标",
  weather_dark_icon: "天气夜间图标",
  weather_temp: "天气温度",
  weather_wind: "风向风速",
  weather_direction: "风向",
  weather_rainfall: "降雨",
  weather_humidity: "湿度",
  weather_uv: "紫外线",
  weather_aqi: "空气质量",
  // 状态
  bluetooth: "蓝牙",
  bluetooth_on: "蓝牙已连",
  bluetooth_off: "蓝牙已断",
  no_disturb: "勿扰",
  no_disturb_on: "勿扰开",
  no_disturb_off: "勿扰关",
  airplane: "飞行模式",
  sleep_mode: "睡眠模式",
  sedentary: "久坐提醒",
  arc_cut: "进度弧",
  colon: "冒号",
  negative_sign: "负号",
  point: "小数点",
  percent: "百分号",
  degree: "度符号",
  dgree: "度符号",
  // 图表
  chart: "图表",
  chart_heart_rate: "心率图表",
  chart_step: "步数图表",
  chart_kcal: "卡路里图表",
  chart_elevation: "海拔图表",
  chart_stamina: "体力图表",
  chart_stress: "压力图表",
  chart_baro: "气压图表",
  chart_tide: "潮汐图表",
  chart_moon: "月相图表",
  chart_moon_percent: "月相百分比",
  chart_moonrise: "月升",
  chart_moonset: "月落",
  chart_sun: "太阳图表",
  chart_sun_angle: "太阳角度",
  chart_sunrise: "日出",
  chart_sunset: "日落",
  chart_bg: "图表背景",
  chart_bar: "柱状图",
  chart_curves: "曲线",
  chart_selected_bar: "选中柱",
  chart_pos: "图表位置",
  chart_rect: "图表区域",
};

const SUFFIXES = [
  ["_icon_pos", "图标位置"],
  ["_icon_dir", "图标帧目录"],
  ["_level_pos", "等级图标位置"],
  ["_level_icon", "等级图标"],
  ["_level_en_icon", "等级图标·英文"],
  ["_level_zh_icon", "等级图标·中文"],
  ["_level_zh_tw_icon", "等级图标·繁体"],
  ["_unit_icon", "单位图标"],
  ["_font_color", "字体颜色"],
  ["_icon_color", "图标颜色"],
  ["_temp_min_rect", "最低温区域"],
  ["_temp_max_rect", "最高温区域"],
  ["_temp_min_font", "最低温字库"],
  ["_temp_max_font", "最高温字库"],
  ["_min_rect", "最小区域"],
  ["_max_rect", "最大区域"],
  ["_pos", "位置"],
  ["_rect", "区域"],
  ["_font", "字库"],
  ["_icon", "图标"],
  ["_dir", "帧目录"],
  ["_color", "颜色"],
  ["_width", "宽度"],
  ["_height", "高度"],
  ["_interval", "间隔"],
  ["_delays_ms", "帧延迟（毫秒）"],
  ["_enabled", "开关"],
];

const WORDS = {
  month: "月", day: "日", week: "星期", hour: "时", minute: "分", second: "秒",
  high: "十位", low: "个位", left: "左", right: "右", top: "上", bottom: "下",
  center: "中心", width: "宽度", height: "高度", color: "颜色", font: "字库",
  icon: "图标", rect: "区域", pos: "位置", dir: "帧目录", level: "等级",
  unit: "单位", percent: "百分比", value: "数值", text: "文字", label: "标签",
  name: "名称", enabled: "开关", count: "数量", speed: "速度", index: "序号",
  min: "最小", max: "最大", count_unit: "计数单位",
};

function prettify(key) {
  return key
    .split("_")
    .map((part) => WORDS[part] ?? part)
    .join(" ");
}

/** zone → 面板标题（C-LINK 手机版信息架构的顺序与叫法）。 */
export const ZONE_TITLES = {
  time: "时间",
  date: "日期",
  live: "实时数据",
  control: "可选数据槽",
  weather: "天气",
  battery: "电量",
  status: "状态",
  chart: "图表",
  anim: "动画",
  canvas: "画布 / 背景",
  misc: "其它",
};

export const ZONE_SUBTITLES = {
  time: "时钟样式、时分秒、指针、冒号",
  date: "年月日 / 星期 / 13 种语言 / 农历",
  live: "原生字段：心率、步数、卡路里、海拔…",
  control: "可选数据槽：图标、位置、空白键清理",
  weather: "41 态日/夜、温度、风、湿度、UV、AQI",
  battery: "12 帧电量、图标大小与数字大小分开",
  status: "蓝牙 / 勿扰 / 飞行 / 睡眠 / 久坐",
  chart: "心率、步数、卡路里、海拔、气压潮汐、月相",
  anim: "帧序列、帧率、≤44 帧 / 64KB",
  canvas: "背景、前景、表盘 ID、主题色",
  misc: "语料里出现但静态表未收录的键（passthrough）",
};

/** 单个键的中文标签；派生不出就返回键名（不猜语义）。 */
export function labelFor(key) {
  const text = String(key ?? "");
  for (const [suffix, suffixLabel] of SUFFIXES) {
    if (!text.endsWith(suffix)) continue;
    const base = text.slice(0, -suffix.length);
    const noun = NOUNS[base];
    if (noun) return `${noun}${suffixLabel}`;
  }
  if (NOUNS[text]) return NOUNS[text];
  const control = /^control_/.test(text) ? text.slice("control_".length) : null;
  if (control) {
    for (const [suffix, suffixLabel] of SUFFIXES) {
      if (!control.endsWith(suffix)) continue;
      const base = control.slice(0, -suffix.length);
      if (NOUNS[base]) return `可选槽·${NOUNS[base]}${suffixLabel}`;
    }
    if (NOUNS[control]) return `可选槽·${NOUNS[control]}`;
    return `可选槽·${prettify(control)}`;
  }
  const dateMatch = /^([a-z_]+)_date_(month|day|week)(.*)$/.exec(text);
  if (dateMatch && LANGUAGES[dateMatch[1]]) {
    const tail = dateMatch[3] || "";
    const tailLabel = tail === "_rect" ? "区域" : tail === "_font" ? "字库" : tail === "_font_color" ? "颜色" : tail;
    return `${LANGUAGES[dateMatch[1]]}日期·${{ month: "月", day: "日", week: "星期" }[dateMatch[2]]}${tailLabel}`;
  }
  const languageMatch = /^(chinese|chinese_tw)_(lunar)_(year|month|day)(_.*)?$/.exec(text);
  if (languageMatch) {
    const tail = languageMatch[4] || "";
    return `${LANGUAGES[languageMatch[1]]}农历·${{ year: "年", month: "月", day: "日" }[languageMatch[3]]}${tail === "_rect" ? "区域" : tail === "_icon_dir" ? "帧目录" : tail}`;
  }
  return prettify(text);
}
