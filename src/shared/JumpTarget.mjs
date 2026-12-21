/* ============================================================
   FX-484：安装前外部跳转目标的**校验与归一**（纯函数，无 IO、无凭据）
   ------------------------------------------------------------
   站长要的是「每款作品独立决定安装前是否先跳转，默认关闭」。

   本模块只回答两件事：
     ① 这个目标配置合不合法（越界的一律拒绝，绝不"尽量放行"）；
     ② 归一成一份**可以直接下发给出前端**的最小结构。

   ## 安全红线（逐条对应工单）
   · **不允作者提交任意 URL Scheme**：只允许 `douyin`（由服务端生成的官方 schema）
     与 `https`（作者自备主页）两种；`javascript:` / `data:` / `file:` / `blob:`
     / 自定义 scheme 一律拒绝。
   · **不接受本地/内网地址**（localhost / 127.0.0.1 / 私有网段 / .local）——
     否则就成了一个"把访客推去内网"的跳板。
   · **长度上限**，防超长串灌库与前端撑爆。
   · 这里**不碰任何凭据**：抖音的 schema 由服务端另行生成，本模块只存"要跳哪一类目标"。
   ============================================================ */

/** 目标类型：本轮只接入源码/官方文档能确认的两种。 */
export const JUMP_KINDS = Object.freeze({
  /** 抖音官方个人页跳转（schema 由服务端调用开放平台生成）。 */
  douyin: "douyin",
  /** 作者自备的 HTTPS 主页（可能打开网页而非 App —— 界面必须如实说明）。 */
  https: "https",
});

export const JUMP_KIND_LABELS = Object.freeze({
  douyin: "抖音个人页（官方跳转）",
  https: "外部主页链接（HTTPS）",
});

export const JUMP_LIMITS = Object.freeze({
  url: 500,
  /** 抖音账号标识（open_id 或抖音号）——只用于服务端取 schema，不落前端。 */
  account: 120,
});

const BLOCKED_SCHEME = /^(javascript|data|file|blob|vbscript|about|chrome|ms-|vbscript):/i;
const LOCAL_HOST = /^(localhost|127\.|0\.0\.0\.0|\[::1\]|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/i;

/**
 * 校验一个 HTTPS 目标。
 * @returns {{ok:true, url:string} | {ok:false, code:string, message:string}}
 */
export function validateHttpsTarget(raw) {
  const s = String(raw || "").trim();
  if (!s) return { ok: false, code: "JUMP_URL_REQUIRED", message: "请填写外部主页链接。" };
  if (s.length > JUMP_LIMITS.url) return { ok: false, code: "JUMP_URL_TOO_LONG", message: `链接过长（上限 ${JUMP_LIMITS.url} 字符）。` };
  if (BLOCKED_SCHEME.test(s)) return { ok: false, code: "JUMP_URL_SCHEME_BLOCKED", message: "不允许使用这种跳转协议（只支持 https 主页链接）。" };
  let u = null;
  try { u = new URL(s); } catch { return { ok: false, code: "JUMP_URL_INVALID", message: "这不是一个合法的链接。" }; }
  if (u.protocol !== "https:") return { ok: false, code: "JUMP_URL_NOT_HTTPS", message: "只允许 https:// 开头的链接（http 与其它协议一律拒绝）。" };
  if (LOCAL_HOST.test(u.hostname)) return { ok: false, code: "JUMP_URL_LOCAL_BLOCKED", message: "不允许指向本机或内网地址。" };
  if (!u.hostname.includes(".")) return { ok: false, code: "JUMP_URL_HOST_INVALID", message: "链接的主机名不合法。" };
  return { ok: true, url: u.toString() };
}

/**
 * 校验一份**作品级**跳转配置。
 * @param {{enabled?:boolean, kind?:string, url?:string, account?:string}} input
 * @returns {{ok:true, value:object} | {ok:false, code:string, message:string}}
 *   value 是**可持久化的最小结构**（不含凭据、不含抖音 schema）。
 */
export function validateWorkJump(input = {}) {
  const enabled = input.enabled === true;
  if (!enabled) {
    /* 关闭是**永远合法**的：它必须能一键关掉，不能被别的字段挡住。 */
    return { ok: true, value: { enabled: false, kind: "", url: "", account: "" } };
  }
  const kind = String(input.kind || "").trim();
  if (!Object.values(JUMP_KINDS).includes(kind)) {
    return { ok: false, code: "JUMP_KIND_INVALID", message: "请选择跳转目标类型（抖音个人页或外部主页链接）。" };
  }
  if (kind === JUMP_KINDS.douyin) {
    const account = String(input.account || "").trim().slice(0, JUMP_LIMITS.account);
    if (!account) return { ok: false, code: "JUMP_DOUYIN_ACCOUNT_REQUIRED", message: "抖音跳转需要填写目标账号（open_id 或抖音号）。" };
    if (/^[a-z]+:/i.test(account)) return { ok: false, code: "JUMP_DOUYIN_ACCOUNT_INVALID", message: "抖音账号标识不能是链接。" };
    /* 抖音目标也允许带一条 https 回退链接（App 未安装/生成失败时用）。 */
    const fb = String(input.url || "").trim();
    let fallback = "";
    if (fb) {
      const r = validateHttpsTarget(fb);
      if (!r.ok) return r;
      fallback = r.url;
    }
    return { ok: true, value: { enabled: true, kind, url: fallback, account } };
  }
  /* kind === https */
  const r = validateHttpsTarget(input.url);
  if (!r.ok) return r;
  return { ok: true, value: { enabled: true, kind, url: r.url, account: "" } };
}

/**
 * 配置指纹：**只**由会影响跳转行为的字段算出。
 * 用途：目标或开关一变，前端按作品存下的"已引导"状态就该失效重来（工单 §4.6）。
 * ⚠ 不含时间戳 —— 否则每次保存都会让所有访客重新被引导一次。
 */
export function jumpConfigVersion(cfg) {
  const c = cfg && typeof cfg === "object" ? cfg : {};
  const s = [c.enabled === true ? "1" : "0", String(c.kind || ""), String(c.url || ""), String(c.account || "")].join("\u0000");
  /* 简单稳定的字符串哈希（FNV-1a 32bit）—— 不是密码学用途，只要稳定且短。 */
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = (h * 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/**
 * 对外（公开接口）投影：**只给访客需要的最少字段**。
 * · 不含 account（抖音账号标识是运营信息，访客不需要）；
 * · 不含任何凭据；
 * · 关闭时返回 null（前端据此完全不介入安装流程）。
 */
export function publicJumpView(cfg, { hasDouyin = false } = {}) {
  if (!cfg || cfg.enabled !== true) return null;
  const kind = String(cfg.kind || "");
  if (kind === JUMP_KINDS.douyin) {
    return {
      kind: "douyin",
      /* schema 由服务端按需生成（带 TTL），这里只说"这一类目标是抖音"。 */
      serverResolved: true,
      hasDouyin,
      fallbackUrl: String(cfg.url || ""),
      version: jumpConfigVersion(cfg),
    };
  }
  if (kind === JUMP_KINDS.https && cfg.url) {
    return { kind: "https", url: String(cfg.url), serverResolved: false, version: jumpConfigVersion(cfg) };
  }
  return null;
}
