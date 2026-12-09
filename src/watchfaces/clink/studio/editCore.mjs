/* ============================================================
   studio/editCore — 编辑核心（P27：几何 / 吸附 / 历史 / 命令）
   ------------------------------------------------------------
   纯函数 + 一次一条撤销。图层文档形状（编辑期）：
     { layers: [{ id, x, y, w, h, rotation?, skewX?, skewY?, opacity?, locked?, visible?, crop? }],
       groups: [{ id, members: [layerId] }],
       selection: [layerId] }
   坐标与 C-LINK 一致：800 母版 px、左上角原点、w/h 不含旋转。
   ============================================================ */

export const ALIGN_MODES = Object.freeze(["left", "hcenter", "right", "top", "vcenter", "bottom"]);
export const GRID = 8;

const clone = (v) => JSON.parse(JSON.stringify(v));

export function layerById(doc, id) {
  return (doc?.layers || []).find((l) => l.id === id) || null;
}

export function selectedLayers(doc) {
  const sel = new Set(doc?.selection || []);
  return (doc?.layers || []).filter((l) => sel.has(l.id));
}

/** 多选的外接盒。 */
export function unionBox(layers) {
  if (!layers?.length) return null;
  const x0 = Math.min(...layers.map((l) => l.x));
  const y0 = Math.min(...layers.map((l) => l.y));
  const x1 = Math.max(...layers.map((l) => l.x + l.w));
  const y1 = Math.max(...layers.map((l) => l.y + l.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** 对齐（以选区外接盒或画布为参照）。 */
export function alignLayers(doc, mode, frame = { x: 0, y: 0, w: 800, h: 800 }) {
  const list = selectedLayers(doc);
  if (!list.length || !ALIGN_MODES.includes(mode)) throw new Error(`align: 需要选区与合法模式（${mode}）`);
  const box = unionBox(list);
  /* 多选：以选区外接盒为参照（每个图层各自对齐）；单选：以画布为参照。 */
  const ref = list.length > 1 ? box : frame;
  return list.map((l) => {
    let dx = 0, dy = 0;
    if (mode === "left") dx = ref.x - l.x;
    else if (mode === "hcenter") dx = ref.x + ref.w / 2 - (l.x + l.w / 2);
    else if (mode === "right") dx = ref.x + ref.w - (l.x + l.w);
    else if (mode === "top") dy = ref.y - l.y;
    else if (mode === "vcenter") dy = ref.y + ref.h / 2 - (l.y + l.h / 2);
    else if (mode === "bottom") dy = ref.y + ref.h - (l.y + l.h);
    return { id: l.id, dx: Math.round(dx), dy: Math.round(dy) };
  });
}

/** 等距分布（≥3 个；按主轴排序后均分空隙）。 */
export function distributeLayers(doc, axis = "x") {
  const list = [...selectedLayers(doc)];
  if (list.length < 3) throw new Error("distribute: 至少 3 个图层");
  const key = axis === "y" ? "y" : "x";
  const size = axis === "y" ? "h" : "w";
  list.sort((a, b) => a[key] - b[key]);
  const first = list[0], last = list[list.length - 1];
  const span = (last[key] + last[size]) - first[key];
  const total = list.reduce((n, l) => n + l[size], 0);
  const gap = (span - total) / (list.length - 1);
  let cursor = first[key];
  return list.map((l) => {
    const target = Math.round(cursor);
    cursor += l[size] + gap;
    return { id: l.id, dx: axis === "y" ? 0 : target - l.x, dy: axis === "y" ? target - l.y : 0 };
  });
}

/** 吸附：边缘/中心对其它图层的边缘/中心，或网格；阈值内取最近。 */
export function snapBox(box, others = [], { threshold = 6, grid = 0, frame = { w: 800, h: 800 } } = {}) {
  const axes = ["x", "y"];
  const out = { x: box.x, y: box.y };
  const guides = [];
  for (const axis of axes) {
    const size = axis === "x" ? "w" : "h";
    const self = [box[axis], box[axis] + box[size] / 2, box[axis] + box[size]];
    const targets = [];
    for (const other of others) {
      const oSize = axis === "x" ? other.w : other.h;
      for (const t of [other[axis], other[axis] + oSize / 2, other[axis] + oSize]) targets.push(t);
    }
    const frameSize = axis === "x" ? frame.w : frame.h;
    targets.push(frameSize / 2);
    if (grid > 0) {
      const g = Math.round(box[axis] / grid) * grid;
      targets.push(g);
      const g2 = Math.round((box[axis] + box[size]) / grid) * grid - box[size];
      targets.push(g2);
    }
    let best = null;
    for (const s of self) for (const t of targets) {
      const d = t - s;
      if (Math.abs(d) > threshold) continue;
      if (!best || Math.abs(d) < Math.abs(best.d)) best = { d, at: t };
    }
    if (best) { out[axis] = box[axis] + best.d; guides.push({ axis, at: best.at }); }
  }
  return { x: Math.round(out.x), y: Math.round(out.y), guides };
}

/* ---------- 变换 ---------- */

export function flipLayer(layer, axis = "x") {
  if (layer.locked) throw new Error("图层已锁定");
  return { ...layer, flipX: axis === "x" ? !layer.flipX : !!layer.flipX, flipY: axis === "y" ? !layer.flipY : !!layer.flipY };
}

export function scaleLayer(layer, factor) {
  if (layer.locked) throw new Error("图层已锁定");
  const f = Number(factor);
  if (!Number.isFinite(f) || f <= 0) throw new Error("scale: 倍数必须是正数");
  return { ...layer, w: Math.round(layer.w * f), h: Math.round(layer.h * f) };
}

export function rotateLayer(layer, degrees) {
  if (layer.locked) throw new Error("图层已锁定");
  const d = Number(degrees);
  if (!Number.isFinite(d)) throw new Error("rotate: 角度非法");
  return { ...layer, rotation: ((d % 360) + 360) % 360 };
}

export function skewLayer(layer, skewX, skewY) {
  if (layer.locked) throw new Error("图层已锁定");
  const clamp = (v) => Math.max(-80, Math.min(80, Number(v) || 0));
  return { ...layer, skewX: clamp(skewX), skewY: clamp(skewY) };
}

export function cropLayer(layer, crop) {
  if (layer.locked) throw new Error("图层已锁定");
  const c = crop || { x: 0, y: 0, width: 1, height: 1 };
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number(v) || 0));
  const x = clamp(c.x, 0, 0.999), y = clamp(c.y, 0, 0.999);
  return { ...layer, crop: { x, y, width: clamp(c.width, 0.001, 1 - x), height: clamp(c.height, 0.001, 1 - y) } };
}

/* ---------- 成组 / 锁定 ---------- */

export function groupLayers(doc, ids) {
  const members = [...new Set(ids || [])].filter((id) => layerById(doc, id));
  if (members.length < 2) throw new Error("成组至少两个图层");
  const id = `group-${(doc.groups?.length || 0) + 1}`;
  return { ...doc, groups: [...(doc.groups || []), { id, members }] };
}

export function ungroupLayers(doc, groupId) {
  const groups = (doc.groups || []).filter((g) => g.id !== groupId);
  if (groups.length === (doc.groups || []).length) throw new Error(`没有组 ${groupId}`);
  return { ...doc, groups };
}

export function setLocked(doc, ids, locked) {
  const set = new Set(ids || []);
  return { ...doc, layers: doc.layers.map((l) => (set.has(l.id) ? { ...l, locked: !!locked } : l)) };
}

/* ---------- 历史（每条命令一步） ---------- */

export function createHistory(limit = 100) {
  let past = [], future = [];
  return {
    get canUndo() { return past.length > 0; },
    get canRedo() { return future.length > 0; },
    get depth() { return past.length; },
    commit(before) {
      past.push(clone(before));
      if (past.length > limit) past.shift();
      future = [];
    },
    undo(current) {
      if (!past.length) return null;
      const prev = past.pop();
      future.push(clone(current));
      return prev;
    },
    redo(current) {
      if (!future.length) return null;
      const next = future.pop();
      past.push(clone(current));
      return next;
    },
  };
}

/**
 * 一条命令 = 一次撤销。`run(doc)` 返回新 doc；失败则不提交（原 doc 不变）。
 * @returns {{doc, changed}}
 */
export function runCommand(history, doc, run) {
  const before = clone(doc);
  const after = run(clone(doc));
  const changed = JSON.stringify(before) !== JSON.stringify(after);
  if (changed) history.commit(before);
  return { doc: after, changed };
}
