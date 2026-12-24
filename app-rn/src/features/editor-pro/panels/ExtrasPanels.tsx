/**
 * ExtrasPanels.tsx — AOD / 模拟 / 发布 / 导入 / 装机 / 自动化
 *
 * 这些面板共用一条纪律：**能做的走真实链路，做不到的当场写原因**（不伪造成功）。
 * 具体：
 *   · AOD：同一份 design + `DesignModes` / `AodLimits`（上游唯一实现）；
 *   · 模拟：`EditorSimulation.SIMULATION_SCENES`（唯一场景表），只改 sample 不改模型；
 *   · 发布：编译走 EngineHost 的 `compilePackage`，上架走 `/api/editor/publish-bin`（带账号 Bearer）；
 *   · 导入：分享链接走 `/api/editor/import-share`（带账号 Bearer），本机 ZIP 需要引擎 build_package（BLOCKED）；
 *   · 装机：`ble/writeWatchface`（与设备页同一条协议）。
 */
import React, {useEffect, useMemo, useRef, useState} from 'react';
import {useSafeNavigation as useNavigation} from '../../../app/navigation/useSafeNavigation';
import {ScrollView, StyleSheet, View} from 'react-native';
import {colors, radius, space} from '../../../design/tokens';
import {Pressable} from '../../../ui/Pressable';
import {Text} from '../../../ui/Text';
import {Button} from '../../../ui/Button';
import {SectionTitle, TextField} from '../ui/controls';
import {SIMULATION_SCENES} from '../../../../../src/watchfaces/editor/EditorSimulation.mjs';
import {AOD_LIVE_VALUE_LIMIT, aodLiveValueCount} from '../../../../../src/watchfaces/editor/AodLimits.mjs';
import {publishRightsOf} from '../../../../../src/watchfaces/editor/PublishRights.mjs';
import {aodDiffers} from '../../../../../src/watchfaces/editor/DesignModes.mjs';
import {files} from '../../../data/local/files';
import {rememberPackage} from '../../../data/local/library';
import {enforceCacheLimit} from '../../../data/local/cachePolicy';
import {enqueuePublishFailure} from '../../../data/local/outboxRunner';
import {linkPublishedDraft} from '../../../data/local/publishedLinks';
import {beginDownloadProgress, endDownloadProgress, hideDownloadProgress, updateDownloadProgress} from '../../../data/local/downloadProgress';
import {kv} from '../../../data/local/kv';
import {AUTOMATION_DOMAINS, IMPLEMENTED_OPS, exportEntries, type EditorProject} from '../../../editor-core';
import {publishPackage} from '../../../data/remote/binPublish';
import {prepareDesignFonts} from '../../../data/local/fonts';
import {API_BASE} from '../../../data/remote/RemoteMarketRepository';
import {accountCall} from '../../../web/account/client';
import RNFS from 'react-native-fs';
import {encodeBase64} from '../../../data/local/base64';
import {bleSession} from '../../../ble/session';
import {openLoginPrompt} from '../../../app/loginPrompt';
import type {ProEditor} from '../useProEditor';
import {ConfigPanel} from './ConfigPanel';
import {PUBLISH_MODELS, DEFAULT_PUBLISH_MODEL, type PublishModel} from '../../../domain/publishModels';
import {PublishActions} from '../../publish/PublishActions';
import {ShareSheet} from '../../../components/ShareSheet';
import {compileFullProject} from '../../publish/compilePipeline';
import {renderDesignPreview} from '../../../engine/bridge';
import {sha256Hex} from '../../../engine/sha256';
import {buildRenderPayload} from '../renderPayload';

/** 导出文件到 App 沙盒（工程 ZIP / BIN）：路径回传给界面显示，失败如实抛出。 */
async function saveBlob(name: string, bytes: Uint8Array): Promise<string> {
  const dir = `${RNFS.DocumentDirectoryPath}/exports`;
  if (!(await RNFS.exists(dir))) await RNFS.mkdir(dir);
  const path = `${dir}/${name}`;
  await RNFS.writeFile(path, encodeBase64(bytes), 'base64');
  return path;
}

function Notice({text, tone = 'info'}: {text: string; tone?: 'info' | 'warn'}) {
  return (
    <View style={[styles.notice, tone === 'warn' && styles.noticeWarn]}>
      <Text variant="caption" color={tone === 'warn' ? 'warn' : 'muted'}>
        {text}
      </Text>
    </View>
  );
}

/* ---------------- AOD ---------------- */

export function AodPanel({editor}: {editor: ProEditor}) {
  const count = aodLiveValueCount(editor.project.design);
  const differs = aodDiffers(editor.project.design);
  return (
    <ScrollView contentContainerStyle={styles.content}>
      <SectionTitle title="常亮（AOD）" subtitle="独立位置/缩放/改色/移除；最多 4 个实时值 + 蓝牙/勿扰 + 数字秒" />
      <View style={styles.row}>
        <Button label={editor.aodMode ? '回到亮屏' : '切到常亮'} variant="secondary" onPress={() => editor.setAodMode(!editor.aodMode)} />
        <Button label="清空常亮覆盖" variant="ghost" onPress={() => editor.command('清空常亮覆盖', [{op: 'set_mode_overrides', mode: 'aod', overrides: null}])} />
      </View>
      <Notice text={`常亮实时值：${count} / ${AOD_LIVE_VALUE_LIMIT}${count > AOD_LIVE_VALUE_LIMIT ? '（已超限，发布前会被 FaceCheck 拦下）' : ''}`} />
      <Notice text={differs ? '当前 AOD 与亮屏不同（有独立版式）。' : '当前 AOD 跟随亮屏（没有独立覆盖）。'} />
      <SectionTitle title="AODconfig（模板包自带键）" subtitle="只改被点名的键，其余字节原样" />
      <ConfigPanel editor={editor} zone="canvas" />
      <View style={{height: 60}} />
    </ScrollView>
  );
}

/* ---------------- 模拟 ---------------- */

export function SimulatePanel({editor}: {editor: ProEditor}) {
  return (
    <ScrollView contentContainerStyle={styles.content}>
      <SectionTitle title="模拟" subtitle="场景表来自 EditorSimulation（唯一来源）：时间 / 电量 / 步数 / 心率" count={SIMULATION_SCENES.length} />
      <View style={styles.wrap}>
        {SIMULATION_SCENES.map((scene: Record<string, any>) => {
          const active = editor.sample.sceneId === scene.id;
          return (
            <Pressable
              key={scene.id}
              accessibilityRole="button"
              accessibilityState={{selected: active}}
              onPress={() => {
                editor.setSample({
                  at: String(scene.at ?? new Date().toISOString()),
                  values: (scene.values as Record<string, number>) ?? {},
                  sceneId: String(scene.id),
                });
                editor.say(`模拟：${scene.label}`);
              }}
              style={[styles.chip, active && styles.chipActive]}>
              <Text variant="caption" weight={active ? '700' : '500'} color={active ? 'accent' : 'text'}>
                {String(scene.label)}
              </Text>
              {scene.note ? (
                <Text variant="caption" color="muted2">
                  {String(scene.note)}
                </Text>
              ) : null}
            </Pressable>
          );
        })}
      </View>
      <Notice text="图表页/控件槽可点画布右下角「下一页」切页；模拟只改 sample.values，不改设计稿。" />
      <View style={{height: 60}} />
    </ScrollView>
  );
}

/* ---------------- 发布 ---------------- */

export function InstallPublishPanel({editor, onClose, resubmitWorkKey}: {editor: ProEditor; onClose?: () => void; resubmitWorkKey?: string}) {
  const nav = useNavigation<any>();
  const [busy, setBusy] = useState<'' | 'compile' | 'install' | 'publish'>('');
  const [message, setMessage] = useState('');
  /* FX-2660：关闭安装整屏/卸载面板时作废本轮编译安装 —— 旧任务不写回状态、不偷偷跳安装页。 */
  const runRef = useRef(0);
  const mountedRef = useRef(true);
  const busyRef = useRef(false);
  useEffect(() => {
    busyRef.current = Boolean(busy);
  }, [busy]);
  useEffect(() => () => {
    mountedRef.current = false;
    runRef.current += 1;
    if (busyRef.current) hideDownloadProgress();
  }, []);
  /** 当前已连接的手表（只用于提示和手动切换按钮，不再决定默认机型）。 */
  const connectedModel = useMemo(() => {
    const connected = bleSession.connected?.target?.id;
    return PUBLISH_MODELS.find(item => item.targetId === connected) ?? null;
  }, []);
  /* FX-2667：默认机型跟表盘自己的目标走（Link 口径），不跟连接状态/最高分辨率走。 */
  const initialModel = PUBLISH_MODELS.find(item => item.targetId === editor.targetId) ?? DEFAULT_PUBLISH_MODEL;
  const [compiledModel, setCompiledModel] = useState<PublishModel | null>(null);
  const [bins, setBins] = useState<{targetId: string; bytes: Uint8Array; magic: string; sha256: string}[]>([]);
  /* R4：发布附件是当前修订的 COROS 成品归档 ZIP；BIN 只用于安装。 */
  const [archiveZip, setArchiveZip] = useState<Uint8Array | null>(null);
  const [shareUrl, setShareUrl] = useState('');
  const [shareOpen, setShareOpen] = useState(false);
  const [capturedCover, setCapturedCover] = useState('');
  /* 封面永远取当前画布亮屏最新一帧；旧 coverUri 只作渲染失败时的兜底。 */
  const projectCover = String(capturedCover || (editor.project.design as Record<string, any> | undefined)?.coverUri || '');
  const ensureCover = async (): Promise<string> => {
    try {
      const fresh = await editor.renderCover();
      if (fresh) {
        setCapturedCover(fresh);
        await editor.save(true, {coverUri: fresh}).catch(() => false);
        return fresh;
      }
    } catch { /* 封面失败不拦安装 */ }
    if (projectCover) return projectCover;
    try {
      const payload = buildRenderPayload(editor.project as any, 800, 'bright', editor.sample);
      const out = await renderDesignPreview(payload);
      if (out.dataUrl) {
        setCapturedCover(out.dataUrl);
        return out.dataUrl;
      }
    } catch { /* 封面失败不拦安装 */ }
    return '';
  };
  const rights = useMemo(() => {
    try {
      return publishRightsOf(editor.project.design);
    } catch (error) {
      return {ok: false, reason: String((error as Error).message)};
    }
  }, [editor.project, editor.version]);

  const compile = async (model: PublishModel) => {
    const runId = ++runRef.current;
    const alive = () => runId === runRef.current && mountedRef.current;
    setBusy('compile');
    setMessage('正在准备…');
    try {
      const targetId = model.targetId;
      /* 字体库：编译前把用到的字体下载并注册进引擎（与网页 prepareDesignFonts 同一条）。 */
      const designForFonts = editor.project.design as any;
      const fontLayerOf = (component: any) => ({
        fontFamily: component?.style?.fontFamily,
        fontFile: component?.style?.fontFile,
        fontSource: component?.style?.fontSource,
        fontWeight: Number(component?.style?.fontWeight) || 400,
      });
      const fontFailures = await prepareDesignFonts({
        layers: [
          ...((designForFonts.components ?? []) as any[]).map(fontLayerOf),
          ...((designForFonts.modeOverrides?.aod?.components ?? []) as any[]).map(fontLayerOf),
          ...((designForFonts.aod?.components ?? []) as any[]).map(fontLayerOf),
        ],
      });
      if (!alive()) return null;
      const officialFrames = (editor as unknown as {officialFontFrames?: {dataUrl: string; w: number; h: number}[]}).officialFontFrames;
      const officialId = (editor as unknown as {officialFontId?: string}).officialFontId;
      const compiled: {targetId: string; bytes: Uint8Array; magic: string; sha256: string}[] = [];
      beginDownloadProgress('正在编译表盘…', null);
      /* 2026-12-15（站长：导入官方表盘/模板后表上布局全是乱的）：
         统一走 compileFullProject —— 与网页 getPublishPayload 同口径：
         ① 静态层用同一个 DesignRender 烘焙成目标屏/800 背景；
         ② 源包官方字模在引擎 WebView 里归一化并生成随包位图字库（RN 线程没有 document）；
         ③ 原始源包条目拼成底稿交给编译链，模板字体/图标/配置原文不再丢；
         ④ 打包前 normalizeDesignForPublish 清掉 targetId / coverUri 等非 R01 键。 */
      const result = await compileFullProject(
        editor.project as any,
        targetId,
        (ratio, stage) => {
          if (!alive()) return;
          if (stage) setMessage(stage);
          updateDownloadProgress(ratio == null ? null : ratio, stage || '正在编译表盘…');
        },
        {
          extraOfficialFont: officialId && officialFrames?.length ? {id: officialId, frames: officialFrames} : undefined,
          publishMeta: (editor.project.design as Record<string, any>).publishMeta ?? null,
          includeArchive: true,
        },
      );
      if (!alive()) return null;
      compiled.push({targetId, bytes: result.bytes, magic: result.magic, sha256: result.sha256});
      if (result.warnings?.length) setMessage(`编译提示：${result.warnings.slice(0, 2).join('；')}`);
      if (fontFailures.length) setMessage(`字体提示：${fontFailures.join('；')}（会回退内置字体）`);
      endDownloadProgress();
      setBins(compiled);
      setArchiveZip(result.archiveZip ?? null);
      setCompiledModel(model);
      editor.setBin({bytes: compiled[0].bytes, sha256: compiled[0].sha256, magic: compiled[0].magic, model: compiled[0].targetId});
      /* FX-2237r：编译成功就落一份「我的表盘」（本机草稿 + 工程），但**不上云**。 */
      await editor.save().catch(() => {});
      if (!alive()) return null;
      await ensureCover();
      if (!alive()) return null;
      setMessage(`编译完成：${compiled[0].magic} ${compiled[0].bytes.length}B`);
      return compiled;
    } catch (error) {
      if (alive()) {
        hideDownloadProgress();
        setMessage(`编译失败：${String((error as Error).message ?? error)}`);
      }
      return null;
    } finally {
      if (runId === runRef.current) setBusy('');
    }
  };

  const publish = async (model: PublishModel, meta: {name: string; description: string; author: string; coverDataUrl?: string}) => {
    setBusy('publish');
    setMessage('');
    try {
      if (rights.ok === false) throw new Error(String((rights as {message?: string}).message || '改编或导入的表盘只能自己用，不能投稿到社区。'));
      if (!bins.length || !archiveZip?.length) throw new Error('先编译成品归档');
      const result = await publishPackage({
        name: meta.name || editor.project.name,
        authorName: meta.author,
        description: meta.description,
        targetId: model.targetId,
        archiveZip,
        coverDataUrl: meta.coverDataUrl,
        ...(String(resubmitWorkKey || '').trim() ? {workKey: String(resubmitWorkKey || '').trim()} : null),
      });
      try {
        await linkPublishedDraft(result.key || result.id, String(editor.draftId || ''));
      } catch { /* 关联草稿失败不影响发布结果 */ }
      const url = `${API_BASE}/user#d=${encodeURIComponent(result.key || result.id)}`;
      setShareUrl(url);
      setMessage(`${result.updated ? '已更新投稿 · ' : ''}已提交：${result.key || result.id} · ${result.message}`);
    } catch (error) {
      const message = String((error as Error).message ?? error);
      setMessage(`发布失败：${message}`);
      /* 2026-12-15：断网/服务器抖动时入待上传队列；打开「离线内容」会自动重试。 */
      if (archiveZip?.length) {
        await editor.save().catch(() => {});
        await enqueuePublishFailure({
          draftId: String((editor as any).draftId || (editor.project as any)?.design?.id || ''),
          editorMode: 'advanced',
          name: meta.name || editor.project.name,
          author: meta.author,
          description: meta.description,
          targetId: model.targetId,
          ...(String(resubmitWorkKey || '').trim() ? {workKey: String(resubmitWorkKey || '').trim()} : null),
        }, message).catch(() => {});
      }
    } finally {
      setBusy('');
    }
  };

  const installWithBin = async (bin: {targetId: string; bytes: Uint8Array}) => {
    const runId = ++runRef.current;
    const alive = () => runId === runRef.current && mountedRef.current;
    setBusy('install');
    setMessage('正在准备安装包…');
    try {
      /* 2026-12-15：designId 必须用完整编辑器真正的 draftId（以前是随机 pro-xxx，
         导致草稿/槽位封面/已装标记对不上）；安装前再确保草稿与工程已落盘。 */
      await editor.save().catch(() => {});
      if (!alive()) return;
      const designId = String((editor as any).draftId || (editor.project as any)?.design?.id || (editor.project as any)?.id || `pro-${Date.now()}`);
      const coverUrl = await ensureCover();
      if (!alive()) return;
      await files.savePackage(designId, bin.bytes);
      await kv.set(`package:meta:${designId}`, {
        version: 'r16-v1',
        id: designId,
        key: designId,
        targetId: bin.targetId,
        sha256: sha256Hex(bin.bytes),
        byteLength: bin.bytes.length,
        sourceSha256: '',
        savedAt: new Date().toISOString(),
      });
      try { await kv.set(`package:target:${designId}`, bin.targetId); } catch { /* 目标机型缓存失败不拦安装 */ }
      if (!alive()) return;
      /* 2026-12-14：记下名字（离线中心会显示，而不是一串 id）。 */
      await rememberPackage({id: designId, name: editor.project?.name, targetId: bin.targetId, coverUrl}).catch(() => {});
      void enforceCacheLimit(undefined, {keepId: designId}).catch(() => {});
      if (!alive()) return;
      /* FX-2237ck：先关掉整屏发布页，再去装机页（否则 Modal 会盖在装机页上面）。 */
      onClose?.();
      /* 2026-12-18（站长）：导入/改编的别人的表盘不显示改名框，直接用原名。 */
      nav.navigate('Install', {designId, name: editor.project.name, coverUrl, allowRename: rights.ok !== false});
    } catch (error) {
      if (alive()) setMessage(`准备安装包失败：${String((error as Error).message ?? error)}`);
    } finally {
      if (runId === runRef.current) setBusy('');
    }
  };

  const installNow = async () => {
    const bin = bins[0];
    if (!bin) {
      setMessage('先编译 BIN');
      return;
    }
    await installWithBin(bin);
  };

  /** FX-2237cc：一个按钮 = 编译 + 安装（站长：「点发布就自动编译，不要先编译再发布」）。 */
  const compileAndInstall = async (model: PublishModel) => {
    const built = await compile(model);
    const bin = built?.[0];
    if (!bin) return;
    await installWithBin(bin);
  };

  return (
    <View style={{flex: 1}}>
      <PublishActions
        fill
        onClose={onClose}
        connectedModel={connectedModel}
        initialModel={initialModel}
        compiled={bins.length && compiledModel
          ? {
              label: '已编译',
              detail: bins.map(item => `${item.magic} ${item.bytes.length}B`).join(' · '),
            }
          : null}
        busy={busy}
        message={message}
        errorMessage={/失败|错误|先编译/.test(message) ? message : ''}
        canPublish={rights.ok !== false}
        onLogin={() => openLoginPrompt('上传到社区需要登录引力号')}
        onCompile={model => void compile(model)}
        onInstall={model => void compileAndInstall(model)}
        onPublish={(model, meta) => void publish(model, meta)}
        publishLabel={String(resubmitWorkKey || '').trim() ? '重新提交审核' : '上传到社区'}
        publishedUrl={shareUrl}
        onShare={url => {
          if (url) setShareUrl(url);
          setShareOpen(true);
        }}
        onOpenMyFaces={() => {
          onClose?.();
          setTimeout(() => nav.navigate('Drafts'), 260);
        }}
        defaultName={editor.project.name}
        coverUri={projectCover || undefined}
        publishMeta={(editor.project.design as Record<string, any>).publishMeta ?? {}}
        onPublishMetaChange={patch => editor.setPublishMeta(patch)}
      />
      <ShareSheet
        visible={shareOpen}
        onClose={() => setShareOpen(false)}
        title="分享表盘"
        subtitle={editor.project.name}
        shareTitle={editor.project.name}
        shareText={`${editor.project.name}\n${shareUrl}`}
        url={shareUrl}
        qrCaption="手机扫码查看表盘详情并选择机型安装"
      />
    </View>
  );
}

/* ---------------- 导入 ---------------- */

export function ImportPanel({editor}: {editor: ProEditor}) {
  const [link, setLink] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const importShare = async () => {
    setBusy(true);
    setMessage('');
    try {
      const res = await accountCall('POST', '/api/editor/import-share', {url: link.trim()}, 60000);
      if (res.status !== 200 || res.body?.ok !== true) throw new Error(String(res.body?.message ?? res.body?.code ?? '导入失败'));
      const design = res.body.design as Record<string, any> | undefined;
      if (!design) throw new Error('服务端没有返回 design');
      await editor.importPackage({name: String(res.body.name ?? '导入的表盘'), design});
      setMessage('已导入分享链接');
    } catch (error) {
      setMessage(`导入失败：${String((error as Error).message ?? error)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <SectionTitle title="导入" subtitle="分享链接 / .corosface / ZIP / DAT / BIN" />
      <TextField value={link} placeholder="粘贴作品分享链接" onCommit={setLink} />
      <View style={styles.row}>
        <Button label="导入分享链接" onPress={importShare} loading={busy} disabled={!link.trim()} />
      </View>
      <Notice
        tone="warn"
        text="本机 ZIP/DAT/BIN 直接导入：Hermes 没有 zlib，引擎舱也没有 build/parse COROS 包的 op（现有只有 parsePackage=设计包）。见 docs/APP-EDITOR-BLOCKERS.md B-W14-01；当前请用分享链接或网页端导入。"
      />
      <Notice text="导入后：键全部原样保留（configText passthrough）；不改任何东西导出 = 原包字节一致（已由 test/fx2310 钉住）。" />
      {message ? <Notice text={message} /> : null}
      <View style={{height: 60}} />
    </ScrollView>
  );
}

/* ---------------- 自动化 ---------------- */

export function AutomationPanel({editor}: {editor: ProEditor}) {
  const [output, setOutput] = useState('');
  const run = (label: string, fn: () => unknown) => {
    try {
      const result = fn();
      setOutput(`${label}\n${JSON.stringify(result, null, 2).slice(0, 4000)}`);
    } catch (error) {
      setOutput(`${label}\n${String((error as Error).message ?? error)}`);
    }
  };
  return (
    <ScrollView contentContainerStyle={styles.content}>
      <SectionTitle title="自动化" subtitle="get_document / apply_commands / undo / render_preview / validate / save" />
      <View style={styles.row}>
        <Button label="get_document" variant="secondary" onPress={() => run('get_document', () => ({name: editor.project.name, design: editor.project.design}))} />
        <Button label="validate" variant="secondary" onPress={() => run('validate', () => editor.validation)} />
        <Button label="undo" variant="ghost" onPress={() => run('undo', () => editor.host.undo())} />
      </View>
      <SectionTitle title="可用域" count={AUTOMATION_DOMAINS.length} />
      {AUTOMATION_DOMAINS.map(domain => (
        <View key={domain.id} style={styles.domainRow}>
          <Text variant="caption" weight="700">
            {domain.title}
          </Text>
          <Text variant="caption" color="muted2">
            {domain.summary}
          </Text>
        </View>
      ))}
      <SectionTitle title="已实现命令" count={IMPLEMENTED_OPS.length} />
      <Text variant="caption" color="muted">
        {IMPLEMENTED_OPS.join(' · ')}
      </Text>
      <Notice tone="warn" text="HTTP / MCP 入口（127.0.0.1 + bearer）在手机 App 里没有服务进程 ⇒ BLOCKED B-W17-01；应用内只做同一套命令总线。" />
      {output ? <Notice text={output} /> : null}
      <View style={{height: 60}} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: {paddingHorizontal: space.l},
  sectionLabel: {paddingTop: 8},
  row: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingVertical: space.s},
  wrap: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingVertical: space.s},
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.sand,
    maxWidth: '100%',
  },
  chipActive: {backgroundColor: colors.accentPill},
  modelCurrent: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.m,
    paddingVertical: 10,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    marginVertical: 6,
  },
  modelList: {paddingVertical: 4},
  modelGroup: {paddingTop: 6},
  modelFamily: {paddingBottom: 4},
  modelWrap: {flexDirection: 'row', flexWrap: 'wrap', gap: 6},
  modelChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.sand,
  },
  modelChipOn: {backgroundColor: colors.accentPill},
  notice: {padding: space.s, borderRadius: radius.md, backgroundColor: colors.panel2, marginVertical: 4},
  noticeWarn: {backgroundColor: colors.accentSoft},
  domainRow: {paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line},
});

export type {EditorProject};
