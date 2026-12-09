/* ============================================================
   studio/controlSlot — 可选数据槽的图标/几何/空白键（P24）
   ------------------------------------------------------------
   规则来自 C-LINK 的行为（评估 §四 + watchfaceStudio 的
   virtualControlIconCanvasSize / fallbackControlIconPosition）：
     · 画布尺寸：模板第一个「有位置的 control_*_icon」的 PNG 尺寸；
       没有就用第一个 control 的 rect 高度；再没有就 min(screen)*7%；
     · 位置：优先沿用已有的 control_*_icon_pos；否则取 control rect 左上角；
     · 预览 / 编译 / 图标 PNG 三者必须用同一个 `controlIconGeometry()`。
   本模块不画 UI，只给三方共用的几何与键；空白键清理复用 P14 的规则。
   ============================================================ */
import { stripBlankCorosWatchfaceConfigKeys } from "../archiveConfig.mjs";

export const SLOT_TYPES = Object.freeze([
  "hr", "step", "kcal", "floor", "elevation", "barometer", "exercise", "sunrise", "sunset", "temperature", "battery",
]);

export function slotKeys(type) {
  const t = String(type || "");
  return {
    rect: `control_${t}_rect`,
    icon: `control_${t}_icon`,
    iconPos: `control_${t}_icon_pos`,
    font: `control_${t}_font`,
    fontColor: `control_${t}_font_color`,
    colon: "control_colon_icon",
    minus: "control_negative_sign_icon",
  };
}

export function parsePos(value) {
  const digits = String(value || "").match(/\d+/g) || [];
  return digits.length >= 2 ? [Number(digits[0]), Number(digits[1])] : null;
}

export function parseRect(value) {
  const parts = String(value || "").replace(/^\s*\{|\}\s*$/g, "").split(",");
  const num = (i) => {
    const m = String(parts[i] ?? "").match(/^\s*([+-]?\d+)/);
    return m ? Number(m[1]) : 0;
  };
  if (parts.length < 4) return null;
  return { x0: num(0), y0: num(1), x1: num(2), y1: num(3) };
}

const isControlIconKey = (key) => /^control_[a-z0-9_]+_icon$/.test(key);

/** 模板里第一个「有位置、且能找到 PNG」的控制图标尺寸。 */
export function templateControlIconSize(config, icons) {
  for (const [key, rawPath] of Object.entries(config || {})) {
    if (!isControlIconKey(key)) continue;
    if (!parsePos(config[`${key}_pos`])) continue;
    const wanted = String(rawPath || "").replace(/\\/g, "/");
    const hit = (icons || []).find((icon) => String(icon.path || "").replace(/\\/g, "/").endsWith(wanted));
    if (hit && hit.width > 0 && hit.height > 0) return { width: hit.width, height: hit.height };
  }
  return null;
}

export function firstControlRect(config) {
  for (const [key, value] of Object.entries(config || {})) {
    if (!/^control_[a-z0-9_]+_rect$/.test(key)) continue;
    if (parseRect(value)) return value;
  }
  return null;
}

/** 图标画布尺寸（正方形，与 C-LINK 同规则）。 */
export function virtualControlIconCanvasSize({ config, icons = [], screen = 390 } = {}) {
  const template = templateControlIconSize(config, icons);
  if (template) return { width: template.width, height: template.height };
  const rect = firstControlRect(config);
  const parsed = rect ? parseRect(rect) : null;
  const size = Math.max(1, parsed ? parsed.y1 - parsed.y0 : Math.round(Math.min(Number(screen) || 390, Number(screen) || 390) * 0.07));
  return { width: size, height: size };
}

/** 图标位置：已有 pos 优先；否则 control rect 左上角。 */
export function fallbackControlIconPosition({ config, rectValue } = {}) {
  for (const [key, value] of Object.entries(config || {})) {
    if (/^control_[a-z0-9_]+_icon_pos$/.test(key) && parsePos(value)) return value;
  }
  const rect = parseRect(rectValue || firstControlRect(config));
  return rect ? `{${rect.x0},${rect.y0}}` : "{0,0}";
}

/**
 * 三方共用几何：预览画在这里、编译写这个 pos、图标 PNG 用这个尺寸。
 * @returns {{x:number,y:number,width:number,height:number}}
 */
export function controlIconGeometry({ config, icons = [], screen = 390, type = "" } = {}) {
  const keys = type ? slotKeys(type) : null;
  const scoped = keys ? { ...config, [keys.iconPos]: config?.[keys.iconPos], [keys.icon]: config?.[keys.icon], [keys.rect]: config?.[keys.rect] } : config;
  const size = virtualControlIconCanvasSize({ config: scoped, icons, screen });
  const pos = parsePos(fallbackControlIconPosition({ config: scoped, rectValue: keys ? config?.[keys.rect] : undefined })) || [0, 0];
  return { x: pos[0], y: pos[1], width: size.width, height: size.height };
}

/** 空白的 control_* 键（键在但值为空）。 */
export function blankControlKeys(config) {
  return Object.entries(config || {})
    .filter(([key, value]) => key.startsWith("control_") && String(value || "").trim() === "")
    .map(([key]) => key);
}

/** 清理空白 control_* 行（整段文本，保留其它字节）。 */
export function stripBlankControlKeys(text) {
  return stripBlankCorosWatchfaceConfigKeys(text);
}

/** 给界面的告警：有空白 control 键就要提示（可一键清理）。 */
export function controlSlotWarnings(config) {
  const blank = blankControlKeys(config);
  return blank.length ? [{ code: "BLANK_CONTROL_KEYS", keys: blank, message: `有 ${blank.length} 个空的 control 键，表上可能列出空白项。` }] : [];
}
