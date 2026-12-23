/**
 * EditorTabs.tsx — 编辑器的「功能页签」（对齐参考 App 的功能项，排版用我们自己的）
 *
 * 页签顺序：排列 / 添加 / 时钟 / 背景 / 颜色 / 日期 / 实时数据 / 手表状态 / 图标 / 常亮显示
 * 每个页签只做两件事：展示当前值、通过 `useProEditor` 写模型（一条操作 = 一步撤销）。
 */
import { DEFAULT_DATE_LANGUAGE } from '../../../../../src/watchfaces/editor/DateLanguageDefaults.mjs';
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Image, ScrollView, StyleSheet, Switch, TextInput, View} from 'react-native';
import Slider from '@react-native-community/slider';
import {launchImageLibrary} from 'react-native-image-picker';
import {photoFileUri} from '../../editor/panels/photoData';
import {pick, keepLocalCopy, isErrorWithCode, errorCodes} from '@react-native-documents/picker';
import {colors, radius, space} from '../../../design/tokens';
import {useSafeNavigation as useNavigation} from '../../../app/navigation/useSafeNavigation';
import {Pressable} from '../../../ui/Pressable';
import {Text} from '../../../ui/Text';
import {LockStatusButton} from '../../../ui/LockStatusButton';
import {CLOCK_STYLES} from '../../../../../src/watchfaces/editor/EditorClock.mjs';
import {THEME_ROLES} from '../../../../../src/watchfaces/editor/DesignTheme.mjs';
import {DESIGN_CHART_PAGES, DESIGN_CHART_SOURCES} from '../../../../../src/watchfaces/editor/DesignComponentDefaults.mjs';
import {MAX_ANIMATION_FRAMES} from '../../../../../src/watchfaces/editor/AnimationModel.mjs';
import {WeightSlider} from '../ui/WeightSlider';
import type {ProEditor} from '../useProEditor';
import {buildScene, createBlankProject} from '../../../editor-core';
import {buildTemplate} from '../../../../../src/watchfaces/editor/EditorTemplates.mjs';
import {ProCanvas} from '../ProCanvas';
import {IconGlyph} from '../IconGlyph';
import {Icon} from '../../../ui/Icon';
import {ErrorBoundary} from '../../../ui/ErrorBoundary';
import {FACE_ICONS, getIconPaint} from '../../../../../src/watchfaces/editor/FaceIconCatalog.mjs';
import {iconGroups, recommendationScore, recommendationTokens} from './iconCatalog';
import {listFonts, previewFontFamily, type FontEntry} from '../../../data/local/fonts';
import {fetchIconManifest, fetchIconPage, fetchIconsByIds, fetchOfficialIcons, type LibraryIcon, type OfficialIcon} from '../../../data/remote/iconLibrary';
import {kv} from '../../../data/local/kv';
import {OfficialFontPicker} from '../../../components/OfficialFontPicker';
import {OfficialIconImage} from '../../../components/OfficialIconImage';
import {OpenFontPicker} from './OpenFontPicker';
import {corosUserStatus} from '../../../data/remote/corosAccount';
import {CorosLoginModal} from '../ui/CorosLoginModal';
import {AccountLoginSheet} from '../../../components/AccountLoginSheet';
import {InspectorPanel} from './InspectorPanel';
import {ElementsPanel} from './LayersPanel';
import {ConfigAssetCards} from './ConfigAssetCards';
import {tabForComponent} from '../tabForComponent';
import {auth} from '../../../ble/auth';
import {openLoginPrompt} from '../../../app/loginPrompt';
import {getAccountToken} from '../../../web/account/client';
import {
  importOfficialTemplate,
  listOfficialTemplates,
  previewOf,
  type OfficialCatalog,
  type OfficialTemplate,
} from '../../../data/remote/officialTemplates';

export type EditorTabId =
  /* FX-2237cd（站长 2026-12-13）：「像网页端一样 —— 添加元素是固定的按钮，点元素就调它自己的样式，
     不要把所有功能卡罗列出来左右横划。」⇒ 未选中元素时的「表盘」总览页（一页一页）。 */
  | 'home'
  | 'arrange'
  | 'add'
  | 'clock'
  | 'background'
  | 'colors'
  | 'date'
  | 'live'
  | 'status'
  | 'icons'
  | 'chart'
  | 'anim'
  | 'aod';

export const EDITOR_TABS: {id: EditorTabId; label: string}[] = [
  {id: 'arrange', label: '排列'},
  {id: 'add', label: '添加'},
  {id: 'clock', label: '时钟'},
  {id: 'background', label: '背景'},
  {id: 'colors', label: '颜色'},
  {id: 'date', label: '日期'},
  {id: 'live', label: '实时数据'},
  {id: 'status', label: '手表状态'},
  {id: 'icons', label: '图标'},
  {id: 'chart', label: '图表页'},
  {id: 'anim', label: '动画'},
  {id: 'aod', label: '常亮显示'},
];

/** FX-2237ce：「表盘」总览里**一屏铺开**的是五张轻卡（时钟 / 背景 / 颜色 / 日期 / 实时数据，
 *  与网页端六张表盘卡同一顺序）。这里只留还在「一页一页」的重卡（要联网 / 要帧序列）。 */
const HOME_ROWS: {id: EditorTabId; label: string; hint: string}[] = [
  {id: 'status', label: '手表状态', hint: '显示项与阈值'},
  {id: 'icons', label: '图标', hint: '内置 / 官方 / 本机'},
  {id: 'chart', label: '图表页', hint: '图源 / 页数 / 样式'},
  {id: 'anim', label: '动画', hint: '帧序列与时长'},
  {id: 'aod', label: '常亮显示', hint: '息屏单独调整'},
];

const BG_COLORS = ['#000000', '#0E1A16', '#0B1220', '#141414', '#F4EFE6', '#E9E2D5', '#3A2A1E', '#6B1F1F', '#1F3A5F', '#123B34'];
const THEME_PRESETS: {label: string; rows: string[][]}[] = [
  {label: '深绿', rows: [['#0E1A16', '#123B34', '#6FE3A8', '#F4EFE6']]},
  {label: '夜蓝', rows: [['#0B1220', '#1F3A5F', '#7FB2FF', '#F4EFE6']]},
  {label: '暖纸', rows: [['#F4EFE6', '#E9E2D5', '#C9844F', '#171311']]},
  {label: '酒红', rows: [['#1A0D0D', '#6B1F1F', '#FF8A4D', '#F4EFE6']]},
  {label: '黑白', rows: [['#000000', '#141414', '#FFFFFF', '#BDB2A9']]},
];
const ROLE_ROWS: {role: string; label: string}[] = [
  {role: 'Face', label: '表盘颜色'},
  {role: 'Clock', label: '时间颜色'},
  {role: 'Date', label: '日期颜色'},
  {role: 'Live data', label: '实时数据'},
  {role: 'Icon', label: '图标颜色'},
];
const HEALTH_METRICS: {metric: string; label: string}[] = [
  {metric: 'heartRate', label: '心率'},
  {metric: 'steps', label: '步数'},
  {metric: 'calories', label: '卡路里'},
  {metric: 'exercise', label: '锻炼时长'},
  {metric: 'stress', label: '压力'},
  {metric: 'stamina', label: '体能'},
  {metric: 'sleep_score', label: '睡眠评分'},
];
const TRAIN_METRICS: {metric: string; label: string}[] = [
  {metric: 'today_run', label: '今日跑步'},
  {metric: 'today_bike', label: '今日骑行'},
  {metric: 'today_swim', label: '今日游泳'},
  {metric: 'today_elev', label: '今日爬升'},
  {metric: 'week_run', label: '本周跑步'},
  {metric: 'week_bike', label: '本周骑行'},
];
const DATE_LANGS: {id: string; label: string}[] = [
  {id: 'english', label: '英'},
  {id: 'chinese', label: '简'},
  {id: 'chinese_tw', label: '繁'},
  {id: 'germany', label: '德'},
  {id: 'spanish', label: '西'},
  {id: 'french', label: '法'},
  {id: 'japanese', label: '日'},
  {id: 'korean', label: '韩'},
  {id: 'russian', label: '俄'},
  {id: 'thai', label: '泰'},
  {id: 'polish', label: '波'},
  {id: 'portugal', label: '葡'},
  {id: 'italian', label: '意'},
];

function Chip({label, active, onPress, icon}: {label: string; active?: boolean; onPress: () => void; icon?: string}) {

  return (
    <Pressable onPress={onPress} style={[styles.chip, active && styles.chipOn]}>
      <Text variant="caption" weight={active ? '800' : '600'} color={active ? 'accent' : 'text'}>
        {icon ? `${icon} ` : ''}
        {label}
      </Text>
    </Pressable>
  );
}

/** 内置模板缩略图：直接跑 scene（和主画布同一套几何）。 */
function BuiltInTemplateThumb({templateId}: {templateId: string}) {
  const scene = React.useMemo(() => {
    const built = buildTemplate(templateId as any, {name: "preview", seed: 1});
    if (!built?.design) return null;
    try {
      const project = createBlankProject({design: built.design});
      return buildScene(project, {target: 120, withImages: false});
    } catch {
      return null;
    }
  }, [templateId]);
  if (!scene) return null;
  return (
    <View pointerEvents="none">
      <ProCanvas scene={scene} size={92} selectedId={null} zoom={1} onSelect={() => {}} onDragEnd={() => {}} onZoom={() => {}} />
    </View>
  );
}

function Card({title, hint, children}: {title?: string; hint?: string; children: React.ReactNode}) {
  return (
    <View style={styles.card}>
      {title ? (
        <Text variant="secondary" weight="800">
          {title}
        </Text>
      ) : null}
      {hint ? (
        <Text variant="label" color="muted2" style={styles.cardHint}>
          {hint}
        </Text>
      ) : null}
      <View style={styles.cardBody}>{children}</View>
    </View>
  );
}

export function EditorTabs({editor, tab, onChangeTab, onAdd, onLayers, multiIds = []}: {editor: ProEditor; tab: EditorTabId; onChangeTab: (id: EditorTabId) => void; onAdd?: () => void; onLayers?: () => void; multiIds?: string[]}) {
  const component = editor.selectedLayer ? editor.findLayer(editor.selectedLayer.id)?.component ?? null : null;
  /* FX-2237ae：点了哪个时间/日期元素，时钟/日期页就改那一个，不再永远改第一个。 */
  const time = component?.type === 'time' ? component : editor.timeComponent();
  const style = component?.style ?? {};
  const background = (editor.project.design.background ?? {}) as Record<string, any>;
  const gradient = background.gradient ?? null;
  const dateComponent = component?.type === 'date'
    ? component
    : (editor.project.design.components ?? []).find((item: any) => item.type === 'date');
  /* FX-2237af：选中元素所在的页签里直接嵌一份完整 Inspector（与网页端同一套字段）；
     其它页签保持全局设置，不被选中元素的面板挤占。 */
  const selectedTab = component ? tabForComponent(component, {aod: editor.aodMode}) : null;
  /* FX-2237cd：选中元素 ⇒ 只显示「能改它的那一页」（网页端 `has-selection` 会把表盘卡全收起）。
     没选中 ⇒ 显示 `tab`（默认是「表盘」总览 `home`）。
     FX-2237ce：`peek` 只用于 Inspector 抬头那颗「换图标」——用户显式点开图标库时才临时离开那一页。 */
  const [peek, setPeek] = useState<EditorTabId | null>(null);
  const activeTab: EditorTabId = (peek ?? selectedTab) ?? tab;
  const showHome = !component && activeTab === 'home';
  const showInspector = Boolean(component && editor.selectedLayer);
  /* 2026-12-14（站长）：选中元素时只显示**它自己的**属性；全局设置（配色 / 常亮 / 背景）
     和列表页不要挤在下面。需要字体/图标时用 `peek` 临时打开对应页（「‹ 当前对象」返回）。 */
  const tabAllowed = (id: EditorTabId) => !showInspector || peek === id;
  /* 「表盘」总览里时钟卡同屏铺开 ⇒ 字体/账号那几条要在 home 也跑。 */
  const needClock = activeTab === 'clock' || showHome;
  /* 换了选中对象就退出「换图标」的临时页。 */
  useEffect(() => {
    setPeek(null);
  }, [editor.selection]);
  const [busyPhoto, setBusyPhoto] = useState(false);
  /* FX-2237cj：开源字体库（与网页同一个弹窗）。 */
  const [fontPicker, setFontPicker] = useState(false);
  const nav = useNavigation<any>();
  /* 官方模板：与网页同一个服务端目录（需要登录会员）。 */
  const [officialCatalog, setOfficialCatalog] = useState<OfficialCatalog>('editable');
  const [officialLoading, setOfficialLoading] = useState(false);
  const [officialError, setOfficialError] = useState('');
  const [officialNeedLogin, setOfficialNeedLogin] = useState(false);
  const [officialLoginOpen, setOfficialLoginOpen] = useState(false);
  const officialRetried = useRef(false);
  const [officialCached, setOfficialCached] = useState(false);
  const [officialItems, setOfficialItems] = useState<OfficialTemplate[]>([]);
  const [officialPreviews, setOfficialPreviews] = useState<Record<string, string>>({});
  const [officialLoaded, setOfficialLoaded] = useState(false);
  const [importingKey, setImportingKey] = useState('');
  /* FX-2192：官方字模改成**共享弹窗**（与简易编辑器同一个组件），不再在这里内联列表。 */
  const [fontPickerOpen, setFontPickerOpen] = useState(false);
  const [fontKind, setFontKind] = useState<'digits' | 'week' | 'month'>('digits');
  /* FX-2665：官方字模弹窗默认分类跟随当前选中元素（时间/数据=数字，星期=星期，月份标签=月份），
     避免给星期元素从数字分类挑字模 → 种类不匹配，预览正常、表上退回内置小字模。 */
  useEffect(() => {
    if (!component) return;
    const part = String(component.binding?.part || '');
    const next: 'digits' | 'week' | 'month' = component.type === 'date'
      ? (part === 'weekday' || part === 'week' || component.binding?.showWeekday === true
        ? 'week'
        : (part === 'month' && (component.binding?.monthFormat === 'labels' || component.binding?.monthFormat === 'words') ? 'month' : 'digits'))
      : 'digits';
    setFontKind(next);
  }, [component?.id, component?.type, component?.binding?.part, component?.binding?.showWeekday, component?.binding?.monthFormat]);
  const [animPlaying, setAnimPlaying] = useState(false);
  const [iconSource, setIconSource] = useState<'builtin' | 'open' | 'official'>('builtin');
  /* 2026-12-15（站长）：网页有几个开源图标库（Bootstrap / Phosphor…）可下载可选 —— App 也接同一套接口。 */
  const [openSources, setOpenSources] = useState<{id: string; label: string; count?: number}[]>([]);
  const [openSourceId, setOpenSourceId] = useState('');
  const [openIcons, setOpenIcons] = useState<LibraryIcon[]>([]);
  const [openTotal, setOpenTotal] = useState(0);
  const [openHasMore, setOpenHasMore] = useState(false);
  const [openLoading, setOpenLoading] = useState(false);
  const [openError, setOpenError] = useState('');
  const openSeq = React.useRef(0);
  /* 2026-12-15（站长）：开源图标页补「收藏 / 最近使用」（只存本机，和网页同一口径）。 */
  const [openMode, setOpenMode] = useState<'all' | 'fav' | 'recent'>('all');
  const [openFavorites, setOpenFavorites] = useState<string[]>([]);
  const [openRecent, setOpenRecent] = useState<string[]>([]);
  const [openSpecialIcons, setOpenSpecialIcons] = useState<LibraryIcon[]>([]);
  /* FX-2237cj：与网页同一套「分类 + 计数 + 智能推荐」。 */
  const [iconCategory, setIconCategory] = useState('');
  const [iconQuery, setIconQuery] = useState('');
  const [officialIcons, setOfficialIcons] = useState<OfficialIcon[]>([]);
  const [officialIconError, setOfficialIconError] = useState('');
  const [officialIconsReload, setOfficialIconsReload] = useState(0);
  const [iconBusy, setIconBusy] = useState('');
  const [fontLibrary, setFontLibrary] = useState<FontEntry[]>([]);
  const [fontLibraryLoading, setFontLibraryLoading] = useState(false);
  const [fontQuery, setFontQuery] = useState('');
  const [fontCategory, setFontCategory] = useState('全部');
  const [animIndex, setAnimIndex] = useState(0);
  const [corosOpen, setCorosOpen] = useState(false);
  const [corosBound, setCorosBound] = useState<boolean | null>(null);

  useEffect(() => {
    if (!needClock) return;
    let alive = true;
    void corosUserStatus().then(status => {
      if (alive) setCorosBound(Boolean(status.loggedIn));
    });
    return () => {
      alive = false;
    };
  }, [needClock, corosOpen]);

  useEffect(() => {
    if (!needClock || fontLibrary.length) return;
    let alive = true;
    setFontLibraryLoading(true);
    void listFonts()
      .then(list => {
        if (alive) setFontLibrary(list);
      })
      .finally(() => {
        if (alive) setFontLibraryLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [needClock, fontLibrary.length]);

  useEffect(() => {
    if (activeTab !== 'icons' || iconSource !== 'official' || officialIcons.length) return;
    let alive = true;
    void (async () => {
      try {
        /* FX-2663：官方图标帧需要登录引力号（member）；未登录先说清楚并给登录入口。 */
        const token = await getAccountToken();
        if (!token) {
          if (alive) setOfficialIconError('官方图标需要登录引力号后查看（点「去登录」后回来重试）');
          return;
        }
        if (alive) {
          setIconBusy('official');
          setOfficialIconError('');
        }
        const list = await fetchOfficialIcons({screen: editor.target, limit: 200});
        if (alive) setOfficialIcons(list);
      } catch (e) {
        if (alive) {
          setOfficialIcons([]);
          setOfficialIconError(String((e as Error)?.message || '官方图标加载失败'));
        }
      } finally {
        if (alive) setIconBusy('');
      }
    })();
    return () => {
      alive = false;
    };
  }, [activeTab, iconSource, officialIcons.length, editor.target, officialIconsReload]);

  useEffect(() => {
    void kv.get<string[]>('editor:openIconFavorites').then(v => setOpenFavorites(Array.isArray(v) ? v.filter(Boolean) : []));
    void kv.get<string[]>('editor:openIconRecent').then(v => setOpenRecent(Array.isArray(v) ? v.filter(Boolean) : []));
  }, []);

  const persistOpenFavorites = useCallback((next: string[]) => {
    const unique = [...new Set(next)].slice(0, 200);
    setOpenFavorites(unique);
    void kv.set('editor:openIconFavorites', unique).catch(() => {});
  }, []);
  const toggleOpenFavorite = useCallback((id: string) => {
    const key = String(id || '');
    if (!key) return;
    persistOpenFavorites(openFavorites.includes(key)
      ? openFavorites.filter(item => item !== key)
      : [key, ...openFavorites]);
  }, [openFavorites, persistOpenFavorites]);
  const recordOpenRecent = useCallback((id: string) => {
    const key = String(id || '');
    if (!key) return;
    const next = [key, ...openRecent.filter(item => item !== key)].slice(0, 24);
    setOpenRecent(next);
    void kv.set('editor:openIconRecent', next).catch(() => {});
  }, [openRecent]);

  /* 收藏 / 最近使用：只存 id，切过去时按 id 重新取一遍 paint（图标库缓存可能换代）。 */
  useEffect(() => {
    if (iconSource !== 'open' || openMode === 'all') {
      setOpenSpecialIcons([]);
      return;
    }
    const ids = openMode === 'fav' ? openFavorites : openRecent;
    if (!ids.length) {
      setOpenSpecialIcons([]);
      return;
    }
    let alive = true;
    void fetchIconsByIds(ids).then(list => {
      if (!alive) return;
      setOpenSpecialIcons(ids.map(id => list.find(item => item.id === id)).filter(Boolean) as LibraryIcon[]);
    }).catch(() => {
      if (alive) setOpenSpecialIcons([]);
    });
    return () => { alive = false; };
  }, [iconSource, openMode, openFavorites, openRecent]);

  /* 开源图标库：清单只取一次；换来源 / 搜索 / 加载更多都走同一份分页接口。 */
  useEffect(() => {
    if (activeTab !== 'icons' || iconSource !== 'open' || openSources.length) return;
    let alive = true;
    void fetchIconManifest()
      .then(manifest => {
        if (alive && manifest.sources.length) setOpenSources(manifest.sources);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [activeTab, iconSource, openSources.length]);

  useEffect(() => {
    if (activeTab !== 'icons' || iconSource !== 'open') return;
    let alive = true;
    const seq = ++openSeq.current;
    setOpenLoading(true);
    setOpenError('');
    const timer = setTimeout(() => {
      void fetchIconPage({source: openSourceId, q: iconQuery.trim(), offset: 0, limit: 120})
        .then(page => {
          if (!alive || seq !== openSeq.current) return;
          setOpenIcons(page.icons);
          setOpenTotal(page.total);
          setOpenHasMore(page.hasMore);
        })
        .catch(error => {
          if (!alive || seq !== openSeq.current) return;
          setOpenIcons([]);
          setOpenError(String((error as Error)?.message || '开源图标库加载失败'));
        })
        .finally(() => {
          if (alive && seq === openSeq.current) setOpenLoading(false);
        });
    }, iconQuery.trim() ? 280 : 0);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [activeTab, iconSource, openSourceId, iconQuery]);

  const loadMoreOpenIcons = React.useCallback(async () => {
    if (openLoading) return;
    const seq = ++openSeq.current;
    setOpenLoading(true);
    try {
      const page = await fetchIconPage({source: openSourceId, q: iconQuery.trim(), offset: openIcons.length, limit: 120});
      if (seq !== openSeq.current) return;
      setOpenIcons(prev => [...prev, ...page.icons]);
      setOpenTotal(page.total);
      setOpenHasMore(page.hasMore);
    } catch (error) {
      if (seq === openSeq.current) setOpenError(String((error as Error)?.message || '开源图标库加载失败'));
    } finally {
      if (seq === openSeq.current) setOpenLoading(false);
    }
  }, [openLoading, openSourceId, iconQuery, openIcons.length]);

  const chooseOpenIcon = React.useCallback((icon: LibraryIcon) => {
    const paint = icon.paint || getIconPaint(icon.id);
    if (!paint) return;
    editor.applyBuiltinIcon(icon.id, paint);
    recordOpenRecent(icon.id);
  }, [editor, recordOpenRecent]);
  const openDisplayIcons = openMode === 'all' ? openIcons : openSpecialIcons;

  const builtinIcons = FACE_ICONS.filter((item: any) => {
    const q = iconQuery.trim().toLowerCase();
    if (!q) return true;
    return `${item.id} ${item.label || ''} ${item.name || ''}`.toLowerCase().includes(q);
  });
  /* FX-2237cj：分组 + 推荐排序（与网页 builtinIconGroups / recommendationTokens 同一份逻辑）。 */
  const iconCatalog = React.useMemo(() => iconGroups(), []);
  const iconAll = React.useMemo(
    () => iconCatalog.flatMap(group => group.items.map(item => ({...item, __group: group.label}))),
    [iconCatalog],
  );
  const iconTokens = React.useMemo(
    () => recommendationTokens(component).map(token => token.toLowerCase()),
    [component],
  );
  const iconCounts = React.useMemo(
    () => [{label: '全部', count: iconAll.length}, ...iconCatalog.map(group => ({label: group.label, count: group.items.length}))],
    [iconAll.length, iconCatalog],
  );
  const iconList = React.useMemo(() => {
    const needle = iconQuery.trim().toLowerCase();
    return iconAll
      .filter(item => (!iconCategory || item.__group === iconCategory))
      .filter(item => !needle || `${item.id} ${item.label ?? ''} ${item.zh ?? ''} ${item.name ?? ''}`.toLowerCase().includes(needle))
      .sort((a, b) => recommendationScore(b, iconTokens) - recommendationScore(a, iconTokens));
  }, [iconAll, iconCategory, iconQuery, iconTokens]);
  const fontCategories = React.useMemo(() => {
    const set = new Set<string>();
    for (const font of fontLibrary) for (const item of font.categories ?? []) set.add(item);
    return ['全部', ...set].slice(0, 12);
  }, [fontLibrary]);
  const filteredFonts = fontLibrary.filter(font => {
    if (fontCategory !== '全部' && !(font.categories ?? []).includes(fontCategory)) return false;
    const q = fontQuery.trim().toLowerCase();
    if (!q) return true;
    return `${font.family} ${font.nameZh} ${font.categories.join(" ")}`.toLowerCase().includes(q);
  });
  const animFrames = Array.isArray((editor.project.design.animation as any)?.frames)
    ? ((editor.project.design.animation as any).frames as string[])
    : [];
  useEffect(() => {
    if (!animPlaying || animFrames.length < 2) return;
    const timer = setInterval(() => setAnimIndex((v: number) => (v + 1) % animFrames.length), 120);
    return () => clearInterval(timer);
  }, [animPlaying, animFrames.length]);

  const afterCorosBound = useCallback(() => {
    setCorosBound(true);
    setOfficialLoaded(false);
    setOfficialNeedLogin(false);
  }, []);

  const loadOfficial = useCallback(
    async (catalog: OfficialCatalog) => {
      setOfficialLoading(true);
      setOfficialError('');
      setOfficialNeedLogin(false);
      setOfficialCached(false);
      try {
        const result = await listOfficialTemplates(editor.targetId, catalog);
        if (!result.ok) {
          setOfficialItems([]);
          setOfficialError(result.message);
          setOfficialNeedLogin(result.needLogin);
          if (result.needLogin) {
            setOfficialError('请登录引力号后使用');
            setOfficialLoginOpen(true);
          } else if (/COROS|SESSION|高驰/i.test(String(result.message || result.code || '')) && !officialRetried.current) {
            officialRetried.current = true;
            const adopted = await auth.adoptBackend().catch(() => false);
            if (adopted) {
              void loadOfficial(catalog);
              return;
            }
            setOfficialError('高驰授权已失效：请到「我的 → 高驰账号」重新登录一次。');
          }
          return;
        }
        setOfficialCached(Boolean(result.cached));
        setOfficialItems(result.items.slice(0, 24));
        const previews: Record<string, string> = {};
        await Promise.all(
          result.items.slice(0, 12).map(async item => {
            const uri = await previewOf(item);
            if (uri) previews[item.key] = uri;
          }),
        );
        setOfficialPreviews(previews);
      } catch (error) {
        setOfficialError(String((error as Error)?.message ?? error));
      } finally {
        setOfficialLoading(false);
        setOfficialLoaded(true);
      }
    },
    [editor.targetId],
  );

  return (
    <View>
      {/* FX-2237cd：「添加元素」已经是顶部固定那一颗（`EditorAddBar`），这里不再横排 12 个功能卡。
          未选中元素 ⇒ 「表盘」总览（一页一页）；选中元素 ⇒ 只有能改它的那一页（见 activeTab）。 */}
      {!component && activeTab !== 'home' ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="返回表盘"
          onPress={() => onChangeTab('home')}
          style={styles.backRow}>
          <Text variant="caption" weight="800" color="accent">‹ 表盘</Text>
        </Pressable>
      ) : null}

      {peek ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="返回当前对象"
          onPress={() => setPeek(null)}
          style={styles.backRow}>
          <Text variant="caption" weight="800" color="accent">‹ 当前对象</Text>
        </Pressable>
      ) : null}

      {showInspector ? (
        <Card>
          <ErrorBoundary>
            <InspectorPanel
              editor={editor}
              layer={editor.selectedLayer!}
              embedded
              onPickIcon={() => setPeek('icons')}
              onPickFont={() => setPeek('clock')}
              onOpenFaceSettings={() => {
                editor.setSelection(null);
                onChangeTab('home');
              }}
            />
          </ErrorBoundary>
        </Card>
      ) : null}

      {activeTab === 'arrange' ? (
        <Card title="已添加">
          <ElementsPanel editor={editor} embedded />
          <View style={styles.chipRow}>
            <Chip
              label="成组"
              onPress={() => editor.groupSelection(Array.from(new Set([...(multiIds ?? []), ...(editor.selection ? [editor.selection] : [])])))}
            />
            <Chip label="解组" onPress={() => editor.ungroupSelection()} />
            <Chip label="一键排行" onPress={() => editor.arrangeLiveData()} />
          </View>
        </Card>
      ) : null}

      {(activeTab === 'clock' || showHome) && tabAllowed('clock') ? (
        <Card title="时钟" hint="版式、字体、字重、尺寸。">
          <View style={styles.chipRow}>
            {CLOCK_STYLES.filter((item: any) => item.card).map((item: any) => (
              <Chip
                key={item.id}
                label={item.zh ?? item.label}
                active={
                  Boolean(time) &&
                  (item.id === 'analog'
                    ? time.type === 'analog'
                    : String(time.binding?.clockPreset ?? 'hourMinute') === item.id)
                }
                onPress={() => (time ? editor.applyClockStyle(time.id, item.id) : editor.addComponent('time'))}
              />
            ))}
          </View>
          {/* 2026-12-14（站长）：时 / 分 / 秒要是**各自独立的元素**；这里一次拆开，之后各自可拖可调。 */}
          <View style={styles.chipRow}>
            <Chip label="拆成 时 / 分" onPress={() => editor.splitTime(false)} />
            <Chip label="拆成 时 / 分 / 秒" onPress={() => editor.splitTime(true)} />
          </View>
          <Text variant="caption" color="muted2" style={styles.fontHint}>
            官方字模 / 开源字体 / 本机字体，三选一。
          </Text>
          <Text variant="caption" weight="700" color="muted" style={styles.sub}>官方字模</Text>
          <View style={styles.chipRow}>
            <Chip
              label={editor.officialFontName ? `当前：${editor.officialFontName}` : '选择官方字模'}
              onPress={() => setFontPickerOpen(true)}
            />
            {editor.officialFontName ? <Chip label="恢复系统字体" onPress={editor.clearOfficialFont} /> : null}
          </View>
          <OfficialFontPicker
            visible={fontPickerOpen}
            onClose={() => setFontPickerOpen(false)}
            initialKind={fontKind}
            initialScreen={Number(editor.target) || undefined}
            onPick={async item => {
              await editor.applyOfficialFont(item, editor.selectedLayer?.id ?? null);
            }}
            onLogin={() => openLoginPrompt('官方字模需要登录引力号')}
            onBindCoros={() => setCorosOpen(true)}
          />

          <Chip
            label="导入字体文件（TTF/OTF）"
            onPress={() => {
              void (async () => {
                try {
                  const [picked] = await pick({type: ['font/ttf', 'font/otf', '*/*'], mode: 'import'});
                  if (!picked?.uri) return;
                  const [copy] = await keepLocalCopy({
                    files: [{uri: picked.uri, fileName: picked.name || 'font.ttf'}],
                    destination: 'documentDirectory',
                  });
                  const uri = copy?.status === 'success' ? copy.localUri : picked.uri;
                  await editor.importFontFile(uri, picked.name || 'font.ttf');
                } catch (error) {
                  if (isErrorWithCode(error) && error.code === errorCodes.OPERATION_CANCELED) return;
                  editor.say(`字体导入失败：${String((error as Error).message ?? error)}`);
                }
              })();
            }}
          />
          <Chip
            label="导入本机 PNG 字库（0–9 共 10 帧）"
            onPress={() => {
              void launchImageLibrary({mediaType: 'photo', selectionLimit: 10}, response => {
                const urls = (response.assets ?? []).map(asset => String(asset.uri || '')).filter(Boolean);
                if (!urls.length) return;
                void editor.applyLocalFont(urls);
              });
            }}
          />

          <View style={styles.fontCurrent}>
            <Text variant="caption" weight="700" color="muted">
              当前：{(() => {
                const id = String((component?.style as any)?.fontId || '');
                const family = String((component?.style as any)?.fontFamily || '');
                const hit = fontLibrary.find(font => font.id === id || font.family === family);
                return hit ? (hit.nameZh || hit.family) : (family || '系统字体');
              })()}
            </Text>
            <Chip label="开源字体库…" onPress={() => setFontPicker(true)} />
          </View>
          <OpenFontPicker
            visible={fontPicker}
            onClose={() => setFontPicker(false)}
            onPick={font => {
              void editor.applyLibraryFont(font);
              setFontPicker(false);
            }}
          />
          <Text variant="caption" weight="700" color="muted" style={styles.sub}>字重</Text>
          <WeightSlider
            value={Number(style.fontWeight ?? 400)}
            onChange={weight => {
              if (time) editor.setStylePatch(time.id, {fontWeight: String(weight)}, '改字重');
            }}
          />
          <Text variant="caption" weight="700" color="muted" style={styles.sub}>尺寸</Text>
          <View style={styles.sizeRow}>
            <Pressable
              onPress={() => time && editor.patchComponent(time.id, {style: {...(time.style ?? {}), fontSize: Math.max(8, Number(time.style?.fontSize ?? 40) - 2)}}, '改字号')}
              style={styles.roundBtn}>
              <Text weight="800">−</Text>
            </Pressable>
            <Text variant="caption" weight="700">{Math.round(Number(style.fontSize ?? time?.style?.fontSize ?? 40))}px</Text>
            <Pressable
              onPress={() => time && editor.patchComponent(time.id, {style: {...(time.style ?? {}), fontSize: Math.min(200, Number(time.style?.fontSize ?? 40) + 2)}}, '改字号')}
              style={styles.roundBtn}>
              <Text weight="800">＋</Text>
            </Pressable>
          </View>
        </Card>
      ) : null}

      {(activeTab === 'background' || showHome) ? (
        <Card title="背景" hint="纯色 / 渐变 / 辉光；照片背景会先用于预览。">
          <View style={styles.chipRow}>
            <Chip label="纯色" active={!gradient} onPress={() => editor.setBackground({gradient: null}, '背景纯色')} />
            <Chip
              label="渐变"
              active={Boolean(gradient) && gradient?.kind !== 'radial'}
              onPress={() => editor.setBackground({gradient: {enabled: true, kind: 'linear', from: background.color || '#0E1A16', to: '#04110F', angle: 135}}, '背景渐变')}
            />
            <Chip
              label="辉光"
              active={Boolean(gradient) && gradient?.kind === 'radial'}
              onPress={() => editor.setBackground({gradient: {enabled: true, kind: 'radial', from: '#123B34', to: '#000000', angle: 0}}, '背景辉光')}
            />
            <Chip
              label={busyPhoto ? '选择中…' : '照片'}
              onPress={() => {
                if (busyPhoto) return;
                setBusyPhoto(true);
                void launchImageLibrary({mediaType: 'photo', selectionLimit: 1}, response => {
                  setBusyPhoto(false);
                  const uri = response.assets?.[0]?.uri;
                  if (uri) editor.setBackground({dataUri: uri, gradient: null}, '背景照片');
                });
              }}
            />
          </View>
          <Text variant="caption" weight="700" color="muted" style={styles.sub}>中心颜色</Text>
          <View style={styles.swatchRow}>
            {BG_COLORS.map(color => {
              const active = String(gradient ? gradient.from : background.color ?? '').toLowerCase() === color.toLowerCase();
              return (
                <Pressable
                  key={`c-${color}`}
                  onPress={() =>
                    gradient
                      ? editor.setBackground({gradient: {...gradient, from: color}}, '背景颜色')
                      : editor.setBackground({color}, '背景颜色')
                  }
                  style={[styles.swatch, {backgroundColor: color}, active && styles.swatchOn]}
                />
              );
            })}
          </View>
          <Text variant="caption" weight="700" color="muted" style={styles.sub}>边缘颜色</Text>
          <View style={styles.swatchRow}>
            {BG_COLORS.map(color => {
              const active = String(gradient?.to ?? '').toLowerCase() === color.toLowerCase();
              return (
                <Pressable
                  key={`e-${color}`}
                  onPress={() => {
                    if (!gradient) editor.setBackground({gradient: {enabled: true, kind: 'linear', from: background.color || '#0E1A16', to: color, angle: 135}}, '背景渐变');
                    else editor.setBackground({gradient: {...gradient, to: color}}, '背景颜色');
                  }}
                  style={[styles.swatch, {backgroundColor: color}, active && styles.swatchOn]}
                />
              );
            })}
          </View>
        </Card>
      ) : null}

      {(activeTab === 'colors' || showHome) && tabAllowed('colors') ? (
        <Card title="颜色" hint="主题色表 + 角色颜色（时间/日期/实时数据）。">
          <Text variant="caption" weight="700" color="muted">颜色主题</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
            {THEME_PRESETS.map(theme => (
              <Pressable
                key={theme.label}
                onPress={() => editor.command(`主题：${theme.label}`, [{op: 'apply_theme', rows: theme.rows}])}
                style={styles.themeCard}>
                <View style={styles.themeDots}>
                  {theme.rows[0].map(color => (
                    <View key={color} style={[styles.themeDot, {backgroundColor: color}]} />
                  ))}
                </View>
                <Text variant="label" color="muted2">{theme.label}</Text>
              </Pressable>
            ))}
          </ScrollView>
          {ROLE_ROWS.map(row => (
            <View key={row.role} style={styles.roleRow}>
              <Text variant="caption" weight="700" style={styles.roleLabel}>{row.label}</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.roleSwatches}>
                {BG_COLORS.map(color => (
                  <Pressable
                    key={`${row.role}-${color}`}
                    onPress={() => editor.setRoleColor(row.role, color)}
                    style={[styles.swatchSmall, {backgroundColor: color}]}
                  />
                ))}
              </ScrollView>
            </View>
          ))}
          <Text variant="label" color="muted2">可用的角色：{THEME_ROLES.slice(0, 6).join(' / ')}…</Text>
        </Card>
      ) : null}

      {(activeTab === 'date' || showHome) && tabAllowed('date') ? (
        <Card title="日期" hint="语言、星期、月份写法；位置在「排列」里改。">
          {!dateComponent ? (
            <Chip label="加一个日期" onPress={() => editor.addComponent('date')} />
          ) : (
            <>
              <View style={styles.switchRow}>
                <Text variant="caption" weight="700">显示星期</Text>
                <Switch
                  value={Boolean(dateComponent.binding?.showWeekday)}
                  onValueChange={value =>
                    editor.setBindingValue(dateComponent.id, 'showWeekday', value)
                  }
                />
              </View>
              <Text variant="caption" weight="700" color="muted" style={styles.sub}>语言</Text>
              <View style={styles.chipRow}>
                {DATE_LANGS.map(lang => (
                  <Chip
                    key={lang.id}
                    label={lang.label}
                    active={String(dateComponent.binding?.language ?? DEFAULT_DATE_LANGUAGE) === lang.id}
                    onPress={() => editor.setBindingValue(dateComponent.id, 'language', lang.id)}
                  />
                ))}
              </View>
              <Text variant="caption" weight="700" color="muted" style={styles.sub}>月份</Text>
              <View style={styles.chipRow}>
                <Chip label="数字" active={String(dateComponent.binding?.monthFormat ?? 'digits') === 'digits'} onPress={() => editor.setBindingValue(dateComponent.id, 'monthFormat', 'digits')} />
                <Chip label="单词" active={['labels', 'words'].includes(String(dateComponent.binding?.monthFormat ?? ''))} onPress={() => editor.setBindingValue(dateComponent.id, 'monthFormat', 'labels')} />
              </View>
              {editor.hasLegacyDateBackup ? (
                <View style={styles.chipRow}>
                  <Chip label="恢复旧日期写法" onPress={() => editor.restoreLegacyDateBackup()} />
                </View>
              ) : null}
            </>
          )}
        </Card>
      ) : null}

      {(activeTab === 'live' || showHome) ? (
        <>
        <Card title="实时数据" hint="最多 10 项，按顺序排：三项在时间下方，其余在上方，超过六项下方再加一行。">
          <Text variant="caption" weight="700" color="muted">健康</Text>
          <View style={styles.chipRow}>
            {HEALTH_METRICS.map(item => (
              <Chip key={item.metric} label={item.label} onPress={() => editor.addLiveMetric(item.metric)} />
            ))}
          </View>
          <Text variant="caption" weight="700" color="muted" style={styles.sub}>训练</Text>
          <View style={styles.chipRow}>
            {TRAIN_METRICS.map(item => (
              <Chip key={item.metric} label={item.label} onPress={() => editor.addLiveMetric(item.metric)} />
            ))}
          </View>
          <Text variant="label" color="muted2">
            当前 {(editor.project.design.components ?? []).filter((c: any) => c.type === 'heartRate' || c.type === 'number').length} / 10
          </Text>
        </Card>
        {component && (component.type === 'number' || component.type === 'heartRate') ? (
          <Card title="这个实时数据" hint="直接改选中项的指标，不用删了重加。">
            <View style={styles.chipRow}>
              {[...HEALTH_METRICS, ...TRAIN_METRICS].map(item => (
                <Chip
                  key={item.metric}
                  label={item.label}
                  active={String(component.binding?.metric ?? '') === item.metric}
                  onPress={() => editor.setLiveMetric(component.id, item.metric)}
                />
              ))}
            </View>
          </Card>
        ) : null}
        </>
      ) : null}

      {activeTab === 'status' ? (
        <>
        <Card title="手表状态" hint="每个位置显示当前状态：蓝牙/飞行、勿扰/睡眠、久坐。">
          <View style={styles.chipRow}>
            <Chip label="蓝牙与飞行模式" onPress={() => editor.addStatusSpot('bluetooth')} />
            <Chip label="勿扰与睡眠" onPress={() => editor.addStatusSpot('noDisturb')} />
            <Chip label="久坐提醒" onPress={() => editor.addStatusSpot('sedentary')} />
          </View>
        </Card>
        {component?.type === 'stateIcon' ? (
          <Card title="这个状态位" hint="直接改种类；图标在「图标」页换。">
            <View style={styles.chipRow}>
              {[
                ['bluetooth', '蓝牙与飞行模式'],
                ['noDisturb', '勿扰与睡眠'],
                ['sedentary', '久坐提醒'],
              ].map(([kind, label]) => (
                <Chip
                  key={kind}
                  label={label}
                  active={String(component.binding?.kind ?? '') === kind}
                  onPress={() => editor.setStatusKind(component.id, kind)}
                />
              ))}
            </View>
          </Card>
        ) : null}
        </>
      ) : null}

      {activeTab === 'chart' ? (
        <Card title="图表页" hint="6 页：气压 / 潮汐 / 太阳 / 月相 / 日数据 / 日活动；月相与 daily-b 缺素材时保留入口并标 BLOCKED。">
          {DESIGN_CHART_PAGES.map((page: any) => {
            const target = (editor.project.design.components ?? []).find((c: any) => c.type === 'number' && c.binding?.chartPage === page.id);
            const on = Boolean(target) && target.binding?.pageHidden !== true;
            return (
              <View key={page.id} style={styles.chartRow}>
                <View style={{flex: 1}}>
                  <Text variant="caption" weight="700">{page.label}</Text>
                  <Text variant="label" color="muted2" numberOfLines={2}>{page.note || page.reason || ''}</Text>
                </View>
                <Chip
                  label={target ? (on ? '隐藏' : '显示') : '添加'}
                  onPress={() => editor.toggleChartPage(page.id)}
                />
              </View>
            );
          })}
          <Text variant="caption" weight="700" color="muted" style={styles.sub}>页面读数</Text>
          <View style={styles.chipRow}>
            {DESIGN_CHART_SOURCES.map((source: any) => (
              <Chip
                key={source.id}
                label={source.blocked ? `${source.label}（缺字段）` : source.label}
                onPress={() => {
                  const chartId = String(component?.binding?.chartPage || '')
                    || String((editor.project.design.components ?? []).find((c: any) => c.type === 'number' && c.binding?.chartPage)?.binding?.chartPage || '');
                  if (chartId) editor.setChartReadout(chartId, source.id, true);
                }}
              />
            ))}
          </View>
        </Card>
      ) : null}

      {activeTab === 'anim' ? (
        <Card title="动画" hint={`最多 ${MAX_ANIMATION_FRAMES} 帧；MIP 每帧有 64KB 上限。预览在本机，导出仍要编译链。`}>
          <View style={styles.chipRow}>
            <Chip
              label={animFrames.length ? '重新选帧' : '选择帧（可多选）'}
              onPress={() => {
                void launchImageLibrary({mediaType: 'photo', selectionLimit: MAX_ANIMATION_FRAMES}, response => {
                  const assets = (response.assets ?? []).filter(Boolean);
                  if (!assets.length) return;
                  if (assets.length > MAX_ANIMATION_FRAMES) {
                    editor.say(`最多 ${MAX_ANIMATION_FRAMES} 帧`);
                    return;
                  }
                  void Promise.all(assets.map(asset => photoFileUri(asset, 'animation'))).then(files => {
                    const urls = files.filter(Boolean);
                    if (!urls.length) return;
                    void editor.setAnimation(urls);
                    setAnimIndex(0);
                  });
                });
              }}
            />
            {animFrames.length ? <Chip label={animPlaying ? '暂停' : '播放'} onPress={() => setAnimPlaying(p => !p)} /> : null}
            {animFrames.length ? <Chip label="清空" onPress={() => void editor.setAnimation([])} /> : null}
          </View>
          {animFrames.length ? (
            <>
              <Image source={{uri: animFrames[animIndex % animFrames.length]}} style={styles.animPreview} resizeMode="contain" />
              <Text variant="label" color="muted2">{animFrames.length} / {MAX_ANIMATION_FRAMES} 帧 · 第 {animIndex + 1} 帧</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
                {animFrames.slice(0, 12).map((uri, index) => (
                  <Pressable key={`${index}-${uri.slice(-8)}`} onPress={() => setAnimIndex(index)} style={[styles.animThumbWrap, index === animIndex && styles.animThumbOn]}>
                    <Image source={{uri}} style={styles.animThumb} resizeMode="cover" />
                  </Pressable>
                ))}
              </ScrollView>
              <Text variant="label" color="warn">导出进包需要引擎 build_package（docs/APP-EDITOR-BLOCKERS.md B-W15-01）；当前只做本机预览与上限校验。</Text>
            </>
          ) : (
            <Text variant="label" color="muted2">还没有帧。选 10–44 张同尺寸 PNG。</Text>
          )}
        </Card>
      ) : null}

      {activeTab === 'icons' && tabAllowed('icons') ? (
        <>
          <Card title="图标">
            <Text variant="caption" weight="700" color="muted">电池图标</Text>
            <View style={styles.chipRow}>
              {[
                ['', '简约'],
                ['outline', '描边'],
                ['segmented', '分段'],
                ['filled', '填充'],
              ].map(([id, label]) => (
                <Chip key={label} label={label} onPress={() => editor.setBatteryStyle(id)} />
              ))}
            </View>
          </Card>
          <Card title="图标库">
            <View style={styles.chipRow}>
              {(['builtin', 'open', 'official'] as const).map(id => (
                <Chip
                  key={id}
                  label={id === 'builtin' ? '内置（Material）' : id === 'open' ? '开源图标库（Bootstrap · Phosphor）' : '官方图标（真实帧）'}
                  active={iconSource === id}
                  onPress={() => setIconSource(id)}
                />
              ))}
            </View>
            {iconSource === 'open' ? (
              <>
                <View style={styles.chipRow}>
                  {[{id: '', label: '全部', count: 0}, ...openSources].map(src => (
                    <Chip
                      key={src.id || 'all'}
                      label={`${src.label}${src.count ? ` ${src.count}` : ''}`}
                      active={openSourceId === src.id}
                      onPress={() => setOpenSourceId(src.id)}
                    />
                  ))}
                </View>
                <View style={styles.chipRow}>
                  <Chip label="全部图标" active={openMode === 'all'} onPress={() => setOpenMode('all')} />
                  <Chip label={`收藏 ${openFavorites.length}`} active={openMode === 'fav'} onPress={() => setOpenMode('fav')} />
                  <Chip label={`最近 ${openRecent.length}`} active={openMode === 'recent'} onPress={() => setOpenMode('recent')} />
                </View>
                <Text variant="label" color="muted2" style={styles.fontHint}>
                  长按图标可收藏 / 取消收藏；选中后会自动进入「最近使用」。
                </Text>
              </>
            ) : null}
            <TextInput
              value={iconQuery}
              onChangeText={setIconQuery}
              placeholder="搜索图标（英文名 / 中文标签）"
              placeholderTextColor={colors.muted2}
              style={styles.search}
              autoCapitalize="none"
              autoCorrect={false}
            />
            <View style={styles.chipRow}>
              {iconCounts.map(item => (
                <Chip
                  key={item.label}
                  label={`${item.label} ${item.count}`}
                  active={(item.label === '全部' ? '' : item.label) === iconCategory}
                  onPress={() => setIconCategory(item.label === '全部' ? '' : item.label)}
                />
              ))}
            </View>
            {iconSource === 'builtin' ? (
              <View style={styles.iconGrid}>
                {iconList.map((item: any) => {
                  const paint = item.paint || getIconPaint(item.id);
                  return (
                    <Pressable
                      key={item.id}
                      onPress={() => editor.applyBuiltinIcon(item.id, paint)}
                      style={styles.iconCell}
                    >
                      <IconGlyph paint={paint} size={26} color={colors.text} />
                      <Text variant="label" color="muted2" numberOfLines={1}>{item.zh || item.label || item.id}</Text>
                    </Pressable>
                  );
                })}
                {!iconList.length ? <Text variant="label" color="muted2">没有匹配的图标。</Text> : null}
              </View>
            ) : iconSource === 'open' ? (
              <View style={styles.iconGrid}>
                {openDisplayIcons.map(icon => {
                  const paint = icon.paint || getIconPaint(icon.id);
                  if (!paint) return null;
                  const fav = openFavorites.includes(icon.id);
                  return (
                    <Pressable
                      key={icon.id}
                      onPress={() => chooseOpenIcon(icon)}
                      onLongPress={() => toggleOpenFavorite(icon.id)}
                      style={styles.iconCell}
                    >
                      <IconGlyph paint={paint} size={26} color={colors.text} />
                      <Text variant="label" color="muted2" numberOfLines={1}>{icon.zh || icon.label || icon.name || icon.id}</Text>
                      {fav ? <Text variant="label" color="accent" style={styles.iconFav}>★</Text> : null}
                    </Pressable>
                  );
                })}
                {openMode === 'all' && openLoading && !openIcons.length ? <Text variant="label" color="muted2">加载开源图标库…</Text> : null}
                {!openDisplayIcons.length && !openLoading ? (
                  <Text variant="label" color="muted2">
                    {openMode === 'fav' ? '还没有收藏：长按任意图标收藏。' : openMode === 'recent' ? '还没有最近使用：选一个图标后会自动记录。' : (openError || '没有匹配的图标，换个关键词或来源试试。')}
                  </Text>
                ) : null}
                {openMode === 'all' && openHasMore ? (
                  <Pressable onPress={() => void loadMoreOpenIcons()} style={styles.iconCell}>
                    <Text variant="label" weight="700" color="accent">加载更多</Text>
                    <Text variant="label" color="muted2">{openIcons.length} / {openTotal || '…'}</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : (
              <View style={styles.iconGrid}>
                {officialIcons.map(asset => (
                  <Pressable
                    key={asset.id}
                    onPress={() => {
                      setIconBusy(asset.id);
                      void editor
                        .applyOfficialIcon(asset)
                        .catch(error => editor.say(`图标失败：${String((error as Error).message ?? error)}`))
                        .finally(() => setIconBusy(''));
                    }}
                    style={styles.iconCell}
                  >
                    <OfficialIconImage
                      asset={asset}
                      style={styles.iconImage}
                      resizeMode="contain"
                      onError={message => setOfficialIconError(prev => prev || message)}
                    />
                    <Text variant="label" color="muted2" numberOfLines={1}>{asset.key.replace(/_icon$/, '')}</Text>
                  </Pressable>
                ))}
                {officialIconError ? (
                  <>
                    <Text variant="label" color="warn">{officialIconError}</Text>
                    {/登录/.test(officialIconError) ? (
                      <Pressable onPress={() => openLoginPrompt('官方图标需要登录引力号')} style={styles.iconCell}>
                        <Text variant="label" weight="700" color="accent">去登录</Text>
                      </Pressable>
                    ) : null}
                    <Pressable onPress={() => { setOfficialIconError(''); setOfficialIcons([]); setOfficialIconsReload(v => v + 1); }} style={styles.iconCell}>
                      <Text variant="label" weight="700" color="accent">重试</Text>
                    </Pressable>
                  </>
                ) : null}
                {iconBusy === 'official' ? <Text variant="label" color="muted2">加载官方图标…</Text> : null}
                {!officialIcons.length && iconBusy !== 'official' ? (
                  <Text variant="label" color="muted2">还没有官方图标索引：先导入一份你自己的官方表盘。</Text>
                ) : null}
              </View>
            )}
          </Card>
        </>
      ) : null}

      {activeTab === 'aod' && tabAllowed('aod') ? (
        <Card title="常亮显示" hint="手腕放下时显示；最多 4 个实时值。">
          <View style={styles.switchRow}>
            <Text variant="caption" weight="700">开启常亮预览</Text>
            <Switch value={editor.aodMode} onValueChange={value => editor.setAodMode(value)} />
          </View>
          <Text variant="caption" weight="700" color="muted" style={styles.sub}>预览亮度</Text>
          <Slider
            minimumValue={0.25}
            maximumValue={1}
            step={0.05}
            value={editor.aodDim}
            onValueChange={value => editor.setAodDim(value)}
            minimumTrackTintColor={colors.accent}
            maximumTrackTintColor={colors.sandDeep}
            thumbTintColor={colors.accent}
          />
          {time ? (
            <>
              <View style={styles.switchRow}>
                <Text variant="caption" weight="700">显示秒</Text>
                <Switch
                  value={Boolean(time.binding?.showSeconds)}
                  onValueChange={value => editor.setBindingValue(time.id, 'showSeconds', value)}
                />
              </View>
              <View style={styles.switchRow}>
                <Text variant="caption" weight="700">显示日期</Text>
                <Switch
                  value={Boolean(dateComponent)}
                  onValueChange={value => (value ? editor.addComponent('date') : dateComponent && editor.removeComponent(dateComponent.id))}
                />
              </View>
            </>
          ) : null}
        </Card>
      ) : null}
      {showHome ? (
        <Card title="更多设置" hint="上面五张是这一屏常调的；下面这些点进去是单独一页。">
          {HOME_ROWS.map(row => (
            <Pressable
              key={row.id}
              accessibilityRole="button"
              accessibilityLabel={row.label}
              onPress={() => onChangeTab(row.id)}
              style={styles.homeRow}>
              <View style={styles.homeText}>
                <Text variant="caption" weight="700">{row.label}</Text>
                <Text variant="label" color="muted2" numberOfLines={1}>{row.hint}</Text>
              </View>
              <Text variant="caption" color="muted2">›</Text>
            </Pressable>
          ))}
          <View style={styles.chipRow}>
            <Chip label="已添加元素" onPress={() => onChangeTab('arrange')} />
          </View>
          <Text variant="label" color="muted2" style={styles.fontHint}>
            加元素点顶部「添加元素」；点画布上的元素就直接改它。
          </Text>
        </Card>
      ) : null}

      {/* FX-2237cg：部件卡（负号 · 全局 / 控件槽），与网页同一份 configAssetOverrides。 */}
      {showHome ? <ErrorBoundary><ConfigAssetCards editor={editor} /></ErrorBoundary> : null}

      <CorosLoginModal visible={corosOpen} onClose={() => setCorosOpen(false)} onBound={afterCorosBound} />
      <AccountLoginSheet
        visible={officialLoginOpen}
        hint="请登录引力号后使用"
        onClose={() => setOfficialLoginOpen(false)}
        onLoggedIn={() => {
          setOfficialLoginOpen(false);
          officialRetried.current = false;
          void loadOfficial(officialCatalog);
        }}
      />
    </View>
  );
}

/* FX-2237cd：顶部固定导轨（网页端 `#feAddBar` 的对应物）——
   「添加元素」永远在第一颗，不随功能卡横滑；选中元素时显示「当前对象」。 */
export function EditorAddBar({
  editor,
  onAdd,
  onLayers,
  onTab,
  onClear,
}: {
  editor: ProEditor;
  onAdd: () => void;
  onLayers: () => void;
  onTab: (id: EditorTabId) => void;
  onClear?: () => void;
}) {
  const selected = editor.selectedLayer;
  const component = selected ? editor.findLayer(selected.id)?.component : null;
  const name = String((component as any)?.name ?? (component as any)?.id ?? selected?.id ?? '元素');
  const count = (editor.project.design.components ?? []).length;
  return (
    <View style={styles.addBar}>
      <Pressable accessibilityRole="button" accessibilityLabel="添加元素" onPress={onAdd} style={styles.addChip}>
        <Text variant="caption" weight="800" color="onAccent">＋ 添加元素</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`已添加 ${count} 个元素`}
        onPress={onLayers}
        style={styles.railChip}>
        <Text variant="caption" weight="700" color="muted">已添加 {count}</Text>
      </Pressable>
      {selected ? (
        <View style={[styles.curChip, styles.curChipOn]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`当前对象：${name}`}
            onPress={() => onTab(tabForComponent(component, {aod: editor.aodMode}))}
            style={styles.curChipMain}>
            <View style={styles.curBadge}>
              <Text variant="label" weight="800" color="accent">{String(name).slice(0, 1)}</Text>
            </View>
            <Text variant="caption" weight="700" color="accent" numberOfLines={1} style={{flex: 1}}>
              当前对象 · {name}
            </Text>
          </Pressable>
          <LockStatusButton
            locked={Boolean((component as any)?.locked)}
            onPress={() => editor.toggleLock(selected.id)}
            compact
          />
          <Pressable accessibilityRole="button" accessibilityLabel="取消选中" onPress={onClear} hitSlop={8} style={styles.curClear}>
            <Icon name="close" size={14} color="accent" />
          </Pressable>
        </View>
      ) : (
        <View style={styles.curChip}>
          <Text variant="caption" weight="600" color="muted2" numberOfLines={1}>
            点画布上的元素，就能改它
          </Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  /* FX-2237cd：顶部固定导轨（对应网页 `#feAddBar`）：添加元素 / 已添加 / 当前对象。 */
  addBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: space.l,
    paddingTop: 8,
    paddingBottom: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
    backgroundColor: colors.panel,
  },
  addChip: {
    height: 34,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  railChip: {
    height: 34,
    paddingHorizontal: 12,
    borderRadius: radius.pill,
    backgroundColor: colors.sand,
    alignItems: 'center',
    justifyContent: 'center',
  },
  curChip: {
    flex: 1,
    minWidth: 0,
    height: 34,
    paddingHorizontal: 12,
    borderRadius: radius.pill,
    backgroundColor: colors.accentPill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  /* FX-2237ck：当前对象要一眼看出来（图标 + 名字 + 取消选中）。 */
  curChipOn: {flexDirection: 'row', gap: 6, borderWidth: 1, borderColor: colors.accent, paddingLeft: 4, paddingRight: 8},
  curChipMain: {flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6},
  curBadge: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.panel,
  },
  curClear: {width: 24, height: 24, alignItems: 'center', justifyContent: 'center'},
  /* 「表盘」总览的一行（一页一页）。 */
  homeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  homeText: {flex: 1, minWidth: 0, gap: 1},
  backRow: {paddingHorizontal: space.l, paddingTop: 10, paddingBottom: 2},
  tabStrip: {gap: 8, paddingHorizontal: space.l, paddingVertical: space.s},
  tab: {paddingHorizontal: 12, paddingVertical: 7, borderRadius: radius.pill, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line},
  tabOn: {backgroundColor: colors.accentPill, borderColor: colors.accent},
  card: {
    marginHorizontal: space.l,
    marginBottom: space.l,
    backgroundColor: colors.panel,
    borderRadius: radius.xl,
    padding: space.l,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  cardHint: {marginTop: 2, lineHeight: 17},
  cardBody: {marginTop: space.s, gap: 8},
  chipRow: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  chip: {paddingHorizontal: 12, paddingVertical: 8, borderRadius: radius.pill, backgroundColor: colors.sand},
  chipOn: {backgroundColor: colors.accentPill},
  switchRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12},
  padRow: {flexDirection: 'row', alignItems: 'center', gap: 16},
  pad: {alignItems: 'center', gap: 6},
  padMid: {flexDirection: 'row', alignItems: 'center', gap: 6},
  padBtn: {width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.sand},
  centerBtn: {paddingHorizontal: 14, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line},
  strip: {gap: 10, paddingVertical: 4},
  officialCard: {width: 108, gap: 2},
  officialThumb: {width: 108, height: 108, borderRadius: 18, backgroundColor: colors.sand},
  loginBox: {gap: 8, paddingVertical: 8},
  template: {width: 92, gap: 4},
  templateThumb: {width: 92, height: 92, borderRadius: 46, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.sand, borderWidth: 1, borderColor: colors.line},
  fontCard: {width: 84, paddingVertical: 8, alignItems: 'center', gap: 2, borderRadius: radius.md, backgroundColor: colors.sand},
  fontHint: {marginTop: 6, marginBottom: 2, lineHeight: 17},
  fontPreview: {width: 64, height: 36},
  fontCardOn: {backgroundColor: colors.accentPill},
  fontCurrent: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8},
  sub: {marginTop: 4},
  input: {
    marginTop: 4,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    paddingHorizontal: 12,
    paddingVertical: 8,
    color: colors.text,
    fontSize: 14,
  },
  loadBarBox: {gap: 6, paddingVertical: 8},
  loadBarTrack: {height: 5, borderRadius: 3, backgroundColor: colors.panel2, overflow: 'hidden'},
  loadBarFill: {height: 5, width: '42%', borderRadius: 3, backgroundColor: colors.accent, opacity: 0.65},
  chartRow: {flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line},
  search: {marginTop: 8, borderWidth: 1, borderColor: colors.line, borderRadius: radius.md, paddingHorizontal: 10, paddingVertical: 8, color: colors.text, backgroundColor: colors.panel},
  iconGrid: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingVertical: 8},
  iconCell: {width: 62, alignItems: 'center', gap: 2, paddingVertical: 6, borderRadius: radius.md, backgroundColor: colors.sand},
  iconFav: {position: 'absolute', top: 2, right: 4, fontSize: 11},
  iconImage: {width: 28, height: 28},
  fontRow: {paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line, gap: 2},
  animPreview: {width: '100%', height: 160, borderRadius: radius.md, backgroundColor: colors.sand},
  animThumbWrap: {borderWidth: 2, borderColor: 'transparent', borderRadius: 10},
  animThumbOn: {borderColor: colors.accent},
  animThumb: {width: 48, height: 48, borderRadius: 8},
  cropRow: {flexDirection: 'row', alignItems: 'center', gap: 8},
  cropLabel: {width: 28},
  sizeRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 18},
  roundBtn: {width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.sand},
  swatchRow: {flexDirection: 'row', flexWrap: 'wrap', gap: 10},
  swatch: {width: 34, height: 34, borderRadius: 17, borderWidth: 2, borderColor: colors.line},
  swatchOn: {borderColor: colors.accent},
  themeCard: {alignItems: 'center', gap: 4},
  themeDots: {flexDirection: 'row', gap: 2},
  themeDot: {width: 16, height: 16, borderRadius: 8, borderWidth: 1, borderColor: colors.line},
  roleRow: {gap: 4},
  roleLabel: {},
  roleSwatches: {gap: 8},
  swatchSmall: {width: 26, height: 26, borderRadius: 13, borderWidth: 1, borderColor: colors.line},
});
