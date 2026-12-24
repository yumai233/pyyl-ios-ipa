/**
 * installPackage.ts — 安装前「准备安装包」唯一入口（R4 / INK-031247）。
 *
 * 市场唯一交付格式：标准 COROS 成品归档 ZIP（info.json + 目标机型目录 + 800 母版 + 字体/图标/背景/AOD）。
 * 流程：
 *   1. 下载成品归档（公开 /api/public/watchface-archive 或作者 /api/account/works/archive，
 *      与改编共享同一份在途请求/缓存）；
 *   2. 引擎按目标机型编译：已有目标目录 → 直接 Link ZIP→BIN；缺目标目录 → 只走受支持的
 *      C-LINK 归档转换；转换/编译失败明确不可安装，绝不回退设计解析或重新生成字模；
 *   3. 校验 BIN 魔数，写本机 BIN 缓存；meta 以「成品 SHA + 目标机型 + 编译器版本」区分，
 *      旧设计源包缓存不再命中。
 *
 * 安装不再解析设计源包、不再调用 compileFullProject/parseDesignPackage、不再自动落源稿草稿；
 * 需要改编请走详情页「改编」（同样下载这一份成品归档，副本进入独立草稿）。
 */
import {downloadBytesWithProgress} from '../../data/local/downloadBytes';
import {fetchWatchfaceArchive} from '../../data/local/watchfaceArchiveSource';
import {compileWatchfaceArchive, assertWatchfaceBin} from '../../engine/bridge';
import {sha256Hex} from '../../engine/sha256';
import {binMagicFor, targetById} from '../../ble/models';
import {files} from '../../data/local/files';
import {kv} from '../../data/local/kv';
import {trackInstallStep} from '../../app/appStats';
import {saveCompiledPackage} from './installPackageStore';
import {
  PACKAGE_META_PREFIX,
  INSTALL_CACHE_FORMAT,
  WATCHFACE_COMPILER_VERSION,
} from '../../../../src/watchfaces/editor/InstallHandoff.mjs';
import type {DownloadResult} from '../../data/local/downloadBytes';

export type EnsureInstallPackageInput = {
  designId: string;
  /** 公开作品标识（缺省用 designId）；安装/改编都按它取同一份成品归档。 */
  key?: string;
  name: string;
  coverUrl?: string;
  targetId: string;
  /** 公开目录里的成品归档 SHA-256；有值时复用落盘缓存前先校验，作者更新后自动重新下载。 */
  packageSha256?: string;
  archiveSha256?: string;
  /** 本地迁移表盘：800 目录残缺，转换时以 466 目录为母版（0/缺省 = 原逻辑）。 */
  preferSourceScreen?: number;
  /** FX-2685：作者本人安装自己的 App 投稿（含未上架草稿）→ 走账号端点。 */
  owner?: boolean;
  /** 0..1 的真实阶段进度；label 是给按钮/圆盘看的短句。 */
  onProgress?: (ratio: number, label?: string) => void;
};

const PREP_DOWNLOAD_END = 0.78;
const PREP_COMPILE_END = 0.93;
const PREP_SAVE_END = 0.97;

export type ArchiveFailure = {code: string; message: string; detail: string};

/**
 * 2026-12-25 P0：不再把所有 404 都解释成「作品没有成品归档」。
 * 明确区分：旧后台路由不存在 / 作品未上架 / 作品不存在 / 归档文件缺失 / 归档损坏 /
 * 校验不一致 / 权限不足 / 网络异常 / 服务器 5xx；诊断信息挂在 Error.detail，供埋点/反馈定位。
 */
export function describeArchiveDownloadFailure(pkg: Pick<DownloadResult, 'status' | 'code' | 'error' | 'detail' | 'url'>): ArchiveFailure {
  const status = Number(pkg.status || 0);
  const rawCode = String(pkg.code || '').trim();
  const detail = String(pkg.detail || `status=${status || 'network'};code=${rawCode || '-'};url=${pkg.url || '-'}`);
  const mk = (code: string, message: string): ArchiveFailure => ({code, message, detail});
  if (status === 0) {
    if (rawCode === 'NETWORK_TIMEOUT') return mk('NETWORK_TIMEOUT', '下载表盘超时，请检查网络后重试');
    return mk('NETWORK_ERROR', '网络连接失败，请检查网络后重试');
  }
  /* 旧版服务器没有 /api/public/watchface-archive 路由时，Express/旧后台返回 404 {code:"NOT_FOUND", message:"接口不存在。"}。
     这是服务器版本/路由问题，绝不能告诉用户“表盘没上架或没有成品归档”。 */
  if (status === 404 && rawCode === 'NOT_FOUND') {
    return mk('ROUTE_NOT_FOUND', '服务器安装接口暂不可用（接口不存在或后台版本过旧），请稍后重试或通过右上角反馈告知我们');
  }
  if (rawCode === 'WORK_NOT_LISTED' || rawCode === 'ARCHIVE_NOT_FOUND') {
    return mk('WORK_NOT_LISTED', '这款表盘尚未上架或已隐藏，暂时不能下载');
  }
  if (rawCode === 'WORK_NOT_FOUND') {
    return mk('WORK_NOT_FOUND', '没有找到这款表盘，可能已被作者删除');
  }
  if (rawCode === 'ARCHIVE_FILE_MISSING' || rawCode === 'ARCHIVE_BINDING_MISSING' || rawCode === 'ARCHIVE_BINDING_INVALID' || rawCode === 'ARCHIVE_NOT_READABLE') {
    return mk('ARCHIVE_FILE_MISSING', '服务器上缺少这款表盘的成品归档文件，请稍后重试或通过右上角反馈告知我们');
  }
  if (rawCode === 'ARCHIVE_CHECKSUM_MISMATCH' || rawCode === 'ARCHIVE_SIZE_MISMATCH') {
    return mk('ARCHIVE_CHECKSUM_MISMATCH', '服务器上的成品归档校验不一致或正在更新，请返回作品页刷新后重试');
  }
  if (rawCode === 'ARCHIVE_NOT_ZIP' || rawCode === 'ARCHIVE_CORRUPT' || rawCode === 'ARCHIVE_TOO_LARGE') {
    return mk('ARCHIVE_CORRUPT', '服务器上的成品归档已损坏，请稍后重试或通过右上角反馈告知我们');
  }
  if (status === 401 || status === 403 || rawCode === 'ACCOUNT_REQUIRED' || rawCode === 'AUTH_REQUIRED') {
    return mk('PERMISSION_DENIED', '没有权限下载这款表盘，请确认登录状态后重试');
  }
  if (status === 408 || status === 429 || status >= 500) {
    return mk('SERVER_BUSY', `服务器暂时繁忙（HTTP ${status}），请稍后重试`);
  }
  if (status === 404) {
    return mk(rawCode || 'HTTP_404', '服务器没有找到下载接口或这款表盘（HTTP 404）');
  }
  return mk(rawCode || `HTTP_${status}`, `下载表盘失败（${pkg.error || `HTTP ${status}`}）`);
}

export async function ensureInstallPackage(input: EnsureInstallPackageInput): Promise<Uint8Array> {
  const designId = String(input.designId || '').trim();
  const key = String(input.key || designId).trim();
  if (!designId || !key) throw new Error('缺少作品标识，无法下载表盘');
  const targetId = String(input.targetId || 'pace-4');
  const preferSourceScreen = Math.max(0, Math.floor(Number(input.preferSourceScreen) || 0));
  let lastRatio = 0;
  const report = (ratio: number, label?: string) => {
    const next = Math.max(lastRatio, Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0)));
    lastRatio = next;
    input.onProgress?.(next, label);
  };
  const prepStartedAt = Date.now();
  const track = (st: string, opts: {ok?: boolean; ms?: number; message?: string} = {}) =>
    trackInstallStep(st, {...opts, watchfaceId: key, firmwareType: targetId});
  track('prep_start', {ok: true});
  try {
    report(0, '正在下载表盘…');
    track('download_start', {ok: true});
    const downloadStartedAt = Date.now();
    const expectedSha = String(input.archiveSha256 || input.packageSha256 || '').trim().toLowerCase();
    const pkg = await fetchWatchfaceArchive(key, {
      owner: input.owner === true,
      expectedSha256: expectedSha || undefined,
      onProgress: ratio => {
        if (ratio == null) return;
        report(ratio * PREP_DOWNLOAD_END, input.owner === true ? '正在下载草稿…' : '正在下载表盘…');
      },
    });
    if (!pkg.ok || !pkg.bytes?.length) {
      const failure = describeArchiveDownloadFailure(pkg);
      const failureMsg = `status=${pkg.status || 0};code=${failure.code};serverCode=${pkg.code || '-'};url=${pkg.url || '-'};detail=${failure.detail}`;
      track('download_fail', {
        ok: false,
        ms: Date.now() - downloadStartedAt,
        message: failureMsg,
      });
      const err = new Error(failure.message) as Error & {code?: string; status?: number; detail?: string; serverCode?: string; url?: string};
      err.code = failure.code;
      err.status = Number(pkg.status || 0);
      err.detail = failure.detail;
      err.serverCode = String(pkg.code || '');
      err.url = String(pkg.url || '');
      throw err;
    }
    const archiveBytes = pkg.bytes;
    const archiveSha = sha256Hex(archiveBytes);
    track('download_ok', {ok: true, ms: Date.now() - downloadStartedAt, message: `sha256=${archiveSha};bytes=${archiveBytes.length}`});
    report(PREP_DOWNLOAD_END, '正在下载表盘…');
    report(Math.max(lastRatio, PREP_DOWNLOAD_END + 0.02), '正在生成安装包…');
    track('compile_start', {ok: true});
    const compileStartedAt = Date.now();
    let compiled: Awaited<ReturnType<typeof compileWatchfaceArchive>>;
    try {
      compiled = preferSourceScreen > 0
        ? await compileWatchfaceArchive(archiveBytes, targetId, ratio => {
          if (typeof ratio === 'number') {
            report(PREP_DOWNLOAD_END + ratio * (PREP_COMPILE_END - PREP_DOWNLOAD_END), '正在生成安装包…');
          }
        }, {preferSourceScreen})
        : await compileWatchfaceArchive(archiveBytes, targetId, ratio => {
          if (typeof ratio === 'number') {
            report(PREP_DOWNLOAD_END + ratio * (PREP_COMPILE_END - PREP_DOWNLOAD_END), '正在生成安装包…');
          }
        });
      track('compile_ok', {
        ok: true,
        ms: Date.now() - compileStartedAt,
        message: `target=${targetId};converted=${compiled.converted === true};binSha=${compiled.sha256}`,
      });
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      track('compile_fail', {ok: false, ms: Date.now() - compileStartedAt, message: why});
      throw new Error(`成品归档在这台手机上没能编译成安装包（${why}）；请重试，持续失败请反馈`);
    }
    const bin = compiled.bytes;
    report(PREP_COMPILE_END, '正在生成安装包…');

    /* 缓存前再按目标机型核对一次 BIN 魔数（错型号/拼接输出绝不进本机缓存）。 */
    const targetWatch = targetById(targetId);
    assertWatchfaceBin(bin, targetWatch ? binMagicFor(targetWatch) : undefined);
    const binSha = sha256Hex(bin);
    report(PREP_SAVE_END, '正在保存安装包…');
    /* 唯一写入入口：与普通/专业编辑器共用 saveCompiledPackage，meta 必带 format/archiveSha256/compilerVersion。 */
    let saved: Awaited<ReturnType<typeof saveCompiledPackage>>;
    try {
      saved = await saveCompiledPackage({
        designId,
        key,
        name: input.name,
        coverUrl: input.coverUrl,
        targetId,
        bytes: bin,
        archiveZip: archiveBytes,
        archiveSha256: archiveSha,
        binSha256: binSha,
        preferSourceScreen,
        remember: true,
        rememberStrict: true,
      });
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      track('library_fail', {ok: false, message: why});
      throw new Error(`安装包已生成，但本机缓存保存失败（${why}）；请重试`);
    }
    track('save_ok', {ok: true, message: `target=${targetId};sha256=${saved.binSha256};bytes=${saved.byteLength};archive=${saved.archiveSha256}`});
    report(1, '安装包已准备好');
    track('prep_ok', {
      ok: true,
      ms: Date.now() - prepStartedAt,
      message: `sha256=${saved.binSha256};target=${targetId};archive=${saved.archiveSha256};converted=${compiled.converted === true}`,
    });
    return bin;
  } catch (e) {
    track('prep_fail', {ok: false, ms: Date.now() - prepStartedAt, message: e instanceof Error ? e.message : String(e)});
    throw e;
  }
}

/**
 * 详情页/安装入口的缓存判据（R4）：本机必须同时有 BIN、且 meta 为新成品归档格式、
 * 目标机型一致、成品归档 SHA 与列表一致（若列表带 SHA），否则必须重新准备。
 */
export async function hasCurrentInstallPackage(input: {
  designId: string;
  targetId: string;
  archiveSha256?: string;
  packageSha256?: string;
  preferSourceScreen?: number;
}): Promise<boolean> {
  try {
    if (!(await files.hasPackage(input.designId))) return false;
    const meta = await kv.get<Record<string, any>>(`${PACKAGE_META_PREFIX}${input.designId}`);
    if (!meta || String(meta.format || '') !== INSTALL_CACHE_FORMAT) return false;
    if (String(meta.targetId || '') !== String(input.targetId || '')) return false;
    if (!String(meta.archiveSha256 || '').trim() || !String(meta.compilerVersion || '').trim()) return false;
    if (String(meta.compilerVersion || '') !== String(WATCHFACE_COMPILER_VERSION || '')) return false;
    const expectedSourceScreen = Math.max(0, Math.floor(Number(input.preferSourceScreen) || 0));
    if (expectedSourceScreen > 0 && Number(meta.preferSourceScreen || 0) !== expectedSourceScreen) return false;
    const expected = String(input.archiveSha256 || input.packageSha256 || '').trim().toLowerCase();
    if (expected && String(meta.archiveSha256 || '').toLowerCase() !== expected) return false;
    const bin = await files.readPackage(input.designId);
    if (!bin || !bin.length || Number(meta.byteLength) !== bin.length) return false;
    /* 2026-12-25 P0：缓存 BIN 的真实 SHA-256 与 meta 记录（sha256/binSha256）一致才算有效，
       损坏/被替换的 BIN 自动作废并走重新准备。 */
    const recordedBinSha = String(meta.binSha256 || meta.sha256 || '').trim().toLowerCase();
    if (!recordedBinSha || sha256Hex(bin) !== recordedBinSha) return false;
    return true;
  } catch {
    return false;
  }
}

/** 兼容旧导入名：R4 起判据必须按新成品归档缓存校验，不再只看文件是否存在。 */
export async function hasValidInstalledPackage(
  designId: string,
  targetId: string,
  packageSha256?: string,
): Promise<boolean> {
  return hasCurrentInstallPackage({designId, targetId, archiveSha256: packageSha256});
}