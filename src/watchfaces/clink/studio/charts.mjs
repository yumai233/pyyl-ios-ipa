/* ============================================================
   studio/charts — 图表页规则（P26）
   ------------------------------------------------------------
   六页：barometer / tide / sun / moon / daily-a / daily-b。
   规则来自 P20 vendor 的 nativeCatalog（页面 → sources），这里只做投影：
     · `bar` 页（barometer/tide）共用一条「柱状」规则；
     · 每页的 config 键 = 共享 chart 键 + 每个 source 的键。
   不画图（canvas 属 P22/P29）。
   ============================================================ */
import {
  NATIVE_CHART_PAGES, NATIVE_CHART_BAR_PAGES, NATIVE_CHART_SHARED_KEYS, nativeChartSourceKeys,
} from "../nativeCatalog.mjs";

export const CHART_PAGE_RULES = Object.freeze(NATIVE_CHART_PAGES.map((page) => ({
  id: page.id,
  label: page.label,
  sources: Object.freeze([...(page.sources || [])]),
  bar: NATIVE_CHART_BAR_PAGES.includes(page.id),
})));

export function chartPageRule(id) {
  return CHART_PAGE_RULES.find((page) => page.id === id) || null;
}

/** 该页需要的全部 config 键（共享 + 每个 source）。 */
export function chartKeysForPage(id) {
  const rule = chartPageRule(id);
  if (!rule) return [];
  const keys = new Set(NATIVE_CHART_SHARED_KEYS);
  for (const source of rule.sources) for (const key of nativeChartSourceKeys(source)) keys.add(key);
  return [...keys];
}

/** 某 source 属于哪些页（一个 source 可能被多页共用）。 */
export function pagesOfSource(source) {
  return CHART_PAGE_RULES.filter((page) => page.sources.includes(source)).map((page) => page.id);
}

/**
 * 页面开关的校验：
 *   · 最后一页不能全关（`visiblePages` 至少一页）；
 *   · barometer 与 tide 是同一套柱状规则（同时开/关由界面决定，这里只报告）。
 */
export function validateChartPages(visiblePages) {
  const list = [...new Set((visiblePages || []).filter((id) => chartPageRule(id)))];
  const errors = [];
  if (!list.length) errors.push("至少保留一页图表");
  return { ok: errors.length === 0, errors, pages: list };
}
