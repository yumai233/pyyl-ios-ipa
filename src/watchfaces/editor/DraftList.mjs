/* ============================================================
   DraftList —— FX-1208：草稿列表的搜索 / 排序（纯函数）
   ------------------------------------------------------------
   列表本身只在本机 localStorage（`fe.drafts.v2`），这里不读不写存储，
   只负责「给定一批草稿 + 查询 + 排序方式 → 输出该显示的顺序」。

   为什么单独成模块：搜索与排序的规则必须只有一份，测试直接打它；
   壳层的 renderHome 只负责把结果画出来。
   ============================================================ */

export const DRAFT_SORT_MODES = Object.freeze(["updated", "created", "name"]);

export const DRAFT_SORT_LABELS = Object.freeze({
  updated: "最近更新",
  created: "创建时间",
  name: "名称",
});

/** 时间戳（毫秒）。坏值 / 缺失 → 0，排序时自然沉到最后。 */
export function draftTime(value) {
  const time = Date.parse(String(value || ""));
  return Number.isFinite(time) ? time : 0;
}

/** 「创建时间」缺失的老草稿回退到 updatedAt（老稿只存了更新时间）。 */
export function draftCreatedTime(draft) {
  return draftTime(draft?.createdAt) || draftTime(draft?.updatedAt);
}

function nameOf(draft) {
  return String(draft?.name || "");
}

/**
 * 按名称过滤（大小写不敏感、忽略首尾空格、子串匹配）。
 * 空查询 = 原样返回**副本**（调用方可以放心继续排序，不会改动入参）。
 */
export function filterDrafts(list, query) {
  const rows = Array.isArray(list) ? list : [];
  const needle = String(query || "").trim().toLocaleLowerCase();
  if (!needle) return rows.slice();
  return rows.filter((draft) => nameOf(draft).toLocaleLowerCase().includes(needle));
}

/** 稳定排序：主键相同再按「最近更新 → id」定序，避免同秒草稿来回跳。 */
export function sortDrafts(list, mode = "updated") {
  const rows = Array.isArray(list) ? list.slice() : [];
  const byUpdated = (a, b) => draftTime(b?.updatedAt) - draftTime(a?.updatedAt);
  if (mode === "created") {
    return rows.sort((a, b) => (draftCreatedTime(b) - draftCreatedTime(a)) || byUpdated(a, b));
  }
  if (mode === "name") {
    return rows.sort((a, b) => nameOf(a).localeCompare(nameOf(b), "zh-CN", { numeric: true, sensitivity: "base" })
      || byUpdated(a, b));
  }
  return rows.sort(byUpdated);
}

/** 一步到位：过滤 + 排序（renderHome 与测试共用同一条路径）。 */
export function draftList(list, { query = "", sort = "updated" } = {}) {
  const safeSort = DRAFT_SORT_MODES.includes(sort) ? sort : "updated";
  return sortDrafts(filterDrafts(list, query), safeSort);
}
