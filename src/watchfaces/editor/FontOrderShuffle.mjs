/* ============================================================
   FontOrderShuffle.mjs — 字体列表「每次打开彻底乱序」的唯一洗牌函数（FX-2714）
   ------------------------------------------------------------
   站长 2026-12-23：
     「不管是官方字体、官方字母还是开源字体，未来我希望下方的所有项目应该是乱序的……
       每次打开都是那么几个放在最前面，未来我希望彻底打乱顺序，完完全全重新来。
       当然不要移除当前的那个推荐机制。」

   为什么单独写成「按 seed + id 算哈希排序」而不是 Fisher-Yates：
     列表是分页的（官方字模 / 开源字体都按 offset+limit 翻页）。
     Fisher-Yates 依赖整个数组下标，第 2 页会跟第 1 页错位/重复；
     按 `hash(seed|id)` 排序对任意前缀都稳定，同一次打开里翻页不重不漏，
     换一次 seed（每次打开弹窗生成一次）整份目录重新洗一遍。
   ============================================================ */

/** FNV-1a 32bit：只用于列表顺序，不做安全用途。 */
export function hashString32(input) {
  const text = String(input ?? "");
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
    hash >>>= 0;
  }
  return hash >>> 0;
}

/** 每次打开弹窗生成一个新的随机种子（同一轮翻页内保持不变）。 */
export function newFontShuffleSeed() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 用 seed 给列表做稳定乱序（不改原数组）。
 * @template T
 * @param {T[]} items
 * @param {string} seed
 * @param {(item: T) => string} [keyOf]
 * @returns {T[]}
 */
export function seededShuffle(items, seed, keyOf) {
  const list = Array.isArray(items) ? items.slice() : [];
  const salt = String(seed || "").trim();
  if (!salt) return list;
  const key = typeof keyOf === "function"
    ? keyOf
    : (item) => String(item?.id ?? item?.family ?? item?.slug ?? "");
  const ranked = list.map((item, index) => ({
    item,
    index,
    rank: hashString32(`${salt}|${key(item)}|${index}`),
  }));
  ranked.sort((a, b) => (a.rank - b.rank) || (a.index - b.index));
  return ranked.map((entry) => entry.item);
}