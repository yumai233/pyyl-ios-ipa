/* ============================================================
   R03 · 色彩与色域能力探测
   ------------------------------------------------------------
   本文件回答两件很容易出事的事：
     ① 「能不能开 display-p3」—— 上游到处直接写死
        `canvas.getContext("2d", { colorSpace: "display-p3" })`
        （`watchfaceStudio.ts:9563`、`watchfaceFontSnapshots.ts:1307`），
        而宪法 00.md §5.4 点了它的名：Firefox 不支持会抛错。
        ⇒ 探测必须**两段**：一段防抛错，一段防「参数被静默忽略、以为开了其实没开」。
           后者比崩更难查：画面色会整体偏暗，而且只在某些浏览器上。
     ② 颜色的唯一规范化入口（`#RRGGBB` 是 FORMAT §4.2 承认的格式，
        `fillOpacity` 要合成 alpha）。不在每个绘制函数里各写一遍拼色。

   内核纯度：不碰 document。`getContext2d` 收的是**外壳递进来的画布**
   （HTMLCanvasElement 或 OffscreenCanvas 都行）。
   ============================================================ */

/**
 * AOD 变暗系数。出处：`CorosLink-0.1.68/src/watchfaces/watchfaceStudio.ts:156`
 * `export const AOD_DIM_FACTOR = 0.55;`（配套 `dimHexColor(hex, factor)` :237）。
 *
 * ⚠ 本轮**故意不接通**（R03 §3「本轮 AOD 的变暗留着不接通即可」）。
 * 之所以把常量留下而不是等到 R15 再想起：这个 0.55 是上游事实，
 * 写在这里由 `test/fx751-design-render.test.mjs` 钉住值与出处；
 * R15 接通时改的是调用点，不是再抄一份数字。
 */
export const AOD_DIM_FACTOR = 0.55;

/** 本渲染器认识的色域。其它值一律当 sRGB 处理并报警。 */
export const DESIGN_COLOR_SPACES = ["srgb", "display-p3"];

/**
 * 拿 2D 上下文并**回读**实际生效的色域。
 * @param {{getContext:(t:string,o?:any)=>any}} surface 外壳给的画布
 * @param {{colorSpace?:string}} [options] 想要的色域；不给 = 浏览器默认（sRGB）
 * @returns {{ctx:any|null, colorSpace:string, requested:string|null, probed:{threw:boolean, ignored:boolean}}}
 */
export function getContext2d(surface, { colorSpace = null } = {}) {
  const result = { ctx: null, colorSpace: "srgb", requested: colorSpace || null, probed: { threw: false, ignored: false } };
  if (!surface || typeof surface.getContext !== "function") {
    result.probed.threw = true;
    return result;
  }
  let ctx = null;
  if (colorSpace) {
    try {
      ctx = surface.getContext("2d", { colorSpace });
    } catch {
      // 探测臂 1：Firefox 那一类「不支持就抛」。
      result.probed.threw = true;
      ctx = null;
    }
    if (!ctx) {
      // 抛错与返回 null 两种失败，都退回不带参数的默认上下文。
      try { ctx = surface.getContext("2d"); } catch { ctx = null; }
      result.colorSpace = "srgb";
      return { ...result, ctx };
    }
    const actual = readColorSpace(ctx);
    if (actual && actual !== colorSpace) {
      // 探测臂 2：参数被静默吃掉 —— 上下文拿到了，但色域不是要的那个。
      result.probed.ignored = true;
      result.colorSpace = actual;
    } else {
      result.colorSpace = actual || colorSpace;
    }
    return { ...result, ctx };
  }
  try { ctx = surface.getContext("2d"); } catch { ctx = null; }
  const actual = readColorSpace(ctx);
  if (actual) result.colorSpace = actual;
  return { ...result, ctx };
}

function readColorSpace(ctx) {
  try {
    const attrs = typeof ctx?.getContextAttributes === "function" ? ctx.getContextAttributes() : null;
    return attrs && typeof attrs.colorSpace === "string" ? attrs.colorSpace : null;
  } catch { return null; }
}

/** FORMAT §4.2 承认的颜色格式：`#RRGGBB`（6 位，不是 3 位缩写 —— 上游 config 也是按 6 位取的）。 */
export function isHexColor(value) {
  return /^#[0-9A-Fa-f]{6}$/.test(String(value ?? ""));
}

/** `#RRGGBB` → `{r,g,b}`；不合法返回 null（调用方决定是报警还是退回默认）。 */
export function hexToRgb(hex) {
  const text = String(hex ?? "");
  if (!isHexColor(text)) return null;
  return { r: parseInt(text.slice(1, 3), 16), g: parseInt(text.slice(3, 5), 16), b: parseInt(text.slice(5, 7), 16) };
}

/**
 * 把 `#RRGGBB` + alpha 合成一个 canvas 直接可用的 `rgba()`。
 * `fillOpacity` / `background.opacity` 走的都是这里 —— 不在每个绘制函数里各拼一次字符串。
 * 不合法的颜色返回 null（**不猜**：宁可不画并报警，不要把 "红色" 之类的输入悄悄变成黑色）。
 */
export function hexToRgba(hex, alpha = 1) {
  const rgb = hexToRgb(hex);
  if (!rgb) return null;
  const a = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1;
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${a})`;
}
