/* ============================================================
   DesignModes —— FX-1197：亮屏 / 息屏（AOD）两套布局的唯一合并口径
   ------------------------------------------------------------
   站长（2026-11-11）：「希望息屏有一个编辑模式、亮屏一个编辑模式，跟 Link 一样」。
   Link 的产物里 `config.txt` 与 `AODconfig.txt` 是**两份独立的元素布局**；
   我们的设计稿只有一份 `design.components`，AOD 差异写在
   `design.modeOverrides.aod.components[]`（内核命令 `set_mode_overrides`）。

   本模块把「设计稿 + AOD 覆盖」合并成**某一模式下的可渲染/可编译设计**：
     · visible / opacity：已有口径（FX-1170）
     · box / style / rotation：本轮新增（AOD 可以有自己的位置、大小、字体、颜色）
   预览与编译必须走同一个函数，否则「预览一个样、表上另一个样」。

   ⚠ 纯函数、返回深拷贝；不改入参。`mode !== "aod"` 原样返回（亮屏就是设计稿本身）。
   ============================================================ */
import { supportsRotation } from "./DesignComponents.mjs";
import { cloneDeep } from "./SafeClone.mjs";

export const MODE_IDS = Object.freeze(["normal", "aod"]);

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * 设计稿 → 某一模式的完整设计。
 * @param {object} design
 * @param {"normal"|"aod"|string} mode
 * @returns {object} 合并后的设计（深拷贝；无覆盖时返回原对象）
 */
export function applyModeOverrides(design, mode) {
  if (!isObject(design)) return design;
  if (String(mode || "normal") !== "aod") return design;
  const list = design?.modeOverrides?.aod?.components;
  const aodBackground = design?.modeOverrides?.aod?.background;
  const hasComponents = Array.isArray(list) && list.length > 0;
  if (!hasComponents && !isObject(aodBackground)) return design;
  const byId = new Map();
  for (const item of Array.isArray(list) ? list : []) {
    if (isObject(item) && typeof item.id === "string") byId.set(item.id, item);
  }
  const out = cloneDeep(design);
  /* FX-1199：AOD 可以有**自己的背景**（Link 的 AOD 专属位图/底色）。 */
  if (isObject(aodBackground)) out.background = { ...(out.background || {}), ...aodBackground };
  if (!byId.size) return out;
  const baseIds = new Set();
  for (const component of out.components || []) {
    baseIds.add(String(component?.id || ""));
    const override = byId.get(component?.id);
    if (!override) continue;
    if (override.visible === false) component.visible = false;
    else if (override.visible === true) component.visible = true;
    if (Number.isFinite(Number(override.opacity))) {
      component.opacity = Math.max(0, Math.min(1, Number(override.opacity)));
    }
    if (isObject(override.box)) component.box = { ...(component.box || {}), ...override.box };
    if (isObject(override.binding)) {
      const nextBinding = { ...(component.binding || {}) };
      for (const [key, value] of Object.entries(override.binding)) {
        if (value === null) delete nextBinding[key];
        else nextBinding[key] = value;
      }
      component.binding = nextBinding;
    }
    if (isObject(override.style)) {
      const baseStyle = isObject(component.style) ? component.style : {};
      /* FX-2704：覆盖样式里显式写 `null` = 清掉亮屏继承来的字段（例如息屏从官方字模切到开源字体、
         关掉描边/阴影）。以前直接 spread 合并会把旧键留下，预览/表上仍是亮屏的字体或效果。 */
      const nextStyle = { ...baseStyle };
      const baseIcons = isObject(baseStyle.controlIcons) ? baseStyle.controlIcons : null;
      const baseOfficial = isObject(baseStyle.officialFont) ? baseStyle.officialFont : null;
      for (const [key, value] of Object.entries(override.style)) {
        if (key === "controlIcons") {
          if (value === null) { delete nextStyle.controlIcons; continue; }
          if (isObject(value)) nextStyle.controlIcons = { ...(baseIcons || {}), ...value };
          continue;
        }
        if (key === "officialFont") {
          if (value === null) { delete nextStyle.officialFont; continue; }
          if (isObject(value)) nextStyle.officialFont = { ...(baseOfficial || {}), ...value };
          continue;
        }
        if (value === null) { delete nextStyle[key]; continue; }
        nextStyle[key] = value;
      }
      component.style = nextStyle;
    }
    if (Number.isFinite(Number(override.rotation)) && supportsRotation(component?.type)) {
      component.rotation = Number(override.rotation);
    }
  }
  /* FX-1661：AOD 专属组件（完整对象，带 type/box）只在息屏出现。
     以前 modeOverrides 只能“覆盖已有组件”，所以息屏不能拥有亮屏没有的图标/数值；
     Link 的 config.txt 与 AODconfig.txt 是两份独立布局，这里补上这一层。 */
  for (const override of byId.values()) {
    if (baseIds.has(String(override.id || ""))) continue;
    if (!isObject(override) || typeof override.type !== "string" || !isObject(override.box)) continue;
    out.components.push(cloneDeep(override));
  }
  return out;
}

/** 某个元素在 AOD 下的覆盖（没有就返回 null）。 */
export function aodOverrideOf(design, id) {
  const list = design?.modeOverrides?.aod?.components;
  if (!Array.isArray(list)) return null;
  return list.find((item) => item && item.id === id) || null;
}

/**
 * FX-1204：清掉「指向已删组件」的 AOD 覆盖（纯函数，不改入参）。
 *
 * 为什么会需要它：组件被删掉时内核会顺手清覆盖，但**老草稿**（或旧版本客户端
 * 写出来的 design）仍可能留着孤儿覆盖。发布校验器会整单拒收：
 *   `[MODE_COMPONENT_UNKNOWN_ID] design/modeOverrides/aod/components/c_text_5: 覆盖了不存在的组件`
 * 一旦发生，用户在自己手表上试戴的整条路就断了 —— 所以在**打开草稿**与**发布前**
 * 各修一次，而不是让用户自己去找那条看不见的覆盖。
 *
 * 只清组件覆盖，不动 `modeOverrides.aod.background`（息屏背景是独立设置，
 * 组件覆盖清空后它仍然有效）。重复 id 也只留第一条。
 *
 * @returns {{design:object, removed:number}} 没东西可清时 design 原样返回（引用相等）
 */
export function pruneStaleModeOverrides(design) {
  if (!isObject(design) || !isObject(design.modeOverrides)) return { design, removed: 0 };
  const ids = new Set(
    (Array.isArray(design.components) ? design.components : [])
      .map((component) => (isObject(component) ? component.id : null))
      .filter((id) => typeof id === "string" && id),
  );
  let removed = 0;
  let changed = false;
  const modes = {};
  for (const [mode, block] of Object.entries(design.modeOverrides)) {
    if (!isObject(block) || !Array.isArray(block.components)) { modes[mode] = block; continue; }
    const seen = new Set();
    const kept = block.components.filter((item) => {
      const id = isObject(item) && typeof item.id === "string" ? item.id : "";
      /* FX-1661：带 type/box 的完整对象 = AOD 专属组件，不是“孤儿覆盖”，必须保留。 */
      const aodOnly = isObject(item) && typeof item.type === "string";
      if (!id || (!ids.has(id) && !aodOnly) || seen.has(id)) { removed += 1; return false; }
      seen.add(id);
      return true;
    });
    const next = kept.length === block.components.length ? block : { ...block, components: kept };
    if (next !== block) changed = true;
    modes[mode] = next;
  }
  if (!changed) return { design, removed: 0 };
  return { design: { ...design, modeOverrides: modes }, removed };
}

/**
 * 一个元素在 AOD 下是否真的与亮屏不同（用于界面上标「已单独调整」）。
 * 只比较我们能编辑的字段：位置/样式/旋转/可见/透明度。
 */
export function aodDiffers(design, id) {
  const base = (design?.components || []).find((c) => c && c.id === id);
  const override = aodOverrideOf(design, id);
  if (!base || !override) return false;
  if (override.visible === false && base.visible !== false) return true;
  if (Number.isFinite(Number(override.opacity)) && Number(override.opacity) !== Number(base.opacity ?? 1)) return true;
  if (supportsRotation(base.type) && Number.isFinite(Number(override.rotation)) && Number(override.rotation) !== Number(base.rotation ?? 0)) return true;
  if (isObject(override.box)) {
    for (const key of ["x", "y", "w", "h"]) {
      if (override.box[key] != null && Number(override.box[key]) !== Number(base.box?.[key])) return true;
    }
  }
  if (isObject(override.binding)) {
    for (const [key, value] of Object.entries(override.binding)) {
      if (key === "controlSlots" && Array.isArray(value)) continue;
      if (JSON.stringify(value) !== JSON.stringify(base.binding?.[key])) return true;
    }
  }
  if (isObject(override.style)) {
    for (const [key, value] of Object.entries(override.style)) {
      if (key === "officialFont" && isObject(value)) {
        if (String(value.id || "") !== String(base.style?.officialFont?.id || "")) return true;
        continue;
      }
      if (key === "controlIcons" && isObject(value)) {
        const baseIcons = isObject(base.style?.controlIcons) ? base.style.controlIcons : {};
        for (const [metric, spec] of Object.entries(value)) {
          if (JSON.stringify(spec) !== JSON.stringify(baseIcons[metric])) return true;
        }
        continue;
      }
      if (JSON.stringify(value) !== JSON.stringify(base.style?.[key])) return true;
    }
  }
  return false;
}
