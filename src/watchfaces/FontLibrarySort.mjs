/* ============================================================
   FontLibrarySort — 开源字体目录的默认顺序（FX-1915）
   ------------------------------------------------------------
   站长 2026-12-03：「开源字体『全部』里，支持简体中文的排在最前面。」
   排序只动**展示顺序**，不改筛选（分类 / 覆盖 / 搜索）与分页总量：
     0 档 = 简体中文广覆盖（思源黑体 / 宋体）
     1 档 = 其它中文字（常用中文字、繁体广覆盖）—— 仍是有中文字形，排在纯英文字体前
     2 档 = 不含中文
   搜索时先按原有相关度（完全命中 > 前缀 > 包含），同分再用中文字形档位做次序。
   ============================================================ */

/** 0 = 简体中文，1 = 其它中文，2 = 不含中文。 */
export function chineseCoverageRank(font) {
  const coverage = String(font?.coverage || "");
  if (/不含中文/.test(coverage)) return 2;
  if (/简体中文/.test(coverage)) return 0;
  if (font?.cjk === true || /中文/.test(coverage)) return 1;
  return 2;
}

/**
 * 稳定排序：默认按中文覆盖档位；给了 query + score 时，先按相关度，再按档位。
 * @param {Array<object>} families
 * @param {{ query?: string, score?: (font: object) => number }} [options]
 */
export function sortFontFamilies(families, { query = "", score = null } = {}) {
  const list = Array.isArray(families) ? families.slice() : [];
  const indexed = list.map((font, index) => ({ font, index }));
  const byRank = (a, b) => chineseCoverageRank(a.font) - chineseCoverageRank(b.font) || a.index - b.index;
  if (String(query || "").trim() && typeof score === "function") {
    indexed.sort((a, b) => score(a.font) - score(b.font) || byRank(a, b));
  } else {
    indexed.sort(byRank);
  }
  return indexed.map((item) => item.font);
}
