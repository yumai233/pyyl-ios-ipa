import React, {useEffect, useState} from 'react';
import {StyleSheet, View, useWindowDimensions} from 'react-native';
import Animated, {FadeIn, FadeInUp} from 'react-native-reanimated';
import {colors, radius, space} from '../../../design/tokens';
import type {EditorDesign, LayerKind, WatchTarget} from '../../../domain/types';
import {PUBLISH_MODELS} from '../../../domain/publishModels';
import {normalizeTargetId} from '../../../engine/targetId';
import {CoverArt} from '../../../ui/CoverArt';
import {Text} from '../../../ui/Text';
import {Pressable} from '../../../ui/Pressable';
import {Icon} from '../../../ui/Icon';
import {Chip} from '../../../ui/Chip';
import {Button} from '../../../ui/Button';
import {Sheet} from '../../../ui/Sheet';
import {Slider} from '../../../ui/Slider';
import {launchImageLibrary} from 'react-native-image-picker';
import {photoDataUrl} from './photoData';
import type {Layer} from '../../../domain/types';
import {accountCall} from '../../../web/account/client';
import {bleSession} from '../../../ble/session';
import {WALLPAPER_COLORS, LAYER_COLORS, SINGLETON_KINDS, SPLIT_METRIC_KINDS, SIMPLE_DATE_DEFAULT_FONT_SIZE, targetById, splitMetricEntries} from '../wizard/createDesign';
import {DEFAULT_DATE_LANGUAGE} from '../../../../../src/watchfaces/editor/DateLanguageDefaults.mjs';

type ModelRow = {id: string; key: string; label: string; targetId: string; family: string};

const MODEL_FAMILIES = ['PACE', 'VERTIX', 'APEX', 'KIPRUN', 'NOMAD', '其它'];

function familyOf(label: string): string {
  const t = String(label || '').toUpperCase();
  for (const f of MODEL_FAMILIES) {
    if (f !== '其它' && t.startsWith(f)) return f;
  }
  return '其它';
}

let modelCache: ModelRow[] = [];

export function ModelStep({
  design,
  onChange,
}: {
  design: EditorDesign;
  onChange: (patch: Partial<EditorDesign>) => void;
}) {
  const {width} = useWindowDimensions();
  const gap = 8;
  /* 2026-12-23（站长）：一行固定两个机型。旧公式按屏幕宽度算出 180.5px 这类半像素宽度，
     Android Yoga 向上取整后两个 chip + gap 比容器多 1px，整列被迫折成一列。这里固定 2 列并向下取整。 */
  const columns = 2;
  const chipWidth = Math.floor((width - 24 - gap) / columns);
  const [models, setModels] = useState<ModelRow[]>(modelCache);

  useEffect(() => {
    let alive = true;
    if (modelCache.length) return;
    void accountCall('GET', '/api/editor/publish-models?for=editor', undefined, 15000)
      .then(res => {
        if (!alive) return;
        const raw = res.status === 200 && res.body?.ok === true && Array.isArray(res.body.models)
          ? (res.body.models as Record<string, unknown>[])
          : [];
        const rows = raw
          .map(m => {
            const id = String(m.id || m.code || m.name || '');
            /* 2026-12-14（站长）：选机型只显示机型名，不显示分辨率。 */
            const label = String(m.name || m.label || m.code || id)
              .replace(/[（(]?\s*\d{2,4}\s*[×xX*]\s*\d{2,4}\s*(?:px)?\s*[)）]?/g, '')
              .trim();
            return id ? {id, key: label, label, targetId: normalizeTargetId(id), family: familyOf(label)} : null;
          })
          .filter((x): x is ModelRow => Boolean(x));
        if (rows.length) {
          modelCache = rows;
          setModels(rows);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const list: ModelRow[] = models.length
    ? models
    : PUBLISH_MODELS.map(m => ({id: m.label, key: m.label, label: m.label, targetId: normalizeTargetId(m.targetId), family: familyOf(m.label)}));
  const groups = MODEL_FAMILIES.map(f => ({family: f, items: list.filter(m => m.family === f)})).filter(
    g => g.items.length,
  );
  const mip = Boolean(targetById(design.targetId)?.mip);
  const connectedTargetId = normalizeTargetId(bleSession.connected?.target?.id || '');
  /* FX-2698：界面选择按具体机型选项 key（唯一稳定标识）判断；targetId 只负责底层编译/资源复用。 */
  const savedOptionId = String(design.modelOptionId || '');
  const activeKey = savedOptionId && list.some(m => m.key === savedOptionId)
    ? savedOptionId
    : (list.find(m => m.targetId === normalizeTargetId(design.targetId))?.key || '');

  return (
    <View style={styles.step}>
      {mip ? (
        <View style={styles.mipNote}>
          <Icon name="info" size={16} color="warn" />
          <Text variant="caption" color="warn" style={styles.mipNoteText}>
            你当前选择的是 M 屏（MIP）。这台手表没有息屏显示，装到你的表上不会出现息屏；你仍然可以继续编辑息屏部分，内容会保存，方便以后上架到网页供 A 屏用户下载。
          </Text>
        </View>
      ) : null}
      {groups.map(group => (
        <View key={group.family} style={styles.modelGroup}>
          <Text variant="label" weight="600" color="muted2" style={styles.modelGroupTitle}>
            {group.family}
          </Text>
          <View style={styles.modelGrid}>
            {group.items.map(t => {
              const active = t.key === activeKey;
              const connectedOption = t.targetId === connectedTargetId;
              return (
                <Pressable
                  key={t.key}
                  onPress={() => onChange({targetId: t.targetId, modelOptionId: t.key})}
                  scaleTo={0.97}
                  accessibilityLabel={`${t.label}${connectedOption ? '（已连接的手表）' : ''}`}
                  accessibilityState={{selected: active}}
                  style={[styles.modelChip, {width: chipWidth}, active && styles.modelChipActive]}>
                  <View style={styles.modelChipRow}>
                    {connectedOption ? <View style={styles.connectedDot} /> : null}
                    <Text variant="caption" weight={active ? '700' : '600'} color={active ? 'accent' : 'text'} numberOfLines={1}>
                      {t.label}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
        </View>
      ))}
    </View>
  );
}

export function WallpaperStep({
  design,
  onChange,
}: {
  design: EditorDesign;
  onChange: (patch: Partial<EditorDesign>) => void;
}) {
  return (
    <View style={styles.step}>
      <Text variant="caption" color="muted" style={styles.note}>
        选两个颜色作为渐变底。照片上传需要系统相册权限与裁切，本期未接（UNKNOWN）。
      </Text>
      <View style={styles.swatches}>
        {WALLPAPER_COLORS.map(([a, b]) => {
          const active = design.palette[0] === a && design.palette[1] === b;
          return (
            <Pressable
              key={`${a}-${b}`}
              onPress={() => onChange({palette: [a, b]})}
              scaleTo={0.92}
              accessibilityLabel={`配色 ${a} 到 ${b}`}
              accessibilityState={{selected: active}}
              style={[styles.swatchWrap, active && styles.swatchActive]}>
              <View style={styles.swatch}>
                <View style={{flex: 1, backgroundColor: a}} />
                <View style={{flex: 1, backgroundColor: b}} />
              </View>
            </Pressable>
          );
        })}
      </View>
      {(() => {
        const grad =
          design.backgroundGradient ?? {
            enabled: false,
            from: design.palette[0],
            to: design.palette[1],
            angle: 45,
            type: 'linear' as const,
          };
        const setGrad = (patch: Partial<typeof grad>) =>
          onChange({backgroundGradient: {...grad, ...patch}});
        const colorDots = (value: string, pick: (c: string) => void) => (
          <View style={styles.gradColors}>
            {LAYER_COLORS.map(c => (
              <Pressable
                key={c}
                onPress={() => pick(c)}
                scaleTo={0.9}
                accessibilityLabel={`背景颜色 ${c}`}
                style={[styles.gradColorWrap, value === c && styles.gradColorOn]}>
                <View style={[styles.gradColor, {backgroundColor: c}]} />
              </Pressable>
            ))}
          </View>
        );
        return (
          <>
            <View style={styles.gradHead}>
              <Text variant="caption" weight="600">
                背景
              </Text>
              {(
                [
                  [false, '纯色'],
                  [true, '渐变'],
                ] as const
              ).map(([on, label]) => (
                <Pressable
                  key={label}
                  onPress={() => setGrad({enabled: on})}
                  scaleTo={0.94}
                  style={[styles.gradChip, grad.enabled === on && styles.gradChipOn]}>
                  <Text variant="label" weight="600" color={grad.enabled === on ? 'accent' : 'muted'}>
                    {label}
                  </Text>
                </Pressable>
              ))}
            </View>
            {grad.enabled ? (
              <>
                <View style={styles.gradRow}>
                  <Text variant="caption" style={styles.gradLabel}>
                    起始
                  </Text>
                  {colorDots(grad.from, c => setGrad({from: c}))}
                </View>
                <View style={styles.gradRow}>
                  <Text variant="caption" style={styles.gradLabel}>
                    结束
                  </Text>
                  {colorDots(grad.to, c => setGrad({to: c}))}
                </View>
                <View style={styles.gradHead}>
                  {(
                    [
                      ['linear', '线性'],
                      ['radial', '中心'],
                      ['mirror', '对称'],
                    ] as const
                  ).map(([v, label]) => (
                    <Pressable
                      key={v}
                      onPress={() => setGrad({type: v})}
                      scaleTo={0.94}
                      style={[styles.gradChip, grad.type === v && styles.gradChipOn]}>
                      <Text variant="label" weight="600" color={grad.type === v ? 'accent' : 'muted'}>
                        {label}
                      </Text>
                    </Pressable>
                  ))}
                </View>
                <View style={styles.photoRow}>
                  <Text variant="caption" style={styles.photoLabel}>
                    角度
                  </Text>
                  <View style={styles.photoSlider}>
                    <Slider
                      value={grad.angle}
                      min={0}
                      max={360}
                      step={1}
                      onCommit={v => setGrad({angle: v})}
                      accessibilityLabel="渐变角度"
                    />
                  </View>
                  <Text variant="label" color="muted2" style={styles.photoValue}>
                    {Math.round(grad.angle)}°
                  </Text>
                </View>
                <View style={styles.gradPresets}>
                  {(
                    [
                      ['上下', 90],
                      ['左右', 0],
                      ['对角', 45],
                      ['反向', 135],
                    ] as const
                  ).map(([label, angle]) => (
                    <Pressable
                      key={label}
                      onPress={() => setGrad({angle, type: 'linear'})}
                      scaleTo={0.94}
                      style={styles.gradChip}>
                      <Text variant="label" color="muted">
                        {label}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </>
            ) : null}
          </>
        );
      })()}

      <View style={styles.uploadRow}>
        <Button
          label={design.backgroundImage ? '更换照片' : '上传照片'}
          variant="secondary"
          size="small"
          onPress={() => {
            launchImageLibrary(
              {mediaType: 'photo', maxWidth: 800, maxHeight: 800, includeBase64: true, quality: 0.9},
              res => {
                void photoDataUrl(res.assets?.[0]).then(data => {
                  if (data) onChange({backgroundImage: data, backgroundOverscan: true});
                });
              },
            );
          }}
        />
        {design.backgroundImage ? (
          <Button
            label="去掉照片"
            variant="ghost"
            size="small"
            onPress={() => onChange({backgroundImage: undefined})}
          />
        ) : null}
      </View>
      {design.backgroundImage ? (
        <>
          <View style={styles.photoRow}>
            <Text variant="caption" style={styles.photoLabel}>
              缩放
            </Text>
            <View style={styles.photoSlider}>
              <Slider
                value={design.backgroundZoom ?? 1}
                min={0.1}
                max={10}
                step={0.01}
                onCommit={v => onChange({backgroundZoom: v})}
                accessibilityLabel="壁纸缩放"
              />
            </View>
            <Text variant="label" color="muted2" style={styles.photoValue}>
              {Math.round((design.backgroundZoom ?? 1) * 100)}%
            </Text>
          </View>
          <View style={styles.photoRow}>
            <Text variant="caption" style={styles.photoLabel}>
              左右
            </Text>
            <View style={styles.photoSlider}>
              <Slider
                value={design.backgroundX ?? 0}
                min={-0.3}
                max={0.3}
                step={0.01}
                onCommit={v => onChange({backgroundX: v})}
                accessibilityLabel="壁纸左右位置"
              />
            </View>
            <Text variant="label" color="muted2" style={styles.photoValue}>
              {Math.round((design.backgroundX ?? 0) * 100)}
            </Text>
          </View>
          <View style={styles.photoRow}>
            <Text variant="caption" style={styles.photoLabel}>
              上下
            </Text>
            <View style={styles.photoSlider}>
              <Slider
                value={design.backgroundY ?? 0}
                min={-0.3}
                max={0.3}
                step={0.01}
                onCommit={v => onChange({backgroundY: v})}
                accessibilityLabel="壁纸上下位置"
              />
            </View>
            <Text variant="label" color="muted2" style={styles.photoValue}>
              {Math.round((design.backgroundY ?? 0) * 100)}
            </Text>
          </View>
          <Button
            label="复位照片"
            variant="ghost"
            size="small"
            onPress={() => onChange({backgroundZoom: 1, backgroundX: 0, backgroundY: 0})}
          />
        </>
      ) : null}
    </View>
  );
}

export function ElementsStep({
  design,
  selectedId,
  onAdd,
  onAddMany,
  onSelect,
  onDelete,
  onPatch,
  onConvertDate,
  onRestoreLegacyDate,
  onFollowLight,
}: {
  design: EditorDesign;
  selectedId?: string | null;
  onAdd: (kind: LayerKind, extra?: Partial<Layer>) => Layer;
  /** 2026-12-14：一次加多块（时/分/冒号必须同一笔提交，否则后一次会覆盖前一次）。 */
  onAddMany?: (entries: {kind: LayerKind; extra?: Partial<Layer>}[]) => void;
  onSelect: (id: string) => void;
  onDelete?: (id: string) => void;
  onPatch?: (id: string, patch: Partial<Layer>) => void;
  /** FX-2713：旧稿「12月18日 周二」一键改成「12/22 周二」（移除锁定「日」层，月改数字）。 */
  onConvertDate?: () => void;
  /** FX-2721：用迁移前保留的原稿备份恢复旧日期写法。 */
  onRestoreLegacyDate?: () => void;
  /** FX-2714：第 6 步一键把亮屏元素迁移/铺到息屏。 */
  onFollowLight?: () => void;
}) {
  /* 与网页 `.fw-chips` 同一套：小方块、图标 + 单行标题 + 单行提示，
     最小 132pt 自动分列（手机上两列），不再是整行长条。 */
  const {width} = useWindowDimensions();
  const gap = 8;
  const available = width - 24;
  const columns = Math.max(2, Math.floor((available + gap) / (132 + gap)));
  const chipWidth = (available - gap * (columns - 1)) / columns;
  const [formatKind, setFormatKind] = useState<'time' | 'date' | null>(null);
  const current = design.layers.find(l => l.id === selectedId) ?? null;

  const kinds: {kind: LayerKind; label: string; hint: string; icon: 'clock' | 'dial' | 'heart' | 'battery' | 'text' | 'shape' | 'image' | 'layers' | 'sliders'}[] = [
    /* 控件槽的 slotMetrics / slotPreview / slotShowIcon 默认值在 makeLayer('slot')。 */
    {kind: 'time', label: '时间', hint: '时 / 分', icon: 'clock'},
    {kind: 'date', label: '日期', hint: '日期 / 星期', icon: 'dial'},
    {kind: 'steps', label: '步数', hint: '实时', icon: 'dial'},
    {kind: 'heart', label: '心率', hint: '实时', icon: 'heart'},
    {kind: 'battery', label: '电量', hint: '百分比', icon: 'battery'},
    {kind: 'slot', label: '控件槽', hint: '可切换', icon: 'sliders'},
    {kind: 'text', label: '文字', hint: '一句话', icon: 'text'},
    {kind: 'shape', label: '形状', hint: '方块 / 圆形', icon: 'shape'},
    {kind: 'bgImage', label: '后景图', hint: '衬于时间之下', icon: 'image'},
    {kind: 'image', label: '前景图', hint: '衬于时间上方', icon: 'layers'},
  ];

  const addWithImage = (kind: LayerKind, extra?: Partial<Layer>) => {
    const layer = onAdd(kind, extra);
    if ((kind === 'image' || kind === 'bgImage') && onPatch) {
      launchImageLibrary(
        {mediaType: 'photo', maxWidth: 800, maxHeight: 800, includeBase64: true, quality: 0.9},
        res => {
          void photoDataUrl(res.assets?.[0]).then(data => {
            if (!data) {
              onDelete?.(layer.id);
              return;
            }
            onPatch(layer.id, {
              imageData: data,
              imageId: `img-${Date.now()}`,
              imageLayer: kind === 'bgImage' ? 'background' : 'foreground',
            });
          });
        },
      );
    }
  };

  const tap = (kind: LayerKind) => {
    /* FX-2714：同 kind 可能同时有隐藏源覆盖层 / 数据层 / 图标层（控件槽尤其常见）。
       以前直接 find 取第一块，可能选中 visible:false 的隐藏层，导致「点了没反应、删不掉」。
       这里优先取可见的那块；拆分指标再优先数据层，图标层由下方部件行单独点选。 */
    const findSelectable = (predicate: (l: Layer) => boolean) =>
      design.layers.find(l => predicate(l) && l.visible !== false)
      || design.layers.find(predicate);
    const slotLayer = findSelectable(l => l.kind === 'slot' && l.iconOnly !== true)
      || findSelectable(l => l.kind === 'slot');
    const existing = kind === 'slot'
      ? slotLayer
      : findSelectable(l => l.kind === kind);
    /* 时间在 App 里永远是拆分图层：hours / minutes / seconds / 冒号。
       已经放过任意一块，就视为「时间已添加」——点它直接选中，不再打开格式窗口。 */
    const timeLayer = findSelectable(l => l.kind === 'hours' || l.kind === 'minutes' || l.kind === 'time');
    /* FX-2672：日期默认拆成月/斜杠/日/星期独立图层；只要有一块就算已添加。 */
    const dateLayer = findSelectable(l => l.kind === 'date' || l.kind === 'weekday');
    const once = kind === 'time' || kind === 'date' || kind === 'steps' || kind === 'calories' || kind === 'heart' || kind === 'battery' || kind === 'slot' || kind === 'progress';
    if (kind === 'time' && timeLayer) {
      onSelect(timeLayer.id);
      return;
    }
    if (kind === 'date' && dateLayer) {
      onSelect(dateLayer.id);
      return;
    }
    if (once && kind !== 'date' && existing) {
      onSelect(existing.id);
      return;
    }
    if (kind === 'time' || kind === 'date') {
      setFormatKind(kind);
      return;
    }
    /* FX-2672：指标默认拆成「数据层 + 独立图标层」两个独立个体（先按 Link 4px 间距摆一起）。 */
    if (SPLIT_METRIC_KINDS.includes(kind) && onAddMany) {
      onAddMany(splitMetricEntries(kind));
      return;
    }
    addWithImage(kind);
  };

  /* 2026-12-14（站长）：不再有「整段时间」和「分开调」两种模式 —— 任何格式都直接放
     时 / 分（/ 秒）/ 冒号 独立图层，永远可以分别选中、分别调。 */
  const colon = (x: number) => ({kind: 'text' as LayerKind, extra: {x, y: 0.44, text: ':', name: '冒号', fontSize: 44, textLocked: true}});
  type FormatOption = {
    label: string;
    sample?: string;
    suffix?: string;
    note?: string;
    parts: {kind: LayerKind; extra?: Partial<Layer>}[];
  };
  /* FX-2695：24 / 12 小时各自带真实预览卡片（而不是只有一行文字）。
     12 小时把 timeFormat='12' 与 AM/PM 标记写进时间层：预览引擎按 12 小时取模并显示上下/下午，
     编译走固件原生 am_icon / pm_icon；固件的小时制式仍跟随手表系统设置。 */
  const timeOptions: FormatOption[] = [
    {
      label: '24 小时 · 时:分',
      sample: '21:08',
      note: '24 小时制',
      parts: [
        {kind: 'hours', extra: {x: 0.36, y: 0.44, timeFormat: '24'}},
        colon(0.5),
        {kind: 'minutes', extra: {x: 0.64, y: 0.44, timeFormat: '24'}},
      ],
    },
    {
      label: '24 小时 · 时 分',
      sample: '21 08',
      note: '24 小时制 · 不带冒号',
      parts: [
        {kind: 'hours', extra: {x: 0.4, y: 0.44, timeFormat: '24'}},
        {kind: 'minutes', extra: {x: 0.6, y: 0.44, timeFormat: '24'}},
      ],
    },
    {
      label: '12 小时 · 时:分',
      sample: '9:08',
      suffix: 'PM',
      note: '12 小时制 · 显示上午 / 下午',
      parts: [
        {kind: 'hours', extra: {x: 0.38, y: 0.44, timeFormat: '12'}},
        colon(0.5),
        {kind: 'minutes', extra: {x: 0.62, y: 0.44, timeFormat: '12', showAmPmIcon: true}},
      ],
    },
    {
      label: '带秒 · 时:分:秒',
      sample: '21:08:36',
      note: '24 小时制 · 带秒',
      parts: [
        {kind: 'hours', extra: {x: 0.32, y: 0.44, timeFormat: '24'}},
        colon(0.44),
        {kind: 'minutes', extra: {x: 0.54, y: 0.44, timeFormat: '24'}},
        colon(0.64),
        {kind: 'seconds', extra: {x: 0.74, y: 0.44, timeFormat: '24'}},
      ],
    },
  ];
  /* FX-2713（站长：12/22 周二 就好，别把「日」拆成锁定文本）：
     · 默认/主日期预设 = 数字月 + 斜杠 + 数字日 + 星期（12/22 周二）；
     · 月份默认 digits（12），不再默认 labels；「12月」只在用户主动选择时使用（月份帧序已修）；
     · 不再生成锁定「日」文本层；旧稿旧预设仍在，由下方一键按钮安全转换。 */
  const dateMonth = {kind: 'date' as LayerKind, extra: {x: 0.34, y: 0.44, datePart: 'month', monthFormat: 'digits', showWeekday: false, dateLanguage: DEFAULT_DATE_LANGUAGE, fontSize: SIMPLE_DATE_DEFAULT_FONT_SIZE}};
  const dateMonthLabel = {...dateMonth, extra: {...dateMonth.extra, x: 0.5, monthFormat: 'labels'}};
  const dateDay = {kind: 'date' as LayerKind, extra: {x: 0.57, y: 0.44, datePart: 'day', showWeekday: false, dateLanguage: DEFAULT_DATE_LANGUAGE, fontSize: SIMPLE_DATE_DEFAULT_FONT_SIZE}};
  const dateSlash = {kind: 'text' as LayerKind, extra: {x: 0.455, y: 0.44, text: '/', name: '斜杠', fontSize: SIMPLE_DATE_DEFAULT_FONT_SIZE, textLocked: true}};
  const dateWeek = {kind: 'weekday' as LayerKind, extra: {x: 0.5, y: 0.44, datePart: 'weekday', dateFormat: 'weekday', dateLabelStyle: 'upper', showWeekday: true, dateLanguage: DEFAULT_DATE_LANGUAGE, fontSize: SIMPLE_DATE_DEFAULT_FONT_SIZE}};
  const dateWeekFull = {kind: 'weekday' as LayerKind, extra: {x: 0.5, y: 0.44, datePart: 'weekday', dateFormat: 'weekday', dateLabelStyle: 'full', showWeekday: true, dateLanguage: DEFAULT_DATE_LANGUAGE, fontSize: SIMPLE_DATE_DEFAULT_FONT_SIZE}};
  const dateWeekInline = {...dateWeek, extra: {...dateWeek.extra, x: 0.76}};
  const dateOptions: FormatOption[] = [
    {label: '12/22 周二', parts: [dateMonth, dateSlash, dateDay, dateWeekInline]},
    {label: '12/22', parts: [dateMonth, dateSlash, dateDay]},
    {label: '周二', parts: [dateWeek]},
    {label: '星期二', parts: [dateWeekFull]},
    {label: '12月', parts: [dateMonthLabel]},
  ];
  const hasLegacyDatePreset = design.layers.some(l =>
    (l.kind === 'date' && l.datePart === 'month' && l.monthFormat === 'labels')
    || (l.kind === 'text' && l.textLocked && String(l.text || '').trim() === '日'));

  return (
    <View style={styles.step}>
      {onFollowLight ? (
        <Button
          label="将亮屏元素迁移至息屏"
          variant="secondary"
          full
          onPress={onFollowLight}
          style={styles.imageBtn}
        />
      ) : null}
      {!design.layers.length ? (
        <Text variant="caption" color="muted2" style={styles.note}>
          还没有元素，点下面的卡片加一个。
        </Text>
      ) : null}
      {current ? (
        <View style={styles.currentRow}>
          <Text variant="caption" color="muted2" numberOfLines={1} style={styles.currentName}>
            正在改：{current.name}
          </Text>
        </View>
      ) : null}
      {hasLegacyDatePreset && onConvertDate ? (
        <Button
          label="把日期改成 12/22 周二"
          onPress={onConvertDate}
          full
          style={styles.imageBtn}
        />
      ) : null}
      {design.legacyDateBackup && onRestoreLegacyDate ? (
        <Button
          label="恢复旧日期写法"
          variant="secondary"
          onPress={onRestoreLegacyDate}
          full
          style={styles.imageBtn}
        />
      ) : null}

      <View style={styles.chipGrid}>
        {kinds.map(k => {
          const existing = design.layers.find(l => l.kind === k.kind);
          const timePlaced = design.layers.some(l => l.kind === 'hours' || l.kind === 'minutes' || l.kind === 'time');
          const datePlaced = design.layers.some(l => l.kind === 'date' || l.kind === 'weekday');
          const exists =
            (k.kind === 'time' ? timePlaced : k.kind === 'date' ? datePlaced : Boolean(existing)) &&
            k.kind !== 'image' && k.kind !== 'bgImage' && k.kind !== 'text' && k.kind !== 'shape';
          return (
            <Pressable
              key={k.kind}
              onPress={() => tap(k.kind)}
              scaleTo={0.97}
              accessibilityLabel={exists ? `${k.label}，已添加` : `添加${k.label}`}
              style={[styles.chip, {width: chipWidth}, exists && styles.chipOn]}>
              <View style={styles.chipMain}>
                <View style={[styles.chipIcon, exists && styles.chipIconOn]}>
                  <Icon name={k.icon} size={14} color={exists ? 'onAccent' : 'accent'} />
                </View>
                <Text
                  variant="caption"
                  weight="600"
                  numberOfLines={1}
                  style={[styles.chipLabel, exists && styles.chipLabelOn]}>
                  {k.label}
                </Text>
              </View>
              <Text variant="label" color={exists ? 'text' : 'muted2'} numberOfLines={1} style={styles.chipHint}>
                {exists ? '已添加' : k.hint}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {/* FX-2714：控件槽拆成「数据层 + 独立图标层」，画布上隐藏的图标层/同 kind 多层时
          也要能明确点选（选中后第 7 步样式和删除按钮才会跟着走）。 */}
      {design.layers.some(l => l.kind === 'slot') ? (
        <View style={styles.slotParts}>
          <Text variant="label" color="muted2">控件槽部件（点选要改/要删的那一块）</Text>
          <View style={styles.chips}>
            {design.layers.filter(l => l.kind === 'slot').map(layer => {
              const on = selectedId === layer.id;
              const hidden = layer.visible === false;
              return (
                <Pressable
                  key={`slot-part-${layer.id}`}
                  onPress={() => onSelect(layer.id)}
                  accessibilityRole="button"
                  accessibilityLabel={layer.iconOnly ? '选中控件槽图标' : '选中控件槽'}
                  accessibilityState={{selected: on}}
                  style={[styles.chip, on && styles.chipOn]}>
                  <Text variant="caption" weight="700" color={on ? 'accent' : 'text'}>
                    {layer.iconOnly ? '控件槽图标' : '控件槽'}{hidden ? '（隐藏）' : ''}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}

      {current && (current.kind === 'image' || current.kind === 'bgImage') ? (
        <Button
          label={current.imageData ? '换一张图片' : '选一张图片'}
          onPress={() => {
            if (!onPatch) return;
            launchImageLibrary(
              {mediaType: 'photo', maxWidth: 800, maxHeight: 800, includeBase64: true, quality: 0.9},
              res => {
                void photoDataUrl(res.assets?.[0]).then(data => {
                  if (!data) return;
                  onPatch(current.id, {
                    imageData: data,
                    imageId: `img-${Date.now()}`,
                  });
                });
              },
            );
          }}
          full
          style={styles.imageBtn}
        />
      ) : null}

      <Sheet visible={formatKind !== null} onClose={() => setFormatKind(null)} heightRatio={0.6}>
        <View style={styles.formatSheet}>
          <Text variant="headline" weight="700">
            {formatKind === 'time' ? '时间怎么显示？' : '日期怎么显示？'}
          </Text>
          <Text variant="caption" color="muted2" style={styles.formatHint}>
            选一个，之后还能在样式里改。
          </Text>
          {(formatKind === 'time' ? timeOptions : dateOptions).map(opt => (
            <Pressable
              key={opt.label}
              onPress={() => {
                setFormatKind(null);
                onAddMany?.(opt.parts);
              }}
              scaleTo={0.98}
              accessibilityLabel={opt.label}
              style={styles.formatRow}>
              {opt.sample ? (
                <View style={styles.formatPreview} accessibilityLabel={`预览：${opt.sample}${opt.suffix ? ` ${opt.suffix}` : ''}`}>
                  <View style={styles.formatPreviewRing}>
                    <Text style={styles.formatPreviewText} numberOfLines={1} allowFontScaling={false}>
                      {opt.sample}
                    </Text>
                    {opt.suffix ? (
                      <Text style={styles.formatPreviewSuffix} numberOfLines={1} allowFontScaling={false}>
                        {opt.suffix}
                      </Text>
                    ) : null}
                  </View>
                </View>
              ) : null}
              <View style={styles.formatMeta}>
                <Text variant="secondary" weight="600" numberOfLines={1}>
                  {opt.label}
                </Text>
                {opt.note ? (
                  <Text variant="label" color="muted2" numberOfLines={1}>
                    {opt.note}
                  </Text>
                ) : null}
              </View>
              <Icon name="chevronRight" size={16} color="muted2" />
            </Pressable>
          ))}
          <Button label="取消" variant="ghost" full onPress={() => setFormatKind(null)} style={styles.formatCancel} />
        </View>
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  step: {paddingHorizontal: 12, paddingTop: 10},
  mipNote: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    padding: 12,
    marginBottom: space.l,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line2,
    backgroundColor: colors.sand,
  },
  mipNoteText: {flex: 1, lineHeight: 18},
  modelGroup: {marginBottom: space.l},
  modelGroupTitle: {marginBottom: space.s},
  modelGrid: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  modelChip: {
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.line2,
    backgroundColor: colors.panel2,
    justifyContent: 'center',
  },
  modelChipActive: {borderColor: colors.accent, backgroundColor: colors.accentSoft},
  modelChipRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5},
  connectedDot: {width: 6, height: 6, borderRadius: 3, backgroundColor: colors.ok},
  note: {marginTop: space.l, marginBottom: space.m},
  swatches: {flexDirection: 'row', flexWrap: 'wrap', gap: space.m, marginBottom: space.l},
  swatchWrap: {padding: 3, borderRadius: radius.pill, borderWidth: 2, borderColor: 'transparent'},
  swatchActive: {borderColor: colors.accent},
  swatch: {width: 52, height: 52, borderRadius: 26, overflow: 'hidden', flexDirection: 'row'},
  uploadRow: {flexDirection: 'row', gap: space.s, marginBottom: space.l},
  gradHead: {flexDirection: 'row', alignItems: 'center', gap: space.s, marginBottom: space.s, flexWrap: 'wrap'},
  gradRow: {flexDirection: 'row', alignItems: 'flex-start', marginBottom: space.s},
  gradLabel: {width: 36, marginTop: 6},
  gradChip: {
    paddingHorizontal: space.m,
    paddingVertical: 6,
    borderRadius: radius.sm,
    backgroundColor: colors.panel2,
  },
  gradChipOn: {backgroundColor: colors.panel3, borderWidth: 1, borderColor: colors.accent},
  gradColors: {flex: 1, flexDirection: 'row', flexWrap: 'wrap', gap: space.s},
  gradColorWrap: {padding: 2, borderRadius: radius.pill, borderWidth: 2, borderColor: 'transparent'},
  gradColorOn: {borderColor: colors.accent},
  gradColor: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line2,
  },
  gradPresets: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s, marginBottom: space.m},
  photoRow: {flexDirection: 'row', alignItems: 'center', marginBottom: space.s},
  photoLabel: {width: 36},
  photoSlider: {flex: 1, marginHorizontal: space.s},
  photoValue: {width: 40, textAlign: 'right'},
  slotParts: {marginTop: 10, marginBottom: 4, gap: 6},
  chips: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  chipGrid: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.line2,
    backgroundColor: colors.panel2,
  },
  chipOn: {borderColor: colors.accent, backgroundColor: colors.accentSoft},
  chipMain: {flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0},
  chipIcon: {
    width: 28,
    height: 28,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentSoft,
  },
  chipIconOn: {backgroundColor: colors.accent},
  chipLabel: {flex: 1, minWidth: 0},
  chipLabelOn: {color: colors.accent},
  chipHint: {marginTop: 4},
  currentRow: {flexDirection: 'row', alignItems: 'center', marginBottom: space.s},
  currentName: {flex: 1, minWidth: 0},
  currentDel: {paddingHorizontal: space.s, paddingVertical: 4},
  imageBtn: {marginTop: space.m},
  formatSheet: {paddingHorizontal: space.xl, paddingTop: space.l, paddingBottom: space.xl},
  formatHint: {marginTop: 4, marginBottom: space.m},
  formatRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: space.s,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
    gap: space.s,
  },
  formatPreview: {width: 58, alignItems: 'center', justifyContent: 'center'},
  formatPreviewRing: {
    width: 54,
    height: 54,
    borderRadius: 27,
    backgroundColor: '#111111',
    borderWidth: 1,
    borderColor: colors.line2,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    paddingHorizontal: 3,
  },
  formatPreviewText: {color: '#FFFFFF', fontSize: 13, fontWeight: '700', letterSpacing: -0.2},
  formatPreviewSuffix: {color: colors.accent, fontSize: 9, fontWeight: '800', marginLeft: 1},
  formatMeta: {flex: 1, minWidth: 0, gap: 2},
  formatCancel: {marginTop: space.m},
  addBar: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s, marginBottom: space.l},
  addChip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.m,
    paddingVertical: space.s,
    borderRadius: radius.pill,
    backgroundColor: colors.panel2,
  },
  addChipDisabled: {opacity: 0.6},
  addLabel: {marginLeft: space.xs},
  onlyOne: {marginLeft: space.xs},
  layerList: {borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line},
  layerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: space.m,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  layerName: {flex: 1, marginLeft: space.s},
});
