/**
 * openAsEditor.ts —— 「这份东西用哪个编辑器打开」的唯一判断。
 *
 * 站长 2026-12-13：
 *   「未来就只有简易编辑器和完整编辑器……不要再多写了，将其他没有的都删掉，就这两套。」
 *
 * 全 App 只有两条编辑路由：`Wizard`（简易编辑器）/ `EditorPro`（完整编辑器）。
 *
 * 2026-12-16（站长：改编要像 Link）：
 *   详情页「改编」= 下载这款表盘的设计源包 → 按 Link `cloneAsRemix` 生成改编稿
 *   （origin=remix / remixOf / replacedParts=[]，保留源包全部素材与官方字模）→
 *   先落入「创作中心」草稿 → 再由用户选择「简易编辑器」或「完整编辑器」改编。
 */
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import RNFS from 'react-native-fs';
import type {Design, EditorDesign} from '../../domain/types';
import type {RootStackParamList} from '../../app/navigation/types';
import {saveDraft} from '../../data/local/drafts';
import {saveProProject, removeProProject} from '../../data/local/proProject';
import {setPendingProProject} from '../../data/local/pendingProProject';
import {setPendingSimpleDesign} from '../../data/local/pendingSimpleDesign';
import {materializeDesignAssets} from '../../data/local/materialize';
import {downloadBytesWithProgress} from '../../data/local/downloadBytes';
import {encodeBase64} from '../../data/local/base64';
import {API_BASE} from '../../data/remote/RemoteMarketRepository';
import {editorDesignFromPackage, parseDesignPackage} from '../../engine/bridge';
import {sha256Hex} from '../../engine/sha256';
import {readZipStored} from '../../engine/zip';
import {createProject} from '../../editor-core';
import {decodeUtf8} from '../../editor-core/bytes.mjs';
import {cloneAsRemix} from '../../../../src/watchfaces/editor/RemixModel.mjs';
import {mark} from '../../app/breadcrumb';

type Nav = NativeStackNavigationProp<RootStackParamList>;

export type RemixEditorMode = 'simple' | 'full';

export type MarketRemixPrepared = {
  id: string;
  name: string;
  targetId: string;
  sourceKey: string;
  manifest: Record<string, any>;
  design: Record<string, any>;
  entries: {path: string; data: Uint8Array}[];
  coverUri?: string;
};

/** 完整设计（内核 components、没有简易层）→ 只能进完整编辑器。 */
export function isFullDesign(design: unknown): boolean {
  const d = design as {components?: unknown; layers?: unknown} | null | undefined;
  return Array.isArray(d?.components) && !Array.isArray(d?.layers);
}

/** 继续编辑一份草稿：完整设计进完整编辑器，其余一律进简易编辑器。 */
export function openDraftInEditor(nav: Nav, id: string, design: unknown, fromCreate = true): void {
  if (isFullDesign(design)) {
    mark(`nav:EditorPro:${id}`);
    nav.navigate('EditorPro', {designId: id, fromCreate});
    return;
  }
  mark(`nav:Wizard:${id}`);
  nav.navigate('Wizard', {designId: id, fromCreate});
}

async function persistRemixCover(id: string, coverUrl: string, preview: Uint8Array | undefined): Promise<string> {
  if (preview?.length) {
    try {
      const dir = `${RNFS.DocumentDirectoryPath}/draft-covers`;
      if (!(await RNFS.exists(dir))) await RNFS.mkdir(dir);
      const dest = `${dir}/${id.replace(/[^A-Za-z0-9._-]/g, '-')}.png`;
      await RNFS.writeFile(dest, encodeBase64(preview), 'base64');
      return `file://${dest}`;
    } catch {
      /* 写封面失败就退回远程封面 */
    }
  }
  return String(coverUrl || '');
}

function readJsonEntry(map: Map<string, Uint8Array>, name: string): Record<string, any> {
  const bytes = map.get(name);
  if (!bytes?.length) return {};
  try {
    const parsed = JSON.parse(decodeUtf8(bytes));
    return parsed && typeof parsed === 'object' ? parsed as Record<string, any> : {};
  } catch {
    return {};
  }
}

/**
 * 下载公开作品的设计源包并生成改编稿 + 初始草稿（进创作中心）。
 * 对应 Link：下载原表盘 → cloneAsRemix（不改源）→ 保存为改编稿。
 */
export async function prepareMarketDesignRemix(
  design: Design,
  targetId?: string,
  onProgress?: (ratio: number | null, stage: string) => void,
): Promise<MarketRemixPrepared> {
  const sourceKey = String(design.key || design.id || '').trim();
  if (!sourceKey) throw new Error('缺少作品标识，无法下载这款表盘');
  const resolvedTarget = String(targetId || 'pace-4');
  /* FX-2323：改编读条覆盖「下载 → 解析 → 生成改编稿 → 保存草稿」整段（下载按真实 loaded/total，
     后面按阶段推进），按钮上的进度条不再下载完突然跳/长时间停在原地。 */
  onProgress?.(0, '正在下载表盘…');
  const pkg = await downloadBytesWithProgress(
    `${API_BASE}/api/public/design-package?key=${encodeURIComponent(sourceKey)}`,
    {
      label: '正在下载表盘…',
      silent: true,
      onProgress: ratio => {
        if (ratio == null) return;
        onProgress?.(ratio * 0.78, '正在下载表盘…');
      },
    },
  );
  if (!pkg.ok || !pkg.bytes?.length) {
    throw new Error(
      pkg.status === 404
        ? '这款表盘暂时没有可改编的设计源包（可能还没上架，或来自旧的成品包投稿）'
        : `下载表盘失败（${pkg.error || pkg.status || '网络错误'}）`,
    );
  }

  onProgress?.(0.8, '正在解析表盘…');
  let files: {name: string; data: Uint8Array}[] = [];
  try {
    files = readZipStored(pkg.bytes);
  } catch {
    files = [];
  }
  const map = new Map(files.map(file => [file.name, file.data]));
  let manifest = readJsonEntry(map, 'manifest.json');
  let rawDesign = readJsonEntry(map, 'design.json');
  if (!Object.keys(manifest).length || !Object.keys(rawDesign).length) {
    const parsed = await parseDesignPackage(pkg.bytes);
    manifest = parsed.manifest && typeof parsed.manifest === 'object' ? parsed.manifest : {};
    rawDesign = parsed.design && typeof parsed.design === 'object' ? parsed.design : {};
  }
  if (!Array.isArray(rawDesign.components) && !Array.isArray(rawDesign.layers)) {
    throw new Error('下载到的设计源包里没有可编辑的设计数据');
  }

  onProgress?.(0.86, '正在生成改编稿…');
  const sourceName = String(manifest.name || rawDesign.name || design.name || '表盘').trim() || '表盘';
  const remixName = `${String(design.name || sourceName).trim() || sourceName} 改编版`.slice(0, 80);
  const id = `remix-${Date.now().toString(36)}`;
  const now = new Date().toISOString();
  /* 血缘里的 sourceSha 用这次真正下载到的源包字节算（公开目录里的 packageSha256 与 ZIP 一致；
     以实际字节为准，避免目录元数据过期导致血缘对不上）。 */
  const sourceSha = sha256Hex(pkg.bytes);
  const cloned = (cloneAsRemix as unknown as (
    source: {manifest: Record<string, any>; design: Record<string, any>},
    key: string,
    options: {id: string; name?: string; now?: string; sourceSha?: string},
  ) => {manifest: Record<string, any>; design: Record<string, any>})(
    {manifest, design: rawDesign},
    sourceKey,
    {id, name: remixName, now, sourceSha},
  );
  const remixDesign: Record<string, any> = {
    ...cloned.design,
    origin: 'remix',
    remixOf: {faceKey: sourceKey, sourceSha, name: sourceName},
    replacedParts: [],
    sourceSha,
  };
  const remixManifest: Record<string, any> = {
    ...manifest,
    ...cloned.manifest,
    id,
    name: remixName,
  };
  const entries = files
    .filter(file => /\.(png|jpe?g|webp)$/i.test(file.name) && !/^preview\.png$/i.test(file.name))
    .map(file => ({path: file.name.replace(/^\/+/, ''), data: file.data}));

  const coverUri = await persistRemixCover(id, String(design.coverUrl || ''), map.get('preview.png'));
  if (coverUri) remixDesign.coverUri = coverUri;
  const prepared: MarketRemixPrepared = {
    id,
    name: remixName,
    targetId: resolvedTarget,
    sourceKey,
    manifest: remixManifest,
    design: remixDesign,
    entries,
    ...(coverUri ? {coverUri} : null),
  };

  /* 先把完整设计落一份到创作中心：即使随后在「用哪个编辑器改编」里点取消，
     这份表盘也已经下载好并能在创作中心看到（之后选简易会覆盖成同一 id 的简易稿）。 */
  onProgress?.(0.92, '正在保存到创作中心…');
  try {
    const project = createProject({
      entries: prepared.entries,
      design: prepared.design,
      manifest: prepared.manifest,
      name: prepared.name,
    });
    await saveProProject(prepared.id, project).catch(() => {});
  } catch {
    /* 工程落盘失败不拦草稿；选完整时还会再存一次 */
  }
  await saveDraft({
    id: prepared.id,
    name: prepared.name,
    targetId: resolvedTarget,
    updatedAt: now,
    design: prepared.design as unknown as EditorDesign,
    editorMode: 'advanced',
    ...(prepared.coverUri ? {coverUri: prepared.coverUri} : null),
  } as any).catch(() => {});
  onProgress?.(1, '改编稿已准备好');
  return prepared;
}

/** 用户选定编辑器后：把同一份改编稿保存成对应形态并进入编辑器（草稿已先入创作中心）。 */
export async function openMarketRemixInEditor(
  nav: Nav,
  prepared: MarketRemixPrepared,
  mode: RemixEditorMode,
): Promise<void> {
  const id = prepared.id;
  const now = new Date().toISOString();
  if (mode === 'full') {
    const project = createProject({
      entries: prepared.entries,
      design: prepared.design,
      manifest: prepared.manifest,
      name: prepared.name,
    });
    setPendingProProject(id, project);
    await saveProProject(id, project).catch(() => {});
    await saveDraft({
      id,
      name: prepared.name,
      targetId: prepared.targetId,
      updatedAt: now,
      design: prepared.design as unknown as EditorDesign,
      editorMode: 'advanced',
      ...(prepared.coverUri ? {coverUri: prepared.coverUri} : null),
    } as any).catch(() => {});
    mark(`nav:EditorPro:${id}`);
    nav.navigate('EditorPro', {designId: id, targetId: prepared.targetId, fromCreate: true});
    return;
  }

  const converted = editorDesignFromPackage(
    prepared.manifest,
    prepared.design,
    prepared.targetId,
    prepared.entries,
  );
  if (!converted.layers?.length) {
    throw new Error('这款表盘的元素没法在简易编辑器里还原，请改用完整编辑器');
  }
  const simple = await materializeDesignAssets(converted);
  simple.id = id;
  simple.name = prepared.name;
  simple.targetId = prepared.targetId;
  if (prepared.coverUri) simple.coverUri = prepared.coverUri;
  setPendingSimpleDesign(id, simple);
  await removeProProject(id).catch(() => {});
  await saveDraft({
    id,
    name: prepared.name,
    targetId: prepared.targetId,
    updatedAt: now,
    design: simple,
    editorMode: 'wizard',
    wizardStep: 'model',
  } as any).catch(() => {});
  mark(`nav:Wizard:${id}`);
  nav.navigate('Wizard', {designId: id, fromCreate: true, startStep: 'model'});
}

/**
 * 兼容入口（创作中心「外部链接」导入市场作品）：下载真实设计源包并按 Link 改编后
 * 直接进简易编辑器（详情页「改编」会走上面的 prepare + 编辑器选择）。
 */
export async function openMarketDesignAsDraft(nav: Nav, design: Design, targetId?: string): Promise<void> {
  const prepared = await prepareMarketDesignRemix(design, targetId);
  await openMarketRemixInEditor(nav, prepared, 'simple');
}
