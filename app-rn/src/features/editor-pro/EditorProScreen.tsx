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
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Alert, BackHandler, ScrollView, StyleSheet, useWindowDimensions, View} from 'react-native';
import Animated from 'react-native-reanimated';
import {useNavigation, useRoute} from '@react-navigation/native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, radius, space} from '../../design/tokens';
import {Icon} from '../../ui/Icon';
import {Pressable} from '../../ui/Pressable';
import {renderDesignPreview} from '../../engine/bridge';
import {buildRenderPayload} from './renderPayload';
import {Text} from '../../ui/Text';
import {Sheet} from '../../ui/Sheet';
import {Button} from '../../ui/Button';
import {ProCanvas} from './ProCanvas';
import {useProEditor, findLayer} from './useProEditor';
import {tabForComponent} from './tabForComponent';
import {mark} from '../../app/breadcrumb';
import {EditorTabs, EDITOR_TABS, type EditorTabId} from './panels/EditorTabs';
import {ConfigPanel} from './panels/ConfigPanel';
import {InspectorPanel} from './panels/InspectorPanel';
import {ErrorBoundary} from '../../ui/ErrorBoundary';
import {LayersPanel} from './panels/LayersPanel';
import {AutomationPanel, ImportPanel, InstallPublishPanel} from './panels/ExtrasPanels';
import {PANEL_ORDER, ZONE_TITLES, buildScene} from '../../editor-core';

type SheetId = 'more' | 'layers' | 'inspector' | 'import' | 'install' | 'automation' | `config:${string}`;

const MORE_ROWS: {id: SheetId; label: string; icon: 'layers' | 'sliders' | 'cloud' | 'download' | 'bluetooth' | 'settings' | 'device'}[] = [
  {id: 'layers', label: '图层', icon: 'layers'},
  {id: 'inspector', label: '属性', icon: 'sliders'},
  {id: 'import', label: '导入', icon: 'download'},
  {id: 'install', label: '装机 / 发布', icon: 'bluetooth'},
  {id: 'automation', label: '自动化', icon: 'settings'},
];

export function EditorProScreen() {
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const insets = useSafeAreaInsets();
  const {width, height} = useWindowDimensions();
  const editor = useProEditor({designId: route.params?.designId, targetId: route.params?.targetId});
  const [tab, setTab] = useState<EditorTabId>('arrange');
  const [sheet, setSheet] = useState<SheetId | null>(null);
  const [zoom, setZoom] = useState(1);
  const [addOpen, setAddOpen] = useState(false);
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

  /* FX-2237ay：面包屑 —— 崩了也能知道走到哪一步（诊断页可见）。 */
  useEffect(() => {
    mark('editorpro:mount');
  }, []);
  useEffect(() => {
    if (!editor.loading) mark('editorpro:project-ok');
  }, [editor.loading]);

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
        navigation.goBack();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [sheet, addOpen, navigation]);

  /* FX-2237p：预览自动适应可用高度（不再手动拖分隔条）。
     网页端 Link 的画布会跟着可用区域自己缩放；这里同样按「屏高 - 安全区」的 46% 取，
     宽度再留 32px，横竖屏/键盘变化都会自动重算。 */
  const previewSize = useMemo(
    () => Math.max(
      200,
      Math.min(
        Math.round(width - 32),
        Math.round(Math.max(320, height - insets.top - insets.bottom) * 0.46),
        420,
      ),
    ),
    [width, height, insets.top, insets.bottom],
  );

  /* FX-2237at（站长 2026-12-13）：「预览缩放太卡、特别容易闪动，一直在算上下滑动」——
     以前按 scrollY 逐帧插值（16ms 一次 + 每帧改宽高），滚动时一直在重算。
     现在只做**两档**：滚过 120 收起、回到 60 以内展开；只在跨阈值时切一次。
     FX-2237aw：不再用 worklet（`useAnimatedStyle`）—— iOS 上 worklet 里抛错会跨 JSI 直接 abort，
     这里改成普通 style（React 重渲染一次），彻底避开这条崩溃路径。 */
  const MIN_PREVIEW = 120;
  const [compact, setCompact] = useState(false);
  const previewBox = compact ? Math.min(previewSize, MIN_PREVIEW) : previewSize;
  const circleStyle = {width: previewBox, height: previewBox};
  const scaleStyle = {transform: [{scale: previewBox / previewSize}]};
  const onScroll = (e: {nativeEvent: {contentOffset: {y: number}}}) => {
    const y = e.nativeEvent.contentOffset.y;
    if (!compact && y > 120) setCompact(true);
    else if (compact && y < 60) setCompact(false);
  };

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
          ? `date:${String(component.binding?.language ?? 'english')}`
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
  const pageTarget = useMemo(
    () => (editor.aodMode ? null
      : chartPages.length > 1 ? {kind: 'chart' as const}
        : controlPages.length > 1 ? {kind: 'control' as const}
          : null),
    [editor.aodMode, chartPages.length, controlPages.length],
  );
  const previewDesign = useMemo(() => {
    const base = editor.project.design as Record<string, any>;
    let components = Array.isArray(base.components) ? base.components : [];
    if (chartPages.length > 1) {
      components = components.filter(
        (c: any) => !chartPages.includes(c) || String(c?.binding?.chartPage ?? '') === currentChartPage,
      );
    }
    if (controlPages.length > 1) {
      const page = controlPages.find(item => item.id === currentControlPage);
      if (page?.kind === 'slot') {
        components = components.filter(
          (c: any) => c === controlGroups.complication || c?.binding?.keyFamily !== 'control',
        );
        components = components.map((c: any) => {
          if (c !== controlGroups.complication) return c;
          const metric = String(page.metric ?? '');
          const slots = Array.isArray(c.binding?.controlSlots) ? c.binding.controlSlots : [];
          const slot = slots.find((s: Record<string, any>) => String(s?.id ?? '') === metric);
          return {
            ...c,
            binding: {...(c.binding ?? {}), controlPreview: metric},
            style: {
              ...(c.style ?? {}),
              ...(slot?.fontSize ? {fontSize: slot.fontSize} : {}),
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
  }, [editor.project.design, chartPages, currentChartPage, controlPages, currentControlPage, controlGroups.complication]);
  const previewProject = useMemo(
    () => ({...editor.project, design: previewDesign}),
    [editor.project, previewDesign],
  );
  const previewScene = useMemo(() => {
    try {
      return buildScene(previewProject, {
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
    previewProject,
    editor.target,
    editor.aodMode,
    editor.sample,
    editor.officialFontId,
    editor.officialFontKind,
    editor.officialFontFrames,
    editor.scene,
  ]);
  const [renderUri, setRenderUri] = useState<string | null>(null);
  /* FX-2237o：拖动跟手——选中层先从静态图里拿掉，由 ProCanvas 按手指位移实时画。 */
  const [dragging, setDragging] = useState(false);
  const [dragBaseUri, setDragBaseUri] = useState<string | null>(null);
  const [settleDrag, setSettleDrag] = useState<{dx: number; dy: number} | null>(null);
  const dragIdRef = useRef('');
  const dragSeq = useRef(0);
  const dragCache = useRef<{id: string; key: string; uri: string} | null>(null);
  const settleRef = useRef(false);
  /* FX-2237ay：拖动底图的 key 也不再序列化整份设计（导入稿几十 MB，会卡死）。 */
  const dragBaseKey = useMemo(
    () => [editor.target, editor.aodMode ? 'aod' : 'bright', editor.version].join('|'),
    [editor.target, editor.aodMode, editor.version],
  );
  const renderDragBase = useCallback(async (id: string) => {
    const baseDesign = {
      ...(previewDesign as Record<string, any>),
      components: ((previewDesign as Record<string, any>).components ?? []).filter(
        (c: any) => String(c?.id ?? '') !== id,
      ),
    };
    const baseProject = {...previewProject, design: baseDesign};
    const result = await renderDesignPreview(
      buildRenderPayload(baseProject, editor.target, editor.aodMode ? 'aod' : 'bright'),
    );
    dragCache.current = {id, key: dragBaseKey, uri: result.dataUrl};
    return result.dataUrl;
  }, [previewDesign, previewProject, editor.target, editor.aodMode, dragBaseKey]);
  /* 选中后静置 320ms 先备一张「没有选中层」的底图；真正拖起来就不用等引擎。 */
  useEffect(() => {
    if (!editor.selection || dragging) return;
    if (dragCache.current?.id === editor.selection && dragCache.current.key === dragBaseKey) return;
    const timer = setTimeout(() => {
      void renderDragBase(editor.selection as string).catch(() => {});
    }, 320);
    return () => clearTimeout(timer);
  }, [editor.selection, dragging, dragBaseKey, renderDragBase]);
  const startDrag = useCallback((id: string) => {
    setDragging(true);
    settleRef.current = false;
    setSettleDrag(null);
    dragIdRef.current = id;
    const cached = dragCache.current;
    if (cached && cached.id === id && cached.key === dragBaseKey) {
      setDragBaseUri(cached.uri);
      return;
    }
    setDragBaseUri(null);
    const seq = ++dragSeq.current;
    void renderDragBase(id)
      .then(uri => {
        if (seq === dragSeq.current && dragIdRef.current === id) setDragBaseUri(uri);
      })
      .catch(() => {});
  }, [dragBaseKey, renderDragBase]);
  const cancelDrag = useCallback(() => {
    dragIdRef.current = '';
    settleRef.current = false;
    setDragging(false);
    setDragBaseUri(null);
    setSettleDrag(null);
  }, []);
  const endDrag = useCallback((dx: number, dy: number) => {
    editor.moveSelectedBy(dx, dy, '拖动');
    settleRef.current = true;
    setSettleDrag({dx, dy});
    setDragging(false);
    /* 底图先留着：等整张新图回来再撤，避免松手瞬间跳回旧位置。 */
  }, [editor.moveSelectedBy]);
  const stepPage = () => {
    if (!pageTarget) return;
    if (pageTarget.kind === 'chart') {
      const at = chartPages.findIndex((c: any) => String(c.binding?.chartPage ?? '') === currentChartPage);
      const next = chartPages[(at + 1) % chartPages.length];
      setChartPreview(String(next?.binding?.chartPage ?? ''));
      return;
    }
    const at = Math.max(0, controlPages.findIndex(page => page.id === currentControlPage));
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

  const renderSeq = useRef(0);
  /* FX-2236：同一份设计（含目标机型 / 亮屏息屏）不重复渲染 —— 撤销栈变化、
     面板开关这类「version 变了但画面没变」的情况直接复用上一张图。 */
  const lastRenderKey = useRef('');
  useEffect(() => {
    let alive = true;
    const seq = ++renderSeq.current;
    /* FX-2237ay：以前这里是 `JSON.stringify(previewDesign)` —— 导入稿的背景/字体帧有几十 MB，
       每渲染一次就同步序列化一遍，直接卡死十几秒。改成用「版本 + 目标 + 模式 + 翻页」当键，
       `editor.version` 每次改动都会变，效果一样但不再序列化整份设计。 */
    const renderKey = [
      editor.target,
      editor.aodMode ? 'aod' : 'bright',
      editor.version,
      currentControlPage,
      currentChartPage,
      editor.selection ?? '',
    ].join('|');
    if (renderKey === lastRenderKey.current) return () => { alive = false; };
    /* 140ms 防抖：拖动/连续改属性时只在停手后出一次图（原来 90ms 会排队）。 */
    const timer = setTimeout(() => {
      try {
        /* FX-2237l：画布**只走 DesignRender**。
           以前「还没编辑过」的工程走 CorosLink Studio 渲染器，但那套渲染器读的是源包
           config.txt（官方成品表盘恢复出来的包 config 常常是空的 / 只有海报），
           结果初始画布只画出封面底图，而一拖动就切到 DesignRender —— 于是出现
           「进去什么都没有，拖一下才全出来，选中框还和元素对不上」。
           现在初始与编辑后都是同一套像素，画布 = 可点选的 scene。 */
        void renderDesignPreview(
          buildRenderPayload(previewProject, editor.target, editor.aodMode ? 'aod' : 'bright'),
        )
          .then(result => {
            if (alive && seq === renderSeq.current) {
              lastRenderKey.current = renderKey;
              setRenderUri(result.dataUrl);
              if (settleRef.current) {
                settleRef.current = false;
                dragIdRef.current = '';
                setSettleDrag(null);
                setDragBaseUri(null);
              }
            }
          })
          .catch(() => {
            /* 引擎渲染失败时退回 ProCanvas 自绘（不把画布变空白）。 */
            if (alive && seq === renderSeq.current) {
              setRenderUri(null);
              if (settleRef.current) {
                settleRef.current = false;
                dragIdRef.current = '';
                setSettleDrag(null);
                setDragBaseUri(null);
              }
            }
          });
      } catch {
        if (alive && seq === renderSeq.current) setRenderUri(null);
      }
    }, 140);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [editor.version, editor.target, previewProject, previewDesign, editor.aodMode]);

  const sheetTitle = useMemo(() => {
    if (!sheet) return '';
    if (sheet.startsWith('config:')) return ZONE_TITLES[sheet.slice('config:'.length)] ?? '配置';
    const titles: Record<string, string> = {more: '更多', layers: '图层', inspector: '属性', import: '导入', install: '安装 / 发布', automation: '自动化', target: '机型'};
    return titles[sheet] ?? '';
  }, [sheet]);

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      {/* 顶栏 */}
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="返回"
          onPress={() => {
            if (route.params?.fromCreate) navigation.navigate('Tabs', {screen: 'Create'});
            else navigation.goBack();
          }}
          style={styles.headerBtn}>
          <Icon name="back" size={22} color="text" />
        </Pressable>
        <View style={styles.title}>
          <Text variant="body" weight="800" numberOfLines={1}>{editor.project.name}</Text>
          <Text variant="label" color="muted2">编辑画布 {editor.target}×{editor.target} · 发布时选机型</Text>
        </View>
        <View style={styles.headerRight}>
          {/* FX-2237at：撤销 / 重做 / 保存 / 安装 搬到预览左右两轨（与网页端一致），
              顶栏只留「更多」，避免同一动作两处入口。 */}
          <Pressable accessibilityRole="button" accessibilityLabel="更多" onPress={() => setSheet('more')} style={styles.headerBtn}>
            <Icon name="more" size={20} color="text" />
          </Pressable>
        </View>
      </View>

      {/* FX-2237ad / FX-2237at：预览永远钉在顶部（不参与滚动）；
          左右两轨放动作（与网页端一致），滚动只切两档，不再逐帧缩放。 */}
      <View style={styles.previewBlock}>
        <View style={styles.previewWrap}>
          <View style={styles.rail}>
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

          <Animated.View style={[styles.previewCircle, circleStyle]}>
            <Animated.View style={[styles.previewScale, {width: previewSize, height: previewSize}, scaleStyle]}>
              <ProCanvas
                scene={previewScene}
                size={previewSize}
                selectedId={editor.selection}
                selectedIds={multiMode ? multiIds : undefined}
                zoom={zoom}
                aodDim={editor.aodDim}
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
                renderUri={dragBaseUri && (dragging || settleDrag) ? dragBaseUri : renderUri}
              />
              {pageTarget ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="下一页"
                  onPress={stepPage}
                  scaleTo={0.92}
                  style={styles.watchNext}>
                  <Icon name="chevronRight" size={18} color="onAccent" />
                </Pressable>
              ) : null}
            </Animated.View>
          </Animated.View>

          {/* 收起后只保留左边一轨（撤销 / 重做 / 多选）——与站长口径一致。 */}
          {compact ? (
            <View style={styles.rail} />
          ) : (
            <View style={styles.rail}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="亮屏 / 息屏预览"
                onPress={() => editor.setAodMode(!editor.aodMode)}
                style={[styles.railBtn, editor.aodMode && styles.railBtnOn]}>
                <Icon name={editor.aodMode ? 'eyeOff' : 'eye'} size={18} color={editor.aodMode ? 'accent' : 'text'} />
                <Text variant="label" color={editor.aodMode ? 'accent' : 'muted'} style={styles.railLabel}>
                  {editor.aodMode ? '息屏' : '亮屏'}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="安装到手表"
                onPress={() => setSheet('install')}
                style={styles.railBtn}>
                <Icon name="bluetooth" size={18} color="text" />
                <Text variant="label" color="muted" style={styles.railLabel}>安装</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="保存到我的表盘"
                onPress={() => {
                  void editor.save().then(ok => ok && editor.say('已保存到我的表盘'));
                }}
                disabled={editor.saving}
                style={[styles.railBtn, editor.saving && styles.disabled]}>
                <Icon name="check" size={18} color="text" />
                <Text variant="label" color="muted" style={styles.railLabel}>保存</Text>
              </Pressable>
            </View>
          )}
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

        <View style={styles.previewRow}>
          <Pressable onPress={() => setTab('arrange')} style={[styles.arrangeChip, tab === 'arrange' && styles.arrangeChipOn]}>
            <Icon name="sliders" size={15} color={tab === 'arrange' ? 'accent' : 'text'} />
            <Text variant="caption" weight="700" color={tab === 'arrange' ? 'accent' : 'text'}>排列</Text>
          </Pressable>
          <View style={styles.machineChip}>
            <Text variant="caption" weight="600" color="muted">画布 {editor.target} × {editor.target}</Text>
          </View>
          <Pressable
            onPress={() => editor.setAodMode(!editor.aodMode)}
            accessibilityLabel="亮屏 / 息屏预览"
            style={[styles.brightBtn, editor.aodMode && styles.brightBtnOn]}>
            <Icon name={editor.aodMode ? 'eyeOff' : 'eye'} size={17} color={editor.aodMode ? 'accent' : 'text'} />
          </Pressable>
        </View>
      </View>

      <Animated.ScrollView
        style={styles.scroll}
        contentContainerStyle={{paddingBottom: 40 + insets.bottom}}
        showsVerticalScrollIndicator={false}
        onScroll={onScroll}
        scrollEventThrottle={64}
        keyboardShouldPersistTaps="handled">
        {/* 页签 + 内容 */}
        <EditorTabs editor={editor} tab={tab} onChangeTab={setTab} />
      </Animated.ScrollView>

      {/* 添加元素（复用页签里的添加） */}
      <Sheet visible={addOpen} onClose={() => setAddOpen(false)} heightRatio={0.5}>
        <View style={styles.sheetHead}>
          <Text variant="headline" weight="800">添加元素</Text>
          <Pressable onPress={() => setAddOpen(false)} style={styles.headerBtn}><Icon name="close" size={20} color="text" /></Pressable>
        </View>
        <View style={styles.addGrid}>
          {[
            ['time', '时间'],
            ['analog', '指针'],
            ['date', '日期'],
            ['heartRate', '心率'],
            ['number', '数字'],
            ['battery', '电量'],
            ['text', '文字'],
            ['shape', '形状'],
          ].map(([type, label]) => (
            <Pressable
              key={type}
              onPress={() => {
                const result = editor.addComponent(type);
                if (result.ok) setAddOpen(false);
                else Alert.alert('添加失败', '这个类型还需要先导入素材（图片 / 字库）。');
              }}
              style={styles.addCell}>
              <Text variant="caption" weight="700">{label}</Text>
            </Pressable>
          ))}
        </View>
      </Sheet>

      {/* 更多 / 图层 / 属性 / 发布 / 导入 / 装机 / 自动化 / 机型 / 配置 */}
      <Sheet visible={Boolean(sheet)} onClose={() => setSheet(null)} heightRatio={0.66}>
        <View style={styles.sheetHead}>
          <Text variant="headline" weight="800">{sheetTitle}</Text>
          <Pressable onPress={() => setSheet(null)} style={styles.headerBtn}><Icon name="close" size={20} color="text" /></Pressable>
        </View>
        {sheet === 'more' ? (
          <ScrollView contentContainerStyle={styles.moreList}>
            <Text variant="label" color="muted2" style={styles.moreHint}>
              下面是全部原始键；改动会直接写进设计。
            </Text>
            {MORE_ROWS.map(row => (
              <Pressable key={row.id} onPress={() => setSheet(row.id)} style={styles.moreRow}>
                <Icon name={row.icon} size={20} color="text" />
                <Text variant="body" weight="600" style={{flex: 1}}>{row.label}</Text>
                <Icon name="chevronRight" size={16} color="muted2" />
              </Pressable>
            ))}
            {PANEL_ORDER.filter(zone => zone !== 'misc').map(zone => (
              <Pressable key={zone} onPress={() => setSheet(`config:${zone}`)} style={styles.moreRow}>
                <Icon name="settings" size={18} color="muted" />
                <Text variant="secondary" style={{flex: 1}}>{ZONE_TITLES[zone]}（原始键）</Text>
                <Icon name="chevronRight" size={16} color="muted2" />
              </Pressable>
            ))}
          </ScrollView>
        ) : null}
        {sheet === 'layers' ? <LayersPanel editor={editor} /> : null}
        {sheet === 'inspector' ? (
          /* FX-2182：属性面板按导入稿的字段渲染，偶发单个字段异常不应该把整页顶掉。 */
          <ErrorBoundary>
            {editor.selectedLayer ? <InspectorPanel editor={editor} layer={editor.selectedLayer} /> : <Text color="muted" style={styles.empty}>先在画布上选一个部件。</Text>}
          </ErrorBoundary>
        ) : null}
        {sheet === 'import' ? <ImportPanel editor={editor} /> : null}
        {sheet === 'install' ? <InstallPublishPanel editor={editor} onClose={() => setSheet(null)} /> : null}
        {sheet === 'automation' ? <AutomationPanel editor={editor} /> : null}
        {sheet?.startsWith('config:') ? <ConfigPanel editor={editor} zone={sheet.slice('config:'.length)} /> : null}
      </Sheet>

      {editor.toast ? (
        <View style={[styles.toast, {bottom: insets.bottom + 84}]}>
          <Text variant="caption" weight="700" color="onAccent">{editor.toast}</Text>
        </View>
      ) : null}

      {/* 页签里“添加元素”的快捷入口（悬浮） */}
      <Pressable accessibilityLabel="添加元素" onPress={() => setAddOpen(true)} style={[styles.fab, {bottom: insets.bottom + 24}]}>
        <Icon name="plus" size={22} color="onAccent" />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  scroll: {flex: 1},
  header: {flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.s, paddingVertical: 6},
  headerBtn: {width: 40, height: 40, alignItems: 'center', justifyContent: 'center'},
  headerRight: {flexDirection: 'row', alignItems: 'center'},
  title: {flex: 1, alignItems: 'center'},
  disabled: {opacity: 0.3},
  previewBlock: {alignItems: 'center', paddingTop: 4, backgroundColor: colors.bg},
  /* FX-2237at：预览两侧的动作轨（左：撤销/重做/多选；右：亮息/安装/保存）。 */
  previewWrap: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6},
  rail: {width: 52, alignItems: 'center', gap: 10},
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
  watchNext: {
    position: 'absolute',
    right: 2,
    bottom: 10,
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accent,
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.92)',
    shadowColor: '#000000',
    shadowOpacity: 0.28,
    shadowRadius: 6,
    shadowOffset: {width: 0, height: 2},
    elevation: 4,
  },
  previewRow: {flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 8},
  arrangeChip: {flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 12, paddingVertical: 7, borderRadius: radius.pill, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line},
  arrangeChipOn: {backgroundColor: colors.accentPill, borderColor: colors.accent},
  machineChip: {paddingHorizontal: 12, paddingVertical: 7, borderRadius: radius.pill, backgroundColor: colors.sand},
  brightBtn: {width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line},
  brightBtnOn: {backgroundColor: colors.accentPill, borderColor: colors.accent},
  sheetHead: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: space.l, paddingBottom: 4},
  addGrid: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s, paddingHorizontal: space.l, paddingBottom: 40},
  addCell: {width: '30%', minWidth: 96, paddingVertical: space.m, alignItems: 'center', borderRadius: radius.lg, backgroundColor: colors.sand},
  moreList: {paddingHorizontal: space.l, paddingBottom: 40},
  moreHint: {paddingTop: 4, paddingBottom: 8},
  moreRow: {flexDirection: 'row', alignItems: 'center', gap: space.m, paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line},
  empty: {padding: space.xl, textAlign: 'center'},
  targetRow: {flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: space.xl, paddingVertical: space.m},
  targetOn: {backgroundColor: colors.accentSoft},
  toast: {position: 'absolute', alignSelf: 'center', paddingHorizontal: space.l, paddingVertical: 8, borderRadius: radius.pill, backgroundColor: colors.text},
  fab: {position: 'absolute', right: space.l, width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.accent},
});
