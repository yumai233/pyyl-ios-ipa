/* ============================================================
   LunarDate — 农历日期：参考语义 + 本机素材证据边界
   ------------------------------------------------------------
   V2-09 复核 C-LINK 0.2.0 原实现（MIT · tools/vendor/clink/LICENSE-CorosLink）
   `desktop/watchface/engine/lunarDate.ts:1-66`：
     · PACE Pro 固件 3.2008.0（0x4553c0–0x455c88）只在中文语言下画农历；
       简体读 chinese_lunar_*，繁体读 chinese_tw_lunar_*；
     · 年 23 帧（天干 0-9、地支 10-21、年 22，三帧并排偏移 0/1/2）；
     · 月 13 帧（1-12 月 = 0-11，闰月先画标记帧 12，再在半帧宽处画月）；
     · 日 30 帧（1-30 = 0-29）；
     · 排布跨度（帧宽）为年 3 / 月 1.5 / 日 1；农历年按 60 年周期取天干地支。
   农历键位：chinese_lunar_{year,month,day}_{rect,icon_dir}
     + 繁体孪生 chinese_tw_lunar_*；rect 宽度 = 帧宽 × 3 / 1.5 / 1。
   本机素材现状（V2-09 重新扫描，见 reports/09.md）仍为 0 套农历字模：
     没有 23/13/30 帧字形，也没有原厂非空 chinese_lunar_* 取值。
   另外 `lunar_date_rect` 的语义 UNKNOWN（CorosLink 自己只写 chinese_lunar_*_rect）。
   ⇒ 语义/帧表可以对照参考实现，但没有帧就不能产出可安装的农历输出；
     本轮保持 **BLOCKED**：只做预览占位，不写任何假键/假字模。
   ============================================================ */

export const LUNAR_DATE = Object.freeze({
  status: "BLOCKED",
  component: "lunar",
  previewText: "农历（预览占位）",
  frames: Object.freeze({ year: 23, month: 13, day: 30 }),
  keys: Object.freeze([
    "chinese_lunar_year_rect", "chinese_lunar_year_icon_dir",
    "chinese_lunar_month_rect", "chinese_lunar_month_icon_dir",
    "chinese_lunar_day_rect", "chinese_lunar_day_icon_dir",
    "chinese_tw_lunar_year_rect", "chinese_tw_lunar_year_icon_dir",
    "chinese_tw_lunar_month_rect", "chinese_tw_lunar_month_icon_dir",
    "chinese_tw_lunar_day_rect", "chinese_tw_lunar_day_icon_dir",
  ]),
  missingEvidence: Object.freeze([
    "23 + 13 + 30 帧农历字形（简体/繁体各一套）",
    "原厂中文表盘里非空的 chinese_lunar_* / chinese_tw_lunar_* 取值",
    "lunar_date_rect 的语义（我们的字段表有，但没有写入证据）",
    "真机确认：闰月第 13 帧、3 / 1.5 / 1 帧宽排布、非中文语言不显示",
  ]),
  reason: "键与帧表已在 C-LINK 0.2.0 lunarDate.ts 与固件说明（0x4553c0–0x455c88）里确证，但本机归档/资产库仍无农历字形（23/13/30 帧目录 0、农历 PNG 0、非空值 0）；没有帧就产不出可安装包，也不能用系统字体现渲染冒充。故只做预览占位（previewOnly），不写 chinese_lunar_* / lunar_date_rect。",
});

/** 给预览占位用的纯文本内容；不是真实农历日期，避免冒充动态农历。 */
export function lunarPreviewText() {
  return LUNAR_DATE.previewText;
}

export const LUNAR_FIELDS = Object.freeze(["lunar_year", "lunar_month", "lunar_day"]);

export const isLunarField = (id) => id === "lunar_year" || id === "lunar_month" || id === "lunar_day";

const lunarFormatter = (() => {
  try { return new Intl.DateTimeFormat("en-u-ca-chinese-nu-latn", { year: "numeric", month: "numeric", day: "numeric" }); } catch { return null; }
})();

/**
 * 参考 C-LINK `lunarDateOf`（lunarDate.ts:31-36）：
 * 取本地日期的农历（60 年周期位置 1–60、是否闰月、月 1–12、日 1–30）。
 * 2025 年的第六月是闰月（`leap=true`）。
 */
export function lunarDateOf(date) {
  const parts = Object.fromEntries((lunarFormatter?.formatToParts(date) ?? []).map((part) => [part.type, part.value]));
  const related = Number(parts.relatedYear);
  const month = parseInt(parts.month ?? "", 10);
  const day = Number(parts.day);
  if (!Number.isFinite(related) || !Number.isFinite(month) || !Number.isFinite(day)) {
    return { cycleYear: 1, leap: false, month: 1, day: 1 };
  }
  return {
    cycleYear: (((related - 4) % 60) + 60) % 60 + 1,
    leap: /bis/.test(parts.month ?? ""),
    month,
    day,
  };
}

const STEMS = [..."甲乙丙丁戊己庚辛壬癸"];
const BRANCHES = [..."子丑寅卯辰巳午未申酉戌亥"];
const MONTHS = ["正月", "二月", "三月", "四月", "五月", "六月", "七月", "八月", "九月", "十月", "冬月", "腊月"];
const DAY_UNITS = [..."一二三四五六七八九"];
const DAYS = [
  ...DAY_UNITS.map((unit) => `初${unit}`), "初十",
  ...DAY_UNITS.map((unit) => `十${unit}`), "二十",
  ...DAY_UNITS.map((unit) => `廿${unit}`), "三十",
];

/** 参考 C-LINK `LUNAR_FRAME_TEXTS`（lunarDate.ts:38-52）：每张帧表各帧开头的文字。 */
export const LUNAR_FRAME_TEXTS = Object.freeze({
  lunar_year: Object.freeze([...STEMS, ...BRANCHES, "年"]),
  lunar_month: Object.freeze([...MONTHS, "闰"]),
  lunar_day: Object.freeze(DAYS),
});

/** 参考 C-LINK `LUNAR_SPAN`（lunarDate.ts:54-55）：按帧宽计的排布跨度。 */
export const LUNAR_SPAN = Object.freeze({ lunar_year: 3, lunar_month: 1.5, lunar_day: 1 });

/**
 * 参考 C-LINK `lunarFrames`（lunarDate.ts:57-63）：
 * 固件按农历日期画出的帧号及相对读数左缘的偏移（单位 = 帧宽）。
 */
export function lunarFrames(field, lunar) {
  const index = lunar.cycleYear - 1;
  if (field === "lunar_year") {
    return [
      { frame: index % 10, offset: 0 },
      { frame: 10 + (index % 12), offset: 1 },
      { frame: 22, offset: 2 },
    ];
  }
  if (field === "lunar_month") {
    return [
      ...(lunar.leap ? [{ frame: 12, offset: 0 }] : []),
      { frame: lunar.month - 1, offset: lunar.leap ? 0.5 : 0 },
    ];
  }
  return [{ frame: lunar.day - 1, offset: 0 }];
}

/**
 * V2-09：农历输出需要真实帧表，缺件必须明确阻断。
 * `assets` 形态：`{ simplified: { year, month, day }, traditional: { year, month, day } }`，
 * 每个字段可为帧数（number）或帧数组；`leap=true` 时月表必须至少 13 帧（包含第 13 帧闰月标记）。
 * 返回缺失清单；空数组才允许产出农历键/字模。
 */
export function lunarAssetBlockers(assets, { leap = false } = {}) {
  const blockers = [];
  const need = { year: 23, month: leap ? 13 : 12, day: 30 };
  const label = { year: "年", month: "月", day: "日" };
  const countOf = (v) => (Array.isArray(v) ? v.length : Number.isFinite(Number(v)) ? Number(v) : 0);
  for (const [langKey, langLabel] of [["simplified", "简体"], ["traditional", "繁体"]]) {
    const table = assets && typeof assets === "object" ? assets[langKey] || {} : {};
    for (const field of ["year", "month", "day"]) {
      const count = countOf(table[field]);
      if (count < need[field]) blockers.push(`${langLabel}农历${label[field]}表缺帧（需 ${need[field]} 帧，实有 ${count}）`);
    }
  }
  return blockers;
}

export function lunarAssetsReady(assets, options = {}) {
  return lunarAssetBlockers(assets, options).length === 0;
}