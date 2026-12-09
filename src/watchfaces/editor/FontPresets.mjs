/**
 * FontPresets.mjs — 字体预设库（FX-298）
 *
 * 为什么需要：此前字体只有"族/字号/字重/颜色 + 手工调参"，没有成套的可用样式，
 * 每次都要从零试。预设 = 一组「字体族 + 字号 + 字重 + 颜色 + 烘焙参数」的组合，
 * 点一下即可整体套用到选中文字图层。
 *
 * 全部参数都会**烘进精灵 PNG**（固件只有 _font / _font_color 两个键），
 * 因此预设不依赖任何固件能力，任何表盘都能用。
 *
 * 扩展方式：往 FONT_PRESETS 里加一条即可，UI 自动出现（按 group 分组渲染）。
 * family 写 CSS font-family 字符串；size 是相对当前精灵高度的百分比（缺省用 px 基准）。
 */

/** @typedef {{id:string,name:string,group:string,desc:string,family:string,size:number,weight:number,color:string,typography:object}} FontPreset */

/** @type {FontPreset[]} */
export const FONT_PRESETS = [
  {
    id: "tech-bold", name: "科技粗体", group: "运动科技",
    desc: "粗黑体 + 冷白 + 轻微外发光，运动表盘常用",
    family: "'Arial Black', 'Microsoft YaHei', sans-serif", size: 46, weight: 900, color: "#f2f6ff",
    typography: { strokeWidth: 0, shadowAlpha: 55, shadowBlur: 3, shadowColor: "#000000", glow: 2, glowAlpha: 40, glowColor: "#7cc4ff", italicAngle: 0, scale: 100, letterSpacing: 0.04, opacity: 100 },
  },
  {
    id: "neon-cyan", name: "霓虹青", group: "运动科技",
    desc: "深色底上最跳的青色发光，夜跑一眼可读",
    family: "'Segoe UI', 'Microsoft YaHei', sans-serif", size: 44, weight: 700, color: "#7ff5ff",
    typography: { strokeWidth: 0, shadowAlpha: 70, shadowBlur: 4, shadowColor: "#00343d", glow: 5, glowAlpha: 85, glowColor: "#22e6ff", italicAngle: 0, scale: 100, letterSpacing: 0.06, opacity: 100 },
  },
  {
    id: "clean-mono", name: "清爽等宽", group: "简约数字",
    desc: "等宽字形、零装饰，数字跳动不抖（最接近官方风格）",
    family: "Consolas, 'Courier New', monospace", size: 42, weight: 400, color: "#ffffff",
    typography: { strokeWidth: 0, shadowAlpha: 0, shadowBlur: 0, shadowColor: "#000000", glow: 0, glowAlpha: 0, glowColor: "#ffffff", italicAngle: 0, scale: 100, letterSpacing: 0.02, opacity: 100 },
  },
  {
    id: "soft-serif", name: "柔和衬线", group: "简约数字",
    desc: "衬线体 + 细描边，偏典雅，配浅色背景",
    family: "Georgia, 'Times New Roman', serif", size: 43, weight: 400, color: "#2b2b33",
    typography: { strokeWidth: 0.6, strokeColor: "#ffffff", shadowAlpha: 18, shadowBlur: 2, shadowColor: "#000000", glow: 0, glowAlpha: 0, glowColor: "#ffffff", italicAngle: 0, scale: 100, letterSpacing: 0.03, opacity: 100 },
  },
  {
    id: "hand-italic", name: "手写斜体", group: "个性风格",
    desc: "12° 连续倾斜 + 宽字距，手写感",
    family: "'Segoe Script', 'Brush Script MT', cursive", size: 40, weight: 400, color: "#fff4e0",
    typography: { strokeWidth: 0, shadowAlpha: 30, shadowBlur: 2, shadowColor: "#3a2a12", glow: 0, glowAlpha: 0, glowColor: "#ffffff", italicAngle: 12, scale: 100, letterSpacing: 0.08, opacity: 100 },
  },
  {
    id: "outline-bold", name: "空心粗体", group: "个性风格",
    desc: "只留描边、内部镂空，照片背景上不遮画面",
    family: "'Microsoft YaHei', 'PingFang SC', sans-serif", size: 45, weight: 700, color: "#00000000",
    typography: { strokeWidth: 2.4, strokeColor: "#ffffff", shadowAlpha: 0, shadowBlur: 0, shadowColor: "#000000", glow: 0, glowAlpha: 0, glowColor: "#ffffff", italicAngle: 0, scale: 100, letterSpacing: 0.05, opacity: 100 },
  },
];

/** 预设分组（渲染顺序） */
export const FONT_PRESET_GROUPS = ["运动科技", "简约数字", "个性风格"];

/** 取预设；未知 id 返回 null。 */
export function fontPresetById(id) {
  return FONT_PRESETS.find((p) => p.id === id) || null;
}

/**
 * 把预设套用到一份 typography 参数对象上（不修改入参）。
 * @param {object} t 现有 typography 参数
 * @param {FontPreset} preset
 * @returns {object} 新的 typography 参数
 */
export function applyFontPreset(t, preset) {
  const base = { ...(t || {}) };
  const next = { ...base, ...(preset?.typography || {}) };
  /* 颜色与字号不在 typography 里，由调用方单独处理（它们决定精灵重绘） */
  if (preset) {
    if (base.strokeColor === undefined && preset.typography?.strokeColor !== undefined) next.strokeColor = preset.typography.strokeColor;
  }
  return next;
}

/** 预设的 CSS 预览样式（给 UI 实时预览用）。 */
export function presetPreviewStyle(preset) {
  if (!preset) return "";
  return `font-family:${preset.family};font-size:${Math.max(12, Math.min(40, preset.size))}px;font-weight:${preset.weight};color:${preset.color};`;
}

/* ============================================================
   P34：官方 PNG 字库的「机型 × 用途」投影（与图标同一份索引）
   ------------------------------------------------------------
   八种用途是站长点名的：Hours / Minutes / Seconds / Battery /
   Complication / Day / Temperature / Month。判定只看**配置键**（索引里就有的东西）：
     time_hour_*_font   → hours
     time_minute_*_font → minutes
     time_second_*_font → seconds
     battery_level_font → battery
     control_*_font     → complication
     <lang>_date_day_font   → day
     <lang>_date_month_font → month
     weather_temp_font      → temperature
   其它 `*_font`（星期、单位、温度单位等）不算这八类，别硬塞。
   ============================================================ */
export const OFFICIAL_FONT_PURPOSES = Object.freeze([
  { id: "hours", label: "Hours", zh: "小时" },
  { id: "minutes", label: "Minutes", zh: "分钟" },
  { id: "seconds", label: "Seconds", zh: "秒" },
  { id: "battery", label: "Battery", zh: "电量" },
  { id: "complication", label: "Complication", zh: "控件槽" },
  { id: "day", label: "Day", zh: "日期" },
  { id: "temperature", label: "Temperature", zh: "温度" },
  { id: "month", label: "Month", zh: "月份" },
]);

export function officialFontPurposeOfKey(key) {
  const k = String(key || "");
  if (!/_font$/.test(k)) return null;
  if (/^time_hour_/.test(k)) return "hours";
  if (/^time_minute_/.test(k)) return "minutes";
  if (/^time_second_/.test(k)) return "seconds";
  if (/^battery_level_font$/.test(k)) return "battery";
  if (/^control_/.test(k)) return "complication";
  if (/_date_day_font$/.test(k)) return "day";
  if (/_date_month_font$/.test(k)) return "month";
  if (/^weather_temp_font$/.test(k)) return "temperature";
  return null;
}

/** 用途 → 字体库的 kind / role（点选后要回到服务端真实字体集，不能凭空造 id）。 */
export const OFFICIAL_FONT_PURPOSE_TARGETS = Object.freeze({
  hours: { kind: "digits", role: "time" },
  minutes: { kind: "digits", role: "time" },
  seconds: { kind: "digits", role: "time" },
  battery: { kind: "digits", role: "battery" },
  complication: { kind: "digits", role: "complication" },
  day: { kind: "digits", role: "date" },
  temperature: { kind: "digits", role: "weather" },
  month: { kind: "month", role: "month" },
});

/** 组件最可能用哪一类（默认落在哪一格）。 */
export function officialFontPurposeForComponent(component) {
  const type = String(component?.type || "");
  const binding = component?.binding || {};
  if (type === "time") {
    if (String(binding.part || "").includes("second")) return "seconds";
    if (/^minute/i.test(String(binding.part || ""))) return "minutes";
    return "hours";
  }
  if (type === "battery") return "battery";
  if (type === "date") {
    const part = String(binding.part || "");
    return /month/i.test(part) && !/day/i.test(part) ? "month" : "day";
  }
  if (type === "complication" || type === "control") return "complication";
  if (type === "temperature" || type === "weather") return "temperature";
  return "";
}

/** 机型列表（供下拉）：与图标选择器同一个索引。 */
export function officialFontWatches(index) {
  return Object.values(index?.screens || {})
    .map((bucket) => ({ screen: Number(bucket?.screen) || 0, keyCount: Number(bucket?.keyCount) || 0, faceCount: Number(bucket?.faceCount) || 0 }))
    .filter((item) => item.screen > 0)
    .sort((a, b) => a.screen - b.screen);
}

/**
 * 某机型某用途的字库条目：只读 `index.screens[watch]`（同 key 不同尺寸不混排）。
 * @returns {{watch:number, purpose:string, entries:Array, purposes:Array<{id,count}>, total:number, empty:boolean}}
 */
export function officialFontEntries(index, { watch, purpose = "", query = "" } = {}) {
  const screen = String(Number(watch) || 0);
  const bucket = index?.screens?.[screen];
  const emptyResult = { watch: Number(screen) || 0, purpose: String(purpose || ""), entries: [], purposes: [], total: 0, empty: true };
  if (!bucket) return emptyResult;
  const all = [];
  for (const entry of Object.values(bucket.keys || {})) {
    const id = officialFontPurposeOfKey(entry?.key);
    if (!id) continue;
    const sources = Array.isArray(entry.sources) ? entry.sources.map(String) : [];
    all.push({
      assetId: String(entry.assetId || ""),
      file: String(entry.file || (entry.frameList?.[0]?.file) || "00.png"),
      key: String(entry.key || ""),
      purpose: id,
      category: String(entry.category || "fonts"),
      role: String(entry.role || ""),
      width: Number(entry.width) || 0,
      height: Number(entry.height) || 0,
      frames: Number(entry.frames) || 0,
      sources,
      source: sources[0] || "",
      screen: Number(bucket.screen) || 0,
    });
  }
  const purposes = [...all.reduce((map, item) => map.set(item.purpose, (map.get(item.purpose) || 0) + 1), new Map()).entries()]
    .map(([id, count]) => ({ id, count }))
    .sort((a, b) => OFFICIAL_FONT_PURPOSES.findIndex((p) => p.id === a.id) - OFFICIAL_FONT_PURPOSES.findIndex((p) => p.id === b.id));
  const needle = String(query || "").trim().toLowerCase();
  const filtered = all.filter((item) => {
    if (purpose && item.purpose !== purpose) return false;
    if (!needle) return true;
    return `${item.key} ${item.purpose} ${item.source} ${item.width}x${item.height}`.toLowerCase().includes(needle);
  });
  return {
    watch: Number(screen) || 0,
    purpose: String(purpose || ""),
    entries: filtered,
    purposes,
    total: filtered.length,
    empty: all.length === 0,
  };
}
