import crypto from "node:crypto";
import { CorosAuthError, extractIntegerJsonProperty } from "./CorosAuth.mjs";

export function ownerFingerprint(userId) {
  if (!/^\d+$/.test(String(userId ?? ""))) return null;
  return crypto.createHash("sha256").update(`coros-owner-v1:${userId}`).digest("hex").slice(0, 16);
}

/**
 * 硬规则 10：archive 下载域名白名单 —— 仅 https 的 s3*.coros.com / oss*.coros.com。
 * 规范 7.4：其他域名 → 抛错（绝不下载来路不明的归档）。
 */
export function isAllowedArchiveHost(hostname) {
  const host = String(hostname ?? "").trim().toLowerCase();
  return /^s3[a-z0-9.-]*\.coros\.com$/.test(host) || /^oss[a-z0-9.-]*\.coros\.com$/.test(host);
}

export function assertArchiveUrl(value) {
  let url;
  try { url = new URL(String(value ?? "").trim()); }
  catch { throw new CorosAuthError("ARCHIVE_URL_INVALID", "归档下载地址不是合法 URL。"); }
  if (url.protocol !== "https:") throw new CorosAuthError("ARCHIVE_URL_NOT_ALLOWED", "归档下载地址必须是 https URL。");
  if (!isAllowedArchiveHost(url.hostname)) throw new CorosAuthError("ARCHIVE_URL_NOT_ALLOWED", `归档下载地址不在允许的域名内（仅 s3*.coros.com / oss*.coros.com）：${url.hostname}`);
  return url;
}

/**
 * FX-337：把「分享链接形状校验」从 readShareOwnerFingerprint 里抽出来单独导出。
 * 投稿表单要在**收稿那一刻**就拒掉来路不明的链接（不能等到审核时才发现打不开），
 * 但绝不允许出现第二份域名/形状规则 —— 所以这里抽一份，两边共用。
 * 规则与原来逐字一致：https + faq.coros.com + /share/watchface + type=2。
 * @returns {string} 清洗后的链接（markdown 粘贴、`\&` 转义都已还原）
 */
export function normalizeShareUrl(value) {
  const pasted = String(value ?? "").trim().replaceAll("\\&", "&");
  const markdownUrl = /^\[[^\]]*\]\((https:\/\/[^\s)]+)\)$/.exec(pasted)?.[1];
  const cleaned = markdownUrl ?? pasted;
  let url;
  try { url = new URL(cleaned); } catch { throw new CorosAuthError("SHARE_URL_INVALID", "A valid COROS share URL is required."); }
  if (url.protocol !== "https:" || url.hostname !== "faq.coros.com" || url.pathname.replace(/\/$/, "") !== "/share/watchface" || url.searchParams.get("type") !== "2") {
    throw new CorosAuthError("SHARE_URL_INVALID", "Use an official COROS custom-watchface share URL.");
  }
  /* 红线 1：resourceId 只当字符串留在链接里，这里绝不 Number()/parseInt()。 */
  return url.toString();
}

export async function readShareOwnerFingerprint(shareUrl, fetchImpl = fetch) {
  shareUrl = normalizeShareUrl(shareUrl);
  let url = new URL(shareUrl);
  /* 硬规则 6 / 规范 7.1：分享页【必须带 region】才返回模板数据（缺 region → result=1001）。
     缺失时回退 region=2（CN）、lang=en-US；用户粘贴的值原样保留。 */
  const requestUrl = new URL(url.toString());
  if (!requestUrl.searchParams.get("region")) requestUrl.searchParams.set("region", "2");
  // 中国大陆本地发布：lang 回退 zh-CN（不用 en-US）。
  if (!requestUrl.searchParams.get("lang")) requestUrl.searchParams.set("lang", "zh-CN");
  let response;
  try {
    response = await fetchImpl(requestUrl, {
      headers: {
        Accept: "text/html,application/xhtml+xml",
        // 规范 7.1：分享页按移动端 UA 请求。
        "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
      },
      signal: AbortSignal.timeout(60_000),
    });
  }
  catch { throw new CorosAuthError("SHARE_PAGE_NETWORK_ERROR", "The COROS share page could not be read."); }
  if (!response.ok) throw new CorosAuthError("SHARE_PAGE_HTTP_ERROR", `The COROS share page returned HTTP ${response.status}.`);
  /* FX-1837：body 读取也可能超时 —— 同样归成网络错误（可重试），不要漏出裸 DOMException。 */
  let html;
  try { html = await response.text(); }
  catch { throw new CorosAuthError("SHARE_PAGE_NETWORK_ERROR", "The COROS share page could not be read."); }
  if (html.length === 0 || html.length > 1_048_576) throw new CorosAuthError("SHARE_PAGE_INVALID", "The COROS share page response is invalid.");
  const state = /window\.__INITIAL_STATE__\s*=\s*(\{[\s\S]*?\});\s*<\/script>/.exec(html)?.[1];
  if (!state) throw new CorosAuthError("SHARE_PAGE_STATE_MISSING", "The COROS share page has no readable initial state.");
  let parsed;
  try {
    parsed = JSON.parse(state.replace(/("(?:watchFaceTemplateId|srcWatchFaceTemplateId|userId)"\s*:\s*)(\d{16,})(?=\s*[,}])/g, '$1"$2"'));
  } catch { throw new CorosAuthError("SHARE_PAGE_STATE_INVALID", "The COROS share page initial state is invalid."); }
  const template = parsed?.apiData?.data?.data?.watchFaceTemplateUserCustom;
  const userId = typeof template?.userId === "string" ? template.userId : extractIntegerJsonProperty(JSON.stringify(template ?? {}), "userId");
  const templateId = typeof template?.watchFaceTemplateId === "string" ? template.watchFaceTemplateId : extractIntegerJsonProperty(JSON.stringify(template ?? {}), "watchFaceTemplateId");
  const archiveUrl = typeof template?.watchFaceTemplateUrl === "string" ? template.watchFaceTemplateUrl : "";
  if (!userId || !templateId || !archiveUrl) throw new CorosAuthError("SHARE_PAGE_OWNER_MISSING", "The COROS share page did not include required template metadata.");
  assertArchiveUrl(archiveUrl); // 硬规则 10：域名白名单校验（解析阶段就拒绝可疑归档地址）
  return {
    ownerFingerprint: ownerFingerprint(userId),
    watchFaceTemplateId: templateId,
    srcWatchFaceTemplateId: typeof template?.srcWatchFaceTemplateId === "string" ? template.srcWatchFaceTemplateId : extractIntegerJsonProperty(JSON.stringify(template), "srcWatchFaceTemplateId"),
    firmwareType: typeof template?.firmwareType === "string" ? template.firmwareType : undefined,
    watchFaceTemplateName: typeof template?.watchFaceTemplateName === "string" ? template.watchFaceTemplateName : (typeof template?.name === "string" ? template.name : undefined),
    backgroundImageId: template?.backgroundImageId ?? undefined,
    archiveUrl
  };
}

export function normalizedArchiveUrl(value) {
  try {
    const url = new URL(value);
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch { return null; }
}
