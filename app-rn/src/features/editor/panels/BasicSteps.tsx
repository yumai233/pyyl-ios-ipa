import React, {useEffect, useState} from 'react';
import {StyleSheet, View, useWindowDimensions} from 'react-native';
import Animated, {FadeIn, FadeInUp} from 'react-native-reanimated';
import {colors, radius, space} from '../../../design/tokens';
import type {EditorDesign, LayerKind, WatchTarget} from '../../../domain/types';
import {WATCH_TARGETS} from '../../../domain/fixtures';
import {CoverArt} from '../../../ui/CoverArt';
import {Text} from '../../../ui/Text';
import {Pressable} from '../../../ui/Pressable';
import {Icon} from '../../../ui/Icon';
import {Chip} from '../../../ui/Chip';
import {Button} from '../../../ui/Button';
import {Sheet} from '../../../ui/Sheet';
import {Slider} from '../../../ui/Slider';
import {launchImageLibrary} from 'react-native-image-picker';
import type {Layer} from '../../../domain/types';
import {accountCall} from '../../../web/account/client';
import {WALLPAPER_COLORS, LAYER_COLORS, SINGLETON_KINDS, targetById} from '../wizard/createDesign';

type ModelRow = {id: string; label: string; family: string};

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
  const itemWidth = (width - space.screenPadding * 2 - space.l * 2) / 3;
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
            const label = String(m.name || m.label || m.code || id);
            return id ? {id, label, family: familyOf(label)} : null;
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
    : WATCH_TARGETS.map(t => ({id: t.id, label: t.label, family: familyOf(t.label)}));
  const groups = MODEL_FAMILIES.map(f => ({family: f, items: list.filter(m => m.family === f)})).filter(
    g => g.items.length,
  );

  return (
    <View style={styles.step}>
      {groups.map(group => (
        <View key={group.family} style={styles.modelGroup}>
          <Text variant="label" weight="600" color="muted2" style={styles.modelGroupTitle}>
            {group.family}
          </Text>
          <View style={styles.grid}>
            {group.items.map((t, i) => {
              const active = design.targetId === t.id;
              return (
                <Animated.View key={t.id} entering={FadeInUp.delay(i * 25).duration(180)} style={{width: itemWidth}}>
                  <Pressable
                    onPress={() => onChange({targetId: t.id})}
                    scaleTo={0.96}
                    accessibilityLabel={t.label}
                    accessibilityState={{selected: active}}
                    style={[styles.modelCard, active && styles.modelCardActive]}>
                    <CoverArt palette={design.palette} seed={t.id} size={itemWidth - 24} />
                    <Text variant="caption" weight="600" align="center" style={styles.modelName} numberOfLines={1}>
                      {t.label}
                    </Text>
                    {active ? (
                      <Animated.View entering={FadeIn.duration(120)} style={styles.check}>
                        <Icon name="check" size={12} color="onAccent" strokeWidth={2.4} />
                      </Animated.View>
                    ) : null}
                  </Pressable>
                </Animated.View>
              );
            })}
          </View>
        </View>
      ))}
      {targetById(design.targetId).mip ? (
        <Text variant="caption" color="muted2" style={styles.note}>
          这台没有息屏，后面会跳过息屏两步。
        </Text>
      ) : null}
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
                const asset = res.assets?.[0];
                if (!asset?.base64) return;
                onChange({backgroundImage: `data:${asset.type || 'image/jpeg'};base64,${asset.base64}`});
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
                min={1}
                max={2.25}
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
  onSelect,
  onDelete,
  onPatch,
}: {
  design: EditorDesign;
  selectedId?: string | null;
  onAdd: (kind: LayerKind, extra?: Partial<Layer>) => Layer;
  onSelect: (id: string) => void;
  onDelete?: (id: string) => void;
  onPatch?: (id: string, patch: Partial<Layer>) => void;
}) {
  /* 与网页 `.fw-chips` 同一套：小方块、图标 + 单行标题 + 单行提示，
     最小 132pt 自动分列（手机上两列），不再是整行长条。 */
  const {width} = useWindowDimensions();
  const gap = 8;
  const available = width - space.screenPadding * 2;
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
          const asset = res.assets?.[0];
          if (!asset?.base64) {
            onDelete?.(layer.id);
            return;
          }
          onPatch(layer.id, {
            imageData: `data:${asset.type || 'image/jpeg'};base64,${asset.base64}`,
            imageId: `img-${Date.now()}`,
            imageLayer: kind === 'bgImage' ? 'background' : 'foreground',
          });
        },
      );
    }
  };

  const tap = (kind: LayerKind) => {
    const existing = design.layers.find(l => l.kind === kind);
    const once = kind === 'time' || kind === 'date' || kind === 'steps' || kind === 'heart' || kind === 'battery' || kind === 'slot';
    if (once && existing) {
      onSelect(existing.id);
      return;
    }
    if (kind === 'time' || kind === 'date') {
      setFormatKind(kind);
      return;
    }
    addWithImage(kind);
  };

  const timeOptions: {label: string; extra: Partial<Layer>}[] = [
    {label: '24 小时 · 时:分', extra: {timeFormat: '24', timeGrouped: true, showSeconds: false}},
    {label: '24 小时 · 时 分', extra: {timeFormat: '24', timeGrouped: false, showSeconds: false}},
    {label: '12 小时 · 时:分', extra: {timeFormat: '12', timeGrouped: true, showSeconds: false}},
    {label: '带秒 · 时:分:秒', extra: {timeFormat: '24', timeGrouped: true, showSeconds: true}},
  ];
  const dateOptions: {label: string; extra: Partial<Layer>}[] = [
    {label: '12月07日', extra: {dateFormat: 'MM月DD日', showWeekday: false}},
    {label: '12/07', extra: {dateFormat: 'MM/DD', showWeekday: false}},
    {label: '周日', extra: {dateFormat: 'weekday', showWeekday: true}},
    {label: '12月07日 周日', extra: {dateFormat: 'MM月DD日', showWeekday: true}},
  ];

  return (
    <View style={styles.step}>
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
          {onDelete ? (
            <Pressable onPress={() => onDelete(current.id)} scaleTo={0.94} style={styles.currentDel}>
              <Text variant="label" color="err">
                删掉
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      <View style={styles.chipGrid}>
        {kinds.map(k => {
          const existing = design.layers.find(l => l.kind === k.kind);
          const exists = Boolean(existing) && k.kind !== 'image' && k.kind !== 'bgImage' && k.kind !== 'text' && k.kind !== 'shape';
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

      {current && (current.kind === 'image' || current.kind === 'bgImage') ? (
        <Button
          label={current.imageData ? '换一张图片' : '选一张图片'}
          onPress={() => {
            if (!onPatch) return;
            launchImageLibrary(
              {mediaType: 'photo', maxWidth: 800, maxHeight: 800, includeBase64: true, quality: 0.9},
              res => {
                const asset = res.assets?.[0];
                if (!asset?.base64) return;
                onPatch(current.id, {
                  imageData: `data:${asset.type || 'image/jpeg'};base64,${asset.base64}`,
                  imageId: `img-${Date.now()}`,
                });
              },
            );
          }}
          full
          style={styles.imageBtn}
        />
      ) : null}

      <Sheet visible={formatKind !== null} onClose={() => setFormatKind(null)} heightRatio={0.5}>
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
                const kind = formatKind === 'time' ? 'time' : 'date';
                setFormatKind(null);
                addWithImage(kind, opt.extra);
              }}
              scaleTo={0.98}
              style={styles.formatRow}>
              <Text variant="secondary" weight="600">
                {opt.label}
              </Text>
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
  step: {paddingHorizontal: space.screenPadding, paddingTop: space.l},
  modelGroup: {marginBottom: space.l},
  modelGroupTitle: {marginBottom: space.s},
  grid: {flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: space.l},
  modelCard: {
    alignItems: 'center',
    padding: space.s,
    borderRadius: radius.lg,
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.line,
  },
  modelCardActive: {borderColor: colors.accent, borderWidth: 1.5},
  modelName: {marginTop: space.s, marginBottom: 2},
  check: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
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
    paddingVertical: space.m,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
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
