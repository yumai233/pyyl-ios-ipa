/* ============================================================
   R04 · 图层能力位（决定检查器显示哪些区块、哪些控件可点）
   ------------------------------------------------------------
   上游口径：`CorosLink-0.1.68/src/watchfaces/watchfaceEditorModel.ts:69-86`
   `EditorLayerCapabilities` —— **字段名一个都不改**（R08/R09 按字段名写）。

   但取值来源与上游不同，这是有意的：
     · 上游的能力位由**模板元素**决定（`capabilitiesForGroup`，:174-251：date 层 font=false，
       因为日期是固件用自带数字精灵画的）；
     · 我们的组件是**自绘**的（R03），`date` 也吃 style.fontFamily/fontSize
       ⇒ 能力位以 R02 注册表 `COMPONENTS[].capabilities` 为准。
   两边都是"一份真源"，差别在真源属于谁；逐条对照见 `docs/R04-STATUS.md` §5。

   ★归一化：R02 注册表是**稀疏**的（只写真 true 的键），上游类型是**必填四键**。
     图层侧统一输出**全键布尔矩阵**（缺键 = false）——R08/R09 只读图层，
     读到的永远是 12 个布尔，不会出现"这个类型偏偏 undefined"的第二种形状。
   ============================================================ */

import { COMPONENT_BY_TYPE, DESIGN_CAPABILITY_KEYS } from "./DesignComponents.mjs";

/**
 * 检查器区块 id —— 逐字取上游 `watchfaceInspectorSections.ts:82-133` 的装配顺序，
 * 只去掉两个**工程级**区块（`config` / `archive`，它们在属性面板的 Project 页签，不属于图层）。
 */
export const INSPECTOR_LAYER_SECTIONS = [
  "layer", "transform", "appearance", "assets", "stroke", "specific", "effects", "advanced",
];

/**
 * 能力位 → 它点亮哪个检查器区块（R04 §2.2「每一个能力位都写清它对应检查器里的哪个区块」）。
 * 这张表是 R08 的唯一依据：**能力位为 false 的区块不装配**（`watchfaceInspectorSectionPlan` 的 has* 就是这些位）。
 * 键集合由 `test/fx752` ③ 与 `DESIGN_CAPABILITY_KEYS` 双向钉住（少一个 = 有能力的位没有区块，多一个 = 幽灵区块）。
 */
export const CAPABILITY_SECTIONS = {
  position: "transform",   // Transform：X/Y（上游写 design.layoutOffsets）
  scale: "transform",      // Transform：缩放
  rotate: "transform",     // Transform：旋转
  resize: "transform",     // Transform：宽高手柄
  crop: "transform",       // Transform：裁切框
  skew: "transform",       // Transform：斜切（上游 skew 上限 ±80°）
  color: "appearance",     // Appearance：颜色
  opacity: "appearance",   // Appearance：不透明度（上游给**每一层**都补了 opacity:true，:836-842）
  font: "specific",        // specific：主题由 kind 决定 —— 文字族 = Typography（inspectorSections.ts:48-80）
  stroke: "stroke",        // Stroke：描边
  effects: "effects",      // Effects：默认折叠（WATCHFACE_INSPECTOR_DEFAULT_OPEN.effects=false）
  grouping: "layer",       // Layer：组（成组/取消成组）
};

function allFalse() {
  const caps = {};
  for (const key of DESIGN_CAPABILITY_KEYS) caps[key] = false;
  return caps;
}

/** 全部能力位为 false 的基线（上游 `NO_CAPABILITIES`，:122-127）。 */
export const NO_CAPABILITIES = Object.freeze(allFalse());

/**
 * 背景层的能力位。
 * 上游背景是 `NO_CAPABILITIES + stroke(有美术时) + opacity`（:817-834），因为它的画面就是那张美术图；
 * 我们的背景是**色 + 图 + zoom**（R01 §4.2），所以 color/opacity 为真。
 * `scale` 刻意**不给**：zoom 是"照片放大倍数"不是图层缩放，混用会让检查器显示两个改同一件事的滑杆。
 * 换图/缩放归 Background 区块（R08），不占能力位。
 */
export const BACKGROUND_CAPABILITIES = Object.freeze({
  ...allFalse(),
  color: true,
  opacity: true,
});

/**
 * 某类型的**完整**能力位矩阵（12 个布尔）。
 * @param {string} type `DESIGN_COMPONENT_TYPES` 之一，或 `"background"`
 * @returns {Record<string, boolean>|null} 未登记的类型返回 null（**不猜**一组默认能力位）
 */
export function capabilitiesForType(type) {
  if (type === "background") return { ...BACKGROUND_CAPABILITIES };
  const def = COMPONENT_BY_TYPE[String(type)];
  if (!def) return null;
  const caps = allFalse();
  for (const key of DESIGN_CAPABILITY_KEYS) caps[key] = def.capabilities?.[key] === true;
  // 上游对这一条态度是"每层都有不透明度"（:836-842 的 map）；我们的注册表也全都写了。
  // 若某天新类型的注册表漏写，这里补齐比让 R08 少一个滑杆更诚实 —— 但判据 ③ 会先把漏写抓出来。
  caps.opacity = true;
  return caps;
}

/** FX-1942：把图层的 `kind`（sprite / backgroundElement / nativeData）折算成编辑器组件类型。
 *  唯一映射：别的模块不要再各写一份三元表达式。 */
export function mappedComponentType(kind) {
  const k = String(kind || "");
  return k === "sprite" ? "image" : k === "backgroundElement" ? "shape" : k === "nativeData" ? "number" : k;
}

/** 图层的能力位（`layer.kind` 就是类型；背景层 kind === "background"）。 */
export function capabilitiesForLayer(layer) {
  /* FX-1276：三类层的 `kind` 是 sprite/backgroundElement/nativeData，不是组件类型；
     优先用它自带的 capabilities（投影时按真实组件类型算好的）。 */
  if (layer && layer.capabilities && typeof layer.capabilities === "object") return layer.capabilities;
  const mapped = mappedComponentType(layer?.kind);
  return capabilitiesForType(mapped);
}

/** 为真的能力位（按 `DESIGN_CAPABILITY_KEYS` 顺序）。dump 与判据用，别在 UI 里自己 `Object.keys`。 */
export function capabilityKeys(caps) {
  return DESIGN_CAPABILITY_KEYS.filter((key) => caps?.[key] === true);
}

/** 某个能力位在哪个检查器区块（未登记返回 null —— R08 读到 null 就该报错，不该静默显示）。 */
export function sectionForCapability(capability) {
  return Object.prototype.hasOwnProperty.call(CAPABILITY_SECTIONS, capability)
    ? CAPABILITY_SECTIONS[capability]
    : null;
}

/** 这一层要装配哪些检查器区块（去重、按 `INSPECTOR_LAYER_SECTIONS` 顺序）。
 *  `layer` 区块恒在（上游 :85-91：Layer 永远第一块）。 */
export function inspectorSectionsForLayer(layer) {
  const caps = capabilitiesForLayer(layer) ?? allFalse();
  const wanted = new Set(["layer", "specific"]);
  for (const key of capabilityKeys(caps)) {
    const section = sectionForCapability(key);
    if (section) wanted.add(section);
  }
  return INSPECTOR_LAYER_SECTIONS.filter((id) => wanted.has(id));
}
