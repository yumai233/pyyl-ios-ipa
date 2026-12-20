/* ============================================================
   studio/buildInput — 设计状态 → build 输入片段（P21）
   ------------------------------------------------------------
   与 P17 的适配层互补：P17 把「我们的 design.json」变成 config 文本；
   这里只处理**模板项目的设计状态**（颜色 / 可选槽开关 / 文本编辑 / 空键策略），
   输出 `{ configOverrides, configTextEdits, stripBlankConfigKeys }`，
   交给 `buildWatchfaceArchive` 的 `WatchfaceBuildInput`。
   ============================================================ */
import { COROS_CONFIG_DELETE_VALUE } from "../archiveConfig.mjs";
import { isHexColor } from "./designState.mjs";
import { animationConfigValues } from "../../editor/AnimationModel.mjs";
import { composeStudioTimeStyles } from "./timeStyles.mjs";

/**
 * 某一分辨率的 config 覆盖（只写有变化的键）。
 * @param {object} design
 * @param {number} screen
 * @returns {Array<{path:string, values:Record<string,string>}>}
 */
export function studioOverridesForScreen(design, screen, { deferTimeStyles = false } = {}) {
  const px = Number(screen);
  if (!Number.isFinite(px) || px <= 0) throw new Error("studioOverridesForScreen: screen 非法");
  if (Object.keys(design?.timeStyles || {}).length && !deferTimeStyles) {
    throw new Error("STUDIO_ARCHIVE_REQUIRED: 时间颜色/字模必须带真实模板 ZIP 合成，不能只写 config 颜色键");
  }
  const values = {};
  for (const [part, style] of Object.entries(design?.dateStyles || {})) {
    if (style?.color && isHexColor(style.color)) values[`english_date_${part}_font_color`] = style.color;
  }
  for (const [type, enabled] of Object.entries(design?.controlComplicationEnabled || {})) {
    if (enabled === false) values[`control_${type}_rect`] = COROS_CONFIG_DELETE_VALUE;
  }
  return Object.keys(values).length ? [{ path: `watchface_${px}x${px}/config.txt`, values }] : [];
}

function layoutOverrides(design, overrides) {
  const layouts = design.sourceLayouts || [];
  const master = Math.max(0,...layouts.map(l=>l.screen));
  if (!master) return overrides;
  for (const layout of layouts) {
    for (const aod of [false,true]) {
      const config = aod ? layout.aod : layout.config;
      if (!config) continue;
      const edits = aod ? (design.modeDesigns?.aod?.components || []) :
        Object.entries(design.layoutOffsets || {}).map(([id,v])=>({...v,id}));
      const values = {};
      if (design.animation && (!aod || Object.keys(config).length)) {
        const anim = design.animation;
        const fields = animationConfigValues(anim, layout.screen/master);
        for (const [key,value] of Object.entries(fields)) {
          values[key] = !aod && anim.enabled && anim.frames?.length ? value : COROS_CONFIG_DELETE_VALUE;
        }
      }
      for (const {id,dx,dy} of edits) {
        const x = Math.round((Number(dx)||0)*layout.screen/master);
        const y = Math.round((Number(dy)||0)*layout.screen/master);
        if (!x && !y) continue;
        const part = /^(hour|minute|second)s?$/.exec(id)?.[1];
        const control = /^control[.](\w+)$/.exec(id)?.[1];
        const prefix = control === 'heartRate' ? 'hr' : control;
        const keys = part ? ['high_pos','low_pos','pos'].map(k=>'time_'+part+'_'+k) :
          prefix ? ['control_'+prefix+'_icon_pos'] : [];
        for (const key of keys) {
          const pos = /^\{\s*(-?\d+)\s*,\s*(-?\d+)\s*\}$/.exec(config[key]);
          if (pos) values[key] = '{'+(+pos[1]+x)+','+(+pos[2]+y)+'}';
        }
      }
      if (!Object.keys(values).length) continue;
      const path = layout.dir + (aod ? '/AODconfig.txt' : '/config.txt');
      const existing = overrides.find(v=>v.path===path);
      if (existing) Object.assign(existing.values,values);
      else overrides.push({path,values});
    }
  }
  return overrides;
}

/** 完整片段（P17 的适配层可以直接把它并进 input）。 */
export function studioBuildInputFragment(design, screen, options = {}) {
  return {
    configOverrides: layoutOverrides(design,studioOverridesForScreen(design, screen, options)),
    configTextEdits: { ...(design?.configTextEdits || {}) },
    stripBlankConfigKeys: design?.stripBlankConfigKeys !== false,
  };
}

/**
 * The actual archive boundary: keep the UI-facing edit object, and expose the
 * array shape consumed by buildWatchfaceArchive (archive/config.ts).
 */
export function studioBuildInputForArchive(design, screen, base = {}, archive = null) {
  const hasTimeStyles = Object.keys(design?.timeStyles || {}).length > 0;
  if (hasTimeStyles && !archive) {
    throw new Error("STUDIO_ARCHIVE_REQUIRED: 时间样式导出需要原始模板 ZIP");
  }
  const fragment = studioBuildInputFragment(design, screen, { deferTimeStyles: hasTimeStyles });
  const time = hasTimeStyles
    ? composeStudioTimeStyles(archive, design.timeStyles, { fontFamily: design?.fontFamily || "" })
    : { configOverrides: [], assetReplacements: [] };
  const configs = new Map();
  for (const override of [...(base.configOverrides || []), ...fragment.configOverrides, ...time.configOverrides]) {
    configs.set(override.path, { ...(configs.get(override.path) || {}), ...(override.values || {}) });
  }
  const sprites = new Map();
  for (const asset of [...(base.assetReplacements || []), ...time.assetReplacements]) sprites.set(asset.path, asset);
  return {
    ...base,
    configOverrides: [...configs].map(([path, values]) => ({ path, values })),
    assetReplacements: [...sprites.values()],
    configTextReplacements: Object.entries(fragment.configTextEdits).map(([path, text]) => ({ path, text })),
    stripBlankConfigKeys: fragment.stripBlankConfigKeys,
  };
}

/**
 * **未接的部分**（不许静默跳过）：C-LINK 的 watchfaceStudio 还有这些能力，
 * 它们分别落在后面的提示词里：
 */
export const TODO_NOT_PORTED = Object.freeze([
  "watchfaceCompose / background / sprites / artwork 渲染（P22）",
  "nativeData / nativeDataParts / 图表页渲染（P23/P26）",
  "控件槽图标几何与空白键（P24）——空键清理已有，图标几何未接",
  "字体体系（模板字模/本地/官方/Google/快照）（P25）",
  "动画帧与 AOD 合成（P22/P26）",
  "模拟器状态推进（P47）",
  "Worker 化渲染（P28）",
  "编辑器 UI ↔ engine（P29）、切预览与删旧渲染（P30）",
  "与 C-LINK 的 watchface-studio*.mjs 全量测试对齐（本轮只对齐「打开/图层/编辑/输入」四类）",
]);
