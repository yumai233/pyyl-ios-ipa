/* ============================================================
   EmbedProtocol —— FX-1212：编辑器 iframe 宿主协议（纯函数）
   ------------------------------------------------------------
   子 → 父（编辑器发出）：
     { type: "coros-editor:ready",  version: 1 }
     { type: "coros-editor:height", height: <px> }
     { type: "coros-editor:state",  view: "drafts"|"edit", draftId, dirty }

   父 → 子（宿主发来）：
     { type: "coros-editor:theme", theme: "ivory-pace" }
     { type: "coros-editor:route", hash: "#drafts" | "#edit/<id>" }

   安全口径（协议本身写死，不靠调用方自觉）：
     · 只接受**同源**消息：`event.origin === location.origin`，别的来源一律丢弃；
     · 发消息时 targetOrigin 必须是自己的 origin，**禁止 `"*"`**；
     · 消息里**不带**账号 / cookie / 草稿名称 / 草稿全文，只允许 state 里那三个字段；
     · theme 只接受 `[a-z0-9-]{1,40}`（未知主题最多不生效，不会注入任何东西）；
     · route 只接受 `#drafts` 或 `#edit/<组件 id 同款字符集>`，其它一律拒绝。
   ============================================================ */

export const EMBED_PROTOCOL_VERSION = 1;

export const EMBED_CHILD_TYPES = Object.freeze({
  ready: "coros-editor:ready",
  height: "coros-editor:height",
  state: "coros-editor:state",
});

export const EMBED_HOST_TYPES = Object.freeze({
  theme: "coros-editor:theme",
  route: "coros-editor:route",
});

const ID_RE = /^[A-Za-z0-9._-]{1,80}$/;
const THEME_RE = /^[a-z0-9-]{1,40}$/;
const MAX_HEIGHT = 4000;

/** 子 → 父：就绪。 */
export function readyMessage(version = EMBED_PROTOCOL_VERSION) {
  return { type: EMBED_CHILD_TYPES.ready, version };
}

/** 子 → 父：内容高度（整数、0..4000；NaN / 负数按 0）。 */
export function heightMessage(height) {
  const value = Number(height);
  const safe = Number.isFinite(value) ? Math.round(value) : 0;
  return { type: EMBED_CHILD_TYPES.height, height: Math.max(0, Math.min(MAX_HEIGHT, safe)) };
}

/** 子 → 父：当前视图 / 草稿 / 是否有未保存改动。**只有这三个字段**。 */
export function stateMessage({ view, draftId = "", dirty = false } = {}) {
  return {
    type: EMBED_CHILD_TYPES.state,
    view: view === "edit" ? "edit" : "drafts",
    draftId: typeof draftId === "string" ? draftId.slice(0, 80) : "",
    dirty: dirty === true,
  };
}

/** 同源判定：origin 必须是非空字符串且与自身完全相等。 */
export function isSameOrigin(origin, selfOrigin) {
  return typeof origin === "string" && origin.length > 0
    && typeof selfOrigin === "string" && selfOrigin.length > 0
    && origin === selfOrigin;
}

/** 把宿主的 hash 规整成我们能路由的两种形状；不合法返回 null。 */
export function normalizeRouteHash(hash) {
  const raw = String(hash || "").trim();
  const body = raw.startsWith("#") ? raw.slice(1) : raw;
  if (body === "drafts") return "#drafts";
  if (body.startsWith("edit/")) {
    const id = body.slice("edit/".length);
    return ID_RE.test(id) ? `#edit/${id}` : null;
  }
  return null;
}

/**
 * 解析宿主消息。
 * @returns {{ok:true,type:"theme",theme:string} | {ok:true,type:"route",hash:string} |
 *           {ok:false,reason:"origin"|"payload"|"type"|"theme"|"route"}}
 */
export function parseHostMessage(data, { origin, selfOrigin } = {}) {
  if (!isSameOrigin(origin, selfOrigin)) return { ok: false, reason: "origin" };
  if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, reason: "payload" };
  if (data.type === EMBED_HOST_TYPES.theme) {
    if (typeof data.theme !== "string" || !THEME_RE.test(data.theme)) return { ok: false, reason: "theme" };
    return { ok: true, type: "theme", theme: data.theme };
  }
  if (data.type === EMBED_HOST_TYPES.route) {
    const hash = normalizeRouteHash(data.hash);
    if (!hash) return { ok: false, reason: "route" };
    return { ok: true, type: "route", hash };
  }
  return { ok: false, reason: "type" };
}

/** 子 → 父的发送目标：永远是自己 origin，禁止 `"*"`。 */
export function targetOrigin(selfOrigin) {
  return typeof selfOrigin === "string" && selfOrigin.length > 0 ? selfOrigin : "";
}
