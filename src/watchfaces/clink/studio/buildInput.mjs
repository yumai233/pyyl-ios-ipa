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

/**
 * 某一分辨率的 config 覆盖（只写有变化的键）。
 * @param {object} design
 * @param {number} screen
 * @returns {Array<{path:string, values:Record<string,string>}>}
 */
export function studioOverridesForScreen(design, screen) {
  const px = Number(screen);
  if (!Number.isFinite(px) || px <= 0) throw new Error("studioOverridesForScreen: screen 非法");
  const values = {};
  for (const [part, style] of Object.entries(design?.timeStyles || {})) {
    if (style?.color && isHexColor(style.color)) values[`time_${part}_font_color`] = style.color;
  }
  for (const [part, style] of Object.entries(design?.dateStyles || {})) {
    if (style?.color && isHexColor(style.color)) values[`english_date_${part}_font_color`] = style.color;
  }
  for (const [type, enabled] of Object.entries(design?.controlComplicationEnabled || {})) {
    if (enabled === false) values[`control_${type}_rect`] = COROS_CONFIG_DELETE_VALUE;
  }
  return Object.keys(values).length ? [{ path: `watchface_${px}x${px}/config.txt`, values }] : [];
}

/** 完整片段（P17 的适配层可以直接把它并进 input）。 */
export function studioBuildInputFragment(design, screen) {
  return {
    configOverrides: studioOverridesForScreen(design, screen),
    configTextEdits: { ...(design?.configTextEdits || {}) },
    stripBlankConfigKeys: design?.stripBlankConfigKeys !== false,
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
