/**
 * installPackage.ts — 安装前「准备安装包」唯一入口（FX-2318 / FX-2323，从详情页旧 doDownload 抽出）。
 * 流程与旧详情页一致（FX-2218 ZIP 唯一分发口径）：
 *   · 有 ZIP：下载设计源包 → 本机引擎编译 → BIN（编译失败如实报错，不偷偷回退服务器 BIN）；
 *   · 无 ZIP（404 的老作品，legacy-bin）：才走服务器按机型现渲染的过渡路径。
 * 产物落到本机包缓存，并附带把作品落一份创作中心草稿。
 *
 * FX-2323：进度回调覆盖「下载 → 编译 → 保存」完整准备过程（真实阶段/真实字节比例），
 * 调用方在详情页按钮上就能看到连续的读条，准备好后再进入安装界面。
 */
import {API_BASE} from '../../data/remote/RemoteMarketRepository';
import {downloadBytesWithProgress} from '../../data/local/downloadBytes';
import {fetchPublicDesignPackage} from '../../data/local/designPackageSource';
import {fetchAccountDesignPackage} from '../../data/local/accountDesignPackageSource';
import {assertWatchfaceBin, compilePackage, parseDesignPackage} from '../../engine/bridge';
import {compileFullProject} from '../publish/compilePipeline';
import {sha256Hex} from '../../engine/sha256';
import {binMagicFor, targetById} from '../../ble/models';
import {files} from '../../data/local/files';
import {kv} from '../../data/local/kv';
import {rememberPackage} from '../../data/local/library';
import {enforceCacheLimit} from '../../data/local/cachePolicy';
import {getDraft, listDrafts, saveDraft} from '../../data/local/drafts';
import {saveProProject} from '../../data/local/proProject';
import {saveSourceSnapshot} from '../../data/local/sourceSnapshot';
import {createProject} from '../../editor-core';
import {migratePublishedDesignDefaultSizes} from '../../../../src/watchfaces/editor/PublishedDefaultSizeMigration.mjs';
import {trackInstallStep} from '../../app/appStats';
import {
  IMPORT_DRAFT_META_KEY,
  LEGACY_PACKAGE_TARGET_PREFIX,
  PACKAGE_META_PREFIX,
  PACKAGE_META_VERSION,
  designFingerprint,
  draftIdForSourceKey,
  forkDraftId,
  isImportMetaCurrent,
} from '../../../../src/watchfaces/editor/InstallHandoff.mjs';

export type EnsureInstallPackageInput = {
  designId: string;
  /** 公开作品标识（缺省用 designId）；详情页/安装屏都按它取设计源包。 */
  key?: string;
  name: string;
  coverUrl?: string;
  targetId: string;
  /** 公开目录里的设计源包 SHA-256；有值时复用落盘缓存前先校验，作者更新后自动重新下载。 */
  packageSha256?: string;
  /** FX-2685：作者本人安装自己的 App 投稿（含未上架草稿）→ 走账号包端点。 */
  owner?: boolean;
  /** 0..1 的真实阶段进度（下载按 loaded/total 映射到 0..DOWNLOAD_END，编译/保存按阶段推进）；label 是给按钮/圆盘看的短句。 */
  onProgress?: (ratio: number, label?: string) => void;
};

/** 下载阶段在整段准备进度里占的区间（编译/保存没有逐帧真实进度，只按阶段推进）。 */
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
  let sourceZip: Uint8Array | null = null;
  let bin: Uint8Array | null = null;
  /* FX-2671：下载到的设计源包先解析一次：既给安装编译（走完整链：烘焙 + 生成随包字模）用，
     也给后面的「落一份创作中心草稿」复用，不再解析两遍。 */
  let parsedPackage: Awaited<ReturnType<typeof parseDesignPackage>> | null = null;
  /* FX-2218：有 ZIP：下载 ZIP → 本机编译；编译失败如实报错，不偷偷回退服务器 BIN。 */
  report(0, '正在下载表盘…');
  track('download_start', {ok: true});
  const downloadStartedAt = Date.now();
  /* FX-2683：与「改编」共用同一个取包入口：同 key 在途合并 + 60 秒短缓存，
     同一台手机同时点安装/改编、或连续点两个动作，都只打服务器一次。 */
  let pkg;
  if (input.owner === true) {
    pkg = await fetchAccountDesignPackage(key, ratio => {
      if (ratio == null) return;
      report(ratio * PREP_DOWNLOAD_END, '正在下载草稿…');
    });
  } else {
    pkg = await fetchPublicDesignPackage(key, ratio => {
      if (ratio == null) return;
      report(ratio * PREP_DOWNLOAD_END, '正在下载表盘…');
    }, input.packageSha256);
  }
  if (pkg.ok && pkg.bytes) {
    track('download_ok', {ok: true, ms: Date.now() - downloadStartedAt});
    sourceZip = pkg.bytes;
    report(PREP_DOWNLOAD_END, '正在下载表盘…');
    report(Math.max(lastRatio, PREP_DOWNLOAD_END + 0.02), '正在生成安装包…');
    track('compile_start', {ok: true});
    const compileStartedAt = Date.now();
    try {
      /* FX-2671（站长：装到手表后数据数字特别小 + 控件槽默认多一个步数图标）：
         以前这里直接 `compilePackage(sourceZip)` —— 引擎页没收到 `fontPlan` 也不烘焙背景：
         设计包里 `fontSource:"custom"` 的自定义字库从未生成（fontId 为空）⇒ 固件退回
         内置 df_02（15×21 小字模），数据数字变得特别小；图标/静态层也没烘进背景。
         设计包（design.json 带 components）现在改走与编辑器/发布同一条 `compileFullProject`
         （静态层+图标烘焙 → 随包字模 fontPlan → 编译），只有旧版 layers 包才保留 raw 兜底。 */
      try {
        parsedPackage = await parseDesignPackage(sourceZip);
      } catch {
        parsedPackage = null;
      }
      /* FX-2688：已发布的 App 旧稿 design.json 里仍是旧默认字号（时间 72 / 日期 26 / 数据 36）。
         发布出去的包只有 components、没有草稿层上的版本标记；安装链在交给 compileFullProject
         之后统一迁移一次，旧作品不用作者重新发布也能按官方同量级装到手表上。 */
      if (parsedPackage && parsedPackage.kind === 'design' && parsedPackage.design && typeof parsedPackage.design === 'object') {
        const migrated = migratePublishedDesignDefaultSizes(parsedPackage.design as Record<string, any>);
        if (migrated.changed) {
          parsedPackage = {...parsedPackage, design: migrated.design as any};
          track('size_migrate_ok', {ok: true, message: `design=${key}`});
        }
      }
      const designComponents = parsedPackage && parsedPackage.kind === 'design'
        && Array.isArray(parsedPackage.design?.components)
        ? parsedPackage.design.components
        : null;
      if (parsedPackage && designComponents) {
        const entries = (Array.isArray(parsedPackage.entries) ? parsedPackage.entries : [])
          .map((entry: any) => ({path: String(entry?.path || entry?.name || ''), data: entry?.data}))
          .filter((entry: {path: string; data?: Uint8Array}) => Boolean(entry.path) && entry.path !== 'manifest.json'
            && entry.path !== 'design.json' && entry.path !== 'preview.png'
            && !/^assets\/fonts\/ctl_/.test(entry.path));
        const out = await compileFullProject({
          name: input.name || String(parsedPackage.manifest?.name || '我的表盘'),
          entries,
          design: parsedPackage.design as Record<string, any>,
          manifest: parsedPackage.manifest || null,
        }, targetId, ratio => {
          if (typeof ratio === 'number') {
            report(PREP_DOWNLOAD_END + ratio * (PREP_COMPILE_END - PREP_DOWNLOAD_END), '正在生成安装包…');
          }
        });
        bin = out.bytes;
      } else {
        const out = await compilePackage(sourceZip, targetId, ratio => {
          if (typeof ratio === 'number') {
            report(PREP_DOWNLOAD_END + ratio * (PREP_COMPILE_END - PREP_DOWNLOAD_END), '正在生成安装包…');
          }
        });
        bin = out.bytes;
      }
      track('compile_ok', {ok: true, ms: Date.now() - compileStartedAt});
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      track('compile_fail', {ok: false, ms: Date.now() - compileStartedAt, message: why});
      throw new Error(`服务器有 ZIP，但在这台手机上没编译成功（${why}）；请重试，持续失败请反馈`);
    }
    report(PREP_COMPILE_END, '正在生成安装包…');
  } else if (pkg.status !== 404) {
    throw new Error(`下载 ZIP 失败（${pkg.status || pkg.error || '网络错误'}）`);
  } else {
    track('download_fallback', {ok: true});
  }
  if (!bin) {
    /* 老作品没有 ZIP 才走这条：服务器按机型现渲染成品（过渡口径，不是默认）。 */
    report(0, '正在下载表盘…');
    track('artifact_start', {ok: true});
    const artifactStartedAt = Date.now();
    const art = await downloadBytesWithProgress(
      `${API_BASE}/api/public/catalog/artifact?key=${encodeURIComponent(key)}&target=${encodeURIComponent(targetId)}`,
      {
        label: '正在下载表盘…',
        silent: true,
        onProgress: ratio => {
          if (ratio == null) return;
          report(ratio * 0.9, '正在下载表盘…');
        },
      },
    );
    if (!art.ok || !art.bytes) {
      throw new Error(
        art.status === 404 || pkg.status === 404
          ? '这款表盘在服务器上还没有生成可安装包（不是你的网络或账号问题），请稍后重试或联系站长'
          : art.error
            ? `这款表盘没有下载成功（${art.error}）`
            : '这款表盘还没有可安装的 ZIP',
      );
    }
    bin = art.bytes;
    track('artifact_ok', {ok: true, ms: Date.now() - artifactStartedAt});
    report(PREP_COMPILE_END, '正在生成安装包…');
  }
  /* 第 16 轮：缓存前再按目标机型核对一次 BIN 魔数（错型号/拼接输出绝不进本机缓存）。 */
  const targetWatch = targetById(targetId);
  assertWatchfaceBin(bin, targetWatch ? binMagicFor(targetWatch) : undefined);
  const targetIdSha = sha256Hex(bin);
  report(PREP_SAVE_END, '正在保存安装包…');
  await files.savePackage(designId, bin);
  /* 包元数据是缓存交接的真源：机型 + SHA-256 + 字节数 + 来源包 SHA-256 + 版本。
     写失败不吞：直接显错，避免留下"文件是新的、记录是旧的"的半截缓存。 */
  const packageMeta = {
    version: PACKAGE_META_VERSION,
    id: designId,
    key,
    targetId,
    sha256: targetIdSha,
    byteLength: bin.length,
    sourceSha256: sourceZip ? sha256Hex(sourceZip) : '',
    savedAt: new Date().toISOString(),
  };
  await kv.set(`${PACKAGE_META_PREFIX}${designId}`, packageMeta);
  await kv.set(`${LEGACY_PACKAGE_TARGET_PREFIX}${designId}`, targetId);
  track('save_ok', {ok: true, message: `target=${targetId};sha256=${targetIdSha};bytes=${bin.length}`});
  /* 本机缓存目录索引写失败不再静默吞掉：重试一次仍失败就如实报错（安装包与元数据已在盘上，重试入口可复用）。 */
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
  /* 清理旧缓存属于尽力而为的维护动作：失败同样留痕，不假装成功。 */
  try {
    await enforceCacheLimit(undefined, {keepId: designId});
  } catch (e) {
    track('cache_prune_fail', {ok: false, message: e instanceof Error ? e.message : String(e)});
  }

  /* 2026-12-15（站长）：下载后也要进创作中心草稿（官方/社区作品都落一份可再编辑的稿）。
     第 16 轮修正：
       · 草稿 id 用全量 key 的稳定哈希，不再做 80 字符截断（同前 80 字符的两稿不再互相覆盖）；
       · 下载前先核对目标草稿：若已存在且被用户编辑过（设计指纹 ≠ 导入时记录），绝不覆盖它，
         改用下一个空闲的 `-2` / `-3` 草稿 id 新建，原编辑稿原样保留；
       · 只有「仍是导入原样」的同一 key 草稿才原地更新（不产生重复卡）。 */
  if (sourceZip) {
    try {
      const parsed = parsedPackage || await parseDesignPackage(sourceZip);
      const rawDesign = parsed?.design && typeof parsed.design === 'object' ? parsed.design as Record<string, any> : null;
      const editableKind = parsed.kind === 'design' || parsed.kind === 'layers';
      if (rawDesign && editableKind && parsed.editable && (Array.isArray(rawDesign.components) || Array.isArray(rawDesign.layers))) {
        const baseDraftId = draftIdForSourceKey(key);
        let metaMap: Record<string, {sourceKey?: string; sourceSha?: string; designFingerprint?: string; savedAt?: string; version?: string}> = {};
        try {
          const storedMeta = await kv.get<Record<string, any>>(IMPORT_DRAFT_META_KEY);
          if (storedMeta && typeof storedMeta === 'object' && !Array.isArray(storedMeta)) metaMap = storedMeta;
        } catch {
          metaMap = {};
        }
        const draftIndex = await listDrafts().catch(() => []);
        const occupied = new Set(draftIndex.map(item => item.id));
        let draftId = baseDraftId;
        let draftAction: 'create' | 'update' | 'fork' = 'create';
        let preservedDraftId = '';
        for (let n = 1; n <= 50; n++) {
          const candidate = forkDraftId(baseDraftId, n);
          if (!occupied.has(candidate)) {
            draftId = candidate;
            draftAction = n === 1 ? 'create' : 'fork';
            break;
          }
          if (n === 1) preservedDraftId = candidate;
          const existing = await getDraft(candidate).catch(() => null);
          if (existing) {
            const existingFp = designFingerprint(existing.design);
            if (isImportMetaCurrent(metaMap[candidate], key, existingFp)) {
              draftId = candidate;
              draftAction = 'update';
              preservedDraftId = '';
              break;
            }
          }
          if (n === 50) throw new Error('同名草稿过多，无法为本次导入分配新的草稿位置');
        }
        if (draftAction === 'fork') {
          track('draft_preserved_edited', {ok: true, message: `preserved=${preservedDraftId};new=${draftId}`});
        }
        const coverUrl = String(input.coverUrl || '');
        const coverUri = /^(https?:|data:|file:)/i.test(coverUrl)
          ? coverUrl
          : coverUrl
            ? `${API_BASE}${coverUrl.startsWith('/') ? '' : '/'}${coverUrl}`
            : undefined;
        const parsedName = String(parsed.manifest?.name || rawDesign.name || '').trim();
        const realName = parsedName && parsedName !== '未命名表盘' && parsedName !== '本地表盘' && parsedName !== '我的表盘'
          ? parsedName
          : input.name;
        if (realName && realName !== input.name) {
          try {
            await rememberPackage({id: designId, name: realName, coverUrl: input.coverUrl, targetId});
          } catch (e) {
            track('library_fail', {ok: false, message: e instanceof Error ? e.message : String(e)});
          }
        }
        const origin = String(rawDesign.origin || 'import');
        const savedDesign: Record<string, any> = {...(rawDesign as Record<string, any>), origin, ...(coverUri ? {coverUri} : null), name: realName};
        const simple = Array.isArray(savedDesign.layers) && !Array.isArray(savedDesign.components);
        const sourceEntries = (parsed.entries || []).map((entry: any) => ({
          path: entry.path || entry.name,
          data: entry.data,
          method: entry.method,
          crc32: entry.crc32,
        }));
        const savedAt = new Date().toISOString();
        /* 先原子保存共用源包快照；写失败显错，旧草稿/旧工程不动。 */
        await saveSourceSnapshot(draftId, {
          kind: parsed.kind,
          manifest: parsed.manifest,
          design: savedDesign,
          entries: sourceEntries,
        }, {origin});
        await saveDraft({
          id: draftId,
          name: realName,
          targetId,
          origin: origin as any,
          updatedAt: savedAt,
          design: savedDesign as any,
          editorMode: simple ? 'wizard' : 'advanced',
          ...(simple ? {wizardStep: 'model'} : null),
        });
        if (!simple) {
          await saveProProject(draftId, createProject({
            entries: sourceEntries,
            design: savedDesign as any,
            manifest: parsed.manifest as any,
            name: realName,
          }));
        }
        /* 记录导入时的设计指纹（用落盘后的形态算，避免素材物化后指纹漂移误判成"被编辑"）。 */
        const storedDraft = await getDraft(draftId).catch(() => null);
        const storedFingerprint = designFingerprint(storedDraft?.design ?? savedDesign);
        metaMap[draftId] = {
          sourceKey: key,
          sourceSha: sha256Hex(sourceZip),
          designFingerprint: storedFingerprint,
          savedAt,
          version: PACKAGE_META_VERSION,
        };
        await kv.set(IMPORT_DRAFT_META_KEY, metaMap);
        track('draft_ok', {ok: true, message: `${draftAction};id=${draftId};entries=${sourceEntries.length}`});
      }
    } catch (e) {
      track('draft_save_fail', {ok: false, message: e instanceof Error ? e.message : String(e)});
      throw e instanceof Error ? e : new Error(String(e));
    }
  }
  report(1, '安装包已准备好');
  track('prep_ok', {ok: true, ms: Date.now() - prepStartedAt, message: `sha256=${targetIdSha};target=${targetId}`});
  return bin;
  } catch (e) {
    track('prep_fail', {ok: false, ms: Date.now() - prepStartedAt, message: e instanceof Error ? e.message : String(e)});
    throw e;
  }
}
