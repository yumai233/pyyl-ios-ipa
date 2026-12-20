/* ============================================================
   studio/animation — 动画帧规则（P26）
   ------------------------------------------------------------
   事实（与编译器一致）：最多 **44** 帧、每帧同尺寸、延迟 1–65535ms、
   MIP 一个帧列表最多 **64KB**（0x10000）。键由我们自己的 `cl_animation_*`
   命名（COROS 没有对应键）。
   ============================================================ */

export const ANIMATION_KEYS = Object.freeze({
  position: "cl_animation_pos",
  directory: "cl_animation_dir",
  delays: "cl_animation_delays_ms",
});

export const MAX_ANIMATION_FRAMES = 44;
export const MIN_ANIMATION_DELAY = 1;
export const MAX_ANIMATION_DELAY = 65535;
export const MIP_FRAME_LIST_BYTES = 0xffff;

/** `100,100,70`、空格分隔或单个值（应用到每一帧）；空列表不再默认 100，和编译器同口径抛错。 */
export function parseAnimationDelays(value, frames) {
  const parts = String(value ?? "").trim().split(/[\s,]+/).filter(Boolean);
  if (!parts.length) throw new Error(`${ANIMATION_KEYS.delays} 必须是整数毫秒列表，如 100,100,100`);
  if (parts.some((p) => !/^\d+$/.test(p))) throw new Error(`${ANIMATION_KEYS.delays} 必须是整数毫秒列表，如 100,100,100`);
  let list = parts.map(Number);
  if (list.length === 1 && frames > 1) list = Array.from({ length: frames }, () => list[0]);
  if (list.length !== frames) throw new Error(`动画有 ${frames} 帧，但给了 ${list.length} 个延迟`);
  if (list.some((d) => d < MIN_ANIMATION_DELAY || d > MAX_ANIMATION_DELAY)) throw new Error("延迟必须在 1–65535ms");
  return list;
}

/**
 * 计划校验（不画帧）：帧数、尺寸一致、延迟、MIP 体积。
 * @param {{frames:number, sizes?:Array<{width:number,height:number}>, delays:string|number[], display?:string, bytesPerFrame?:number[]}} plan
 */
export function validateAnimationPlan(plan) {
  const errors = [];
  const frames = Number(plan?.frames) || 0;
  if (frames < 1) errors.push("至少 1 帧");
  if (frames > MAX_ANIMATION_FRAMES) errors.push(`最多 ${MAX_ANIMATION_FRAMES} 帧（给了 ${frames}）`);
  const sizes = plan?.sizes || [];
  if (sizes.length && new Set(sizes.map((s) => `${s.width}x${s.height}`)).size > 1) errors.push("每帧尺寸必须一致");
  if (plan?.delays !== undefined) {
    try { parseAnimationDelays(plan.delays, Math.max(1, frames)); } catch (e) { errors.push(e.message); }
  }
  if (plan?.display === "mip" && Array.isArray(plan.bytesPerFrame)) {
    /* 与 compiler 的 planMipAnimation 同口径：u16 帧结束表限制的是列表字节总和（<= 0xffff）。 */
    const total = plan.bytesPerFrame.reduce((sum, b) => sum + (Number(b) || 0), 0);
    if (total > MIP_FRAME_LIST_BYTES) errors.push(`MIP 帧列表超过 ${MIP_FRAME_LIST_BYTES} 字节（64KB）`);
  }
  return { ok: errors.length === 0, errors };
}

/** 写进 config 的三个键（值都已校验过）。 */
export function animationConfigValues({ position = "{0,0}", directory, delays }) {
  if (!directory) throw new Error("动画缺少帧目录");
  if (!/^[\w./\\-]+$/.test(String(directory))) throw new Error("动画目录只能是相对路径");
  return {
    [ANIMATION_KEYS.position]: String(position),
    [ANIMATION_KEYS.directory]: String(directory),
    [ANIMATION_KEYS.delays]: Array.isArray(delays) ? delays.join(",") : String(delays),
  };
}
