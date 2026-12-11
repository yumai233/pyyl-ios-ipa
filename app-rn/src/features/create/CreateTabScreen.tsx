import React, {useCallback, useMemo, useState} from 'react';
import {Image, ScrollView, StyleSheet, TextInput, View, useWindowDimensions} from 'react-native';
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
import {useToast} from '../../ui/Toast';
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
  firmwareType?: string;
};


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
  const [importText, setImportText] = useState('');
  const [importBusy, setImportBusy] = useState(false);
  const [catalog, setCatalog] = useState<'editable' | 'official'>('editable');
  const [galleryItems, setGalleryItems] = useState<GalleryItem[]>([]);
  const [galleryLoading, setGalleryLoading] = useState(false);
  const [galleryError, setGalleryError] = useState('');
  const [importingKey, setImportingKey] = useState('');
  const activeModelId = galleryModelId || bleSession.connected?.target?.id || 'pace-4';
  const targetLabel = targetById(activeModelId)?.label || 'PACE 4';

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
    async (kind: 'editable' | 'official', modelId = activeModelId) => {
      setCatalog(kind);
      setGalleryOpen(true);
      setGalleryLoading(true);
      setGalleryError('');
      setGalleryItems([]);
      const path = `/api/editor/official-faces?model=${encodeURIComponent(modelId)}&catalog=${encodeURIComponent(kind)}`;
      const res = await accountCall('GET', path, undefined, 30000).catch(() => null);
      setGalleryLoading(false);
      if (!res || res.status !== 200 || res.body?.ok !== true) {
        setGalleryError(String(res?.body?.message || (kind === 'official' ? '官方表盘没有读出来，可能需要在网页端登录 COROS。' : '官方模板没有读出来，请稍后再试。')));
        return;
      }
      const raw = Array.isArray(res.body.items) ? (res.body.items as Record<string, unknown>[]) : [];
      const mapped: GalleryItem[] = raw.slice(0, 200).map((it, i) => ({
        key: String(it.key || it.id || i),
        name: String(it.name || it.title || '未命名'),
        previewUrl: '',
        previewPath: String(it.previewUrl || it.preview || ''),
        firmwareType: it.firmwareType ? String(it.firmwareType) : '',
      }));
      /* 预览图需要 Bearer；<Image> 不会带 token，所以先取前 12 张转 data URL。 */
      await Promise.all(
        mapped.slice(0, 12).map(async item => {
          const path = item.previewPath || '';
          if (!path) return;
          item.previewUrl = path.startsWith('/') ? await accountGetDataUrl(path) : path;
        }),
      );
      setGalleryItems(mapped);
    },
    [targetLabel],
  );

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
        const withBackground = background?.dataUrl
          ? {...design, background: {...(design.background ?? {}), dataUri: background.dataUrl}}
          : design;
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
              onPress={() => { setImportPickOpen(false); nav.navigate('Editor', {openSheet: 'importZip'}); }}
            />
            <Button label="取消" variant="ghost" full onPress={() => setImportPickOpen(false)} />
          </View>
        </View>
      </Sheet>

      {/* 外部链接：在创作中心里直接输入，不先进编辑器。 */}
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
        <View style={styles.sheetBody}>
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
            <Text variant="caption" color="muted2" style={styles.galleryStatus}>
              正在读取…
            </Text>
          ) : galleryError ? (
            <Text variant="caption" color="err" style={styles.galleryStatus}>
              {galleryError}
            </Text>
          ) : !galleryItems.length ? (
            <Text variant="caption" color="muted2" style={styles.galleryStatus}>
              没有可用的{catalog === 'editable' ? '模板' : '官方表盘'}。
            </Text>
          ) : (
            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.galleryScroll}>
              <View style={styles.galleryGrid}>
                {galleryItems.map(item => (
                  <Pressable
                    key={item.key}
                    onPress={() => void importItem(item)}
                    scaleTo={0.98}
                    style={styles.galleryCard}>
                    {item.previewUrl ? (
                      <Image source={{uri: item.previewUrl}} style={styles.galleryImg} resizeMode="cover" />
                    ) : (
                      <View style={[styles.galleryImg, styles.galleryImgEmpty]}>
                        <Icon name="dial" size={28} color="muted2" />
                      </View>
                    )}
                    <Text variant="caption" weight="600" numberOfLines={1} style={styles.galleryName}>
                      {item.name}
                    </Text>
                    <Text variant="label" color="muted2">
                      {importingKey === item.key ? '正在导入…' : '选择'}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </ScrollView>
          )}
        </View>
      </Sheet>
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
  galleryScroll: {paddingTop: space.m, paddingBottom: space.xl},
  galleryGrid: {flexDirection: 'row', flexWrap: 'wrap', gap: space.m, justifyContent: 'space-between'},
  galleryCard: {
    width: '48%',
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    padding: space.s,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  galleryImg: {width: '100%', aspectRatio: 1, borderRadius: radius.md, backgroundColor: colors.panel2},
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
  galleryImgEmpty: {alignItems: 'center', justifyContent: 'center'},
  galleryName: {marginTop: 6},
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
