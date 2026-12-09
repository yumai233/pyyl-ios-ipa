/* ============================================================
   FX-469①：**服务端唯一的 COROS 发布队列**（全局串行 + 并发去重 + 背压）
   ------------------------------------------------------------
   改前的真实状态（读码确认，不是推测）：
     · `CorosGateway.requirePublish()` 只检查会话存不存在，**不排队、不加锁**；
     · `publishCanonical()`（PublishPipeline.mjs:158-204）无锁、可重入；
     · `publishWatchface()`（CorosPublish.mjs:133-179）同样无锁；
     · server.mjs 里 26 处 `rateLimit(...)` **没有一处**落在发布/写 COROS 的端点上；
     · 页面级互斥只有三个**各自模块内的布尔**（drop-convert 的 `pumping`、adapt 的 `A.busy`、
       adapt-all 的 `TAP.busy`），互不感知 ⇒ **多标签页 / 多入口同时发布会各打各的 COROS 请求**。
   站长规则：「所有标签页、批次和手动发布必须经过服务端共享的发布队列/锁；
   未经真实 API 限流和并发安全证据，不得并发创建或更新 COROS 表盘。」

   本模块只做三件事，且**只包住真正打 COROS 的那两步**：
     ① **全局串行**：同一进程内，任意时刻至多一个 COROS 发布在飞（先进先出，不许插队）；
     ② **并发去重**：**完全相同**的请求（同一份成品字节 + 同一机型 + 同一名字 + 同一源模板 + 同一语言）
        在同一时刻只发一次；后到的等前一个的结果，拿回**同一份**结果 ——
        这正是"重复点击 / 多标签页不能重复创建"的闸。密钥是内容哈希，不同作品必然不同键。
     ③ **背压**：等待队列有上限，满了直接 `PUBLISH_QUEUE_FULL` 如实拒绝，不无限堆内存。

   ⚠ 三条不许越过的线：
     · 本模块**不**代替、不绕开 `publishCanonical()`（它仍是唯一发布出口，判据 publish-caliber 钉着）；
       队列是在它**内部**包住两步网络调用的，任何调用方都绕不过去。
     · 队列**不重试**：失败原样抛给调用方。发布超时 = 结果不明，重试可能重复创建上游资源
       （规则③⑤），所以这里只接线，不做任何自动重发。
     · 队列**不改**任何请求内容：串行化只改变"什么时候发"，不改变"发什么"。
   ============================================================ */

/** 队列里最多等多少个（超过就如实拒绝，不无限吃内存 —— 规则②的背压）。 */
export const PUBLISH_QUEUE_MAX_WAITING = 24;

let running = false;                 // 是否有 COROS 发布在飞
const waiting = [];                  // FIFO：{ key, run, resolve, reject }
const inflight = new Map();          // key -> Promise（并发去重）
const stats = { started: 0, deduped: 0, rejected: 0, done: 0, failed: 0, maxQueue: 0 };

/** 测试与界面的只读观测口（不改行为）。 */
export function publishQueueStats() {
  return { ...stats, running, queued: waiting.length, inflight: inflight.size };
}
/** 仅供测试复位（服务运行期不许调用）。 */
export function __resetPublishQueue() {
  running = false; waiting.length = 0; inflight.clear();
  stats.started = stats.deduped = stats.rejected = stats.done = stats.failed = stats.maxQueue = 0;
}

function pump() {
  if (running) return;
  const next = waiting.shift();
  if (!next) return;
  running = true;
  Promise.resolve()
    .then(() => next.run())
    .then(
      (v) => { running = false; next.resolve(v); pump(); },
      (e) => { running = false; next.reject(e); pump(); },
    );
}

/**
 * 把一个"打 COROS"的动作放进全局队列。
 * @param {string} key 并发去重键（必须能唯一代表"这一次发布的内容"，见文件头说明）
 * @param {() => Promise<any>} run 真正执行的动作
 * @returns {Promise<any>} 前一个的在飞结果（去重命中时）或本次结果；失败原样抛出
 */
export function enqueuePublish(key, run) {
  const k = String(key || "");
  /* ② 并发去重：完全相同的请求正在飞 ⇒ 等它的结果，**不再发第二次**。 */
  if (k && inflight.has(k)) {
    stats.deduped += 1;
    return inflight.get(k);
  }
  /* ③ 背压：等的人太多了就如实拒绝（调用方据此提示"前面还有 N 个在排队"）。 */
  if (waiting.length >= PUBLISH_QUEUE_MAX_WAITING) {
    stats.rejected += 1;
    return Promise.reject(Object.assign(
      new Error(`发布队列已满（前面还有 ${waiting.length} 个在排队），这次没有提交到 COROS。请等前面的跑完再试。`),
      { code: "PUBLISH_QUEUE_FULL" },
    ));
  }
  stats.started += 1;
  const p = new Promise((resolve, reject) => {
    waiting.push({ key: k, run, resolve, reject });
    stats.maxQueue = Math.max(stats.maxQueue, waiting.length);
  });
  const tracked = p.then(
    (v) => { stats.done += 1; if (k) inflight.delete(k); return v; },
    (e) => { stats.failed += 1; if (k) inflight.delete(k); throw e; },
  );
  if (k) inflight.set(k, tracked);
  pump();
  return tracked;
}
