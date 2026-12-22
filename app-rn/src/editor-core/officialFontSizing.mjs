/**
 * FX-2713 — 官方字模归一化尺寸的唯一契约（预览 engine.html / 编译 compilePipeline 共用）。
 *
 * 实测 data-web/editor-fonts 的官方字库帧画布极不统一（digits 13–344px、week 9–390px、
 * month 19–229px），不能拿原始帧画布高当字号。预览 engine.html 的 rawOfficial 一直只认
 * 组件 style.fontSize（800 母版 px）：
 *   - 组件主字模（含简易编辑器的官方字库 / 上传 / 开源替代 / 源稿缩放后的组件）：
 *       height_target = round(style.fontSize × targetScreen / 800)
 *   - 源包嵌套字模（langFonts / slotFonts / aodFont）：ImportCorosPackage 记的是源机型 px
 *     （fontSizeOf 取源帧高，未随设计稿放大到 800 母版）：
 *       master = fontSize × 800 / sourceScreen
 *       height_target = round(fontSize × targetScreen / sourceScreen)
 * 随包已烘焙帧（prebaked）本身就是目标屏像素，由编译端直接按原尺寸使用，不进入本函数。
 */

/** 把 fontSize 换算成目标屏像素帧高（ticket 统一契约，不再使用 nativeHeight）。 */
export function officialFontFrameHeight(fontSize, targetScreen, options = {}) {
  const size = Number(fontSize) > 0 ? Number(fontSize) : 40;
  const target = Number(targetScreen) > 0 ? Number(targetScreen) : 800;
  const source = Number(options.sourceScreen) > 0 ? Number(options.sourceScreen) : 800;
  const k = options.nestedOwnSize && source !== 800 ? target / source : target / 800;
  return Math.max(8, Math.round(size * k));
}

/** 按 officialFonts 键（id / id:role / id:role:lang）从组件 style 取实际字号与是否源包嵌套字号。 */
export function officialFontMasterSizeForEntry(style, key, sourceScreen) {
  const s = style && typeof style === 'object' ? style : {};
  const parts = String(key || '').split(':');
  const role = parts[1] || '';
  let fontSize = Number(s.fontSize) > 0 ? Number(s.fontSize) : 40;
  let nestedOwnSize = false;
  if (parts.length >= 2) {
    if ((role === 'high' || role === 'low') && Number(s.slotFonts?.[role]?.fontSize) > 0) {
      fontSize = Number(s.slotFonts[role].fontSize);
      nestedOwnSize = true;
    } else if (role === 'aod' && Number(s.aodFont?.fontSize) > 0) {
      fontSize = Number(s.aodFont.fontSize);
      nestedOwnSize = true;
    } else if (s.langFonts?.[role] && typeof s.langFonts[role] === 'object') {
      const table = s.langFonts[role];
      const rest = parts.slice(2).join(':');
      const info = table[rest] || (parts[2] !== undefined ? table[parts[2]] : null);
      if (info && Number(info.fontSize) > 0) {
        fontSize = Number(info.fontSize);
        nestedOwnSize = true;
      }
    }
  }
  return {fontSize, nestedOwnSize, sourceScreen: Number(sourceScreen) > 0 ? Number(sourceScreen) : 800};
}

/** 源包嵌套字模的 800 母版高度（预览 engine.html 的 entry.fontSize）。 */
export function nestedOfficialFontMasterSize(fontSize, sourceScreen) {
  const size = Number(fontSize) > 0 ? Number(fontSize) : 0;
  if (!size) return 0;
  const source = Number(sourceScreen) > 0 ? Number(sourceScreen) : 800;
  return source !== 800 ? size * (800 / source) : size;
}

function componentStyleById(design) {
  const map = new Map();
  const add = list => {
    if (!Array.isArray(list)) return;
    for (const comp of list) {
      const id = String(comp?.id || '');
      if (!id) continue;
      const prev = map.get(id) || {};
      map.set(id, {...prev, ...(comp?.style && typeof comp.style === 'object' ? comp.style : {})});
    }
  };
  add(design?.components);
  add(design?.modeOverrides?.aod?.components);
  return map;
}

/**
 * 给预览载荷的 officialFonts 附上源包嵌套字模的 800 母版 fontSize
 * （主字模不附，引擎继续用组件 style.fontSize）。返回新对象，不改入参。
 */
export function applyNestedOfficialFontSizesToPreview(design, officialFonts, sourceScreen) {
  if (!officialFonts || !Object.keys(officialFonts).length) return officialFonts || undefined;
  const styles = componentStyleById(design);
  const out = {};
  for (const [key, entry] of Object.entries(officialFonts)) {
    const baseId = String(key).split(':')[0];
    const info = officialFontMasterSizeForEntry(styles.get(baseId), key, sourceScreen);
    const master = info.nestedOwnSize ? nestedOfficialFontMasterSize(info.fontSize, sourceScreen) : 0;
    out[key] = master > 0 ? {...entry, fontSize: master} : entry;
  }
  return out;
}