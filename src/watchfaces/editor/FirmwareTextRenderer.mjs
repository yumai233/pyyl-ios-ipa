/* ============================================================
   FirmwareTextRenderer — G34F：固件文本只按**真实字模帧**排版和绘制
   ------------------------------------------------------------
   固件是怎么画的：每一个数字/标签都是一张 PNG 帧，固件按帧宽推进、贴在整数坐标上；
   时间冒号是单独的 `colon_icon` 图标（不是文本），时/分之间留一条 gutter。
   所以预览也必须：
     · 只 `drawImage` 帧，**绝不 `fillText`**（浏览器字体不参与固件文本）；
     · 槽位/基线/字距/对齐与 config 同一套算式（本模块是唯一实现）；
     · 缺任何一帧就返回 `FIRMWARE_TEXT_FRAMES_MISSING`，返回错误而不是退回浏览器字体。

   输入帧的形状（调用方给什么就画什么，不重采样）：
     frame = { image, width, height }   // image 是 CanvasImageSource；宽高是帧的原始像素
   字体槽由调用方解析（内置 01/02/03 / 官方字体 / 模板字模 / 随包字模），
   本模块只认"这一串字符对应的帧"，因此预览与编译可以共用同一份帧。
   ============================================================ */

export const FIRMWARE_TEXT_FRAMES_MISSING = "FIRMWARE_TEXT_FRAMES_MISSING";

const finite = (value) => Number.isFinite(Number(value));

function frameOf(frames, char) {
  if (!frames) return null;
  if (typeof frames.get === "function") return frames.get(char) || frames.get(Number(char)) || null;
  if (Array.isArray(frames)) {
    const index = /^\d$/.test(char) ? Number(char) : -1;
    return index >= 0 ? frames[index] || null : null;
  }
  return frames[char] || null;
}

function frameSize(frame) {
  const width = Math.round(Number(frame?.width) || 0);
  const height = Math.round(Number(frame?.height) || 0);
  return width > 0 && height > 0 ? { width, height } : null;
}

/**
 * 固件文本排版（纯函数）。
 * @param {{text:string, frames:Map|Array|object, box:{x,y,w,h}, target?:number,
 *          align?:"left"|"center"|"right", cell?:{width,height}, colonAt?:number,
 *          gutter?:number, minusFrame?:object}} spec
 * @returns {{ok:true, slots:Array, width:number, height:number, missing:[], colonAt:number}
 *          |{ok:false, code:string, missing:string[], message:string}}
 */
export function layoutFirmwareText(spec = {}) {
  const text = String(spec.text == null ? "" : spec.text);
  const box = spec.box || {};
  if (!["x", "y", "w", "h"].every((axis) => finite(box[axis]))) {
    return { ok: false, code: FIRMWARE_TEXT_FRAMES_MISSING, missing: [], message: "box 不是四个有限数字" };
  }
  const chars = [...text];
  const colonAt = Number.isInteger(spec.colonAt)
    ? spec.colonAt
    : chars.indexOf(":");
  const gutter = colonAt >= 0 ? Math.max(2, Math.round(Number(spec.gutter) || 0)) : 0;

  /* 日期标签（MON / 10月 / 周一…）在固件里是**整串一帧**：一帧按盒左上 1:1 贴。 */
  if (spec.single) {
    const frame = frameOf(spec.frames, text);
    const size = frameSize(frame);
    if (!frame || !size) {
      return { ok: false, code: FIRMWARE_TEXT_FRAMES_MISSING, missing: [text], message: `缺整串标签帧：${text}` };
    }
    return {
      ok: true,
      slots: [{ char: text, index: 0, frame, x: Math.round(Number(box.x)), y: Math.round(Number(box.y)), w: size.width, h: size.height }],
      width: size.width,
      height: size.height,
      missing: [],
      colonAt: -1,
      target: Math.round(Number(spec.target) || 0),
    };
  }

  const missing = [];
  const entries = [];
  let minus = null;
  for (const [index, char] of chars.entries()) {
    if (char === ":") continue;   /* 固件冒号是独立图标（colon_icon），不在这串字模里 */
    if (char === "-" && spec.minusFrame) {
      const size = frameSize(spec.minusFrame);
      if (size) { minus = { char, index, frame: spec.minusFrame, size }; continue; }
    }
    const frame = char === "-" && spec.minusFrame ? spec.minusFrame : frameOf(spec.frames, char);
    const size = frameSize(frame);
    if (!frame || !size) { missing.push(char); continue; }
    entries.push({ char, index, frame, size });
  }
  if (missing.length) {
    return {
      ok: false,
      code: FIRMWARE_TEXT_FRAMES_MISSING,
      missing: [...new Set(missing)],
      message: `缺字模帧：${[...new Set(missing)].join("")}`,
    };
  }

  /* 数字帧必须同尺寸（固件按帧宽推进）；减号是独立图标，允许自己的尺寸。 */
  const sizes = new Set(entries.map((entry) => `${entry.size.width}x${entry.size.height}`));
  if (sizes.size > 1) {
    return { ok: false, code: FIRMWARE_TEXT_FRAMES_MISSING, missing: [], message: `字模帧尺寸不一致：${[...sizes].join(" / ")}` };
  }
  const cell = entries.length ? entries[0].size : frameSize(spec.cell) || { width: 0, height: 0 };
  const totalW = (minus ? minus.size.width : 0) + entries.length * cell.width + gutter;
  const align = spec.align === "left" ? "left" : spec.align === "right" ? "right" : "center";
  const startX = Math.round(align === "left" ? Number(box.x)
    : align === "right" ? Number(box.x) + Number(box.w) - totalW
      : Number(box.x) + (Number(box.w) - totalW) / 2);
  const startY = Math.round(Number(box.y) + (Number(box.h) - cell.height) / 2);

  const slots = [];
  if (minus) {
    slots.push({
      char: minus.char,
      index: minus.index,
      frame: minus.frame,
      x: startX,
      y: Math.round(Number(box.y) + (Number(box.h) - minus.size.height) / 2),
      w: minus.size.width,
      h: minus.size.height,
    });
  }
  const digitsStart = startX + (minus ? minus.size.width : 0);
  let digitIndex = 0;
  for (const entry of entries) {
    const shift = colonAt >= 0 && entry.index >= colonAt ? gutter : 0;
    slots.push({
      char: entry.char,
      index: entry.index,
      frame: entry.frame,
      x: digitsStart + digitIndex * cell.width + shift,
      y: startY,
      w: cell.width,
      h: cell.height,
    });
    digitIndex += 1;
  }
  return {
    ok: true,
    slots,
    width: totalW,
    height: cell.height,
    missing: [],
    colonAt,
    target: Math.round(Number(spec.target) || 0),
  };
}

/** 只画帧（`drawImage`），不调用任何文本 API。返回画了几张。 */
export function paintFirmwareText(ctx, layout) {
  if (!ctx || !layout?.ok) return 0;
  let painted = 0;
  for (const slot of layout.slots) {
    const image = slot.frame?.image;
    if (!image) continue;
    ctx.drawImage(image, slot.x, slot.y, slot.w, slot.h);
    painted += 1;
  }
  return painted;
}

/** 一步到位：排版 + 绘制。失败时**什么都不画**（不静默退回浏览器字体）。 */
export function renderFirmwareText(ctx, spec = {}) {
  const layout = layoutFirmwareText(spec);
  if (!layout.ok) return layout;
  return { ...layout, painted: paintFirmwareText(ctx, layout) };
}
