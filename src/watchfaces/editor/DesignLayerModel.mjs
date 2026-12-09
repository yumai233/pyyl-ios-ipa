/* ============================================================
   FX-1273 · 三类层（精灵 / 背景元素 / 原生数据）的**投影器**
   ------------------------------------------------------------
   上游：`watchfaceArtworkLayers.ts`（精灵在前、背景元素在下的绘制序）、
   `watchfaceBackgroundElements.ts`（rect/ellipse/line/text）、
   `nativeData.ts`（逐字段的原生数据层）。

   我们的原则（见 docs/FX-1273-LAYER-IR-MIGRATION.md）：
     · 存储是**加法**：`design.sprites[] / backgroundElements[] / nativeData[]` 都是可选数组；
     · 管线是**投影**：渲染/编译/图层仍只认 `components`，投影只发生在内存里、绝不写回；
     · 旧稿没有这三个数组 ⇒ 投影是恒等，行为逐字节不变；
     · 投影**幂等**：已经投影过的项（`sourceLayerId` 相同）不重复追加。

   本模块是纯函数，不碰 DOM / 文件 / 内核。
   ============================================================ */

export const LAYER_CLASSES = Object.freeze(["sprite", "backgroundElement", "nativeData"]);
export const LAYER_CLASS_KEYS = Object.freeze({
  sprite: "sprites",
  backgroundElement: "backgroundElements",
  nativeData: "nativeData",
});
export const LAYER_ID_PREFIXES = Object.freeze({
  sprite: "__s_",
  backgroundElement: "__b_",
  nativeData: "__n_",
});

/** 稳定短哈希（FNV-1a）——投影 id 要满足组件 id 的 80 字符上限。 */
function shortHash(text) {
  let hash = 2166136261 >>> 0;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 16777619) >>> 0;
  }
  return hash.toString(36).slice(0, 6);
}
export const BACKGROUND_ELEMENT_KINDS = Object.freeze(["rect", "ellipse", "line", "text"]);

/** 投影时给三类层留的 z 分带（保证 背景元素 < 精灵 < 固件内容）。 */
export const LAYER_Z_BANDS = Object.freeze({ backgroundElement: -1000, sprite: -500, nativeData: 100 });

/* FX-1364：三类层**带顺序**可调（背景元素 / 精灵 / 原生数据）。
   默认顺序与旧行为一致；用户改顺序只改 z 分带，不改任何层的内部字段。 */
export const LAYER_BAND_ORDER = Object.freeze(["backgroundElement", "sprite", "nativeData"]);

export function layerBandOrderOf(design) {
  const raw = Array.isArray(design?.layerBandOrder) ? design.layerBandOrder : [];
  const valid = raw.length === LAYER_BAND_ORDER.length
    && new Set(raw).size === LAYER_BAND_ORDER.length
    && LAYER_BAND_ORDER.every((item) => raw.includes(item));
  return valid ? [...raw] : [...LAYER_BAND_ORDER];
}

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const finite = (value) => Number.isFinite(Number(value));
const clone = (value) => (typeof structuredClone === "function"
  ? structuredClone(value)
  : JSON.parse(JSON.stringify(value)));

export function layerListOf(design, layerClass) {
  const key = LAYER_CLASS_KEYS[layerClass];
  if (!key) return [];
  return Array.isArray(design?.[key]) ? design[key] : [];
}

function normalizeBox(box, fallback) {
  const source = isObject(box) ? box : {};
  const out = {};
  for (const axis of ["x", "y", "w", "h"]) {
    const value = Number(source[axis]);
    out[axis] = finite(value) ? value : fallback[axis];
  }
  if (out.w <= 0) out.w = fallback.w;
  if (out.h <= 0) out.h = fallback.h;
  return out;
}

const DEFAULT_BOX = {
  sprite: { x: 300, y: 300, w: 200, h: 200 },
  backgroundElement: { x: 300, y: 300, w: 200, h: 120 },
  nativeData: { x: 300, y: 520, w: 200, h: 80 },
};

/** 归一化一条层记录（只读展示/投影用；不写回 design）。 */
export function normalizeLayerRecord(layerClass, item, index = 0) {
  const source = isObject(item) ? item : {};
  const base = {
    id: String(source.id || `${layerClass}-${index + 1}`),
    box: normalizeBox(source.box, DEFAULT_BOX[layerClass] || DEFAULT_BOX.sprite),
    rotation: finite(source.rotation) ? Number(source.rotation) : 0,
    opacity: finite(source.opacity) ? Math.max(0, Math.min(1, Number(source.opacity))) : 1,
    visible: source.visible !== false,
    locked: source.locked === true,
    style: isObject(source.style) ? clone(source.style) : {},
  };
  if (layerClass === "sprite") {
    return { ...base, imageId: typeof source.imageId === "string" ? source.imageId : "" };
  }
  if (layerClass === "backgroundElement") {
    return {
      ...base,
      kind: BACKGROUND_ELEMENT_KINDS.includes(String(source.kind)) ? String(source.kind) : "rect",
      binding: isObject(source.binding) ? clone(source.binding) : {},
    };
  }
  return {
    ...base,
    metric: String(source.metric || source.id || "steps"),
    binding: isObject(source.binding) ? clone(source.binding) : {},
  };
}

/** 投影后的组件 id：前缀 + 安全化层 id（截 60）+ 短哈希 —— 必须满足组件 id 的字符集与 80 上限。 */
export function projectedComponentId(layerClass, layerId) {
  const prefix = LAYER_ID_PREFIXES[layerClass] || "__l_";
  const raw = String(layerId || "");
  const safe = raw.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 60);
  return `${prefix}${safe}_${shortHash(raw)}`;
}

function nameOf(layerClass, item) {
  if (layerClass === "sprite") return String(item.name || "精灵");
  if (layerClass === "backgroundElement") {
    const map = { rect: "矩形", ellipse: "椭圆", line: "线", text: "文字" };
    return String(item.binding?.name || map[item.kind] || "背景元素");
  }
  return String(item.name || `原生数据 · ${item.metric}`);
}

/**
 * 一条层记录 → 一个组件（渲染/编译只认组件）。
 * `layerClass` / `sourceLayerId` 是**编辑器专用标记**，编译链不读（测试钉住）。
 */
export function projectLayerComponent(layerClass, item, z, knownRecord = null) {
  const record = knownRecord || normalizeLayerRecord(layerClass, item);
  const common = {
    id: projectedComponentId(layerClass, record.id),
    name: nameOf(layerClass, record),
    box: { ...record.box },
    rotation: record.rotation,
    opacity: record.opacity,
    visible: record.visible,
    locked: record.locked,
    z,
    style: record.style,
    layerClass,
    sourceLayerId: record.id,
  };
  if (layerClass === "sprite") {
    return {
      ...common,
      type: "image",
      binding: { imageId: record.imageId || null, fit: "contain" },
    };
  }
  if (layerClass === "backgroundElement") {
    if (record.kind === "text") {
      return {
        ...common,
        type: "text",
        binding: { ...record.binding, content: String(record.binding.content ?? "") },
      };
    }
    return {
      ...common,
      type: "shape",
      binding: { ...record.binding, shape: record.kind },
    };
  }
  return {
    ...common,
    type: "number",
    binding: { ...record.binding, metric: record.metric },
  };
}

function componentZRange(components) {
  let min = Infinity;
  let max = -Infinity;
  for (const component of components) {
    if (!Number.isFinite(component?.z)) continue;
    min = Math.min(min, component.z);
    max = Math.max(max, component.z);
  }
  if (!Number.isFinite(min)) min = 0;
  if (!Number.isFinite(max)) max = 0;
  return { min, max };
}

/**
 * 把三类层投影成组件（只返回要追加的部分）。**幂等**：已投影的 `sourceLayerId` 跳过。
 * @returns {{components:Array, added:number}}
 */
export function projectLayerComponents(design) {
  const existing = Array.isArray(design?.components) ? design.components : [];
  const projected = new Set(existing
    .filter((component) => component && component.sourceLayerId)
    .map((component) => `${component.layerClass}:${component.sourceLayerId}`));
  const { min, max } = componentZRange(existing);
  const addedComponents = [];
  const bands = layerBandOrderOf(design).map((layerClass, rank) => {
    /* 前两带压到组件下面，最后一带抬到组件上面；rank 决定谁先谁后。 */
    const start = rank >= 2 ? max + 1000 : min - (3 - rank) * 1000;
    return [layerClass, start];
  });
  for (const [layerClass, bandStart] of bands) {
    const items = layerListOf(design, layerClass);
    items.forEach((item, index) => {
      const rawId = String(item?.id || "");
      if (!rawId) return;
      const key = `${layerClass}:${rawId}`;
      if (projected.has(key)) return;
      const record = normalizeLayerRecord(layerClass, item, index);
      projected.add(key);
      addedComponents.push(projectLayerComponent(layerClass, item, bandStart + index, record));
    });
  }
  return { components: addedComponents, added: addedComponents.length };
}

/**
 * 渲染 / 编译前调用的唯一入口：返回**新** design（components = 原组件 + 投影组件）。
 * 没有三类层时原样返回传入对象（零分配、零行为变化）。
 * FX-1368：有 `design.layerOrder` 时按它排**所有层**（普通组件 + 三类层），
 * 并重排 z；这是「逐层跨类换序」的唯一顺序来源。
 */
export function layerKeyOfComponent(component) {
  const layerClass = layerClassOfComponent(component);
  const sourceId = String(component?.sourceLayerId || "");
  if (layerClass !== "component" && sourceId) return `${layerClass}:${sourceId}`;
  return `component:${String(component?.id || "")}`;
}

export function withProjectedLayers(design) {
  if (!isObject(design)) return design;
  const hasAny = LAYER_CLASSES.some((layerClass) => layerListOf(design, layerClass).length > 0);
  const layerOrder = Array.isArray(design.layerOrder) ? design.layerOrder.filter((key) => typeof key === "string" && key) : [];
  if (!hasAny && !layerOrder.length) return design;
  const { components, added } = projectLayerComponents(design);
  if (!added && !layerOrder.length) return design;
  const merged = [...(Array.isArray(design.components) ? design.components : []), ...components];
  if (!layerOrder.length) return { ...design, components: merged };
  const rank = new Map(layerOrder.map((key, index) => [key, index]));
  const ordered = merged
    .map((component, index) => ({ component, index, key: layerKeyOfComponent(component) }))
    .sort((a, b) => {
      const ra = rank.has(a.key) ? rank.get(a.key) : Number.MAX_SAFE_INTEGER;
      const rb = rank.has(b.key) ? rank.get(b.key) : Number.MAX_SAFE_INTEGER;
      return ra - rb || a.index - b.index;
    })
    .map((item, index) => ({ ...item.component, z: index }));
  return { ...design, components: ordered };
}

/** 从组件反查它属于哪一类层（UI / 面板用；普通组件返回 "component"）。 */
export function layerClassOfComponent(component) {
  const value = String(component?.layerClass || "");
  return LAYER_CLASSES.includes(value) ? value : "component";
}

/** 三类层的绘制顺序（下 → 上）：背景元素 → 精灵；原生数据由固件层画，不在这里。 */
export function artworkOrder(design) {
  /* FX-1364：按用户设的三带顺序取前两带（原生数据由固件画，不在烘焙序列里）。 */
  return layerBandOrderOf(design)
    .filter((layerClass) => layerClass !== "nativeData")
    .flatMap((layerClass) => layerListOf(design, layerClass)
      .map((item) => projectedComponentId(layerClass, String(item?.id || ""))))
    .filter((id) => !id.endsWith(":"));
}
