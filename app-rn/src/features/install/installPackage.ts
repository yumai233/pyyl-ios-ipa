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
import {rememberPackage} from '../../data/local/library';
import {enforceCacheLimit} from '../../data/local/cachePolicy';
import {trackInstallStep} from '../../app/appStats';
import {
  LEGACY_PACKAGE_TARGET_PREFIX,
  PACKAGE_META_PREFIX,
  buildPackageMeta,
  INSTALL_CACHE_FORMAT,
  WATCHFACE_COMPILER_VERSION,
} from '../../../../src/watchfaces/editor/InstallHandoff.mjs';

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
  /** FX-2685：作者本人安装自己的 App 投稿（含未上架草稿）→ 走账号端点。 */
  owner?: boolean;
  /** 0..1 的真实阶段进度；label 是给按钮/圆盘看的短句。 */
  onProgress?: (ratio: number, label?: string) => void;
};

const PREP_DOWNLOAD_END = 0.78;
const PREP_COMPILE_END = 0.93;
const PREP_SAVE_END = 0.97;

export async function ensureInstallPackage(input: EnsureInstallPackageInput): Promise<Uint8Array> {
  const designId = String(input.designId || '').trim();
  const key = String(input.key || designId).trim();
  if (!designId || !key) throw new Error('缺少作品标识，无法下载表盘');
  const targetId = String(input.targetId || 'pace-4');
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
      track('download_fail', {ok: false, ms: Date.now() - downloadStartedAt, message: String(pkg.status || pkg.error || '')});
      throw new Error(
        pkg.status === 404
          ? '这款表盘还没有可安装的成品归档（可能还没上架，或属于旧的源稿投稿），请稍后重试'
          : `下载表盘失败（${pkg.status || pkg.error || '网络错误'}）`,
      );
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
      compiled = await compileWatchfaceArchive(archiveBytes, targetId, ratio => {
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
    await files.savePackage(designId, bin);
    /* 包元数据是缓存交接的真源：格式 + 目标机型 + BIN 摘要 + 成品归档 SHA + 编译器版本。
       旧设计源包缓存的 meta（r16-v1/无 format）不会通过 verifyCacheHandoff，也不再被复用。 */
    const packageMeta = buildPackageMeta({
      id: designId,
      key,
      targetId,
      bytes: bin,
      sha256: binSha,
      sourceSha256: archiveSha,
      archiveSha256: archiveSha,
      compilerVersion: WATCHFACE_COMPILER_VERSION,
      savedAt: new Date().toISOString(),
    });
    await kv.set(`${PACKAGE_META_PREFIX}${designId}`, {...packageMeta, format: INSTALL_CACHE_FORMAT});
    await kv.set(`${LEGACY_PACKAGE_TARGET_PREFIX}${designId}`, targetId);
    track('save_ok', {ok: true, message: `target=${targetId};sha256=${binSha};bytes=${bin.length};archive=${archiveSha}`});
    let libraryError: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await rememberPackage({id: designId, name: input.name, coverUrl: input.coverUrl, targetId});
        libraryError = null;
        break;
      } catch (e) {
        libraryError = e;
      }
    }
    if (libraryError) {
      const why = libraryError instanceof Error ? libraryError.message : String(libraryError);
      track('library_fail', {ok: false, message: why});
      throw new Error(`安装包已生成，但本机缓存目录写入失败（${why}）；请重试`);
    }
    try {
      await enforceCacheLimit(undefined, {keepId: designId});
    } catch (e) {
      track('cache_prune_fail', {ok: false, message: e instanceof Error ? e.message : String(e)});
    }
    report(1, '安装包已准备好');
    track('prep_ok', {
      ok: true,
      ms: Date.now() - prepStartedAt,
      message: `sha256=${binSha};target=${targetId};archive=${archiveSha};converted=${compiled.converted === true}`,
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
}): Promise<boolean> {
  try {
    if (!(await files.hasPackage(input.designId))) return false;
    const meta = await kv.get<Record<string, any>>(`${PACKAGE_META_PREFIX}${input.designId}`);
    if (!meta || String(meta.format || '') !== INSTALL_CACHE_FORMAT) return false;
    if (String(meta.targetId || '') !== String(input.targetId || '')) return false;
    if (!String(meta.archiveSha256 || '').trim() || !String(meta.compilerVersion || '').trim()) return false;
    const expected = String(input.archiveSha256 || input.packageSha256 || '').trim().toLowerCase();
    if (expected && String(meta.archiveSha256 || '').toLowerCase() !== expected) return false;
    const bin = await files.readPackage(input.designId);
    return Boolean(bin && bin.length && Number(meta.byteLength) === bin.length);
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