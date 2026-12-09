/* ============================================================
   AodPreview — G37：息屏预览的“包内真实画面”唯一视图
   ------------------------------------------------------------
   编译链对 AOD 只有三种东西（`DesignCorosCompile` 实测）：
     ① 背景：有 `modeOverrides.aod.background` 就**原样用**；没有就是**纯黑**
        （FX-1227：不再把亮屏背景压暗）；
     ② 固件层：time / analog / number / heartRate / date / battery / progress / stateIcon；
     ③ 烘焙层（text / image / shape）：**不进 AOD**（它们只在亮屏 background.png 里）。

   以前编辑器预览是“亮屏画面 + 45% 黑”：
     · 没有 AOD 背景时会压暗亮屏彩色底（表上是黑）；
     · 有 AOD 背景时会把专属背景也压暗（编译原样用）；
     · 烘焙文字/图片/形状会出现在息屏预览里（表上没有）。
   本模块把这三件事收成一份纯函数，主预览 / 导出预览 / test/parity 共用。
   ============================================================ */
import { applyModeOverrides } from "./DesignModes.mjs";

/** 编译端 `BAKED_TYPES` 的同一份（AOD 不包含它们）。 */
export const AOD_BAKED_TYPES = Object.freeze(["text", "image", "shape"]);

const BAKED = new Set(AOD_BAKED_TYPES);

/** 是否给了 AOD 专属背景（非黑色才算；纯黑与默认黑等价）。 */
export function aodHasOwnBackground(design) {
  const bg = design?.modeOverrides?.aod?.background;
  if (!bg || typeof bg !== "object") return false;
  if (bg.imageId) return true;
  const color = String(bg.color || "").trim().toLowerCase();
  return Boolean(color && color !== "#000000" && color !== "0x000000");
}

/**
 * AOD 预览视图：与编译链同一条判定。
 * @param {object} design
 * @param {{onlySelected?:boolean}} [options]
 * @returns {object} 克隆后的视图（不改设计稿）
 */
export function aodPreviewDesign(design, { onlySelected = false } = {}) {
  const applied = applyModeOverrides(design, "aod");
  const view = applied === design ? structuredClone(design) : applied;
  /* ① 背景：没有专属背景 = 纯黑（与 AODbg 的 solidPng(#000000) 一致）。 */
  if (!aodHasOwnBackground(design)) {
    view.background = { color: "#000000", opacity: 1 };
  }
  /* FX-1224：只显示 AOD 覆盖里明确保留的层。 */
  if (onlySelected) {
    const keep = new Set(
      (design?.modeOverrides?.aod?.components || [])
        .filter((item) => item && item.visible !== false)
        .map((item) => String(item.id || "")),
    );
    view.components = (view.components || []).filter((component) => keep.has(String(component?.id || "")));
  }
  /* ③ 烘焙层不进 AOD（含三类投影层）；亮屏专用的动画 / 运动分隔也不在 AOD。 */
  const dropBaked = (component) => BAKED.has(String(component?.type || ""));
  view.components = (view.components || []).filter((component) => !dropBaked(component));
  if (Array.isArray(view.sprites)) view.sprites = view.sprites.filter((component) => !dropBaked(component));
  if (Array.isArray(view.backgroundElements)) view.backgroundElements = view.backgroundElements.filter((component) => !dropBaked(component));
  delete view.animation;
  delete view.exerciseSeparator;
  return view;
}
