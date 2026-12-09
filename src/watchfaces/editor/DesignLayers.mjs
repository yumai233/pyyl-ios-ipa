/* ============================================================
   R04 · 图层模型：设计态 → 图层面板要看的那张清单
   ------------------------------------------------------------
   移植自 `CorosLink-0.1.68/src/watchfaces/watchfaceEditorModel.ts:289-843` 的 `deriveEditorLayers`。

   ★输入变了，这是本轮最重要的一次判断：
     上游的图层是**模板里真实存在的固件元素**（`LAYER_ORDER` 那张 group 清单，:130-150）——
     "枚举出来，绝不发明"（:44-49 原文）。我们没有模板：R01 的 `design.json` 就是全部真相，
     一个组件就是一层。所以这里**逐组件**产层，而不是按固件键猜。
     照搬上游那张 `LAYER_ORDER` 会造出十几种我们永远画不出来的层（arcCut / configAsset / ampm…），
     检查器里全是点不动的空壳 —— 那是功能说谎，不是"图层多"。

   ★顺序：面板序 = 绘制序的**严格反向**（前 → 后），且**复用** R03 的 `orderComponentsForPaint`
     （`DesignRender.mjs:73-81` 是唯一一份排序实现，这里不排第二遍）。
     背景层恒在最后（最底）。

   ★不删层：隐藏的、`box` 坏掉的组件都留在清单里（上游 `watchfaceEditorLayerIsListed` 的用意，
     `watchfaceEditorVisibility.ts:33-63`：删掉就等于删掉用户唯一的恢复入口）。
   ============================================================ */

import { DESIGN_MASTER, DESIGN_COMPONENT_TYPES } from "./DesignSchema.mjs";
import { COMPONENT_BY_TYPE, supportsRotation } from "./DesignComponents.mjs";
import { orderComponentsForPaint } from "./DesignRender.mjs";
import { capabilitiesForType } from "./DesignLayerCapabilities.mjs";
import { boundsFromBox, boxFromBounds, rotatedCenterBounds } from "./DesignHitTest.mjs";
import { LAYER_CLASSES, layerClassOfComponent, withProjectedLayers } from "./DesignLayerModel.mjs";

/**
 * 图层 kind 的合法取值 = **组件枚举 + 三类层 + 背景**。
 * FX-1273：`sprite / backgroundElement / nativeData` 是三类层的 kind（由 `DesignLayerModel` 投影）。
 */
export const EDITOR_LAYER_KINDS = [...DESIGN_COMPONENT_TYPES, ...LAYER_CLASSES, "background"];

/**
 * 面板分组 —— 上游文档 `docs/watch-face-studio.md:169-171` 点名的五组
 * （"grouped (for example **Time**, **Components**, **Indicators**, **Metrics**, **Background**)"）。
 *
 * ⚠ 这是**图层面板**的分组，和 R02 注册表的 `category`（**组件箱** Add 菜单的分组，上游 doc :210-216）
 *   是两张不同的表 —— 上游也是两套（面板五组 vs Add 菜单八个分类），因为它们是两个界面在回答两个问题。
 *   两张表都在自己那一个模块里，不许互相代替：R09 读这张，R09 的组件箱读 `componentCategoryLabels()`。
 *
 * `types` 必须覆盖 `DESIGN_COMPONENT_TYPES` **恰好一次**（判据 ①；漏一个 = 那个组件在面板里无家可归）。
 */
export const LAYER_GROUPS = [
  { id: "time", label: "时间", types: ["time", "analog"], kinds: [] },
  { id: "metrics", label: "指标", types: ["number", "heartRate", "date"], kinds: ["nativeData"] },
  { id: "indicators", label: "指示器", types: ["battery", "progress", "stateIcon"], kinds: [] },
  { id: "components", label: "组件", types: ["text", "image", "shape"], kinds: [] },
  /* FX-1273：精灵归「美术」；背景元素归「背景」（一张表，不再另写 LAYER_CLASS_GROUP）。 */
  { id: "artwork", label: "美术", types: [], kinds: ["sprite"] },
  { id: "background", label: "背景", types: [], kinds: ["backgroundElement"] },
];

/** 面板从上到下的组序（R09 只遍历这个，别自己排）。 */
export const LAYER_GROUP_IDS = LAYER_GROUPS.map((group) => group.id);

const GROUP_BY_ID = new Map(LAYER_GROUPS.map((group) => [group.id, group]));
const GROUP_BY_TYPE = new Map();
const GROUP_BY_KIND = new Map();
for (const group of LAYER_GROUPS) {
  for (const type of group.types) GROUP_BY_TYPE.set(type, group.id);
  for (const kind of group.kinds || []) GROUP_BY_KIND.set(kind, group.id);
}

/** 组件类型（或三类层 kind）→ 面板分组 id。未登记返回 null（**不猜**一个默认组）。 */
export function groupOfType(type) {
  const key = String(type);
  return GROUP_BY_TYPE.get(key) ?? GROUP_BY_KIND.get(key) ?? null;
}

/** 分组 id → 界面标签（未登记返回 null）。 */
export function groupLabel(groupId) {
  return GROUP_BY_ID.get(String(groupId))?.label ?? null;
}

/**
 * 组件在画布上的包围盒：`box` 的中心 + 旋转 → 轴对齐外接盒。`box` 不合法返回 null。
 * ★R05 的布局命令（`place_layers` / `align_layers` / `distribute_layers`）也用这一份 ——
 *   面板显示的范围与吸附/对齐算的范围必须是同一块区域，否则会出现"看着对不齐、点了却对齐了"。
 */
export function componentBounds(component) {
  const box = boundsFromBox(component?.box);
  if (!box) return null;
  /* FX-1234：固件组件的旧 rotation 是死数据，不参与包围盒/吸附/命中。
     只有烘焙类（注册表 capabilities.rotate）才真的转。 */
  const rotation = supportsRotation(component?.type) && Number.isFinite(component?.rotation) ? component.rotation : 0;
  if (!rotation) return box;
  const width = box.x1 - box.x0;
  const height = box.y1 - box.y0;
  return rotatedCenterBounds(
    box.x0 + width / 2,
    box.y0 + height / 2,
    width,
    height,
    rotation,
  );
}

function componentLayer(component, z) {
  const id = String(component?.id ?? "");
  const type = String(component?.type ?? "");
  const layerClass = layerClassOfComponent(component);
  const kind = layerClass === "component" ? type : layerClass;
  const def = COMPONENT_BY_TYPE[type];
  const bounds = componentBounds(component);
  const name = typeof component?.name === "string" && component.name.trim()
    ? component.name
    : (def?.label ?? id);
  return {
    id,
    name,
    kind,
    /** FX-1273：`component` = 普通组件；其余三类来自 `design.sprites/...` 的投影。 */
    layerClass,
    sourceLayerId: component?.sourceLayerId ? String(component.sourceLayerId) : null,
    group: groupOfType(kind),
    componentId: id,
    z,
    visible: component?.visible !== false,
    locked: component?.locked === true,
    /** `present` = 这一层现在画得出东西（`box` 合法）。不合法也**照样列出来**，见文件头。 */
    present: bounds !== null,
    bounds,
    rotation: supportsRotation(type) && Number.isFinite(component?.rotation) ? component.rotation : 0,
    opacity: Number.isFinite(component?.opacity) ? component.opacity : 1,
    capabilities: capabilitiesForType(type),
  };
}

/** 背景层：整块母版，永远是命中测试的兜底（上游 :817-834 的 background 层）。 */
function backgroundLayer() {
  return {
    id: "background",
    name: "背景",
    kind: "background",
    group: "background",
    componentId: null,
    z: null,
    visible: true,
    locked: false,
    present: true,
    bounds: { x0: 0, y0: 0, x1: DESIGN_MASTER.width, y1: DESIGN_MASTER.height },
    rotation: 0,
    opacity: 1,
    capabilities: capabilitiesForType("background"),
  };
}

/**
 * 设计态 → 图层清单（**面板序：前 → 后**）。
 * 纯函数：不改 `design`，同样输入永远同样输出（R05 要用它做命令回放的对账基线）。
 * @param {{components?:Array}} design design.json 的设计态（母版坐标）
 * @returns {Array<object>} 组件层（前 → 后）+ 背景层（最后一条）
 */
export function deriveEditorLayers(design) {
  /* FX-1273：三类层先投影成组件，再走同一套排序/命中/面板 —— 面板里不会出现第二套模型。 */
  const view = withProjectedLayers(design);
  const components = Array.isArray(view?.components) ? view.components : [];
  // 绘制序是「后 → 前”（z 小的先画）；面板序反过来 = 倒着走一遍，不额外排序。
  const ordered = orderComponentsForPaint(components);
  const layers = [];
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    layers.push(componentLayer(ordered[index].component, ordered[index].z));
  }
  layers.push(backgroundLayer());
  return layers;
}

/**
 * 图层清单的可序列化投影（R04 §2.6 的 layer dump 形状，**唯一一份**）。
 * 判据、`tools/build-fx752-layer-dump.mjs`（生成 `fixtures/layerDump.sample.json`）、
 * R05 的命令回放基线都读这一份 —— 三处各拼一次 JSON 就是下一轮漂移的起点。
 * `box` 是包围盒换算回的 `{x,y,w,h}`（母版坐标），与 `layer.bounds` 是同一块区域的两个写法。
 * @param {{components?:Array}} design
 */
export function describeEditorLayers(design) {
  return {
    master: { width: DESIGN_MASTER.width, height: DESIGN_MASTER.height },
    layers: deriveEditorLayers(design).map((layer) => ({
      id: layer.id,
      name: layer.name,
      kind: layer.kind,
      ...(layer.layerClass && layer.layerClass !== "component"
        ? { layerClass: layer.layerClass, sourceLayerId: layer.sourceLayerId }
        : {}),
      group: layer.group,
      componentId: layer.componentId,
      z: layer.z,
      visible: layer.visible,
      locked: layer.locked,
      present: layer.present,
      rotation: layer.rotation,
      opacity: layer.opacity,
      box: boxFromBounds(layer.bounds),
      capabilities: { ...layer.capabilities },
    })),
  };
}

/** 按 id 找图层（选中态的唯一入口；找不到返回 null，调用方该回落背景）。 */
export function layerById(layers, id) {
  return (Array.isArray(layers) ? layers : []).find((layer) => layer?.id === id) ?? null;
}

/** 按 id 所在下标（面板重排 / Alt+↑↓ 用；找不到返回 -1）。 */
export function layerIndexById(layers, id) {
  return (Array.isArray(layers) ? layers : []).findIndex((layer) => layer?.id === id);
}
