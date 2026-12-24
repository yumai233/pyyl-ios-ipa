/**
 * installPackageStore.ts — 本机安装包缓存唯一写入入口（2026-12-25 紧急修复）。
 *
 * 市场安装、普通编辑器（WizardScreen）、专业编辑器（ExtrasPanels）、草稿安装、
 * 改编/导入安装都必须通过这里写 `files.savePackage` + `package:meta:<id>` + `package:target:<id>`。
 * meta 的形状只来自 InstallHandoff.mjs 的 buildPackageMeta（format=INSTALL_CACHE_FORMAT、
 * 真实 BIN SHA、真实成品归档 SHA、编译器版本），任何页面都不再手写 r16-v1 旧元数据。
 */
import {files} from '../../data/local/files';
import {kv} from '../../data/local/kv';
import {rememberPackage} from '../../data/local/library';
import {enforceCacheLimit} from '../../data/local/cachePolicy';
import {trackInstallStep} from '../../app/appStats';
import {sha256Hex} from '../../engine/sha256';
import {
  LEGACY_PACKAGE_TARGET_PREFIX,
  PACKAGE_META_PREFIX,
  WATCHFACE_COMPILER_VERSION,
  buildPackageMeta,
} from '../../../../src/watchfaces/editor/InstallHandoff.mjs';

export type SaveCompiledPackageInput = {
  designId: string;
  key?: string;
  name?: string;
  coverUrl?: string;
  targetId: string;
  /** 本次真实编译出来的 BIN 字节。 */
  bytes: Uint8Array;
  /** 本次真实编译出来的 COROS 成品归档 ZIP（编辑链 includeArchive:true 会返回）。 */
  archiveZip?: Uint8Array | null;
  /** 调用方已知的成品归档 SHA；缺省时从 archiveZip 现算，绝不写占位空串。 */
  archiveSha256?: string;
  /** 编译结果自带的 BIN SHA；缺省时现算。 */
  binSha256?: string;
  compilerVersion?: string;
  /** 本地迁移表盘的母版屏（466）；写进 meta 后旧缓存/800 缓存会自动失效并重新从 466 转换。 */
  preferSourceScreen?: number;
  /** 安装包目录显示用（离线中心/槽位封面）；失败不拦安装。 */
  remember?: boolean;
  /** 市场安装保留原有语义：目录索引连续失败两次要显错重试；编辑器路径失败不拦安装。 */
  rememberStrict?: boolean;
  prune?: boolean;
};

export type SavedCompiledPackage = {
  binSha256: string;
  archiveSha256: string;
  byteLength: number;
  compilerVersion: string;
  meta: ReturnType<typeof buildPackageMeta>;
};

export async function saveCompiledPackage(input: SaveCompiledPackageInput): Promise<SavedCompiledPackage> {
  const designId = String(input.designId || '').trim();
  const key = String(input.key || designId).trim();
  const targetId = String(input.targetId || '').trim();
  const bytes = input.bytes;
  if (!designId || !key) throw new Error('缺少作品标识，无法保存安装包');
  if (!targetId) throw new Error('缺少目标机型，无法保存安装包');
  if (!bytes || !bytes.length) throw new Error('编译结果为空，无法保存安装包');
  const archiveBytes = input.archiveZip ?? null;
  const computedArchive = archiveBytes && archiveBytes.length ? sha256Hex(archiveBytes) : '';
  const archiveSha = String(input.archiveSha256 || computedArchive || '').trim().toLowerCase();
  if (!archiveSha) throw new Error('本次编译未生成成品归档，请重新编译后再试');
  const binSha = String(input.binSha256 || sha256Hex(bytes)).trim().toLowerCase();
  const meta = buildPackageMeta({
    id: designId,
    key,
    targetId,
    bytes,
    sha256: binSha,
    sourceSha256: archiveSha,
    archiveSha256: archiveSha,
    compilerVersion: input.compilerVersion || WATCHFACE_COMPILER_VERSION,
    preferSourceScreen: input.preferSourceScreen,
    savedAt: new Date().toISOString(),
  });

  await files.savePackage(designId, bytes);
  await kv.set(`${PACKAGE_META_PREFIX}${designId}`, meta);
  await kv.set(`${LEGACY_PACKAGE_TARGET_PREFIX}${designId}`, targetId);

  if (input.remember !== false && input.name) {
    let lastError: unknown = null;
    const attempts = input.rememberStrict ? 2 : 1;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        await rememberPackage({id: designId, name: input.name, coverUrl: input.coverUrl, targetId});
        lastError = null;
        break;
      } catch (e) {
        lastError = e;
      }
    }
    if (lastError && input.rememberStrict) {
      const why = lastError instanceof Error ? lastError.message : String(lastError);
      throw new Error(`本机缓存目录写入失败（${why}）`);
    }
  }
  if (input.prune !== false) {
    void enforceCacheLimit(undefined, {keepId: designId}).catch((e: unknown) => {
      trackInstallStep('cache_prune_fail', {ok: false, message: e instanceof Error ? e.message : String(e)});
    });
  }
  return {binSha256: binSha, archiveSha256: archiveSha, byteLength: bytes.length, compilerVersion: meta.compilerVersion, meta};
}