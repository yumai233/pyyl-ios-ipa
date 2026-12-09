import { CorosAuthError } from "../coros/CorosAuth.mjs";
import { readShareOwnerFingerprint } from "../coros/CorosSharePage.mjs";
import { CorosWatchfaceShare } from "../coros/CorosWatchfaceShare.mjs";
import { downloadArchiveBytes } from "../coros/CorosArchiveDownload.mjs";
import { parseCorosWatchfaceZip } from "../backup/CorosWatchfaceZipParser.mjs";
import { repackArchive, extractMetadata } from "./CorosPublishArchive.mjs";
import { sanitizeDeviceArchive } from "./DeviceArchive.mjs";

const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 规范 8.2：**只在可重试失败时重试** —— 网络异常 / 5xx / 429。
 * 业务错误（含 1019 会话过期）与 schema 校验失败直接抛，不重试。
 */
export function isRetryableError(error) {
  const code = String(error?.code ?? "");
  const message = String(error?.message ?? "");
  if (/NETWORK|TIMEOUT|ABORT|CANCELLED/i.test(code)) return true;
  if (/HTTP\s*(429|5\d\d)/i.test(message)) return true;
  return false;
}

export class AutoLinkService {
  constructor({ repository, catalog, publisher = null, shareReader = readShareOwnerFingerprint, archiveDownloader = null }) {
    this.repository = repository;
    this.catalog = catalog;
    this.publisher = publisher;
    this.shareReader = shareReader;
    this.archiveDownloader = archiveDownloader;
    this.share = new CorosWatchfaceShare(catalog.client);
  }

  /**
   * 分享链接 → 解析分享页 → createLink。
   *
   * Android V25 的代码级证据是：当本地配置缺少 ID 时，从分享页读取
   * watchFaceTemplateId / srcWatchFaceTemplateId / firmwareType / name 后直接 createLink。
   * `getWatchFaceThemeList` 是可选的目录查询/回退，不能作为导入时的强制所有权门槛。
   * 所有 ID 均保留为十进制字符串，禁止经过 Number。
   */
  async resolveFromShareUrl(shareUrl) {
    const shared = await this.shareReader(shareUrl);
    const template = {
      watchFaceTemplateId: String(shared.watchFaceTemplateId ?? ""),
      srcWatchFaceTemplateId: String(shared.srcWatchFaceTemplateId ?? ""),
      backgroundImageId: shared.backgroundImageId ?? undefined,
      firmwareType: String(shared.firmwareType ?? ""),
      watchFaceTemplateName: String(shared.watchFaceTemplateName ?? shared.name ?? ""),
    };
    if (!/^\d{1,20}$/.test(template.watchFaceTemplateId) || !/^\d{1,20}$/.test(template.srcWatchFaceTemplateId) || !template.firmwareType || !template.watchFaceTemplateName) {
      throw new CorosAuthError("SHARE_TEMPLATE_METADATA_INCOMPLETE", "分享页缺少生成 COROS Share Link 所需的模板 ID、固件类型或表盘名称。");
    }
    try {
      const link = await this.share.createShareLink(template);
      return { link, template, shared, importedAsOwn: false };
    } catch (error) {
      // Android V25：非本人账号或分享页模板不能直接 createLink 时，下载 archive ZIP，
      // 以当前账号 saveOrUpdateV2 发布为新 Custom Template 后，再 createLink。
      if (!this.publisher || !shared.archiveUrl) {
        throw new CorosAuthError("COROS_TEMPLATE_NOT_AVAILABLE", "该分享链接的表盘无法为当前 COROS 账号直接生成新链接，且没有可用于重新发布的归档 ZIP。 ");
      }
      try {
        const downloaded = this.archiveDownloader
          ? await this.archiveDownloader(shared.archiveUrl)
          : await downloadArchiveBytes({ archiveUrl: shared.archiveUrl });
        const zipBytes = Buffer.isBuffer(downloaded) ? downloaded : (downloaded?.zipBytes ?? downloaded?.bytes ?? downloaded);
        /* FX-121：sanitizeDeviceArchive 默认完整保留（含息屏配置与其专用素材），
           这里不传策略即走保留语义 —— 分享链接重新发布也不得静默删用户的息屏元素。 */
        const repacked = repackArchive(sanitizeDeviceArchive(zipBytes).bytes);
        const metadata = extractMetadata(repacked);
        const archive = parseCorosWatchfaceZip(repacked);
        const publishTemplate = {
          srcWatchFaceTemplateId: metadata.sourceTemplateId,
          firmwareType: template.firmwareType || archive.watchface.firmwareType,
          watchFaceTemplateName: template.watchFaceTemplateName || archive.watchface.name,
          backgroundImageId: template.backgroundImageId ?? metadata.backgroundImageId,
          watchfaceVersion: metadata.watchfaceVersion,
        };
        const published = await this.publisher.publishWithSourceFallback({ zipBytes: repacked, template: publishTemplate });
        const link = await this.share.createShareLink(published);
        return { link, template: published, shared, importedAsOwn: true };
      } catch (fallbackError) {
        throw new CorosAuthError("COROS_TEMPLATE_NOT_AVAILABLE", `该分享链接不能直接续链，且自动重新发布失败：${fallbackError?.message ?? "未知错误"}`);
      }
    }
  }

  /** 由已经解析过的 COROS 表盘元数据直接生成 Share Link（不写 repository）。 */
  async createLinkForTemplate(template) {
    const normalized = {
      watchFaceTemplateId: String(template?.watchFaceTemplateId ?? ""),
      srcWatchFaceTemplateId: String(template?.srcWatchFaceTemplateId ?? template?.sourceTemplateId ?? ""),
      backgroundImageId: template?.backgroundImageId ?? undefined,
      firmwareType: String(template?.firmwareType ?? ""),
      watchFaceTemplateName: String(template?.watchFaceTemplateName ?? template?.name ?? ""),
    };
    /* FX-151：发布地区/语言必须一路带到 createLink —— 它决定分享页是中文还是英文。 */
    const language = String(template?.language || "").trim() || "zh-CN";
    return { link: await this.share.createShareLink(normalized, { fallbackExpireTimestampMs: template?.fallbackExpireTimestampMs ?? null, language }), template: normalized };
  }

  async addFromShareUrl(shareUrl) {
    const { link, template } = await this.resolveFromShareUrl(shareUrl);
    return this.repository.upsert({ name: template.watchFaceTemplateName, sourceTemplateId: template.srcWatchFaceTemplateId, watchfaceTemplateId: template.watchFaceTemplateId, backgroundImageId: template.backgroundImageId, firmwareType: template.firmwareType, originalShareUrl: shareUrl, currentShareUrl: link.url, currentExpireAt: link.expiresAt, previewImageUrl: link.previewImageUrl });
  }

  /**
   * 续链的纯 COROS 侧：目录复核 → createLink。**不触碰 repository**（调用方决定入库时机）。
   */
  async renewLink(watchface) {
    const template = await this.catalog.findCustomTemplate({ targetTemplateId: watchface.watchface_template_id, firmwareType: watchface.firmware_type });
    if (!template) throw new CorosAuthError("CUSTOM_TEMPLATE_NOT_FOUND", "The stored custom template is no longer visible to this COROS session.");
    /* 规范 5.3：服务端没返回 expireTimestamp 时保留旧值，不由客户端伪造。 */
    const link = await this.share.createShareLink(template, { fallbackExpireTimestampMs: Date.parse(watchface?.current_expire_at ?? watchface?.currentExpireAt ?? "") || null });
    return { link, template };
  }

  async renew(watchface) {
    const { link } = await this.renewLink(watchface);
    return this.repository.renewAtomically(watchface.id, link);
  }

  async checkAndRenew({ thresholdHours = 24, retries = true } = {}) {
    const results = [];
    for (const watchface of this.repository.listEnabled()) {
      if (new Date(watchface.current_expire_at).getTime() - Date.now() > thresholdHours * 3_600_000) { results.push({ id: watchface.id, status: "SKIPPED" }); continue; }
      let finalError;
      const attempts = retries ? RETRY_DELAYS_MS.length + 1 : 1;
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        try { await this.renew(watchface); results.push({ id: watchface.id, status: "RENEWED" }); finalError = null; break; }
        catch (error) {
          finalError = error;
          // 规范 8.2：业务错误 / schema 校验失败不重试（历史上会对 1019 白白重试 4 次）。
          if (!isRetryableError(error)) break;
          if (attempt < attempts - 1) await sleep(RETRY_DELAYS_MS[attempt]);
        }
      }
      if (finalError) { const code = finalError instanceof CorosAuthError ? finalError.code : "RENEWAL_FAILED"; this.repository.recordFailure(watchface.id, code, finalError.message); results.push({ id: watchface.id, status: "RENEWAL_FAILED", code }); }
    }
    return results;
  }
}
