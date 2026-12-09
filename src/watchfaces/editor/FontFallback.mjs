/* ============================================================
   FontFallback — CLINK-G29：恢复/预览的字体回退表
   ------------------------------------------------------------
   证据（REF §3.2）：C-LINK 末尾 FontFace 本地回退：
     HelveticaNeue / Tahoma / Verdana（100–500、600–1000 两档字重）。
   原则：
     · 只是 CSS 家族回退，不下载字体、不改发布包；
     · 字体加载失败静默（loadFontSilently 返回 null），主流程继续；
     · 用户显式字体永远排在最前，回退只在它不可用时生效。
   ============================================================ */

export const FONT_FALLBACK_FAMILIES = Object.freeze(["HelveticaNeue", "Tahoma", "Verdana"]);

export const FONT_FALLBACK_TIERS = Object.freeze([
  { id: "regular", min: 100, max: 500, weights: "100 500", families: FONT_FALLBACK_FAMILIES },
  { id: "bold", min: 600, max: 1000, weights: "600 1000", families: FONT_FALLBACK_FAMILIES },
]);

/** 字重落在哪一档（<100 按 100，>1000 按 1000；非数字按 400）。 */
export function fontFallbackTier(weight) {
  const n = Number(weight);
  const value = Number.isFinite(n) ? Math.max(100, Math.min(1000, n)) : 400;
  return FONT_FALLBACK_TIERS.find((tier) => value >= tier.min && value <= tier.max) || FONT_FALLBACK_TIERS[0];
}

/** CSS 家族名（HelveticaNeue 同时给带空格的系统名）。 */
export function fallbackFamilyCss(family) {
  if (family === "HelveticaNeue") return ['"Helvetica Neue"', '"HelveticaNeue"'];
  return [String(family)];
}

/** 回退栈（不含用户自己的 family）。 */
export function fallbackFontStack(weight) {
  const tier = fontFallbackTier(weight);
  return [...new Set(tier.families.flatMap(fallbackFamilyCss).concat("sans-serif"))];
}

/**
 * 在用户字体后追加回退；空字体仍返回空串（由调用方决定默认族）。
 * 默认族是 `DesignRenderText.DEFAULT_FONT_FAMILY`（FX-2003 起 = 随包 Archivo），
 * 预览与导出共用这一份，不再落到各机器的系统字。
 */
export function withFontFallback(fontFamily, weight) {
  const family = String(fontFamily || "").trim();
  if (!family) return "";
  const lower = family.toLowerCase();
  const stack = fallbackFontStack(weight).filter((name) => !lower.includes(name.toLowerCase().replace(/"/g, "")));
  return stack.length ? `${family}, ${stack.join(", ")}` : family;
}

/** 字体加载失败静默：返回 null，不抛、不挡主流程。 */
export async function loadFontSilently(loader) {
  try {
    return await loader();
  } catch {
    return null;
  }
}
