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
import React, {useMemo, useState} from 'react';
import {useNavigation} from '@react-navigation/native';
import {ScrollView, Share, StyleSheet, View} from 'react-native';
import {colors, radius, space} from '../../../design/tokens';
import {Pressable} from '../../../ui/Pressable';
import {Text} from '../../../ui/Text';
import {Button} from '../../../ui/Button';
import {SectionTitle, TextField} from '../ui/controls';
import {SIMULATION_SCENES} from '../../../../../src/watchfaces/editor/EditorSimulation.mjs';
import {AOD_LIVE_VALUE_LIMIT, aodLiveValueCount} from '../../../../../src/watchfaces/editor/AodLimits.mjs';
import {publishRightsOf} from '../../../../../src/watchfaces/editor/PublishRights.mjs';
import {aodDiffers} from '../../../../../src/watchfaces/editor/DesignModes.mjs';
import {withFontIds, renderDesignFontAssets} from '../../../../../src/watchfaces/editor/DesignFontExport.mjs';
import {renderDesignPreview, compilePackage as compilePackageWithBake} from '../../../engine/bridge';
import {buildRenderPayload} from '../renderPayload';
import {decodeBase64} from '../../../data/local/base64';
import {files} from '../../../data/local/files';
import {beginDownloadProgress, endDownloadProgress, hideDownloadProgress, updateDownloadProgress} from '../../../data/local/downloadProgress';
import {kv} from '../../../data/local/kv';
import {normalizeOfficialFont} from '../../../engine/bridge';
import {AUTOMATION_DOMAINS, IMPLEMENTED_OPS, exportEntries, type EditorProject} from '../../../editor-core';
import {compilePackage} from '../../../engine/bridge';
import {publishBin} from '../../../data/remote/binPublish';
import {buildPublishZip} from '../projectPackage';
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

/* FX-2223：编译链里「静态层」的定义（text/image/shape），只在烘焙时保留这些，
   动态数值交给固件画，避免把时间/步数冻进背景。 */
function staticOnlyDesign(design: Record<string, any>): Record<string, any> {
  const STATIC = new Set(['text', 'image', 'shape']);
  const components = (design.components ?? []).filter((component: any) =>
    component && component.visible !== false && STATIC.has(String(component.type)));
  return {...design, components};
}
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

export function InstallPublishPanel({editor, onClose}: {editor: ProEditor; onClose?: () => void}) {
  const nav = useNavigation<any>();
  const [busy, setBusy] = useState<'' | 'compile' | 'install' | 'publish'>('');
  const [message, setMessage] = useState('');
  /** FX-2237v：编辑阶段不选机型；点发布/安装时才选，编译按所选机型的分辨率组。 */
  const initialModel = useMemo(() => {
    const connected = bleSession.connected?.target?.id;
    return PUBLISH_MODELS.find(item => item.targetId === connected) ?? DEFAULT_PUBLISH_MODEL;
  }, []);
  const [compiledModel, setCompiledModel] = useState<PublishModel | null>(null);
  const [bins, setBins] = useState<{targetId: string; bytes: Uint8Array; magic: string; sha256: string}[]>([]);
  const [shareUrl, setShareUrl] = useState('');
  const rights = useMemo(() => {
    try {
      return publishRightsOf(editor.project.design);
    } catch (error) {
      return {ok: false, reason: String((error as Error).message)};
    }
  }, [editor.project, editor.version]);

  const compile = async (model: PublishModel) => {
    setBusy('compile');
    setMessage('');
    try {
      const targetId = model.targetId;
      const targetScreen = model.resolution;
      /* 字体库：编译前把用到的字体下载并注册进引擎（与网页 prepareDesignFonts 同一条）。 */
      const fontFailures = await prepareDesignFonts({
        layers: (editor.project.design.components ?? []).map((component: any) => ({
          fontFamily: component.style?.fontFamily,
          fontFile: component.style?.fontFile,
          fontWeight: Number(component.style?.fontWeight) || 400,
        })),
      });
      /* FX-2169：官方字模也要进包 —— 组件 style.officialFont 与选中的帧对应，
         这里用同一个 DesignFontExport 生成 assets/fonts/<fontId>/，否则编译会回退模板字体。 */
      const officialFrames = (editor as unknown as {officialFontFrames?: {dataUrl: string; w: number; h: number}[]}).officialFontFrames;
      const officialId = (editor as unknown as {officialFontId?: string}).officialFontId;
      let fonts: {id: string; frames: {name: string; bytes: Uint8Array}[]}[] = [];
      if (officialFrames?.length && officialId) {
        const byComponent = new Map<string, {dataUrls: string[]; w: number; h: number; kind: string}>();
        for (const component of (editor.project.design as Record<string, any>).components ?? []) {
          if (String(component?.style?.officialFont?.id || '') !== officialId) continue;
          const fontSize = Number(component?.style?.fontSize) || 40;
          /* FX-2222：fontSize 是 **800 母版 px**（design 里存的就是母版），目标高度 = fontSize × 目标屏 / 800。
             以前除以 466 ⇒ 字模比布局大约 1.7 倍：表上字形过大、盒子错位。与网页 ensureOfficialFonts({heightScale: screen/800}) 同一条。 */
          const height = Math.max(8, Math.round((fontSize * targetScreen) / 800));
          /* 官方帧原尺寸各不相同：按组件字号归一化到目标高度，再交给 DesignFontExport。 */
          const norm = await normalizeOfficialFont(officialFrames.map(frame => frame.dataUrl), height);
          byComponent.set(String(component.id), {
            dataUrls: norm.dataUrls,
            w: norm.w,
            h: norm.h,
            kind: String(component?.style?.officialFont?.kind || 'digits'),
          });
        }
        if (byComponent.size) {
          const rendered = renderDesignFontAssets(withFontIds(editor.project.design as Record<string, any>), {
            screen: targetScreen,
            officialFonts: byComponent,
          });
          const toBytes = (url: string) => {
            const comma = String(url).indexOf(',');
            return decodeBase64(comma >= 0 ? String(url).slice(comma + 1) : String(url));
          };
          fonts = (rendered.fonts || []).map((font: any) => ({
            id: String(font.id),
            frames: (font.frames || []).map((frame: any) => ({name: String(frame.name), bytes: toBytes(String(frame.dataUrl))})),
          }));
        }
      }

      const compiled: {targetId: string; bytes: Uint8Array; magic: string; sha256: string}[] = [];
      beginDownloadProgress('正在打包表盘…', null);
      /* 每个机型各打一份设计包（manifest.model 必须与机型一致）。 */
      /* FX-2222：与网页同一条 —— 发布前先 withFontIds，把 fontId 写进组件；
         否则包里带了字模，编译也找不到它（会退回模板字体）。 */
      const publishProject = {
        ...editor.project,
        design: withFontIds(editor.project.design as Record<string, any>, {fallbackToCustom: true}),
      };
      const packaged = await buildPublishZip(publishProject, {targetId, name: editor.project.name, author: '', fonts});
      if (!packaged.ok || !packaged.zip) {
        throw new Error(packaged.message || '打包失败');
      }
      /* FX-2223（站长 2026-12-12「必须和 Link 一致」）：静态层不再让编译链凭空重画，
         而是用**同一个引擎渲染器**烘出目标分辨率 + 800 两张背景，交给编译链 ——
         混排设计（静态文字/图片 + 动态数值）因此不会错位，字体也与预览同源。 */
      const staticDesign = staticOnlyDesign(editor.project.design);
      const bakeProject = {...editor.project, design: staticDesign};
      const [bgTarget, bg800] = await Promise.all([
        renderDesignPreview(buildRenderPayload(bakeProject, targetScreen)),
        renderDesignPreview(buildRenderPayload({...bakeProject}, 800)),
      ]);
      const bake = {
        backgroundPngBase64: String(bgTarget.dataUrl.split(',')[1] || ''),
        background800PngBase64: String(bg800.dataUrl.split(',')[1] || ''),
      };
      const result = await compilePackageWithBake(
        packaged.zip,
        targetId,
        (ratio, stage) => updateDownloadProgress(ratio ?? 0, stage || '正在打包表盘…'),
        bake,
        (editor.project.design as Record<string, any>).publishMeta ?? null,
      );
      compiled.push({targetId, bytes: result.bytes, magic: result.magic, sha256: result.sha256});
      /* FX-2222：动态数值由手表固件画，**只能用字模帧**；没有字模就会用固件字体，
         与预览（真实字体）不完全一致。这里如实提醒，不假装一致。 */
      const dynamicTypes = new Set(['time', 'number', 'date', 'battery', 'heartRate']);
      const missingGlyph = (editor.project.design.components ?? []).filter((component: any) =>
        component && component.visible !== false && dynamicTypes.has(String(component.type))
        && !String(component?.style?.officialFont?.id || '').trim());
      if (missingGlyph.length) {
        setMessage(`提示：${missingGlyph.length} 个动态数值没有官方字模，表上会用固件字体（字形与预览可能不同）。`);
      }
      if (fontFailures.length) setMessage(`字体提示：${fontFailures.join('；')}（会回退内置字体）`);
      endDownloadProgress();
      setBins(compiled);
      setCompiledModel(model);
      editor.setBin({bytes: compiled[0].bytes, sha256: compiled[0].sha256, magic: compiled[0].magic, model: compiled[0].targetId});
      /* FX-2237r：编译成功就落一份「我的表盘」（本机草稿 + 工程），但**不上云**。 */
      await editor.save().catch(() => {});
      setMessage(`编译完成：${model.label}（${targetId}）${compiled[0].magic} ${compiled[0].bytes.length}B`);
      return compiled;
    } catch (error) {
      hideDownloadProgress();
      setMessage(`编译失败：${String((error as Error).message ?? error)}`);
      return null;
    } finally {
      setBusy('');
    }
  };

  const publish = async (model: PublishModel, meta: {name: string; description: string; author: string; coverDataUrl?: string}) => {
    setBusy('publish');
    setMessage('');
    try {
      if (!bins.length) throw new Error('先编译 BIN');
      const result = await publishBin({
        name: meta.name || editor.project.name,
        authorName: meta.author,
        description: meta.description,
        targetId: model.targetId,
        coverDataUrl: meta.coverDataUrl,
        bins: bins.map(item => ({targetId: item.targetId, bytes: item.bytes})),
      });
      const url = `${API_BASE}/user#d=${encodeURIComponent(result.key || result.id)}`;
      setShareUrl(url);
      setMessage(`已提交：${result.key || result.id} · ${result.message}`);
    } catch (error) {
      setMessage(`发布失败：${String((error as Error).message ?? error)}`);
    } finally {
      setBusy('');
    }
  };

  const installWithBin = async (bin: {targetId: string; bytes: Uint8Array}) => {
    setBusy('install');
    setMessage('');
    try {
      const designId = String((editor.project as any)?.design?.id || (editor.project as any)?.id || `pro-${Date.now()}`);
      await files.savePackage(designId, bin.bytes);
      try { await kv.set(`package:target:${designId}`, bin.targetId); } catch { /* 目标机型缓存失败不拦安装 */ }
      /* FX-2237ck：先关掉整屏发布页，再去装机页（否则 Modal 会盖在装机页上面）。 */
      onClose?.();
      nav.navigate('Install', {designId, name: editor.project.name});
    } catch (error) {
      setMessage(`准备安装包失败：${String((error as Error).message ?? error)}`);
    } finally {
      setBusy('');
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
      {rights.ok === false ? (
        <View style={styles.row}>
          <Notice tone="warn" text={`发布权属：${rights.reason ?? '不可发布'}`} />
        </View>
      ) : null}
      <PublishActions
        fill
        onClose={onClose}
        connectedModel={initialModel}
        initialModel={initialModel}
        compiled={bins.length && compiledModel
          ? {
              label: `已为 ${compiledModel.label}（${compiledModel.resolution}px）编译`,
              detail: bins.map(item => `${item.magic} ${item.bytes.length}B`).join(' · '),
            }
          : null}
        busy={busy}
        message={message}
        canPublish={rights.ok !== false}
        onLogin={() => openLoginPrompt('上传到社区需要登录引力号')}
        onCompile={model => void compile(model)}
        onInstall={model => void compileAndInstall(model)}
        onPublish={(model, meta) => void publish(model, meta)}
        onShare={url => void Share.share({message: url, url})}
        defaultName={editor.project.name}
        publishMeta={(editor.project.design as Record<string, any>).publishMeta ?? {}}
        onPublishMetaChange={patch => editor.setPublishMeta(patch)}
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
