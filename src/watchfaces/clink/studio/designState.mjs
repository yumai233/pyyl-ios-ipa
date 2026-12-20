/* ============================================================
   studio/designState — 模板项目的「设计状态」（P21）
   ------------------------------------------------------------
   这是 P02 ADR 决定的新真源里**编辑期**那一半的纯数据部分：
   字段命名照 C-LINK 的 CorosWatchfaceDesignState（P01：字段/常量属于事实），
   实现是我们自己的；没有渲染（渲染是 P22/P29）。

   浏览器与 Node 都能用：不 import `node:*`、不碰 DOM。
   ============================================================ */

export const STUDIO_SCHEMA_VERSION = 2;

const HEX = /^#[0-9a-f]{6}$/i;
export const TIME_PARTS = Object.freeze(["hour", "minute", "second"]);
export const DATE_PARTS = Object.freeze(["week", "month", "day"]);
export const CONTROL_TYPES = Object.freeze([
  "hr", "step", "kcal", "floor", "elevation", "exercise", "sunrise", "sunset", "temperature", "battery",
]);

/** 新设计状态的默认值（所有可选字段都显式给默认，避免各处 `??`）。 */
export function createDesignState(overrides = {}) {
  return normalizeDesignState({
    version: STUDIO_SCHEMA_VERSION,
    accentColor: "#ff5a1f",
    backgroundColor: "#000000",
    fontFamily: "",
    zoom: 1,
    artwork: null,
    timeStyles: {},
    dateStyles: {},
    layoutOffsets: {},
    layerVisibility: {},
    lockedLayerIds: [],
    removedLayerIds: [],
    controlComplicationEnabled: {},
    modeDesigns: { aod: { components: [] } },
    configTextEdits: {},
    watchLanguages: "all",
    stripBlankConfigKeys: true,
    ...overrides,
  });
}

/** 归一化：只保留已知字段、补默认、克隆数组/对象；幂等。 */
export function normalizeDesignState(input) {
  const s = input && typeof input === "object" ? input : {};
  const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? { ...v } : {});
  const arr = (v) => (Array.isArray(v) ? [...v] : []);
  return {
    version: STUDIO_SCHEMA_VERSION,
    accentColor: HEX.test(String(s.accentColor || "")) ? String(s.accentColor) : "#ff5a1f",
    backgroundColor: HEX.test(String(s.backgroundColor || "")) ? String(s.backgroundColor) : "#000000",
    fontFamily: String(s.fontFamily || ""),
    zoom: Number.isFinite(Number(s.zoom)) && Number(s.zoom) > 0 ? Number(s.zoom) : 1,
    artwork: s.artwork && typeof s.artwork === "object" ? { ...s.artwork } : null,
    timeStyles: obj(s.timeStyles),
    dateStyles: obj(s.dateStyles),
    layoutOffsets: obj(s.layoutOffsets),
    ...(s.animation ? {animation:obj(s.animation)} : {}),
    ...(Array.isArray(s.sourceLayouts) ? {sourceLayouts: arr(s.sourceLayouts)} : {}),
    layerVisibility: obj(s.layerVisibility),
    lockedLayerIds: arr(s.lockedLayerIds).filter((x) => typeof x === "string"),
    removedLayerIds: arr(s.removedLayerIds).filter((x) => typeof x === "string"),
    controlComplicationEnabled: obj(s.controlComplicationEnabled),
    modeDesigns: {
      aod: {
        components: arr(s.modeDesigns?.aod?.components).filter((c) => c && typeof c.id === "string"),
      },
    },
    configTextEdits: obj(s.configTextEdits),
    watchLanguages: s.watchLanguages === "english" || Array.isArray(s.watchLanguages) ? s.watchLanguages : "all",
    stripBlankConfigKeys: s.stripBlankConfigKeys !== false,
  };
}

/** 校验：版本、颜色、时间部件的键、AOD 覆盖的 id。返回 `{ok, errors}`。 */
export function validateDesignState(state) {
  const errors = [];
  const s = state || {};
  if (s.version !== STUDIO_SCHEMA_VERSION) errors.push(`version 必须是 ${STUDIO_SCHEMA_VERSION}`);
  for (const key of ["accentColor", "backgroundColor"]) {
    if (!HEX.test(String(s[key] || ""))) errors.push(`${key} 必须是 #rrggbb`);
  }
  for (const part of Object.keys(s.timeStyles || {})) {
    if (!TIME_PARTS.includes(part)) errors.push(`未知时间部件 ${part}`);
    const color = s.timeStyles[part]?.color;
    if (color !== undefined && !HEX.test(String(color))) errors.push(`timeStyles.${part}.color 非法`);
  }
  for (const comp of s.modeDesigns?.aod?.components || []) {
    if (!comp || typeof comp.id !== "string") errors.push("AOD 覆盖缺少 id");
  }
  return { ok: errors.length === 0, errors };
}

export function isHexColor(value) {
  return HEX.test(String(value || ""));
}
