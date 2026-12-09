/* ============================================================
   studio/nativeFields — 原生字段的「键 / 范围 / 单位 / 图标 / 图表页」（P23）
   ------------------------------------------------------------
   数据来自 P20 vendor 的 `nativeCatalog.mjs`（C-LINK 声明为 from CorosLink）。
   这里只做**归一化投影**：给每个字段一份稳定的字段表，并复用 catalog 的键推导
   （`nativeFieldKeys` / `nativeConfigPrefix` / `nativeHasIcon`），不复制规则。
   ============================================================ */
import {
  NATIVE_DATA_FIELDS, NATIVE_DATA_BY_ID, NATIVE_CHART_PAGES,
  nativeFieldKeys, nativeConfigPrefix, nativeHasIcon, nativeStatePositionKey,
} from "../nativeCatalog.mjs";

/** 归一化后的字段表（按 id 索引）。 */
export const FIELD_TABLE = Object.freeze(
  NATIVE_DATA_FIELDS.map((field) => ({
    id: field.id,
    label: field.label,
    category: field.category,
    kind: field.kind,
    unit: field.unit ?? "",
    sample: field.sample ?? "",
    configPrefix: nativeConfigPrefix(field),
    valueOnly: field.valueOnly === true,
    hasIcon: nativeHasIcon(field),
    stateCount: field.stateCount ?? 0,
    keys: Object.freeze(nativeFieldKeys(field)),
  })),
);

const BY_ID = new Map(FIELD_TABLE.map((f) => [f.id, f]));

export function fieldById(id) {
  return BY_ID.get(String(id || "")) || null;
}

/** 某字段会写出的 config 键（与 archive config 的可追加键同一套）。 */
export function keysForField(id) {
  const field = fieldById(id);
  return field ? [...field.keys] : [];
}

/** 字段的部件 → 键（值/图标/单位/状态/百分比/小数）。值键从 catalog 的键推导，不自造。 */
export function fieldParts(id) {
  const field = NATIVE_DATA_BY_ID.get(String(id || ""));
  if (!field) return null;
  const keys = nativeFieldKeys(field);
  const prefix = nativeConfigPrefix(field);
  const parts = {
    value: keys.filter((key) => new RegExp(`^${prefix}_(rect|font)$`).test(key)),
    icon: nativeHasIcon(field) ? [`${field.id}_icon_pos`, `${field.id}_icon`].filter((key) => keys.includes(key)) : [],
    unit: field.unitKey ? keys.filter((key) => key === field.unitKey) : [],
    percent: field.percentKey ? keys.filter((key) => key === field.percentKey) : [],
    decimal: field.decimalKey ? keys.filter((key) => key === field.decimalKey) : [],
    state: field.stateKey ? keys.filter((key) => key === field.stateKey || key === nativeStatePositionKey(field)) : [],
  };
  return parts;
}

/** 图表页（6 个）与「某 chart source 属于哪一页」。 */
export const CHART_PAGES = Object.freeze(NATIVE_CHART_PAGES.map((page) => ({
  id: page.id, label: page.label, sources: [...(page.sources || [])],
})));

export function chartPageOfSource(source) {
  const key = String(source || "");
  return CHART_PAGES.find((page) => page.sources.includes(key))?.id ?? null;
}

/** 某字段用到的所有键（与 catalog 的键推导同一套，不自造）。 */
export function allKeysForField(id) {
  return keysForField(id);
}
