/* ============================================================
   studio/renderWorkerHost — 渲染 Worker 的“单飞 / 取消 / 兜底”（P28）
   ------------------------------------------------------------
   主线程只做消息编排，**不跑绘制**：
     · 单飞：同一时刻只有一个 render 在算；期间只保留**最新**一个排队，中间的直接 superseded；
     · 取消：新请求/`cancelAll()` 会给在算的那个发 `cancel`；
     · 错误：worker 的 `error` 消息转成 Promise 拒绝（带 code）；
     · 兜底：没有 Worker（或创建失败）时退回 `inlineRender`，能力退化为无操作而不是炸主流程。
   ============================================================ */
import { createCancel, createRenderRequest, validateRenderMessage } from "./renderWorkerProtocol.mjs";

export class RenderSupersededError extends Error {
  constructor(id) { super(`RENDER_SUPERSEDED: ${id}`); this.name = "RenderSupersededError"; this.code = "RENDER_SUPERSEDED"; }
}
export class RenderCancelledError extends Error {
  constructor(id) { super(`RENDER_CANCELLED: ${id}`); this.name = "RenderCancelledError"; this.code = "RENDER_CANCELLED"; }
}
export class RenderFailedError extends Error {
  constructor(code, message) { super(`RENDER_FAILED: ${code} ${message || ""}`.trim()); this.name = "RenderFailedError"; this.code = code || "RENDER_FAILED"; }
}

/**
 * @param {{createWorker?: () => {postMessage:Function, addEventListener?:Function, on?:Function, terminate?:Function} | null,
 *          inlineRender?: (request:object) => Promise<object>|object,
 *          onWorkerMessage?: (handler:(msg:object)=>void, worker:object) => void}} options
 */
export function createRenderWorkerHost({ createWorker, inlineRender, onWorkerMessage } = {}) {
  let worker = null;
  let workerBroken = false;
  let seq = 0;
  let active = null;      // { id, resolve, reject }
  let queued = null;      // { request, resolve, reject }
  let cancelling = null;  // 正在等 worker 回执的 id
  let disposed = false;

  const settle = (handle, fn, value) => {
    if (!handle) return;
    try { fn(value); } catch { /* 回调异常不影响队列 */ }
  };

  function failActive(code, message) {
    if (!active) return;
    const handle = active;
    active = null;
    settle(handle, handle.reject, new RenderFailedError(code, message));
    pump();
  }

  function attach(instance) {
    const handler = (raw) => {
      const msg = typeof raw === "string" ? JSON.parse(raw) : (raw?.data ?? raw);
      const check = validateRenderMessage(msg);
      if (!check.ok) return;
      if (msg.type === "cancelled") {
        if (cancelling === String(msg.id)) { cancelling = null; pump(); }
        return;
      }
      if (!active || String(msg.id) !== active.id) return;
      const handle = active;
      active = null;
      if (msg.type === "error") settle(handle, handle.reject, new RenderFailedError(msg.code, msg.message));
      else settle(handle, handle.resolve, msg);
      pump();
    };
    if (typeof onWorkerMessage === "function") onWorkerMessage(handler, instance);
    else if (typeof instance.addEventListener === "function") instance.addEventListener("message", handler);
    else if (typeof instance.on === "function") instance.on("message", handler);
    else throw new Error("worker 没有消息入口（addEventListener/on）");
  }

  function ensureWorker() {
    if (worker || workerBroken || disposed) return worker;
    try {
      worker = typeof createWorker === "function" ? createWorker() : null;
      if (!worker) { workerBroken = true; return null; }
      attach(worker);
      return worker;
    } catch {
      worker = null;
      workerBroken = true;
      return null;
    }
  }

  function settleQueuedSuperseded() {
    if (!queued) return;
    const old = queued;
    queued = null;
    settle(old, old.reject, new RenderSupersededError(old.request.id));
  }

  async function runInline(request) {
    if (typeof inlineRender !== "function") throw new RenderFailedError("NO_RENDERER", "没有 Worker 也没有 inlineRender");
    const result = await Promise.resolve(inlineRender(request));
    return { type: "result", id: request.id, ...(result || {}) };
  }

  function requestCancel(id) {
    cancelling = String(id);
    try { worker?.postMessage(createCancel(id)); } catch { /* worker 已死 */ }
    /* 兜底：worker 不回执（老实现/已崩溃）时不永久卡住队列。 */
    setTimeout(() => {
      if (cancelling === String(id)) { cancelling = null; pump(); }
    }, 200);
  }

  function pump() {
    if (active || !queued || disposed || cancelling) return;
    const job = queued;
    queued = null;
    const instance = ensureWorker();
    if (!instance) {
      active = { id: job.request.id, resolve: job.resolve, reject: job.reject };
      runInline(job.request)
        .then((result) => {
          if (!active || active.id !== job.request.id) return;
          const handle = active;
          active = null;
          settle(handle, handle.resolve, result);
          pump();
        })
        .catch((e) => {
          if (!active || active.id !== job.request.id) return;
          const handle = active;
          active = null;
          settle(handle, handle.reject, e instanceof RenderFailedError ? e : new RenderFailedError("INLINE_FAILED", e?.message));
          pump();
        });
      return;
    }
    active = { id: job.request.id, resolve: job.resolve, reject: job.reject };
    try { instance.postMessage(job.request); } catch (e) {
      failActive("WORKER_POST_FAILED", e?.message);
    }
  }

  return {
    get busy() { return Boolean(active); },
    get pending() { return Boolean(queued); },
    get workerActive() { return Boolean(worker) && !workerBroken; },
    /** 单飞：在算时只保留最新一个；被顶掉的以 RENDER_SUPERSEDED 拒绝。 */
    render({ doc, width, height, mode } = {}) {
      if (disposed) return Promise.reject(new RenderFailedError("DISPOSED", "host 已释放"));
      const request = createRenderRequest({ id: `r${++seq}`, doc, width, height, mode });
      return new Promise((resolve, reject) => {
        settleQueuedSuperseded();
        if (active) {
          const old = active;
          active = null;
          settle(old, old.reject, new RenderSupersededError(old.id));
          requestCancel(old.id);
        }
        queued = { request, resolve, reject };
        pump();
      });
    },
    cancelAll() {
      if (active) {
        const old = active;
        active = null;
        settle(old, old.reject, new RenderCancelledError(old.id));
        requestCancel(old.id);
      }
      settleQueuedSuperseded();
    },
    dispose() {
      this.cancelAll();
      disposed = true;
      try { worker?.terminate?.(); } catch { /* ignore */ }
      worker = null;
    },
  };
}
