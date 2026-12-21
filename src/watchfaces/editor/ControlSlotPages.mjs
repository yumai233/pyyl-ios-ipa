/* ============================================================
   ControlSlotPages.mjs — 控件槽「一页一个数据」的分页与预览过滤（唯一真源）
   ------------------------------------------------------------
   站长 2026-12-19：
     「控件槽这个东西还是会把几个控件叠在图标上面，他们会叠在一块儿……
      每个图片对应一个数据，点按，按一下就切换到下一页，就那么简单」

   固件里控件槽是一格「按设置切换显示哪一项」的数据位：
     · `complication` 组件 + `binding.controlMetrics` 里每个指标一页；
     · 同族的 `keyFamily:"control"` 组件（`control_*_date_*` 转成的日期、
       `control_battery_level_*` 转成的电量、其它同族项）也是这个槽的可选项，
       不是独立元素，不能和槽的值/图标同时画。
   预览必须一次只画一页（当前指标/当前同族组），其它同族组件隐藏：
     · 当前槽指标页：按该指标自己的 `controlSlots[].rect / fontSize / align / color`
       定位数值，图标按 `style.controlIcons[metric].iconAt` 贴，不叠到别的页上；
     · 同族组页（电量 / 日期）：只画这一组，隐藏 `complication`。
   预览用 `applyControlSlotPageToComponents`；分页列表与「下一页」用
   `controlSlotPagesOf` / `nextControlPageId`。App 简易编辑器、完整编辑器、
   网页编辑器共用这一份，不各写一套。
   ============================================================ */
import { sourceFontSizeInMaster } from "./ControlValue.mjs";

const finite = (value) => Number.isFinite(Number(value));

/** 这个组件是不是控件槽本体（`type:"complication"` 或 `number + metric:"complication"`）。 */
export function isControlSlotComponent(component) {
  if (!component || typeof component !== "object") return false;
  return component.type === "complication"
    || String(component.binding?.metric || "") === "complication";
}

/** 源包里归属控件槽、但被拆成独立组件的同族项（控件槽日期/电量/…）。 */
export function isControlFamilyComponent(component) {
  if (!component || typeof component !== "object") return false;
  return component.binding?.keyFamily === "control" && !isControlSlotComponent(component);
}

/** 同族组键：电量一组、同语言日期一组、其余按类型+指标一组。 */
export function controlGroupKeyOf(component) {
  const type = String(component?.type || "");
  const binding = component?.binding || {};
  if (type === "battery") return "battery";
  if (type === "date") return `date:${String(binding.language || "english")}`;
  return `${type}:${String(binding.metric || binding.part || binding.kind || component?.id || "")}`;
}

/**
 * 从组件列表算出控件槽分页。
 * 先是指标页（`slot:<metric>`），再是同族组页（`group:<key>`）。
 * 没有任何控件槽/同族组件时返回空 pages。
 */
export function controlSlotPagesOf(components) {
  const list = Array.isArray(components) ? components : [];
  const slotComponents = list.filter((item) => isControlSlotComponent(item));
  /* FX-2677：拆分后的独立图标层（binding.iconOnly=true）也是 complication 组件，
     它不是第二个控件槽 —— 只是主数据层的图标伴随层。主组件优先取非 iconOnly 的那一个，
     所有指标页同时带上伴随层 id，避免预览把伴随层当重复槽叠在一起。 */
  const complication = slotComponents.find((item) => item?.binding?.iconOnly !== true) || slotComponents[0] || null;
  const companionIds = complication
    ? slotComponents
        .filter((item) => item && item !== complication && item.binding?.iconOnly === true)
        .map((item) => String(item.id || ''))
        .filter(Boolean)
    : [];
  const pages = [];
  if (complication) {
    const raw = Array.isArray(complication.binding?.controlMetrics) ? complication.binding.controlMetrics : [];
    const metrics = [...new Set(raw.map(String).filter(Boolean))];
    const preview = String(complication.binding?.controlPreview || "");
    const listMetrics = metrics.length ? metrics : (preview ? [preview] : ["steps", "heartRate", "calories"]);
    const primaryId = String(complication.id || "");
    for (const metric of listMetrics) {
      pages.push({ id: `slot:${metric}`, kind: "slot", metric, componentIds: [primaryId, ...companionIds] });
    }
  }
  const groups = new Map();
  for (const component of list) {
    if (!isControlFamilyComponent(component)) continue;
    const key = controlGroupKeyOf(component);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(String(component?.id || ""));
  }
  for (const [key, ids] of groups.entries()) {
    pages.push({ id: `group:${key}`, kind: "group", key, componentIds: ids });
  }
  return { complicationId: complication ? String(complication.id || "") : "", pages };
}

/** 当前页 → 下一页（step<0 上一页），循环。 */
export function nextControlPageId(pages, currentId, step = 1) {
  const list = Array.isArray(pages) ? pages : [];
  if (!list.length) return "";
  const at = list.findIndex((page) => page.id === currentId);
  const n = list.length;
  if (at < 0) return list[0].id;
  const delta = step < 0 ? -1 : 1;
  return list[((at + delta) % n + n) % n].id;
}

/** 默认页：槽当前 `controlPreview` 对应的指标页，否则第一页。 */
export function defaultControlPageId(pages, component) {
  const list = Array.isArray(pages) ? pages : [];
  if (!list.length) return "";
  const preview = String(component?.binding?.controlPreview || "");
  const hit = preview ? list.find((page) => page.kind === "slot" && page.metric === preview) : null;
  return (hit || list[0]).id;
}

/**
 * 把某个指标页的槽位几何/字体/颜色套到 `complication` 组件副本上。
 * `controlSlots[].rect` 已是设计稿母版坐标（800 / 466 由调用方给 masterWidth）。
 * `slot.fontSize` 是源机型 px（FX-2655）⇒ 用 sourceFontSizeInMaster 换到 masterWidth 母版。
 */
export function applyControlSlotMetricToComponent(component, metric, { masterWidth = 800, sourceScreen = 0, baseStyle = null } = {}) {
  if (!isControlSlotComponent(component)) return component;
  const binding = { ...(component.binding || {}), controlPreview: String(metric || "") };
  const slots = Array.isArray(binding.controlSlots) ? binding.controlSlots : [];
  const slot = slots.find((item) => item && String(item.id || "") === String(metric || "")) || null;
  const style = { ...(component.style || {}) };
  const next = { ...component, binding, style };
  /* FX-2658：用户在「调整样式」里改过的颜色/字号/对齐/字模必须保留 ——
     只有组件 style 还等于源稿默认值（baseStyle）时才套该指标自己的源默认值，
     否则编辑控件槽样式会被分页预览覆盖回源值（表现为「控件槽改不了样式」）。 */
  const base = baseStyle && typeof baseStyle === "object" ? baseStyle : null;
  const styleUnchanged = (key) => {
    if (!base) return true;
    if (key === "officialFont") {
      return String(component.style?.officialFont?.id || "") === String(base.officialFont?.id || "");
    }
    return JSON.stringify(component.style?.[key] ?? null) === JSON.stringify(base[key] ?? null);
  };
  if (slot) {
    const rect = slot.rect;
    if (rect && finite(rect.x) && finite(rect.y) && Number(rect.w) > 0 && Number(rect.h) > 0) {
      next.box = {
        ...(component.box || {}),
        x: Number(rect.x),
        y: Number(rect.y),
        w: Number(rect.w),
        h: Number(rect.h),
      };
    }
    const size = sourceFontSizeInMaster(slot.fontSize, sourceScreen, masterWidth);
    if (size > 0 && styleUnchanged("fontSize")) style.fontSize = size;
    if (slot.align && typeof slot.align === "object") {
      if (slot.align.align && styleUnchanged("align")) style.align = String(slot.align.align);
      if (slot.align.alignV && styleUnchanged("alignV")) style.alignV = String(slot.align.alignV);
    }
    if (typeof slot.color === "string" && /^#[0-9a-f]{6}$/i.test(slot.color) && styleUnchanged("color")) style.color = slot.color;
    /* 每个指标可以带自己的源字模（ImportCorosPackage 逐槽保留 slot.font）。 */
    if (slot.font && typeof slot.font === "object" && slot.font.id && styleUnchanged("officialFont")) {
      style.officialFont = { ...slot.font };
      style.fontSource = "custom";
      style.fontId = `f_${component.id}`;
    }
  }
  return next;
}

/**
 * 只保留 `pageId` 这一页的控件槽组件：
 *  · 指标页：`complication` 可见并按该指标几何覆盖；所有同族组件 `visible:false`；
 *  · 同族组页：该组组件可见；`complication` 与其它同族组件 `visible:false`；
 *  · 非控件槽组件原样保留。
 * 没传/找不到 `pageId` 时用槽默认页（当前 controlPreview）——仍会隐藏同族叠层。
 */
export function applyControlSlotPageToComponents(components, pageId, options = {}) {
  const list = Array.isArray(components) ? components : [];
  const { pages } = controlSlotPagesOf(list);
  if (!pages.length) return list;
  const slotComponents = list.filter((item) => isControlSlotComponent(item));
  const complication = slotComponents.find((item) => item?.binding?.iconOnly !== true) || slotComponents[0] || null;
  const companionIds = new Set(
    complication
      ? slotComponents
          .filter((item) => item && item !== complication && item.binding?.iconOnly === true)
          .map((item) => String(item.id || ''))
      : [],
  );
  /* 日期同族组页按「语言」分 id（group:date:english / group:date:chinese）：
     预览本地化（FX-2632 按系统语言换日期字模）会把组件语言改掉，但站长点的还是
     同一个「日期页」⇒ 找不到精确 id 时按 date 族兜底，不能掉回默认槽指标页。 */
  const dateGroup = String(pageId || "").startsWith("group:date:")
    ? pages.find((page) => page.kind === "group" && String(page.key || "").startsWith("date:"))
    : null;
  const wanted = pages.find((page) => page.id === pageId)
    || dateGroup
    || pages.find((page) => page.id === defaultControlPageId(pages, complication))
    || pages[0];
  const inPage = new Set((wanted.componentIds || []).map(String));
  return list.map((component) => {
    if (!component || typeof component !== "object") return component;
    const id = String(component?.id || "");
    if (isControlSlotComponent(component)) {
      if (wanted.kind !== "slot") return { ...component, visible: false };
      const isPrimary = Boolean(complication) && id === String(complication.id || "");
      if (!isPrimary && !companionIds.has(id)) {
        /* FX-2677：重复的控件槽组件（源稿旧槽 + 手绘新槽）只画主组件，其余隐藏，
           否则两个槽按同一几何叠在一起（手表同一时刻也只显示一个）。 */
        return { ...component, visible: false };
      }
      if (companionIds.has(id)) {
        /* 伴随图标层保留自己的图标盒子，只同步当前预览指标。 */
        return {
          ...component,
          visible: true,
          binding: { ...(component.binding || {}), controlPreview: wanted.metric },
        };
      }
      const baseStyle = options.baseStyles && typeof options.baseStyles === "object"
        ? options.baseStyles[id] || null
        : (options.baseStyle || null);
      const patched = applyControlSlotMetricToComponent(component, wanted.metric, { ...options, baseStyle });
      return { ...patched, visible: true };
    }
    if (isControlFamilyComponent(component)) {
      if (wanted.kind === "group" && inPage.has(id)) return { ...component, visible: true };
      return { ...component, visible: false };
    }
    return component;
  });
}

/**
 * App 简易编辑器的分页信息：图层模型里控件槽是 `kind:"slot"` 的一层，
 * 同族组件来自源稿（`components`）。返回的页会带上对应图层 id（用来隐藏非当前页的选框/热区）。
 */
export function controlSlotPagesForEditor({ layers = [], components = [] } = {}) {
  const layerList = Array.isArray(layers) ? layers : [];
  const sourceList = Array.isArray(components) ? components : [];
  const slotLayer = layerList.find((layer) => layer && layer.kind === "slot") || null;
  const model = [];
  let seenComplication = false;
  for (const component of sourceList) {
    if (!component || typeof component !== "object") continue;
    if (isControlSlotComponent(component)) {
      seenComplication = true;
      const metrics = slotLayer && Array.isArray(slotLayer.slotMetrics)
        ? slotLayer.slotMetrics
        : component.binding?.controlMetrics;
      const preview = slotLayer && slotLayer.slotPreview
        ? slotLayer.slotPreview
        : component.binding?.controlPreview;
      model.push({
        ...component,
        binding: {
          ...(component.binding || {}),
          ...(Array.isArray(metrics) ? { controlMetrics: metrics } : null),
          ...(preview ? { controlPreview: preview } : null),
        },
      });
    } else {
      model.push(component);
    }
  }
  if (!seenComplication && slotLayer) {
    const metrics = Array.isArray(slotLayer.slotMetrics) && slotLayer.slotMetrics.length
      ? slotLayer.slotMetrics
      : ["steps", "heartRate", "calories"];
    model.push({
      id: String(slotLayer.id || "slot"),
      type: "number",
      binding: { metric: "complication", controlMetrics: metrics, controlPreview: String(slotLayer.slotPreview || metrics[0] || "steps") },
    });
  }
  const { pages } = controlSlotPagesOf(model);
  const layerIdOf = (componentId) => {
    const id = String(componentId || "");
    if (!id) return "";
    if (slotLayer && (id === String(slotLayer.id || "") || id === String(slotLayer.sourceRef?.id || ""))) {
      return String(slotLayer.id || "");
    }
    const hit = layerList.find((layer) => layer && (
      String(layer.id || "") === id
      || String(layer.sourceRef?.id || "") === id
    ));
    return hit ? String(hit.id || "") : "";
  };
  const pagesWithLayers = pages.map((page) => ({
    ...page,
    layerIds: (page.componentIds || []).map(layerIdOf).filter(Boolean),
  }));
  if (slotLayer) {
    for (const page of pagesWithLayers) {
      if (page.kind === "slot" && !page.layerIds.length) page.layerIds = [String(slotLayer.id || "")];
    }
  }
  const allLayerIds = [...new Set(pagesWithLayers.flatMap((page) => page.layerIds || []))];
  return { pages: pagesWithLayers, slotLayer, slotLayerId: slotLayer ? String(slotLayer.id || "") : "", allLayerIds };
}
