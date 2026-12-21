/**
 * 分享链接的「地区 / 语言」参数（FX-151）
 *
 * ## 真实故障
 * 用户选了「中国大陆 · 中文」发布，拿到的链接却是
 *   `https://faq.coros.com/share/watchface?id=…&region=2&lang=en-US&type=2`
 * —— 英文页。根因有两处：
 *   ① `CorosClient.mobileHeaders()` 的 YFHeader 里 `language` 写死 `en-US`，
 *      COROS 按请求头语言生成分享链接；
 *   ② `CorosWatchfaceShare.createShareLink()` 把 COROS 返回的 url **原样返回**，
 *      全项目没有任何一处往链接上补 `region` / `lang`。
 *
 * 因此本模块做两件事（都是纯函数，可单测）：
 *   · 由「发布地区」推导出应当出现在链接上的 lang / region；
 *   · 把 COROS 返回的链接规范化成带这两个参数的形式（服务端不听头时的兜底）。
 *
 * ## 铁律（不臆造）
 *   · `region=2` = 中国大陆 —— 有来源：CorosSharePage 硬规则 6（缺 region → result=1001，
 *     回退值 2）+ 用户给出的正确链接形态 `…&region=2&lang=zh-CN&type=2`。
 *   · **除 2 以外的 region 值没有任何可核实来源**，所以非中文地区不编造数字：
 *     COROS 自己返回了 region 就沿用，没返回才回退 2。
 *   · lang 只有 zh-CN / en-US 两种，与设置项「发布地区 / 语言」一一对应。
 */

/** 有来源的分享页 region 值：2 = 中国大陆。其它值无来源 → 不臆造。 */
export const SHARE_LINK_REGION_CN = "2";

/** 发布地区 → 语言标签（与 CorosPublish.buildSaveOrUpdateBody 的 language 同一套值）。 */
const LANG_OF_LOCALE = { cn: "zh-CN", en: "en-US" };

/** 语言标签 → 发布地区（未收录的语言一律按「中国大陆 / 中文」处理，与 FX-83 中文默认一致）。 */
export function localeOfLanguage(language) {
  const v = String(language ?? "").trim().toLowerCase();
  if (v.startsWith("en")) return "en";
  return "cn";
}

/** 归一化发布地区：只认 cn / en，其它（含空）按 cn。 */
export function normalizePublishLocale(locale) {
  const v = String(locale ?? "").trim().toLowerCase();
  return v === "en" ? "en" : "cn";
}

/** 发布地区 → 语言标签。 */
export function languageOfLocale(locale) {
  return LANG_OF_LOCALE[normalizePublishLocale(locale)] || "zh-CN";
}

/**
 * 由发布语言（或地区）推导链接上应有的 lang / region。
 * @param {{language?:string|null, locale?:string|null, region?:string|null}} p
 *   region：COROS 原链接里已有的 region（没有则 null）
 * @returns {{lang:string, region:string, locale:"cn"|"en"}}
 */
export function shareLinkParamsFor({ language = null, locale = null, region = null } = {}) {
  const loc = locale != null ? normalizePublishLocale(locale) : localeOfLanguage(language);
  const lang = languageOfLocale(loc);
  const given = String(region ?? "").trim();
  const resolved = loc === "cn" ? SHARE_LINK_REGION_CN : (given || SHARE_LINK_REGION_CN);
  return { lang, region: resolved, locale: loc };
}

/**
 * 把 COROS 返回的分享链接规范化成带 region / lang 的形式。
 * 非官方域名或非法 URL 原样返回（不篡改、不抛错 —— 校验交给 createShareLink 自己）。
 * @param {string} url
 * @param {{language?:string|null, locale?:string|null}} [options]
 * @returns {string}
 */
export function applyShareLinkLocale(url, options = {}) {
  const raw = String(url ?? "").trim();
  let parsed;
  try { parsed = new URL(raw); } catch { return raw; }
  const { lang, region } = shareLinkParamsFor({ language: options?.language ?? null, locale: options?.locale ?? null, region: parsed.searchParams.get("region") });
  parsed.searchParams.set("region", region);
  parsed.searchParams.set("lang", lang);
  return parsed.toString();
}
