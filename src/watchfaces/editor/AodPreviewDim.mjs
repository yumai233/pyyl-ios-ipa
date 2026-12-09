/* ============================================================
   AodPreviewDim — G34K：息屏预览压暗的唯一实现
   ------------------------------------------------------------
   以前这段代码只活在 `face-editor.js` 里（`paintAodPreviewDim`），于是
   “预览的 AOD 压暗”和“包内 AODbg / *_font_color 的 0.55”无法被同一条测试
   同时调用。这里把它提出来：

     · 编辑器和 `test/parity/` 都 import 这一份；
     · 黑层 alpha 只认 `AOD_PREVIEW_OVERLAY_ALPHA`（= 1 - 0.55）；
     · 两条豁免原样保留：
       ① 导入稿自带 AOD 字模/颜色 ⇒ 不盖（`aodPreviewNeedsDim`）；
       ② 显式 AOD 颜色的层 ⇒ 用压暗前快照按组件盒还原；
       ③ G34H：analog 指针的 hand PNG 编译端不压 ⇒ 预览也不压。

   纯 canvas 操作，不做颜色空间转换（固件是 8-bit 直乘）。
   ============================================================ */
import { AOD_PREVIEW_OVERLAY_ALPHA, aodPreviewNeedsDim, aodExplicitColorIds } from "./AodTone.mjs";
import { EDITOR_MASTER } from "./EditorMaster.mjs";

export function paintAodPreviewDim(ctx, design, view, screen, { createCanvas = null, maskCanvas = null } = {}) {
  if (!ctx || !aodPreviewNeedsDim(design)) return false;
  const w = ctx.canvas?.width || Number(screen) || EDITOR_MASTER.width;
  const h = ctx.canvas?.height || Number(screen) || EDITOR_MASTER.height;
  const scale = (Number(screen) > 0 ? Number(screen) : w) / EDITOR_MASTER.width;
  const ids = new Set(aodExplicitColorIds(design));
  /* G34H：编译端**不压**指针手部（hand PNG 原样发）⇒ 预览也不能把指针压暗。 */
  for (const c of view?.components || []) {
    if (c?.type === "analog" && c.id) ids.add(String(c.id));
  }
  let snapshot = null;
  const makeCanvas = typeof createCanvas === "function"
    ? () => createCanvas(w, h)
    : (typeof document !== "undefined" ? () => document.createElement("canvas") : null);
  if (ids.size) {
    try {
      snapshot = makeCanvas ? makeCanvas() : null;
      if (snapshot) {
        snapshot.width = w; snapshot.height = h;
        snapshot.getContext("2d")?.drawImage(ctx.canvas, 0, 0);
      }
    } catch { snapshot = null; }
  }
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const overlayAlpha = `rgba(0,0,0,${AOD_PREVIEW_OVERLAY_ALPHA})`;
  /* G37：AOD 专属背景在编译端是**原样用**的（不再压暗）；所以压暗层只能落在
     固件层上。调用方给 maskCanvas（只画固件层的透明画布）时，用 destination-in
     把黑层裁成“组件形状”，背景保持原亮度。没有专属背景时背景是纯黑，直接盖
     与裁形状等价，仍走原来的快路径。 */
  if (maskCanvas) {
    let overlay = null;
    try {
      overlay = makeCanvas ? makeCanvas() : null;
      if (overlay) {
        overlay.width = w; overlay.height = h;
        const octx = overlay.getContext("2d");
        if (octx) {
          octx.clearRect(0, 0, w, h);
          octx.fillStyle = overlayAlpha;
          octx.fillRect(0, 0, w, h);
          octx.globalCompositeOperation = "destination-in";
          octx.drawImage(maskCanvas, 0, 0, w, h);
        } else overlay = null;
      }
    } catch { overlay = null; }
    if (overlay) ctx.drawImage(overlay, 0, 0, w, h);
    else { ctx.fillStyle = overlayAlpha; ctx.fillRect(0, 0, w, h); }
  } else {
    ctx.fillStyle = overlayAlpha;
    ctx.fillRect(0, 0, w, h);
  }
  /* 显式 AOD 颜色的层：编译端不压，预览也不能把它压暗 —— 用压暗前快照按组件盒还原。 */
  if (snapshot) {
    try {
      ctx.save();
      ctx.beginPath();
      for (const c of view?.components || []) {
        if (!ids.has(String(c?.id || "")) || c.visible === false || !c.box) continue;
        ctx.rect(Number(c.box.x) * scale, Number(c.box.y) * scale, Number(c.box.w) * scale, Number(c.box.h) * scale);
      }
      ctx.clip();
      ctx.drawImage(snapshot, 0, 0);
      ctx.restore();
    } catch { /* 快照失败只影响豁免层 */ }
  }
  ctx.restore();
  return true;
}
