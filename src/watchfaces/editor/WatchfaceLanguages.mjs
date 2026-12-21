/* ============================================================
   FX-324f：表盘系统语言选择 —— 1:1 移植 CorosLink watchfaceLanguages.ts
   ------------------------------------------------------------
   原文件：CorosLink-0.1.51/src/watchfaces/watchfaceLanguages.ts（MIT，Copyright (c) 2026 AtoZ）
   只去掉 TypeScript 类型，语义原样保留。

   这份模块回答的是一个问题：**星期/日期表要写给哪几种系统语言**。
   固件按语言各读一张表（germany_date_*、thai_date_*…），而月份与日的数字精灵
   在导出时始终复制到所有语言表 —— 所以这里的选择只决定
   "设计的星期素材要不要覆盖模板自带的翻译"。
   ============================================================ */

/** "all" = 覆盖全部语言；"english" = 只覆盖英文；数组 = 只覆盖列出的语言。 */

import { DEFAULT_DATE_LANGUAGE } from './DateLanguageDefaults.mjs';

export const WATCH_LANGUAGE_NAMES = {
  chinese: "Chinese (Simplified)",
  chinese_tw: "Chinese (Traditional)",
  germany: "German",
  spanish: "Spanish",
  french: "French",
  japanese: "Japanese",
  thai: "Thai",
  polish: "Polish",
  portugal: "Portuguese",
  italian: "Italian",
  korean: "Korean",
  russian: "Russian",
};

const PREFERENCE_KEY = "coroslink.watchface.watchLanguages";

export function isWatchLanguages(value) {
  return value === "all" || value === "english" ||
    (Array.isArray(value) && value.every((item) => typeof item === "string" && /^[a-z_]+$/.test(item)));
}

/** FX-1947：英文常开 —— 自定义语言数组里没有 english 时补到最前面；all / english 原样。 */
export function normalizeWatchLanguages(value) {
  if (value === "all" || value === "english") return value;
  if (!Array.isArray(value)) return value;
  const list = [...new Set(value.filter((item) => typeof item === "string" && /^[a-z_]+$/.test(item)))];
  if (!list.includes("english")) list.unshift("english");
  return list;
}

/** 导出面板上最后一次的选择；新工程从它开始。 */
export function loadWatchLanguagesPreference() {
  try {
    const stored = JSON.parse((typeof localStorage === "undefined" ? null : localStorage.getItem(PREFERENCE_KEY)) ?? "null");
    if (isWatchLanguages(stored)) return stored;
  } catch {
    /* 隐私模式 / 禁用存储时按默认值继续 */
  }
  return "all";
}

/** 上游的"没有存过"与"存了 all"要分开：本项目未选过时的默认是**只保留简体中文**（FX-236 口径）。 */
export function hasWatchLanguagesPreference() {
  try {
    return isWatchLanguages(JSON.parse((typeof localStorage === "undefined" ? null : localStorage.getItem(PREFERENCE_KEY)) ?? "null"));
  } catch {
    return false;
  }
}

export function saveWatchLanguagesPreference(value) {
  if (!isWatchLanguages(value)) return;
  try {
    localStorage.setItem(PREFERENCE_KEY, JSON.stringify(value));
  } catch {
    /* 尽力而为：工程自己仍记着本次选择 */
  }
}

/**
 * 生效链：工程级选择 → 旧工程的逐星期开关 → 浏览器偏好 → "english"。
 * 模板自带的星期表本来就有翻译，所以没有工程级选择时保留全部翻译。
 */
export function effectiveWatchLanguages(design, preference) {
  if (isWatchLanguages(design?.watchLanguages)) return normalizeWatchLanguages(design.watchLanguages);
  const weekday = design?.dateStyles?.weekday;
  if (weekday?.overwriteAllLanguages) return "all";
  if (weekday?.overwriteLanguages) return normalizeWatchLanguages(weekday.overwriteLanguages);
  return weekday ? preference : "english";
}

/** 把语言选择落到编译器真正读取的星期样式上。 */
export function withWatchLanguages(design, preference) {
  const weekday = design?.dateStyles?.weekday;
  if (!weekday) return design;
  const languages = effectiveWatchLanguages(design, preference);
  return {
    ...design,
    dateStyles: {
      ...design.dateStyles,
      weekday: {
        ...weekday,
        overwriteAllLanguages: languages === "all",
        overwriteLanguages: Array.isArray(languages) ? languages : undefined,
      },
    },
  };
}

/* ---------------- 日期标签（星期 / 月份） ----------------
   FX-1176：**唯一一份**标签真源。CorosLink `watchfaceDateLabels()`
   （watchfaceStudio.ts:4391-4418）逐行移植：
     · 英文 + 默认样式 = 模板里的 MON…/JAN…（大写三字母）；
     · 其它语言用 `Intl.DateTimeFormat` 的短名，去掉缩写末尾的点（泰语保留）；
     · 葡萄牙语**短星期**要用 pt-BR（pt-PT 的短名是整词 "segunda"）；
     · 默认 `upper`：整串按该语言大写；`title`：只首字母大写。
   以前字库帧用 Intl 原样（小写）、预览却固定英文大写 —— 非英文设计的预览与表上
   必然不是一个样子。两边现在都读这一份。 */
export const WATCH_LANGUAGE_LOCALES = {
  english: "en-US", chinese: "zh-CN", chinese_tw: "zh-TW", germany: "de-DE",
  spanish: "es-ES", french: "fr-FR", japanese: "ja-JP", thai: "th-TH",
  polish: "pl-PL", portugal: "pt-PT", italian: "it-IT", korean: "ko-KR", russian: "ru-RU",
};

export const WATCH_WEEKDAY_LABELS = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"];
export const WATCH_MONTH_LABELS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/** 与 CorosLink 同签名：`(kind, labelStyle, language)`。 */
export function watchfaceDateLabels(kind, labelStyle = "upper", language = DEFAULT_DATE_LANGUAGE) {
  const style = labelStyle === "full" || labelStyle === "title" ? labelStyle : "upper";
  const lang = String(language || DEFAULT_DATE_LANGUAGE);
  if (lang === "english" && style === "upper") {
    return [...(kind === "week" ? WATCH_WEEKDAY_LABELS : WATCH_MONTH_LABELS)];
  }
  const locale = WATCH_LANGUAGE_LOCALES[lang] ?? "en-US";
  const width = style === "full" ? "long" : "short";
  /* pt-PT 的短星期是整词（"segunda"）；巴西的才是 SEG/TER。 */
  const formatLocale = lang === "portugal" && kind === "week" && width === "short" ? "pt-BR" : locale;
  try {
    const format = new Intl.DateTimeFormat(
      formatLocale,
      kind === "week" ? { weekday: width, timeZone: "UTC" } : { month: width, timeZone: "UTC" },
    );
    return Array.from({ length: kind === "week" ? 7 : 12 }, (_, index) => {
      const formatted = format.format(kind === "week" ? Date.UTC(2024, 0, 1 + index) : Date.UTC(2024, index, 15));
      /* 泰语缩写带点是有意义的（"ก.ย."），别的语言去掉末尾的点（"lun."）。 */
      const label = lang === "thai" ? formatted : formatted.replace(/\.$/, "");
      return style === "upper"
        ? label.toLocaleUpperCase(locale)
        : label.charAt(0).toLocaleUpperCase(locale) + label.slice(1);
    });
  } catch {
    return [...(kind === "week" ? WATCH_WEEKDAY_LABELS : WATCH_MONTH_LABELS)];
  }
}

/* ---------------- 我们这一侧的桥（Set ⇄ 上游三态） ----------------
   编辑器的勾选框是一份语言前缀集合，而上游是三态："all" / "english" / 数组。
   只有"全勾"与"只勾英文"能无损还原成三态，其余一律落成显式数组。 */

/** Set/数组 → 上游三态值。 */
export function toWatchLanguages(value, allLanguages) {
  const list = value instanceof Set ? [...value] : Array.isArray(value) ? value : [];
  const known = list.filter((l) => /^[a-z_]+$/.test(String(l)));
  if (!known.length) return "english";
  if (allLanguages?.length && known.length >= allLanguages.length) return "all";
  if (known.length === 1 && known[0] === "english") return "english";
  return known;
}

/** 上游三态值 → 语言前缀数组（"all" 需要调用方给出全量语言表）。 */
export function fromWatchLanguages(value, allLanguages) {
  if (value === "all") return [...(allLanguages || [])];
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.filter((l) => /^[a-z_]+$/.test(String(l)));
  return [];
}
