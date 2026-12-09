/* ============================================================
   studio/renderWorkerProtocol — 渲染 Worker 的消息契约（P28）
   ------------------------------------------------------------
   纯数据、浏览器/Node 通用：
     render  主线程 → worker：{ type:"render", id, doc, width, height, mode }
     cancel  主线程 → worker：{ type:"cancel", id }
     result  worker → 主线程：{ type:"result", id, bitmap?, stats }
     error   worker → 主线程：{ type:"error", id, code, message }
   约束：同一时刻只允许一个 render 在算（单飞），新的 render 会取消旧的。
   ============================================================ */

export const RENDER_MODES = Object.freeze(["normal", "aod"]);

export function createRenderRequest({ id, doc, width = 800, height = 800, mode = "normal" } = {}) {
  if (!id) throw new Error("render request 需要 id");
  if (!doc || typeof doc !== "object") throw new Error("render request 需要 doc");
  if (!RENDER_MODES.includes(mode)) throw new Error(`未知渲染模式 ${mode}`);
  return { type: "render", id: String(id), doc, width: Number(width) || 800, height: Number(height) || 800, mode };
}

export function createCancel(id) {
  if (!id) throw new Error("cancel 需要 id");
  return { type: "cancel", id: String(id) };
}

export function createResult(id, payload = {}) {
  return { type: "result", id: String(id), ...payload };
}

export function createError(id, code, message) {
  return { type: "error", id: String(id), code: String(code || "RENDER_FAILED"), message: String(message || "") };
}

/** 校验从 worker 回来的消息（结果/错误/取消回执）。 */
export function validateRenderMessage(message) {
  const m = message || {};
  if (!["result", "error", "cancelled"].includes(m.type)) return { ok: false, reason: "未知消息类型" };
  if (!m.id) return { ok: false, reason: "缺少 id" };
  if (m.type === "error" && !m.code) return { ok: false, reason: "错误缺少 code" };
  return { ok: true };
}

export function createCancelled(id) {
  return { type: "cancelled", id: String(id) };
}
