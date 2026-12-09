/* ============================================================
   FX-1271 · 项目参考线（纯逻辑）
   ------------------------------------------------------------
   上游口径：`WatchfaceEditor.tsx`
     · `design.editorGuides = [{ id, axis: "x"|"y", position }]`
     · axis "x" = **竖线**（x 位置），axis "y" = **横线**（y 位置）；
     · position 存画布分辨率坐标；双击删除；拖到画布外 = 删除。
   我们的设计坐标就是编辑器母版（466），所以 position 直接存母版坐标。

   这些字段**只属于编辑器**：编译器不读 `editorGuides`，测试钉住发布产物里不出现它。
   ============================================================ */

export const GUIDE_AXES = Object.freeze(["x", "y"]);
export const GUIDE_HIT_TOLERANCE = 6;
export const GUIDE_LIMIT = 200;

let guideCounter = 0;

export function normalizeGuide(guide, max = 466) {
  const axis = guide?.axis === "y" ? "y" : "x";
  const position = Number(guide?.position);
  const limit = Number.isFinite(Number(max)) && Number(max) > 0 ? Number(max) : 466;
  return {
    id: String(guide?.id || `guide-${axis}-${Math.round(position || 0)}`),
    axis,
    position: Math.round(Math.max(0, Math.min(limit, Number.isFinite(position) ? position : 0)) * 10) / 10,
  };
}

export function normalizeGuides(list, max = 466) {
  const seen = new Set();
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || typeof raw !== "object") continue;
    const guide = normalizeGuide(raw, max);
    if (seen.has(guide.id)) continue;
    seen.add(guide.id);
    out.push(guide);
  }
  return out;
}

export function addGuide(list, axis, position, max = 466, id = "") {
  const guides = normalizeGuides(list, max);
  if (guides.length >= GUIDE_LIMIT) return guides;
  guideCounter += 1;
  const guide = normalizeGuide({
    id: id || `guide-${axis === "y" ? "y" : "x"}-${Date.now().toString(36)}-${guideCounter}`,
    axis,
    position,
  }, max);
  return [...guides.filter((item) => item.id !== guide.id), guide];
}

export function moveGuide(list, id, position, max = 466) {
  return normalizeGuides(list, max).map((item) =>
    item.id === id ? normalizeGuide({ ...item, position }, max) : item);
}

export function removeGuide(list, id, max = 466) {
  return normalizeGuides(list, max).filter((item) => item.id !== id);
}

/** 命中最近的参考线（母版坐标；只算到线的垂直距离）。 */
export function guideAt(list, point, tolerance = GUIDE_HIT_TOLERANCE, max = 466) {
  const x = Number(point?.x);
  const y = Number(point?.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  let best = null;
  let bestDistance = Number(tolerance) + 0.001;
  for (const guide of normalizeGuides(list, max)) {
    const distance = guide.axis === "x" ? Math.abs(x - guide.position) : Math.abs(y - guide.position);
    if (distance <= bestDistance) {
      best = guide;
      bestDistance = distance;
    }
  }
  return best;
}
