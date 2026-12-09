/* ============================================================
   AnimationModel.mjs —— 原生精灵动画（BIN 头 0x312）的**纯模型层**
   ------------------------------------------------------------
   逐条对齐 CorosLink 0.1.79：
     · `watchfaceAnimation.ts`（键名/帧时长/帧序/机器判断）
     · `watchfaceCompiler/compiler.ts:313-382`（0x94 字节记录的写入口径）
     · `watchfaceAnimationLimits.ts`（上限常量，值见下）
   为什么要有这一层：**编辑器（浏览器）与编译器（Node）必须用同一套规则** ——
   帧数上限、时长范围、帧目录命名、按机型播不播，任何一处各写一份，
   就会出现「预览说会动、表上不动」这类无法自查的偏差。

   ⚠ 这份文件只做纯计算：不读盘、不碰 DOM、不发网络。
   ============================================================ */

/** 固件的 0x94 字节记录里能放下的帧数：(0x94 − 0x3c) / 2。 */
export const MAX_ANIMATION_FRAMES = 44;
/** 每帧时长（毫秒）的上下限：u16，且 0 表示「关闭」。 */
export const MIN_ANIMATION_DELAY = 1;
export const MAX_ANIMATION_DELAY = 65535;
export const DEFAULT_ANIMATION_DELAY = 100;

/** Studio 自有键（COROS 的 DIY 编译器没有这条记录的键，所以由我们自己的编译器写回）。 */
export const ANIMATION_KEYS = {
  position: "cl_animation_pos",
  directory: "cl_animation_dir",
  delays: "cl_animation_delays_ms",
};
export const ANIMATION_CONFIG_KEYS = [ANIMATION_KEYS.position, ANIMATION_KEYS.directory, ANIMATION_KEYS.delays];

/* ---------------- 机型矩阵（唯一一份） ----------------
   上游 `watchfaceAnimation.ts` / `watchfaceAnimationLimits.ts`：AMOLED 的固件自己播；
   MIP 屏里只有这几款支持（帧要压进一个 64KB 的帧列表），其余 MIP 机型**不播**。
   ⚠ 这份表就是编译器 `writeAnimation()` 与编辑器预览共用的那一份 ——
     页面不许另抄一张「哪些机型能播」的清单，否则必然出现「预览在动、表上不动」。 */
export const MIP_ANIMATION_MODELS = Object.freeze(["pace-3", "nomad", "apex-4", "apex-2", "apex-2-pro"]);

/** 这台机器会不会播原生动画。`target` = `{ display, model }`（DESIGN_MODELS / 编译器目标同一套字段）。 */
export function watchPlaysAnimation(target) {
  if (!target) return false;
  if (target.display === "amoled") return true;
  return MIP_ANIMATION_MODELS.includes(String(target.model || ""));
}

/** 帧目录按帧数命名：`cl_animation_07`。上一版帧数不同留下的目录会变成「没被引用」而被清理。 */
export function animationFolder(frameCount) {
  return `cl_animation_${String(Math.max(1, Number(frameCount) || 1)).padStart(2, "0")}`;
}

/** 每帧时长夹到合法区间；非数字回默认值。 */
export function clampAnimationDelay(value) {
  return Number.isFinite(value)
    ? Math.min(MAX_ANIMATION_DELAY, Math.max(MIN_ANIMATION_DELAY, Math.round(value)))
    : DEFAULT_ANIMATION_DELAY;
}

/** 一帧一个时长：给的短了重复最后一个，长了截断。 */
export function normalizeAnimationDelays(delays, frameCount) {
  const list = (Array.isArray(delays) ? delays : []).map(clampAnimationDelay);
  const fallback = list.length ? list[list.length - 1] : DEFAULT_ANIMATION_DELAY;
  return Array.from({ length: Math.max(0, Number(frameCount) || 0) }, (_, i) => (list[i] ?? fallback));
}

/** 解析 `100,100,70`；不是整毫秒列表时返回 null（调用方决定报错还是回默认）。 */
export function parseAnimationDelays(value) {
  const parts = String(value ?? "").split(/[\s,]+/).filter(Boolean);
  if (!parts.length || parts.some((p) => !/^\d+$/.test(p))) return null;
  return parts.map(Number);
}

/** 循环里 `elapsed` 毫秒时应显示第几帧（用取模，不累积漂移）。 */
export function animationFrameAt(delays, elapsed) {
  const total = delays.reduce((sum, d) => sum + d, 0);
  if (!delays.length || total <= 0) return 0;
  let remaining = ((elapsed % total) + total) % total;
  for (let i = 0; i < delays.length; i++) {
    if (remaining < delays[i]) return i;
    remaining -= delays[i];
  }
  return delays.length - 1;
}

/** 距下一帧还有多少毫秒（给定时器用，不要 60Hz 轮询）。 */
export function animationNextChange(delays, elapsed) {
  const total = delays.reduce((sum, d) => sum + d, 0);
  if (!delays.length || total <= 0) return Infinity;
  let position = ((elapsed % total) + total) % total;
  for (const delay of delays) {
    if (position < delay) return Math.max(1, delay - position);
    position -= delay;
  }
  return 1;
}

/** 导出前的问题（null = 可以导出）。镜像编译器的检查，避免「走一遍编译才知道错」。 */
export function animationProblem(animation, frameSizes) {
  if (!animation?.enabled) return null;           // 关掉的动画不参与导出，也就不该挡路
  const frames = Array.isArray(animation.frames) ? animation.frames : [];
  if (!frames.length) return "动画没有帧。";
  if (frames.length > MAX_ANIMATION_FRAMES) return `动画有 ${frames.length} 帧；手表最多只能计 ${MAX_ANIMATION_FRAMES} 帧。`;
  const delays = Array.isArray(animation.delays) ? animation.delays : [];
  if (delays.length !== frames.length) return "每一帧都要有一个时长。";
  if (delays.some((d) => !Number.isInteger(d) || d < MIN_ANIMATION_DELAY || d > MAX_ANIMATION_DELAY)) {
    return `每帧时长必须是 ${MIN_ANIMATION_DELAY}–${MAX_ANIMATION_DELAY} 之间的整数毫秒。`;
  }
  if (Array.isArray(frameSizes) && frameSizes.length) {
    const [first] = frameSizes;
    if (frameSizes.some((s) => s.width !== first.width || s.height !== first.height)) {
      return `每一帧都必须是 ${first.width} × ${first.height}（和第一帧一样）。`;
    }
  }
  return null;
}

/** 生成要写进 config.txt 的三个值（坐标按目标分辨率缩放由调用方给 scale）。 */
export function animationConfigValues({ x = 0, y = 0, frames = [], delays = [] } = {}, scale = 1) {
  const count = Math.max(0, Number(frames.length) || 0);
  return {
    [ANIMATION_KEYS.position]: `{${Math.round((Number(x) || 0) * scale)},${Math.round((Number(y) || 0) * scale)}}`,
    [ANIMATION_KEYS.directory]: animationFolder(count),
    [ANIMATION_KEYS.delays]: normalizeAnimationDelays(delays, count).join(","),
  };
}

/** 帧文件在包内的相对路径：`cl_animation_07/00.png`（零填充保证字节序 = 播放序）。 */
export function animationFramePath(folder, index) {
  return `${folder}/${String(index).padStart(2, "0")}.png`;
}
