import React, {useCallback, useMemo, useRef, useState} from 'react';
import {FlatList, Image, ScrollView, StyleSheet, TextInput, View, useWindowDimensions} from 'react-native';
import Animated, {Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming} from 'react-native-reanimated';
import {useFocusEffect, useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, radius, shadow, space} from '../../design/tokens';
import {dur} from '../../design/motion';
import type {Draft, EditorDesign} from '../../domain/types';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Button} from '../../ui/Button';
import {Icon} from '../../ui/Icon';
import {Sheet} from '../../ui/Sheet';
import {Skeleton} from '../../ui/Skeleton';
import {useToast} from '../../ui/Toast';
import {AccountLoginSheet} from '../../components/AccountLoginSheet';
import {deleteDraft, listDrafts, saveDraft, type DraftMeta} from '../../data/local/drafts';
import {pick, keepLocalCopy, isErrorWithCode, errorCodes} from '@react-native-documents/picker';
import RNFS from 'react-native-fs';
import {accountCall, accountGetImageUri} from '../../web/account/client';
import {targetById} from '../editor/wizard/createDesign';
import {WATCH_TARGETS} from '../../domain/fixtures';
import {createProject} from '../../editor-core';
import {saveProProject} from '../../data/local/proProject';
import {setPendingProProject} from '../../data/local/pendingProProject';
import {setPendingSimpleDesign} from '../../data/local/pendingSimpleDesign';
import {editorDesignFromPackage, parseDesignPackage} from '../../engine/bridge';
import {downloadBytesWithProgress} from '../../data/local/downloadBytes';
import {isFullDesign, openDraftInEditor, openMarketDesignAsDraft} from '../editor/openAsEditor';
import {mark} from '../../app/breadcrumb';
import {materializeDesignAssets} from '../../data/local/materialize';
import {useDataSource} from '../../app/providers/DataSourceProvider';
import {entriesFromSourceFiles, dataUrlBytes} from '../../data/remote/officialEntries';
import {bleSession} from '../../ble/session';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;

type GalleryItem = {
  key: string;
  name: string;
  previewUrl: string;
  previewPath?: string;
  previewFailed?: boolean;
  firmwareType?: string;
};

/* FX-2170：官方预览 PNG 留白多 —— 统一让服务端按内容外框裁掉。 */
const withFit = (path: string) => `${path}${path.includes('?') ? '&' : '?'}fit=1&size=720`;

/** file:// → data:（只在「布局没恢复、要用封面当底图」这一个点上用；平时封面保持 file://）。 */
async function imageDataUrl(uri?: string): Promise<string> {
  const text = String(uri || '');
  if (!text) return '';
  if (text.startsWith('data:')) return text;
  if (text.startsWith('file://')) {
    const b64 = await RNFS.readFile(text.slice('file://'.length), 'base64');
    return `data:image/png;base64,${b64}`;
  }
  return text;
}

/** 官方预览来自缓存目录，复制到 Documents/draft-covers 后草稿卡长期可用。 */
async function persistCover(uri: string, id: string): Promise<string> {
  if (!uri || !uri.startsWith('file://')) return uri;
  try {
    const dir = `${RNFS.DocumentDirectoryPath}/draft-covers`;
    if (!(await RNFS.exists(dir))) await RNFS.mkdir(dir);
    const dest = `${dir}/${id.replace(/[^A-Za-z0-9._-]/g, '-')}.png`;
    await RNFS.copyFile(uri.slice('file://'.length), dest);
    return `file://${dest}`;
  } catch {
    return uri;
  }
}

/**
 * FX-2237f：导入官方表盘/模板时的「圆形下载环」。
 * 服务端一次 POST 完成下载+解析，拿不到字节级进度，所以做**不确定态**旋转环：
 * 围绕卡片中心转，不假报百分比；导入结束就卸载。
 */
function ImportRing() {
  const spin = useSharedValue(0);
  React.useEffect(() => {
    spin.value = withRepeat(withTiming(1, {duration: dur.spinFast, easing: Easing.linear}), -1, false);
    return () => {
      spin.value = 0;
    };
  }, [spin]);
  const style = useAnimatedStyle(() => ({transform: [{rotate: `${spin.value * 360}deg`}]}));
  return <Animated.View pointerEvents="none" style={[styles.importRing, style]} />;
}


/**
 * 完整模式草稿缩略图。
 *
 * FX-2237ap（站长 2026-12-13：「导入模板回到创作中心就卡住」）：
 * 以前没有封面时会 `createBlankProject` + `buildScene` + `ProCanvas` **在列表里现算一张表盘**，
 * 官方模板动辄几十个组件 —— 每张卡都要把整棵 SVG 建一遍，JS 线程被占满，整个界面像死掉。
 * 现在只用「已有图片」：真实封面 → 服务端背景图 → 一个静态占位（不再建场景）。
 */
const dateText = (iso: string) => {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
};

export function CreateTabScreen({
  embedded = false,
  onClose,
}: {
  embedded?: boolean;
  onClose?: () => void;
} = {}) {
  const nav = useNavigation<Nav>();
  const insets = useSafeAreaInsets();
  const {width} = useWindowDimensions();
  const {repo} = useDataSource();
  const [drafts, setDrafts] = useState<DraftMeta[]>([]);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<'recent' | 'name'>('recent');
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const toast = useToast();
  const [modeOpen, setModeOpen] = useState(false);
  /* 关掉抽屉再进下一屏/开下一个抽屉：iOS 上连续 present 两个 Modal 时，
     第二个会被第一个的 dismiss 吞掉（表现就是「点了没反应」）。 */
  const afterClose = useCallback((fn: () => void) => {
    setTimeout(fn, 240);
  }, []);
  /* FX-2237aq / FX-2237au：从「创作」浮层进编辑器前先关掉浮层 —— 否则它一直挂在编辑器后面，
     手机返回键会被它截走（看起来像「返回直接退出软件」）。
     FX-2237au：改成**延后**关（等转场开始后再卸载），避免在 push 的同一帧把整页拆掉（iOS 会崩）。 */
  const leaveOverlay = useCallback(() => {
    if (!embedded) return;
    setTimeout(() => {
      try {
        onClose?.();
      } catch {
        /* 忽略 */
      }
    }, 420);
  }, [embedded, onClose]);
  const [galleryOpen, setGalleryOpen] = useState(false);
  /* FX-2237q：导入完成后先问「完整 / 简易编辑器」，不再直接跳完整编辑器。 */
  const [editorChoice, setEditorChoice] = useState<{
    id: string;
    targetId: string;
    name: string;
    design: Record<string, any>;
    sourceFiles: any[];
    coverUri?: string;
  } | null>(null);
  const [galleryModelId, setGalleryModelId] = useState('');
  /* FX-2237as：机型选择收进按钮，点开才展开。 */
  const [galleryModelOpen, setGalleryModelOpen] = useState(false);
  const [importPickOpen, setImportPickOpen] = useState(false);
  const [importLinkOpen, setImportLinkOpen] = useState(false);
  const [importZipOpen, setImportZipOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importZipUrl, setImportZipUrl] = useState('');
  const [importBusy, setImportBusy] = useState(false);
  const [catalog, setCatalog] = useState<'editable' | 'official'>('editable');
  const [galleryItems, setGalleryItems] = useState<GalleryItem[]>([]);
  const [galleryLoading, setGalleryLoading] = useState(false);
  const [galleryError, setGalleryError] = useState('');
  /* FX-2200：官方目录要登录引力号 —— 直接弹登录卡片，不再只丢一句红字。 */
  const [loginOpen, setLoginOpen] = useState(false);
  const [loginHint, setLoginHint] = useState('请登录引力号后使用');
  const [importingKey, setImportingKey] = useState('');
  const [importingStage, setImportingStage] = useState<'download' | 'prepare'>('download');
  const galleryReq = useRef(0);
  const activeModelId = galleryModelId || bleSession.connected?.target?.id || 'pace-4';
  const targetLabel = targetById(activeModelId)?.label || 'PACE 4';
  /* FX-2179：列表改成一行 3 个（网页端同款密度）；预览框按三列宽度算，不再整屏一张。 */
  /* FX-2234：三列等宽 —— 可用宽 = 屏宽 - 两侧留白 - 两个列间距；卡片再留 12px 内边距给文字。 */
  const galleryTile = Math.max(72, Math.floor((width - space.xl * 2 - space.s * 2) / 3));

  useFocusEffect(
    useCallback(() => {
      void listDrafts().then(setDrafts);
    }, []),
  );

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    const hit = drafts.filter(d => !q || d.name.toLowerCase().includes(q));
    return hit.slice().sort((a, b) => {
      if (sort === 'name') return a.name.localeCompare(b.name, 'zh');
      return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    });
  }, [drafts, query, sort]);

  const openGallery = useCallback(
    async (kind: 'editable' | 'official', modelId = activeModelId, retried = false) => {
      const req = galleryReq.current + 1;
      galleryReq.current = req;
      /* 新一轮目录：丢掉上一轮的预览队列/半成品，避免旧请求继续占并发。 */
      previewQueue.current = [];
      previewBusy.current.clear();
      previewPending.current.clear();
      previewActive.current = 0;
      if (previewFlush.current) {
        clearTimeout(previewFlush.current);
        previewFlush.current = null;
      }
      setCatalog(kind);
      setGalleryOpen(true);
      setGalleryLoading(true);
      setGalleryError('');
      setGalleryItems([]);
      try {
        const path = `/api/editor/official-faces?model=${encodeURIComponent(modelId)}&catalog=${encodeURIComponent(kind)}`;
        const res = await accountCall('GET', path, undefined, 30000).catch(() => null);
        if (req !== galleryReq.current) return;
        if (!res || res.status !== 200 || res.body?.ok !== true) {
          const code = String(res?.body?.code || '');
          const needAccount =
            res?.status === 401 || code === 'ACCOUNT_AUTH_REQUIRED' || Boolean(res?.body?.loginRequired);
          if (needAccount) {
            /* 站长 2026-12-12：提示「请登录引力号后使用」，并直接弹登录卡片。 */
            setGalleryOpen(false);
            setLoginHint(String(res?.body?.message || '请登录引力号后使用'));
            setLoginOpen(true);
            return;
          }
          const corosish =
            /COROS_|SESSION/i.test(code) ||
            Boolean(res?.body?.needCorosLogin) ||
            /COROS|高驰|session/i.test(String(res?.body?.message || ''));
          if (corosish) {
            /* FX-2237s：官方目录固定用站点账号。用户自己的高驰会话失效与这里无关，
               不能再提示用户「去我的 → 高驰账号登录」。 */
            setGalleryError('官方目录的站点账号授权失效，暂时读不到；不需要登录你自己的高驰账号。请联系站长重新登录后台账号，或稍后再试。');
            return;
          }
          setGalleryError(String(res?.body?.message || (kind === 'official' ? '官方表盘没有读出来，请稍后再试。' : '官方模板没有读出来，请稍后再试。')));
          return;
        }
        const raw = Array.isArray(res.body.items) ? (res.body.items as Record<string, unknown>[]) : [];
        const mapped: GalleryItem[] = raw.map((it, i) => ({
          key: String(it.key || it.id || i),
          name: String(it.name || it.title || '未命名'),
          previewUrl: '',
          previewPath: String(it.previewUrl || it.preview || ''),
          firmwareType: it.firmwareType ? String(it.firmwareType) : '',
        }));
        /* 名单一到就整份铺出来（不再 slice，也不等预览）：
           之前先 setLoading(false) 再逐张取图，空列表会在中间闪一句「没有可用的…」。
           预览改成「滚到哪张取哪张」（onViewableItemsChanged），60 张变几百张也不炸。 */
        setGalleryItems(mapped);
        setGalleryLoading(false);
      } finally {
        if (req === galleryReq.current) setGalleryLoading(false);
      }
    },
    [activeModelId],
  );

  /* 预览要带 Bearer：<Image> 不会带 token，滚到可见时才取。
     FX-2237f：**落成文件再给 Image**（不再把几百 KB 的 base64 塞进 state）；
     同时最多 4 张并发、80ms 合并一次 setState —— 滚几十张不会再堆内存/连续整表重绘。 */
  const previewBusy = useRef<Set<string>>(new Set());
  const previewQueue = useRef<GalleryItem[]>([]);
  const previewActive = useRef(0);
  const previewPending = useRef<Map<string, Partial<GalleryItem>>>(new Map());
  const previewFlush = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flushPreviews = useCallback(() => {
    if (previewFlush.current) return;
    previewFlush.current = setTimeout(() => {
      previewFlush.current = null;
      if (!previewPending.current.size) return;
      const patch = previewPending.current;
      previewPending.current = new Map();
      setGalleryItems(items =>
        items.map(it => {
          const next = patch.get(it.key);
          return next ? {...it, ...next} : it;
        }),
      );
    }, 80);
  }, []);

  const drainPreview = useCallback(() => {
    if (previewActive.current >= 4) return;
    const item = previewQueue.current.shift();
    if (!item) return;
    previewActive.current += 1;
    const req = galleryReq.current;
    void (async () => {
      try {
        const p = item.previewPath;
        const url = p && p.startsWith('/') ? await accountGetImageUri(withFit(p)) : p;
        if (req !== galleryReq.current) return;
        if (url) {
          previewPending.current.set(item.key, {previewUrl: url});
          flushPreviews();
        }
      } catch {
        if (req === galleryReq.current) {
          previewPending.current.set(item.key, {previewFailed: true});
          flushPreviews();
        }
      } finally {
        previewActive.current = Math.max(0, previewActive.current - 1);
        previewBusy.current.delete(item.key);
        drainPreview();
      }
    })();
  }, [flushPreviews]);

  const fetchPreview = useCallback(
    (item: GalleryItem) => {
      if (!item.previewPath || item.previewUrl || item.previewFailed) return;
      if (previewBusy.current.has(item.key)) return;
      previewBusy.current.add(item.key);
      previewQueue.current.push(item);
      drainPreview();
    },
    [drainPreview],
  );
  const fetchPreviewRef = useRef(fetchPreview);
  fetchPreviewRef.current = fetchPreview;
  const viewabilityConfig = useRef({itemVisiblePercentThreshold: 10}).current;
  const onViewableItemsChanged = useRef(
    (info: {viewableItems: Array<{item: GalleryItem; isViewable?: boolean}>}) => {
      for (const v of info.viewableItems) {
        if (v.isViewable !== false) fetchPreviewRef.current(v.item);
      }
    },
  ).current;

  const importItem = useCallback(
    async (item: GalleryItem) => {
      setImportingKey(item.key);
      setImportingStage('download');
      try {
        const model = targetLabel;
        const res = await accountCall(
          'POST',
          '/api/editor/official-face-import',
          {key: item.key, name: item.name, model, catalog, firmwareType: item.firmwareType || ''},
          120000,
        );
        if (res.status !== 200 || res.body?.ok !== true) {
          throw new Error(String(res.body?.message || '这个起点没有打开成可编辑草稿。'));
        }
        const designRaw = res.body.design as Record<string, unknown> | undefined;
        if (!designRaw) throw new Error('返回里没有设计数据。');
        const targetId = activeModelId;
        const size = targetById(targetId)?.width || 390;
        const meta = (res.body.meta ?? {}) as Record<string, any>;
        const design = designRaw as Record<string, any>;
        const dir = String(design.importMeta?.sourceDir || meta.sourceDir || `watchface_${size}x${size}`);
        const background = res.body.background as {dataUrl?: string} | null | undefined;
        /* FX-2182：官方成品包有时只恢复得出占位坐标（多个组件都是 0,0 / 800×800），
           照原样打开会全部叠在一起、和封面完全不同。这种情况下按封面图作为底图打开，
           用户可以继续往上加元素，但不再假装「还原出了原布局」。 */
        const components = Array.isArray(design.components) ? design.components : [];
        const timeComponents = components.filter((c: Record<string, any>) => c?.type === 'time');
        const timeBoxKey = (c: Record<string, any>) => {
          const b = c?.box || {};
          return `${Number(b.x) || 0},${Number(b.y) || 0},${Number(b.w) || 0},${Number(b.h) || 0}`;
        };
        /* 真正能判定「布局没恢复」的：多个时间层共用同一个占位盒（0,0,800,250 这类）。
           单独一个全屏 battery/背景图是正常设计，不能据此压平。 */
        const timeBoxes = new Set(timeComponents.map(timeBoxKey));
        const timeBroken = timeComponents.length >= 2
          && timeBoxes.size === 1
          && timeComponents.every((c: Record<string, any>) => {
            const b = c?.box || {};
            return Number(b.x) === 0 && Number(b.y) === 0 && (Number(b.w) >= 700 || Number(b.h) >= 700);
          });
        const placeholderCount = components.filter((c: Record<string, any>) => {
          const b = c?.box || {};
          return Number(b.x) === 0 && Number(b.y) === 0 && (Number(b.w) >= 700 || Number(b.h) >= 700);
        }).length;
        const layoutBroken = timeBroken || placeholderCount >= 4;
        /* FX-2237g：封面 = 官方预览（没有就现取）。它同时是「布局没恢复」时的底图来源。 */
        const coverFile = item.previewUrl
          || (item.previewPath ? await accountGetImageUri(withFit(item.previewPath)).catch(() => '') : '');
        const coverData = await imageDataUrl(coverFile).catch(() => '');
        const flattened = layoutBroken && Boolean(coverData || coverFile);
        const baseDesign = flattened
          ? {
              ...design,
              components: [],
              background: {...(design.background ?? {}), color: '#000000', opacity: 1, dataUri: coverData || coverFile},
            }
          : design;
        const withBackground = flattened
          ? {...baseDesign, targetId}
          : background?.dataUrl
            ? {...baseDesign, targetId, background: {...(baseDesign.background ?? {}), dataUri: background.dataUrl}}
            : {...baseDesign, targetId};
        /* FX-2237v：官方包的 AOD 背景是 `modeOverrides.aod.background.imageId = aod_bg_import`。
           以前只把亮屏背景写进 design，AOD 背景字节没进工程 ⇒ 发布时校验报「缺图片素材：aod_bg_import」。
           这里把服务端回读的 AOD 背景转成 `assets/images/aod_bg_import.png`；
           没有字节时把引用清空（宁可不显示 AOD 背景，也不让整单编译失败）。 */
        const aodBackground = res.body.aodBackground as {dataUrl?: string} | null | undefined;
        const aodBgDataUrl = typeof aodBackground?.dataUrl === 'string' ? aodBackground.dataUrl : '';
        const withAod = (() => {
          const raw = withBackground as Record<string, any>;
          const aodBg = raw?.modeOverrides?.aod?.background;
          if (aodBgDataUrl || !aodBg || !aodBg.imageId) return withBackground;
          return {
            ...raw,
            modeOverrides: {
              ...(raw.modeOverrides ?? {}),
              aod: {
                ...(raw.modeOverrides?.aod ?? {}),
                background: {...aodBg, imageId: null},
              },
            },
          };
        })();
        /* 草稿瀑布流用的真实封面；没有 cover 的旧稿才退回 ProCanvas/背景图。 */
        const entries = entriesFromSourceFiles(res.body.sourceFiles as any[], dir);
        if (aodBgDataUrl) {
          entries.push({path: 'assets/images/aod_bg_import.png', data: dataUrlBytes(aodBgDataUrl)});
        }
        const id = `pro-${Date.now().toString(36)}`;
        const savedCover = coverFile ? await persistCover(coverFile, id) : '';
        const withCover = savedCover ? {...withAod, coverUri: savedCover} : withAod;
        const name = item.name || '官方表盘';
        /* 服务端下载 + 解析已完成；下面是把大图落成本机文件。阶段文本给用户真实反馈。 */
        setImportingStage('prepare');
        /* FX-2237ba：背景 / 字模帧 / 槽图标这些大图先落成本机文件，
           设计里只留 file:// 路径 —— 否则几十 MB base64 在 JS 堆里，进编辑器就 OOM 闪退。 */
        const lightDesign = await materializeDesignAssets(withCover as Record<string, any>);
        const project = createProject({entries, design: lightDesign as any, name});
        /* FX-2237p：先把工程交给编辑器内存，落盘失败也不能退回默认预设。
           落盘放后台，别让进入画布等 AsyncStorage。 */
        setPendingProProject(id, project);
        void saveProProject(id, project).catch(() => {});
        if (flattened) {
          toast.show('这款官方表盘的位置信息无法完整还原，已按封面作为底图打开；可以继续添加元素。', 'normal');
        }
        setGalleryOpen(false);
        setModeOpen(false);
        afterClose(() => setEditorChoice({
          id,
          targetId,
          name,
          design: lightDesign,
          sourceFiles: Array.isArray(res.body.sourceFiles) ? res.body.sourceFiles as any[] : [],
          coverUri: savedCover || undefined,
        }));
      } catch (e) {
        toast.show(e instanceof Error ? e.message : '导入失败', 'err');
      } finally {
        setImportingKey('');
      }
    },
    [catalog, nav, targetLabel, toast],
  );

  const chooseFullEditor = useCallback(() => {
    const choice = editorChoice;
    if (!choice) return;
    setEditorChoice(null);
    void saveDraft({
      id: choice.id,
      name: choice.name,
      targetId: choice.targetId,
      updatedAt: new Date().toISOString(),
      design: choice.design as any,
      editorMode: 'advanced',
    }).catch(() => {});
    afterClose(() => {
      leaveOverlay();
      nav.navigate('EditorPro', {
        designId: choice.id,
        targetId: choice.targetId,
        fromCreate: true,
      });
    });
  }, [afterClose, editorChoice, leaveOverlay, nav]);

  const chooseSimpleEditor = useCallback(() => {
    const choice = editorChoice;
    if (!choice) return;
    setEditorChoice(null);
    void (async () => {
      /* FX-2237u：真的进简易编辑器（Wizard）：把完整 design 转成 layers，
         同时把官方字模帧/背景图一起带过去。 */
      const converted = editorDesignFromPackage({}, choice.design, choice.targetId, choice.sourceFiles);
      /* FX-2237ba：转出来的字模帧还是 data URI —— 落成本机文件，避免几十 MB 在 JS 堆里。 */
      const simple = await materializeDesignAssets(converted);
      simple.id = choice.id;
      simple.name = choice.name;
      if (choice.coverUri) simple.coverUri = choice.coverUri;
      /* 一个元素都还原不出来时，别把用户丢进一张空白简易稿：直接进完整编辑器并说明原因。 */
      if (!simple.layers?.length) {
        toast.show('这款官方表盘的元素没法在简易编辑器里还原，已改用完整编辑器打开。', 'normal');
        afterClose(() => {
          leaveOverlay();
          nav.navigate('EditorPro', {
            designId: choice.id,
            targetId: choice.targetId,
            fromCreate: true,
          });
        });
        return;
      }
      setPendingSimpleDesign(choice.id, simple);
      void saveDraft({
        id: choice.id,
        name: choice.name,
        targetId: choice.targetId,
        updatedAt: new Date().toISOString(),
        design: simple,
        editorMode: 'wizard',
      }).catch(() => {});
      afterClose(() => {
        leaveOverlay();
        nav.navigate('Wizard', {designId: choice.id, fromCreate: true});
      });
    })();
  }, [afterClose, editorChoice, leaveOverlay, nav, toast]);

  /* 「外部链接」= 作品 key：草稿就继续草稿，市场作品就生成一份底稿，两条都只进简易 / 完整两个编辑器。 */
  const commitImportLink = useCallback(async () => {
    const raw = importText.trim();
    if (!raw) return;
    const m = raw.match(/[#&]d=([^&]+)/);
    let key = raw;
    if (m) {
      try { key = decodeURIComponent(m[1]); } catch {}
    }
    setImportLinkOpen(false);
    setImportText('');
    const draft = await drafts.find(d => d.id === key);
    if (draft) {
      leaveOverlay();
      mark(`nav:${draft.editorMode === 'advanced' ? 'EditorPro' : 'Wizard'}:${draft.id}`);
      nav.navigate(draft.editorMode === 'advanced' ? 'EditorPro' : 'Wizard', {designId: draft.id, fromCreate: true});
      return;
    }
    setImportBusy(true);
    try {
      const remote = await repo.getDesign(key);
      if (!remote) {
        toast.show('没有找到这个作品', 'err');
        return;
      }
      leaveOverlay();
      await openMarketDesignAsDraft(nav, remote);
    } catch (e) {
      toast.show(e instanceof Error ? `导入失败：${e.message}` : '导入失败', 'err');
    } finally {
      setImportBusy(false);
    }
  }, [drafts, importText, nav, repo, toast]);

  /* FX-2175：ZIP 地址在创作中心里输入，这里直接下载 + 解析，
     完整设计 → 完整编辑器，简易设计 → 简易编辑器；不再经过第三个编辑器。 */
  const commitImportZip = useCallback(async () => {
    const url = importZipUrl.trim();
    if (!url) return;
    setImportZipOpen(false);
    setImportZipUrl('');
    setImportBusy(true);
    try {
      const out = await downloadBytesWithProgress(url, {label: '正在下载表盘…'});
      if (!out.ok || !out.bytes) throw new Error(out.error || `HTTP ${out.status}`);
      const parsed = await parseDesignPackage(out.bytes);
      const design = parsed.design as Record<string, any>;
      const name = String(parsed.manifest?.name || '导入的表盘');
      if (isFullDesign(design)) {
        const id = `pro-${Date.now().toString(36)}`;
        const targetId = activeModelId || 'pace-4';
        await saveProProject(id, createProject({design, name}));
        await saveDraft({
          id,
          name,
          targetId,
          updatedAt: new Date().toISOString(),
          design: design as any,
          editorMode: 'advanced',
        });
        leaveOverlay();
        nav.navigate('EditorPro', {designId: id});
        return;
      }
      const imported = editorDesignFromPackage({}, design, activeModelId);
      if (!imported.layers?.length) throw new Error('包里没有可识别的元素');
      const id = `simple-${Date.now().toString(36)}`;
      imported.id = id;
      imported.name = name;
      await saveDraft({
        id,
        name,
        targetId: imported.targetId,
        updatedAt: new Date().toISOString(),
        design: imported,
        editorMode: 'wizard',
        wizardStep: 'model',
      });
      leaveOverlay();
      nav.navigate('Wizard', {designId: id});
    } catch (e) {
      toast.show(e instanceof Error ? `导入失败：${e.message}` : '导入失败', 'err');
    } finally {
      setImportBusy(false);
    }
  }, [activeModelId, importZipUrl, nav, toast]);

  const importBundleNow = useCallback(async () => {
    setImportPickOpen(false);
    setImportBusy(true);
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
      const bundle = JSON.parse(text) as {format?: string; drafts?: {list?: Record<string, unknown>[]}};
      if (bundle.format !== 'coros-editor-storage' || !Array.isArray(bundle.drafts?.list)) {
        throw new Error('不是表盘编辑器的备份文件');
      }
      let firstId = '';
      let firstDesign: EditorDesign | null = null;
      let added = 0;
      const list = bundle.drafts?.list ?? [];
      for (const row of list) {
        if (!row || typeof row.id !== 'string' || !row.design) continue;
        const design = row.design as EditorDesign;
        if (!Array.isArray(design.layers) || !design.layers.length) continue;
        await saveDraft({
          id: String(row.id),
          name: String(row.name || '导入的草稿'),
          targetId: String(row.targetId || 'pace-4'),
          updatedAt: new Date().toISOString(),
          design,
          editorMode: row.editorMode === 'advanced' ? 'advanced' : row.editorMode === 'wizard' ? 'wizard' : 'simple',
          wizardStep: typeof row.wizardStep === 'string' ? row.wizardStep : undefined,
        });
        if (!firstId) {
          firstId = String(row.id);
          firstDesign = design;
        }
        added += 1;
      }
      if (!added) throw new Error('这份备份里没有可导入的草稿');
      toast.show(`已导入 ${added} 份草稿`, 'ok');
      leaveOverlay();
      openDraftInEditor(nav, firstId, firstDesign);
    } catch (e) {
      if (isErrorWithCode(e) && e.code === errorCodes.OPERATION_CANCELED) return;
      toast.show(e instanceof Error ? `导入失败：${e.message}` : '导入失败', 'err');
    } finally {
      setImportBusy(false);
    }
  }, [nav, toast]);

  const cardWidth = (width - space.screenPadding * 2 - space.m) / 2;
  const previewSize = Math.max(96, Math.round(cardWidth - space.l));

  return (
    <Animated.View style={[{flex: 1}, {paddingTop: insets.top}]}>
      <ScrollView
        style={styles.root}
        contentContainerStyle={[styles.body, {paddingTop: 8, paddingBottom: insets.bottom + (embedded ? 24 : 100)}]}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled">
        <View style={styles.headRow}>
          <View>
            <Text variant="headline" weight="700">
              创作中心
            </Text>
            <Text variant="caption" color="muted" style={styles.sub}>
              {drafts.length} 份草稿 · 点一份进入编辑
            </Text>
          </View>
          {selectMode ? (
            <View style={{flexDirection: 'row', gap: 8}}>
              <Pressable onPress={() => {setSelectMode(false); setSelected([]);}} style={styles.homePill}>
                <Text variant="label" weight="600" color="muted">取消</Text>
              </Pressable>
              <Pressable
                onPress={async () => {
                  for (const id of selected) await deleteDraft(id);
                  setDrafts(await listDrafts());
                  setSelected([]);
                  setSelectMode(false);
                  toast.show(`已删除 ${selected.length} 份草稿`, 'ok');
                }}
                style={styles.homePill}>
                <Text variant="label" weight="700" color="err">删除 {selected.length}</Text>
              </Pressable>
            </View>
          ) : (
            <View style={{flexDirection: 'row', gap: 8}}>
              {drafts.length ? (
                <Pressable onPress={() => setSelectMode(true)} scaleTo={0.94} style={styles.homePill}>
                  <Icon name="check" size={14} color="muted" />
                  <Text variant="label" weight="600" color="muted" style={styles.homePillText}>
                    选择
                  </Text>
                </Pressable>
              ) : null}
              <Pressable
                onPress={() => {
                  if (embedded) {
                    onClose?.();
                    return;
                  }
                  nav.navigate('Tabs', {screen: 'Home'});
                }}
                scaleTo={0.94}
                style={styles.homePill}>
                <Icon name={embedded ? 'close' : 'dial'} size={14} color="muted" />
                <Text variant="label" weight="600" color="muted" style={styles.homePillText}>
                  {embedded ? '关闭' : '回表盘页'}
                </Text>
              </Pressable>
            </View>
          )}
        </View>

        <Pressable
          onPress={() => setModeOpen(true)}
          scaleTo={0.985}
          style={styles.startBanner}
          accessibilityLabel="开始创作：简易编辑器或完整编辑器">
          <View style={styles.startIcon}>
            <Icon name="plus" size={22} color="onAccent" strokeWidth={2.2} />
          </View>
          <View style={styles.startMeta}>
            <Text variant="secondary" weight="700" color="onAccent">
              开始创作
            </Text>
            <Text variant="label" color="onAccent" style={styles.startSub}>
              简易编辑器 / 完整编辑器
            </Text>
          </View>
        </Pressable>

        <Pressable
          onPress={() => setImportPickOpen(true)}
          scaleTo={0.985}
          style={styles.importBanner}
          accessibilityLabel="从素材导入">
          <View style={styles.importIcon}>
            <Icon name="download" size={20} color="accent" />
          </View>
          <View style={styles.importMeta}>
            <Text variant="secondary" weight="700">
              导入素材
            </Text>
            <Text variant="label" color="muted2" style={styles.startSub}>
              官方模板 / 官方表盘 / 外部链接 / 外部草稿
            </Text>
          </View>
        </Pressable>

        <View style={styles.filterRow}>
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="搜索草稿名称"
            placeholderTextColor={colors.muted2}
            style={styles.search}
          />
          <Pressable
            onPress={() => setSort(s => (s === 'recent' ? 'name' : 'recent'))}
            scaleTo={0.96}
            style={styles.sortPill}
            accessibilityLabel="切换排序">
            <Text variant="label" weight="600" color="muted">
              {sort === 'recent' ? '最近更新' : '按名称'}
            </Text>
            <Icon name="chevronDown" size={14} color="muted" />
          </Pressable>
        </View>

        {list.length ? (
          <View style={styles.grid}>
            {list.map(d => {
              const target = targetById(d.targetId);
              /* FX-2237ay：列表只用索引元数据（不再把每份草稿几 MB 的设计读出来）；
                 预览用保存好的封面，没有封面就静态占位。 */
              const advanced = d.editorMode === 'advanced';
              const elementCount = d.elements ?? 0;
              return (
                <Pressable
                  key={d.id}
                  onPress={() => {
                    if (selectMode) {
                      setSelected(prev => prev.includes(d.id) ? prev.filter(x => x !== d.id) : [...prev, d.id]);
                      return;
                    }
                    leaveOverlay();
                    mark(`nav:${advanced ? 'EditorPro' : 'Wizard'}:${d.id}`);
                    nav.navigate(advanced ? 'EditorPro' : 'Wizard', {designId: d.id, fromCreate: true});
                  }}
                  onLongPress={() => {
                    setSelectMode(true);
                    setSelected(prev => prev.includes(d.id) ? prev : [...prev, d.id]);
                  }}
                  scaleTo={0.985}
                  style={[styles.draftCard, {width: cardWidth}, selectMode && selected.includes(d.id) && {borderWidth: 2, borderColor: colors.accent}]}>
                  {selectMode ? (
                    <View style={styles.selectMark}>
                      <Icon name={selected.includes(d.id) ? 'check' : 'plus'} size={14} color={selected.includes(d.id) ? 'onAccent' : 'muted2'} />
                    </View>
                  ) : null}
                  <View style={styles.draftPreview}>
                    {d.coverUri ? (
                      <Image
                        source={{uri: d.coverUri}}
                        style={{width: previewSize, height: previewSize, borderRadius: previewSize / 2}}
                        resizeMode="cover"
                      />
                    ) : (
                      <View
                        style={{
                          width: previewSize,
                          height: previewSize,
                          borderRadius: previewSize / 2,
                          backgroundColor: colors.panel2,
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}>
                        <Icon name={advanced ? 'sliders' : 'dial'} size={26} color="muted2" />
                      </View>
                    )}
                  </View>
                  <Pressable
                    onPress={() => nav.navigate('Drafts')}
                    scaleTo={0.9}
                    style={styles.draftMore}
                    accessibilityLabel="草稿菜单">
                    <Icon name="more" size={16} color="muted2" />
                  </Pressable>
                  <Text variant="secondary" weight="600" numberOfLines={1} style={styles.draftName}>
                    {d.name}
                  </Text>
                  <Text variant="label" color="muted2" numberOfLines={1}>
                    {advanced ? '完整编辑器' : '简易编辑器'} · {elementCount} 个元素
                  </Text>
                  <Text variant="label" color="muted2">
                    {dateText(d.updatedAt)} · {target.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ) : (
          <View style={styles.empty}>
            <Text variant="caption" color="muted2" align="center">
              {query ? '没有匹配的草稿。' : '还没有草稿。点上面的「开始创作」做第一块表。'}
            </Text>
            <Button label="开始创作" variant="secondary" onPress={() => setModeOpen(true)} />
          </View>
        )}

      </ScrollView>

      {/* 「新建表盘」只有两套编辑器：简易编辑器 / 完整编辑器。
          「从空白一步一步开始」「从模板开始」「修改官方表盘」这些说法全部去掉 ——
          模板与官方表盘是**素材来源**，放在下面的「从外部导入 → 官方模板与表盘」里，
          挑完再用「用哪个编辑器打开？」问一次，全 App 也只有那两套。 */}
      <Sheet visible={modeOpen} onClose={() => setModeOpen(false)} heightRatio={0.52}>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700">
            新建表盘
          </Text>
          <Text variant="caption" color="muted" style={styles.sheetHint}>
            用哪个编辑器打开？
          </Text>
          {/* FX-2237cm：视觉上先引导「简易编辑器」；完整编辑器弱化成次要入口。 */}
          <Pressable
            onPress={() => {
              setModeOpen(false);
              afterClose(() => {
                leaveOverlay();
                nav.navigate('Wizard', {fromCreate: true});
              });
            }}
            scaleTo={0.98}
            style={[styles.modeRow, styles.modeRowPrimary]}>
            <View style={[styles.modeIcon, styles.modeIconPrimary]}>
              <Icon name="dial" size={22} color="onAccent" />
            </View>
            <View style={styles.modeMeta}>
              <View style={{flexDirection: 'row', alignItems: 'center', gap: 6}}>
                <Text variant="secondary" weight="800">
                  简易编辑器
                </Text>
                <View style={styles.modeBadge}>
                  <Text variant="label" weight="800" color="accent">推荐</Text>
                </View>
              </View>
              <Text variant="label" color="muted2" style={styles.modeDesc}>
                8 步向导，边看边改；官方字体和背景都会带过去。
              </Text>
            </View>
            <Icon name="chevronRight" size={16} color="accent" />
          </Pressable>
          <Pressable
            onPress={() => {
              setModeOpen(false);
              afterClose(() => {
                leaveOverlay();
                nav.navigate('EditorPro', {fromCreate: true});
              });
            }}
            scaleTo={0.98}
            style={styles.modeRow}>
            <View style={[styles.modeIcon, styles.modeIconQuiet]}>
              <Icon name="sliders" size={20} color="muted" />
            </View>
            <View style={styles.modeMeta}>
              <Text variant="secondary" weight="600" color="muted">
                完整编辑器
              </Text>
              <Text variant="label" color="muted2" style={styles.modeDesc}>
                全部页签 + 原始键，适合深度调整（进阶）。
              </Text>
            </View>
            <Icon name="chevronRight" size={16} color="muted2" />
          </Pressable>
          <Button label="取消" variant="ghost" onPress={() => setModeOpen(false)} full style={styles.sheetGap} />
        </View>
      </Sheet>

      {/* 先问「从哪里开始」，再去编辑器 —— 不再先进工具再弹框。
          官方模板 / 官方表盘是素材来源，不是第三套编辑器；挑完统一问「用哪个编辑器打开？」。 */}
      <Sheet visible={importPickOpen} onClose={() => setImportPickOpen(false)} heightRatio={0.62}>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700">
            从哪里开始
          </Text>
          <Text variant="caption" color="muted" style={styles.sheetHint}>
            选好来源后，用简易 / 完整编辑器打开。
          </Text>
          <View style={styles.importPickList}>
            {[
              {
                key: 'editable',
                label: '官方模板',
                hint: '挑一款现成的改',
                icon: 'layers' as const,
                run: () => {
                  setImportPickOpen(false);
                  afterClose(() => void openGallery('editable'));
                },
              },
              {
                key: 'official',
                label: '官方表盘',
                hint: '把成品改成自己的',
                icon: 'dial' as const,
                run: () => {
                  setImportPickOpen(false);
                  afterClose(() => void openGallery('official'));
                },
              },
              {
                key: 'link',
                label: '外部链接',
                hint: '分享链接 / 作品 key',
                icon: 'cloud' as const,
                run: () => {
                  setImportPickOpen(false);
                  afterClose(() => setImportLinkOpen(true));
                },
              },
              {
                key: 'draft',
                label: '外部草稿',
                hint: '.corosface 文件',
                icon: 'download' as const,
                run: () => {
                  setImportPickOpen(false);
                  setTimeout(() => void importBundleNow(), 550);
                },
              },
              {
                key: 'zip',
                label: '外部 ZIP',
                hint: '.zip 文件 / 地址',
                icon: 'folder' as const,
                run: () => {
                  setImportPickOpen(false);
                  afterClose(() => setImportZipOpen(true));
                },
              },
            ].map(item => (
              <Pressable
                key={item.key}
                accessibilityRole="button"
                accessibilityLabel={`${item.label}：${item.hint}`}
                onPress={item.run}
                scaleTo={0.98}
                style={styles.importRow}>
                <View style={styles.importRowIcon}>
                  <Icon name={item.icon} size={19} color="muted" />
                </View>
                <View style={{flex: 1, minWidth: 0}}>
                  <Text variant="secondary" weight="600">{item.label}</Text>
                  <Text variant="label" color="muted2" numberOfLines={1}>{item.hint}</Text>
                </View>
                <Icon name="chevronRight" size={16} color="muted2" />
              </Pressable>
            ))}
            <Button label="取消" variant="ghost" full onPress={() => setImportPickOpen(false)} />
          </View>
        </View>
      </Sheet>

      {/* 外部 ZIP：地址也在创作中心里输入，不在编辑器里再弹一次。 */}
      <Sheet visible={importZipOpen} onClose={() => setImportZipOpen(false)} heightRatio={0.45}>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700">
            从外部 ZIP
          </Text>
          <Text variant="caption" color="muted" style={styles.sheetHint}>
            粘贴 ZIP 地址（例如旧稿下载链接），解析后直接打开。
          </Text>
          <TextInput
            value={importZipUrl}
            onChangeText={setImportZipUrl}
            placeholder="https://.../design.zip"
            placeholderTextColor={colors.muted2}
            autoCapitalize="none"
            autoCorrect={false}
            style={styles.importLinkInput}
          />
          <View style={styles.importPickList}>
            <Button label="解析并打开" full disabled={!importZipUrl.trim()} onPress={commitImportZip} />
            <Button label="取消" variant="ghost" full onPress={() => setImportZipOpen(false)} />
          </View>
        </View>
      </Sheet>
      <Sheet visible={importLinkOpen} onClose={() => setImportLinkOpen(false)} heightRatio={0.45}>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700">
            从外部链接导入
          </Text>
          <Text variant="caption" color="muted" style={styles.sheetHint}>
            粘贴 COROS 分享链接，或本站作品 key（例如 https://pyyl.club/#d=xxx）。
          </Text>
          <TextInput
            value={importText}
            onChangeText={setImportText}
            placeholder="作品链接 / key"
            placeholderTextColor={colors.muted2}
            autoCapitalize="none"
            style={styles.importLinkInput}
          />
          <View style={styles.importPickList}>
            <Button label="导入并打开" full disabled={!importText.trim()} onPress={commitImportLink} />
            <Button label="取消" variant="ghost" full onPress={() => setImportLinkOpen(false)} />
          </View>
        </View>
      </Sheet>

      {/* FX-2237l：官方模板 / 官方表盘改成整屏面板。
          以前 heightRatio=0.86，屏幕顶部会留一大条空白（站长截图圈出的那块）；
          现在铺满 + 顶部让出状态栏，列表从标题下面直接开始。 */}
      <Sheet visible={galleryOpen} onClose={() => setGalleryOpen(false)} heightRatio={1} panEnabled={false} grabber={false}>
        <View style={[styles.sheetBody, styles.galleryBody, {paddingTop: insets.top + space.s, paddingBottom: insets.bottom + space.s}]}>
          <View style={styles.galleryHead}>
            <View style={styles.galleryHeadText}>
              <Text variant="headline" weight="700">
                {catalog === 'editable' ? '官方模板' : '官方表盘'}
              </Text>
              <Text variant="label" color="muted2">
                {targetLabel} · 挑完再用简易 / 完整编辑器打开
              </Text>
            </View>
            <Button label="关闭" variant="ghost" size="small" onPress={() => setGalleryOpen(false)} />
          </View>
          {/* FX-2237as（站长 2026-12-13）：机型不再平铺左右横滑，收进一个按钮，点开再选。 */}
          <Pressable
            onPress={() => setGalleryModelOpen(open => !open)}
            scaleTo={0.98}
            accessibilityLabel={`切换机型，当前 ${targetLabel}`}
            style={styles.modelCurrent}>
            <View style={styles.modelCurrentMain}>
              <Icon name="dial" size={16} color="muted" />
              <Text variant="caption" weight="700" numberOfLines={1} style={styles.modelCurrentLabel}>
                {targetLabel}
              </Text>
            </View>
            <View style={styles.modelCurrentMeta}>
              <Text variant="label" color="muted2">
                {galleryModelOpen ? '收起' : '换机型'}
              </Text>
              <Icon name={galleryModelOpen ? 'chevronUp' : 'chevronDown'} size={14} color="muted2" />
            </View>
          </Pressable>
          {galleryModelOpen ? (
            <View style={styles.modelWrap}>
              {WATCH_TARGETS.map(t => {
                const on = activeModelId === t.id;
                return (
                  <Pressable
                    key={t.id}
                    onPress={() => {
                      setGalleryModelId(t.id);
                      setGalleryModelOpen(false);
                      void openGallery(catalog, t.id);
                    }}
                    style={[styles.modelChip, on && styles.modelChipOn]}>
                    <Text variant="label" weight={on ? '700' : '600'} color={on ? 'accent' : 'muted'}>
                      {t.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}
          {galleryLoading ? (
            /* 扫光骨架：一行 3 个，和真实卡片同尺寸（卡片宽已含 6px 内边距）。 */
            <ScrollView style={styles.galleryList} showsVerticalScrollIndicator={false} contentContainerStyle={styles.galleryScroll}>
              <View style={styles.galleryGrid3}>
                {Array.from({length: 6}).map((_, index) => (
                  <View key={index} style={[styles.galleryCardSkeleton, {width: galleryTile}]}>
                    <Skeleton width="100%" height={galleryTile - 12} borderRadius={radius.md} />
                    <Skeleton width="70%" height={10} style={{marginTop: 6}} />
                  </View>
                ))}
              </View>
            </ScrollView>
          ) : galleryError ? (
            <Text variant="caption" color="err" style={styles.galleryStatus}>
              {galleryError}
            </Text>
          ) : !galleryItems.length ? (
            <Text variant="caption" color="muted2" style={styles.galleryStatus}>
              没有可用的{catalog === 'editable' ? '模板' : '官方表盘'}。
            </Text>
          ) : (
            /* 一行 3 个 + 虚拟化：几百张卡片也只有屏幕内的预览留在显存里。 */
            <FlatList
              data={galleryItems}
              keyExtractor={item => item.key}
              numColumns={3}
              columnWrapperStyle={styles.galleryRow}
              style={styles.galleryList}
              contentContainerStyle={styles.galleryScroll}
              showsVerticalScrollIndicator={false}
              initialNumToRender={6}
              maxToRenderPerBatch={6}
              windowSize={7}
              removeClippedSubviews={false}
              viewabilityConfig={viewabilityConfig}
              onViewableItemsChanged={onViewableItemsChanged}
              renderItem={({item}) => (
                <Pressable
                  onPress={() => void importItem(item)}
                  scaleTo={0.97}
                  style={[styles.galleryCard, {width: galleryTile}]}>
                  <View style={[styles.galleryImgBox, {height: galleryTile - 12}]}>
                    {item.previewUrl ? (
                      <Image source={{uri: item.previewUrl}} style={styles.galleryImg} resizeMode="contain" />
                    ) : item.previewFailed ? (
                      <View style={styles.galleryImgEmpty}>
                        <Icon name="dial" size={24} color="muted2" />
                      </View>
                    ) : (
                      <Skeleton width="100%" height={galleryTile - 12} borderRadius={radius.sm} />
                    )}
                    {importingKey === item.key ? (
                      <View style={styles.galleryImportMask}>
                        <ImportRing />
                        <Text variant="label" color="accent" style={styles.importRingLabel}>
                          {importingStage === 'prepare' ? '正在解析…' : '正在下载…'}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                  <Text variant="label" weight="600" numberOfLines={1} style={styles.galleryName}>
                    {item.name}
                  </Text>
                </Pressable>
              )}
            />
          )}
        </View>
      </Sheet>
      {/* FX-2237q / FX-2237u：导入完成后选完整 / 简易编辑器 —— 简易 = 8 步向导。 */}
      <Sheet visible={Boolean(editorChoice)} onClose={() => setEditorChoice(null)} heightRatio={0.44}>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700">用哪个编辑器打开？</Text>
          <Text variant="caption" color="muted" style={styles.sheetHint}>
            简易编辑器是 8 步向导，逐步改这块表盘；完整编辑器直接进画布，所有键都能调。
          </Text>
          <Pressable
            onPress={chooseFullEditor}
            scaleTo={0.98}
            style={styles.modeRow}>
            <View style={styles.modeIcon}>
              <Icon name="sliders" size={22} color="accent" />
            </View>
            <View style={styles.modeMeta}>
              <Text variant="secondary" weight="700">完整编辑器</Text>
              <Text variant="label" color="muted2" style={styles.modeDesc}>
                全部页签 + 原始键，适合深度调整。
              </Text>
            </View>
            <Icon name="chevronRight" size={16} color="muted2" />
          </Pressable>
          <Pressable
            onPress={chooseSimpleEditor}
            scaleTo={0.98}
            style={styles.modeRow}>
            <View style={styles.modeIcon}>
              <Icon name="dial" size={22} color="accent" />
            </View>
            <View style={styles.modeMeta}>
              <Text variant="secondary" weight="700">简易编辑器</Text>
              <Text variant="label" color="muted2" style={styles.modeDesc}>
                步骤式修改这块表盘；官方字体和背景会一起带过去。
              </Text>
            </View>
            <Icon name="chevronRight" size={16} color="muted2" />
          </Pressable>
          <Button label="取消" variant="ghost" onPress={() => setEditorChoice(null)} full style={styles.sheetGap} />
        </View>
      </Sheet>
      <AccountLoginSheet
        visible={loginOpen}
        hint={loginHint}
        onClose={() => setLoginOpen(false)}
        onLoggedIn={() => {
          setLoginOpen(false);
          void openGallery(catalog, activeModelId);
        }}
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  body: {paddingHorizontal: space.screenPadding, paddingTop: space.xxl, paddingBottom: 40},
  headRow: {flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between'},
  sub: {marginTop: 2},
  selectMark: {position: 'absolute', top: 8, left: 8, zIndex: 3, width: 24, height: 24, borderRadius: 12, backgroundColor: colors.accentSoft, alignItems: 'center', justifyContent: 'center'},
  homePill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.m,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  homePillText: {marginLeft: space.xs},
  startBanner: {
    marginTop: space.l,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.accent,
    borderRadius: radius.xl,
    padding: space.l,
    ...shadow.sm,
  },
  startIcon: {
    width: 46,
    height: 46,
    borderRadius: 14,
    backgroundColor: 'rgba(255,255,255,0.22)',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: space.m,
  },
  startMeta: {flex: 1},
  startSub: {marginTop: 2, opacity: 0.85},
  importBanner: {
    marginTop: space.m,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.panel,
    borderRadius: radius.xl,
    padding: space.l,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  importIcon: {
    width: 46,
    height: 46,
    borderRadius: 14,
    backgroundColor: colors.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: space.m,
  },
  importMeta: {flex: 1},
  notice: {
    marginTop: space.m,
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    padding: space.m,
    borderLeftWidth: 3,
  },
  noticeHeart: {borderLeftColor: colors.accent},
  noticeOk: {borderLeftColor: colors.ok},
  noticeIcon: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: space.m,
  },
  noticeIconOk: {backgroundColor: 'rgba(31,122,77,0.10)'},
  noticeText: {flex: 1, lineHeight: 20},
  filterRow: {flexDirection: 'row', alignItems: 'center', marginTop: space.l, gap: space.s},
  search: {
    flex: 1,
    height: 42,
    borderRadius: radius.md,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    paddingHorizontal: space.m,
    color: colors.text,
  },
  sortPill: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 42,
    paddingHorizontal: space.m,
    borderRadius: radius.md,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  grid: {flexDirection: 'row', flexWrap: 'wrap', gap: space.m, marginTop: space.m},
  draftCard: {
    backgroundColor: colors.panel,
    borderRadius: radius.xl,
    padding: space.m,
    ...shadow.sm,
  },
  draftPreview: {alignItems: 'center', justifyContent: 'center', marginBottom: space.m},
  draftProPreview: {
    width: 96,
    height: 96,
    borderRadius: 48,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentSoft,
    borderWidth: 1,
    borderColor: colors.line,
  },
  /* FX-2237ap：没有封面时用静态占位，不再在列表里现算一张表盘。 */
  draftProEmpty: {backgroundColor: colors.panel2},
  draftMore: {position: 'absolute', top: space.s, right: space.s, width: 28, height: 28, alignItems: 'center', justifyContent: 'center'},
  draftName: {marginBottom: 2},
  empty: {paddingVertical: space.xxl, alignItems: 'center', gap: space.m},
  sheetBody: {paddingHorizontal: space.xl, paddingTop: space.l, paddingBottom: space.xl},
  /* 预览列表用 FlatList 虚拟化，必须让容器吃满面板剩余高度。 */
  galleryBody: {flex: 1},
  sheetHint: {marginTop: 4, marginBottom: space.m},
  sheetGap: {marginTop: space.m},
  importRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.m,
    paddingVertical: 12,
    paddingHorizontal: space.m,
    borderRadius: radius.md,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  importRowIcon: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.sand,
  },
  importPickList: {marginTop: space.s, gap: space.s},
  importLinkInput: {
    marginTop: space.s,
    height: 48,
    borderRadius: radius.md,
    paddingHorizontal: space.m,
    backgroundColor: colors.panel2,
    color: colors.text,
  },
  modeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.m,
    padding: space.m,
    borderRadius: radius.lg,
    backgroundColor: colors.panel2,
    marginBottom: space.s,
  },
  modeRowMuted: {opacity: 0.72},
  /* FX-2237cm：简易编辑器是主入口；完整编辑器弱化。 */
  modeRowPrimary: {backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.accent},
  modeIconPrimary: {backgroundColor: colors.accent},
  modeIconQuiet: {backgroundColor: colors.sand},
  modeBadge: {paddingHorizontal: 8, paddingVertical: 1, borderRadius: radius.pill, backgroundColor: colors.accentPill},
  modeIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentSoft,
  },
  modeIconMuted: {backgroundColor: colors.line},
  modeMeta: {flex: 1, minWidth: 0},
  modeDesc: {marginTop: 2, lineHeight: 16},
  galleryHead: {flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: space.m},
  galleryHeadText: {flex: 1, minWidth: 0},
  galleryStatus: {paddingVertical: space.xl, textAlign: 'center'},
  galleryList: {flex: 1},
  galleryScroll: {paddingTop: 4, paddingBottom: space.xl, gap: space.s, justifyContent: 'flex-start'},
  galleryRow: {gap: space.s},
  galleryGrid3: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s},
  galleryCard: {
    /* FX-2234：显式宽度由 galleryTile + padding 决定（见组件里 style 数组），
       这里不再用 flex:1 / 百分比 —— 那会在 FlatList 行里被压成一条细线。 */
    backgroundColor: colors.panel,
    borderRadius: radius.md,
    padding: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  galleryCardSkeleton: {
    backgroundColor: colors.panel,
    borderRadius: radius.md,
    padding: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  galleryImg: {width: '100%', height: '100%'},
  galleryImgBox: {
    width: '100%',
    borderRadius: radius.sm,
    overflow: 'hidden',
    backgroundColor: colors.panel2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  galleryImportMask: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 6,
    borderRadius: radius.sm,
    backgroundColor: colors.veil,
  },
  importRing: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 3,
    borderColor: colors.line2,
    borderTopColor: colors.accent,
    borderRightColor: colors.accent,
  },
  importRingLabel: {marginTop: 8},
  galleryName: {marginTop: 4, textAlign: 'center'},
  /* FX-2237as：机型收进一个按钮；点开是换行的胶囊列表（不再左右横滑）。 */
  modelCurrent: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.s,
    marginTop: space.s,
    paddingHorizontal: space.m,
    paddingVertical: 9,
    borderRadius: radius.md,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  modelCurrentMain: {flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, minWidth: 0},
  modelCurrentLabel: {flex: 1, minWidth: 0},
  modelCurrentMeta: {flexDirection: 'row', alignItems: 'center', gap: 4},
  modelWrap: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s, paddingTop: space.s},
  modelRow: {paddingTop: space.s, gap: space.s, paddingRight: space.l},
  modelChip: {
    paddingHorizontal: space.m,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  modelChipOn: {backgroundColor: colors.accentSoft, borderColor: colors.accent},
  galleryImgEmpty: {width: '100%', height: '100%', alignItems: 'center', justifyContent: 'center'},
  steps: {marginTop: space.xl},
  sectionTitle: {marginBottom: space.m},
  stepRow: {flexDirection: 'row', alignItems: 'center', paddingVertical: space.s},
  stepNum: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: colors.panel2,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: space.m,
  },
  stepMeta: {flex: 1},
});
