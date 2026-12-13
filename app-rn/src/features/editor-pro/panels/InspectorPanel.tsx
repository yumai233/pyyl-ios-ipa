/**
 * InspectorPanel.tsx — B 层（design 图层）检查器
 *
 * 字段表来自 `DesignComponents.INSPECTOR_FIELDS`（15 个通用属性）+ `INSPECTOR2_GROUPS`（按类型扩展），
 * 不在这里另写字段。写入一律发内核命令（`set_style` / `update_component`）。
 */
import React from 'react';
import {ScrollView, StyleSheet, View} from 'react-native';
import Slider from '@react-native-community/slider';
import {space} from '../../../design/tokens';
import {Text} from '../../../ui/Text';
import {inspectorGroupsFor, inspectorRows, readPath, type SceneLayer} from '../../../editor-core';
import type {ProEditor} from '../useProEditor';
import {ColorField, FieldRow, NumberField, SectionTitle, Segmented, TextField, ToggleField} from '../ui/controls';
import {Pressable} from '../../../ui/Pressable';
import {colors, radius} from '../../../design/tokens';
import {IconGlyph} from '../IconGlyph';
import {getIconPaint} from '../../../../../src/watchfaces/editor/FaceIconCatalog.mjs';

const LANGUAGE_LABELS: Record<string, string> = {
  english: '英文',
  chinese: '简体',
  chinese_tw: '繁体',
  germany: '德文',
  spanish: '西文',
  french: '法文',
  japanese: '日文',
  thai: '泰文',
  polish: '波兰',
  portugal: '葡文',
  italian: '意文',
  korean: '韩文',
  russian: '俄文',
};

const TYPE_LABELS: Record<string, string> = {  time: '时间',
  analog: '指针时钟',
  number: '数字',
  heartRate: '心率',
  date: '日期',
  text: '文字',
  image: '图片',
  shape: '形状',
  battery: '电量',
  progress: '进度',
  stateIcon: '状态图标',
};

type Props = {editor: ProEditor; layer: SceneLayer; embedded?: boolean; onPickIcon?: () => void};

export function InspectorPanel({editor, layer, embedded = false, onPickIcon}: Props) {
  /* FX-2187：属性面板以前整块崩溃（站长 2026-12-11「这个页面出错了」）。
     根因日志拿不到，所以这里把每一处取值都做**保命处理**：
     组件缺失 / 行表不是数组 / 数值是 NaN / 选项为空，都退化成可读文本，不再抛。 */
  const component = (editor.findLayer(layer.id)?.component ?? {}) as Record<string, any>;
  const rows = (() => {
    try {
      const list = inspectorRows();
      return Array.isArray(list) ? list.filter((row) => row && row.id && row.path) : [];
    } catch {
      return [];
    }
  })();
  const extras = (() => {
    try {
      const list = inspectorGroupsFor(component.type ?? layer.type);
      return Array.isArray(list) ? list.map(String) : [];
    } catch {
      return [];
    }
  })();
  const readField = (path: string) => {
    try {
      return readPath(component, path);
    } catch {
      return undefined;
    }
  };
  const numberOr = (value: unknown, fallback = 0) => {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : fallback;
  };
  const box = component.box && typeof component.box === 'object' ? component.box : {};
  const typeLabel = String(component.type ?? layer.type ?? '组件');
  /* FX-2237ce（对齐网页 `fe-inspector-ico`）：当前对象的**图标预览 + 点一下换图标**。
     网页：控件槽 / 勾了「显示图标」的数字类才可点；点了打开同一套图标库。 */
  const iconGlyph = String((component.style || {}).iconGlyph || '');
  const iconAssetId = String((component.style || {}).iconAssetId || '');
  const paint = (() => {
    try {
      return iconGlyph ? getIconPaint(iconGlyph) : null;
    } catch {
      return null;
    }
  })();
  const iconTyped = ['number', 'heartRate', 'battery', 'progress', 'stateIcon'].includes(typeLabel);
  const canPick = Boolean(onPickIcon && (paint || iconAssetId || iconTyped));
  /* FX-2237cj：图标渐变 / 发光（网页「更多效果」= style.iconGradient / glow*）。 */
  const iconGrad = (component.style || {}).iconGradient as Record<string, any> | undefined;
  const hasIcon = Boolean(paint || iconAssetId || (component.style || {}).showIcon || iconTyped || typeLabel === 'complication');
  const textLike = typeLabel === 'text' || typeLabel === 'time' || typeLabel === 'date' || typeLabel === 'number' || typeLabel === 'heartRate';
  const patchStyle = (patch: Record<string, any>) => editor.setStylePatch(layer.id, patch, '改效果');

  const inner = (
    <>
      <View style={styles.head}>
        <Pressable
          accessibilityRole={canPick ? 'button' : undefined}
          accessibilityLabel={canPick ? '换图标' : undefined}
          disabled={!canPick}
          onPress={canPick ? onPickIcon : undefined}
          style={[styles.headIcon, canPick && styles.headIconPick]}>
          {paint ? (
            <IconGlyph paint={paint} size={22} color={colors.text} />
          ) : (
            <Text variant="caption" weight="800" color="muted2">
              {iconAssetId ? '官' : String(TYPE_LABELS[typeLabel] ?? typeLabel).slice(0, 1)}
            </Text>
          )}
        </Pressable>
        <View style={styles.headMain}>
          <Text variant="label" color="muted2">当前对象</Text>
          <Text variant="caption" weight="800" numberOfLines={1}>{String(component.name || component.id || layer.id || '元素')}</Text>
          <Text variant="label" color="muted2" numberOfLines={1}>
            {TYPE_LABELS[typeLabel] ?? typeLabel} · {Math.round(numberOr(box.w))}×{Math.round(numberOr(box.h))}
          </Text>
        </View>
        <View style={styles.headState}>
          <Text variant="label" weight="700" color="accent">已选中</Text>
        </View>
      </View>
      <View style={styles.actions}>
        <Pressable accessibilityRole="button" onPress={editor.centerSelected} style={styles.action}>
          <Text variant="caption" weight="700">居中</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={() => editor.toggleVisible(layer.id)} style={styles.action}>
          <Text variant="caption" weight="700">{component.visible === false ? '显示' : '隐藏'}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={() => editor.toggleLock(layer.id)} style={styles.action}>
          <Text variant="caption" weight="700">{component.locked ? '解锁' : '锁定'}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={editor.duplicateSelected} style={styles.action}>
          <Text variant="caption" weight="700">复制</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={editor.removeSelected} style={styles.action}>
          <Text variant="caption" weight="700" color="err">删除</Text>
        </Pressable>
      </View>

      <SectionTitle title="更多效果" subtitle="图标渐变 / 发光（与网页同一份 style）" />
      {hasIcon ? (
        <>
          <FieldRow label="图标渐变" hint="style.iconGradient">
            <ToggleField
              value={Boolean(iconGrad?.enabled)}
              label="开启渐变"
              onCommit={value =>
                patchStyle({
                  iconGradient: {
                    ...(iconGrad ?? {}),
                    enabled: value,
                    from: iconGrad?.from ?? String((component.style || {}).iconColor || (component.style || {}).color || '#ffffff'),
                    to: iconGrad?.to ?? '#000000',
                    angle: Number(iconGrad?.angle) || 0,
                  },
                })
              }
            />
          </FieldRow>
          {iconGrad?.enabled ? (
            <>
              <FieldRow label="起始色" hint="iconGradient.from">
                <ColorField value={iconGrad.from} onCommit={value => patchStyle({iconGradient: {...iconGrad, from: value}})} />
              </FieldRow>
              <FieldRow label="结束色" hint="iconGradient.to">
                <ColorField value={iconGrad.to} onCommit={value => patchStyle({iconGradient: {...iconGrad, to: value}})} />
              </FieldRow>
              <View style={styles.angleRow}>
                <Text variant="label" color="muted">角度</Text>
                <Slider
                  style={{flex: 1}}
                  minimumValue={0}
                  maximumValue={360}
                  step={1}
                  value={Number(iconGrad.angle) || 0}
                  onSlidingComplete={value => patchStyle({iconGradient: {...iconGrad, angle: Math.round(value)}})}
                  minimumTrackTintColor={colors.accent}
                  thumbTintColor={colors.accent}
                />
                <Text variant="label" color="muted2">{Math.round(Number(iconGrad.angle) || 0)}°</Text>
              </View>
            </>
          ) : null}
        </>
      ) : null}
      {textLike ? (
        <>
          <FieldRow label="发光模糊" hint="style.glowBlur">
            <NumberField
              value={Math.round(numberOr((component.style || {}).glowBlur))}
              step={1}
              unit="px"
              onCommit={value => patchStyle({glowBlur: Math.max(0, Math.min(20, Math.round(value)))})}
            />
          </FieldRow>
          <FieldRow label="发光强度" hint="style.glowAlpha（0–100）">
            <NumberField
              value={Math.round(numberOr((component.style || {}).glowAlpha))}
              step={5}
              unit="%"
              onCommit={value => patchStyle({glowAlpha: Math.max(0, Math.min(100, Math.round(value)))})}
            />
          </FieldRow>
          <FieldRow label="发光颜色" hint="style.glowColor">
            <ColorField value={String((component.style || {}).glowColor || '#ffffff')} onCommit={value => patchStyle({glowColor: value})} />
          </FieldRow>
        </>
      ) : null}

      {component.type === 'text' ? (
        <>
          <SectionTitle title="文字内容" subtitle="阴影 / 渐变 / 描边都在下面的外观里" />
          <FieldRow label="内容" hint="binding.content">
            <TextField value={String(component.binding?.content ?? '')} onCommit={value => editor.setBindingValue(layer.id, 'content', value)} />
          </FieldRow>
        </>
      ) : null}

      {component.type === 'time' || component.type === 'analog' ? (
        <>
          <SectionTitle title="时钟版式" subtitle="Analog / Digital / Stacked / Under the clock（命令来自 EditorClock）" />
          <FieldRow label="版式" hint="binding.clockPreset">
            <Segmented
              value={String(component.binding?.clockPreset ?? (component.type === 'analog' ? 'analog' : 'hourMinute'))}
              options={['analog', 'hourMinute', 'stack', 'underClock', 'bigNumbers']}
              labels={['指针', '一行时:分', '上下两行', '时间下方', '大号数据']}
              onCommit={value => editor.applyClockStyle(layer.id, value)}
            />
          </FieldRow>
        </>
      ) : null}

      {component.type === 'date' ? (
        <>
          <SectionTitle title="日期" subtitle="13 种语言 + 数字/单词月份 + 星期" />
          <FieldRow label="语言" hint="binding.language">
            <Segmented
              value={String(component.binding?.language ?? 'english')}
              options={Object.keys(LANGUAGE_LABELS)}
              labels={Object.values(LANGUAGE_LABELS)}
              onCommit={value => editor.setBindingValue(layer.id, 'language', value)}
            />
          </FieldRow>
          <FieldRow label="月份" hint="binding.monthFormat">
            <Segmented
              value={String(component.binding?.monthFormat ?? 'digits')}
              options={['digits', 'words']}
              labels={['数字', '单词']}
              onCommit={value => editor.setBindingValue(layer.id, 'monthFormat', value)}
            />
          </FieldRow>
          <FieldRow label="星期" hint="binding.showWeekday">
            <ToggleField value={Boolean(component.binding?.showWeekday)} label="显示星期" onCommit={value => editor.setBindingValue(layer.id, 'showWeekday', value)} />
          </FieldRow>
        </>
      ) : null}

      <SectionTitle title="位置与尺寸" subtitle="单位 = 设计稿 800 坐标（与网页同一套）" />
      <FieldRow label="X">
        <NumberField value={Math.round(numberOr(box.x))} onCommit={value => editor.setSelectedBox({...box, x: value}, '改 X')} />
      </FieldRow>
      <FieldRow label="Y">
        <NumberField value={Math.round(numberOr(box.y))} onCommit={value => editor.setSelectedBox({...box, y: value}, '改 Y')} />
      </FieldRow>
      <FieldRow label="宽">
        <NumberField value={Math.round(numberOr(box.w))} onCommit={value => editor.setSelectedBox({...box, w: value}, '改宽')} />
      </FieldRow>
      <FieldRow label="高">
        <NumberField value={Math.round(numberOr(box.h))} onCommit={value => editor.setSelectedBox({...box, h: value}, '改高')} />
      </FieldRow>

      <SectionTitle title="外观" subtitle="字体 / 字号 / 字重 / 描边 / 阴影 / 不透明度" />
      {rows.map(row => {
        const raw = readField(row.path);
        const isOpacity = row.id === 'opacity';
        if (row.control === 'color') {
          return (
            <FieldRow key={row.id} label={row.label} hint={row.path}>
              <ColorField value={String(raw ?? '')} onCommit={value => editor.setStyleValue(layer.id, row.path, value)} />
            </FieldRow>
          );
        }
        if (row.control === 'select' || row.control === 'segmented') {
          const options = Array.isArray(row.options) ? row.options.map(String) : [];
          if (!options.length) {
            return (
              <FieldRow key={row.id} label={row.label} hint={row.path}>
                <Text variant="caption" color="muted">{String(raw ?? '—')}</Text>
              </FieldRow>
            );
          }
          return (
            <FieldRow key={row.id} label={row.label} hint={row.path}>
              <Segmented
                value={String(raw ?? options[0] ?? '')}
                options={options}
                labels={Array.isArray(row.labels) ? row.labels.map(String) : undefined}
                onCommit={value => editor.setStyleValue(layer.id, row.path, value)}
              />
            </FieldRow>
          );
        }
        if (row.control === 'font') {
          return (
            <FieldRow key={row.id} label={row.label} hint={row.path}>
              <TextField value={String(raw ?? '')} placeholder="字体族 / 字库 id" onCommit={value => editor.setStyleValue(layer.id, row.path, value)} />
            </FieldRow>
          );
        }
        const numeric = numberOr(raw);
        return (
          <FieldRow key={row.id} label={row.label} hint={row.path}>
            <NumberField
              value={isOpacity ? Math.round(numeric * 100) : numeric}
              step={row.step ?? 1}
              unit={isOpacity ? '%' : row.unit}
              onCommit={value => editor.setStyleValue(layer.id, row.path, isOpacity ? value / 100 : value)}
            />
          </FieldRow>
        );
      })}

      {extras.length ? (
        <>
          <SectionTitle title="类型专属" subtitle="按类型给出（图片 / 形状 / 文字 / 天气 / 电量 / 动画）" />
          <FieldRow label="可用项" hint="INSPECTOR2_GROUPS">
            <Text variant="caption" color="muted">
              {extras.join(' · ')}
            </Text>
          </FieldRow>
        </>
      ) : null}

      <SectionTitle title="图层状态" />
      <FieldRow label="显示" hint="visible">
        <ToggleField value={component.visible !== false} label="显示" onCommit={() => editor.toggleVisible(layer.id)} />
      </FieldRow>
      <FieldRow label="锁定" hint="locked">
        <ToggleField value={Boolean(component.locked)} label="锁定" onCommit={() => editor.toggleLock(layer.id)} />
      </FieldRow>
      <View style={{height: 80}} />
      </>
  );
  if (embedded) return <View style={styles.content}>{inner}</View>;
  return (
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      {inner}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: {paddingHorizontal: space.l},
  /* FX-2237ce：当前对象抬头（图标预览 / 名称 / 类型·尺寸 / 已选中）。 */
  head: {flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10},
  headIcon: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.sand,
    borderWidth: 1,
    borderColor: colors.line,
  },
  headIconPick: {borderColor: colors.accent},
  headMain: {flex: 1, minWidth: 0, gap: 1},
  headState: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.pill,
    backgroundColor: colors.accentPill,
  },
  actions: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingVertical: space.s},
  action: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.sand,
  },
  angleRow: {flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4},
});
