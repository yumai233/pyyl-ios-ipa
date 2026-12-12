/**
 * EditorProScreen.tsx — 完整模式主界面（原生 UI，无 WebView）
 *
 * 2026-12-09 重排（站长：功能项对齐参考 App，排版要更好看、不要重叠）：
 *   顶栏（返回 / 名称+机型 / 撤销重做 / 更多）
 *   → 预览块（表盘 + 排列 + 机型 + 亮度）
 *   → 页签条（排列/添加/模板/时钟/背景/颜色/日期/实时数据/手表状态/图标/常亮）
 *   → 卡片内容（内联滚动，不再用半屏弹层盖住画布）
 *   → 底部固定条（在手表上试戴 / 保存到我的表盘）
 * 发布/导入/装机/自动化/图层/属性 收进「更多」，避免首屏堆满入口。
 */
import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Alert, PanResponder, ScrollView, StyleSheet, useWindowDimensions, View} from 'react-native';
import {useNavigation, useRoute} from '@react-navigation/native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, radius, space} from '../../design/tokens';
import {Icon} from '../../ui/Icon';
import {Pressable} from '../../ui/Pressable';
import {renderDesignPreview, renderLinkStudio} from '../../engine/bridge';
import {buildLinkRenderPayload, buildRenderPayload} from './renderPayload';
import {Text} from '../../ui/Text';
import {Sheet} from '../../ui/Sheet';
import {Button} from '../../ui/Button';
import {ProCanvas} from './ProCanvas';
import {useProEditor, targetOptions} from './useProEditor';
import {EditorTabs, EDITOR_TABS, type EditorTabId} from './panels/EditorTabs';
import {ConfigPanel} from './panels/ConfigPanel';
import {InspectorPanel} from './panels/InspectorPanel';
import {ErrorBoundary} from '../../ui/ErrorBoundary';
import {LayersPanel} from './panels/LayersPanel';
import {AutomationPanel, ImportPanel, InstallPanel, PublishPanel} from './panels/ExtrasPanels';
import {PANEL_ORDER, ZONE_TITLES} from '../../editor-core';

type SheetId = 'more' | 'layers' | 'inspector' | 'publish' | 'import' | 'install' | 'automation' | 'target' | `config:${string}`;

const MORE_ROWS: {id: SheetId; label: string; icon: 'layers' | 'sliders' | 'cloud' | 'download' | 'bluetooth' | 'settings' | 'device'}[] = [
  {id: 'layers', label: '图层', icon: 'layers'},
  {id: 'inspector', label: '属性', icon: 'sliders'},
  {id: 'publish', label: '发布', icon: 'cloud'},
  {id: 'import', label: '导入', icon: 'download'},
  {id: 'install', label: '装机', icon: 'bluetooth'},
  {id: 'automation', label: '自动化', icon: 'settings'},
  {id: 'target', label: '机型', icon: 'device'},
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

  /* FX-2183：预览尺寸可调（拖预览与页签之间的把手）——和网页一样按实时状态收缩，
     把下方工具区让出来；默认仍是 66% 宽 / 34% 高。 */
  const maxPreview = Math.max(120, Math.min(Math.round(width * 0.74), Math.round(height * 0.52)));
  const [previewSize, setPreviewSize] = useState(Math.min(Math.round(width * 0.66), Math.round(height * 0.34)));
  const previewBase = useRef(previewSize);
  const previewSizeRef = useRef(previewSize);
  previewSizeRef.current = previewSize;
  const previewDrag = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: () => {
          previewBase.current = previewSizeRef.current;
        },
        onPanResponderMove: (_event, gesture) => {
          setPreviewSize(Math.max(96, Math.min(maxPreview, Math.round(previewBase.current + gesture.dy))));
        },
      }),
    [maxPreview],
  );

  const [renderUri, setRenderUri] = useState<string | null>(null);
  const renderSeq = useRef(0);
  /* FX-2236：同一份设计（含目标机型 / 亮屏息屏）不重复渲染 —— 撤销栈变化、
     面板开关这类「version 变了但画面没变」的情况直接复用上一张图。 */
  const lastRenderKey = useRef('');
  useEffect(() => {
    let alive = true;
    const seq = ++renderSeq.current;
    const renderKey = [editor.target, editor.aodMode ? 'aod' : 'bright', editor.version, JSON.stringify(editor.project.design)].join('|');
    if (renderKey === lastRenderKey.current) return () => { alive = false; };
    /* 140ms 防抖：拖动/连续改属性时只在停手后出一次图（原来 90ms 会排队）。 */
    const timer = setTimeout(() => {
      try {
        /* FX-2186/2187：模板工程（还没被改过）直接跑 CorosLink 的 Studio 渲染器，
           像素与官方模板打开同一个包完全一致（亮屏/息屏都走同一条投影）；
           一旦用户开始编辑（撤销栈非空），设计已经偏离源包，就回到同源 DesignRender。 */
        const untouched = !editor.host.canUndo();
        const mode = editor.aodMode ? 'aod' : 'bright';
        const linkPayload = untouched
          ? buildLinkRenderPayload(editor.project, editor.target, mode)
          : null;
        const job = linkPayload
          ? renderLinkStudio(linkPayload).then(result => ({dataUrl: result.dataUrl}))
          : renderDesignPreview(buildRenderPayload(editor.project, editor.target))
            .then(result => ({dataUrl: result.dataUrl}));
        void job
          .then(result => {
            if (alive && seq === renderSeq.current) {
              lastRenderKey.current = renderKey;
              setRenderUri(result.dataUrl);
            }
          })
          .catch(() => {
            /* 引擎渲染失败时退回 ProCanvas 自绘（不把画布变空白）。 */
            if (alive && seq === renderSeq.current) setRenderUri(null);
          });
      } catch {
        if (alive && seq === renderSeq.current) setRenderUri(null);
      }
    }, 140);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [editor.version, editor.target, editor.project, editor.aodMode]);

  const sheetTitle = useMemo(() => {
    if (!sheet) return '';
    if (sheet.startsWith('config:')) return ZONE_TITLES[sheet.slice('config:'.length)] ?? '配置';
    const titles: Record<string, string> = {more: '更多', layers: '图层', inspector: '属性', publish: '发布', import: '导入', install: '装机', automation: '自动化', target: '机型'};
    return titles[sheet] ?? '';
  }, [sheet]);

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      {/* 顶栏 */}
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="返回" onPress={() => navigation.goBack()} style={styles.headerBtn}>
          <Icon name="back" size={22} color="text" />
        </Pressable>
        <Pressable onPress={() => setSheet('target')} style={styles.title}>
          <Text variant="body" weight="800" numberOfLines={1}>{editor.project.name}</Text>
          <Text variant="label" color="muted2">{editor.targetId} · {editor.target}×{editor.target}</Text>
        </Pressable>
        <View style={styles.headerRight}>
          <Pressable accessibilityRole="button" accessibilityLabel="撤销" onPress={editor.undo} disabled={!editor.host.canUndo()} style={[styles.headerBtn, !editor.host.canUndo() && styles.disabled]}>
            <Icon name="undo" size={20} color="text" />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="重做" onPress={editor.redo} disabled={!editor.host.canRedo()} style={[styles.headerBtn, !editor.host.canRedo() && styles.disabled]}>
            <Icon name="redo" size={20} color="text" />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="更多" onPress={() => setSheet('more')} style={styles.headerBtn}>
            <Icon name="more" size={20} color="text" />
          </Pressable>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={{paddingBottom: 120 + insets.bottom}}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled">
        {/* 预览块 */}
        <View style={styles.previewBlock}>
          <ProCanvas
            scene={editor.scene}
            size={previewSize}
            selectedId={editor.selection}
            zoom={zoom}
            aodDim={editor.aodDim}
            onSelect={id => {
              editor.setSelection(id);
              if (id) setTab('arrange');
            }}
            onDragEnd={(dx, dy) => editor.moveSelectedBy(dx, dy, '拖动')}
            onZoom={setZoom}
            onLongPress={id => editor.toggleLock(id)}
            onGroup={(a, b) => editor.groupWith(a, b)}
            previewFrameUri={previewFrameUri}
            renderUri={renderUri}
          />
          <View style={styles.previewRow}>
            <Pressable onPress={() => setTab('arrange')} style={[styles.arrangeChip, tab === 'arrange' && styles.arrangeChipOn]}>
              <Icon name="sliders" size={15} color={tab === 'arrange' ? 'accent' : 'text'} />
              <Text variant="caption" weight="700" color={tab === 'arrange' ? 'accent' : 'text'}>排列</Text>
            </Pressable>
            <Pressable onPress={() => setSheet('target')} style={styles.machineChip}>
              <Text variant="caption" weight="600" color="muted">{editor.targetId.toUpperCase()} · {editor.target} × {editor.target}</Text>
            </Pressable>
            <Pressable
              onPress={() => editor.setAodMode(!editor.aodMode)}
              accessibilityLabel="亮屏 / 息屏预览"
              style={[styles.brightBtn, editor.aodMode && styles.brightBtnOn]}>
              <Icon name={editor.aodMode ? 'eyeOff' : 'eye'} size={17} color={editor.aodMode ? 'accent' : 'text'} />
            </Pressable>
          </View>
        </View>

        {/* FX-2183：预览与工具区之间的可拖把手；往上拖预览变小、工具区变大。 */}
        <View {...previewDrag.panHandlers} style={styles.splitter} accessibilityLabel="拖动调整预览大小">
          <View style={styles.splitterBar} />
        </View>

        {/* 页签 + 内容 */}
        <EditorTabs editor={editor} tab={tab} onChangeTab={setTab} />
      </ScrollView>

      {/* 底部固定条 */}
      <View style={[styles.bottomBar, {paddingBottom: insets.bottom + 10}]}>
        <Pressable onPress={() => setSheet('install')} style={styles.bottomGhost}>
          <Icon name="bluetooth" size={17} color="ink" />
          <Text variant="caption" weight="700">在手表上试戴</Text>
        </Pressable>
        <Pressable
          onPress={() => {
            void editor.save().then(ok => ok && editor.say('已保存到我的表盘'));
          }}
          style={styles.bottomPrimary}>
          <Icon name="check" size={16} color="onAccent" />
          <Text variant="caption" weight="800" color="onAccent">保存到我的表盘</Text>
        </Pressable>
      </View>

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
        {sheet === 'publish' ? <PublishPanel editor={editor} /> : null}
        {sheet === 'import' ? <ImportPanel editor={editor} /> : null}
        {sheet === 'install' ? <InstallPanel editor={editor} /> : null}
        {sheet === 'automation' ? <AutomationPanel editor={editor} /> : null}
        {sheet === 'target' ? (
          <ScrollView>
            {targetOptions().map(target => (
              <Pressable
                key={target.id}
                onPress={() => {
                  editor.setTargetId(target.id);
                  setSheet(null);
                }}
                style={[styles.targetRow, target.id === editor.targetId && styles.targetOn]}>
                <Text variant="body" weight="700">{target.label}</Text>
                <Text variant="caption" color="muted">{target.resolution}px</Text>
              </Pressable>
            ))}
          </ScrollView>
        ) : null}
        {sheet?.startsWith('config:') ? <ConfigPanel editor={editor} zone={sheet.slice('config:'.length)} /> : null}
      </Sheet>

      {editor.toast ? (
        <View style={[styles.toast, {bottom: insets.bottom + 92}]}>
          <Text variant="caption" weight="700" color="onAccent">{editor.toast}</Text>
        </View>
      ) : null}

      {/* 页签里“添加元素”的快捷入口（悬浮） */}
      <Pressable accessibilityLabel="添加元素" onPress={() => setAddOpen(true)} style={[styles.fab, {bottom: insets.bottom + 92}]}>
        <Icon name="plus" size={22} color="onAccent" />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  header: {flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.s, paddingVertical: 6},
  headerBtn: {width: 40, height: 40, alignItems: 'center', justifyContent: 'center'},
  headerRight: {flexDirection: 'row', alignItems: 'center'},
  title: {flex: 1, alignItems: 'center'},
  disabled: {opacity: 0.3},
  previewBlock: {alignItems: 'center', paddingTop: 4},
  splitter: {height: 28, alignItems: 'center', justifyContent: 'center', marginTop: 4},
  splitterBar: {width: 44, height: 4, borderRadius: 2, backgroundColor: colors.line2},
  previewRow: {flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 8},
  arrangeChip: {flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 12, paddingVertical: 7, borderRadius: radius.pill, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line},
  arrangeChipOn: {backgroundColor: colors.accentPill, borderColor: colors.accent},
  machineChip: {paddingHorizontal: 12, paddingVertical: 7, borderRadius: radius.pill, backgroundColor: colors.sand},
  brightBtn: {width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line},
  brightBtnOn: {backgroundColor: colors.accentPill, borderColor: colors.accent},
  bottomBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: space.l,
    paddingTop: 10,
    backgroundColor: colors.bg,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
  },
  bottomGhost: {flex: 1, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line},
  bottomPrimary: {flex: 1.3, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6, backgroundColor: colors.accent},
  sheetHead: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: space.l, paddingBottom: 4},
  addGrid: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s, paddingHorizontal: space.l, paddingBottom: 40},
  addCell: {width: '30%', minWidth: 96, paddingVertical: space.m, alignItems: 'center', borderRadius: radius.lg, backgroundColor: colors.sand},
  moreList: {paddingHorizontal: space.l, paddingBottom: 40},
  moreRow: {flexDirection: 'row', alignItems: 'center', gap: space.m, paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line},
  empty: {padding: space.xl, textAlign: 'center'},
  targetRow: {flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: space.xl, paddingVertical: space.m},
  targetOn: {backgroundColor: colors.accentSoft},
  toast: {position: 'absolute', alignSelf: 'center', paddingHorizontal: space.l, paddingVertical: 8, borderRadius: radius.pill, backgroundColor: colors.text},
  fab: {position: 'absolute', right: space.l, width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.accent},
});
