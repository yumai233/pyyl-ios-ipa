/**
 * InspectorPanel.tsx — B 层（design 图层）检查器
 *
 * 字段表来自 `DesignComponents.INSPECTOR_FIELDS`（通用属性）+ `INSPECTOR2_GROUPS`（按类型扩展），
 * 不在这里另写字段。写入一律发内核命令（`set_style` / `update_component`）。
 *
 * 2026-12-14（站长反馈）：面板太长、空白太大、还漏出一堆英文（`style.*` / `binding.*`）。
 * 这里按「一屏能改完」重排：一行一个字段（标签在左、控件在右），只留用户看得懂的中文；
 * 开发用的路径 / 命令名不再显示。
 */
import { DEFAULT_DATE_LANGUAGE } from '../../../../../src/watchfaces/editor/DateLanguageDefaults.mjs';
import React, {useState} from 'react';
import {ScrollView, StyleSheet, View} from 'react-native';
import Slider from '@react-native-community/slider';
import {space} from '../../../design/tokens';
import {Text} from '../../../ui/Text';
import {inspectorRows, readPath, type SceneLayer} from '../../../editor-core';
import type {ProEditor} from '../useProEditor';
import {ColorField, FieldRow, NumberField, SectionTitle, Segmented, TextField, ToggleField} from '../ui/controls';
import {Pressable} from '../../../ui/Pressable';
import {colors, radius} from '../../../design/tokens';
import {IconGlyph} from '../IconGlyph';
import {getIconPaint} from '../../../../../src/watchfaces/editor/FaceIconCatalog.mjs';
import {isInspectorTextType, supportsRotation} from '../../../../../src/watchfaces/editor/DesignComponents.mjs';
import {resolveImportSourceAssets} from '../../../../../src/watchfaces/editor/ImportSourceAssets.mjs';
import {extractImageColors} from '../../../engine/bridge';
import {Button} from '../../../ui/Button';
import {LockStatusButton} from '../../../ui/LockStatusButton';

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

const TYPE_LABELS: Record<string, string> = {
  time: '时间',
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
  complication: '控件',
  weather: '天气',
  animation: '动画',
};

type Props = {
  editor: ProEditor;
  layer: SceneLayer;
  embedded?: boolean;
  onPickIcon?: () => void;
  /** 打开「字体来源」（官方字模 / 开源字体 / 本机字体）——只在文字类元素上有。 */
  onPickFont?: () => void;
  /** 离开元素、去表盘级设置（背景 / 配色 / 常亮）。 */
  onOpenFaceSettings?: () => void;
};

export function InspectorPanel({editor, layer, embedded = false, onPickIcon, onPickFont, onOpenFaceSettings}: Props) {
  /* FX-2187：属性面板以前整块崩溃（站长 2026-12-11「这个页面出错了」）。
     根因日志拿不到，所以这里把每一处取值都做**保命处理**：
     组件缺失 / 行表不是数组 / 数值是 NaN / 选项为空，都退化成可读文本，不再抛。 */
  const component = (editor.findLayer(layer.id)?.component ?? {}) as Record<string, any>;
  /* 2026-12-15：图片取色（与引擎同一个 canvas 采样；只存本次结果，不写设计稿直到用户点套用）。 */
  const [photoColors, setPhotoColors] = useState<string[]>([]);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState('');
  const rows = (() => {
    try {
      const list = inspectorRows();
      return Array.isArray(list) ? list.filter((row) => row && row.id && row.path) : [];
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
  const typeKey = String(component.type ?? layer.type ?? '');
  const typeLabel = TYPE_LABELS[typeKey] ?? '元素';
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
  const iconTyped = ['number', 'heartRate', 'battery', 'progress', 'stateIcon', 'complication'].includes(typeKey);
  const canPick = Boolean(onPickIcon && (paint || iconAssetId || iconTyped));
  /* FX-2237cj：图标渐变 / 发光（网页「更多效果」= style.iconGradient / glow*）。 */
  const iconGrad = (component.style || {}).iconGradient as Record<string, any> | undefined;
  const hasIcon = Boolean(paint || iconAssetId || (component.style || {}).showIcon || iconTyped || typeKey === 'complication');
  const patchStyle = (patch: Record<string, any>) => editor.setStylePatch(layer.id, patch, '改效果');

  /* 2026-12-14（站长）：**支持什么才显示什么** —— 官方字模是现成像素，改不了字重/斜体/描边/阴影；
     固件类元素（时间/日期/数字/心率/电量/进度）不能整块旋转、也没有不透明度键。
     这些判断都来自同一份注册表（`DesignComponents.mjs`），不在界面里另写一份类型清单。 */
  const st = (component.style || {}) as Record<string, any>;
  const imageDataUrlOfSelection = (): string => {
    const direct = String((component.binding || {}).imageData || st.imageData || st.imageUrl || '');
    if (direct.startsWith('data:image/')) return direct;
    const id = String((component.binding || {}).imageId || st.imageId || component.imageId || '').trim();
    try {
      const resolved = resolveImportSourceAssets({
        design: editor.project.design as Record<string, any>,
        entries: editor.project.entries,
      }) as {assets?: Map<string, {frames?: string[]}>};
      const keys = [id, id && `image-${id}`, id && id.replace(/^image-/, '')].filter(Boolean) as string[];
      for (const key of keys) {
        const frames = resolved.assets?.get(key)?.frames;
        if (Array.isArray(frames) && frames.length && String(frames[0]).startsWith('data:image/')) return String(frames[0]);
      }
    } catch {
      /* 没有源包素材就退回空；不阻断属性面板。 */
    }
    return '';
  };
  const extractPhotoColors = async () => {
    setPhotoError('');
    const dataUrl = imageDataUrlOfSelection();
    if (!dataUrl) {
      setPhotoError('当前图片没有可读取的源文件（可能是只画在画布上的旧稿）。');
      return;
    }
    setPhotoBusy(true);
    try {
      const colors = await extractImageColors(dataUrl);
      if (!colors.length) throw new Error('图片里没有抽到可用颜色');
      setPhotoColors(colors);
    } catch (error) {
      setPhotoColors([]);
      setPhotoError(String((error as Error)?.message || error));
    } finally {
      setPhotoBusy(false);
    }
  };
  const applyPhotoPalette = () => {
    if (!photoColors.length) return;
    const rgb = (hex: string) => {
      const m = /^#([0-9a-f]{6})$/i.exec(hex);
      if (!m) return {r: 0, g: 0, b: 0, lum: 0, sat: 0};
      const n = parseInt(m[1], 16);
      const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
      return {r, g, b, lum: 0.2126 * r + 0.7152 * g + 0.0722 * b, sat: Math.max(r, g, b) - Math.min(r, g, b)};
    };
    const sorted = [...photoColors].sort((a, b) => rgb(b).lum - rgb(a).lum);
    const light = sorted[0];
    const dark = sorted[sorted.length - 1];
    const mid = sorted[1] || light;
    const accent = [...photoColors].sort((a, b) => rgb(b).sat - rgb(a).sat)[0] || light;
    editor.setBackground({color: dark});
    editor.setRoleColor('Clock', light);
    editor.setRoleColor('Date', mid);
    editor.setRoleColor('Live data', accent);
    editor.setRoleColor('Icon', accent);
  };
  const textLike = isInspectorTextType(typeKey);
  const officialFont = Boolean(st.officialFont?.id);
  const fontSource = String(st.fontSource || '');
  const vectorFont =
    textLike && !officialFont && fontSource !== 'template' && (typeKey === 'text' || Boolean(String(st.fontFamily || '').trim()));
  const firmware = ['time', 'number', 'heartRate', 'date', 'battery', 'progress'].includes(typeKey);
  const contentText = String(component.binding?.content ?? '').trim();
  const tracking = (typeKey === 'text' && contentText.length > 1 && contentText !== ':') || typeKey === 'time';
  const can = {
    font: textLike && !officialFont && typeKey !== 'battery',
    size: textLike && typeKey !== 'battery',
    weight: vectorFont,
    style: vectorFont,
    italicAngle: vectorFont,
    tracking,
    align: textLike && typeKey !== 'battery',
    color: textLike,
    rotation: supportsRotation(typeKey),
    stroke: vectorFont || typeKey === 'shape',
    strokeColor: vectorFont || typeKey === 'shape',
    shadow: vectorFont,
    shadowColor: vectorFont,
    opacity: !firmware,
  };
  const visibleRows = rows.filter(row => (can as Record<string, boolean>)[row.id] !== false);
  const officialFontName = String(st.officialFont?.name || st.officialFont?.id || '');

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
              {iconAssetId ? '官' : typeLabel.slice(0, 1)}
            </Text>
          )}
        </Pressable>
        <View style={styles.headMain}>
          <Text variant="caption" weight="800" numberOfLines={1}>{String(component.name || component.id || layer.id || '元素')}</Text>
          <Text variant="label" color="muted2" numberOfLines={1}>
            {typeLabel} · {Math.round(numberOr(box.w))}×{Math.round(numberOr(box.h))}
            {component.visible === false ? ' · 已隐藏' : ''}
          </Text>
        </View>
        <LockStatusButton
          locked={Boolean(component.locked)}
          onPress={() => editor.toggleLock(layer.id)}
        />
      </View>
      <View style={styles.actions}>
        <Pressable accessibilityRole="button" onPress={() => editor.toggleVisible(layer.id)} style={styles.action}>
          <Text variant="caption" weight="700">{component.visible === false ? '显示' : '隐藏'}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={editor.duplicateSelected} style={styles.action}>
          <Text variant="caption" weight="700">复制</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={editor.removeSelected} style={styles.action}>
          <Text variant="caption" weight="700" color="err">删除</Text>
        </Pressable>
      </View>

      {textLike ? (
        <FieldRow label="字体">
          <Pressable accessibilityRole="button" onPress={onPickFont} style={styles.fontBtn}>
            <Text variant="caption" weight="700" numberOfLines={1} style={styles.fontBtnText}>
              {officialFont ? `官方字模 · ${officialFontName || '已选择'}` : String(st.fontFamily || '') ? '自定义字体' : '默认字体'}
            </Text>
            <Text variant="caption" color="muted2">更换 ›</Text>
          </Pressable>
        </FieldRow>
      ) : null}

      {component.type === 'text' ? (
        <>
          <SectionTitle title="文字内容" />
          <FieldRow label="内容" stacked>
            <TextField value={String(component.binding?.content ?? '')} onCommit={value => editor.setBindingValue(layer.id, 'content', value)} />
          </FieldRow>
        </>
      ) : null}

      {component.type === 'time' || component.type === 'analog' ? (
        <>
          <SectionTitle title="时钟版式" />
          <FieldRow label="版式" stacked>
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
          <SectionTitle title="日期" />
          <FieldRow label="语言" stacked>
            <Segmented
              value={String(component.binding?.language ?? DEFAULT_DATE_LANGUAGE)}
              options={Object.keys(LANGUAGE_LABELS)}
              labels={Object.values(LANGUAGE_LABELS)}
              onCommit={value => editor.setBindingValue(layer.id, 'language', value)}
            />
          </FieldRow>
          <FieldRow label="月份">
            <Segmented
              value={String(component.binding?.monthFormat ?? 'digits') === 'words' ? 'labels' : String(component.binding?.monthFormat ?? 'digits')}
              options={['digits', 'labels']}
              labels={['数字', '单词']}
              onCommit={value => editor.setBindingValue(layer.id, 'monthFormat', value)}
            />
          </FieldRow>
          <FieldRow label="星期">
            <ToggleField value={Boolean(component.binding?.showWeekday)} label="显示星期" onCommit={value => editor.setBindingValue(layer.id, 'showWeekday', value)} />
          </FieldRow>
        </>
      ) : null}

      {visibleRows.length ? (
        <>
          <SectionTitle title="外观" />
          {visibleRows.map(row => {
            const raw = readField(row.path);
            const isOpacity = row.id === 'opacity';
            if (row.control === 'color') {
              return (
                <FieldRow key={row.id} label={row.label}>
                  <ColorField value={String(raw ?? '')} onCommit={value => editor.setStyleValue(layer.id, row.path, value)} />
                </FieldRow>
              );
            }
            if (row.control === 'select' || row.control === 'segmented') {
              const options = Array.isArray(row.options) ? row.options.map(String) : [];
              const labels = Array.isArray(row.labels) ? row.labels.map(String) : undefined;
              /* 选项多就整行铺开；只有两三个（对齐 / 样式 / 月份）就跟标签同一行。 */
              const stacked = options.length === 0 || options.length > 3;
              return (
                <FieldRow key={row.id} label={row.label} stacked={stacked}>
                  {options.length ? (
                    <Segmented
                      value={String(raw ?? options[0] ?? '')}
                      options={options}
                      labels={labels}
                      onCommit={value => editor.setStyleValue(layer.id, row.path, value)}
                    />
                  ) : (
                    <Text variant="caption" color="muted">{String(raw ?? '—')}</Text>
                  )}
                </FieldRow>
              );
            }
            if (row.control === 'font') {
              return (
                <FieldRow key={row.id} label={row.label} stacked>
                  <TextField
                    value={String(raw ?? '')}
                    placeholder="留空 = 默认字体"
                    onCommit={value => editor.setStyleValue(layer.id, row.path, value)}
                  />
                </FieldRow>
              );
            }
            const numeric = numberOr(raw);
            return (
              <FieldRow key={row.id} label={row.label}>
                <NumberField
                  value={isOpacity ? Math.round(numeric * 100) : numeric}
                  step={row.step ?? 1}
                  unit={isOpacity ? '%' : row.unit}
                  onCommit={value => editor.setStyleValue(layer.id, row.path, isOpacity ? value / 100 : value)}
                />
              </FieldRow>
            );
          })}
        </>
      ) : null}

      {vectorFont ? (
        <>
          <SectionTitle title="描边 / 阴影 / 发光" />
          <FieldRow label="发光模糊">
            <NumberField
              value={Math.round(numberOr(st.glowBlur))}
              step={1}
              unit="px"
              onCommit={value => patchStyle({glowBlur: Math.max(0, Math.min(20, Math.round(value)))})}
            />
          </FieldRow>
          <FieldRow label="发光强度">
            <NumberField
              value={Math.round(numberOr(st.glowAlpha))}
              step={5}
              unit="%"
              onCommit={value => patchStyle({glowAlpha: Math.max(0, Math.min(100, Math.round(value)))})}
            />
          </FieldRow>
          <FieldRow label="发光颜色">
            <ColorField value={String(st.glowColor || '#ffffff')} onCommit={value => patchStyle({glowColor: value})} />
          </FieldRow>
        </>
      ) : null}

      {hasIcon ? (
        <>
          <SectionTitle title="图标" />
          <FieldRow label="渐变">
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
              <FieldRow label="起始色">
                <ColorField value={iconGrad.from} onCommit={value => patchStyle({iconGradient: {...iconGrad, from: value}})} />
              </FieldRow>
              <FieldRow label="结束色">
                <ColorField value={iconGrad.to} onCommit={value => patchStyle({iconGradient: {...iconGrad, to: value}})} />
              </FieldRow>
              <View style={styles.angleRow}>
                <Text variant="secondary" weight="600" style={styles.angleLabel}>角度</Text>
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
                <Text variant="label" color="muted2" style={styles.angleValue}>{Math.round(Number(iconGrad.angle) || 0)}°</Text>
              </View>
            </>
          ) : null}
        </>
      ) : null}

      {typeKey === 'image' ? (
        <>
          <SectionTitle title="裁剪" />
          {([['x', '左'], ['y', '上'], ['w', '宽'], ['h', '高']] as const).map(([axis, label]) => {
            const crop = (st.crop ?? {x: 0, y: 0, w: 1, h: 1}) as Record<string, number>;
            return (
              <View key={axis} style={styles.angleRow}>
                <Text variant="secondary" weight="600" style={styles.angleLabel}>{label}</Text>
                <Slider
                  style={{flex: 1}}
                  minimumValue={0}
                  maximumValue={axis === 'w' || axis === 'h' ? 1 : 0.9}
                  step={0.01}
                  value={Number(crop[axis] ?? (axis === 'w' || axis === 'h' ? 1 : 0))}
                  onSlidingComplete={value => {
                    const next = {...crop, [axis]: value};
                    if (next.w <= 0) next.w = 0.05;
                    if (next.h <= 0) next.h = 0.05;
                    void editor.setCrop(component.id ?? layer.id, next as any);
                  }}
                  minimumTrackTintColor={colors.accent}
                  thumbTintColor={colors.accent}
                />
              </View>
            );
          })}
          <SectionTitle title="取色" />
          <Text variant="label" color="muted2" style={styles.photoHint}>
            从当前图片抽一组主色；抽到后可一键套成表盘背景 / 时间 / 日期 / 实时数据配色。
          </Text>
          <View style={styles.photoActions}>
            <Button
              label={photoBusy ? '取色中…' : '从当前图片取色'}
              variant="secondary"
              size="small"
              loading={photoBusy}
              disabled={photoBusy}
              onPress={() => void extractPhotoColors()}
            />
            {photoColors.length ? (
              <Button label="一键套用为表盘配色" size="small" onPress={applyPhotoPalette} />
            ) : null}
          </View>
          {photoColors.length ? (
            <View style={styles.photoSwatches}>
              {photoColors.map(hex => (
                <View key={hex} style={[styles.photoSwatch, {backgroundColor: hex}]} accessibilityLabel={hex} />
              ))}
            </View>
          ) : null}
          {photoError ? <Text variant="label" color="err" style={styles.photoHint}>{photoError}</Text> : null}
        </>
      ) : null}

      <SectionTitle title="位置" />
      {/* 2026-12-15（站长）：对齐网页 `fw-subcap 上下` + `fw-actions` / `fw-seg` 布局，
          不再只有一颗「居中」。坐标按网页 data-fw-pos 同一口径（800 母版 12% / 88%）。 */}
      <Text variant="label" color="muted2" style={styles.insSubcap}>上下</Text>
      <View style={styles.insRow}>
        {(() => {
          const h = numberOr(box.h, 100);
          const w = numberOr(box.w, 200);
          const x = numberOr(box.x, 0);
          const spots: ['上面' | '中间' | '下面', number][] = [
            ['上面', Math.round(800 * 0.12)],
            ['中间', Math.round((800 - h) / 2)],
            ['下面', Math.round(800 * 0.88 - h)],
          ];
          return spots.map(([label, y]) => {
            const on = Math.abs(numberOr(box.y, 0) - y) < 4;
            return (
              <Pressable
                key={label}
                accessibilityRole="button"
                onPress={() => editor.command('移动位置', [
                  {op: 'update_component', id: layer.id, patch: {box: {x, y, w, h}}},
                ])}
                containerStyle={styles.insBtnWrap}
                style={[styles.insBtn, on && styles.insBtnOn]}>
                <Text variant="caption" weight={on ? '700' : '600'} color={on ? 'accent' : 'muted'}>{label}</Text>
              </Pressable>
            );
          });
        })()}
      </View>
      {can.align ? (
        <>
          <Text variant="label" color="muted2" style={styles.insSubcap}>左右</Text>
          <View style={styles.insRow}>
            {(['left', 'center', 'right'] as const).map(a => {
              const on = (String(st.align || 'center') === a);
              return (
                <Pressable
                  key={a}
                  accessibilityRole="button"
                  onPress={() => patchStyle({align: a})}
                  containerStyle={styles.insBtnWrap}
                  style={[styles.insBtn, on && styles.insBtnOn]}>
                  <Text variant="caption" weight={on ? '700' : '600'} color={on ? 'accent' : 'muted'}>
                    {a === 'left' ? '靠左' : a === 'center' ? '居中' : '靠右'}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </>
      ) : null}

      <SectionTitle title="位置与尺寸" />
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

      {/* 2026-12-14：不属于这个元素的东西（背景 / 配色 / 常亮）不要挤在元素面板里；收成一个入口。 */}
      {onOpenFaceSettings ? (
        <Pressable accessibilityRole="button" onPress={onOpenFaceSettings} style={styles.faceLink}>
          <Text variant="caption" weight="700">表盘设置</Text>
          <Text variant="label" color="muted2">背景 / 配色 / 常亮 ›</Text>
        </Pressable>
      ) : null}
      <View style={styles.tail} />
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
  photoHint: {lineHeight: 18, marginBottom: 8},
  photoActions: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8},
  photoSwatches: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingBottom: 8},
  photoSwatch: {width: 34, height: 34, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.line},
  /* 当前对象抬头（图标预览 / 名称 / 类型·尺寸）。 */
  head: {flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 2, paddingBottom: 8},
  headIcon: {
    width: 36,
    height: 36,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.sand,
    borderWidth: 1,
    borderColor: colors.line,
  },
  headIconPick: {borderColor: colors.accent},
  headMain: {flex: 1, minWidth: 0, gap: 1},
  insSubcap: {marginTop: 4, marginBottom: 6},
  insRow: {flexDirection: 'row', gap: 8, marginBottom: 8},
  /* FX-2664：flex:1 放外层 containerStyle（ui/Pressable 的 style 在内层），上下/左右两行等宽对齐。 */
  insBtnWrap: {flex: 1, minWidth: 0},
  insBtn: {
    minHeight: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.md,
    backgroundColor: colors.sand,
    borderWidth: 1,
    borderColor: colors.line,
  },
  insBtnOn: {borderColor: colors.accent, backgroundColor: colors.accentSoft},
  actions: {flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingBottom: 4},
  action: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.sand,
  },
  angleRow: {flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40},
  angleLabel: {width: 84},
  angleValue: {minWidth: 40, textAlign: 'right'},
  fontBtn: {flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%'},
  fontBtnText: {flexShrink: 1},
  faceLink: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: radius.md,
    backgroundColor: colors.sand,
  },
  tail: {height: 12},
});
