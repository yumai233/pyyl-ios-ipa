/* ============================================================
   MoveStyles — CLINK-G18：久坐提醒三风格（figure / hourglass / ring）
   ------------------------------------------------------------
   证据（docs/LINK-KEY-EVIDENCE.md §6）：
     · 固件只有 `sedentary_icon_pos` + `sedentary_icon_dir`，官方目录 7 帧；
     · C-LINK 的 FaceMove 每套 **6 帧**，每帧三层 PNG：glyph / accent / alert；
     · **6 帧素材 → 7 帧固件** 的映射没有证据（UNKNOWN）。
   ⇒ 本轮只做「单帧三风格」：
       · 每套 6 张已经合成好的 PNG（用户从本机导入；仓库不内置任何官方 PNG）；
       · 三层 **颜色键** 没有证据 ⇒ `MOVE_LAYER_KEY_STATUS = "BLOCKED"`，不做逐层改色；
       · 固件导出仍是 7 帧目录，6→7 映射未知 ⇒ `moveStyleExportPlan()` 明确 BLOCKED，
         不把 6 帧硬塞成 7 帧。
   ============================================================ */

export const MOVE_STYLE_FRAME_COUNT = 6;

/** 三风格；名字照 Link，不翻译成另一种语义。 */
export const MOVE_STYLES = Object.freeze([
  { id: "figure", label: "Figure", labelZh: "人形", frames: MOVE_STYLE_FRAME_COUNT },
  { id: "hourglass", label: "Hourglass", labelZh: "沙漏", frames: MOVE_STYLE_FRAME_COUNT },
  { id: "ring", label: "Ring", labelZh: "圆环", frames: MOVE_STYLE_FRAME_COUNT },
]);

/** 每帧的三层 PNG 名字（素材证据；不是可写的固件色键）。 */
export const MOVE_LAYER_ORDER = Object.freeze(["glyph", "accent", "alert"]);

/** 三色层 **颜色键** 没有证据：标 BLOCKED；只保留名字，不猜键。 */
export const MOVE_LAYER_KEY_STATUS = "BLOCKED";
export const MOVE_LAYER_KEY_REASON = "G02 只确证了 glyph/accent/alert 三层 PNG 素材，没有三色层颜色键；不做逐层改色。";

/** 固件只有 7 帧目录；素材 6 帧的映射没有证据，不导出。 */
export const MOVE_EXPORT_STATUS = "BLOCKED";
export const MOVE_EXPORT_REASON = "素材每套 6 帧，固件 sedentary_icon_dir 是 7 帧；6→7 映射 UNKNOWN，不能猜。";

const DATA_URL_RE = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;
const STYLE_IDS = MOVE_STYLES.map((style) => style.id);

export function moveStyleDef(id) {
  return MOVE_STYLES.find((style) => style.id === String(id || "")) || null;
}

/** 组件当前选择；空串 = 使用模板自带的 COROS 原样（旧稿行为不变）。 */
export function moveStyleOf(component) {
  const id = String(component?.binding?.moveStyle || "");
  return STYLE_IDS.includes(id) ? id : "";
}

/** 只收正好 6 张 PNG dataURL（用户本机导入的合成帧）。 */
export function normalizeMoveFrames(frames) {
  const list = Array.isArray(frames) ? frames : [];
  if (list.length !== MOVE_STYLE_FRAME_COUNT) {
    return { ok: false, code: "MOVE_STYLE_FRAME_COUNT", message: `久坐样式需要正好 ${MOVE_STYLE_FRAME_COUNT} 帧，实际 ${list.length} 帧。` };
  }
  for (const frame of list) {
    if (typeof frame !== "string" || !DATA_URL_RE.test(frame)) {
      return { ok: false, code: "MOVE_STYLE_FRAME_INVALID", message: "每一帧都必须是 PNG dataURL。" };
    }
  }
  return { ok: true, frames: list.slice() };
}

/** design.moveStyles[style].frames（只读；非法/缺失返回 []）。 */
export function moveStyleFrames(design, component) {
  const style = moveStyleOf(component);
  if (!style) return [];
  const entry = design?.moveStyles && typeof design.moveStyles === "object" ? design.moveStyles[style] : null;
  const checked = normalizeMoveFrames(entry?.frames);
  return checked.ok ? checked.frames : [];
}

/** 按状态样例取帧；超出 6 帧时返回 null（不拿最后一帧冒充第 7 帧）。 */
export function moveFrameOf(design, component, sample = 0) {
  const frames = moveStyleFrames(design, component);
  const index = Math.round(Number(sample));
  if (!frames.length || !Number.isFinite(index) || index < 0 || index >= frames.length) return null;
  return frames[index];
}

/**
 * 导出计划：选了风格但没有 6→7 证据 ⇒ 明确 BLOCKED。
 * @returns {{ok:true,style:string,frames:string[],status:"preview-only"}|{ok:false,code:string,style:string,reason:string,frames:string[]}}
 */
export function moveStyleExportPlan(design, component) {
  const style = moveStyleOf(component);
  if (!style) return { ok: true, style: "", frames: [], status: "preview-only" };
  const frames = moveStyleFrames(design, component);
  if (!frames.length) {
    return { ok: false, code: "MOVE_STYLE_FRAMES_MISSING", style, reason: "这个风格还没有从本机导入 6 帧。", frames: [] };
  }
  return { ok: false, code: "MOVE_STYLE_EXPORT_BLOCKED", style, reason: MOVE_EXPORT_REASON, frames };
}
