/**
 * EditorProScreen.tsx — 完整模式主界面（原生 UI，无 WebView）
 *
 * 布局按 C-LINK 手机版：顶栏（返回/撤销/重做/保存/发布）→ 画布 → 选中操作条 → 面板坞。
 * 面板顺序 = 19 类（`editor-core/panels.mjs` 的 PANEL_ORDER）+ AOD/模拟/发布/导入/装机/自动化。
 */
import React, {useMemo, useState} from 'react';
import {Alert, ScrollView, StyleSheet, useWindowDimensions, View} from 'react-native';
import {useNavigation, useRoute} from '@react-navigation/native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, radius, space} from '../../design/tokens';
import {shape} from '../../design/platform';
import {Icon} from '../../ui/Icon';
import {Pressable} from '../../ui/Pressable';
import {Text} from '../../ui/Text';
import {Sheet} from '../../ui/Sheet';
import {ProCanvas} from './ProCanvas';
import {useProEditor, targetOptions, type ProPanelId} from './useProEditor';
import {PANEL_ORDER, ZONE_TITLES, COMPONENTS} from '../../editor-core';
import {ConfigPanel} from './panels/ConfigPanel';
import {InspectorPanel} from './panels/InspectorPanel';
import {LayersPanel} from './panels/LayersPanel';
import {AodPanel, AutomationPanel, ImportPanel, InstallPanel, PublishPanel, SimulatePanel} from './panels/ExtrasPanels';

const PANEL_LABELS: Record<string, string> = {
  layers: '图层',
  inspector: '属性',
  aod: '常亮',
  simulate: '模拟',
  publish: '发布',
  import: '导入',
  install: '装机',
  automation: '自动化',
};

const ADD_TYPES = COMPONENTS.map(component => ({type: String(component.type), label: String(component.label)}));

export function EditorProScreen() {
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const insets = useSafeAreaInsets();
  const {width, height} = useWindowDimensions();
  const editor = useProEditor({designId: route.params?.designId, targetId: route.params?.targetId, initialPanel: null});
  const [zoom, setZoom] = useState(1);
  const [addOpen, setAddOpen] = useState(false);
  const [targetOpen, setTargetOpen] = useState(false);
  const canvasSize = Math.min(width - space.l * 2, Math.round(height * 0.46));

  const panelChips = useMemo(
    () => [
      {id: 'layers' as ProPanelId, label: PANEL_LABELS.layers},
      {id: 'inspector' as ProPanelId, label: PANEL_LABELS.inspector},
      ...PANEL_ORDER.filter(zone => zone !== 'misc').map(zone => ({id: `config:${zone}` as ProPanelId, label: ZONE_TITLES[zone] ?? zone})),
      {id: 'aod' as ProPanelId, label: PANEL_LABELS.aod},
      {id: 'simulate' as ProPanelId, label: PANEL_LABELS.simulate},
      {id: 'publish' as ProPanelId, label: PANEL_LABELS.publish},
      {id: 'import' as ProPanelId, label: PANEL_LABELS.import},
      {id: 'install' as ProPanelId, label: PANEL_LABELS.install},
      {id: 'automation' as ProPanelId, label: PANEL_LABELS.automation},
    ],
    [],
  );

  const panelTitle = editor.panel
    ? editor.panel.startsWith('config:')
      ? ZONE_TITLES[editor.panel.slice('config:'.length)] ?? editor.panel
      : PANEL_LABELS[editor.panel] ?? editor.panel
    : '';

  const closeAll = () => editor.setPanel(null);

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="返回" onPress={() => navigation.goBack()} style={styles.headerButton}>
          <Icon name="back" size={22} color="text" />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="切换机型" onPress={() => setTargetOpen(true)} style={styles.title}>
          <Text variant="body" weight="800" numberOfLines={1}>
            {editor.project.name}
          </Text>
          <Text variant="caption" color="muted">
            {editor.targetId} · {editor.target}px
          </Text>
        </Pressable>
        <View style={styles.headerActions}>
          <Pressable accessibilityRole="button" accessibilityLabel="撤销" onPress={editor.undo} disabled={!editor.host.canUndo()} style={[styles.headerButton, !editor.host.canUndo() && styles.disabled]}>
            <Icon name="undo" size={20} color="text" />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="重做" onPress={editor.redo} disabled={!editor.host.canRedo()} style={[styles.headerButton, !editor.host.canRedo() && styles.disabled]}>
            <Icon name="redo" size={20} color="text" />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="保存" onPress={() => void editor.save()} style={styles.headerButton}>
            <Icon name="check" size={20} color="text" />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="发布" onPress={() => editor.setPanel('publish')} style={styles.headerButton}>
            <Icon name="cloud" size={20} color="text" />
          </Pressable>
        </View>
      </View>

      <View style={styles.canvasWrap}>
        <ProCanvas
          scene={editor.scene}
          size={canvasSize}
          selectedId={editor.selection}
          zoom={zoom}
          onSelect={id => {
            editor.setSelection(id);
            if (id) editor.setPanel('inspector');
          }}
          onDragEnd={(dx, dy) => editor.moveSelectedBy(dx, dy, '拖动')}
          onZoom={setZoom}
        />
        <View style={styles.zoomRow}>
          <Pressable accessibilityRole="button" accessibilityLabel="缩小" onPress={() => setZoom(value => Math.max(0.5, value - 0.25))} style={styles.zoomButton}>
            <Icon name="minus" size={18} color="text" />
          </Pressable>
          <Text variant="caption" color="muted" weight="700">
            {Math.round(zoom * 100)}%
          </Text>
          <Pressable accessibilityRole="button" accessibilityLabel="放大" onPress={() => setZoom(value => Math.min(4, value + 0.25))} style={styles.zoomButton}>
            <Icon name="plus" size={18} color="text" />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="添加部件" onPress={() => { editor.setPanel(null); setAddOpen(true); }} style={styles.zoomButton}>
            <Icon name="plus" size={18} color="accent" />
          </Pressable>
        </View>
      </View>

      {editor.selectedLayer ? (
        <View style={styles.selectionBar}>
          <Text variant="caption" weight="700" numberOfLines={1} style={{flex: 1}}>
            {editor.findLayer(editor.selectedLayer.id)?.component?.name ?? editor.selectedLayer.id}
          </Text>
          <Pressable accessibilityRole="button" accessibilityLabel="左移 1" onPress={() => editor.moveSelectedBy(-1, 0, '左移')} style={styles.mini}>
            <Text weight="800">←</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="右移 1" onPress={() => editor.moveSelectedBy(1, 0, '右移')} style={styles.mini}>
            <Text weight="800">→</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="上移 1" onPress={() => editor.moveSelectedBy(0, -1, '上移')} style={styles.mini}>
            <Text weight="800">↑</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="下移 1" onPress={() => editor.moveSelectedBy(0, 1, '下移')} style={styles.mini}>
            <Text weight="800">↓</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="居中" onPress={editor.centerSelected} style={styles.mini}>
            <Icon name="shape" size={16} color="text" />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="显示或隐藏" onPress={() => editor.toggleVisible(editor.selectedLayer!.id)} style={styles.mini}>
            <Icon name="eye" size={16} color="text" />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="锁定" onPress={() => editor.toggleLock(editor.selectedLayer!.id)} style={styles.mini}>
            <Icon name="lock" size={16} color="text" />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="更多" onPress={() => editor.setPanel('inspector')} style={styles.mini}>
            <Icon name="more" size={16} color="text" />
          </Pressable>
        </View>
      ) : (
        <View style={styles.hintBar}>
          <Text variant="caption" color="muted">
            点画布上的部件来选中；拖动 = 移动（吸附中线与其它部件）；双指 = 缩放画布。
          </Text>
        </View>
      )}

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.rail}>
        {panelChips.map(chip => {
          const active = editor.panel === chip.id;
          return (
            <Pressable
              key={chip.id}
              accessibilityRole="button"
              accessibilityState={{selected: active}}
              onPress={() => editor.setPanel(active ? null : chip.id)}
              style={[styles.chip, active && styles.chipActive]}>
              <Text variant="caption" weight={active ? '800' : '600'} color={active ? 'accent' : 'text'}>
                {chip.label}
              </Text>
            </Pressable>
          );
        })}
        <Pressable accessibilityRole="button" onPress={() => { editor.setPanel(null); setAddOpen(true); }} style={[styles.chip, styles.chipAdd]}>
          <Text variant="caption" weight="800" color="accent">
            ＋ 部件
          </Text>
        </Pressable>
      </ScrollView>

      <View style={styles.statusBar}>
        <Text variant="caption" color={editor.validation.ok === false ? 'err' : 'muted2'} numberOfLines={1}>
          检查：{editor.validation.ok === false ? `${editor.validation.items?.filter((item: any) => item.severity === 'error').length ?? 0} 个错误` : '通过'} · 撤销 {editor.host.history().length} 步
        </Text>
        <Text variant="caption" color="muted2">
          {editor.project.configDirty ? 'config 已改' : 'config 原文'}
        </Text>
      </View>

      <Sheet visible={Boolean(editor.panel)} onClose={closeAll} heightRatio={0.62}>
        <View style={styles.sheetHead}>
          <Text variant="headline" weight="800">
            {panelTitle}
          </Text>
          <Pressable accessibilityRole="button" accessibilityLabel="关闭" onPress={closeAll} style={styles.headerButton}>
            <Icon name="close" size={20} color="text" />
          </Pressable>
        </View>
        {editor.panel === 'layers' ? <LayersPanel editor={editor} /> : null}
        {editor.panel === 'inspector' ? (
          editor.selectedLayer ? (
            <InspectorPanel editor={editor} layer={editor.selectedLayer} />
          ) : (
            <View style={styles.empty}>
              <Text color="muted">先在画布上点一个部件。</Text>
            </View>
          )
        ) : null}
        {editor.panel?.startsWith('config:') ? <ConfigPanel editor={editor} zone={editor.panel.slice('config:'.length)} /> : null}
        {editor.panel === 'aod' ? <AodPanel editor={editor} /> : null}
        {editor.panel === 'simulate' ? <SimulatePanel editor={editor} /> : null}
        {editor.panel === 'publish' ? <PublishPanel editor={editor} /> : null}
        {editor.panel === 'import' ? <ImportPanel editor={editor} /> : null}
        {editor.panel === 'install' ? <InstallPanel editor={editor} /> : null}
        {editor.panel === 'automation' ? <AutomationPanel editor={editor} /> : null}
      </Sheet>

      <Sheet visible={addOpen} onClose={() => setAddOpen(false)} heightRatio={0.5}>
        <View style={styles.sheetHead}>
          <Text variant="headline" weight="800">
            添加部件
          </Text>
          <Pressable accessibilityRole="button" accessibilityLabel="关闭" onPress={() => setAddOpen(false)} style={styles.headerButton}>
            <Icon name="close" size={20} color="text" />
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={styles.addGrid}>
          {ADD_TYPES.map(item => (
            <Pressable
              key={item.type}
              accessibilityRole="button"
              onPress={() => {
                const result = editor.addComponent(item.type);
                if (result.ok) setAddOpen(false);
                else Alert.alert('添加失败', '这个类型还需要先导入素材（图片 / 字库 / 帧目录）。');
              }}
              style={styles.addCell}>
              <Icon name={item.type === 'text' ? 'text' : item.type === 'shape' ? 'shape' : item.type === 'image' ? 'image' : 'dial'} size={22} color="text" />
              <Text variant="caption" weight="700">
                {item.label}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      </Sheet>

      <Sheet visible={targetOpen} onClose={() => setTargetOpen(false)} heightRatio={0.42}>
        <View style={styles.sheetHead}>
          <Text variant="headline" weight="800">
            机型
          </Text>
          <Pressable accessibilityRole="button" accessibilityLabel="关闭" onPress={() => setTargetOpen(false)} style={styles.headerButton}>
            <Icon name="close" size={20} color="text" />
          </Pressable>
        </View>
        {targetOptions().map(target => (
          <Pressable
            key={target.id}
            accessibilityRole="button"
            accessibilityState={{selected: target.id === editor.targetId}}
            onPress={() => {
              editor.setTargetId(target.id);
              setTargetOpen(false);
            }}
            style={[styles.targetRow, target.id === editor.targetId && styles.targetActive]}>
            <Text variant="body" weight="700">
              {target.label}
            </Text>
            <Text variant="caption" color="muted">
              {target.resolution}px
            </Text>
          </Pressable>
        ))}
      </Sheet>

      {editor.toast ? (
        <View style={[styles.toast, {bottom: insets.bottom + 24}]}>
          <Text variant="caption" weight="700" color="onAccent">
            {editor.toast}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  header: {flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.s, paddingVertical: 6, gap: 4},
  headerButton: {width: 40, height: 40, alignItems: 'center', justifyContent: 'center'},
  title: {flex: 1, alignItems: 'center'},
  headerActions: {flexDirection: 'row', alignItems: 'center'},
  disabled: {opacity: 0.3},
  canvasWrap: {alignItems: 'center', paddingTop: 4},
  zoomRow: {flexDirection: 'row', alignItems: 'center', gap: space.s, paddingVertical: 6},
  zoomButton: {width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.sand},
  selectionBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginHorizontal: space.l,
    paddingHorizontal: space.s,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.panel,
  },
  mini: {width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.sand},
  hintBar: {paddingHorizontal: space.l, paddingVertical: 8},
  rail: {paddingHorizontal: space.l, gap: 8, paddingVertical: 8},
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.line,
  },
  chipActive: {backgroundColor: colors.accentPill, borderColor: colors.accent},
  chipAdd: {borderStyle: 'dashed'},
  statusBar: {flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: space.l, paddingBottom: 6},
  sheetHead: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: space.l, paddingBottom: 4},
  empty: {padding: space.xl, alignItems: 'center'},
  addGrid: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s, paddingHorizontal: space.l, paddingBottom: 40},
  addCell: {
    width: '30%',
    minWidth: 96,
    paddingVertical: space.m,
    alignItems: 'center',
    gap: 6,
    borderRadius: shape.card,
    backgroundColor: colors.sand,
  },
  targetRow: {flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: space.xl, paddingVertical: space.m},
  targetActive: {backgroundColor: colors.accentSoft},
  toast: {
    position: 'absolute',
    alignSelf: 'center',
    paddingHorizontal: space.l,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.text,
  },
});
