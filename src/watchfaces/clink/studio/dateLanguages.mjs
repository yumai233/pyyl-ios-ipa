/* ============================================================
   studio/dateLanguages — 日期语言与农历（P26）
   ------------------------------------------------------------
   日期键的语言前缀（13 种，与 catalog/官方包一致）：
     english / chinese / germany / spanish / french / japanese / thai /
     polish / chinese_tw / portugal / italian / korean / russian
   规则：
     · 改 `english_date_*` 时，其它语言跟着走（P14 的 apply 已实现，这里只给键与判定）；
     · 农历键已确证（`chinese_lunar_{year,month,day}_{rect,icon_dir}` + 繁体孪生），
       **但本机没有字形/帧** ⇒ 状态固定为 BLOCKED，不写假键。
   ============================================================ */

export const DATE_LANGUAGES = Object.freeze([
  "english", "chinese", "germany", "spanish", "french", "japanese", "thai",
  "polish", "chinese_tw", "portugal", "italian", "korean", "russian",
]);

export const DATE_PARTS = Object.freeze(["week", "month", "day"]);
export const DATE_KINDS = Object.freeze(["rect", "font", "font_color"]);

export function dateKeyFor(language, part, kind) {
  if (!DATE_LANGUAGES.includes(language)) throw new Error(`未知日期语言 ${language}`);
  if (!DATE_PARTS.includes(part)) throw new Error(`未知日期部件 ${part}`);
  if (!DATE_KINDS.includes(kind)) throw new Error(`未知日期键类型 ${kind}`);
  return `${language}_date_${part}_${kind}`;
}

/** 从键反推语言/部件/类型（不是日期键返回 null）。 */
export function parseDateKey(key) {
  const m = String(key || "").match(new RegExp(`^(${DATE_LANGUAGES.join("|")})_date_(week|month|day)_(rect|font|font_color)$`));
  return m ? { language: m[1], part: m[2], kind: m[3] } : null;
}

/** 农历键（已确证）+ 为什么不能用。 */
export const LUNAR = Object.freeze({
  keys: Object.freeze(["chinese_lunar_year_rect", "chinese_lunar_month_rect", "chinese_lunar_day_rect", "chinese_lunar_year_icon_dir", "chinese_lunar_month_icon_dir", "chinese_lunar_day_icon_dir"]),
  traditionalKeys: Object.freeze(["chinese_tw_lunar_year_rect", "chinese_tw_lunar_month_rect", "chinese_tw_lunar_day_rect"]),
  status: "BLOCKED",
  reason: "本机 624 个归档里农历 config 0、农历 PNG 0、23/13/30 帧目录 0；lunar_date_rect 语义 UNKNOWN。没有帧就产不出可安装包。",
});

/** 日期语言镜像：改英文时其它语言同一字段跟着改（纯函数，等价于 P14 的 apply 行为）。 */
export function mirrorEnglishDateValue(text, key, value) {
  const parsed = parseDateKey(key);
  if (!parsed || parsed.language !== "english") return { [key]: value };
  const out = { [key]: value };
  const seen = new Set();
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = line.match(/^\s*\[([^\]]+)\]\s*=/);
    if (!m) continue;
    const other = parseDateKey(m[1]);
    if (!other || other.language === "english") continue;
    const peer = `${other.language}_date_${parsed.part}_${parsed.kind}`;
    if (seen.has(peer)) continue;
    seen.add(peer);
    out[peer] = value;
  }
  return out;
}
