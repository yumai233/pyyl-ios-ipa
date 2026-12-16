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
import {assertWatchfaceBin, compilePackage, parseDesignPackage} from '../../engine/bridge';
import {files} from '../../data/local/files';
import {kv} from '../../data/local/kv';
import {rememberPackage} from '../../data/local/library';
import {enforceCacheLimit} from '../../data/local/cachePolicy';
import {saveDraft} from '../../data/local/drafts';
import {saveProProject} from '../../data/local/proProject';
import {createProject} from '../../editor-core';
import {trackInstallStep} from '../../app/appStats';

export type EnsureInstallPackageInput = {
  designId: string;
  /** 公开作品标识（缺省用 designId）；详情页/安装屏都按它取设计源包。 */
  key?: string;
  name: string;
  coverUrl?: string;
  targetId: string;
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
  /* FX-2218：有 ZIP：下载 ZIP → 本机编译；编译失败如实报错，不偷偷回退服务器 BIN。 */
  report(0, '正在下载表盘…');
  track('download_start', {ok: true});
  const downloadStartedAt = Date.now();
  const pkg = await downloadBytesWithProgress(
    `${API_BASE}/api/public/design-package?key=${encodeURIComponent(key)}`,
    {
      label: '正在下载表盘…',
      silent: true,
      onProgress: ratio => {
        if (ratio == null) return;
        report(ratio * PREP_DOWNLOAD_END, '正在下载表盘…');
      },
    },
  );
  if (pkg.ok && pkg.bytes) {
    track('download_ok', {ok: true, ms: Date.now() - downloadStartedAt});
    sourceZip = pkg.bytes;
    report(PREP_DOWNLOAD_END, '正在下载表盘…');
    report(Math.max(lastRatio, PREP_DOWNLOAD_END + 0.02), '正在生成安装包…');
    track('compile_start', {ok: true});
    const compileStartedAt = Date.now();
    try {
      const out = await compilePackage(sourceZip, targetId, ratio => {
        if (typeof ratio === 'number') {
          report(PREP_DOWNLOAD_END + ratio * (PREP_COMPILE_END - PREP_DOWNLOAD_END), '正在生成安装包…');
        }
      });
      bin = out.bytes;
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
  assertWatchfaceBin(bin);
  report(PREP_SAVE_END, '正在保存安装包…');
  await files.savePackage(designId, bin);
  await kv.set(`package:target:${designId}`, targetId);
  track('save_ok', {ok: true});
  await rememberPackage({id: designId, name: input.name, coverUrl: input.coverUrl, targetId}).catch(() => {});
  void enforceCacheLimit(undefined, {keepId: designId}).catch(() => {});

  /* 2026-12-15（站长）：下载后也要进创作中心草稿（官方/社区作品都落一份可再编辑的稿）。
     同一个作品重复下载只更新同一份草稿（id 稳定），不产生重复卡。 */
  if (sourceZip) {
    try {
      const parsed = await parseDesignPackage(sourceZip);
      const rawDesign = parsed?.design && typeof parsed.design === 'object' ? parsed.design as Record<string, any> : null;
      if (rawDesign && (Array.isArray(rawDesign.components) || Array.isArray(rawDesign.layers))) {
        const draftId = `dl-${String(key).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80)}`;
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
          await rememberPackage({id: designId, name: realName, coverUrl: input.coverUrl, targetId}).catch(() => {});
        }
        const savedDesign: Record<string, any> = {...(rawDesign as Record<string, any>), ...(coverUri ? {coverUri} : null), name: realName};
        const simple = Array.isArray(savedDesign.layers) && !Array.isArray(savedDesign.components);
        await saveDraft({
          id: draftId,
          name: realName,
          targetId,
          updatedAt: new Date().toISOString(),
          design: savedDesign as any,
          editorMode: simple ? 'wizard' : 'advanced',
          ...(simple ? {wizardStep: 'model'} : null),
        }).catch(() => {});
        if (!simple) {
          await saveProProject(draftId, createProject({design: savedDesign as any, manifest: parsed.manifest as any, name: realName})).catch(() => {});
        }
      }
    } catch {
      /* 解析失败不影响下载/安装；草稿只是附带保存。 */
    }
  }
  report(1, '安装包已准备好');
  track('prep_ok', {ok: true, ms: Date.now() - prepStartedAt});
  return bin;
  } catch (e) {
    track('prep_fail', {ok: false, ms: Date.now() - prepStartedAt, message: e instanceof Error ? e.message : String(e)});
    throw e;
  }
}
