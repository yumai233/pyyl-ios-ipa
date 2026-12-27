/**
 * EditorProScreen.tsx — 完整模式主界面（原生 UI，无 WebView）
 *
 * 2026-12-09 重排（站长：功能项对齐参考 App，排版要更好看、不要重叠）：
 *   顶栏（返回 / 名称+机型 / 撤销重做 / 更多）
 *   → 预览块（表盘 + 排列 + 机型 + 亮度）
 *   → 页签条（排列/添加/模板/时钟/背景/颜色/日期/实时数据/手表状态/图标/常亮）
 *   → 卡片内容（内联滚动，不再用半屏弹层盖住画布）
 *   → 右上角安装到手表 / 保存（完整编辑器不再有底部固定条）
 * 发布/导入/装机/自动化/图层/属性 收进「更多」，避免首屏堆满入口。
 */
import { DEFAULT_DATE_LANGUAGE } from '../../../../src/watchfaces/editor/DateLanguageDefaults.mjs';
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Alert, BackHandler, Modal, ScrollView, StyleSheet, TextInput, useWindowDimensions, View} from 'react-native';
import {launchImageLibrary} from 'react-native-image-picker';
import {photoFileUri} from '../editor/panels/photoData';
import {useRoute} from '@react-navigation/native';
import {useSafeNavigation as useNavigation} from '../../app/navigation/useSafeNavigation';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, radius, space} from '../../design/tokens';
import {Icon} from '../../ui/Icon';
import type {IconName} from '../../ui/Icon';
import {Chip} from '../../ui/Chip';
import {Pressable} from '../../ui/Pressable';
import {BackButton} from '../../ui/BackButton';
import {renderDesignPreview} from '../../engine/bridge';
import {sourceFontSizeInMaster} from '../../../../src/watchfaces/editor/ControlValue.mjs';
import {buildRenderPayload, hydrateProjectFileUris, payloadKb} from './renderPayload';
import {Text} from '../../ui/Text';
import {Sheet} from '../../ui/Sheet';
import {Button} from '../../ui/Button';
import {HeaderPill} from '../../ui/HeaderPill';
import {ProCanvas} from './ProCanvas';
import {CanvasStage} from '../editor/canvas/CanvasStage';
import {StageNextButton} from '../../components/StageNextButton';
import {useProEditor, findLayer} from './useProEditor';
import {tabForComponent} from './tabForComponent';
import {mark} from '../../app/breadcrumb';
import {EditorTabs, EditorAddBar, type EditorTabId} from './panels/EditorTabs';
import {FeedbackSheet} from './panels/FeedbackSheet';
import {collectDiagnosticsBundle} from '../../app/diagnostics/report';
import {EarlyTestModal} from '../../ui/EarlyTestModal';
import {InstallPublishPanel, ImportPanel, AutomationPanel} from './panels/ExtrasPanels';
import {AiPanel} from './panels/AiPanel';
import {buildScene} from '../../editor-core';
import {normalizeDesignForPublish} from '../../../../src/watchfaces/editor/DesignRepair.mjs';
import {compileFullProject} from '../publish/compilePipeline';
import {prepareDesignFonts} from '../../data/local/fonts';
import {encodeBase64} from '../../data/local/base64';
import {subscribeDraftName} from '../../data/local/drafts';
import {
  createGenerationGate,
  dragCacheKeyOf,
  proFrameKeyOf,
  proScopeKeyOf,
  putFrameCache,
  resolveDragPlan,
  resolveDrawPlan,
  resourceDigestOf,
} from '../../editor-core/CanvasFramePlan.mjs';

type SheetId = 'more' | 'import' | 'install' | 'automation' | 'guides' | 'preview' | 'face' | 'ai';

/* 2026-12-14（站长）：元素清单不再是悬浮窗，也不是「更多」里的一行 —— 顶部「已添加」直接展开下面的清单卡。
   2026-12-15：以前这张表是空的 ⇒ 右轨「更多」打开是一张空白抽屉；现在把导入 / 自动化 / AI 放回来。 */
const MORE_ROWS: {id: SheetId; label: string; icon: 'layers' | 'sliders' | 'cloud' | 'download' | 'bluetooth' | 'settings' | 'device' | 'star'}[] = [
  {id: 'import', label: '导入设计包', icon: 'download'},
  {id: 'automation', label: '自动化命令', icon: 'settings'},
  {id: 'ai', label: 'AI 助手（beta）', icon: 'star'},
];

export function EditorProScreen() {
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const insets = useSafeAreaInsets();
  const {width, height} = useWindowDimensions();
  const editor = useProEditor({designId: route.params?.designId, targetId: route.params?.targetId});
  /* FX-2758：安装页改名后同步回当前工程名，避免完整编辑器返回保存时把草稿名盖回旧值。 */
  useEffect(
    () =>
      subscribeDraftName((id, name) => {
        if (id !== String(editor.draftId || '')) return;
        editor.syncProjectName(name);
      }),
    [editor.draftId, editor.syncProjectName],
  );
  const [tab, setTab] = useState<EditorTabId>('home');
  const [sheet, setSheet] = useState<SheetId | null>(null);
  const [zoom, setZoom] = useState(1);
  /* FX-2237bm：网格开关（与网页端同一件事）。 */
  const [grid, setGrid] = useState(false);
  /* FX-2237cf（站长 2026-12-14「完全按照网页端」）：辅助线面板的状态 ——
     吸附 / 网格间距 / 标尺 / 安全区 + 内缩 / 参考线。 */
  const [gridSize, setGridSize] = useState(8);
  const [ruler, setRuler] = useState(false);
  const [snapOn, setSnapOn] = useState(true);
  const [safeInset, setSafeInset] = useState<number | null>(null);
  const [guideLines, setGuideLines] = useState<{v: number[]; h: number[]}>({v: [], h: []});
  /* 全屏预览（网页「全屏」）。 */
  const [fullscreen, setFullscreen] = useState(false);
  /* 2026-12-15（站长）铁律：顶栏两行小字 —— 第一行表盘名，第二行绿点 + 保存时间；
     画布下方不再重复显示表盘名/元素数。 */
  const savedClock = (() => {
    const d = editor.savedAt instanceof Date ? editor.savedAt : new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  })();
  /* 2026-12-15（站长）：「上下拖动编辑器会非常快地闪动，菜单内容少的更明显。」
     根因：滚动时同时改预览的 width/height 和两侧按钮的 height —— 都是布局属性。
     内容高度每帧变 ⇒ ScrollView 的滚动偏移被重新夹取 ⇒ collapse 抖回 ⇒ 尺寸又变（反馈环），
     内容短（可滚动范围小）时尤其明显。现在预览和按钮尺寸固定，不做任何滚动联动。 */
  const [addOpen, setAddOpen] = useState(false);
  /* 添加到表盘的搜索（网页 `#feAddSearch`）。 */
  const [addQuery, setAddQuery] = useState('');
  /* 顶栏「反馈 Bug」。 */
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  /* 2026-12-24 站长：打开编辑器先强弹「早期测试版本」提示，必须点按钮关闭。 */
  const [earlyTestOpen, setEarlyTestOpen] = useState(true);
  /* FX-2237at：多选（与网页端左侧「多选」同一件事）——点画布累加/取消，批量隐藏/锁定/删除。 */
  const [multiMode, setMultiMode] = useState(false);
  const [multiIds, setMultiIds] = useState<string[]>([]);
  /* FX-2237n：控件槽 / 图表页的「预览第几页」只影响画布，不改设计稿。 */
  const [controlPage, setControlPage] = useState<string | null>(null);
  const [chartPreview, setChartPreview] = useState<string | null>(null);
  /* 动画预览：有帧就按 120ms 循环（导出仍需编译链）。 */
  const animFrames: string[] = Array.isArray((editor.project.design as any)?.animation?.frames)
    ? ((editor.project.design as any).animation.frames as string[]).filter(Boolean)
    : [];
  const [animTick, setAnimTick] = useState(0);
  useEffect(() => {
    if (animFrames.length < 2) return;
    const timer = setInterval(() => setAnimTick(value => value + 1), 120);
    return () => clearInterval(timer);
  }, [animFrames.length]);
  const previewFrameUri = animFrames.length ? animFrames[animTick % animFrames.length] : null;

  /* FX-2237cd：取消选中就回到「表盘」总览，避免停在上一个元素的页里却什么都没有。 */
  useEffect(() => {
    if (!editor.selectedLayer) setTab(current => (current === 'home' ? current : 'home'));
  }, [editor.selectedLayer]);

  /* FX-2237ay：面包屑 —— 崩了也能知道走到哪一步（诊断页可见）。 */
  useEffect(() => {
    mark('editorpro:mount');
    /* FX-2237bd：第一帧上屏后另一条 —— 有它却没 project-ok/render-ok 说明是「挂上去之后」崩的。 */
    const ready = setTimeout(() => mark('editorpro:ui:ready'), 0);
    return () => clearTimeout(ready);
  }, []);
  useEffect(() => {
    if (!editor.loading) mark('editorpro:project-ok');
  }, [editor.loading]);
  /* 首帧之后 800ms 还在，就说明画布真的挂住了（崩在这一步之前就只会留 project-ok）。 */
  useEffect(() => {
    const timer = setTimeout(() => mark('editorpro:render-ok'), 800);
    return () => clearTimeout(timer);
  }, []);

  /* FX-2237aq：手机返回键先关弹层，再回上一层；绝不直接退出软件。 */
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (sheet) {
        setSheet(null);
        return true;
      }
      if (addOpen) {
        setAddOpen(false);
        return true;
      }
      if (navigation.canGoBack()) {
        /* FX-2663：离开立刻返回；草稿落盘在后台继续，不再等重渲封面把返回键卡死。 */
        leavingRef.current = true;
        void editor.save(true, {withCover: true}).catch(() => {});
        navigation.goBack();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [sheet, addOpen, navigation, editor]);

  /* 任何返回路径（含 iOS 侧滑/手势）都立刻离开；保存/封面刷新在后台继续。 */
  useEffect(() => {
    const unsub = (navigation as any).addListener('beforeRemove', (event: any) => {
      if (leavingRef.current) return;
      event.preventDefault();
      leavingRef.current = true;
      void editor.save(true, {withCover: true}).catch(() => {});
      navigation.dispatch(event.data.action);
    });
    return () => { try { unsub(); } catch { /* 老导航版本无返回值 */ } };
  }, [navigation, editor]);

  /* FX-2237p：预览自动适应可用高度（不再手动拖分隔条）。
     网页端 Link 的画布会跟着可用区域自己缩放；这里同样按「屏高 - 安全区」的 46% 取，
     宽度再留 32px，横竖屏/键盘变化都会自动重算。 */
  /* 预览尺寸要**同时容下左右两条动作轨**（各 52px + 间距），否则右侧「亮屏/安装/保存」会被裁掉。 */
  const RAIL_W = 52;
  const previewSize = useMemo(
    () => Math.max(
      180,
      Math.min(
        Math.round(width - 32 - RAIL_W * 2 - 12),
        Math.round(Math.max(320, height - insets.top - insets.bottom) * 0.46),
        380,
      ),
    ),
    [width, height, insets.top, insets.bottom],
  );

  /* FX-2237bh（站长：「上下滑编辑器，上面预览极其卡顿、一直在闪」）：
     以前滚动跨阈值就把预览缩一档（改宽高 + transform）——每次都重新布局 + 重绘整块 SVG，
     而且高度一跳会让内容跟着跳，看起来就是滚一下闪一下。
     现在**预览尺寸固定**、滚动完全不 setState：只滚下面的面板，预览原地不动。 */

  /* FX-2237n：与网页 `feWatchBack` 同一套「下一页」——先翻图表页，没有多页时才切控件槽指标。
     预览只改本地 view（不改设计稿）；画布和引擎渲染都吃这份 previewDesign。 */
  const chartPages = useMemo(
    () => (editor.project.design.components ?? []).filter(
      (c: any) => c && c.binding?.metric === 'chart_page' && c.binding?.pageHidden !== true,
    ),
    [editor.project.design.components],
  );
  /* 控件槽是一整族互斥的数据页：`complication` 的 controlMetrics + 源包里同族的
     battery / date / 其它 `keyFamily:"control"` 组件。以前手机端把它们同时画出来，
     看起来就是「文字图标全贴在一块儿」。这里按页只留一组。 */
  const controlGroups = useMemo(() => {
    const comps = editor.project.design.components ?? [];
    const complication = comps.find(
      (c: any) => c && (c.type === 'complication' || c.binding?.metric === 'complication'),
    ) ?? null;
    const metrics = Array.isArray(complication?.binding?.controlMetrics)
      ? complication.binding.controlMetrics.filter(Boolean).map(String)
      : [];
    const extras = comps.filter(
      (c: any) => c && c !== complication && c.binding?.keyFamily === 'control',
    );
    const groups: Array<{id: string; kind: 'slot' | 'group'; metric?: string; components: any[]}> = [];
    for (const metric of metrics) {
      groups.push({id: `slot:${metric}`, kind: 'slot', metric, components: complication ? [complication] : []});
    }
    const byKey = new Map<string, any[]>();
    for (const component of extras) {
      const key = component.type === 'battery'
        ? 'battery'
        : component.type === 'date'
          ? `date:${String(component.binding?.language ?? DEFAULT_DATE_LANGUAGE)}`
          : `${String(component.type ?? '')}:${String(component.binding?.metric ?? component.id ?? '')}`;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key)!.push(component);
    }
    for (const [key, list] of byKey) groups.push({id: `group:${key}`, kind: 'group', components: list});
    return {complication, groups};
  }, [editor.project.design.components]);
  const controlPages = controlGroups.groups;
  const currentControlPage = useMemo(() => {
    if (!controlPages.length) return '';
    if (controlPage && controlPages.some(page => page.id === controlPage)) return controlPage;
    const preferred = String(controlGroups.complication?.binding?.controlPreview ?? '');
    const preferredId = preferred ? `slot:${preferred}` : '';
    if (preferredId && controlPages.some(page => page.id === preferredId)) return preferredId;
    return controlPages[0]?.id ?? '';
  }, [controlPages, controlPage, controlGroups.complication]);
  const currentChartPage = useMemo(() => {
    if (!chartPages.length) return '';
    if (chartPreview && chartPages.some((c: any) => String(c.binding?.chartPage) === chartPreview)) return chartPreview;
    return String(chartPages[0]?.binding?.chartPage ?? '');
  }, [chartPages, chartPreview]);
  const pageTarget = useMemo(() => {
    if (editor.aodMode) return null;
    if (chartPages.length > 1) {
      const chartAt = Math.max(0, chartPages.findIndex(
        (c: any) => String(c.binding?.chartPage ?? '') === currentChartPage,
      ));
      const inControl = controlPages.length > 1 && controlPage !== null
        && controlPages.some(page => page.id === controlPage);
      /* V2-12：图表页全部翻完后进入控件页，控件页翻完回到图表首页；
         否则图表与控件同时多页时控件槽永远不可达。 */
      if (!(inControl && chartAt >= chartPages.length - 1)) return {kind: 'chart' as const};
    }
    return controlPages.length > 1 ? {kind: 'control' as const} : null;
  }, [editor.aodMode, chartPages, controlPages, currentChartPage, controlPage]);
  /* 2026-12-18：按「哪一页」生成预览用的设计（只改 view、不改设计稿）。
     以前写死只算当前页，没法提前把别的页渲染出来（见下面「切页预渲染」）。 */
  const buildPreviewDesign = useCallback((chartId: string, controlId: string) => {
    const base = editor.project.design as Record<string, any>;
    let components = Array.isArray(base.components) ? base.components : [];
    if (chartPages.length > 1) {
      components = components.filter(
        (c: any) => !chartPages.includes(c) || String(c?.binding?.chartPage ?? '') === chartId,
      );
    }
    if (controlPages.length > 1) {
      const page = controlPages.find(item => item.id === controlId);
      if (page?.kind === 'slot') {
        components = components.filter(
          (c: any) => c === controlGroups.complication || c?.binding?.keyFamily !== 'control',
        );
        components = components.map((c: any) => {
          if (c !== controlGroups.complication) return c;
          const metric = String(page.metric ?? '');
          const slots = Array.isArray(c.binding?.controlSlots) ? c.binding.controlSlots : [];
          const slot = slots.find((s: Record<string, any>) => String(s?.id ?? '') === metric);
          /* FX-2655：slot.fontSize 记的是源机型 px；Pro 设计稿是 800 母版。 */
          const sourceScreen = Number((editor.project.design as any)?.importMeta?.sourceConfig?.screen) || 0;
          const slotFont = sourceFontSizeInMaster(slot?.fontSize, sourceScreen, 800);
          /* FX-2656：每个指标有自己的 rect（800 母版坐标）；只换 fontSize 不换盒子，
             非首指标的图标/数值会被画进首指标的窄盒里和别的页叠在一起。 */
          const rect = slot?.rect;
          const slotBox = rect && Number.isFinite(Number(rect.x)) && Number.isFinite(Number(rect.y))
            && Number(rect.w) > 0 && Number(rect.h) > 0
            ? {x: Number(rect.x), y: Number(rect.y), w: Number(rect.w), h: Number(rect.h)}
            : null;
          return {
            ...c,
            ...(slotBox ? {box: {...(c.box ?? {}), ...slotBox}} : null),
            binding: {...(c.binding ?? {}), controlPreview: metric},
            style: {
              ...(c.style ?? {}),
              ...(slotFont > 0 ? {fontSize: slotFont} : {}),
              ...(slot?.align ?? {}),
              ...(slot?.color ? {color: slot.color} : {}),
              ...(slot?.font ? {officialFont: slot.font, fontSource: 'custom', fontId: `f_${c.id}`} : {}),
            },
          };
        });
      } else if (page?.kind === 'group') {
        const keep = new Set(page.components);
        components = components.filter(
          (c: any) => keep.has(c) || c?.binding?.keyFamily !== 'control',
        );
      }
    }
    return {...base, components};
  }, [editor.project.design, chartPages, controlPages, controlGroups.complication]);
  const previewDesign = useMemo(
    () => buildPreviewDesign(currentChartPage, currentControlPage),
    [buildPreviewDesign, currentChartPage, currentControlPage],
  );
  const previewProjectRaw = useMemo(
    () => ({...editor.project, design: previewDesign}),
    [editor.project, previewDesign],
  );
  const previewScene = useMemo(() => {
    try {
      return buildScene(previewProjectRaw, {
        target: editor.target,
        mode: editor.aodMode ? 'aod' : 'bright',
        sample: editor.sample,
        officialFont:
          editor.officialFontId && editor.officialFontFrames
            ? {id: editor.officialFontId, kind: editor.officialFontKind, frames: editor.officialFontFrames}
            : null,
      });
    } catch {
      return editor.scene;
    }
  }, [
    previewProjectRaw,
    editor.target,
    editor.aodMode,
    editor.sample,
    editor.officialFontId,
    editor.officialFontKind,
    editor.officialFontFrames,
    editor.scene,
  ]);
  const resourceDigest = useMemo(
    () => resourceDigestOf(previewDesign, {entries: editor.project.entries}),
    [previewDesign, editor.project.entries],
  );
  const renderMode = editor.aodMode ? 'aod' : 'bright';
  const renderKey = proFrameKeyOf({
    target: editor.target,
    mode: renderMode,
    size: previewSize,
    version: editor.version,
    chartPage: currentChartPage,
    controlPage: currentControlPage,
    sample: editor.sample,
    resourceDigest,
  });
  const renderScopeKey = proScopeKeyOf({
    target: editor.target,
    mode: renderMode,
    size: previewSize,
    chartPage: currentChartPage,
    controlPage: currentControlPage,
    resourceDigest,
  });
  const [renderUri, setRenderUri] = useState<string | null>(null);
  const [renderUriKey, setRenderUriKey] = useState('');
  const [renderFailed, setRenderFailed] = useState(false);
  const [renderAttempt, setRenderAttempt] = useState(0);
  const renderCache = useRef(new Map<string, string>()).current;
  const lastFrameRef = useRef<{key: string; scopeKey: string; uri: string}>({key: '', scopeKey: '', uri: ''});
  const renderGate = useRef(createGenerationGate()).current;
  /* FX-2237o：拖动跟手——选中层先从静态图里拿掉，由 ProCanvas 按手指位移实时画。 */
  const [dragging, setDragging] = useState(false);
  const [dragBaseUri, setDragBaseUri] = useState<string | null>(null);
  /* FX-2237ca：拖动时用「上一张整图」裁出选中层来跟手（与松手后的像素一致）。 */
  const [dragSpriteUri, setDragSpriteUri] = useState<string | null>(null);
  /* 当前完整整帧真正 onLoad 上屏的 URI：松手后要等新整帧解码完成才撤底图+切片，绝不闪空帧。 */
  const [paintedFrameUri, setPaintedFrameUri] = useState<string | null>(null);
  const selectionRef = useRef<string | null>(null);
  selectionRef.current = editor.selection;
  /* 2026-12-14（站长）：拖动只该带着**元素本身**走。以前裁的是整张渲染图的一块矩形，
     连背景/邻居一起被拖走（看起来就是「框住的那块也在动」）。这里额外渲一张
     「只有这个元素、背景透明」的图，拖动时只裁它。 */
  const dragLayerCache = useRef<{id: string; key: string; uri: string} | null>(null);
  const [settleDrag, setSettleDrag] = useState<{dx: number; dy: number} | null>(null);
  const dragIdRef = useRef('');
  const dragSeq = useRef(0);
  const dragGate = useRef(createGenerationGate()).current;
  const dragUriKeys = useRef<{base: string; sprite: string}>({base: '', sprite: ''});
  const dragCache = useRef<{id: string; key: string; uri: string} | null>(null);
  /* FX-2716：选中预热也按 1× 出图，起手拖动直接复用进行中的预热代次（不再重开一版）。 */
  const dragPreheatRef = useRef<{id: string; key: string; gen: number; pending: number; base: boolean; layer: boolean} | null>(null);
  const leavingRef = useRef(false);
  const settleRef = useRef(false);
  const settleFromKeyRef = useRef('');
  /* 第 13 轮：拖动缓存键含目标/模式/尺寸/版本/两页/场景/资源摘要（修掉切页后拖到旧页切片）。 */
  const dragBaseKey = useMemo(
    () => dragCacheKeyOf({
      target: editor.target,
      mode: renderMode,
      size: previewSize,
      version: editor.version,
      chartPage: currentChartPage,
      controlPage: currentControlPage,
      sample: editor.sample,
      resourceDigest,
    }),
    [editor.target, renderMode, previewSize, editor.version, currentChartPage, currentControlPage, editor.sample, resourceDigest],
  );
  const exactRenderUri = renderUriKey === renderKey
    ? (renderUri || renderCache.get(renderKey) || null)
    : (renderCache.get(renderKey) || null);
  const frameDecision = resolveDrawPlan({
    key: renderKey,
    scopeKey: renderScopeKey,
    exactUri: exactRenderUri,
    lastFrame: lastFrameRef.current,
    engineRequired: true,
    allowVector: false,
  });
  const currentRenderUri = frameDecision.uri;
  const frameWaiting = frameDecision.waiting || renderFailed;
  /* 第 13 轮：切页/切模式/切尺寸/资源变化立即作废进行中的拖动代次与旧切片。 */
  useEffect(() => {
    dragGate.invalidate();
    dragPreheatRef.current = null;
    dragCache.current = null;
    dragLayerCache.current = null;
    dragIdRef.current = '';
    dragUriKeys.current = {base: '', sprite: ''};
    settleRef.current = false;
    setDragging(false);
    setSettleDrag(null);
    setDragBaseUri(null);
    setDragSpriteUri(null);
  }, [renderScopeKey, dragGate]);
  const renderDragBase = useCallback(async (id: string, generation?: number) => {
    /* 第 13 轮：任何异步结果都必须属于当前代次/当前键，否则丢弃，绝不写入缓存。 */
    if (!ENGINE_PREVIEW) return null;
    const keyAtStart = dragBaseKey;
    const gen = generation ?? dragGate.begin(keyAtStart);
    const baseDesign = {
      ...(previewDesign as Record<string, any>),
      components: ((previewDesign as Record<string, any>).components ?? []).filter(
        (c: any) => String(c?.id ?? '') !== id,
      ),
    };
    const baseProject = await hydrateProjectFileUris({...previewProjectRaw, design: baseDesign});
    if (!dragGate.isCurrent(gen, keyAtStart) || keyAtStart !== dragBaseKey) return null;
    const result = await renderDesignPreview(
      /* FX-2237bw：放大预览不模糊，拖动底图仍按 2× 目标渲染（FX-2716 只把空闲预热提前到 0ms + 复用同一代次）。 */
      buildRenderPayload(baseProject, editor.target * 2, renderMode, editor.sample),
    );
    if (!dragGate.isCurrent(gen, keyAtStart)) return null;
    dragCache.current = {id, key: keyAtStart, uri: result.dataUrl};
    return result.dataUrl;
  }, [previewDesign, previewProjectRaw, editor.target, renderMode, editor.sample, dragBaseKey, dragGate]);
  /* 2026-12-14：只渲染选中元素自己（透明背景）——拖动时跟手的是它，不会把框里那块背景一起拖走。 */
  const renderDragLayer = useCallback(async (id: string, generation?: number) => {
    if (!ENGINE_PREVIEW) return null;
    const keyAtStart = dragBaseKey;
    const gen = generation ?? dragGate.begin(keyAtStart);
    const layerDesign = {
      ...(previewDesign as Record<string, any>),
      /* 引擎只认 6 位 hex；这个非法值会让它明确「不画背景」并留 warning，正好得到透明像素。 */
      background: {color: '#00000000', opacity: 0, imageId: null, gradient: null},
      components: ((previewDesign as Record<string, any>).components ?? []).filter(
        (c: any) => String(c?.id ?? '') === id,
      ),
    };
    const project = await hydrateProjectFileUris({...previewProjectRaw, design: layerDesign});
    if (!dragGate.isCurrent(gen, keyAtStart) || keyAtStart !== dragBaseKey) return null;
    /* 2026-12-18：贴图只在拖动那一瞬显示（松手就换成整帧），按 1× 渲染足够，像素少 4 倍、回包快得多。 */
    const result = await renderDesignPreview(
      buildRenderPayload(project, editor.target, renderMode, editor.sample),
    );
    if (!dragGate.isCurrent(gen, keyAtStart)) return null;
    dragLayerCache.current = {id, key: keyAtStart, uri: result.dataUrl};
    return result.dataUrl;
  }, [previewDesign, previewProjectRaw, editor.target, renderMode, editor.sample, dragBaseKey, dragGate]);
  /* 选中后静置 60ms 先备两张图：①没有选中层的底图；②只有选中层、透明底的贴图。
     真正拖起来就不用等引擎。2026-12-18（站长：一拖就冒「正在准备拖动切片」）：原来的 320ms 太长，
     手快点选完立刻拖根本来不及；改成 60ms（只够合并一次连点）+ 拖动时优先复用同一元素的旧贴图。 */
  useEffect(() => {
    if (!editor.selection || dragging || settleDrag) return;
    const id = String(editor.selection);
    const baseReady = dragCache.current?.id === id && dragCache.current.key === dragBaseKey;
    const layerReady = dragLayerCache.current?.id === id && dragLayerCache.current.key === dragBaseKey;
    if (baseReady && layerReady) return;
    const timer = setTimeout(() => {
      const gen = dragGate.begin(dragBaseKey);
      let pending = (baseReady ? 0 : 1) + (layerReady ? 0 : 1);
      dragPreheatRef.current = {id, key: dragBaseKey, gen, pending, base: !baseReady, layer: !layerReady};
      const doneOne = () => {
        const pre = dragPreheatRef.current;
        if (!pre || pre.gen !== gen) return;
        pre.pending -= 1;
        if (pre.pending <= 0) dragPreheatRef.current = null;
      };
      /* 预渲染完成就写进 state：隐藏 Image 提前解码，起手拖动不再换 URI 才加载而闪一下。 */
      if (!baseReady) {
        void renderDragBase(id, gen)
          .then(uri => {
            if (uri && !settleRef.current && dragGate.isCurrent(gen, dragBaseKey) && selectionRef.current === id && (dragIdRef.current === '' || dragIdRef.current === id)) {
              /* FX-2716：预热晚到时也挂键（起手拖动复用同一代次时 resolveDragPlan 才能认出底图/切片）。 */
              dragUriKeys.current.base = dragBaseKey;
              setDragBaseUri(uri);
            }
          })
          .catch(() => {})
          .finally(doneOne);
      }
      if (!layerReady) {
        void renderDragLayer(id, gen)
          .then(uri => {
            if (uri && !settleRef.current && dragGate.isCurrent(gen, dragBaseKey) && selectionRef.current === id && (dragIdRef.current === '' || dragIdRef.current === id)) {
              dragUriKeys.current.sprite = dragBaseKey;
              setDragSpriteUri(uri);
            }
          })
          .catch(() => {})
          .finally(doneOne);
      }
    }, 0);
    return () => {
      clearTimeout(timer);
      if (dragPreheatRef.current && dragPreheatRef.current.id === id && dragPreheatRef.current.key === dragBaseKey) {
        dragPreheatRef.current = null;
      }
    };
  }, [editor.selection, dragging, settleDrag, dragBaseKey, renderDragBase, renderDragLayer, dragGate]);
  const startDrag = useCallback((id: string) => {
    setDragging(true);
    settleRef.current = false;
    setSettleDrag(null);
    dragIdRef.current = id;
    const gem = dragGate;
    const preheat = dragPreheatRef.current;
    const preheating = Boolean(preheat && preheat.id === id && preheat.key === dragBaseKey);
    /* FX-2716：预热还在跑就直接接上它的代次，不再 begin 新代次把已发出的底图/切片请求作废。 */
    const gen = preheating && preheat ? preheat.gen : gem.begin(dragBaseKey);
    dragSeq.current = gen;
    /* 只复用当前设计键的透明贴图。改文字、图标或资源后，旧贴图不能伪装成新内容。 */
    const layer = dragLayerCache.current;
    const spriteFresh = Boolean(layer && layer.id === id && layer.key === dragBaseKey);
    const spriteUsable = spriteFresh;
    setDragSpriteUri(spriteUsable ? (layer as {uri: string}).uri : null);
    dragUriKeys.current = {
      base: '',
      sprite: spriteUsable ? dragBaseKey : '',
    };
    const cached = dragCache.current;
    const baseFresh = Boolean(cached && cached.id === id && cached.key === dragBaseKey);
    const baseUsable = baseFresh;
    if (baseUsable) {
      setDragBaseUri((cached as {uri: string}).uri);
      dragUriKeys.current.base = dragBaseKey;
    } else {
      setDragBaseUri(null);
    }
    if (!baseFresh && !(preheating && preheat && preheat.base)) {
      void renderDragBase(id, gen)
        .then(uri => {
          if (uri && gem.isCurrent(gen, dragBaseKey) && dragIdRef.current === id) {
            dragUriKeys.current.base = dragBaseKey;
            setDragBaseUri(uri);
          }
        })
        .catch(() => {});
    }
    /* 透明底贴图没备好就现渲一张；回来之前保留完整上一帧（不矢量自绘、不重复内容）。 */
    if (!spriteFresh && !(preheating && preheat && preheat.layer)) {
      void renderDragLayer(id, gen)
        .then(uri => {
          if (uri && gem.isCurrent(gen, dragBaseKey) && dragIdRef.current === id) {
            dragUriKeys.current.sprite = dragBaseKey;
            setDragSpriteUri(uri);
          }
        })
        .catch(() => {});
    }
  }, [dragBaseKey, dragGate, renderDragBase, renderDragLayer]);
  const cancelDrag = useCallback(() => {
    dragGate.invalidate();
    dragPreheatRef.current = null;
    dragIdRef.current = '';
    settleRef.current = false;
    dragUriKeys.current = {base: '', sprite: ''};
    setDragging(false);
    setDragBaseUri(null);
    setSettleDrag(null);
    setDragSpriteUri(null);
  }, [dragGate]);
  const endDrag = useCallback((dx: number, dy: number) => {
    settleFromKeyRef.current = dragBaseKey;
    editor.moveSelectedBy(dx, dy, '拖动');
    settleRef.current = true;
    setSettleDrag({dx, dy});
    setDragging(false);
    /* 底图先留着：等整张新图回来再撤，避免松手瞬间跳回旧位置。 */
  }, [editor.moveSelectedBy, dragBaseKey]);
  /* 第 13 轮：拖动期画面服务 = 底图 + 透明切片；缺切片保留完整上一帧并明确等待，绝不矢量重画。 */
  const dragActive = Boolean((dragging || settleDrag) && editor.selection);
  const dragPlan = resolveDragPlan({
    active: dragActive,
    currentFrameUri: currentRenderUri,
    /* 2026-12-18：松手后（settle）模型已经改位置、dragBaseKey 里带 version 也跟着变，
       若拿新 key 去比，底图/贴图立刻判定「不匹配」→ 画面退回旧整帧、选框冻住但内容没了，
       看起来就是松手先跳到旧位置、再跳回来。settle 期间沿用**按下时那套 key 的底图和贴图**，
       画布那边同时把框冻在松手位置，等新整帧回来才整体换掉。 */
    currentKey: dragging || !settleDrag ? dragBaseKey : (dragUriKeys.current.base || dragBaseKey),
    baseKey: dragUriKeys.current.base,
    baseUri: dragBaseUri,
    spriteKey: dragUriKeys.current.sprite,
    spriteUri: dragSpriteUri,
  });
  const canvasRenderUri = dragActive ? dragPlan.uri : currentRenderUri;
  const canvasFrameWaiting = dragActive ? dragPlan.waiting : frameWaiting;
  const canvasFrameProvider = dragActive ? dragPlan.provider : frameDecision.frameProvider;
  const canvasSpriteUri = dragActive ? (dragPlan.sprite ?? dragSpriteUri) : dragSpriteUri;
  useEffect(() => {
    if (dragging || !settleDrag || !exactRenderUri) return;
    /* 只认新整帧真正解码上屏（paintedFrameUri）之后才撤底图+切片。 */
    if (paintedFrameUri !== exactRenderUri) return;
    if (!settleFromKeyRef.current || dragBaseKey === settleFromKeyRef.current) return;
    settleRef.current = false;
    settleFromKeyRef.current = '';
    dragIdRef.current = '';
    dragUriKeys.current = {base: '', sprite: ''};
    setSettleDrag(null);
    setDragBaseUri(null);
    setDragSpriteUri(null);
  }, [dragging, settleDrag, exactRenderUri, paintedFrameUri, renderKey, dragBaseKey]);
  const stepPage = () => {
    if (!pageTarget) return;
    if (pageTarget.kind === 'chart') {
      const at = chartPages.findIndex((c: any) => String(c.binding?.chartPage ?? '') === currentChartPage);
      if (at >= chartPages.length - 1 && controlPages.length > 1) {
        setControlPage(controlPages[0]?.id ?? null);
        return;
      }
      const next = chartPages[(at + 1) % chartPages.length];
      setChartPreview(String(next?.binding?.chartPage ?? ''));
      return;
    }
    const at = Math.max(0, controlPages.findIndex(page => page.id === currentControlPage));
    if (at >= controlPages.length - 1 && chartPages.length > 1) {
      setControlPage(null);
      setChartPreview(String(chartPages[0]?.binding?.chartPage ?? ''));
      return;
    }
    const next = controlPages[(at + 1) % controlPages.length];
    setControlPage(next?.id ?? null);
  };
  /* 从图层面板选中同族组件时，自动切到它所在的那一页（否则画布上看不到它）。 */
  useEffect(() => {
    if (!editor.selection || !controlPages.length) return;
    const selected = (editor.project.design.components ?? []).find((c: any) => c.id === editor.selection);
    if (!selected) return;
    const page = controlPages.find(item => item.kind === 'group' && item.components.includes(selected));
    if (page && page.id !== currentControlPage) setControlPage(page.id);
  }, [editor.selection, editor.project.design.components, controlPages, currentControlPage]);

  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /* FX-2237bi（站长：「要跟 clink 一致的手感和体验」）：
     画布改回**引擎渲染** —— 隐藏 WebView 里跑网页同源 DesignRender，出一张 PNG 给 RN 显示。
     这样每次改动只是一次「换图片」，而不是在 RN 侧重建几百个 SVG 节点；像素也跟网页/CLINK 一致。
     第 13 轮：未出图/失败时明确等待或保留同页上一帧，绝不再退回矢量自绘（避免闪默认图/旧页）。 */
  const ENGINE_PREVIEW = true;
  useEffect(() => {
    if (!ENGINE_PREVIEW) return () => {};
    let alive = true;
    /* 第 13 轮：统一键（修订/模式/尺寸/两页/场景/资源摘要）+ 代次门闸，旧请求最后返回也丢弃。 */
    if (renderCache.get(renderKey)) {
      const cached = renderCache.get(renderKey) as string;
      lastFrameRef.current = {key: renderKey, scopeKey: renderScopeKey, uri: cached};
      setRenderUri(cached);
      setRenderUriKey(renderKey);
      setRenderFailed(false);
      return () => { alive = false; };
    }
    const seq = renderGate.begin(renderKey);
    setRenderFailed(false);
    /* 120ms 防抖：拖动/连续改属性时只在停手后出一次图。 */
    const timer = setTimeout(() => {
      /* 引擎舱（隐藏 WebView）启动比 RN 慢一拍：前几次可能还没就绪 —— 失败就退避重试几次。 */
      const attempt = async (n: number) => {
        try {
          const previewProject = await hydrateProjectFileUris(previewProjectRaw);
          if (!alive || !renderGate.isCurrent(seq, renderKey)) return;
          const payload = buildRenderPayload(previewProject, editor.target * 2, editor.aodMode ? 'aod' : 'bright', editor.sample);
          /* FX-2237bo：把「这次要发多大素材」和「渲染成没成」记进面包屑 ——
             导入的官方模板画布空白时，一眼能看出是 payload 过大还是渲染本身失败。 */
          mark(`pro:payload:${payloadKb(payload)}k`);
          if (payload.warnings?.length) {
            mark(`pro:warn:${payload.warnings.slice(0, 3).join(' | ').slice(0, 160)}`);
          }
          /* FX-2237bo：导入稿的字模帧没解析出来时，引擎只能画出背景与系统字；
             第 13 轮：这里不再退矢量自绘，保持上一帧或明确等待。 */
          const needsOfficialFonts = (previewDesign.components ?? []).some(
            (c: any) => c?.style?.officialFont && (c.style.officialFont.sourceDir || c.style.officialFont.id),
          );
          const hasOfficialFonts = Boolean(payload.officialFonts && Object.keys(payload.officialFonts).length);
          if (needsOfficialFonts && !hasOfficialFonts) {
            mark('pro:render:skip-no-fonts');
            if (alive && renderGate.isCurrent(seq, renderKey)) {
              setRenderFailed(true);
              setRenderUri(null);
            }
            return;
          }
          void renderDesignPreview(payload)
            .then(result => {
              if (alive && renderGate.isCurrent(seq, renderKey)) {
                putFrameCache(renderCache, renderKey, result.dataUrl);
                lastFrameRef.current = {key: renderKey, scopeKey: renderScopeKey, uri: result.dataUrl};
                setRenderUri(result.dataUrl);
                setRenderUriKey(renderKey);
                setRenderFailed(false);
                mark('pro:render:ok');
                if (settleRef.current) {
                  settleRef.current = false;
                  dragIdRef.current = '';
                  dragUriKeys.current = {base: '', sprite: ''};
                  setSettleDrag(null);
                  setDragBaseUri(null);
                  setDragSpriteUri(null);
                }
              }
            })
            .catch(error => {
              if (!alive || !renderGate.isCurrent(seq, renderKey)) return;
              mark(`pro:render:fail:${String((error as Error)?.message ?? error).slice(0, 80)}`);
              if (n < 4) {
                retryTimer.current = setTimeout(() => void attempt(n + 1), 500 * (n + 1));
                return;
              }
              /* 重试仍失败：保留同页上一帧或明确等待，不再退回矢量自绘。 */
              setRenderFailed(true);
              setRenderUri(null);
              if (settleRef.current) {
                settleRef.current = false;
                dragIdRef.current = '';
                dragUriKeys.current = {base: '', sprite: ''};
                setSettleDrag(null);
                setDragBaseUri(null);
                setDragSpriteUri(null);
              }
            });
        } catch {
          if (alive && renderGate.isCurrent(seq, renderKey)) {
            setRenderFailed(true);
            setRenderUri(null);
          }
        }
      };
      void attempt(0);
    }, 120);
    return () => {
      alive = false;
      clearTimeout(timer);
      if (retryTimer.current) {
        clearTimeout(retryTimer.current);
        retryTimer.current = null;
      }
    };
  }, [renderKey, renderScopeKey, previewProjectRaw, previewDesign, editor.target, renderMode, editor.sample, renderGate, renderCache, editor.aodMode, renderAttempt]);

  /* 2026-12-18（站长：完整编辑器右下角切换键一点就冒「正在生成预览」，C-LINK 点了不会）：
     切换键改的只是「预览哪一页」（chartPage / controlPage），但页变了 renderKey 就变了，
     引擎要重新出图，出图前画布只能显示等待。这里在主帧出来之后，空闲把**其余每一页**
     预渲染进同一张 renderCache —— 点切换键时 exactRenderUri 直接命中缓存，画面瞬间换页、不再等待。
     · 基准摘要用「整份工程」的摘要（不含当前页），切页不会让 effect 重跑/打断正在进行的预渲染；
     · 当前正在看的页动态跳过（它由主渲染负责），每轮最多预渲染 6 页，避免把引擎占满。 */
  const baseDigest = useMemo(() => {
    try {
      return resourceDigestOf(editor.project.design as any, {entries: editor.project.entries});
    } catch {
      return '';
    }
  }, [editor.project.design, editor.project.entries]);
  const prefetchBasis = useMemo(
    () =>
      baseDigest
        ? proFrameKeyOf({
            target: editor.target,
            mode: renderMode,
            size: previewSize,
            version: editor.version,
            chartPage: '',
            controlPage: '',
            sample: editor.sample,
            resourceDigest: baseDigest,
          })
        : '',
    [baseDigest, editor.target, renderMode, previewSize, editor.version, editor.sample],
  );
  const currentPagesRef = useRef({chart: currentChartPage, control: currentControlPage});
  currentPagesRef.current = {chart: currentChartPage, control: currentControlPage};
  useEffect(() => {
    if (!ENGINE_PREVIEW || editor.loading || !prefetchBasis) return;
    const chartIds = chartPages.length > 1
      ? chartPages.map((c: any) => String(c.binding?.chartPage ?? ''))
      : [''];
    const controlIds = controlPages.length > 1 ? controlPages.map(page => page.id) : [''];
    if (chartIds.length * controlIds.length <= 1) return;
    const pairs: Array<{chart: string; control: string}> = [];
    for (const chart of chartIds) {
      for (const control of controlIds) {
        pairs.push({chart, control});
      }
    }
    let cancelled = false;
    /* 主帧先出（120ms 防抖 + 渲染），再留 400ms 空隙开始预渲染，不和首帧抢引擎。 */
    const timer = setTimeout(() => {
      void (async () => {
        try {
          let done = 0;
          for (const {chart, control} of pairs) {
            if (cancelled) return;
            if (done >= 6) return;
            const cur = currentPagesRef.current;
            if (chart === cur.chart && control === cur.control) continue;
            const pageDesign = buildPreviewDesign(chart, control);
            const pageDigest = resourceDigestOf(pageDesign, {entries: editor.project.entries});
            const key = proFrameKeyOf({
              target: editor.target,
              mode: renderMode,
              size: previewSize,
              version: editor.version,
              chartPage: chart,
              controlPage: control,
              sample: editor.sample,
              resourceDigest: pageDigest,
            });
            if (renderCache.get(key)) continue;
            const project = await hydrateProjectFileUris({...editor.project, design: pageDesign});
            if (cancelled) return;
            const payload = buildRenderPayload(project, editor.target * 2, renderMode, editor.sample);
            const result = await renderDesignPreview(payload);
            if (cancelled) return;
            if (result?.dataUrl) {
              putFrameCache(renderCache, key, result.dataUrl);
              done += 1;
            }
          }
        } catch {
          /* 预渲染失败不打断编辑；点切换键时仍会按原逻辑现渲。 */
        }
      })();
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefetchBasis, editor.loading]);

  const sheetTitle = useMemo(() => {
    if (!sheet) return '';
    const titles: Record<string, string> = {more: '更多', guides: '辅助线', preview: '预览与检查', face: '表盘设置'};
    return titles[sheet] ?? '';
  }, [sheet]);

  /* FX-2237cf：添加到表盘的分组（网页 addPickerGroups：时钟 / 日期 / 健康 / 训练 / 设计 / 设备）。 */
  const ADD_GROUPS = useMemo(() => {
    const add = (fn: () => void) => () => {
      try {
        fn();
      } catch {
        Alert.alert('添加失败', '这个类型还需要先导入素材（图片 / 字库）。');
      }
      setAddOpen(false);
      setAddQuery('');
    };
    const group = (name: string, items: {label: string; icon: IconName; run: () => void}[]) => ({group: name, items});
    return [
      group('时钟', [
        {label: '时间', icon: 'clock' as const, run: add(() => { editor.addComponent('time'); })},
        {label: '指针时钟', icon: 'clock' as const, run: add(() => { editor.addComponent('analog'); })},
      ]),
      group('日期', [
        {label: '月份', icon: 'compass' as const, run: add(() => { editor.addComponent('date', {name: '月份', binding: {part: 'month'}}); })},
        {label: '几号', icon: 'compass' as const, run: add(() => { editor.addComponent('date', {name: '日', binding: {part: 'day'}}); })},
        {label: '星期', icon: 'compass' as const, run: add(() => { editor.addComponent('date', {name: '星期', binding: {part: 'weekday'}}); })},
        {label: '年份', icon: 'text' as const, run: add(() => { editor.addLiveMetric('date_year'); })},
      ]),
      group('健康', [
        {label: '心率', icon: 'heart' as const, run: add(() => { editor.addLiveMetric('heartRate'); })},
        {label: '步数', icon: 'text' as const, run: add(() => { editor.addLiveMetric('steps'); })},
        {label: '卡路里', icon: 'text' as const, run: add(() => { editor.addLiveMetric('calories'); })},
        {label: '压力', icon: 'heart' as const, run: add(() => { editor.addLiveMetric('stress'); })},
        {label: '体能', icon: 'battery' as const, run: add(() => { editor.addLiveMetric('stamina'); })},
        {label: '睡眠评分', icon: 'eyeOff' as const, run: add(() => { editor.addLiveMetric('sleep_score'); })},
      ]),
      group('训练', [
        {label: '运动时长', icon: 'clock' as const, run: add(() => { editor.addLiveMetric('exercise'); })},
        {label: '今日跑步', icon: 'clock' as const, run: add(() => { editor.addLiveMetric('today_run'); })},
        {label: '今日骑行', icon: 'clock' as const, run: add(() => { editor.addLiveMetric('today_bike'); })},
        {label: '今日游泳', icon: 'clock' as const, run: add(() => { editor.addLiveMetric('today_swim'); })},
        {label: '今日爬升', icon: 'text' as const, run: add(() => { editor.addLiveMetric('today_elev'); })},
        {label: '本周跑步', icon: 'clock' as const, run: add(() => { editor.addLiveMetric('week_run'); })},
        {label: '本周骑行', icon: 'clock' as const, run: add(() => { editor.addLiveMetric('week_bike'); })},
      ]),
      group('设计', [
        {label: '文字', icon: 'text' as const, run: add(() => { editor.addComponent('text'); })},
        {label: '形状', icon: 'shape' as const, run: add(() => { editor.addComponent('shape'); })},
        {
          label: '图片',
          icon: 'image' as const,
          run: add(() => {
            void launchImageLibrary({mediaType: 'photo', selectionLimit: 1}, response => {
              const asset = response.assets?.[0];
              if (!asset) return;
              void photoFileUri(asset, 'foreground').then(uri => {
                if (uri) editor.addImageFromUri(uri);
              });
            });
          }),
        },
      ]),
      group('设备', [
        {label: '电量', icon: 'battery' as const, run: add(() => { editor.addComponent('battery'); })},
      ]),
    ];
  }, [editor]);

  if (editor.loading || editor.loadError) {
    return (
      <View style={[styles.root, {paddingTop: insets.top, paddingHorizontal: space.screenPadding}]}>
        <View style={styles.header}>
          <BackButton
            onPress={() => {
              leavingRef.current = true;
              if (route.params?.fromCreate) navigation.navigate('Tabs', {screen: 'Create'});
              else navigation.goBack();
            }}
          />
          <View style={styles.titleBlock}>
            <Text variant="label" weight="700" numberOfLines={1} style={styles.titleName}>
              {editor.loadError ? '草稿没有打开' : '正在打开设计稿…'}
            </Text>
          </View>
        </View>
        {editor.loadError ? (
          <View style={{paddingTop: space.xl}}>
            <Text variant="caption" color="muted" style={{lineHeight: 20}}>
              {editor.loadError}
            </Text>
          </View>
        ) : null}
      </View>
    );
  }

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      {/* 顶栏（网页 `.fe-top`）：返回 / 保存 / 发布；项目名与状态在画布下方那一行。 */}
      <View style={styles.header}>
        <BackButton
          onPress={() => {
            /* FX-2663：立刻返回，保存与封面刷新在后台继续，不再卡住左上角返回。 */
            leavingRef.current = true;
            void editor.save(true, {withCover: true}).catch(() => {});
            if (route.params?.fromCreate) navigation.navigate('Tabs', {screen: 'Create'});
            else navigation.goBack();
          }}
        />
        <View style={styles.titleBlock}>
          <Text variant="label" weight="700" numberOfLines={1} style={styles.titleName}>
            {editor.project.name}
          </Text>
          <View style={styles.titleStatusRow}>
            <View style={styles.docDot} />
            <Text variant="label" color="muted2" numberOfLines={1} style={styles.titleStatusText}>
              已保存 {savedClock}
            </Text>
          </View>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="保存"
          onPress={() => {
            void editor.save(false, {withCover: true}).then(ok => ok && editor.say('已保存到我的表盘'));
          }}
          disabled={editor.saving}
          style={[styles.headerTextBtn, editor.saving && styles.disabled]}>
          <Icon name="check" size={14} color="text" />
          <Text variant="label" weight="700" color="text">保存</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="反馈 Bug"
          onPress={() => setFeedbackOpen(true)}
          style={styles.headerTextBtn}>
          <Icon name="info" size={14} color="text" />
          <Text variant="label" weight="700" color="text">反馈</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="安装到手表"
          onPress={() => setSheet('install')}
          style={styles.publishBtn}>
          <Icon name="download" size={14} color="onAccent" />
          <Text variant="label" weight="700" color="onAccent">安装</Text>
        </Pressable>
      </View>

      {/* 2026-12-16：品牌水印浓缩成一句话，放在预览上方、不遮内容。 */}
      <View style={styles.brandRow}>
        <Text variant="caption" weight="800" color="accent">高驰表盘就是跑有引力</Text>
      </View>

      {/* FX-2237ad / FX-2237at：预览永远钉在顶部（不参与滚动）；
          左右两轨放动作（与网页端一致），滚动只切两档，不再逐帧缩放。 */}
      <View style={styles.previewBlock}>
        <View style={styles.previewWrap}>
          <View style={styles.rail}>
            {/* 网页左侧编辑轨：亮屏 / 息屏 / 撤销 / 重做 / 多选 */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="亮屏"
              accessibilityState={{selected: !editor.aodMode}}
              onPress={() => editor.setAodMode(false)}
              style={[styles.railBtn, !editor.aodMode && styles.railBtnOn]}>
              <Icon name="eye" size={18} color={!editor.aodMode ? 'accent' : 'text'} />
              <Text variant="label" color={!editor.aodMode ? 'accent' : 'muted'} style={styles.railLabel}>亮屏</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="息屏"
              accessibilityState={{selected: editor.aodMode}}
              onPress={() => editor.setAodMode(true)}
              style={[styles.railBtn, editor.aodMode && styles.railBtnOn]}>
              <Icon name="eyeOff" size={18} color={editor.aodMode ? 'accent' : 'text'} />
              <Text variant="label" color={editor.aodMode ? 'accent' : 'muted'} style={styles.railLabel}>息屏</Text>
            </Pressable>
            <View style={styles.railGroup}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="撤销"
                onPress={editor.undo}
                disabled={!editor.host.canUndo()}
                style={[styles.railBtn, !editor.host.canUndo() && styles.disabled]}>
                <Icon name="undo" size={18} color="text" />
                <Text variant="label" color="muted" style={styles.railLabel}>撤销</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="重做"
                onPress={editor.redo}
                disabled={!editor.host.canRedo()}
                style={[styles.railBtn, !editor.host.canRedo() && styles.disabled]}>
                <Icon name="redo" size={18} color="text" />
                <Text variant="label" color="muted" style={styles.railLabel}>重做</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="多选"
                accessibilityState={{selected: multiMode}}
                onPress={() => {
                  setMultiMode(v => !v);
                  setMultiIds([]);
                }}
                style={[styles.railBtn, multiMode && styles.railBtnOn]}>
                <Icon name="layers" size={18} color={multiMode ? 'accent' : 'text'} />
                <Text variant="label" color={multiMode ? 'accent' : 'muted'} style={styles.railLabel}>多选</Text>
              </Pressable>
            </View>
          </View>

          <View style={[styles.previewCircle, {width: previewSize, height: previewSize}]}>
            <View style={[styles.previewScale, {width: previewSize, height: previewSize}]}>
              <CanvasStage size={previewSize}>
              <ProCanvas
                scene={previewScene}
                size={previewSize}
                selectedId={editor.selection}
                selectedIds={multiMode ? multiIds : undefined}
                zoom={zoom}
                aodDim={editor.aodDim}
                grid={grid}
                gridSize={gridSize}
                ruler={ruler}
                snap={snapOn}
                safeInset={safeInset}
                guideLines={guideLines}
                onGuideChange={(kind, index, value) =>
                  setGuideLines(current => {
                    const next = kind === 'v' ? {...current, v: [...current.v]} : {...current, h: [...current.h]};
                    const list = kind === 'v' ? next.v : next.h;
                    if (index >= 0 && index < list.length) list[index] = value;
                    return next;
                  })
                }
                onSelect={id => {
                  if (multiMode) {
                    if (!id) return;
                    setMultiIds(ids => (ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id]));
                    editor.setSelection(id);
                    return;
                  }
                  editor.setSelection(id);
                  if (!id) return;
                  /* FX-2237ae：点中哪个元素，就打开能改它的页签（时间→时钟、日期→日期、
                     数据→实时数据、背景图→背景、文字/形状→排列…），不再一律跳“排列”。 */
                  const hit = findLayer(editor.project, id);
                  setTab(tabForComponent(hit?.component, {aod: editor.aodMode}));
                }}
                onDragEnd={endDrag}
                onDragStart={startDrag}
                onDragCancel={cancelDrag}
                settleDrag={settleDrag}
                onZoom={setZoom}
                onLongPress={id => editor.toggleLock(id)}
                onGroup={(a, b) => editor.groupWith(a, b)}
                previewFrameUri={previewFrameUri}
                renderUri={canvasRenderUri}
                coverUri={(() => {
                  const cover = String((editor.project.design as any)?.coverUri || '');
                  return /^(data:image\/png;base64,|file:|https?:)/i.test(cover) ? cover : null;
                })()}
                frameUri={currentRenderUri}
                dragBaseUri={dragBaseUri}
                dragVisualKeysReady={Boolean(dragActive && dragPlan.surface === 'engine-drag-base' && dragPlan.uri && dragPlan.sprite)}
                onFrameShown={setPaintedFrameUri}
                frameProvider={canvasFrameProvider}
                frameWaiting={canvasFrameWaiting}
                frameError={!dragActive && renderFailed}
                onRetryFrame={() => setRenderAttempt(value => value + 1)}
                dragSpriteUri={canvasSpriteUri}
              />
              </CanvasStage>
              {pageTarget ? (
                /* FX-2669（站长）：推翻旧拟真表键样式，统一用 StageNextButton（Link 风格悬浮按钮，
                   独立浮在预览区右下角、不是表盘圆形的一部分）。 */
                <StageNextButton onPress={stepPage} />
              ) : null}
            </View>
          </View>

          {/* 右侧动作轨（网页右侧「看与查」）：展开时 预览/辅助/全屏/表盘设置/更多；
              收起时只剩 撤销/重做（站长 2026-12-14 的排法：左亮息、右撤销重做）。 */}
          <View style={styles.rail}>
            <View style={styles.railGroup}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="预览"
                onPress={() => setSheet('preview')}
                style={styles.railBtn}>
                <Icon name="eye" size={18} color="text" />
                <Text variant="label" color="muted" style={styles.railLabel}>预览</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="辅助"
                onPress={() => setSheet('guides')}
                style={[styles.railBtn, (grid || ruler || safeInset !== null) && styles.railBtnOn]}>
                <Icon name="layers" size={18} color={grid || ruler || safeInset !== null ? 'accent' : 'text'} />
                <Text variant="label" color={grid || ruler || safeInset !== null ? 'accent' : 'muted'} style={styles.railLabel}>辅助</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="全屏"
                onPress={() => setFullscreen(true)}
                style={styles.railBtn}>
                <Icon name="forward" size={18} color="text" />
                <Text variant="label" color="muted" style={styles.railLabel}>全屏</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="表盘设置"
                onPress={() => setSheet('face')}
                style={styles.railBtn}>
                <Icon name="image" size={18} color="text" />
                <Text variant="label" color="muted" style={styles.railLabel}>表盘设置</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="更多"
                onPress={() => setSheet('more')}
                style={styles.railBtn}>
                <Icon name="more" size={18} color="text" />
                <Text variant="label" color="muted" style={styles.railLabel}>更多</Text>
              </Pressable>
            </View>
            <View style={[styles.railGroup, styles.railHidden]} pointerEvents="none">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="撤销"
                onPress={editor.undo}
                disabled={!editor.host.canUndo()}
                style={[styles.railBtn, !editor.host.canUndo() && styles.disabled]}>
                <Icon name="undo" size={18} color="text" />
                <Text variant="label" color="muted" style={styles.railLabel}>撤销</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="重做"
                onPress={editor.redo}
                disabled={!editor.host.canRedo()}
                style={[styles.railBtn, !editor.host.canRedo() && styles.disabled]}>
                <Icon name="redo" size={18} color="text" />
                <Text variant="label" color="muted" style={styles.railLabel}>重做</Text>
              </Pressable>
            </View>
          </View>
        </View>

        {multiMode ? (
          <View style={styles.multiBar}>
            <Text variant="label" weight="700" color="accent">
              已选 {multiIds.length}
            </Text>
            <View style={styles.multiActions}>
              <Button
                label="隐藏"
                size="small"
                variant="secondary"
                disabled={!multiIds.length}
                onPress={() => {
                  editor.command('隐藏所选', multiIds.map(id => ({op: 'set_visibility', id, visible: false})));
                  setMultiIds([]);
                }}
              />
              <Button
                label="锁定"
                size="small"
                variant="secondary"
                disabled={!multiIds.length}
                onPress={() => {
                  editor.command('锁定所选', multiIds.map(id => ({op: 'set_locked', id, locked: true})));
                  setMultiIds([]);
                }}
              />
              <Button
                label="删除"
                size="small"
                variant="secondary"
                disabled={!multiIds.length}
                onPress={() => {
                  editor.command('删除所选', multiIds.map(id => ({op: 'remove_component', id})));
                  setMultiIds([]);
                  editor.setSelection(null);
                }}
              />
              <Button
                label="完成"
                size="small"
                onPress={() => {
                  setMultiMode(false);
                  setMultiIds([]);
                }}
              />
            </View>
          </View>
        ) : null}

      </View>

      {/* FX-2237cd：固定导轨（不随内容滚动）—— 添加元素 / 已添加 / 当前对象。 */}
      <EditorAddBar
        editor={editor}
        onAdd={() => setAddOpen(true)}
        onLayers={() => {
          /* 2026-12-14（站长）：已添加不再开悬浮窗，直接切到下面那张清单卡。 */
          editor.setSelection(null);
          setTab('arrange');
        }}
        onTab={setTab}
        onClear={() => editor.setSelection(null)}
      />

      {/* FX-2237br：滚动回调回到「UI 线程」——和网页一样，滚动时预览缩放、次要按钮淡出，
          但**不 setState**（之前「滚一下就闪」是 JS 线程每帧重渲染导致的）。 */}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={{paddingBottom: 40 + insets.bottom}}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled">
        {/* 页签 + 内容 */}
        <EditorTabs editor={editor} tab={tab} onChangeTab={setTab} onAdd={() => setAddOpen(true)} onLayers={() => { editor.setSelection(null); setTab('arrange'); }} multiIds={multiMode ? multiIds : []} />
      </ScrollView>

      {/* 反馈 Bug（与网页同一个收件箱） */}
      <FeedbackSheet visible={feedbackOpen}
        onClose={() => setFeedbackOpen(false)}
        feedbackProvider={async () => {
          const raw = editor.project.design as Record<string, any>;
          const clean = normalizeDesignForPublish(raw).design as Record<string, any>;
          const name = String(raw.name || editor.project.name || '我的表盘');
          /* FX-2707：反馈附件优先带编译后的 COROS 表盘 ZIP（高驰能读懂、能编译）；失败就只带设计源包。 */
          let archiveBase64 = '';
          try {
            const fontLayerOf = (component: any) => ({
              fontFamily: component?.style?.fontFamily,
              fontFile: component?.style?.fontFile,
              fontSource: component?.style?.fontSource,
              fontWeight: Number(component?.style?.fontWeight) || 400,
            });
            await prepareDesignFonts({
              layers: [
                ...((raw.components ?? []) as any[]).map(fontLayerOf),
                ...((raw.modeOverrides?.aod?.components ?? []) as any[]).map(fontLayerOf),
                ...((raw.aod?.components ?? []) as any[]).map(fontLayerOf),
              ],
            });
            const officialFrames = (editor as unknown as {officialFontFrames?: {dataUrl: string; w: number; h: number}[]}).officialFontFrames;
            const officialId = (editor as unknown as {officialFontId?: string}).officialFontId;
            const targetId = String((editor as unknown as {targetId?: string}).targetId || raw.model || 'pace-4');
            const result = await compileFullProject(editor.project as any, targetId, undefined, {
              ...(officialId && officialFrames?.length ? {extraOfficialFont: {id: officialId, frames: officialFrames}} : null),
              publishMeta: raw.publishMeta ?? null,
              includeArchive: true,
            });
            if (result.archiveZip?.length && result.archiveZip.length <= 12 * 1024 * 1024) {
              archiveBase64 = encodeBase64(result.archiveZip);
            }
          } catch {
            archiveBase64 = '';
          }
          /* FX-2790：亮屏 / 息屏预览与完整诊断随反馈一起交后台（任一步失败都不挡反馈提交）。 */
          let previewBright = '';
          let previewAod = '';
          let diagnostics: Record<string, unknown> | undefined;
          try {
            const projectForPreview = await hydrateProjectFileUris(editor.project as any);
            try {
              const bright = await renderDesignPreview(buildRenderPayload(projectForPreview, editor.target, 'bright', editor.sample));
              previewBright = String(bright.dataUrl || '');
            } catch { /* 亮屏预览失败只缺图 */ }
            try {
              const aod = await renderDesignPreview(buildRenderPayload(projectForPreview, editor.target, 'aod', editor.sample));
              previewAod = String(aod.dataUrl || '');
            } catch { /* 息屏预览失败只缺图 */ }
          } catch { /* 忽略 */ }
          try {
            const bundle = await collectDiagnosticsBundle('editor-feedback') as unknown as Record<string, any>;
            const trimList = (v: unknown, n: number) => Array.isArray(v) ? v.slice(-n) : v;
            const slim = {
              ...bundle,
              crumbs: trimList(bundle.crumbs, 120),
              crashes: trimList(bundle.crashes, 30),
              exits: trimList(bundle.exits, 30),
              javaCrash: typeof bundle.javaCrash === 'string' ? bundle.javaCrash.slice(0, 12_000) : bundle.javaCrash,
              drafts: Array.isArray(bundle.drafts) ? bundle.drafts.slice(0, 20) : bundle.drafts,
              editorFeedback: {
                capturedAt: new Date().toISOString(),
                editorMode: 'pro',
                draftName: name,
                draftId: String(raw.id || (editor.project as any).id || ''),
                targetId: String((editor as unknown as {targetId?: string}).targetId || raw.model || 'pace-4'),
                targetScreen: Number(editor.target) || 0,
                sample: editor.sample || null,
                activeTab: tab,
                componentCount: Array.isArray(raw.components) ? raw.components.length : 0,
                componentTypes: (Array.isArray(raw.components) ? raw.components : []).reduce((acc: Record<string, number>, c: any) => {
                  const k = String(c?.type || c?.kind || 'unknown');
                  acc[k] = (acc[k] || 0) + 1;
                  return acc;
                }, {}),
                aodComponents: Array.isArray(raw?.modeOverrides?.aod?.components) ? raw.modeOverrides.aod.components.length : 0,
                componentSummary: (Array.isArray(raw.components) ? raw.components : []).slice(0, 120).map((c: any, i: number) => ({
                  i, id: String(c?.id || ''), type: String(c?.type || c?.kind || ''), name: String(c?.name || c?.label || ''),
                  x: c?.x ?? c?.left ?? null, y: c?.y ?? c?.top ?? null, w: c?.w ?? c?.width ?? null, h: c?.h ?? c?.height ?? null,
                  fontSize: c?.style?.fontSize ?? c?.fontSize ?? null, visible: c?.visible !== false && c?.hidden !== true,
                })),
                render: { previewBright: !!previewBright, previewAod: !!previewAod, archiveZip: !!archiveBase64, archiveBytes: archiveBase64 ? Math.round(archiveBase64.length * 3 / 4) : 0 },
              },
            };
            const slimJson = JSON.stringify(slim);
            diagnostics = slimJson.length > 180_000
              ? {...slim, crumbs: trimList(slim.crumbs, 30), crashes: trimList(slim.crashes, 8), exits: trimList(slim.exits, 8), javaCrash: String(slim.javaCrash || '').slice(0, 4000)}
              : slim;
          } catch { diagnostics = undefined; }
          return {
            name,
            ...(archiveBase64 ? {archiveBase64} : null),
            ...(previewBright ? {previewBright} : null),
            ...(previewAod ? {previewAod} : null),
            ...(diagnostics ? {diagnostics} : null),
            design: clean,
            manifest: {
              name,
              master: {width: 800, height: 800},
              model: String(raw.model || editor.targetId || 'pace-4'),
              createdAt: new Date().toISOString(),
            },
          };
        }}
      />

      {/* 添加到表盘（网页 `showAddPicker`：分组 + 搜索，不再是一排 9 个类型） */}
      <Sheet visible={addOpen} onClose={() => setAddOpen(false)} heightRatio={0.72} expandable>
        <View style={styles.sheetHead}>
          <Text variant="headline" weight="800">添加到表盘</Text>
          <HeaderPill label="关闭" onPress={() => setAddOpen(false)} />
        </View>
        <View style={styles.addSearch}>
          <Icon name="search" size={18} color="muted2" />
          <TextInput
            value={addQuery}
            onChangeText={setAddQuery}
            placeholder="搜索时间、健康、训练…"
            placeholderTextColor={colors.muted2}
            style={styles.addSearchInput}
            autoCapitalize="none"
            autoCorrect={false}
          />
        </View>
        <ScrollView contentContainerStyle={styles.addList} keyboardShouldPersistTaps="handled">
          {ADD_GROUPS.map(group => {
            const items = group.items.filter(item => !addQuery.trim() || item.label.includes(addQuery.trim()) || group.group.includes(addQuery.trim()));
            if (!items.length) return null;
            return (
              <View key={group.group}>
                <Text variant="label" weight="700" color="muted" style={styles.addSec}>{group.group}</Text>
                <View style={styles.addGrid}>
                  {items.map(item => (
                    <Pressable
                      key={item.label}
                      accessibilityRole="button"
                      accessibilityLabel={item.label}
                      onPress={item.run}
                      style={styles.addCell}>
                      <View style={styles.addIco}>
                        <Icon name={item.icon} size={16} color="muted" />
                      </View>
                      <Text variant="caption" weight="700" style={styles.addCellText} numberOfLines={1}>{item.label}</Text>
                      <Icon name="plus" size={16} color="accent" />
                    </Pressable>
                  ))}
                </View>
              </View>
            );
          })}
          {!ADD_GROUPS.some(group => group.items.some(item => !addQuery.trim() || item.label.includes(addQuery.trim()))) ? (
            <Text variant="label" color="muted2" style={styles.addEmpty}>没有找到这一项，换个词试试。</Text>
          ) : null}
        </ScrollView>
        <View style={styles.addFoot}>
          <Button label="取消" variant="ghost" onPress={() => setAddOpen(false)} />
        </View>
      </Sheet>

      {/* 更多 / 图层 / 属性 / 安装 / 导入 / 装机 / 自动化 / 机型 / 配置 */}
      {/* 安装：整屏页（不再是底部半屏弹窗；底部动作条固定） */}
      <Modal visible={sheet === 'install'} animationType="slide" onRequestClose={() => setSheet(null)}>
        <View style={[styles.publishPage, {paddingTop: insets.top}]}>
          <View style={styles.publishHead}>
            <Text variant="body" weight="800" style={{flex: 1}}>安装表盘</Text>
            <HeaderPill label="关闭" onPress={() => setSheet(null)} />
          </View>
          <InstallPublishPanel editor={editor} onClose={() => setSheet(null)} resubmitWorkKey={String(route.params?.resubmitWorkKey || '')} />
        </View>
      </Modal>

      <Sheet visible={Boolean(sheet) && sheet !== 'install'} onClose={() => setSheet(null)} heightRatio={0.66} expandable>
        <View style={styles.sheetHead}>
          <Text variant="headline" weight="800">{sheetTitle}</Text>
          <HeaderPill label="关闭" onPress={() => setSheet(null)} />
        </View>
        {sheet === 'guides' ? (
          <ScrollView contentContainerStyle={styles.moreList}>
            <Pressable accessibilityRole="button" onPress={() => setSnapOn(v => !v)} style={styles.guideRow}>
              <View style={[styles.checkBox, snapOn && styles.checkBoxOn]}>{snapOn ? <Icon name="check" size={14} color="onAccent" /> : null}</View>
              <View style={styles.guideText}>
                <Text variant="body" weight="700">吸附</Text>
                <Text variant="label" color="muted2">靠近边缘 / 中心自动对齐；拖动时按这一档生效。</Text>
              </View>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={() => setGrid(v => !v)} style={styles.guideRow}>
              <View style={[styles.checkBox, grid && styles.checkBoxOn]}>{grid ? <Icon name="check" size={14} color="onAccent" /> : null}</View>
              <View style={styles.guideText}>
                <Text variant="body" weight="700">网格</Text>
                <Text variant="label" color="muted2">只看不发布，用来对齐间距。</Text>
              </View>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={() => setRuler(v => !v)} style={styles.guideRow}>
              <View style={[styles.checkBox, ruler && styles.checkBoxOn]}>{ruler ? <Icon name="check" size={14} color="onAccent" /> : null}</View>
              <View style={styles.guideText}>
                <Text variant="body" weight="700">标尺</Text>
                <Text variant="label" color="muted2">画布上每 25px 一格、每 100px 标数字。</Text>
              </View>
            </Pressable>
            <View style={styles.guideSub}>
              <View style={styles.guideSubHead}>
                <Text variant="caption" weight="700">网格间距</Text>
                <Text variant="label" color="muted2">{gridSize}px</Text>
              </View>
              <View style={styles.guideChips}>
                {[4, 8, 12, 16, 25].map(size => (
                  <Chip key={size} label={`${size}px`} selected={gridSize === size} onPress={() => setGridSize(size)} />
                ))}
              </View>
            </View>
            <Pressable
              accessibilityRole="button"
              onPress={() => setSafeInset(v => (v === null ? 0.03 : null))}
              style={styles.guideRow}>
              <View style={[styles.checkBox, safeInset !== null && styles.checkBoxOn]}>{safeInset !== null ? <Icon name="check" size={14} color="onAccent" /> : null}</View>
              <View style={styles.guideText}>
                <Text variant="body" weight="700">安全区</Text>
                <Text variant="label" color="muted2">圆屏边缘的提醒圈。</Text>
              </View>
            </Pressable>
            <View style={styles.guideSub}>
              <View style={styles.guideSubHead}>
                <Text variant="caption" weight="700">安全区内缩</Text>
                <Text variant="label" color="muted2">{Math.round((safeInset ?? 0) * 100)}%</Text>
              </View>
              <View style={styles.guideChips}>
                {[0.03, 0.05, 0.08].map(size => (
                  <Chip key={size} label={`${Math.round(size * 100)}%`} selected={Math.abs((safeInset ?? -1) - size) < 0.001} onPress={() => setSafeInset(size)} />
                ))}
              </View>
            </View>
            <View style={styles.guideSub}>
              <Text variant="caption" weight="700">参考线</Text>
              <Text variant="label" color="muted2" style={styles.guideHint}>
                点下面「拖出竖线 / 横线」先在画布中间放一条，再在画布上按住那条线拖到想要的位置；不用了点清空。
              </Text>
              <View style={styles.guideChips}>
                <Chip
                  label="拖出竖线"
                  onPress={() => setGuideLines(g => ({...g, v: [...g.v, Math.round(editor.target / 2)]}))}
                />
                <Chip
                  label="拖出横线"
                  onPress={() => setGuideLines(g => ({...g, h: [...g.h, Math.round(editor.target / 2)]}))}
                />
                <Chip label="清空参考线" onPress={() => setGuideLines({v: [], h: []})} />
              </View>
            </View>
            <View style={{height: 8}} />
            <Button label="完成" onPress={() => setSheet(null)} />
          </ScrollView>
        ) : null}

        {sheet === 'preview' ? (
          <ScrollView contentContainerStyle={styles.moreList}>
            <Pressable accessibilityRole="button" onPress={() => { setSheet(null); setFullscreen(true); }} style={styles.moreRow}>
              <Icon name="eye" size={20} color="text" />
              <Text variant="body" weight="600" style={{flex: 1}}>实时预览（全屏）</Text>
              <Icon name="chevronRight" size={16} color="muted2" />
            </Pressable>
            <Pressable accessibilityRole="button" onPress={() => setSheet('install')} style={styles.moreRow}>
              <Icon name="download" size={20} color="text" />
              <Text variant="body" weight="600" style={{flex: 1}}>安装到手表</Text>
              <Icon name="chevronRight" size={16} color="muted2" />
            </Pressable>
            <Pressable accessibilityRole="button" onPress={() => { void editor.save(false, {withCover: true}).then(ok => ok && editor.say('已保存到我的表盘')); }} style={styles.moreRow}>
              <Icon name="check" size={20} color="text" />
              <Text variant="body" weight="600" style={{flex: 1}}>保存到我的表盘</Text>
              <Icon name="chevronRight" size={16} color="muted2" />
            </Pressable>
          </ScrollView>
        ) : null}

        {sheet === 'face' ? (
          <ScrollView contentContainerStyle={styles.moreList}>
            {([
              ['background', '背景', '底色 / 渐变 / 背景图片', 'image'],
              ['colors', '颜色', '主题预设与各角色配色', 'sliders'],
              ['aod', '常亮显示', '息屏单独调整', 'eyeOff'],
            ] as const).map(([id, label, hint, icon]) => (
              <Pressable
                key={id}
                accessibilityRole="button"
                onPress={() => {
                  editor.setSelection(null);
                  setTab(id);
                  setSheet(null);
                }}
                style={styles.moreRow}>
                <Icon name={icon} size={20} color="text" />
                <View style={{flex: 1}}>
                  <Text variant="body" weight="600">{label}</Text>
                  <Text variant="label" color="muted2">{hint}</Text>
                </View>
                <Icon name="chevronRight" size={16} color="muted2" />
              </Pressable>
            ))}
          </ScrollView>
        ) : null}

        {sheet === 'more' ? (
          <ScrollView contentContainerStyle={styles.moreList}>
            {MORE_ROWS.map(row => (
              <Pressable key={row.id} onPress={() => setSheet(row.id)} style={styles.moreRow}>
                <Icon name={row.icon} size={20} color="text" />
                <Text variant="body" weight="600" style={{flex: 1}}>{row.label}</Text>
                <Icon name="chevronRight" size={16} color="muted2" />
              </Pressable>
            ))}
          </ScrollView>
        ) : null}

        {sheet === 'import' ? <ImportPanel editor={editor} /> : null}
        {sheet === 'automation' ? <AutomationPanel editor={editor} /> : null}
        {sheet === 'ai' ? <AiPanel editor={editor} /> : null}

        

        
              </Sheet>

      {editor.toast ? (
        <View style={[styles.toast, {bottom: insets.bottom + 84}]}>
          <Text variant="caption" weight="700" color="onAccent">{editor.toast}</Text>
        </View>
      ) : null}

      {/* FX-2237bl：悬浮「＋」以前压在下方面板文字上；添加入口就在页签条里，这里去掉。 */}
      {/* FX-2237cf：全屏预览（网页「全屏」） */}
      <Modal visible={fullscreen} animationType="fade" onRequestClose={() => setFullscreen(false)}>
        <View style={styles.fullWrap}>
          <View style={styles.fullHead}>
            <Text variant="caption" weight="800" color="onAccent">全屏预览</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="关闭全屏" onPress={() => setFullscreen(false)} style={styles.fullClose}>
              <Icon name="close" size={20} color="onAccent" />
            </Pressable>
          </View>
          <View style={{flex: 1, alignItems: 'center', justifyContent: 'center'}}>
            {(() => {
              const side = Math.max(200, Math.min(width, height - 140));
              return (
                <CanvasStage size={side}>
                  <ProCanvas
                    scene={previewScene}
                    size={side}
                    selectedId={null}
                    zoom={1}
                    aodDim={editor.aodDim}
                    onSelect={() => {}}
                    onDragEnd={() => {}}
                    onZoom={() => {}}
                    previewFrameUri={previewFrameUri}
                    renderUri={currentRenderUri}
                    frameProvider={frameDecision.frameProvider}
                    frameWaiting={frameWaiting}
                  />
                </CanvasStage>
              );
            })()}
          </View>
        </View>
      </Modal>

      <EarlyTestModal visible={earlyTestOpen} onClose={() => setEarlyTestOpen(false)} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  /* FX-2237ck：整屏发布页。 */
  publishPage: {flex: 1, backgroundColor: colors.bg},
  publishHead: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.s,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  scroll: {flex: 1},
  header: {flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.s, paddingVertical: 6, gap: 6},
  headerBtn: {width: 40, height: 40, alignItems: 'center', justifyContent: 'center'},
  /* 2026-12-15（站长）：顶栏右侧三颗按钮——保存 / 反馈 / 安装：形状、高度、字号、内边距统一（文字 + 图标）。
     保存、反馈用中性胶囊，安装保持橙色强调。 */
  headerTextBtn: {
    height: 32,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  publishBtn: {
    height: 32,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    backgroundColor: colors.accent,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  /* FX-2237cf：品牌两行（网页 .fe-brand-lines）。 */
  brandRow: {alignItems: 'center', gap: 1, paddingBottom: 6},
  /* 画布下方一行小字（网页 .fe-doc-line）。 */
  docLine: {flexDirection: 'row', alignItems: 'center', gap: 6, paddingTop: 2, paddingBottom: 6, maxWidth: '92%'},
  docDot: {width: 6, height: 6, borderRadius: 3, backgroundColor: colors.ok},
  titleBlock: {flex: 1, alignItems: 'center', justifyContent: 'center', minWidth: 0, paddingHorizontal: 4},
  titleName: {maxWidth: '100%', textAlign: 'center'},
  titleStatusRow: {flexDirection: 'row', alignItems: 'center', gap: 4},
  titleStatusText: {fontSize: 10},
  headerRight: {flexDirection: 'row', alignItems: 'center'},
  title: {flex: 1, alignItems: 'center'},
  disabled: {opacity: 0.3},
  previewBlock: {alignItems: 'center', paddingTop: 4, backgroundColor: colors.bg, zIndex: 10, elevation: 10},
  /* FX-2237at：预览两侧的动作轨（左：撤销/重做/多选；右：亮息/安装/保存）。 */
  previewWrap: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6},
  rail: {width: 52, alignItems: 'center', gap: 10},
  /* FX-2237ci：轨道里可收起的一组（高度/透明度跟 collapse 一起变，内容自然上移）。 */
  railGroup: {alignItems: 'center', gap: 10},
  railHidden: {display: 'none'},
  railBtn: {alignItems: 'center', justifyContent: 'center', paddingVertical: 4, width: 48},
  railBtnOn: {backgroundColor: colors.accentSoft, borderRadius: radius.md},
  railLabel: {marginTop: 2, fontSize: 10},
  multiBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.s,
    alignSelf: 'stretch',
    paddingHorizontal: space.m,
    paddingVertical: 6,
    backgroundColor: colors.accentSoft,
    borderRadius: radius.md,
    marginTop: 4,
  },
  multiActions: {flexDirection: 'row', alignItems: 'center', gap: 6},
  previewCircle: {alignItems: 'center', justifyContent: 'center'},
  previewScale: {alignItems: 'center', justifyContent: 'center'},
  /* FX-2669：旧拟真表键三件套已删（唯一形态 = components/StageNextButton）。 */
  sheetHead: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: space.l, paddingBottom: 4},
  addGrid: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s, paddingHorizontal: 0},
  addCell: {width: '48%', minHeight: 46, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: radius.md, backgroundColor: colors.sand},
  addCellText: {flex: 1, minWidth: 0},
  addIco: {width: 26, height: 26, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.panel},
  addSearch: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: space.l,
    marginTop: 6,
    paddingHorizontal: 12,
    height: 42,
    borderRadius: radius.md,
    backgroundColor: colors.sand,
  },
  addSearchInput: {flex: 1, minWidth: 0, color: colors.text, fontSize: 14, paddingVertical: 0},
  addList: {paddingHorizontal: space.l, paddingTop: 6, paddingBottom: 20},
  addSec: {paddingTop: 12, paddingBottom: 6},
  addEmpty: {paddingTop: 16},
  addFoot: {paddingHorizontal: space.l, paddingTop: 6, paddingBottom: 10},
  /* 辅助线（网页 .fe-guides 那张卡）。 */
  guideRow: {flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line},
  guideText: {flex: 1, minWidth: 0, gap: 2},
  checkBox: {width: 22, height: 22, borderRadius: 6, borderWidth: 1.5, borderColor: colors.line, alignItems: 'center', justifyContent: 'center', marginTop: 1},
  checkBoxOn: {backgroundColor: colors.accent, borderColor: colors.accent},
  guideSub: {paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line, gap: 6},
  guideSubHead: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  guideChips: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  guideHint: {lineHeight: 18},
  /* 全屏预览。 */
  fullWrap: {flex: 1, backgroundColor: '#0b0b0c'},
  fullHead: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingTop: 12},
  fullClose: {width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.12)'},
  moreList: {paddingHorizontal: space.l, paddingBottom: 40},
  moreHint: {paddingTop: 4, paddingBottom: 8},
  moreRow: {flexDirection: 'row', alignItems: 'center', gap: space.m, paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line},
  empty: {padding: space.xl, textAlign: 'center'},
  targetRow: {flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: space.xl, paddingVertical: space.m},
  targetOn: {backgroundColor: colors.accentSoft},
  toast: {position: 'absolute', alignSelf: 'center', paddingHorizontal: space.l, paddingVertical: 8, borderRadius: radius.pill, backgroundColor: colors.text},
  fab: {position: 'absolute', right: space.l, width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.accent},
});
