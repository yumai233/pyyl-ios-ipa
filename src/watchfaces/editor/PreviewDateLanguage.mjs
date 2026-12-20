/* ============================================================
   PreviewDateLanguage.mjs —— FX-2632 预览日期语言（跟手表语言对齐）
   ------------------------------------------------------------
   站长实测：官方导入稿（Have fun-2）在 App 预览里显示英文 `Wed`，但装到
   中文手表后固件按手表语言读的是 `chinese_date_*` 字库（`周三`）。以前预览
   一律按源包第一套（english）渲染，看起来像我们「自己画了个英文星期」。
   这里只在 **预览** 侧按当前系统语言挑源包自带的对应语言字模/矩形/颜色：
     · 不改设计稿、**不改发布/编译**（编译仍把源包每种语言都写进 config）；
     · 源包没有对应语言字模就原样保留（绝不造字/不退回系统字体）。
   ============================================================ */

const LOCALE_LANGUAGE = [
  [/^zh[-_](tw|hk|mo)\b/i, "chinese_tw"],
  [/^zh\b/i, "chinese"],
  [/^ja\b/i, "japanese"],
  [/^ko\b/i, "korean"],
  [/^de\b/i, "germany"],
  [/^fr\b/i, "french"],
  [/^es\b/i, "spanish"],
  [/^pt\b/i, "portugal"],
  [/^it\b/i, "italian"],
  [/^ru\b/i, "russian"],
  [/^th\b/i, "thai"],
  [/^pl\b/i, "polish"],
];

/** 设备 locale → COROS 语言前缀（未知语言回落 english）。 */
export function previewLanguageFromLocale(locale) {
  const raw = String(locale || "").trim();
  if (!raw) return "english";
  for (const [re, lang] of LOCALE_LANGUAGE) if (re.test(raw)) return lang;
  return "english";
}

/** App 当前系统语言（Hermes 有 Intl；拿不到时按产品默认中文）。 */
export function currentPreviewLanguage() {
  try {
    const loc = Intl.DateTimeFormat().resolvedOptions().locale;
    if (loc) return previewLanguageFromLocale(loc);
  } catch { /* 没有 Intl 时回落中文 */ }
  return "chinese";
}

const finiteBox = (rect) => {
  if (!rect || typeof rect !== "object") return null;
  const x = Number(rect.x), y = Number(rect.y), w = Number(rect.w), h = Number(rect.h);
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return null;
  return { x, y, w, h };
};

/** 日期组件在源包 `style.langFonts` / officialFonts 键里的角色（week / month / day）。 */
export function previewDateRole(component) {
  const b = component?.binding && typeof component.binding === "object" ? component.binding : {};
  const part = b.showWeekday ? "weekday" : b.part;
  return part === "weekday" ? "week" : (part === "month" || part === "monthDay" ? "month" : "day");
}

/**
 * 只给「预览用 design」换日期语言：日期组件的 binding.language、官方字模帧、
 * 语言矩形/颜色。返回新对象（不原地改设计稿）；officialFonts 会被同步覆盖
 * 组件主键为对应语言的那套帧（引擎 `paintOfficialLabel` 读主键）。
 */
export function localizePreviewDateDesign(design, officialFonts, language) {
  const lang = String(language || "english");
  if (!design || typeof design !== "object" || lang === "english") {
    return {design, officialFonts};
  }
  const fonts = officialFonts && typeof officialFonts === "object" ? {...officialFonts} : officialFonts;
  let changed = false;
  const patchList = (list) => {
    if (!Array.isArray(list)) return list;
    let listChanged = false;
    const next = list.map((component) => {
      if (!component || component.type !== "date") return component;
      const b = component.binding && typeof component.binding === "object" ? component.binding : {};
      const style = component.style && typeof component.style === "object" ? component.style : {};
      const role = previewDateRole(component);
      const langFonts = style.langFonts;
      const table = langFonts && typeof langFonts === "object" ? langFonts[role] : null;
      const langFont = table && typeof table === "object" && table[lang] ? table[lang] : null;
      const rect = finiteBox(style.langRects && typeof style.langRects === "object" ? style.langRects[lang] : null);
      const color = style.langColors && typeof style.langColors === "object" && typeof style.langColors[lang] === "string"
        ? style.langColors[lang] : null;
      if (!langFont && !rect && !color) return component;
      changed = true;
      listChanged = true;
      const nextStyle = {...style};
      if (langFont) {
        const baseOfficial = style.officialFont && typeof style.officialFont === "object" ? style.officialFont : {};
        const mergedOfficial = {
          ...baseOfficial,
          ...langFont,
        };
        /* FX-2662：语言字模条目（旧导入稿尤其）可能只有 sourceDir/id、没带 `source: "zip-import"`；
           引擎的 `importedFont && mask` 判据靠它决定是否按亮度键/蒙版重染，丢掉就会被当普通贴图
           （字模发灰/发虚、像是没有对应字体）。这里把源包血统显式补回，预览副本不改原设计稿。 */
        if (!mergedOfficial.source && (mergedOfficial.sourceDir || baseOfficial.sourceDir)) {
          mergedOfficial.source = baseOfficial.source || "zip-import";
        }
        if (mergedOfficial.mask === undefined && baseOfficial.mask !== undefined) {
          mergedOfficial.mask = baseOfficial.mask;
        }
        nextStyle.officialFont = mergedOfficial;
        const langKey = `${String(component.id || "")}:${role}:${lang}`;
        if (fonts && fonts[langKey]) {
          const entry = fonts[langKey];
          fonts[String(component.id || "")] = {
            ...entry,
            images: Array.isArray(entry.images) ? entry.images.slice() : entry.images,
            w: Number(entry.w) || 0,
            h: Number(entry.h) || 0,
          };
        }
      } else if (fonts) {
        const langKey = `${String(component.id || "")}:${role}:${lang}`;
        if (fonts[langKey]) fonts[String(component.id || "")] = {...fonts[langKey]};
      }
      if (rect) {
        if (rect && style.langRects?.[lang]?.align) nextStyle.align = style.langRects[lang].align;
        if (rect && style.langRects?.[lang]?.alignV) nextStyle.alignV = style.langRects[lang].alignV;
      }
      if (color) nextStyle.color = color;
      const box = rect ? {x: rect.x, y: rect.y, w: rect.w, h: rect.h} : component.box;
      return {
        ...component,
        ...(box ? {box} : null),
        binding: {...b, language: lang},
        style: nextStyle,
      };
    });
    return listChanged ? next : list;
  };
  const components = patchList(design.components);
  const aod = design.modeOverrides && design.modeOverrides.aod;
  const aodComponents = aod && Array.isArray(aod.components) ? patchList(aod.components) : null;
  if (!changed) return {design, officialFonts};
  return {
    design: {
      ...design,
      ...(components !== design.components ? {components} : null),
      ...(aodComponents && aodComponents !== aod.components
        ? {modeOverrides: {...design.modeOverrides, aod: {...aod, components: aodComponents}}}
        : null),
    },
    officialFonts: fonts,
  };
}
