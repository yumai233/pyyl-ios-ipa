/* ============================================================
   FX-1638（S24）—— 控件槽「日期」的语言 / 几何 / 预览样例（唯一真源）
   ------------------------------------------------------------
   固件里控件槽的日期是 `control_<lang>_date_{month,day,week}_{rect,font}`：
   每种语言 6 个键（3 个部件 × rect/font），**没有 font_color**（颜色键在
   fields.mjs 的 COLORS 里存在，但 19 份真包里一个都没写；本单按 6 键发）。

   证据（2026-11-26 只读扫描）：
     · `src/watchfaces/clink/fields.mjs`：13 种语言都有这 6 个键
       （offsets 1230–2116；english/chinese/germany/spanish/french/chinese_tw/
       polish/thai/japanese/portugal/italian/korean/russian）。
     · `D:\WF\表盘备份\已备份` 19 份真实上传包：只有 2 份带控件槽日期
       —— `完美大迫杰.zip`（day/week，11 种语言）与
       `PACE Pro锡马联名 移植版.zip`（month/day/week，11 种语言）。
       韩文 / 俄文在 19 份真包里**没有实际日期槽** ⇒ 本单按兜底只开放 11 种，
       界面把这两种标成「证据不足」并禁用；要开放只需把它们加进 `CONTROL_DATE_LANGS`。

   几何：真包里 week 在左（≈70% 宽）、month/day 在右；本单用固定比例
   week 60% / month 20% / day 20%（预览与编译读同一份，不各算一套）。
   ============================================================ */
import { ALL_LANG_PREFIXES, LANG_DISPLAY } from "./ZhRefs.mjs";
import { watchfaceDateLabels } from "./WatchfaceLanguages.mjs";
import { DEFAULT_DATE_LANGUAGE } from "./DateLanguageDefaults.mjs";
import { DESIGN_CONTROL_METRICS } from "./DesignComponentDefaults.mjs";

/** 有真实包证据的语言（11 种）。顺序跟 ZhRefs 的稳定顺序一致。 */
export const CONTROL_DATE_LANGS = [
  "chinese", "chinese_tw", "english", "french", "germany",
  "spanish", "portugal", "italian", "polish", "japanese", "thai",
];

/** 字段表有键、但 19 份真包没出现过的语言 ⇒ 界面禁用并写清原因。 */
export const CONTROL_DATE_DISABLED = {
  korean: "字段表有键，但 19 份真包里没有实际日期槽（证据不足，暂不写）",
  russian: "字段表有键，但 19 份真包里没有实际日期槽（证据不足，暂不写）",
};

/** UI 语言选项（含禁用项），顺序稳定。 */
export const CONTROL_DATE_LANG_OPTIONS = ALL_LANG_PREFIXES.map((id) => ({
  id,
  label: LANG_DISPLAY[id] || id,
  disabled: !CONTROL_DATE_LANGS.includes(id),
  reason: CONTROL_DATE_DISABLED[id] || "",
}));

/** 三个部件的固定宽度比例；预览 / 编译共用。 */
export const CONTROL_DATE_SPLIT = Object.freeze({ week: 0.6, month: 0.2, day: 0.2 });

/** 缺省语言与 Link 一致为 english；显式选择的中文/其他语言保持不变。
    明确请求无真实包证据的语言时，仍沿用既有安全回退与告警。 */
export function controlDateLanguageInfo(binding) {
  /* 控件槽自己选的语言优先；没有就沿用组件上的 `language`（日期组件/旧稿可能有）。 */
  const requested = String(binding?.controlDateLanguage || binding?.language || "").trim();
  if (CONTROL_DATE_LANGS.includes(requested)) return { lang: requested, requested, disabled: false };
  if (!requested) return { lang: DEFAULT_DATE_LANGUAGE, requested: "", disabled: false };
  return { lang: "chinese", requested, disabled: true };
}

export function controlDateLanguageOf(binding) {
  return controlDateLanguageInfo(binding).lang;
}

/** 控件槽当前预览的是哪一项（与 DesignSample / Painter 共用同一份判据）。 */
export function controlPreviewOf(binding) {
  const allowed = DESIGN_CONTROL_METRICS.map((item) => String(item.id));
  const list = (Array.isArray(binding?.controlMetrics) ? binding.controlMetrics : [])
    .filter((id) => allowed.includes(String(id)));
  const selected = list.length ? list : ["steps"];
  return selected.includes(String(binding?.controlPreview || ""))
    ? String(binding.controlPreview)
    : selected[0];
}

/** 把控件槽的盒子切成 week / month / day 三块（设计坐标；预览传 px 同样适用）。 */
export function controlDateBoxes(box) {
  const x = Number(box?.x) || 0;
  const y = Number(box?.y) || 0;
  const w = Math.max(3, Number(box?.w) || 3);
  const h = Math.max(1, Number(box?.h) || 1);
  let x1 = x + Math.max(1, Math.round(w * CONTROL_DATE_SPLIT.week));
  let x2 = x + Math.max(2, Math.round(w * (CONTROL_DATE_SPLIT.week + CONTROL_DATE_SPLIT.month)));
  x1 = Math.min(x1, x + w - 2);
  x2 = Math.max(x1 + 1, Math.min(x2, x + w - 1));
  return {
    week: { x, y, w: Math.max(1, x1 - x), h },
    month: { x: x1, y, w: Math.max(1, x2 - x1), h },
    day: { x: x2, y, w: Math.max(1, x + w - x2), h },
  };
}

const pad2 = (n) => String(Math.max(0, Number(n) || 0)).padStart(2, "0");

/** 当前时刻在某种语言下的星期 / 月 / 日（预览与编译样例共用）。 */
export function controlDatePartsAt(at, language = DEFAULT_DATE_LANGUAGE, labelStyle = "upper") {
  const date = at instanceof Date && Number.isFinite(at.getTime()) ? at : new Date();
  const lang = CONTROL_DATE_LANGS.includes(String(language)) ? String(language) : "chinese";
  const weekIndex = (date.getUTCDay() + 6) % 7;
  const monthIndex = date.getUTCMonth();
  const week = watchfaceDateLabels("week", labelStyle, lang)[weekIndex] || "";
  const month = pad2(monthIndex + 1);
  const day = pad2(date.getUTCDate());
  return { week, month, day, weekIndex, monthIndex, text: `${week} ${month}/${day}` };
}
