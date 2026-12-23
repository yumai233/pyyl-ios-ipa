/**
 * binPublish.ts —— App 端「BIN 直传上架」。
 *
 * 服务端 `/api/editor/publish-bin` 只收 BIN（+ 名称/作者/简介/机型/可选封面），
 * 落待审收件箱，并用恢复链把 BIN 转回可编辑 ZIP，供后续按其它机型重编。
 * 走 `accountCall` 以带上引力号的 HttpOnly Cookie。
 */
import {encodeBase64} from '../local/base64';
import {accountCall, APP_DEVICE_NAME} from '../../web/account/client';
import {WATCH_TARGETS} from '../../domain/fixtures';
import {optimizeArchiveForRnUpload} from '../../engine/compression/rnCompressionAdapter';

export type PublishBinInput = {
  name: string;
  authorName: string;
  description: string;
  targetId: string;
  bytes?: Uint8Array;
  /** 多机型成品 BIN（新后台主路径）。 */
  bins?: {targetId: string; label?: string; bytes: Uint8Array}[];
  tags?: string[];
  /** data:image/png;base64,...（画布截图）。 */
  coverDataUrl?: string;
};

export type PublishBinResult = {
  id: string;
  key?: string;
  status: string;
  recovered: boolean;
  message: string;
};

export type PublishPackageInput = {
  name: string;
  authorName: string;
  description: string;
  /** 当前编辑/安装所选机型（targetId，例如 pace-4）；服务器据此建立 机型→包 映射。 */
  targetId: string;
  /** FX-2704：设计包里位图字库帧的原生屏宽（默认按 targetId 推导）；服务端/其它设备重编时据此缩放，避免 466×800 缩小。 */
  fontsScreen?: number;
  /** 这个设计包声明支持的机型（targetId 列表；缺省 = [targetId]）。 */
  models?: string[];
  /** 设计源包 ZIP（R01：manifest.json + design.json + assets/preview）。 */
  zip: Uint8Array;
  tags?: string[];
  coverDataUrl?: string;
  /** 可选：一次多包（C-LINK 同形，每个包各自 models），不传就用 targetId 单包。 */
  packages?: {targetId?: string; models?: string[]; zip: Uint8Array; name?: string}[];
  /** FX-2688：作者改稿重提 —— 传已有 App 投稿 key，原地覆盖设计包并重新进审核。 */
  workKey?: string;
  /** P0 FX-2727：取消正在进行的上传前无损优化（取消后不删草稿/原包）。 */
  signal?: AbortSignal;
};

export type PublishPackageResult = {
  id: string;
  key?: string;
  status: string;
  /** FX-2688：改稿重提（替换已有投稿）时为 true。 */
  updated?: boolean;
  packageCount: number;
  models: {targetId: string; label?: string}[];
  message: string;
};

/**
 * FX-2303：App 发布走「设计源包直传」——本地已经编过一次的 R01 设计包 ZIP
 * 直接交 `/api/editor/publish-package`（账号自鉴权），服务器落待审，后台审核上架。
 * 不再把成品 BIN 当发布物；旧 `/api/editor/publish-bin` 仍保留给旧 APK 兼容。
 */
export async function publishPackage(input: PublishPackageInput): Promise<PublishPackageResult> {
  const coverBase64 = String(input.coverDataUrl || '').replace(/^data:image\/png;base64,/i, '');
  /* FX-2304：网页/分发不再按机型拆分；App 发布只上传这一份设计源包，
     服务器把它视为覆盖引擎全部可编译机型组，由 App 按当前连接手表编译。 */
  const rawPackages = Array.isArray(input.packages) && input.packages.length
    ? input.packages
    : [{zip: input.zip, targetId: input.targetId}];
  const target = WATCH_TARGETS.find(t => t.id === input.targetId);
  const fontsScreen = Number(input.fontsScreen) > 0
    ? Number(input.fontsScreen)
    : Number(target?.screen ?? target?.width) || 0;
  /* P0 FX-2727：上传前对每个设计源包做像素无损优化（即使 <10MB 也主动精简）；
     有界并发（2）+ 取消支持；无损后仍 >10MB 抛可恢复错误（草稿/原包保留），绝不偷偷降质上传。 */
  const candidates = rawPackages.filter(p => p && p.zip && p.zip.length);
  const packages: {zipBase64: string; name?: string; fontsScreen?: number}[] = new Array(candidates.length);
  let cursor = 0;
  let abortErr: unknown = null;
  const worker = async () => {
    while (!abortErr) {
      const idx = cursor;
      cursor += 1;
      if (idx >= candidates.length) return;
      const p = candidates[idx];
      if (input.signal?.aborted) {
        abortErr = Object.assign(new Error('已取消上传'), {code: 'ABORTED', status: 0});
        return;
      }
      const optimized = await optimizeArchiveForRnUpload(p.zip, {signal: input.signal});
      if (!optimized.ok && optimized.reason === 'aborted') {
        abortErr = Object.assign(new Error('已取消上传'), {code: 'ABORTED', status: 0});
        return;
      }
      if (!optimized.ok && optimized.reason === 'still-too-large') {
        const err = new Error('设计包无损优化后仍超过 10MB，请减少图片或帧数后再试（草稿已保留）。') as Error & {
          code?: string;
          status?: number;
        };
        err.code = 'ARCHIVE_TOO_LARGE';
        err.status = 413;
        throw err;
      }
      const zip = optimized.changed && optimized.bytes?.length ? optimized.bytes : p.zip;
      packages[idx] = {
        zipBase64: encodeBase64(zip),
        ...(p.name ? {name: p.name} : null),
        ...(fontsScreen > 0 ? {fontsScreen} : null),
      };
    }
  };
  await Promise.all(Array.from({length: Math.min(2, candidates.length)}, () => worker()));
  if (abortErr) throw abortErr;
  if (!packages.length) throw new Error('设计包为空，先编译一次');
  const body = {
    name: input.name.trim(),
    authorName: input.authorName.trim(),
    description: input.description.trim(),
    tags: input.tags ?? [],
    coverBase64,
    packages,
    ...(fontsScreen > 0 ? {fontsScreen} : null),
    /* 2026-12-16：App 发布显式打来源端/设备标识（后台作品管理可筛「来自 App」并按设备细分）。 */
    sourcePlatform: 'app',
    sourceDevice: APP_DEVICE_NAME,
    targetId: input.targetId,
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
  return {
    id: String(res.body.key ?? item?.key ?? ''),
    key: String(res.body.key ?? item?.key ?? ''),
    status: String(res.body.status ?? 'pending'),
    updated: res.body.updated === true,
    packageCount: Number(res.body.packageCount) || packages.length,
    models: Array.isArray(res.body.models) ? res.body.models as {targetId: string; label?: string}[] : [],
    message: String(res.body.message ?? '设计包已收到，等待后台上架。'),
  };
}

export async function publishBin(input: PublishBinInput): Promise<PublishBinResult> {
  const bins = (input.bins ?? []).filter(b => b.bytes.length);
  if (!bins.length && !(input.bytes && input.bytes.length)) throw new Error('BIN 为空，先编译一次');
  const coverBase64 = String(input.coverDataUrl || '').replace(/^data:image\/png;base64,/i, '');
  const body = {
    name: input.name.trim(),
    authorName: input.authorName.trim(),
    description: input.description.trim(),
    targetId: input.targetId,
    tags: input.tags ?? [],
    coverBase64,
    binBase64: bins.length ? '' : encodeBase64(input.bytes as Uint8Array),
    bins: bins.map(b => ({targetId: b.targetId, label: b.label, binBase64: encodeBase64(b.bytes)})),
    sourcePlatform: 'app',
    sourceDevice: APP_DEVICE_NAME,
  };
  const res = await accountCall('POST', '/api/editor/publish-bin', body, 180000);
  if (res.status !== 200 || res.body?.ok !== true) {
    throw new Error(String(res.body?.message || res.body?.code || '上架失败'));
  }
  const item = res.body.item as Record<string, unknown> | undefined;
  return {
    id: String(res.body.key ?? item?.key ?? ''),
    key: String(res.body.key ?? item?.key ?? ''),
    status: String(res.body.status ?? 'pending'),
    recovered: res.body.recovered === true,
    message: String(res.body.message ?? '已收到 BIN，等待审核。'),
  };
}
