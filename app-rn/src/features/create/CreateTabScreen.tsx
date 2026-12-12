import React, {useCallback, useMemo, useRef, useState} from 'react';
import {FlatList, Image, ScrollView, StyleSheet, TextInput, View, useWindowDimensions} from 'react-native';
import Animated from 'react-native-reanimated';
import {useFocusEffect, useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, radius, shadow, space} from '../../design/tokens';
import type {Draft, EditorDesign} from '../../domain/types';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Button} from '../../ui/Button';
import {Icon} from '../../ui/Icon';
import {Sheet} from '../../ui/Sheet';
import {Skeleton} from '../../ui/Skeleton';
import {useToast} from '../../ui/Toast';
import {AccountLoginSheet} from '../../components/AccountLoginSheet';
import {auth} from '../../ble/auth';
import {WatchCanvas} from '../editor/canvas/WatchCanvas';
import {deleteDraft, readDrafts, saveDraft} from '../../data/local/drafts';
import {pick, keepLocalCopy, isErrorWithCode, errorCodes} from '@react-native-documents/picker';
import RNFS from 'react-native-fs';
import {accountCall, accountGetDataUrl} from '../../web/account/client';
import {targetById} from '../editor/wizard/createDesign';
import {WATCH_TARGETS} from '../../domain/fixtures';
import {createProject} from '../../editor-core';
import {saveProProject} from '../../data/local/proProject';
import {entriesFromSourceFiles} from '../../data/remote/officialEntries';
import {ProCanvas} from '../editor-pro/ProCanvas';
import {buildScene, createBlankProject} from '../../editor-core';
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


/** 完整模式草稿缩略图：用 scene 真渲染（与编辑器同一套几何）。 */
function ProDraftThumb({design, size}: {design: any; size: number}) {
  const scene = React.useMemo(() => {
    try {
      return buildScene(createBlankProject({design}), {target: 120, withImages: false});
    } catch {
      return null;
    }
  }, [design]);
  if (!scene) return <View style={[styles.draftProPreview, {width: size, height: size}]} />;
  return (
    <View pointerEvents="none">
      <ProCanvas scene={scene} size={size} selectedId={null} zoom={1} onSelect={() => {}} onDragEnd={() => {}} onZoom={() => {}} />
    </View>
  );
}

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
  const [drafts, setDrafts] = useState<Draft[]>([]);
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
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [galleryModelId, setGalleryModelId] = useState('');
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
  const galleryReq = useRef(0);
  const activeModelId = galleryModelId || bleSession.connected?.target?.id || 'pace-4';
  const targetLabel = targetById(activeModelId)?.label || 'PACE 4';
  /* FX-2179：列表改成一行 3 个（网页端同款密度）；预览框按三列宽度算，不再整屏一张。 */
  /* FX-2234：三列等宽 —— 可用宽 = 屏宽 - 两侧留白 - 两个列间距；卡片再留 12px 内边距给文字。 */
  const galleryTile = Math.max(72, Math.floor((width - space.xl * 2 - space.s * 2) / 3));

  useFocusEffect(
    useCallback(() => {
      void readDrafts().then(setDrafts);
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
            /* 先用 App 已经固化的高驰 token 重新建立服务器侧会话，成功就再查一次。 */
            const adopted = await auth.adoptBackend().catch(() => false);
            if (adopted && !retried) {
              void openGallery(kind, modelId, true);
              return;
            }
            setGalleryError(
              adopted
                ? '高驰授权刚刚刷新过，但目录还是没读出来，请稍后再试。'
                : '高驰授权已失效：请到「我的 → 高驰账号」重新登录一次（登录后会自动记住）。',
            );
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

  /* 预览要带 Bearer：<Image> 不会带 token，滚到可见时才取成 data URL。
     `fit=1` 让服务端按内容外框裁掉留白，表盘在卡片里填满。 */
  const previewBusy = useRef<Set<string>>(new Set());
  const fetchPreview = useCallback(async (item: GalleryItem) => {
    const p = item.previewPath;
    if (!p || item.previewUrl || item.previewFailed || previewBusy.current.has(item.key)) return;
    const req = galleryReq.current;
    previewBusy.current.add(item.key);
    try {
      const url = p.startsWith('/') ? await accountGetDataUrl(withFit(p)) : p;
      if (req !== galleryReq.current) return;
      setGalleryItems(items => items.map(it => (it.key === item.key ? {...it, previewUrl: url} : it)));
    } catch {
      if (req !== galleryReq.current) return;
      setGalleryItems(items => items.map(it => (it.key === item.key ? {...it, previewFailed: true} : it)));
    } finally {
      previewBusy.current.delete(item.key);
    }
  }, []);
  const fetchPreviewRef = useRef(fetchPreview);
  fetchPreviewRef.current = fetchPreview;
  const viewabilityConfig = useRef({itemVisiblePercentThreshold: 10}).current;
  const onViewableItemsChanged = useRef(
    (info: {viewableItems: Array<{item: GalleryItem; isViewable?: boolean}>}) => {
      for (const v of info.viewableItems) {
        if (v.isViewable !== false) void fetchPreviewRef.current(v.item);
      }
    },
  ).current;

  const importItem = useCallback(
    async (item: GalleryItem) => {
      setImportingKey(item.key);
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
        const flattened = layoutBroken && Boolean(item.previewUrl);
        const baseDesign = flattened
          ? {
              ...design,
              components: [],
              background: {...(design.background ?? {}), color: '#000000', opacity: 1, dataUri: item.previewUrl},
            }
          : design;
        const withBackground = flattened
          ? {...baseDesign, targetId}
          : background?.dataUrl
            ? {...baseDesign, targetId, background: {...(baseDesign.background ?? {}), dataUri: background.dataUrl}}
            : {...baseDesign, targetId};
        const entries = entriesFromSourceFiles(res.body.sourceFiles as any[], dir);
        const id = `pro-${Date.now().toString(36)}`;
        const name = item.name || '官方表盘';
        await saveProProject(id, createProject({entries, design: withBackground, name}));
        await saveDraft({
          id,
          name,
          targetId,
          updatedAt: new Date().toISOString(),
          design: withBackground as any,
          editorMode: 'advanced',
        });
        if (flattened) {
          toast.show('这款官方表盘的位置信息无法完整还原，已按封面作为底图打开；可以继续添加元素。', 'normal');
        }
        setGalleryOpen(false);
        setModeOpen(false);
        afterClose(() => nav.navigate('EditorPro', {designId: id}));
      } catch (e) {
        toast.show(e instanceof Error ? e.message : '导入失败', 'err');
      } finally {
        setImportingKey('');
      }
    },
    [catalog, nav, targetLabel, toast],
  );

  const commitImportLink = useCallback(() => {
    const raw = importText.trim();
    if (!raw) return;
    const m = raw.match(/[#&]d=([^&]+)/);
    let key = raw;
    if (m) {
      try { key = decodeURIComponent(m[1]); } catch {}
    }
    setImportLinkOpen(false);
    setImportText('');
    nav.navigate('Editor', {designId: key});
  }, [importText, nav]);

  /* FX-2175：ZIP 的地址在创作中心里输入，解析/导入在编辑器里自动完成，
     不再「先打开编辑器、再弹输入框」。 */
  const commitImportZip = useCallback(() => {
    const url = importZipUrl.trim();
    if (!url) return;
    setImportZipOpen(false);
    setImportZipUrl('');
    nav.navigate('Editor', {openPackageUrl: url});
  }, [importZipUrl, nav]);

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
        if (!firstId) firstId = String(row.id);
        added += 1;
      }
      if (!added) throw new Error('这份备份里没有可导入的草稿');
      toast.show(`已导入 ${added} 份草稿`, 'ok');
      nav.navigate('Editor', {designId: firstId});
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
                  setDrafts(await readDrafts());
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
          accessibilityLabel="开始创作：选择简易模式或完整模式">
          <View style={styles.startIcon}>
            <Icon name="plus" size={22} color="onAccent" strokeWidth={2.2} />
          </View>
          <View style={styles.startMeta}>
            <Text variant="secondary" weight="700" color="onAccent">
              开始创作
            </Text>
            <Text variant="label" color="onAccent" style={styles.startSub}>
              从空白或样式开始
            </Text>
          </View>
        </Pressable>

        <Pressable
          onPress={() => setImportPickOpen(true)}
          scaleTo={0.985}
          style={styles.importBanner}
          accessibilityLabel="从外部导入">
          <View style={styles.importIcon}>
            <Icon name="download" size={20} color="accent" />
          </View>
          <View style={styles.importMeta}>
            <Text variant="secondary" weight="700">
              从外部导入
            </Text>
            <Text variant="label" color="muted2" style={styles.startSub}>
              外部链接 / 外部草稿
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
              const wizard = d.editorMode === 'wizard';
              /* 完整模式草稿 = 内核 design（components），没有简易模式的 layers；
                 这里只做「安全预览 + 正确入口」，不改简易模式的任何行为。 */
              const advanced = Array.isArray((d.design as any)?.components) && !Array.isArray((d.design as any)?.layers);
              const elementCount = advanced ? (d.design as any).components.length : d.design.layers.length;
              return (
                <Pressable
                  key={d.id}
                  onPress={() => {
                    if (selectMode) {
                      setSelected(prev => prev.includes(d.id) ? prev.filter(x => x !== d.id) : [...prev, d.id]);
                      return;
                    }
                    nav.navigate(advanced ? 'EditorPro' : wizard ? 'Wizard' : 'Editor', {designId: d.id});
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
                    {advanced ? (
                      <ProDraftThumb design={d.design} size={previewSize} />
                    ) : (
                      <WatchCanvas design={d.design} size={previewSize} flat />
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
                    {advanced ? '完整编辑器' : wizard ? '简易模式' : '简易编辑器'} · {elementCount} 个元素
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

      <Sheet visible={modeOpen} onClose={() => setModeOpen(false)} heightRatio={0.62}>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700">
            新建表盘
          </Text>
          <Text variant="caption" color="muted" style={styles.sheetHint}>
            选一个起点，建完直接进编辑。
          </Text>
          <Pressable
            onPress={() => {
              setModeOpen(false);
              afterClose(() => nav.navigate('Wizard'));
            }}
            scaleTo={0.98}
            style={styles.modeRow}>
            <View style={styles.modeIcon}>
              <Icon name="clock" size={22} color="accent" />
            </View>
            <View style={styles.modeMeta}>
              <Text variant="secondary" weight="700">
                从空白开始
              </Text>
              <Text variant="label" color="muted2" style={styles.modeDesc}>
                一页一页跟着走，走完就有一块表盘。
              </Text>
            </View>
            <Icon name="chevronRight" size={16} color="muted2" />
          </Pressable>
          <Pressable
            onPress={() => {
              setModeOpen(false);
              afterClose(() => void openGallery('editable'));
            }}
            scaleTo={0.98}
            style={styles.modeRow}>
            <View style={styles.modeIcon}>
              <Icon name="layers" size={22} color="accent" />
            </View>
            <View style={styles.modeMeta}>
              <Text variant="secondary" weight="700">
                从模板开始
              </Text>
              <Text variant="label" color="muted2" style={styles.modeDesc}>
                从官方可编辑模板里挑一款，直接改。
              </Text>
            </View>
            <Icon name="chevronRight" size={16} color="muted2" />
          </Pressable>
          <Pressable
            onPress={() => {
              setModeOpen(false);
              afterClose(() => void openGallery('official'));
            }}
            scaleTo={0.98}
            style={styles.modeRow}>
            <View style={styles.modeIcon}>
              <Icon name="dial" size={22} color="accent" />
            </View>
            <View style={styles.modeMeta}>
              <Text variant="secondary" weight="700">
                修改官方表盘
              </Text>
              <Text variant="label" color="muted2" style={styles.modeDesc}>
                从官方成品表盘挑一款，改成自己的。
              </Text>
            </View>
            <Icon name="chevronRight" size={16} color="muted2" />
          </Pressable>
          <Pressable
            onPress={() => {
              setModeOpen(false);
              afterClose(() => nav.navigate('EditorPro'));
            }}
            scaleTo={0.98}
            style={styles.modeRow}>
            <View style={styles.modeIcon}>
              <Icon name="sliders" size={22} color="accent" />
            </View>
            <View style={styles.modeMeta}>
              <Text variant="secondary" weight="700">
                完整编辑器
              </Text>
              <Text variant="label" color="muted2" style={styles.modeDesc}>
                所有元素自己摆，适合有经验的人。
              </Text>
            </View>
            <Icon name="chevronRight" size={16} color="muted2" />
          </Pressable>
          <Button label="取消" variant="ghost" onPress={() => setModeOpen(false)} full style={styles.sheetGap} />
        </View>
      </Sheet>

      {/* 先问「从哪里导入」，再去编辑器 —— 不再先进工具再弹框。 */}
      <Sheet visible={importPickOpen} onClose={() => setImportPickOpen(false)} heightRatio={0.5}>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700">
            从哪里导入
          </Text>
          <Text variant="caption" color="muted" style={styles.sheetHint}>
            选好来源后直接进入编辑器对应的导入面板。
          </Text>
          <View style={styles.importPickList}>
            <Button
              label="外部链接（分享链接 / 作品 key）"
              full
              onPress={() => { setImportPickOpen(false); setImportLinkOpen(true); }}
            />
            <Button
              label={importBusy ? '正在导入…' : '外部草稿（.corosface 文件）'}
              variant="secondary"
              full
              disabled={importBusy}
              onPress={() => void importBundleNow()}
            />
            <Button
              label="外部 ZIP（测试版专用）"
              variant="secondary"
              full
              onPress={() => { setImportPickOpen(false); setImportZipOpen(true); }}
            />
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

      <Sheet visible={galleryOpen} onClose={() => setGalleryOpen(false)} heightRatio={0.86}>
        <View style={[styles.sheetBody, styles.galleryBody]}>
          <View style={styles.galleryHead}>
            <View style={styles.galleryHeadText}>
              <Text variant="headline" weight="700">
                {catalog === 'editable' ? '通过模板开始' : '修改官方表盘'}
              </Text>
              <Text variant="label" color="muted2">
                {targetLabel} · 选择后进入简易模式
              </Text>
            </View>
            <Button label="关闭" variant="ghost" size="small" onPress={() => setGalleryOpen(false)} />
          </View>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.modelRow}>
            {WATCH_TARGETS.map(t => {
              return (
                <Pressable
                  key={t.id}
                  onPress={() => { setGalleryModelId(t.id); void openGallery(catalog, t.id); }}
                  style={[styles.modelChip, activeModelId === t.id && styles.modelChipOn]}>
                  <Text variant="label" weight={activeModelId === t.id ? '700' : '600'} color={activeModelId === t.id ? 'accent' : 'muted'}>
                    {t.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
          {galleryLoading ? (
            /* 扫光骨架：一行 3 个，和真实卡片同尺寸。 */
            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.galleryScroll}>
              <View style={styles.galleryGrid3}>
                {Array.from({length: 6}).map((_, index) => (
                  <View key={index} style={[styles.galleryCardSkeleton, {width: galleryTile + 12}]}>
                    <Skeleton width="100%" height={galleryTile} borderRadius={radius.md} />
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
              windowSize={5}
              removeClippedSubviews
              viewabilityConfig={viewabilityConfig}
              onViewableItemsChanged={onViewableItemsChanged}
              renderItem={({item}) => (
                <Pressable
                  onPress={() => void importItem(item)}
                  scaleTo={0.97}
                  style={[styles.galleryCard, {width: galleryTile + 12}]}>
                  <View style={[styles.galleryImgBox, {height: galleryTile}]}>
                    {item.previewUrl ? (
                      <Image source={{uri: item.previewUrl}} style={styles.galleryImg} resizeMode="contain" />
                    ) : item.previewFailed ? (
                      <View style={styles.galleryImgEmpty}>
                        <Icon name="dial" size={24} color="muted2" />
                      </View>
                    ) : (
                      <Skeleton width="100%" height={galleryTile} borderRadius={radius.sm} />
                    )}
                    {importingKey === item.key ? (
                      <View style={styles.galleryImportMask}>
                        <Text variant="label" color="accent">导入中</Text>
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
  draftMore: {position: 'absolute', top: space.s, right: space.s, width: 28, height: 28, alignItems: 'center', justifyContent: 'center'},
  draftName: {marginBottom: 2},
  empty: {paddingVertical: space.xxl, alignItems: 'center', gap: space.m},
  sheetBody: {paddingHorizontal: space.xl, paddingTop: space.l, paddingBottom: space.xl},
  /* 预览列表用 FlatList 虚拟化，必须让容器吃满面板剩余高度。 */
  galleryBody: {flex: 1},
  sheetHint: {marginTop: 4, marginBottom: space.m},
  sheetGap: {marginTop: space.m},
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
  galleryList: {flex: 1, marginTop: space.s},
  galleryScroll: {paddingTop: space.s, paddingBottom: space.xl, gap: space.s},
  galleryRow: {gap: space.s},
  galleryGrid3: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s, paddingHorizontal: space.xl},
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
    backgroundColor: 'rgba(0,0,0,0.38)',
    borderRadius: radius.sm,
  },
  galleryName: {marginTop: 4, textAlign: 'center'},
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
