import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {ScrollView, StyleSheet, TextInput, View, useWindowDimensions, Image, Modal} from 'react-native';
import {captureRef} from 'react-native-view-shot';
import {launchImageLibrary} from 'react-native-image-picker';
import {pick, keepLocalCopy, isErrorWithCode, errorCodes} from '@react-native-documents/picker';
import RNFS from 'react-native-fs';
import Animated, {runOnJS, useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import {Gesture, GestureDetector} from 'react-native-gesture-handler';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useNavigation, useRoute, type RouteProp} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, space} from '../../design/tokens';
import {dur, easing, motionMs} from '../../design/motion';
import type {EditorDesign, Layer, LayerKind} from '../../domain/types';
import {WATCH_TARGETS} from '../../domain/fixtures';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Button} from '../../ui/Button';
import {Icon} from '../../ui/Icon';
import {Chip} from '../../ui/Chip';
import {Sheet} from '../../ui/Sheet';
import {Divider} from '../../ui/Divider';
import {Slider} from '../../ui/Slider';
import {useToast} from '../../ui/Toast';
import {useDataSource} from '../../app/providers/DataSourceProvider';
import {useAccount} from '../../app/providers/AccountProvider';
import {accountCall} from '../../web/account/client';
import {getDraft, saveDraft} from '../../data/local/drafts';
import {createProject} from '../../editor-core';
import {saveProProject} from '../../data/local/proProject';
import {files} from '../../data/local/files';
import {publishDesign} from '../../data/remote/designPublish';
import {buildPackageFromEditor} from '../../data/remote/publishFromEditor';
import {useStaticArtwork} from '../../components/StaticArtworkCapture';
import {kv} from '../../data/local/kv';
import {downloadBytesWithProgress} from '../../data/local/downloadBytes';
import {beginDownloadProgress, endDownloadProgress, hideDownloadProgress, updateDownloadProgress} from '../../data/local/downloadProgress';
import {listFonts, prefetchFont, prepareDesignFonts, previewFontFamily, type FontEntry} from '../../data/local/fonts';
import {encodeBase64} from '../../data/local/base64';
import {compile, designIdForListing, validationErrors, parseDesignPackage, editorDesignFromPackage, normalizeOfficialFont} from '../../engine/bridge';
import {EditorCanvas} from './canvas/EditorCanvas';
import {WatchCanvas} from './canvas/WatchCanvas';
import {StyleControls} from './panels/StyleControls';
import {createBlankDesign, makeLayer, placeLayer, targetById, WALLPAPER_COLORS} from './wizard/createDesign';
import {clearsAutoContrast, readWallpaperTone, recolorAutoLayers, withAutoContrast, type WallpaperTone} from './wizard/wallpaperTone';
import {bleSession} from '../../ble/session';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;
type SheetKind =
  | 'none'
  | 'add'
  | 'style'
  | 'table'
  | 'sim'
  | 'preview'
  | 'publish'
  | 'help'
  | 'history'
  | 'storage'
  | 'feedback'
  | 'tour'
  | 'templates'
  | 'import'
  | 'importLink'
  | 'importZip'
  | 'fonts';

const HISTORY = 20;
/** WatchTheme.mjs WATCH_THEME_ROWS 第 3 字节的 RGB222 展开色（14 行固件主题色）。 */
const MIP_THEME_SWATCHES = [
  '#FF0000', '#FF5500', '#FFAA00', '#FFFF00', '#AAFF00', '#00FF00', '#55AA00',
  '#55FFAA', '#00FFFF', '#0055FF', '#AA00FF', '#FF00FF', '#FF00AA', '#5555AA',
];
const ROLE_KINDS: Record<string, LayerKind[]> = {
  Accent: ['shape', 'progress'],
  Clock: ['time', 'hours', 'minutes'],
  Date: ['date', 'weekday'],
  Dial: ['shape'],
  Hands: ['shape'],
  'Hour hand': ['hours'],
  'Minute hand': ['minutes'],
  Hours: ['hours'],
  Minutes: ['minutes'],
  Number: ['steps', 'calories'],
  'Live data': ['steps', 'calories', 'heart', 'battery', 'progress'],
  Icon: ['heart', 'battery'],
  Edge: ['shape'],
  Middle: ['shape'],
  Bottom: ['shape'],
};
const TEMPLATE_FILES = [
  'dawn.png',
  'arc.png',
  'dashboard.png',
  'gridline.png',
  'lily.png',
  'planet.png',
  'mark.png',
  'glass.png',
  'kinetic-energy.png',
  'fearless.png',
];
const SINGLETON: LayerKind[] = ['time', 'battery', 'heart'];

export function EditorScreen() {
  const nav = useNavigation<Nav>();
  const route = useRoute<RouteProp<RootStackParamList, 'Editor'>>();
  const insets = useSafeAreaInsets();
  const {width} = useWindowDimensions();
  const {repo} = useDataSource();
  const account = useAccount();
  const toast = useToast();

  const [design, setDesign] = useState<EditorDesign | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [aod, setAod] = useState(false);
  const [sheet, setSheet] = useState<SheetKind>('none');
  const [wallpaperTone, setWallpaperTone] = useState<WallpaperTone>('dark');

  /* 从创作中心「从外部导入」进来时直接打开导入面板；「外部草稿」直接拉起文件选择。 */
  const importBundleRef = useRef<() => void>(() => {});
  const importUrlRef = useRef<(url: string) => void>(() => {});
  useEffect(() => {
    const want = route.params?.openSheet;
    if (!want) return;
    if (want === 'importBundle') {
      /* 等编辑器挂载完再拉起系统文件选择。 */
      const timer = setTimeout(() => importBundleRef.current(), 350);
      return () => clearTimeout(timer);
    }
    setSheet(want as SheetKind);
  }, [route.params?.openSheet]);

  /* FX-2175：ZIP 地址已在创作中心输入，这里挂载后自动解析导入，不再多弹一层。 */
  useEffect(() => {
    const url = route.params?.openPackageUrl;
    if (!url) return;
    const timer = setTimeout(() => {
      importUrlRef.current(url);
      /* 清掉参数：下次再导入同一个地址也会重新触发。 */
      nav.setParams({openPackageUrl: undefined});
    }, 350);
    return () => clearTimeout(timer);
  }, [route.params?.openPackageUrl, nav]);
  const [history, setHistory] = useState<EditorDesign[]>([]);
  const [future, setFuture] = useState<EditorDesign[]>([]);
  const [step, setStep] = useState(1);
  const [panelTab, setPanelTab] = useState<'add' | 'layers' | 'object'>('add');
  const [minutes, setMinutes] = useState(10 * 60 + 24);
  const [busy, setBusy] = useState(false);
  const [exported, setExported] = useState<{path: string; bytes: number; sha256: string; magic: string} | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [guides, setGuides] = useState(false);
  const [layerQuery, setLayerQuery] = useState('');
  const [layerSort, setLayerSort] = useState<'layer' | 'name' | 'type' | 'visible'>('layer');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [multiSelect, setMultiSelect] = useState(false);
  const [storageInfo, setStorageInfo] = useState<{files: number; bytes: number} | null>(null);
  const [feedbackText, setFeedbackText] = useState('');
  const [importKey, setImportKey] = useState('');
  const [packageUrl, setPackageUrl] = useState('');
  const [publishName, setPublishName] = useState('');
  const [publishAuthor, setPublishAuthor] = useState('');
  const [publishDesc, setPublishDesc] = useState('');
  const [publishBusy, setPublishBusy] = useState(false);
  const [fonts, setFonts] = useState<FontEntry[]>([]);
  const [fontBusy, setFontBusy] = useState('');
  const [hour24, setHour24] = useState(true);
  const [roleColor, setRoleColor] = useState('#1A1A1A');
  const [dragActive, setDragActive] = useState(false);
  const canvasRef = useRef<View | null>(null);
  const staticArt = useStaticArtwork(design);

  const canvasSize = Math.round((fullscreen ? width - 8 : width - 96) * zoom);
  const target = design ? targetById(design.targetId) : WATCH_TARGETS[0];
  const selected = design?.layers.find(l => l.id === selectedId) ?? null;
  const chosenIds = selectedIds.length ? selectedIds : selectedId ? [selectedId] : [];

  const select = (id: string | null, additive = false) => {
    if (!id) {
      setSelectedId(null);
      setSelectedIds([]);
      return;
    }
    if (additive) {
      setSelectedIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
      setSelectedId(id);
    } else {
      setSelectedId(id);
      setSelectedIds([id]);
    }
    setPanelTab('object');
  };
  const errors = useMemo(() => (design ? validationErrors(design) : []), [design]);

  useEffect(() => {
    let alive = true;
    const id = route.params?.designId;
    void (async () => {
      if (!alive) return;
      if (!id) {
        /* ZIP 导入要先解析，不能在这里跳到空白向导。 */
        if (route.params?.openPackageUrl) return;
        /* FX-2181：旧的单页编辑器不再对外；没有指定草稿时直接进「简易模式」向导。 */
        const blank = createBlankDesign(bleSession.connected?.target?.id);
        const newId = `simple-${Date.now().toString(36)}`;
        await saveDraft({
          id: newId,
          name: blank.name,
          targetId: blank.targetId,
          updatedAt: new Date().toISOString(),
          design: blank,
          editorMode: 'wizard',
          wizardStep: 'model',
        }).catch(() => {});
        nav.replace('Wizard', {designId: newId});
        return;
      }
      const draft = await getDraft(id);
      if (!alive) return;
      if (draft) {
        /* 草稿统一用新的简易模式（Wizard）打开；旧的 EditorScreen 只保留导入逻辑。 */
        nav.replace('Wizard', {designId: id});
        return;
      }
      const remote = await repo.getDesign(id);
      if (!alive) return;
      if (!remote) {
        setDesign(null);
        return;
      }
      const seed = designIdForListing(remote, remote.models?.[0]?.targetId ?? 'pace-4');
      const newId = `simple-${Date.now().toString(36)}`;
      await saveDraft({
        id: newId,
        name: seed.name,
        targetId: seed.targetId,
        updatedAt: new Date().toISOString(),
        design: seed,
        editorMode: 'wizard',
        wizardStep: 'model',
      }).catch(() => {});
      /* 子页（简易 / 完整）都由同一份草稿打开，旧界面不再出现在用户面前。 */
      nav.replace('Wizard', {designId: newId});
    })();
    return () => {
      alive = false;
    };
  }, [nav, repo, route.params?.designId]);

  const commit = useCallback(
    (next: EditorDesign) => {
      if (!design) return;
      setHistory(h => [...h, design].slice(-HISTORY));
      setFuture([]);
      setDesign({...next, updatedAt: new Date().toISOString()});
    },
    [design],
  );

  /* FX-2237：壁纸明暗（自动配色）——纯色/渐变同步算，照片走原生平均亮度。 */
  const wallpaperKey = design
    ? [
        design.palette?.[0] || '',
        design.backgroundImage ? `${design.backgroundImage.length}:${design.backgroundImage.slice(0, 48)}` : '',
        design.backgroundGradient?.enabled
          ? `${design.backgroundGradient.from}/${design.backgroundGradient.to}`
          : '',
      ].join('|')
    : '';
  useEffect(() => {
    if (!design) return;
    let alive = true;
    void readWallpaperTone(design).then(tone => {
      if (alive) setWallpaperTone(tone);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wallpaperKey]);
  useEffect(() => {
    setDesign(current => (current ? recolorAutoLayers(current, wallpaperTone) : current));
  }, [wallpaperTone]);

  const patchDesign = (patch: Partial<EditorDesign>) => {
    if (!design) return;
    commit({...design, ...patch});
  };

  const updateLayer = (id: string, patch: Partial<Layer>, record = true) => {
    if (!design) return;
    const nextPatch = !('autoContrast' in patch) && clearsAutoContrast(patch)
      ? {...patch, autoContrast: false}
      : patch;
    const next = {...design, layers: design.layers.map(l => (l.id === id ? {...l, ...nextPatch} : l))};
    if (record) commit(next);
    else setDesign(next);
  };

  const addLayer = (kind: LayerKind) => {
    if (!design) return;
    if (SINGLETON.includes(kind) && design.layers.some(l => l.kind === kind)) {
      toast.show('这个元素只能有一个', 'normal');
      return;
    }
    const layer = placeLayer(design.layers, withAutoContrast(makeLayer(kind, design.layers.length + 1), wallpaperTone));
    commit({...design, layers: [...design.layers, layer]});
    setSelectedId(layer.id);
    setSelectedIds([layer.id]);
    setPanelTab('object');
    setSheet('none');
  };

  const removeLayer = (id: string) => {
    if (!design) return;
    const layer = design.layers.find(l => l.id === id);
    if (layer?.locked) {
      toast.show('先解锁再删除', 'normal');
      return;
    }
    if (selectedId === id) setSelectedId(null);
    setSelectedIds(prev => prev.filter(x => x !== id));
    commit({...design, layers: design.layers.filter(l => l.id !== id)});
  };

  const moveLayer = (id: string, dir: -1 | 1) => {
    if (!design) return;
    const i = design.layers.findIndex(l => l.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= design.layers.length) return;
    const list = design.layers.slice();
    [list[i], list[j]] = [list[j], list[i]];
    commit({...design, layers: list});
  };

  /** 层序：置顶 / 置底（网页的「图层」操作）。 */
  const moveLayerToEdge = (id: string, edge: 'top' | 'bottom') => {
    if (!design) return;
    const i = design.layers.findIndex(l => l.id === id);
    if (i < 0) return;
    const list = design.layers.slice();
    const [one] = list.splice(i, 1);
    if (edge === 'top') list.push(one);
    else list.unshift(one);
    commit({...design, layers: list});
  };

  const undo = () => {
    if (!history.length) return;
    const prev = history[history.length - 1];
    setHistory(h => h.slice(0, -1));
    setFuture(f => (design ? [design, ...f].slice(0, HISTORY) : f));
    setDesign(prev);
    setSelectedId(null);
    setSelectedIds([]);
  };
  const redo = () => {
    if (!future.length) return;
    const next = future[0];
    setFuture(f => f.slice(1));
    setHistory(h => (design ? [...h, design].slice(-HISTORY) : h));
    setDesign(next);
  };

  const nudge = (dx: number, dy: number) => {
    if (!selected || !design) return;
    updateLayer(selected.id, {
      x: Math.min(1.1, Math.max(-0.1, selected.x + dx * step / 466)),
      y: Math.min(1.1, Math.max(-0.1, selected.y + dy * step / 466)),
    });
  };

  const persistDraft = async (notify = true) => {
    if (!design) return;
    await saveDraft({
      id: design.id,
      name: design.name,
      targetId: design.targetId,
      updatedAt: new Date().toISOString(),
      design,
      editorMode: 'simple',
    });
    if (notify) toast.show('已保存到草稿', 'ok');
  };

  const compileAndExport = async () => {
    if (!design) return;
    setBusy(true);
    try {
      const fontIssues = await ensureDesignFonts(design);
      if (fontIssues.length) {
        toast.show(`自定义字体未生效：${fontIssues.join('、')}`, 'normal');
      }
      beginDownloadProgress('正在打包表盘…', null);
      try {
        const result = await compile(design, design.targetId, (ratio, stage) =>
          updateDownloadProgress(ratio, stage || '正在打包表盘…'),
        );
        await files.savePackage(design.id, result.bytes);
        await kv.set(`package:target:${design.id}`, design.targetId);
        const name = `pyyl-watchface-${Date.now()}.bin`;
        const path = await files.writeDownloads(name, result.bytes);
        setExported({path, bytes: result.bytes.length, sha256: result.sha256, magic: result.magic});
        await persistDraft(false);
        endDownloadProgress();
        toast.show(`已导出：${name}`, 'ok');
      } catch (error) {
        hideDownloadProgress();
        throw error;
      }
    } catch (e) {
      toast.show(e instanceof Error ? `导出失败：${e.message}` : '导出失败', 'err');
    } finally {
      setBusy(false);
    }
  };

  const publishToMarket = async () => {
    if (!design) return;
    if (!account.user) {
      setSheet('none');
      toast.show('发布需要登录账号，请先到「我的」登录', 'err');
      return;
    }
    const name = (publishName || design.name).trim();
    if (!name) {
      toast.show('先填表盘名称，再上架', 'normal');
      return;
    }
    setPublishBusy(true);
    try {
      /* 服务端 starter 链：只上传设计包 + 静态层背景；BIN 由服务端按模板编译。 */
      toast.show('正在发布…', 'normal');
      const coverArtwork = await staticArt.capture();
      let coverDataUrl: string | undefined;
      if (canvasRef.current) {
        try {
          coverDataUrl = await captureRef(canvasRef, {format: 'png', quality: 1, result: 'base64'});
        } catch {
          /* 截图失败不影响上架 */
        }
      }
      const pkg = await buildPackageFromEditor(design, {
        name,
        author: publishAuthor,
        targetId: design.targetId,
      });
      if (!pkg.ok || !pkg.zip) throw new Error(pkg.message || '打包失败');
      const out = await publishDesign({
        designZip: pkg.zip,
        name,
        authorName: publishAuthor,
        description: publishDesc,
        artworkBase64: coverArtwork,
        coverDataUrl,
        model: design.targetId,
      });
      toast.show(out.message, out.status === 'listed' ? 'ok' : 'normal');
    } catch (e) {
      toast.show(e instanceof Error ? `上架失败：${e.message}` : '上架失败', 'err');
    } finally {
      setPublishBusy(false);
    }
  };

  useEffect(() => {
    if (sheet === 'storage') void files.storageUsage().then(setStorageInfo);
  }, [sheet]);

  /** 编译前把设计里用到的字体按需下载并注册进引擎；失败的记录后继续（回退内置字体）。 */
  const ensureDesignFonts = async (current: EditorDesign): Promise<string[]> =>
    prepareDesignFonts(current, label => setFontBusy(label)).finally(() => setFontBusy(''));

  const applyFont = (entry: FontEntry) => {
    if (!design) return;
    const fontable = (kind: Layer['kind']) => kind !== 'shape' && kind !== 'image' && kind !== 'bgImage';
    const targets = design.layers.filter(
      l => fontable(l.kind) && (!selected || !fontable(selected.kind) || l.id === selected.id),
    );
    if (!targets.length) {
      toast.show('先加一个文字/时间/数值元素，再选字体', 'normal');
      return;
    }
    const set = new Set(targets.map(l => l.id));
    commit({
      ...design,
      layers: design.layers.map(l =>
        set.has(l.id) ? {...l, fontFamily: entry.family, fontFile: entry.file, fontWeight: l.fontWeight || 600} : l,
      ),
    });
    toast.show(`已应用 ${entry.nameZh || entry.family}`, 'ok');
    void prefetchFont(entry);
  };

  const reorderLayer = (id: string, steps: number) => {
    if (!design || !steps) return;
    const from = design.layers.findIndex(l => l.id === id);
    if (from < 0) return;
    const to = Math.min(design.layers.length - 1, Math.max(0, from - steps));
    if (to === from) return;
    const list = design.layers.slice();
    const [item] = list.splice(from, 1);
    list.splice(to, 0, item);
    commit({...design, layers: list});
  };

  const bulkPatch = (patch: Partial<Layer>) => {
    if (!design) return;
    const set = new Set(chosenIds);
    commit({...design, layers: design.layers.map(l => (set.has(l.id) ? {...l, ...patch} : l))});
  };
  const bulkDelete = () => {
    if (!design) return;
    const set = new Set(chosenIds);
    commit({...design, layers: design.layers.filter(l => !set.has(l.id))});
    setSelectedId(null);
    setSelectedIds([]);
  };
  const groupSelected = () => {
    if (!design) return;
    if (chosenIds.length < 2) {
      toast.show('至少选两个元素再成组', 'normal');
      return;
    }
    const id = `g-${Date.now()}`;
    const set = new Set(chosenIds);
    commit({...design, layers: design.layers.map(l => (set.has(l.id) ? {...l, group: id} : l))});
    toast.show('已成组', 'ok');
  };
  const ungroupSelected = () => {
    if (!design) return;
    const set = new Set(chosenIds);
    commit({...design, layers: design.layers.map(l => (set.has(l.id) ? {...l, group: undefined} : l))});
  };

  if (!design) {
    return (
      <View style={[styles.root, styles.center]}>
        <Text variant="caption" color="muted">
          正在打开编辑器…
        </Text>
      </View>
    );
  }

  const rawH = Math.floor(minutes / 60);
  const shownH = hour24 ? rawH : rawH % 12 === 0 ? 12 : rawH % 12;
  const timeText = `${String(shownH).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}${
    hour24 ? '' : rawH < 12 ? ' AM' : ' PM'
  }`;
  const canvasPinch = Gesture.Pinch().onEnd(e => {
    const next = Math.min(1.6, Math.max(0.6, zoom * e.scale));
    runOnJS(setZoom)(Number(next.toFixed(2)));
  });

  const visibleLayers = design.layers
    .filter(l => !layerQuery.trim() || l.name.toLowerCase().includes(layerQuery.trim().toLowerCase()) || l.kind.includes(layerQuery.trim().toLowerCase()))
    .slice()
    .sort((a, b) => {
      if (layerSort === 'name') return a.name.localeCompare(b.name, 'zh');
      if (layerSort === 'type') return a.kind.localeCompare(b.kind);
      if (layerSort === 'visible') return Number(b.visible) - Number(a.visible);
      return design.layers.indexOf(a) - design.layers.indexOf(b);
    });

  /* 完整编辑器（components / R01）的包不进简易编辑器：直接存成完整草稿并开 EditorPro。
     两套编辑器模型完全独立，避免 800 ↔ 466 转换造成错位。 */
  const openFullDesign = async (design: Record<string, any>, name: string) => {
    const id = `pro-${Date.now().toString(36)}`;
    const targetId = target?.id || "pace-4";
    await saveProProject(id, createProject({design, name}));
    await saveDraft({
      id,
      name,
      targetId,
      updatedAt: new Date().toISOString(),
      design: design as any,
      editorMode: 'advanced',
    });
    nav.navigate("EditorPro", {designId: id});
  };

  const importFromShare = async (url: string) => {
    const res = await accountCall('POST', '/api/editor/import-share', {shareUrl: url}, 120000);
    if (res.status !== 200 || res.body?.ok !== true) {
      throw new Error(String(res.body?.message || res.error || '导入失败'));
    }
    const payload = res.body as {design?: Record<string, unknown>; name?: string};
    if (!payload.design) throw new Error('导入结果里没有设计数据');
    if (Array.isArray((payload.design as any).components) && !Array.isArray((payload.design as any).layers)) {
      await openFullDesign(payload.design as Record<string, any>, String(payload.name || "导入的表盘"));
      setImportKey('');
      setSheet('none');
      toast.show('已交给完整编辑器打开', 'ok');
      return;
    }
    const imported = editorDesignFromPackage({}, payload.design, target.id);
    if (!imported.layers.length) throw new Error('这份表盘没有可识别的元素');
    commit(imported);
    setSelectedId(imported.layers[0]?.id ?? null);
    setSelectedIds(imported.layers[0] ? [imported.layers[0].id] : []);
    setImportKey('');
    setSheet('none');
    toast.show('已导入为底稿', 'ok');
  };

  const importBundleFile = async () => {
    setSheet('none');
    try {
      const [picked] = await pick({type: ['application/json', 'application/octet-stream', '*/*'], mode: 'import'});
      if (!picked) return;
      const copies = await keepLocalCopy({
        files: [{uri: picked.uri, fileName: picked.name || 'draft.corosface'}],
        destination: 'cachesDirectory',
      });
      const copy = copies[0];
      if (!copy || copy.status !== 'success') throw new Error('读取文件失败');
      const text = await RNFS.readFile(copy.localUri.replace(/^file:\/\//, ''), 'utf8');
      const bundle = JSON.parse(text) as {
        format?: string;
        drafts?: {list?: Record<string, unknown>[]};
      };
      if (bundle.format !== 'coros-editor-storage' || !Array.isArray(bundle.drafts?.list)) {
        throw new Error('不是表盘编辑器的备份文件');
      }
      let added = 0;
      for (const row of bundle.drafts!.list!) {
        if (!row || typeof row.id !== 'string' || !row.design) continue;
        const imported = row.design as EditorDesign;
        if (!Array.isArray(imported.layers) || !imported.layers.length) continue;
        await saveDraft({
          id: String(row.id),
          name: String(row.name || '导入的草稿'),
          targetId: String(row.targetId || target.id),
          updatedAt: new Date().toISOString(),
          design: imported,
          editorMode: row.editorMode === 'advanced' ? 'advanced' : row.editorMode === 'wizard' ? 'wizard' : 'simple',
          wizardStep: typeof row.wizardStep === 'string' ? row.wizardStep : undefined,
        });
        added += 1;
      }
      toast.show(added ? `已导入 ${added} 份草稿` : '没有可导入的草稿', added ? 'ok' : 'err');
    } catch (e) {
      if (isErrorWithCode(e) && e.code === errorCodes.OPERATION_CANCELED) return;
      toast.show(e instanceof Error ? `导入失败：${e.message}` : '导入失败', 'err');
    }
  };
  /* 供路由参数「importBundle」在挂载后直接拉起文件选择。 */
  importBundleRef.current = () => void importBundleFile();

  /* ZIP URL 导入：创作中心输入完地址后由这里自动执行（与面板按钮同一份实现）。 */
  const importPackageUrl = async (raw: string) => {
    const url = String(raw || '').trim();
    if (!url) return;
    try {
      const out = await downloadBytesWithProgress(url, {label: '正在下载表盘…'});
      if (!out.ok || !out.bytes) throw new Error(out.error || `HTTP ${out.status}`);
      const bytes = out.bytes;
      const parsed = await parseDesignPackage(bytes);
      if (Array.isArray((parsed.design as any).components) && !Array.isArray((parsed.design as any).layers)) {
        await openFullDesign(parsed.design as Record<string, any>, String(parsed.manifest?.name || '导入的完整设计'));
        setPackageUrl('');
        setSheet('none');
        toast.show('已交给完整编辑器打开', 'ok');
        return;
      }
      const imported = editorDesignFromPackage(parsed.manifest, parsed.design, target.id);
      if (!imported.layers.length) throw new Error('包里没有可识别的元素');
      const newId = `simple-${Date.now().toString(36)}`;
      await saveDraft({
        id: newId,
        name: imported.name,
        targetId: imported.targetId,
        updatedAt: new Date().toISOString(),
        design: imported,
        editorMode: 'wizard',
        wizardStep: 'model',
      });
      setPackageUrl('');
      setSheet('none');
      nav.replace('Wizard', {designId: newId});
      toast.show('已导入，进入简易模式', 'ok');
    } catch (e) {
      toast.show(e instanceof Error ? `导入失败：${e.message}` : '导入失败', 'err');
    }
  };
  importUrlRef.current = (url: string) => void importPackageUrl(url);

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      {staticArt.node}
      <View style={styles.top}>
        <Pressable onPress={() => nav.goBack()} accessibilityLabel="返回草稿列表" scaleTo={0.9} style={styles.back}>
          <Icon name="back" size={20} color="text" />
        </Pressable>
        <Text variant="secondary" weight="600" numberOfLines={1} style={styles.title}>
          {design.name}
        </Text>
        <Pressable
          onPress={() => {
            void persistDraft(false).then(() => nav.replace('Wizard', {designId: design.id}));
          }}
          scaleTo={0.94}
          style={styles.wizardBtn}
          accessibilityLabel="切换到简易模式">
          <Text variant="label" weight="600" color="muted">
            简易
          </Text>
        </Pressable>
        <Pressable onPress={() => void persistDraft()} scaleTo={0.94} style={styles.topBtn} accessibilityLabel="保存">
          <Icon name="check" size={18} color="text" />
        </Pressable>
        <Pressable onPress={() => setSheet('publish')} scaleTo={0.94} style={styles.publishBtn} accessibilityLabel="发布">
          <Text variant="caption" color="onAccent" weight="700">
            发布
          </Text>
        </Pressable>
      </View>

      <View style={styles.stage}>
        <View style={styles.modeRow}>
          <View style={styles.modeGroup}>
            {(['light', 'aod'] as const).map(k => (
              <Pressable
                key={k}
                onPress={() => setAod(k === 'aod')}
                scaleTo={0.96}
                style={[styles.modeBtn, aod === (k === 'aod') && styles.modeOn]}>
                <Text variant="label" color={aod === (k === 'aod') ? 'onAccent' : 'muted'} weight="600">
                  {k === 'light' ? '亮屏' : '息屏'}
                </Text>
              </Pressable>
            ))}
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.modelRow}>
            {WATCH_TARGETS.map(t => (
              <Chip
                key={t.id}
                label={t.label}
                selected={design.targetId === t.id}
                onPress={() => patchDesign({targetId: t.id})}
                style={styles.modelChip}
              />
            ))}
          </ScrollView>
        </View>

        <View style={styles.canvasWrap}>
          <GestureDetector gesture={canvasPinch}>
            <View ref={canvasRef} collapsable={false} style={{width: canvasSize, height: canvasSize}}>
            {aod ? (
              <WatchCanvas design={design} size={canvasSize} aod time={timeText} />
            ) : (
              <EditorCanvas
                design={design}
                size={canvasSize}
                selectedId={selectedId}
                onSelect={id => select(id, multiSelect)}
                onChange={(id, patch) => updateLayer(id, patch, true)}
              />
            )}
            {guides ? (
              <View pointerEvents="none" style={StyleSheet.absoluteFillObject}>
                <View style={styles.guideV} />
                <View style={styles.guideH} />
                <View style={styles.guideCircle} />
              </View>
            ) : null}
            </View>
          </GestureDetector>
          <Text variant="label" color="muted2" style={styles.canvasCaption}>
            {design.name} · {design.layers.length} 元素 · {timeText}
          </Text>
        </View>

        {selected ? (
          <View style={styles.partBar}>
            <Text variant="label" color="muted2" style={styles.selectedCount}>
              已选 {chosenIds.length}
            </Text>
            <View style={styles.pad}>
              <Pressable onPress={() => nudge(0, -1)} scaleTo={0.9} style={styles.padBtn}>
                <Icon name="chevronDown" size={14} color="text" />
              </Pressable>
              <View style={styles.padRow}>
                <Pressable onPress={() => nudge(-1, 0)} scaleTo={0.9} style={styles.padBtn}>
                  <Icon name="back" size={14} color="text" />
                </Pressable>
                <Pressable onPress={() => nudge(1, 0)} scaleTo={0.9} style={styles.padBtn}>
                  <Icon name="forward" size={14} color="text" />
                </Pressable>
              </View>
              <Pressable onPress={() => nudge(0, 1)} scaleTo={0.9} style={styles.padBtn}>
                <Icon name="chevronDown" size={14} color="text" />
              </Pressable>
            </View>
            <Pressable onPress={() => setStep(s => (s === 1 ? 10 : 1))} scaleTo={0.94} style={styles.smallBtn}>
              <Text variant="label">{step}px</Text>
            </Pressable>
            <Pressable
              onPress={() => bulkPatch({x: 0.5, y: 0.5})}
              scaleTo={0.94}
              style={styles.smallBtn}>
              <Text variant="label">居中</Text>
            </Pressable>
            <Pressable
              onPress={() => bulkPatch({locked: !selected.locked})}
              scaleTo={0.94}
              style={[styles.smallBtn, selected.locked && styles.smallOn]}>
              <Text variant="label">{selected.locked ? '已锁' : '锁定'}</Text>
            </Pressable>
            <Pressable
              onPress={() => bulkPatch({visible: !selected.visible})}
              scaleTo={0.94}
              style={styles.smallBtn}>
              <Text variant="label">{selected.visible ? '隐藏' : '显示'}</Text>
            </Pressable>
            <Pressable onPress={() => setPanelTab('object')} scaleTo={0.94} style={styles.smallBtn}>
              <Text variant="label">颜色</Text>
            </Pressable>
            <Pressable onPress={groupSelected} scaleTo={0.94} style={styles.smallBtn}>
              <Text variant="label">成组</Text>
            </Pressable>
            <Pressable onPress={ungroupSelected} scaleTo={0.94} style={styles.smallBtn}>
              <Text variant="label">解组</Text>
            </Pressable>
            <Pressable onPress={bulkDelete} scaleTo={0.94} style={[styles.smallBtn, styles.danger]}>
              <Text variant="label" color="err">
                删除
              </Text>
            </Pressable>
          </View>
        ) : null}

        {fullscreen && selected ? (
          <View style={styles.focusPad}>
            <Text variant="label" color="muted" style={styles.focusWhat}>
              全屏微调：{selected.name}
            </Text>
            <View style={styles.focusGrid}>
              <Button label="−" variant="secondary" size="small" onPress={() => updateLayer(selected.id, {scale: Math.max(0.3, selected.scale - 0.05)})} />
              <Button label="↑" variant="secondary" size="small" onPress={() => nudge(0, -1)} />
              <Button label="＋" variant="secondary" size="small" onPress={() => updateLayer(selected.id, {scale: Math.min(3, selected.scale + 0.05)})} />
              <Button label="←" variant="secondary" size="small" onPress={() => nudge(-1, 0)} />
              <Button label="↓" variant="secondary" size="small" onPress={() => nudge(0, 1)} />
              <Button label="→" variant="secondary" size="small" onPress={() => nudge(1, 0)} />
            </View>
            <View style={styles.focusRow}>
              <Button label={step === 1 ? '步长 1px' : '步长 10px'} variant="secondary" size="small" onPress={() => setStep(s => (s === 1 ? 10 : 1))} />
              <Button label="居中" variant="secondary" size="small" onPress={() => updateLayer(selected.id, {x: 0.5, y: 0.5})} />
              <Button label="锁定" variant="secondary" size="small" onPress={() => updateLayer(selected.id, {locked: !selected.locked})} />
              <Button label="退出全屏" variant="secondary" size="small" onPress={() => setFullscreen(false)} />
            </View>
          </View>
        ) : null}


        <View style={[styles.rail, styles.railLeft]}>
          <Pressable onPress={undo} disabled={!history.length} scaleTo={0.9} style={[styles.railBtn, !history.length && styles.railOff]} accessibilityLabel="撤销">
            <Icon name="undo" size={17} color={history.length ? 'text' : 'muted2'} />
          </Pressable>
          <Pressable onPress={redo} disabled={!future.length} scaleTo={0.9} style={[styles.railBtn, !future.length && styles.railOff]} accessibilityLabel="重做">
            <Icon name="redo" size={17} color={future.length ? 'text' : 'muted2'} />
          </Pressable>
          <Pressable onPress={() => setSheet('add')} scaleTo={0.9} style={styles.railBtn} accessibilityLabel="添加元素">
            <Icon name="plus" size={18} color="text" />
          </Pressable>
          <Pressable onPress={() => setPanelTab('layers')} scaleTo={0.9} style={styles.railBtn} accessibilityLabel="已添加的元素">
            <Icon name="layers" size={18} color="text" />
          </Pressable>
        </View>
        <View style={[styles.rail, styles.railRight]}>
          <Pressable onPress={() => setFullscreen(v => !v)} scaleTo={0.9} style={styles.railBtn} accessibilityLabel={fullscreen ? '退出全屏' : '全屏'}>
            <Icon name="eye" size={17} color="text" />
          </Pressable>
          <Pressable onPress={() => setGuides(v => !v)} scaleTo={0.9} style={[styles.railBtn, guides && styles.railOn]} accessibilityLabel="辅助线">
            <Icon name="sliders" size={17} color={guides ? 'accent' : 'text'} />
          </Pressable>
          <Pressable onPress={() => setSheet('preview')} scaleTo={0.9} style={styles.railBtn} accessibilityLabel="体检">
            <Icon name="info" size={17} color="text" />
          </Pressable>
          <Pressable onPress={() => setSheet('publish')} scaleTo={0.9} style={styles.railBtn} accessibilityLabel="编译导出">
            <Icon name="download" size={17} color="text" />
          </Pressable>
        </View>
      </View>

      <View style={styles.panelTabs}>
        {(
          [
            ['add', '添加元素', 'plus'],
            ['layers', '已添加', 'layers'],
            ['object', '当前对象', 'sliders'],
          ] as [typeof panelTab, string, 'plus' | 'layers' | 'sliders'][]
        ).map(([k, label, icon]) => (
          <Pressable
            key={k}
            onPress={() => setPanelTab(k)}
            scaleTo={0.97}
            accessibilityState={{selected: panelTab === k}}
            style={[styles.panelTab, panelTab === k && styles.panelTabOn]}>
            <Icon name={icon} size={15} color={panelTab === k ? 'accent' : 'muted'} />
            <Text variant="label" weight="600" color={panelTab === k ? 'accent' : 'muted'} style={styles.panelTabLabel}>
              {label}
            </Text>
          </Pressable>
        ))}
      </View>

      <ScrollView
        style={styles.scroll}
        scrollEnabled={!dragActive}
        contentContainerStyle={{paddingBottom: 120 + insets.bottom}}
        showsVerticalScrollIndicator={false}>
        {panelTab === 'add' ? (
          <>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tools}>
          <Tool icon="undo" label="撤销" onPress={undo} disabled={!history.length} />
          <Tool icon="redo" label="重做" onPress={redo} disabled={!future.length} />
          <Tool icon="plus" label="添加元素" onPress={() => setSheet('add')} />
          <Tool icon="layers" label="已添加" onPress={() => setPanelTab('layers')} />
          <Tool icon="image" label="表盘设置" onPress={() => setSheet('table')} />
          <Tool icon="clock" label="模拟器" onPress={() => setSheet('sim')} />
          <Tool icon="eye" label="预览" onPress={() => setSheet('preview')} />
          <Tool icon="info" label="体检" onPress={() => setSheet('preview')} />
          <Tool icon="download" label="编译/导出" onPress={() => setSheet('publish')} />
          <Tool icon="undo" label="历史" onPress={() => setSheet('history')} />
          <Tool icon="folder" label="存储" onPress={() => setSheet('storage')} />
          <Tool icon="layers" label="草稿" onPress={() => void persistDraft().then(() => nav.navigate('Drafts'))} />
          <Tool icon="eye" label={fullscreen ? '退出全屏' : '全屏'} onPress={() => setFullscreen(v => !v)} />
          <Tool icon="dial" label={`${Math.round(zoom * 100)}%`} onPress={() => setZoom(1)} />
          <Tool icon="plus" label="放大" onPress={() => setZoom(z => Math.min(1.6, Number((z + 0.1).toFixed(2))))} />
          <Tool icon="minus" label="缩小" onPress={() => setZoom(z => Math.max(0.6, Number((z - 0.1).toFixed(2))))} />
          <Tool icon="sliders" label={guides ? '辅助开' : '辅助'} onPress={() => setGuides(v => !v)} />
          <Tool
            icon="layers"
            label={multiSelect ? '多选开' : '多选'}
            onPress={() => {
              setMultiSelect(v => !v);
              toast.show(multiSelect ? '多选已关' : '多选已开：点元素可加选', 'normal');
            }}
          />
          <Tool icon="dial" label="回表盘页" onPress={() => nav.navigate('Tabs', {screen: 'Home'})} />
          <Tool icon="info" label="反馈 Bug" onPress={() => setSheet('feedback')} />
          <Tool icon="folder" label="模板" onPress={() => setSheet('templates')} />
          <Tool icon="download" label="导入" onPress={() => setSheet('import')} />
          <Tool icon="text" label="字体" onPress={() => setSheet('fonts')} />
          <Tool
            icon="download"
            label="导出截图"
            onPress={() => {
              void (async () => {
                try {
                  if (!canvasRef.current) return;
                  const uri = await captureRef(canvasRef, {format: 'png', quality: 1, result: 'tmpfile'});
                  const path = await files.copyToDownloads(uri, `pyyl-face-${Date.now()}.png`);
                  toast.show(`截图已保存：${path}`, 'ok');
                } catch (e) {
                  toast.show(e instanceof Error ? `截图失败：${e.message}` : '截图失败', 'err');
                }
              })();
            }}
          />
          <Tool icon="profile" label="帮助" onPress={() => setSheet('help')} />
        </ScrollView>

        <View style={styles.cards}>
          <Card title="开始" hint="空白 / 模板 / 导入">
            <Action
              label="空白"
              onPress={() => {
                const base = createBlankDesign('pace-4');
                commit(base);
                setSelectedId(base.layers[0]?.id ?? null);
                setSelectedIds(base.layers[0] ? [base.layers[0].id] : []);
              }}
            />
            <Action label="模板" onPress={() => setSheet('templates')} />
            <Action label="导入" onPress={() => setSheet('import')} />
            <Action label="添加元素" onPress={() => setSheet('add')} />
          </Card>
          <Card title="时钟" hint="时间与时钟样式">
            <Action label="添加时间" onPress={() => addLayer('time')} />
            <Action label="大小/颜色" onPress={() => selectKind('time')} />
            <Action
              label="秒针"
              onPress={() => {
                const t = design.layers.find(l => l.kind === 'time');
                if (t) updateLayer(t.id, {showSeconds: !t.showSeconds});
                else toast.show('先加一个时间', 'normal');
              }}
            />
            <Action
              label="分开时分"
              onPress={() => {
                const t = design.layers.find(l => l.kind === 'time');
                if (!t) {
                  toast.show('先加一个时间', 'normal');
                  return;
                }
                const hour = makeLayer('hours', design.layers.length + 1);
                const minute = makeLayer('minutes', design.layers.length + 2);
                hour.x = t.x - 0.08;
                hour.y = t.y;
                minute.x = t.x + 0.08;
                minute.y = t.y;
                const rest = design.layers.filter(l => l.id !== t.id);
                commit({...design, layers: [...rest, hour, minute]});
                setSelectedId(hour.id);
                setSelectedIds([hour.id]);
              }}
            />
            <Action label="显示日期" onPress={() => addLayer('date')} />
            <Action label={hour24 ? '切换 12 小时预览' : '切换 24 小时预览'} onPress={() => setHour24(v => !v)} />
          </Card>
          <Card title="背景" hint="底色 / 渐变 / 照片">
            <View style={styles.swatchRow}>
              {WALLPAPER_COLORS.slice(0, 8).map(([a, b]) => (
                <Pressable
                  key={a + b}
                  onPress={() => patchDesign({palette: [a, b]})}
                  scaleTo={0.92}
                  style={[styles.swatch, design.palette[0] === a && styles.swatchOn]}>
                  <View style={[styles.swatchHalf, {backgroundColor: a}]} />
                  <View style={[styles.swatchHalf, {backgroundColor: b}]} />
                </Pressable>
              ))}
            </View>
            <Action label="更多背景设置" onPress={() => setSheet('table')} />
          </Card>
          <Card title="颜色" hint="主题种子 / 统一元素颜色">
            {(
              [
                ['暖象牙', '#FBF8F2', '#EFE6D6', '#1A1A1A'],
                ['深底', '#2F3A3F', '#5C7367', '#FFFFFF'],
                ['日出色', '#F7E8D6', '#FFB489', '#1A1A1A'],
                ['森林', '#E7EEE9', '#7FA58F', '#1A1A1A'],
              ] as [string, string, string, string][]
            ).map(([name, a, b, text]) => (
              <Action
                key={name}
                label={name}
                onPress={() => {
                  commit({
                    ...design,
                    palette: [a, b],
                    layers: design.layers.map(l =>
                      l.kind === 'shape' || l.kind === 'progress' ? l : {...l, color: text},
                    ),
                  });
                }}
              />
            ))}
            <Text variant="label" color="muted" style={styles.gapSmall}>
              角色颜色（选颜色后点角色）
            </Text>
            <View style={styles.swatchRow}>
              {['#1A1A1A', '#FFFFFF', '#FF5A1F', '#1F7A4D', '#8A5A00', '#B3261E', '#6E675C', '#A9C3CB'].map(c => (
                <Pressable
                  key={c}
                  onPress={() => setRoleColor(c)}
                  scaleTo={0.92}
                  style={[styles.swatch, roleColor === c && styles.swatchOn, {backgroundColor: c}]}
                />
              ))}
            </View>
            <View style={styles.actions}>
              {Object.keys(ROLE_KINDS).map(role => (
                <Action
                  key={role}
                  label={role}
                  onPress={() => {
                    const kinds = ROLE_KINDS[role] ?? [];
                    commit({
                      ...design,
                      layers: design.layers.map(l => (kinds.includes(l.kind) ? {...l, color: roleColor} : l)),
                    });
                  }}
                />
              ))}
              <Action label="Background" onPress={() => commit({...design, palette: [roleColor, design.palette[1]]})} />
              <Action label="Face" onPress={() => commit({...design, palette: [design.palette[0], roleColor]})} />
              <Action
                label="Group"
                onPress={() =>
                  commit({
                    ...design,
                    layers: design.layers.map(l => (l.group ? {...l, color: roleColor} : l)),
                  })
                }
              />
              <Action
                label="Piece"
                onPress={() => {
                  const set = new Set(chosenIds);
                  commit({
                    ...design,
                    layers: design.layers.map(l => (set.has(l.id) ? {...l, color: roleColor} : l)),
                  });
                }}
              />
            </View>
            {(() => {
              const groups = Array.from(new Set(design.layers.map(l => l.group).filter(Boolean))) as string[];
              return groups.length ? (
                <>
                  <Text variant="label" color="muted" style={styles.gapSmall}>
                    组颜色
                  </Text>
                  <View style={styles.actions}>
                    {groups.map(g => (
                      <Action
                        key={g}
                        label={`组 ${g.slice(-4)}`}
                        onPress={() =>
                          commit({
                            ...design,
                            layers: design.layers.map(l => (l.group === g ? {...l, color: roleColor} : l)),
                          })
                        }
                      />
                    ))}
                  </View>
                </>
              ) : null;
            })()}
          </Card>
          {target.mip ? (
            <Card title="机身主题色" hint="仅 MIP · 固件把纯红重绘成该行颜色">
              <View style={styles.swatchRow}>
                {MIP_THEME_SWATCHES.map((hex, index) => (
                  <Pressable
                    key={hex + index}
                    onPress={() => commit({...design, watchThemeColor: index})}
                    scaleTo={0.92}
                    accessibilityLabel={`机身主题色 ${index}`}
                    style={[
                      styles.swatch,
                      {backgroundColor: hex},
                      (design.watchThemeColor ?? 0) === index && styles.swatchOn,
                    ]}
                  />
                ))}
              </View>
              <Text variant="label" color="muted2">
                {`当前：主题 ${design.watchThemeColor ?? 0}（只影响亮屏红色像素；息屏不支持）`}
              </Text>
            </Card>
          ) : null}
          <Card title="日期" hint="月份 / 几号 / 星期">
            <Action label="月份/几号" onPress={() => addLayer('date')} />
            <Action label="星期" onPress={() => addLayer('weekday')} />
            <Action label="年份" onPress={() => toast.show('年份字段引擎未登记，先不做', 'normal')} />
          </Card>
          <Card title="实时数据" hint="步数 / 心率 / 电量 / 卡路里">
            <Action label="步数" onPress={() => addLayer('steps')} />
            <Action label="心率" onPress={() => addLayer('heart')} />
            <Action label="电量" onPress={() => addLayer('battery')} />
            <Action label="卡路里" onPress={() => addLayer('calories')} />
            <Action label="进度" onPress={() => addLayer('progress')} />
            <Action
              label="按 3 下 / 其余上排"
              onPress={() => {
                const bottom = ['steps', 'heart', 'battery', 'calories', 'progress'];
                const layers = design.layers.map(l => {
                  const i = bottom.indexOf(l.kind);
                  return i >= 0 ? {...l, x: 0.5, y: 0.68 + i * 0.07} : l;
                });
                commit({...design, layers});
              }}
            />
          </Card>
        </View>

          </>
        ) : null}
        {panelTab === 'layers' ? (
        <View style={styles.layersCard}>
          <View style={styles.layersHead}>
            <Text variant="caption" weight="600">
              已添加
            </Text>
            <Text variant="label" color="muted2">
              {design.layers.length}
            </Text>
            <Button label="添加" variant="ghost" size="small" onPress={() => setSheet('add')} />
          </View>
          <View style={styles.layerTools}>
            <TextInput
              value={layerQuery}
              onChangeText={setLayerQuery}
              placeholder="搜索已添加的元素 / 类型"
              placeholderTextColor={colors.muted2}
              style={styles.layerSearch}
            />
          </View>
          <View style={styles.layerTools}>
            {(
              [
                ['layer', '层序'],
                ['name', '名称'],
                ['type', '类型'],
                ['visible', '显隐'],
              ] as [typeof layerSort, string][]
            ).map(([k, label]) => (
              <Chip
                key={k}
                label={label}
                selected={layerSort === k}
                onPress={() => setLayerSort(k)}
                style={styles.layerSortChip}
              />
            ))}
            <Button
              label="成组"
              variant="ghost"
              size="small"
              onPress={groupSelected}
            />
            <Button
              label="解组"
              variant="ghost"
              size="small"
              onPress={ungroupSelected}
            />
          </View>
          {visibleLayers.length ? (
            visibleLayers
              .slice()
              .reverse()
              .map(l => (
                <LayerRow
                  key={l.id}
                  layer={l}
                  onSelect={() => select(l.id, multiSelect)}
                  onToggleVisible={() => updateLayer(l.id, {visible: !l.visible})}
                  onToggleLock={() => updateLayer(l.id, {locked: !l.locked})}
                  onMoveUp={() => moveLayer(l.id, 1)}
                  onMoveDown={() => moveLayer(l.id, -1)}
                  onDelete={() => removeLayer(l.id)}
                  onDragState={setDragActive}
                  onReorder={steps => reorderLayer(l.id, steps)}
                />
              ))
          ) : (
            <Text variant="label" color="muted2">
              还没有元素，点「添加元素」开始。
            </Text>
          )}
        </View>
        ) : null}
        {panelTab === 'object' ? (
          <View style={styles.objectPanel}>
            <Text variant="caption" weight="600">
              {selected ? `当前对象：${selected.name}` : '当前对象'}
            </Text>
            {selected ? (
              <>
                <StyleControls
                  layer={selected}
                  aod={aod}
                  onLive={patch => selected && updateLayer(selected.id, patch, false)}
                  onCommit={patch => selected && updateLayer(selected.id, patch, true)}
                />
                <View style={styles.objectActions}>
                  <Button
                    label="置顶"
                    variant="secondary"
                    size="small"
                    onPress={() => moveLayerToEdge(selected.id, 'top')}
                  />
                  <Button
                    label="置底"
                    variant="secondary"
                    size="small"
                    onPress={() => moveLayerToEdge(selected.id, 'bottom')}
                  />
                  <Button
                    label="上移"
                    variant="secondary"
                    size="small"
                    onPress={() => moveLayer(selected.id, 1)}
                  />
                  <Button
                    label="下移"
                    variant="secondary"
                    size="small"
                    onPress={() => moveLayer(selected.id, -1)}
                  />
                  <Button
                    label={selected.visible ? '隐藏' : '显示'}
                    variant="secondary"
                    size="small"
                    onPress={() => updateLayer(selected.id, {visible: !selected.visible})}
                  />
                  <Button
                    label={selected.locked ? '解锁' : '锁定'}
                    variant="secondary"
                    size="small"
                    onPress={() => updateLayer(selected.id, {locked: !selected.locked})}
                  />
                  <Button label="删除" variant="danger" size="small" onPress={() => removeLayer(selected.id)} />
                </View>
              </>
            ) : (
              <Text variant="caption" color="muted2" style={styles.gapSmall}>
                点画布或「已添加」里的元素，再回来调样式。
              </Text>
            )}
          </View>
        ) : null}
      </ScrollView>

      <Sheet visible={sheet === 'add'} onClose={() => setSheet('none')} heightRatio={0.6}>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700" style={styles.sheetTitle}>
            添加元素
          </Text>
          <View style={styles.addGrid}>
            {(
              [
                ['time', '时间'],
                ['date', '日期'],
                ['weekday', '星期'],
                ['steps', '步数'],
                ['calories', '卡路里'],
                ['heart', '心率'],
                ['battery', '电量'],
                ['progress', '进度'],
                ['text', '文字'],
                ['shape', '形状'],
                ['image', '图片'],
                ['bgImage', '后景图'],
              ] as [LayerKind, string][]
            ).map(([kind, label]) => {
              const exists = SINGLETON.includes(kind) && design.layers.some(l => l.kind === kind);
              return (
                <Chip
                  key={kind}
                  label={exists ? `${label}（只能一个）` : label}
                  tone={exists ? 'quiet' : 'default'}
                  onPress={() => (exists ? toast.show('这个元素只能有一个', 'normal') : addLayer(kind))}
                  style={styles.addChip}
                />
              );
            })}
          </View>
        </View>
      </Sheet>

      <Sheet visible={sheet === 'style'} onClose={() => setSheet('none')} heightRatio={0.72}>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700" style={styles.sheetTitle}>
            {selected ? selected.name : '先点一个元素'}
          </Text>
          <StyleControls
            layer={selected}
            onLive={(patch) => selected && updateLayer(selected.id, patch, false)}
            onCommit={(patch) => selected && updateLayer(selected.id, patch, true)}
          />
        </View>
      </Sheet>

      <Sheet visible={sheet === 'table'} onClose={() => setSheet('none')} heightRatio={0.6}>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700" style={styles.sheetTitle}>
            表盘设置
          </Text>
          <Text variant="caption" weight="600">
            背景配色
          </Text>
          <View style={styles.swatchRow}>
            {WALLPAPER_COLORS.map(([a, b]) => (
              <Pressable
                key={a + b}
                onPress={() => patchDesign({palette: [a, b]})}
                scaleTo={0.92}
                style={[styles.swatch, design.palette[0] === a && styles.swatchOn]}>
                <View style={[styles.swatchHalf, {backgroundColor: a}]} />
                <View style={[styles.swatchHalf, {backgroundColor: b}]} />
              </Pressable>
            ))}
          </View>
          <View style={styles.photoActions}>
            <Button
              label={design.backgroundImage ? '更换照片' : '选一张照片'}
              variant="secondary"
              size="small"
              onPress={() =>
                launchImageLibrary(
                  {mediaType: 'photo', maxWidth: 1000, maxHeight: 1000, includeBase64: true, quality: 0.9},
                  res => {
                    const asset = res.assets?.[0];
                    if (!asset?.base64) return;
                    patchDesign({
                      backgroundImage: `data:${asset.type || 'image/jpeg'};base64,${asset.base64}`,
                      backgroundZoom: 1,
                      backgroundX: 0,
                      backgroundY: 0,
                    });
                  },
                )
              }
            />
            {design.backgroundImage ? (
              <Button
                label="去掉照片"
                variant="ghost"
                size="small"
                onPress={() => patchDesign({backgroundImage: undefined})}
              />
            ) : null}
          </View>
          {design.backgroundImage ? (
            <>
              <View style={styles.photoRow}>
                <Text variant="caption" style={styles.photoLabel}>
                  缩放
                </Text>
                <View style={styles.photoSlider}>
                  <Slider
                    value={design.backgroundZoom ?? 1}
                    min={1}
                    max={2.25}
                    step={0.01}
                    onCommit={v => patchDesign({backgroundZoom: v})}
                    accessibilityLabel="壁纸缩放"
                  />
                </View>
                <Text variant="label" color="muted2" style={styles.photoValue}>
                  {Math.round((design.backgroundZoom ?? 1) * 100)}%
                </Text>
              </View>
              <View style={styles.photoRow}>
                <Text variant="caption" style={styles.photoLabel}>
                  左右
                </Text>
                <View style={styles.photoSlider}>
                  <Slider
                    value={design.backgroundX ?? 0}
                    min={-0.3}
                    max={0.3}
                    step={0.01}
                    onCommit={v => patchDesign({backgroundX: v})}
                    accessibilityLabel="壁纸左右位置"
                  />
                </View>
                <Text variant="label" color="muted2" style={styles.photoValue}>
                  {Math.round((design.backgroundX ?? 0) * 100)}
                </Text>
              </View>
              <View style={styles.photoRow}>
                <Text variant="caption" style={styles.photoLabel}>
                  上下
                </Text>
                <View style={styles.photoSlider}>
                  <Slider
                    value={design.backgroundY ?? 0}
                    min={-0.3}
                    max={0.3}
                    step={0.01}
                    onCommit={v => patchDesign({backgroundY: v})}
                    accessibilityLabel="壁纸上下位置"
                  />
                </View>
                <Text variant="label" color="muted2" style={styles.photoValue}>
                  {Math.round((design.backgroundY ?? 0) * 100)}
                </Text>
              </View>
              <Button
                label="复位照片"
                variant="ghost"
                size="small"
                onPress={() => patchDesign({backgroundZoom: 1, backgroundX: 0, backgroundY: 0})}
              />
            </>
          ) : null}
          <Divider style={styles.divider} />
          <Text variant="caption" weight="600">
            息屏
          </Text>
          <View style={styles.modeGroup}>
            {(['follow', 'custom'] as const).map(m => (
              <Pressable
                key={m}
                onPress={() => commit({...design, aod: {...design.aod, mode: m}})}
                scaleTo={0.96}
                style={[styles.modeBtn, design.aod.mode === m && styles.modeOn]}>
                <Text variant="label" color={design.aod.mode === m ? 'onAccent' : 'muted'} weight="600">
                  {m === 'follow' ? '跟随亮屏' : '自定义息屏'}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>
      </Sheet>

      <Sheet visible={sheet === 'sim'} onClose={() => setSheet('none')} heightRatio={0.45}>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700" style={styles.sheetTitle}>
            模拟器
          </Text>
          <Text variant="secondary" weight="600">
            {timeText}
          </Text>
          <View style={styles.simRow}>
            {[-60, -10, 10, 60].map(d => (
              <Button
                key={d}
                label={`${d > 0 ? '+' : ''}${d} 分`}
                variant="secondary"
                size="small"
                onPress={() => setMinutes(m => Math.max(0, Math.min(1439, m + d)))}
              />
            ))}
          </View>
          <Button label={aod ? '切到亮屏' : '切到息屏'} variant="secondary" onPress={() => setAod(v => !v)} style={styles.gap} />
        </View>
      </Sheet>

      <Sheet visible={sheet === 'preview'} onClose={() => setSheet('none')} heightRatio={0.5}>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700" style={styles.sheetTitle}>
            体检
          </Text>
          {errors.length ? (
            errors.map(e => (
              <Text key={e} variant="caption" color="err" style={styles.gapSmall}>
                · {e}
              </Text>
            ))
          ) : (
            <Text variant="caption" color="ok">
              看起来没问题。
            </Text>
          )}
          <Text variant="label" color="muted2" style={styles.gapSmall}>
            预览图：{target.label}
          </Text>
        </View>
      </Sheet>

      <Sheet visible={sheet === 'publish'} onClose={() => setSheet('none')} heightRatio={0.6}>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700" style={styles.sheetTitle}>
            发布
          </Text>
          {errors.map(e => (
            <Text key={e} variant="caption" color="err" style={styles.gapSmall}>
              · {e}
            </Text>
          ))}
          <Button
            label={busy ? '正在导出…' : '导出到手机'}
            loading={busy}
            disabled={errors.length > 0}
            onPress={() => void compileAndExport()}
            full
            style={styles.gap}
          />
          {exported ? (
            <Text variant="label" color="ok" style={styles.gapSmall}>
              已导出到手机。
            </Text>
          ) : null}
          <Button
            label="发送到手表"
            variant="secondary"
            onPress={() => {
              void persistDraft(false).then(() =>
                nav.navigate('Device', {designId: design.id, useSavedBin: Boolean(exported)}),
              );
            }}
            full
            style={styles.gap}
          />
          <Text variant="caption" weight="600" style={styles.gap}>
            发布到市场
          </Text>
          <TextInput
            value={publishName || design.name}
            onChangeText={setPublishName}
            placeholder="表盘名称（必填）"
            placeholderTextColor={colors.muted2}
            style={styles.importInput}
          />
          <TextInput
            value={publishAuthor}
            onChangeText={setPublishAuthor}
            placeholder="作者名（可选）"
            placeholderTextColor={colors.muted2}
            style={[styles.importInput, styles.gapSmall]}
          />
          <TextInput
            value={publishDesc}
            onChangeText={setPublishDesc}
            placeholder="简介（可选；审核通过后展示）"
            placeholderTextColor={colors.muted2}
            multiline
            style={styles.feedbackInput}
          />
          <Button
            label={publishBusy ? '正在发布…' : '发布到市场'}
            loading={publishBusy}
            disabled={publishBusy || errors.length > 0}
            onPress={() => void publishToMarket()}
            full
            style={styles.gap}
          />
          <Text variant="label" color="muted2" style={styles.gapSmall}>
            通过后会出现在市场里，之后随时可以在「我的表盘」里下架。
          </Text>
        </View>
      </Sheet>

      <Sheet visible={sheet === 'help'} onClose={() => setSheet('none')} heightRatio={0.5}>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700" style={styles.sheetTitle}>
            帮助与手势
          </Text>
          <Text variant="caption" color="muted" style={styles.helpLine}>
            · 单指拖动元素：跟手，松手回弹
          </Text>
          <Text variant="caption" color="muted" style={styles.helpLine}>
            · 双指缩放 / 旋转（15° 吸附）
          </Text>
          <Text variant="caption" color="muted" style={styles.helpLine}>
            · 选中后可锁定、隐藏、居中、1px/10px 微调
          </Text>
          <Text variant="caption" color="muted" style={styles.helpLine}>
            · 亮屏/息屏切换只影响预览
          </Text>
        </View>
      </Sheet>

      <Sheet visible={sheet === 'history'} onClose={() => setSheet('none')} heightRatio={0.35}>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700" style={styles.sheetTitle}>
            编辑历史
          </Text>
          <Text variant="caption" color="muted">
            可撤销 {history.length} 步 · 可重做 {future.length} 步（最多 20 步）
          </Text>
          <View style={styles.simRow}>
            <Button label="撤销一步" variant="secondary" size="small" disabled={!history.length} onPress={undo} />
            <Button label="重做一步" variant="secondary" size="small" disabled={!future.length} onPress={redo} />
          </View>
        </View>
      </Sheet>

      <Sheet visible={sheet === 'storage'} onClose={() => setSheet('none')} heightRatio={0.35}>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700" style={styles.sheetTitle}>
            存储
          </Text>
          <Text variant="caption" color="muted">
            {storageInfo
              ? `已缓存 ${storageInfo.files} 个文件 · ${(storageInfo.bytes / 1024 / 1024).toFixed(1)} MB`
              : '正在统计…'}
          </Text>
          <Text variant="caption" color="muted" style={styles.gapSmall}>
            草稿与旧稿保存在 App 私有目录；可在「设置 → 清空缓存」释放。
          </Text>
          <Button
            label="打开设置"
            variant="secondary"
            size="small"
            onPress={() => {
              setSheet('none');
              nav.navigate('Settings');
            }}
            style={styles.gap}
          />
        </View>
      </Sheet>

      <Sheet visible={sheet === 'feedback'} onClose={() => setSheet('none')} heightRatio={0.5}>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700" style={styles.sheetTitle}>
            反馈 Bug
          </Text>
          <Text variant="caption" color="muted2" style={styles.gapSmall}>
            写清楚机型、操作和现象；提交进共创中心的 Bug 箱。
          </Text>
          <TextInput
            value={feedbackText}
            onChangeText={setFeedbackText}
            placeholder="例如：PACE 4 上拖到边缘后保存，重新打开位置回弹"
            placeholderTextColor={colors.muted2}
            multiline
            style={styles.feedbackInput}
          />
          <Button
            label="提交反馈"
            disabled={feedbackText.trim().length < 2}
            onPress={() => {
              fetch('https://pyyl.club/api/public/feedback', {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({content: `[App 编辑器] ${feedbackText.trim()}`}),
              })
                .then(async res => {
                  const body = await res.json().catch(() => ({}));
                  if (!res.ok || body?.ok === false) throw new Error(String(body?.message || '提交失败'));
                  toast.show('已提交，审核后公示', 'ok');
                  setFeedbackText('');
                  setSheet('none');
                })
                .catch(e => toast.show(e instanceof Error ? e.message : '提交失败', 'err'));
            }}
            full
            style={styles.gap}
          />
        </View>
      </Sheet>

      <Sheet visible={sheet === 'tour'} onClose={() => setSheet('none')} heightRatio={0.45}>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700" style={styles.sheetTitle}>
            新手导览
          </Text>
          {[
            '1. 先选机型：右上角机型决定尺寸与有没有息屏。',
            '2. 加元素：时钟 / 日期 / 实时数据 / 文字 / 图片。',
            '3. 选中元素：拖动、缩放、旋转；下方可微调/锁定/删除。',
            '4. 检查没问题后，直接发送到手表。',
          ].map(line => (
            <Text key={line} variant="caption" color="muted" style={styles.helpLine}>
              {line}
            </Text>
          ))}
        </View>
      </Sheet>

      <Sheet visible={sheet === 'templates'} onClose={() => setSheet('none')} heightRatio={0.45}>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700" style={styles.sheetTitle}>
            模板
          </Text>
          {[
            ['简约', ['time', 'date'] as LayerKind[], ['#FBF8F2', '#EFE6D6'] as [string, string]],
            ['数据流', ['time', 'steps', 'heart', 'battery'] as LayerKind[], ['#E8F0EA', '#9FC7B4'] as [string, string]],
            ['赛事', ['time', 'date', 'progress'] as LayerKind[], ['#F6DCD3', '#E9704A'] as [string, string]],
          ].map(([name, kinds, palette]) => (
            <Button
              key={name as string}
              label={`用「${name}」模板`}
              variant="secondary"
              onPress={() => {
                const base = createBlankDesign('pace-4');
                const layers = (kinds as LayerKind[]).map((k, i) => {
                  const layer = makeLayer(k, i + 1);
                  layer.y = 0.3 + i * 0.15;
                  return layer;
                });
                commit({...base, name: `${name}模板`, palette: palette as [string, string], layers});
                setSelectedId(layers[0]?.id ?? null);
                setSelectedIds(layers[0] ? [layers[0].id] : []);
                setSheet('none');
              }}
              full
              style={styles.gapSmall}
            />
          ))}
          <Text variant="caption" weight="600" style={styles.gap}>
            网页模板图（会作为背景照片）
          </Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.templateRow}>
            {TEMPLATE_FILES.map(file => (
              <Pressable
                key={file}
                scaleTo={0.96}
                style={styles.templateCard}
                onPress={() => {
                  void (async () => {
                    try {
                      const res = await fetch(`https://pyyl.club/assets/watchface-templates/${file}`);
                      if (!res.ok) throw new Error(`HTTP ${res.status}`);
                      const bytes = new Uint8Array(await res.arrayBuffer());
                      const dataUrl = `data:image/png;base64,${encodeBase64(bytes)}`;
                      commit({...design, backgroundImage: dataUrl, name: file.replace('.png', '')});
                      toast.show('模板已作为背景', 'ok');
                      setSheet('none');
                    } catch (e) {
                      toast.show(e instanceof Error ? `模板下载失败：${e.message}` : '模板下载失败', 'err');
                    }
                  })();
                }}>
                <Image
                  source={{uri: `https://pyyl.club/assets/watchface-templates/${file}`}}
                  style={styles.templateImage}
                />
              </Pressable>
            ))}
          </ScrollView>
        </View>
      </Sheet>

      <Sheet visible={sheet === 'fonts'} onClose={() => setSheet('none')} heightRatio={0.62}>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700" style={styles.sheetTitle}>
            字体
          </Text>
          <Text variant="caption" color="muted2">
            选一款字体用在自己的表盘上。
          </Text>
          {fontBusy ? (
            <Text variant="caption" color="accent" style={styles.gapSmall}>
              正在处理 {fontBusy}…
            </Text>
          ) : null}
          <ScrollView style={styles.fontList} showsVerticalScrollIndicator={false}>
            {fonts.length === 0 ? (
              <Text variant="caption" color="muted2" style={styles.gap}>
                正在读取字体库…
              </Text>
            ) : (
              fonts.map(entry => (
                <Pressable
                  key={entry.id}
                  scaleTo={0.98}
                  style={styles.fontRow}
                  onPress={() => applyFont(entry)}>
                  <View style={styles.fontNames}>
                    <Text variant="body" weight="600" style={{fontFamily: previewFontFamily(entry.family)}}>
                      {entry.family}
                    </Text>
                    <Text variant="label" color="muted2">
                      {entry.nameZh}
                      {entry.cjk ? ' · 中文' : ''}
                      {entry.bytes ? ` · ${(entry.bytes / 1024 / 1024).toFixed(entry.bytes > 1048576 ? 1 : 2)} MB` : ''}
                    </Text>
                  </View>
                  <Text variant="body" style={{fontFamily: previewFontFamily(entry.family), fontSize: 20}}>
                    10:08
                  </Text>
                </Pressable>
              ))
            )}
          </ScrollView>
          <Button
            label="清除自定义字体（回内置）"
            variant="secondary"
            size="small"
            onPress={() => {
              if (!design) return;
              commit({
                ...design,
                layers: design.layers.map(l =>
                  l.fontFamily || l.fontFile
                    ? {...l, fontFamily: undefined, fontFile: undefined}
                    : l,
                ),
              });
              toast.show('已恢复内置字体', 'ok');
            }}
            style={styles.gapSmall}
          />
        </View>
      </Sheet>

      {/* 网页端「从外部导入」是独立的居中窗口：先选来源，再进链接 / 草稿 / ZIP。 */}
      <Modal visible={sheet === 'import'} transparent animationType="fade" onRequestClose={() => setSheet('none')}>
        <View style={styles.importMask}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setSheet('none')} />
          <View style={styles.importCard}>
            <Text variant="headline" weight="700">
              从外部导入
            </Text>
            <View style={styles.importActions}>
              <Button label="从外部链接" onPress={() => setSheet('importLink')} full />
              <Button
                label="从外部草稿（.corosface）"
                variant="secondary"
                onPress={() => void importBundleFile()}
                full
              />
              <Button
                label="从外部 ZIP（测试版专用）"
                variant="secondary"
                onPress={() => setSheet('importZip')}
                full
              />
              <Button label="取消" variant="ghost" onPress={() => setSheet('none')} full />
            </View>
          </View>
        </View>
      </Modal>

      <Sheet visible={sheet === 'importLink'} onClose={() => setSheet('none')} heightRatio={0.4}>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700" style={styles.sheetTitle}>
            从外部链接
          </Text>
          <Text variant="caption" color="muted2" style={styles.gapSmall}>
            粘贴 COROS 分享链接，或本站作品 key（例如 https://pyyl.club/#d=xxx）。
          </Text>
          <TextInput
            value={importKey}
            onChangeText={setImportKey}
            placeholder="作品链接 / key"
            placeholderTextColor={colors.muted2}
            autoCapitalize="none"
            style={styles.importInput}
          />
          <Button
            label="导入为底稿"
            disabled={!importKey.trim()}
            onPress={() => {
              const raw = importKey.trim();
              void (async () => {
                try {
                  const m = raw.match(/[#&]d=([^&]+)/);
                  const key = m ? decodeURIComponent(m[1]) : raw;
                  const remote = await repo.getDesign(key).catch(() => null);
                  if (remote) {
                    const seed = designIdForListing(remote, remote.models?.[0]?.targetId ?? 'pace-4');
                    commit(seed);
                    setSelectedId(seed.layers[0]?.id ?? null);
                    setSelectedIds(seed.layers[0] ? [seed.layers[0].id] : []);
                    setImportKey('');
                    setSheet('none');
                    toast.show('已导入为底稿', 'ok');
                    return;
                  }
                  if (/^https?:\/\//i.test(raw)) {
                    await importFromShare(raw);
                    return;
                  }
                  toast.show('找不到这款作品', 'err');
                } catch (e) {
                  toast.show(e instanceof Error ? `导入失败：${e.message}` : '导入失败', 'err');
                }
              })();
            }}
            full
            style={styles.gap}
          />
        </View>
      </Sheet>

      <Sheet visible={sheet === 'importZip'} onClose={() => setSheet('none')} heightRatio={0.4}>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700" style={styles.sheetTitle}>
            从外部 ZIP
          </Text>
          <Text variant="caption" color="muted2" style={styles.gapSmall}>
            粘贴 ZIP 地址（例如旧稿下载链接），解析 design.json 成草稿。
          </Text>
          <TextInput
            value={packageUrl}
            onChangeText={setPackageUrl}
            placeholder="https://.../design.zip"
            placeholderTextColor={colors.muted2}
            autoCapitalize="none"
            style={styles.importInput}
          />
          <Button
            label="解析并导入"
            disabled={!packageUrl.trim()}
            onPress={() => void importPackageUrl(packageUrl)}
            full
            style={styles.gap}
          />
        </View>
      </Sheet>
    </View>
  );

  function selectKind(kind: LayerKind) {
    const hit = design?.layers.find(l => l.kind === kind);
    if (hit) {
      setSelectedId(hit.id);
      setSelectedIds([hit.id]);
      setPanelTab('object');
    } else {
      addLayer(kind);
    }
  }
}

function LayerRow({
  layer,
  onSelect,
  onToggleVisible,
  onToggleLock,
  onMoveUp,
  onMoveDown,
  onDelete,
  onDragState,
  onReorder,
}: {
  layer: Layer;
  onSelect: () => void;
  onToggleVisible: () => void;
  onToggleLock: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onDelete: () => void;
  onDragState: (active: boolean) => void;
  onReorder: (steps: number) => void;
}) {
  const ty = useSharedValue(0);
  const [active, setActive] = useState(false);
  const pan = Gesture.Pan()
    .activateAfterLongPress(250)
    .onStart(() => {
      runOnJS(setActive)(true);
      runOnJS(onDragState)(true);
    })
    .onUpdate(e => {
      ty.value = e.translationY;
    })
    .onEnd(e => {
      runOnJS(onReorder)(Math.round(e.translationY / 44));
    })
    .onFinalize(() => {
      ty.value = withTiming(0, {duration: motionMs(dur.detail), easing: easing.spring});
      runOnJS(setActive)(false);
      runOnJS(onDragState)(false);
    });
  const anim = useAnimatedStyle(() => ({
    transform: [{translateY: ty.value}],
    zIndex: ty.value !== 0 ? 20 : 0,
    opacity: ty.value !== 0 ? 0.9 : 1,
  }));

  return (
    <GestureDetector gesture={pan}>
      <Animated.View style={[styles.layerRow, anim, active && styles.layerActive]}>
        <Pressable onPress={onSelect} scaleTo={0.98} style={styles.layerMain}>
          <Icon name="more" size={14} color="muted2" />
          <Text variant="caption" style={styles.layerName} color={layer.visible ? 'text' : 'muted2'}>
            {layer.name}
          </Text>
          {layer.locked ? (
            <Text variant="label" color="muted2">
              锁
            </Text>
          ) : null}
        </Pressable>
        <Pressable onPress={onToggleVisible} scaleTo={0.9} style={styles.layerBtn}>
          <Icon name={layer.visible ? 'eye' : 'eyeOff'} size={16} color="muted" />
        </Pressable>
        <Pressable onPress={onToggleLock} scaleTo={0.9} style={styles.layerBtn}>
          <Icon name="lock" size={15} color={layer.locked ? 'accent' : 'muted'} />
        </Pressable>
        <Pressable onPress={onMoveUp} scaleTo={0.9} style={styles.layerBtn}>
          <Icon name="chevronDown" size={14} color="muted" />
        </Pressable>
        <Pressable onPress={onMoveDown} scaleTo={0.9} style={styles.layerBtn}>
          <Icon name="chevronRight" size={14} color="muted" />
        </Pressable>
        <Pressable onPress={onDelete} scaleTo={0.9} style={styles.layerBtn}>
          <Icon name="trash" size={15} color="err" />
        </Pressable>
      </Animated.View>
    </GestureDetector>
  );
}

function Tool({icon, label, onPress, disabled}: {icon: React.ComponentProps<typeof Icon>['name']; label: string; onPress: () => void; disabled?: boolean}) {
  return (
    <Pressable onPress={onPress} disabled={disabled} scaleTo={0.92} style={[styles.tool, disabled && styles.toolOff]}>
      <Icon name={icon} size={20} color={disabled ? 'muted2' : 'text'} />
      <Text variant="label" color={disabled ? 'muted2' : 'muted'} style={styles.toolLabel}>
        {label}
      </Text>
    </Pressable>
  );
}

function Card({title, hint, children}: {title: string; hint: string; children: React.ReactNode}) {
  return (
    <View style={styles.card}>
      <Text variant="caption" weight="600">
        {title}
      </Text>
      <Text variant="label" color="muted2" style={styles.cardHint}>
        {hint}
      </Text>
      <View style={styles.actions}>{children}</View>
    </View>
  );
}

function Action({label, onPress}: {label: string; onPress: () => void}) {
  return <Chip label={label} tone="quiet" onPress={onPress} style={styles.actionChip} />;
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  center: {alignItems: 'center', justifyContent: 'center'},
  top: {height: 52, flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.l},
  back: {width: 34, height: 34, alignItems: 'center', justifyContent: 'center'},
  title: {flex: 1, marginHorizontal: space.s},
  topBtn: {width: 36, height: 36, alignItems: 'center', justifyContent: 'center'},
  wizardBtn: {
    paddingHorizontal: space.m,
    paddingVertical: 6,
    marginRight: space.xs,
    borderRadius: radius.pill,
    backgroundColor: colors.panel2,
  },
  publishBtn: {height: 34, paddingHorizontal: space.l, borderRadius: radius.pill, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center'},
  modeRow: {paddingHorizontal: space.screenPadding, marginBottom: space.s},
  modeGroup: {flexDirection: 'row', backgroundColor: colors.panel2, borderRadius: radius.pill, padding: 3, alignSelf: 'flex-start'},
  modeBtn: {paddingHorizontal: space.l, paddingVertical: 6, borderRadius: radius.pill},
  modeOn: {backgroundColor: colors.accent},
  modelRow: {paddingTop: space.s},
  modelChip: {marginRight: space.s},
  scroll: {flex: 1},
  stage: {position: 'relative', backgroundColor: colors.bg},
  rail: {position: 'absolute', top: 58, gap: space.xs, zIndex: 2},
  railLeft: {left: 4},
  railRight: {right: 4},
  railBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  railOn: {borderColor: colors.accent},
  railOff: {opacity: 0.45},
  panelTabs: {
    flexDirection: 'row',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    backgroundColor: colors.bg,
  },
  panelTab: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
    paddingVertical: 10,
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
  },
  panelTabOn: {borderBottomColor: colors.accent},
  panelTabLabel: {marginLeft: 2},
  objectPanel: {paddingHorizontal: space.screenPadding, paddingTop: space.l, paddingBottom: space.l},
  objectActions: {flexDirection: 'row', gap: space.s, marginTop: space.m},
  canvasWrap: {alignItems: 'center', marginTop: space.s},
  canvasCaption: {marginTop: space.s},
  partBar: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginHorizontal: space.screenPadding,
    marginTop: space.m,
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    padding: space.s,
  },
  pad: {alignItems: 'center'},
  padRow: {flexDirection: 'row', gap: 4},
  padBtn: {width: 28, height: 26, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.panel2, borderRadius: radius.sm},
  smallBtn: {height: 30, paddingHorizontal: 10, borderRadius: radius.pill, backgroundColor: colors.panel2, alignItems: 'center', justifyContent: 'center'},
  smallOn: {backgroundColor: colors.panel3},
  danger: {backgroundColor: colors.panel2},
  tools: {paddingHorizontal: space.screenPadding, paddingVertical: space.m, gap: space.s},
  tool: {width: 64, height: 58, borderRadius: radius.lg, backgroundColor: colors.panel, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line},
  toolOff: {opacity: 0.5},
  toolLabel: {marginTop: 4, fontSize: 10},
  cards: {paddingHorizontal: space.screenPadding, gap: space.m},
  card: {backgroundColor: colors.panel, borderRadius: radius.lg, padding: space.l},
  cardHint: {marginTop: 2, marginBottom: space.s},
  actions: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s},
  actionChip: {marginRight: space.s, marginTop: space.xs},
  swatchRow: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s},
  photoActions: {flexDirection: 'row', gap: space.s, marginTop: space.m, marginBottom: space.s},
  photoRow: {flexDirection: 'row', alignItems: 'center', marginBottom: space.s},
  photoLabel: {width: 36},
  photoSlider: {flex: 1, marginHorizontal: space.s},
  photoValue: {width: 40, textAlign: 'right'},
  swatch: {width: 40, height: 40, borderRadius: 20, overflow: 'hidden', flexDirection: 'row', borderWidth: 2, borderColor: 'transparent'},
  swatchOn: {borderColor: colors.accent},
  swatchHalf: {flex: 1},
  layersCard: {marginHorizontal: space.screenPadding, marginTop: space.l, backgroundColor: colors.panel, borderRadius: radius.lg, padding: space.l},
  layersHead: {flexDirection: 'row', alignItems: 'center', gap: space.s, marginBottom: space.s},
  selectedCount: {width: '100%', marginBottom: 2},
  focusPad: {marginHorizontal: space.screenPadding, marginTop: space.m, backgroundColor: colors.panel, borderRadius: radius.lg, padding: space.s},
  focusWhat: {marginBottom: space.s},
  focusGrid: {flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: space.s},
  focusRow: {flexDirection: 'row', flexWrap: 'wrap', gap: 6},
  layerTools: {flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.s, marginBottom: space.s},
  layerSearch: {
    flex: 1,
    height: 38,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    paddingHorizontal: space.m,
    color: colors.text,
    borderWidth: 1,
    borderColor: colors.line2,
  },
  layerSortChip: {marginRight: 0},
  layerRow: {flexDirection: 'row', alignItems: 'center', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line, paddingVertical: 6, backgroundColor: colors.panel},
  layerActive: {backgroundColor: colors.panel2, borderRadius: radius.md},
  layerMain: {flex: 1, flexDirection: 'row', alignItems: 'center'},
  layerName: {marginLeft: space.s},
  layerBtn: {width: 30, height: 30, alignItems: 'center', justifyContent: 'center'},
  importMask: {
    flex: 1,
    backgroundColor: 'rgba(15,18,22,0.50)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.xl,
  },
  importCard: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    padding: space.xl,
  },
  importActions: {gap: space.s, marginTop: space.l},
  sheetBody: {paddingHorizontal: space.xl, paddingTop: space.l, paddingBottom: space.xl},
  sheetTitle: {marginBottom: space.m},
  addGrid: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s},
  addChip: {marginRight: space.s, marginBottom: space.s},
  divider: {marginVertical: space.l},
  simRow: {flexDirection: 'row', gap: space.s, marginTop: space.m},
  gap: {marginTop: space.m},
  gapSmall: {marginTop: space.s},
  helpLine: {marginTop: space.s, lineHeight: 20},
  feedbackInput: {
    minHeight: 96,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    paddingHorizontal: space.m,
    paddingVertical: space.s,
    color: colors.text,
    borderWidth: 1,
    borderColor: colors.line2,
    marginTop: space.s,
    textAlignVertical: 'top',
  },
  importInput: {
    height: 44,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    paddingHorizontal: space.m,
    color: colors.text,
    borderWidth: 1,
    borderColor: colors.line2,
    marginTop: space.s,
  },
  guideV: {position: 'absolute', left: '50%', top: 0, bottom: 0, width: 1, backgroundColor: 'rgba(255,90,31,0.35)'},
  guideH: {position: 'absolute', top: '50%', left: 0, right: 0, height: 1, backgroundColor: 'rgba(255,90,31,0.35)'},
  guideCircle: {
    position: 'absolute',
    left: '10%',
    top: '10%',
    right: '10%',
    bottom: '10%',
    borderRadius: 9999,
    borderWidth: 1,
    borderColor: 'rgba(255,90,31,0.35)',
  },
  templateRow: {gap: space.s, paddingTop: space.s},
  templateCard: {borderRadius: radius.lg, overflow: 'hidden'},
  templateImage: {width: 96, height: 96, borderRadius: radius.lg, backgroundColor: colors.panel2},
  fontList: {marginTop: space.s, maxHeight: 320},
  fontTabs: {flexDirection: 'row', gap: space.s, marginTop: space.s},
  fontTab: {
    paddingHorizontal: space.m,
    paddingVertical: 6,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    backgroundColor: colors.panel,
  },
  fontTabOn: {borderColor: colors.accent, backgroundColor: colors.accentSoft},
  fontKinds: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s, marginTop: space.s},
  fontKind: {
    paddingHorizontal: space.m,
    paddingVertical: 5,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    backgroundColor: colors.panel2,
  },
  fontKindOn: {borderColor: colors.accent, backgroundColor: colors.accentSoft},
  fontPreview: {width: 64, height: 28},
  fontRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: space.s,
    paddingHorizontal: space.s,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    marginBottom: 6,
  },
  fontNames: {flex: 1, marginRight: space.s},
});
