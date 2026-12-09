/* ============================================================
   BatteryStyles — CLINK-G19：电量三风格（Filled / Outline / Segmented）
   ------------------------------------------------------------
   证据（docs/LINK-KEY-EVIDENCE.md §7）：
     · `battery_icon_pos` + `battery_icon_dir` 确证；
     · 官方 12 帧顺序：00 = 充电，01 = 0%，02–11 = 10%…100%；
     · C-LINK `FaceBattery/filled|outline|segmented` 每套 **12 帧**，只是素材，
       没有另一套固件键；`battery_icon_dir` 指哪套就用哪套。
   ⇒ 三风格 = 三套 12 帧本机素材；没有素材时回退现有内置/导入帧（不拦）。
   ============================================================ */

export const BATTERY_STYLE_FRAME_COUNT = 12;
export const BATTERY_CHARGING_FRAME = 0;

export const BATTERY_STYLES = Object.freeze([
  { id: "filled", label: "Filled", labelZh: "实心", frames: BATTERY_STYLE_FRAME_COUNT },
  { id: "outline", label: "Outline", labelZh: "描边", frames: BATTERY_STYLE_FRAME_COUNT },
  { id: "segmented", label: "Segmented", labelZh: "分段", frames: BATTERY_STYLE_FRAME_COUNT },
]);

const DATA_URL_RE = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;
const STYLE_IDS = BATTERY_STYLES.map((style) => style.id);

export function batteryStyleDef(id) {
  return BATTERY_STYLES.find((style) => style.id === String(id || "")) || null;
}

/** 组件当前选择；空串 = 现有内置/导入帧（旧稿行为不变）。 */
export function batteryStyleOf(component) {
  const id = String(component?.binding?.batteryStyle || "");
  return STYLE_IDS.includes(id) ? id : "";
}

/** 正好 12 张 PNG dataURL。 */
export function normalizeBatteryFrames(frames) {
  const list = Array.isArray(frames) ? frames : [];
  if (list.length !== BATTERY_STYLE_FRAME_COUNT) {
    return { ok: false, code: "BATTERY_STYLE_FRAME_COUNT", message: `电量风格需要正好 ${BATTERY_STYLE_FRAME_COUNT} 帧（00–11），实际 ${list.length} 帧。` };
  }
  for (const frame of list) {
    if (typeof frame !== "string" || !DATA_URL_RE.test(frame)) {
      return { ok: false, code: "BATTERY_STYLE_FRAME_INVALID", message: "每一帧都必须是 PNG dataURL。" };
    }
  }
  return { ok: true, frames: list.slice() };
}

/**
 * 电量百分比 → 固件帧号（证据：00 充电 / 01 0% / 02–11 10%–100%）。
 * @param {number} percent 0–100
 * @param {{charging?:boolean}} [options]
 */
export function batteryFrameIndex(percent, { charging = false } = {}) {
  if (charging === true) return BATTERY_CHARGING_FRAME;
  const n = Math.max(0, Math.min(100, Number(percent) || 0));
  return 1 + Math.min(10, Math.floor(n / 10));
}

/** 本机风格帧（`entry.styles[style]`）；没有返回 []。 */
export function batteryStyleFrames(entry, style) {
  const id = String(style || "");
  if (!STYLE_IDS.includes(id)) return [];
  const block = entry?.styles && typeof entry.styles === "object" ? entry.styles[id] : null;
  const checked = normalizeBatteryFrames(block?.dataUrls);
  return checked.ok ? checked.frames : [];
}

/**
 * 导出计划：有风格帧就用风格帧（12 帧、00 充电）；没有就回退现有 entry（内置/导入）。
 * @returns {{ok:true,style:string,source:"style"|"fallback"|"none",frames:string[]|null,chargingFrame:number}}
 */
export function batteryStyleExportPlan(component, entry) {
  const style = batteryStyleOf(component);
  const frames = style ? batteryStyleFrames(entry, style) : [];
  if (frames.length) {
    return { ok: true, style, source: "style", frames, chargingFrame: BATTERY_CHARGING_FRAME };
  }
  if (entry?.images?.length || entry?.dataUrls?.length) {
    return { ok: true, style, source: "fallback", frames: null, chargingFrame: BATTERY_CHARGING_FRAME };
  }
  return { ok: true, style, source: "none", frames: null, chargingFrame: BATTERY_CHARGING_FRAME };
}
