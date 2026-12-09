/* ============================================================
   studio/editorBridge — 设计文档 ↔ engine document + 命令桥（P29）
   ------------------------------------------------------------
   定位：**只读桥接**。把我们的设计（design.components）转成 engine 的 document，
   并把编辑命令路由到 P27 的纯函数；UI 仍用旧预览（P30 才切）。
   浏览器/Node 通用；不碰 DOM。

   双跑：
     · 几何：`compareDocuments()` 逐层比 x/y/w/h（真实可测）；
     · 像素：需要 canvas，`pixelCompare` 留 hook，没给就明确 UNKNOWN。
   ============================================================ */
import {
  alignLayers, distributeLayers, flipLayer, scaleLayer, rotateLayer, skewLayer, cropLayer,
  groupLayers, ungroupLayers, setLocked, createHistory, runCommand,
} from "./editCore.mjs";

/** 我们的设计 → engine document（图层取 components 的 box）。 */
export function toEngineDocument(design) {
  const components = Array.isArray(design?.components) ? design.components : [];
  const layers = components.map((c) => {
    const box = c?.box || {};
    return {
      id: String(c?.id || ""),
      x: Number(box.x) || 0,
      y: Number(box.y) || 0,
      w: Number(box.w) || 0,
      h: Number(box.h) || 0,
      rotation: Number(c?.rotation) || 0,
      opacity: Number(c?.opacity ?? 1),
      locked: c?.locked === true,
      visible: c?.visible !== false,
      type: String(c?.type || ""),
      binding: c?.binding ? { ...c.binding } : undefined,
    };
  }).filter((l) => l.id);
  return {
    layers,
    groups: Array.isArray(design?.groups) ? design.groups.map((g) => ({ id: g.id, members: [...(g.members || [])] })) : [],
    selection: [],
  };
}

/** engine document → 只读的几何快照（用于双跑比较）。 */
export function layerRects(doc) {
  const map = new Map();
  for (const l of doc?.layers || []) map.set(l.id, { x: l.x, y: l.y, w: l.w, h: l.h });
  return map;
}

/**
 * 双跑几何比较：逐层 x/y/w/h；缺层/多层都算差异。
 * @returns {{ok:boolean, missing:string[], extra:string[], moved:Array, maxDelta:number}}
 */
export function compareDocuments(oldDoc, newDoc, { tolerance = 0 } = {}) {
  const a = layerRects(oldDoc), b = layerRects(newDoc);
  const missing = [...a.keys()].filter((id) => !b.has(id));
  const extra = [...b.keys()].filter((id) => !a.has(id));
  const moved = [];
  let maxDelta = 0;
  for (const [id, box] of a) {
    const other = b.get(id);
    if (!other) continue;
    const d = { id, dx: other.x - box.x, dy: other.y - box.y, dw: other.w - box.w, dh: other.h - box.h };
    const delta = Math.max(Math.abs(d.dx), Math.abs(d.dy), Math.abs(d.dw), Math.abs(d.dh));
    maxDelta = Math.max(maxDelta, delta);
    if (delta > tolerance) moved.push(d);
  }
  return { ok: !missing.length && !extra.length && !moved.length, missing, extra, moved, maxDelta };
}

/**
 * 命令桥：把设计层命令映射到 P27 的纯函数；一条命令一个历史步。
 * @returns {{doc, changed, undoDepth}}
 */
export function applyEngineCommand(history, doc, command) {
  const c = command || {};
  const result = runCommand(history, doc, (d) => {
    const ids = new Set(c.ids || d.selection || []);
    const moveAll = (dx, dy) => ({ ...d, layers: d.layers.map((l) => (ids.has(l.id) ? { ...l, x: l.x + dx, y: l.y + dy } : l)) });
    switch (c.type) {
      case "select":
        return { ...d, selection: [...(c.ids || [])] };
      case "move": {
        if (c.ids) return moveAll(Math.round(Number(c.dx) || 0), Math.round(Number(c.dy) || 0));
        return { ...d, layers: d.layers.map((l) => (ids.has(l.id) ? { ...l, x: l.x + Math.round(Number(c.dx) || 0), y: l.y + Math.round(Number(c.dy) || 0) } : l)) };
      }
      case "align": {
        const deltas = alignLayers({ ...d, selection: [...ids] }, c.mode);
        const by = new Map(deltas.map((x) => [x.id, x]));
        return { ...d, layers: d.layers.map((l) => (by.has(l.id) ? { ...l, x: l.x + by.get(l.id).dx, y: l.y + by.get(l.id).dy } : l)) };
      }
      case "distribute": {
        const deltas = distributeLayers({ ...d, selection: [...ids] }, c.axis || "x");
        const by = new Map(deltas.map((x) => [x.id, x]));
        return { ...d, layers: d.layers.map((l) => (by.has(l.id) ? { ...l, x: l.x + by.get(l.id).dx, y: l.y + by.get(l.id).dy } : l)) };
      }
      case "transform": {
        const fn = { flip: () => flipLayer, scale: () => scaleLayer, rotate: () => rotateLayer, skew: () => skewLayer, crop: () => cropLayer }[c.op];
        if (!fn) throw new Error(`未知变换 ${c.op}`);
        return {
          ...d,
          layers: d.layers.map((l) => (ids.has(l.id)
            ? (c.op === "flip" ? flipLayer(l, c.axis || "x")
              : c.op === "scale" ? scaleLayer(l, c.factor)
              : c.op === "rotate" ? rotateLayer(l, c.degrees)
              : c.op === "skew" ? skewLayer(l, c.skewX, c.skewY)
              : cropLayer(l, c.crop))
            : l)),
        };
      }
      case "lock":
        return setLocked(d, [...ids], c.locked !== false);
      case "group":
        return groupLayers(d, [...ids]);
      case "ungroup":
        return ungroupLayers(d, c.groupId);
      default:
        throw new Error(`未知命令 ${c.type}`);
    }
  });
  return { ...result, undoDepth: history.depth };
}

/**
 * 双跑报告：几何真实比较；像素没给 comparator 就标 UNKNOWN（不假装通过）。
 */
export function createDualRunReporter({ pixelComparator = null, tolerance = 0 } = {}) {
  return {
    geometry(oldDoc, newDoc) {
      return compareDocuments(oldDoc, newDoc, { tolerance });
    },
    async pixels(oldRequest, newRequest) {
      if (typeof pixelComparator !== "function") {
        return { status: "UNKNOWN", reason: "没有像素比较器（需要 canvas；P22/P29 的渲染宿主）" };
      }
      const out = await pixelComparator(oldRequest, newRequest);
      return { status: "OK", ...out };
    },
  };
}

/** 保留旧 UI 的开关：P29 默认 false（P30 才切）。 */
export const ENGINE_PREVIEW_ENABLED = false;

export { createHistory };
