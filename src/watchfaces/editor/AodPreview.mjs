/* ============================================================
   AodPreview — G37：息屏预览的“包内真实画面”唯一视图
   ------------------------------------------------------------
   编译链对 AOD 的东西（`DesignCorosCompile` + 浏览器 `bakeAodStaticForPublish` 实测）：
     ① 背景：有 `modeOverrides.aod.background` 就**原样用**；没有就是**纯黑**
        （FX-1227：不再把亮屏背景压暗）；
     ② 固件层：time / analog / number / heartRate / date / battery / progress / stateIcon；
     ③ 烘焙层（text / image / shape）：随包烘进 **AODbg.png**（FX-1918 / FX-2633），
        不是亮屏 background.png；预览必须保留它们，才能和手表息屏一致。
     ④ 前景图组件（binding.layer=foreground / style.foreground）不进 AOD 背景，
        也不是 AOD 专属前景元数据（AOD 前景只认 modeOverrides.aod.foreground），
        与编译链同口径排除。
   以前注释写「烘焙层不进 AOD」是 FX-1918 之前的口径 —— 现在编译已烘 AODbg，
   预览再丢就会「编辑时有字/图形，装上手表息屏只剩纯色」（站长 2026-12-17 实测）。
   本模块把这几件事收成一份纯函数，主预览 / 导出预览 / test/parity 共用。
   ============================================================ */
import { applyModeOverrides } from "./DesignModes.mjs";
import { cloneDeep } from "./SafeClone.mjs";

/** 编译端 `BAKE_TYPES` 的同一份（这些层会烘进 AODbg.png）。 */
export const AOD_BAKED_TYPES = Object.freeze(["text", "image", "shape"]);

const isForegroundImage = (component) => component
  && component.type === "image"
  && (String(component?.binding?.layer || "") === "foreground" || component?.style?.foreground === true);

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
 * @returns {object} 克隆后的设计（不改设计稿）
 */
export function aodPreviewDesign(design, { onlySelected } = {}) {
  /* V2-14：调用方不显式传 onlySelected 时，沿用设计稿的 onlySelected 口径
     （与 DesignCorosCompile 的 aodOnlySelected 完全一致，避免预览/编译分叉）。 */
  const only = onlySelected === true
    || (onlySelected === undefined && design?.modeOverrides?.aod?.onlySelected === true);
  const applied = applyModeOverrides(design, "aod");
  const view = applied === design ? cloneDeep(design) : applied;
  /* ① 背景：没有专属背景 = 纯黑（与 AODbg 的 solidPng(#000000) 一致）。 */
  if (!aodHasOwnBackground(design)) {
    view.background = { color: "#000000", opacity: 1 };
  }
  /* FX-1224：只显示 AOD 覆盖里明确保留的层。 */
  if (only) {
    const keep = new Set(
      (design?.modeOverrides?.aod?.components || [])
        .filter((item) => item && item.visible !== false)
        .map((item) => String(item.id || "")),
    );
    view.components = (view.components || []).filter((component) => keep.has(String(component?.id || "")));
  }
  /* ④ 前景图组件不进 AOD（与 bakeAodStaticForPublish / renderFullBake 同口径）；
     烘焙层 text/image/shape 保留 —— 编译会把它们烘进 AODbg.png。 */
  view.components = (view.components || []).filter((component) => !isForegroundImage(component));
  if (Array.isArray(view.sprites)) view.sprites = view.sprites.filter((component) => !isForegroundImage(component));
  if (Array.isArray(view.backgroundElements)) view.backgroundElements = view.backgroundElements.filter((component) => !isForegroundImage(component));
  delete view.animation;
  delete view.exerciseSeparator;
  return view;
}
