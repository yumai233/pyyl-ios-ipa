/* ============================================================
   FX-1281 · 运动分隔（exercise separator）—— 烘焙件，不是固件键
   ------------------------------------------------------------
   依据：CorosLink-0.1.68/src/watchfaces/watchfaceBackground.ts:48-131
     `drawExerciseSeparator()`：在 (x,y) 处居中画一个 `:`（或 artwork 图片），
     size×scale 定字高、color 上色；**画进背景**（所以表上不依赖任何 config 键）。
     上游还有 artwork / fontWeight / fontStyle —— 我们没有 artwork 通道，
     所以只接受 enabled/x/y/size/scale/color，别的键校验器直接报未知键（不静默丢）。

   为什么单独一个模块：渲染器是零 DOM 的纯函数；这里只做"归一化 + 画"，便于单测。
   ============================================================ */

const MASTER = 800;

/** 归一化：非法/缺省值给安全默认（默认位置照上游 infer 的 400/640、size 64）。 */
export function normalizeExerciseSeparator(value) {
  const item = value && typeof value === "object" ? value : null;
  if (!item) return null;
  const num = (raw, fallback) => (Number.isFinite(Number(raw)) ? Number(raw) : fallback);
  const size = num(item.size, 64);
  const scale = num(item.scale, 1);
  return {
    enabled: item.enabled !== false,
    x: num(item.x, 400),
    y: num(item.y, 640),
    size: size > 0 ? size : 64,
    scale: scale > 0 ? scale : 1,
    color: /^#[0-9a-f]{6}$/i.test(String(item.color || "")) ? String(item.color).toLowerCase() : "#ffffff",
  };
}

/** 字高（母版 px → 画布 px）：上游 `separator.size * separator.scale * coordinateScale`。 */
export function exerciseSeparatorHeight(separator, scale = 1) {
  const item = normalizeExerciseSeparator(separator);
  if (!item) return 0;
  const k = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return Math.max(1, item.size * item.scale * k);
}

/**
 * 把 `:` 画到 ctx 上（母版坐标 × scale）。返回是否画了。
 * 字体用 system-ui 的粗体 —— 上游默认也是 system-ui + 700，因为这是**烘焙**进位图的字形，
 * 不是手表字库（所以不受模板字模/官方字库影响）。
 */
export function paintExerciseSeparator(ctx, separator, { scale = 1 } = {}) {
  const item = normalizeExerciseSeparator(separator);
  if (!item || !item.enabled || !ctx || typeof ctx.fillText !== "function") return false;
  const k = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const height = exerciseSeparatorHeight(item, k);
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `700 ${Math.round(height)}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  ctx.fillStyle = item.color;
  ctx.fillText(":", item.x * k, item.y * k);
  ctx.restore();
  return true;
}

/** 母版尺寸（判据/预览用；非 800 母版时按比例换算由调用方负责）。 */
export const EXERCISE_SEPARATOR_MASTER = MASTER;
