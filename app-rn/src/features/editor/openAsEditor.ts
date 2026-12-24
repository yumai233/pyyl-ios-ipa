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
import {removeProProject} from '../../data/local/proProject';
import {saveSourceSnapshot, sourceSnapshotEntryFileUri} from '../../data/local/sourceSnapshot';
import {setPendingProProject} from '../../data/local/pendingProProject';
import {setPendingSimpleDesign} from '../../data/local/pendingSimpleDesign';
import {materializeDesignAssets} from '../../data/local/materialize';
import {fetchWatchfaceArchive} from '../../data/local/watchfaceArchiveSource';
import {encodeBase64, decodeBase64} from '../../data/local/base64';
import {editorDesignFromPackage, importWatchfaceArchive} from '../../engine/bridge';
import {sha256Hex} from '../../engine/sha256';
import {createProject} from '../../editor-core';
import {decodeUtf8} from '../../editor-core/bytes.mjs';
import {cloneAsRemix} from '../../../../src/watchfaces/editor/RemixModel.mjs';
import {targetById} from '../../ble/models';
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
  entries: {path: string; data: Uint8Array; method?: number; crc32?: number}[];
  coverUri?: string;
};

/** 完整设计（内核 components、没有简易层）→ 只能进完整编辑器。 */
export function isFullDesign(design: unknown): boolean {
  const d = design as {components?: unknown; layers?: unknown} | null | undefined;
  return Array.isArray(d?.components) && !Array.isArray(d?.layers);
}

/** 继续编辑一份草稿：默认一律进简易编辑器（完整设计稿由 Wizard 载入时按源包快照转成简易稿）；
 *  只有创作中心/详情页的开发者模式入口才会显式直达完整编辑器。 */
export function openDraftInEditor(
  nav: Nav,
  id: string,
  _design: unknown,
  fromCreate = true,
  extra?: {resubmitWorkKey?: string},
): void {
  const resubmitWorkKey = String(extra?.resubmitWorkKey || '').trim();
  mark(`nav:Wizard:${id}`);
  nav.navigate('Wizard', {designId: id, fromCreate, ...(resubmitWorkKey ? {resubmitWorkKey} : null)});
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

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const s = String(dataUrl || '');
  const comma = s.indexOf(',');
  if (comma < 0) return new Uint8Array(0);
  try {
    return decodeBase64(s.slice(comma + 1));
  } catch {
    return new Uint8Array(0);
  }
}

/** R4（INK-031247）：把官方归档导入结果（sourceFiles + sourceConfig + AOD背景）整理成源包快照条目。 */
function entriesFromImportedArchive(imported: {
  design: Record<string, any>;
  sourceFiles: any[];
  aodBackground?: {dataUrl?: string} | null;
}, dir: string): {path: string; data: Uint8Array}[] {
  const entries: {path: string; data: Uint8Array}[] = [];
  const seen = new Set<string>();
  const add = (p: string, data: Uint8Array | undefined) => {
    const path = String(p || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!path || !data?.length || seen.has(path)) return;
    seen.add(path);
    entries.push({path, data});
  };
  for (const file of Array.isArray(imported.sourceFiles) ? imported.sourceFiles : []) {
    const rel = String(file?.name || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!rel) continue;
    const bytes = dataUrlToBytes(String(file?.dataUrl || ''));
    add(rel.startsWith(`${dir}/`) ? rel : `${dir}/${rel}`, bytes);
  }
  const cfg = imported.design?.importMeta?.sourceConfig || {};
  const enc = new TextEncoder();
  if (cfg.text) add(`${dir}/config.txt`, enc.encode(String(cfg.text)));
  if (cfg.aodText) add(`${dir}/AODconfig.txt`, enc.encode(String(cfg.aodText)));
  const aodBgDataUrl = String(imported.aodBackground?.dataUrl || '');
  if (aodBgDataUrl) {
    const bgBytes = dataUrlToBytes(aodBgDataUrl);
    add('assets/images/aod_bg_import.png', bgBytes);
    add(`${dir}/AODbg.png`, bgBytes);
    const ref = /\[background_icon\]\s*=\s*([^\r\n]+)/.exec(String(cfg.aodText || ''));
    const rel = ref ? String(ref[1]).trim().replace(/\\/g, '/').replace(/^\/+/, '') : '';
    if (rel && !rel.startsWith('AODbg.png')) add(`${dir}/${rel}`, bgBytes);
  }
  return entries;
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
  /* FX-2683：走共享取包入口 —— 与「安装」合并同一份在途下载 + 60 秒短缓存，
     不再两边各发一个请求。 */
/* R4（INK-031247）：改编下载的就是市场唯一成品归档 ZIP（与安装共用同一在途请求/缓存/入口）；
     按官方归档导入逻辑恢复可编辑设计稿，不再读取 design.json/manifest.json 设计源包。 */
  const downloadOnce = () => fetchWatchfaceArchive(sourceKey, {
    expectedSha256: design.packageSha256,
    onProgress: ratio => {
      if (ratio == null) return;
      onProgress?.(ratio * 0.78, '正在下载表盘…');
    },
  });
  let pkg = await downloadOnce();
  if (!pkg.ok && (pkg.status === 0 || pkg.status >= 500)) {
    await new Promise(resolve => setTimeout(resolve, 500));
    onProgress?.(0, '正在下载表盘…');
    pkg = await downloadOnce();
  }
  if (!pkg.ok || !pkg.bytes?.length) {
    throw new Error(
      pkg.status === 404
        ? '这款表盘暂时没有可改编的成品归档（可能还没上架，或来自旧的源稿投稿）'
        : `下载表盘失败（${pkg.error || pkg.status || '网络错误'}）`,
    );
  }

  onProgress?.(0.8, '正在解析表盘…');
  const imported = await importWatchfaceArchive(pkg.bytes, String(design.name || '表盘'));
  const rawImported = imported.design;
  if (!Array.isArray(rawImported.components)) {
    throw new Error('下载到的成品归档里没有可恢复的设计数据');
  }
  const targetSize = targetById(resolvedTarget)?.width || 390;
  const sourceDir = String(rawImported.importMeta?.sourceDir || imported.meta?.sourceDir || `watchface_${targetSize}x${targetSize}`);
  /* 与官方归档导入同口径：补字体 sourceDir（语言/槽位字模按目录恢复），AOD 未提到的组件补隐藏覆盖。 */
  const designWithFonts = (() => {
    const dirs = new Map<string, string>(
      (Array.isArray(imported.fonts) ? imported.fonts : [])
        .map((f: any) => [String(f?.id || ''), String(f?.sourceDir || '')] as [string, string])
        .filter(([fid, dir]) => Boolean(fid && dir)),
    );
    if (!dirs.size) return rawImported;
    const out = JSON.parse(JSON.stringify(rawImported)) as Record<string, any>;
    const fill = (entry: any) => {
      if (!entry || typeof entry !== 'object') return;
      const dir = dirs.get(String(entry.id || ''));
      if (dir && !entry.sourceDir) entry.sourceDir = dir;
    };
    const visit = (c: any) => {
      const st = c?.style;
      if (!st || typeof st !== 'object') return;
      fill(st.officialFont);
      fill(st.aodFont);
      if (st.slotFonts && typeof st.slotFonts === 'object') Object.values(st.slotFonts).forEach(fill);
      if (st.langFonts && typeof st.langFonts === 'object') {
        for (const byLang of Object.values(st.langFonts)) {
          if (!byLang || typeof byLang !== 'object') continue;
          if ((byLang as any).id) fill(byLang);
          else Object.values(byLang as Record<string, any>).forEach(fill);
        }
      }
    };
    (out.components || []).forEach(visit);
    (out.modeOverrides?.aod?.components || []).forEach(visit);
    if (Array.isArray(out.modeOverrides?.aod?.components) && Array.isArray(out.components)) {
      const covered = new Set(out.modeOverrides.aod.components.map((c: any) => c?.id).filter(Boolean));
      for (const comp of out.components) {
        if (!comp?.id || covered.has(comp.id)) continue;
        covered.add(comp.id);
        out.modeOverrides.aod.components.push({id: comp.id, visible: false, opacity: 0, box: {...(comp.box || {})}});
      }
    }
    return out;
  })();
  const bgDataUrl = String(imported.background?.dataUrl || '');
  const withBackground: Record<string, any> = bgDataUrl
    ? {...designWithFonts, targetId: resolvedTarget, background: {...(designWithFonts.background ?? {}), dataUri: bgDataUrl}}
    : {...designWithFonts, targetId: resolvedTarget};
  const aodBgDataUrl = String(imported.aodBackground?.dataUrl || '');
  const withAod: Record<string, any> = (() => {
    const aodBg = withBackground?.modeOverrides?.aod?.background;
    if (aodBgDataUrl || !aodBg || !aodBg.imageId) return withBackground;
    return {
      ...withBackground,
      modeOverrides: {
        ...(withBackground.modeOverrides ?? {}),
        aod: {
          ...(withBackground.modeOverrides?.aod ?? {}),
          background: {...aodBg, imageId: null},
        },
      },
    };
  })();
  const rawDesign: Record<string, any> = withAod;
  const manifest: Record<string, any> = {name: String(design.name || rawDesign.name || '表盘'), id: ''};

  onProgress?.(0.86, '正在生成改编稿…');
  const sourceName = String(design.name || rawDesign.name || '表盘').trim() || '表盘';
  const remixName = `${sourceName} 改编版`.slice(0, 80);
  const id = `remix-${Date.now().toString(36)}`;
  const now = new Date().toISOString();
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
  const entries = entriesFromImportedArchive({design: rawDesign, sourceFiles: imported.sourceFiles, aodBackground: imported.aodBackground}, sourceDir);

  const coverUri = await persistRemixCover(id, String(design.coverUrl || ''), undefined);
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
  /* 先验证并原子保存共用源包快照（origin=remix）；失败显错，旧草稿/旧快照保持不变。
     FX-2659（跟 Link 一致）：源包只在磁盘存这一份（快照），不再在改编阶段把 300+ 条目
     再编码一遍写进完整工程（pyyl-projects）—— 完整编辑器打开时会用内存工程，冷启动
     回退时用 draft + 这份快照重建工程，效果相同但进入编辑器前不再卡一大段。 */
  await saveSourceSnapshot(prepared.id, {
    kind: 'coros-archive',
    manifest: remixManifest,
    design: remixDesign,
    entries: prepared.entries,
  }, {origin: 'remix'});
  /* FX-2661：saveDraft 内部串行写索引 + 重试；正文在盘上但索引丢失时 listDrafts 会对账补回。
     这一步 await 完才弹「已放进创作中心」，取消选择也不会丢这份草稿。 */
  await saveDraft({
    id: prepared.id,
    name: prepared.name,
    targetId: resolvedTarget,
    origin: 'remix',
    updatedAt: now,
    design: prepared.design as unknown as EditorDesign,
    editorMode: 'advanced',
    ...(prepared.coverUri ? {coverUri: prepared.coverUri} : null),
  } as any);
  mark(`remix:draft:saved:${prepared.id}`);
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
    /* FX-2661：先落「轻草稿」再导航（只写几十 KB 的设计 JSON，仍不等全量写 proProject）——
       保证进入编辑器那一刻，创作中心的草稿列表里已经有这一份；即使内存交接丢了，
       EditorPro 也能按 designId 从草稿 + 源包快照直接重建工程。 */
    try {
      await saveDraft({
        id,
        name: prepared.name,
        targetId: prepared.targetId,
        origin: 'remix',
        updatedAt: now,
        design: prepared.design as unknown as EditorDesign,
        editorMode: 'advanced',
        ...(prepared.coverUri ? {coverUri: prepared.coverUri} : null),
      } as any);
      mark(`remix:draft:saved:${id}`);
    } catch {
      /* 改编阶段已落过一份草稿（在创作中心）；编辑器打开后的自动保存/离开补存会再写一次 */
    }
    mark(`nav:EditorPro:${id}`);
    /* FX-2659：不再在进入前把全部条目 base64 再写一遍 pyyl-projects（首帧卡顿的来源之一）。 */
    nav.navigate('EditorPro', {designId: id, targetId: prepared.targetId, fromCreate: true});
    return;
  }

  /* FX-2659（跟 Link 一致）：简易稿直接引用源包快照里的原始素材文件（entry-<i>.bin），
     不再把 300+ 张图重新 base64 塞进 design 再逐张写成 pyyl-assets；只有背景图等需要
     被 RN Image 直接显示的小部分继续物化成 .png（materializeDesignAssets 只处理剩余 data:image）。 */
  const entryUriByEntry = new Map<object, string>();
  prepared.entries.forEach((entry, index) => {
    const name = String((entry as any).path || (entry as any).name || '').replace(/\\/g, '/');
    if (/\.png$/i.test(name)) entryUriByEntry.set(entry as unknown as object, sourceSnapshotEntryFileUri(id, index));
  });
  const converted = editorDesignFromPackage(
    prepared.manifest,
    prepared.design,
    prepared.targetId,
    prepared.entries,
    {entryUri: (entry: unknown) => entryUriByEntry.get(entry as object) || ''},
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
  /* FX-2661：先落盘简易稿再导航（设计已物化成文件、JSON 只有几十 KB）。这样创作中心
     立刻显示「简易编辑器」那份，Wizard 也能在内存交接丢失时用 getDraft(id) 回读。 */
  try {
    await saveDraft({
      id,
      name: prepared.name,
      targetId: prepared.targetId,
      origin: 'remix',
      updatedAt: now,
      design: simple,
      editorMode: 'wizard',
      wizardStep: 'model',
    } as any);
    mark(`remix:draft:saved:${id}`);
  } catch {
    /* 改编阶段已落过一份草稿（在创作中心）；Wizard 载入 pending / 自动保存会再写 */
  }
  mark(`nav:Wizard:${id}`);
  nav.navigate('Wizard', {designId: id, fromCreate: true, startStep: 'model'});
  /* 清旧完整工程不拦打开（简易稿已落盘；旧 proProject 留着也不影响简易稿）。 */
  void removeProProject(id).catch(() => {});
}

/**
 * 兼容入口（创作中心「外部链接」导入市场作品）：下载真实设计源包并按 Link 改编后
 * 直接进简易编辑器（详情页「改编」会走上面的 prepare + 编辑器选择）。
 */
export async function openMarketDesignAsDraft(nav: Nav, design: Design, targetId?: string): Promise<void> {
  const prepared = await prepareMarketDesignRemix(design, targetId);
  try {
    await openMarketRemixInEditor(nav, prepared, 'simple');
  } catch {
    /* FX-2661：简易还原不了就自动改走完整编辑器（与详情页「改编」同一口径），不再只弹错停在原地。 */
    await openMarketRemixInEditor(nav, prepared, 'full');
  }
}
