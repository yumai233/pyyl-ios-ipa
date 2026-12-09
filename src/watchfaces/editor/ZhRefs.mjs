/**
 * ZhRefs.mjs — 中文文本引用统一规则（FX-295）
 *
 * ## 为什么需要这个模块
 * COROS 固件的 `_date_week / _date_month / _date_day` 是**按语言前缀分键**的：
 * 设备用哪种语言，固件就只读那个前缀的键。原始模板里只有 `chinese_*` 有真值，
 * 其余语言前缀的键全为空 —— 于是**非中文系统的设备上星期/月份是空白**。
 *
 * 历史三处引用的取值/格式化逻辑互不一致：
 *   ① 「追加星期/月份/日期」addDatePart()  —— 只写 chinese + english 两个前缀，
 *      而且用的是**数字精灵目录**（digitFolderFor），本质是画数字，不是文字；
 *   ② 「简体中文引用」applyZhReference()   —— 只改 chinese_* 键，其他语言仍然空；
 *   ③ 「导出保留语言」watchLanguages 过滤  —— 反而把未勾选语言的 *_date_* 键**写空**，
 *      等于亲手让那些设备变成空白。
 *
 * ## 统一规则（本模块落地，编辑器只调用这里的函数）
 * - 只要开启了某个部件的中文引用，就把该部件的**所有语言前缀**都指向同一份中文素材，
 *   任何系统语言（简中/英/法/德…）读到的都是简体中文；
 * - 简体中文环境自身也必须正常（chinese 前缀用的是同一份素材，天然一致，不会空白/乱码）；
 * - 日期数字（day）与时间（hour/minute/second）**完全不参与**本规则，格式化逻辑不受影响；
 * - 新增语言只需往 ALL_LANG_PREFIXES 里加一项（或调 detectLangPrefixes 从配置自动发现），
 *   编辑器与导出过滤都读同一份清单，不存在第二处硬编码。
 *
 * 纯算法模块：无 DOM、无 EDITOR 依赖（与 AddMenu.mjs 同一约定）。
 */

/** 固件已知语言前缀。顺序稳定，决定键写入顺序与 UI 展示顺序。 */
export const ALL_LANG_PREFIXES = [
  "chinese", "chinese_tw", "english", "french", "germany",
  "spanish", "portugal", "italian", "polish", "japanese", "thai",
  /* FX-324f：CorosLink watchfaceLanguages 的 12 语言表里还有韩语 / 俄语。
     漏它们的后果不是"少两行 UI"：导出过滤按 keep.has(lang) 决定要不要**写空** *_date_* 键，
     所以带韩语/俄语日期表的表盘会被静默清空。 */
  "korean", "russian",
];

/** 三类文本引用部件（与官方 BuildAddedDateOverrides 同构：week/month/day）。 */
export const TEXT_REF_PARTS = [
  { key: "week", label: "星期", unit: "帧" },
  { key: "month", label: "月份", unit: "帧" },
  { key: "day", label: "日期", unit: "帧" },
];

/** 语言前缀 → 中文显示名（工具箱与说明文案用）。 */
export const LANG_DISPLAY = {
  chinese: "简体中文", chinese_tw: "繁体中文", english: "英文", french: "法文",
  germany: "德文", spanish: "西班牙文", portugal: "葡萄牙文", italian: "意大利文",
  polish: "波兰文", japanese: "日文", thai: "泰文", korean: "韩文", russian: "俄文",
};

/** 该前缀是否属于"简体中文"语系（用于 UI 标注，不影响写入策略）。 */
export const isChineseLang = (lang) => lang === "chinese" || lang === "chinese_tw";

/**
 * 从 config 文本里发现实际存在的语言前缀。
 * 优先用配置事实（模板可能只带部分语言），并与已知清单合并去重；
 * 未见过的前缀也会被保留 —— 新语言无需改代码即可被"中文强制"覆盖。
 * @param {string} configText
 * @returns {string[]}
 */
export function detectLangPrefixes(configText) {
  const found = new Set();
  for (const m of String(configText || "").matchAll(/^\s*\[([a-z_]+)_date_(?:week|month|day)_/gm)) {
    if (m[1]) found.add(m[1]);
  }
  for (const l of ALL_LANG_PREFIXES) found.add(l);
  return [...found];
}

/** 判断某个 config 键是否属于"三引用"范畴（week/month/day 的 font/rect）。 */
export function isTextRefKey(key) {
  return /^([a-z_]+)_date_(week|month|day)_(font|rect)$/.test(String(key || ""));
}

/** 取某个键的语言前缀；非三引用键返回 ""。 */
export function langOfTextRefKey(key) {
  const m = /^([a-z_]+)_date_(week|month|day)_(font|rect)$/.exec(String(key || ""));
  return m ? m[1] : "";
}

/**
 * 生成"中文强制"要写入的键值对。
 * 规则：目标部件的**每一个语言前缀**都写同一份中文素材与同一份位置，
 * 因此设备无论处于哪种语言，读到的都是简体中文；不存在"某语言空白"的可能。
 *
 * @param {object} p
 * @param {"week"|"month"|"day"} p.part       部件
 * @param {string} p.assetDir                 中文素材目录（相对分辨率目录，正斜杠）
 * @param {string} p.rect                     位置值，如 "{98,13,179,49,left|top}"
 * @param {string[]} [p.langs]                语言前缀清单（默认 detectLangPrefixes 的结果）
 * @param {boolean} [p.includeRect]           是否同时写 rect（默认 true）
 * @returns {{key:string,value:string}[]}
 */
export function planForceChineseRefs({ part, assetDir, rect = "", langs, includeRect = true }) {
  const list = (langs && langs.length ? langs : ALL_LANG_PREFIXES).filter(Boolean);
  const dir = String(assetDir || "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (!dir) return [];
  /* 固件配置里路径用反斜杠 */
  const value = dir.replace(/\//g, "\\");
  const out = [];
  for (const lang of list) {
    out.push({ key: `${lang}_date_${part}_font`, value });
    if (includeRect && rect) out.push({ key: `${lang}_date_${part}_rect`, value: rect });
  }
  return out;
}

/**
 * 导出过滤（watchLanguages）需要跳过的键集合。
 * 开启中文强制后，被强制的语言前缀不再是"其它语言"，不能被写空 —— 否则前功尽弃。
 *
 * @param {{enabled:boolean, parts:string[], langs:string[]}} state
 * @returns {Set<string>} 需要豁免的键
 */
export function forceChineseExemptKeys({ enabled, parts = [], langs = [] } = {}) {
  const set = new Set();
  if (!enabled) return set;
  const list = langs && langs.length ? langs : ALL_LANG_PREFIXES;
  for (const lang of list) {
    for (const part of parts) {
      set.add(`${lang}_date_${part}_font`);
      set.add(`${lang}_date_${part}_rect`);
    }
  }
  return set;
}

/**
 * 给 UI 用的说明：某个部件在当前语言清单下的覆盖情况。
 * @returns {{lang:string,label:string,covered:boolean,isZh:boolean}[]}
 */
export function describeCoverage({ enabled, part, langs = [] }) {
  const list = langs && langs.length ? langs : ALL_LANG_PREFIXES;
  return list.map((lang) => ({
    lang,
    label: LANG_DISPLAY[lang] || lang,
    isZh: isChineseLang(lang),
    covered: Boolean(enabled),
  }));
}
