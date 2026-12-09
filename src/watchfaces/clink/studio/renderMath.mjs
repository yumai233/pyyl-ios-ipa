/* ============================================================
   studio/renderMath — 合成/绘制的**纯数学**部分（P22）
   ------------------------------------------------------------
   为什么只做纯数学：compose/background/sprites 的实际绘制依赖 canvas（DOM），
   没有浏览器宿主就无法做像素对比（见 docs/CLINK-COMPOSE-P22.md）。这里只搬
   **能脱离 canvas 验证** 的几何与归一化规则，并与 C-LINK 0.2.0 的纯函数对账。

   已对比：normalizeRotation / normalizeSkew / normalizeOpacity /
          normalizeTransformOrigin / normalizeCrop /
          backgroundElementBounds / backgroundElementAtPoint（见测试）
   未对比（需要 canvas）：drawBackgroundElements、compose*、sprite 渲染、AOD 压暗像素
   ============================================================ */

/** AOD 的压暗系数（C-LINK 的常量）。 */
export const AOD_DIM_FACTOR = 0.55;

export function normalizeRotation(rotation) {
  return ((Number(rotation) % 360) + 360) % 360;
}

export function normalizeSkew(value) {
  return Number.isFinite(Number(value)) ? Math.max(-80, Math.min(80, Number(value))) : 0;
}

export function normalizeOpacity(value) {
  return Number.isFinite(Number(value)) ? Math.max(0, Math.min(1, Number(value))) : 1;
}

export function normalizeTransformOrigin(origin) {
  return {
    x: Math.max(0, Math.min(1, Number(origin?.x ?? 0.5))),
    y: Math.max(0, Math.min(1, Number(origin?.y ?? 0.5))),
  };
}

export function normalizeCrop(crop) {
  const minimum = 0.001;
  if (!crop) return { x: 0, y: 0, width: 1, height: 1 };
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number(v) || 0));
  const x = clamp(crop.x, 0, 1 - minimum);
  const y = clamp(crop.y, 0, 1 - minimum);
  return { x, y, width: clamp(crop.width, minimum, 1 - x), height: clamp(crop.height, minimum, 1 - y) };
}

/* ---------- 背景元素（背景元素在 800 空间） ---------- */

export function backgroundTextLines(element) {
  return String(element?.text ?? "").split("\n");
}

export const backgroundTextLineStep = (element) =>
  Number(element?.fontSize || 0) * (element?.lineHeight ?? 1);

/** 与 C-LINK 一致的外接盒（rect/ellipse 以中心 + 宽高；line 含线宽；text 按最长行估算）。 */
export function backgroundElementBounds(element) {
  switch (element.kind) {
    case "rect":
    case "ellipse":
      return {
        x0: element.x - element.width / 2,
        y0: element.y - element.height / 2,
        x1: element.x + element.width / 2,
        y1: element.y + element.height / 2,
      };
    case "line":
      return {
        x0: Math.min(element.x, element.x + element.dx) - element.strokeWidth,
        y0: Math.min(element.y, element.y + element.dy) - element.strokeWidth,
        x1: Math.max(element.x, element.x + element.dx) + element.strokeWidth,
        y1: Math.max(element.y, element.y + element.dy) + element.strokeWidth,
      };
    case "text": {
      const lines = backgroundTextLines(element);
      const longest = Math.max(1, ...lines.map((line) => line.length));
      const halfWidth = (longest * (element.fontSize * 0.64 + (element.letterSpacing ?? 0))) / 2;
      const halfHeight = element.fontSize * 0.7 + (backgroundTextLineStep(element) * (lines.length - 1)) / 2;
      return { x0: element.x - halfWidth, y0: element.y - halfHeight, x1: element.x + halfWidth, y1: element.y + halfHeight };
    }
    default:
      throw new Error(`backgroundElementBounds: 未知 kind ${element.kind}`);
  }
}

/** 最上面的可见元素（后画的优先）。 */
export function backgroundElementAtPoint(elements, x, y) {
  for (let index = (elements || []).length - 1; index >= 0; index -= 1) {
    const element = elements[index];
    if (!element || element.visible === false) continue;
    const box = backgroundElementBounds(element);
    if (x >= box.x0 && x <= box.x1 && y >= box.y0 && y <= box.y1) return element;
  }
  return null;
}

/** AOD 压暗：按系数乘 RGB 并四舍五入（#rrggbb）。 */
export function dimHexColor(hex, factor = AOD_DIM_FACTOR) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(hex || ""));
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const f = Math.max(0, Math.min(1, Number(factor)));
  const ch = (shift) => Math.round(((n >> shift) & 0xff) * f);
  return `#${[ch(16), ch(8), ch(0)].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}
