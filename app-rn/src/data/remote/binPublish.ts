/**
 * binPublish.ts —— App 端市场投稿（唯一交付格式：COROS 成品归档 ZIP）。
 *
 * R4（INK-031247）：市场只收标准 COROS 成品归档 ZIP（info.json + 目标机型目录 +
 * watchface_800x800 + config.txt + 真实字体/图标/背景/AOD 资源），
 * 上传走 `/api/editor/publish-package` 的 `archiveBase64` 字段（账号自鉴权）。
 * 这里绝不改写字节、不传设计源包/packageZip/designZipBase64，服务器拿到什么就存什么。
 */
import {encodeBase64} from '../local/base64';
import {accountCall, APP_DEVICE_NAME} from '../../web/account/client';
import {MARKET_UPLOAD_BLOCKED_MESSAGE} from '../../app/marketUploadGate';

/** 2026-12-24 站长：早期版本暂时关闭市场投稿；未来站长明确交代后再打开。 */
const MARKET_UPLOAD_ENABLED = false;

export type PublishPackageInput = {
  name: string;
  authorName: string;
  description: string;
  /** 当前编辑/安装所选机型（targetId，例如 pace-4）；服务器据此校验归档目标目录。 */
  targetId: string;
  /** 当前修订编译出的 COROS 成品归档 ZIP（MarketArchive 已校验）。 */
  archiveZip: Uint8Array;
  tags?: string[];
  coverDataUrl?: string;
  /** 作者改稿重提：传已有 App 投稿 key，原地覆盖唯一成品归档并重新进审核。 */
  workKey?: string;
  /** 取消正在进行的上传（取消后不删草稿/原包）。 */
  signal?: AbortSignal;
};

export type PublishPackageResult = {
  id: string;
  key?: string;
  status: string;
  /** 改稿重提（替换已有投稿）时为 true。 */
  updated?: boolean;
  archiveSha256?: string;
  models: {targetId: string; label?: string}[];
  message: string;
};

/**
 * App 市场投稿：直接上传当前修订的成品归档 ZIP 字节（不再做上传前改写/设计源包上传）。
 */
export async function publishPackage(input: PublishPackageInput): Promise<PublishPackageResult> {
  /* 2026-12-24：早期版本关闭市场投稿入口（按钮保留但拦截，后台重试同样拦截）。 */
  if (!MARKET_UPLOAD_ENABLED) throw new Error(MARKET_UPLOAD_BLOCKED_MESSAGE);
  if (input.signal?.aborted) {
    throw Object.assign(new Error('已取消上传'), {code: 'ABORTED', status: 0});
  }
  if (!input.archiveZip || !input.archiveZip.length) throw new Error('成品归档为空，先编译一次');
  const coverBase64 = String(input.coverDataUrl || '').replace(/^data:image\/png;base64,/i, '');
  const body = {
    name: input.name.trim(),
    authorName: input.authorName.trim(),
    description: input.description.trim(),
    tags: input.tags ?? [],
    coverBase64,
    targetId: input.targetId,
    archiveBase64: encodeBase64(input.archiveZip),
    sourcePlatform: 'app',
    sourceDevice: APP_DEVICE_NAME,
    ...(input.workKey ? {workKey: input.workKey} : null),
  };
  const res = await accountCall('POST', '/api/editor/publish-package', body, 180000);
  if (res.status !== 200 || res.body?.ok !== true) {
    const err = new Error(String(res.body?.message || res.body?.code || res.error || '上架失败')) as Error & {
      status?: number;
      code?: string;
    };
    err.status = Number(res.status) || 0;
    err.code = String(res.body?.code || '');
    throw err;
  }
  const item = res.body.item as Record<string, unknown> | undefined;
  const archive = (res.body.archive || item?.archive || null) as {sha256?: string} | null;
  return {
    id: String(res.body.key ?? item?.key ?? ''),
    key: String(res.body.key ?? item?.key ?? ''),
    status: String(res.body.status ?? 'pending'),
    updated: res.body.updated === true,
    archiveSha256: String(res.body.archiveSha256 || archive?.sha256 || ''),
    models: Array.isArray(res.body.models) ? res.body.models as {targetId: string; label?: string}[] : [],
    message: String(res.body.message ?? '成品归档已收到，等待后台上架。'),
  };
}