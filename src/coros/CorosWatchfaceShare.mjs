import { CorosAuthError } from "./CorosAuth.mjs";
import { applyShareLinkLocale, localeOfLanguage } from "./ShareLinkLocale.mjs";

export function buildCreateLinkBody(input) {
  const templateId = String(input?.watchFaceTemplateId ?? "").trim();
  const sourceTemplateId = String(input?.srcWatchFaceTemplateId ?? "").trim();
  const name = String(input?.watchFaceTemplateName ?? "").trim();
  const firmwareType = String(input?.firmwareType ?? "").trim();
  if (!/^\d{1,20}$/.test(templateId) || !/^\d{1,20}$/.test(sourceTemplateId)) throw new CorosAuthError("WATCHFACE_TEMPLATE_ID_INVALID", "COROS template IDs must be decimal text.");
  if (!firmwareType || !name) throw new CorosAuthError("WATCHFACE_METADATA_INCOMPLETE", "The matched custom template lacks firmware type or name.");
  /* 规范 4.3 / 硬规则 3：firmwareType 在 API 边界统一带 "COROS " 前缀；
     裸目录码（W331）会被服务端判参数错误 1031。createLink 同样适用。 */
  if (name.length < 1 || name.length > 100) throw new CorosAuthError("WATCHFACE_NAME_INVALID", "COROS watch face name must be 1-100 characters.");
  const normalizedFirmware = /^COROS\s+/i.test(firmwareType) ? firmwareType : `COROS ${firmwareType}`;
  // Android 证据：backgroundImageId 缺失时省略该键（绝不写 0）；仅在真实返回时携带。
  let backgroundImageField = "";
  if (input?.backgroundImageId !== null && input?.backgroundImageId !== undefined && input?.backgroundImageId !== "") {
    if (!Number.isSafeInteger(Number(input.backgroundImageId)) || Number(input.backgroundImageId) < 0) {
      throw new CorosAuthError("BACKGROUND_IMAGE_ID_INVALID", "backgroundImageId must be a non-negative safe integer returned by COROS.");
    }
    backgroundImageField = `"backgroundImageId":${Number(input.backgroundImageId)},`;
  }
  // IDs are deliberately raw JSON numeric literals. JSON.stringify would round
  // values beyond Number.MAX_SAFE_INTEGER before sending them to COROS.
  return `{"type":2,"watchFaceTemplateUserCustom":{${backgroundImageField}"firmwareType":${JSON.stringify(normalizedFirmware)},"srcWatchFaceTemplateId":${sourceTemplateId},"watchFaceTemplateId":${templateId},"watchFaceTemplateName":${JSON.stringify(name)}}}`;
}

/**
 * Android 证据：expireTimestamp 秒/毫秒归一化 —— < 1e11 视为秒并 ×1000。
 * 规范 5.3：expireTimestamp 缺失时**保留旧值，不由客户端伪造**。
 * 因此允许传入 `fallback`（上一次记录的到期毫秒）；两者都没有才报错。
 */
export function normalizeExpireTimestamp(value, fallback = null) {
  const raw = Number(value);
  if (Number.isFinite(raw)) return raw < 1e11 ? raw * 1000 : raw;
  const previous = Number(fallback);
  if (Number.isFinite(previous) && previous > 0) return previous < 1e11 ? previous * 1000 : previous;
  throw new CorosAuthError("CREATE_LINK_EXPIRY_MISSING", "COROS did not return a share-link expiration timestamp.");
}

export class CorosWatchfaceShare {
  constructor(client) { this.client = client; }
  /**
   * @param {object} template
   * @param {{fallbackExpireTimestampMs?: number|string|null,
   *          language?: string|null,        // FX-151：发布语言（zh-CN / en-US）
   *          locale?: "cn"|"en"|null}} [options]
   *   规范 5.3：服务端没返回 expireTimestamp 时用上一次的到期时间，**不伪造**。
   *
   * FX-151：链接的 region / lang 必须体现发布地区。
   *   ① 请求头 YFHeader.language 按发布语言发（COROS 依此决定返回内容的语言）；
   *   ② 返回值再规范化一次 —— 服务端不听头时，链接上仍然有正确的 region / lang。
   *   正确形态：`https://faq.coros.com/share/watchface?id=…&region=2&lang=zh-CN&type=2`
   */
  async createShareLink(template, options = {}) {
    const language = options?.language || (options?.locale ? (options.locale === "en" ? "en-US" : "zh-CN") : "zh-CN");
    const data = await this.client.post("/watchface/share/createLink", buildCreateLinkBody(template), { language });
    const raw = typeof data?.url === "string" ? data.url.trim() : "";
    let parsed;
    try { parsed = new URL(raw); } catch { throw new CorosAuthError("CREATE_LINK_URL_INVALID", "COROS did not return a usable share URL."); }
    if (parsed.protocol !== "https:" || parsed.hostname !== "faq.coros.com") throw new CorosAuthError("CREATE_LINK_URL_INVALID", "COROS returned a non-official share URL.");
    const url = applyShareLinkLocale(raw, { language, locale: options?.locale ?? localeOfLanguage(language) });
    const expireTimestamp = normalizeExpireTimestamp(data?.expireTimestamp, options?.fallbackExpireTimestampMs ?? null);
    return { url, expireTimestamp, expiresAt: new Date(expireTimestamp).toISOString(), previewImageUrl: typeof data.previewImageUrl === "string" ? data.previewImageUrl : undefined };
  }
}
