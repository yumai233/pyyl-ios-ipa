import React, {useEffect, useRef, useState} from 'react';
import {StyleSheet, Switch, TextInput, View} from 'react-native';
import {colors, radius, space} from '../../../design/tokens';
import type {Layer} from '../../../domain/types';
import {Text} from '../../../ui/Text';
import {Pressable} from '../../../ui/Pressable';
import {Icon} from '../../../ui/Icon';
import {IconPickerSheet, type IconPickChoice} from '../../../components/IconPickerSheet';
import {Slider} from '../../../ui/Slider';
import {Button} from '../../../ui/Button';
import {launchImageLibrary} from 'react-native-image-picker';
import {ColorField} from './ColorField';
import {photoDataUrl} from './photoData';
import {componentOfLayer} from '../../../editor-core/designFromEditor.mjs';
import {officialKindFor} from '../../../../../src/watchfaces/editor/DesignFontExport.mjs';
import {getIconPaint} from '../../../../../src/watchfaces/editor/FaceIconCatalog.mjs';
import {renderIconPng} from '../../../engine/bridge';
import {pauseEngineBackground, resumeEngineBackground} from '../../../engine/host/client';
import {decodeBase64, encodeBase64} from '../../../data/local/base64';
import {DATE_LANGUAGE_OPTIONS, DEFAULT_DATE_LANGUAGE} from '../../../../../src/watchfaces/editor/DateLanguageDefaults.mjs';

type Props = {
  layer: Layer | null;
  /** 拖动时实时改、不写历史。 */
  onLive: (patch: Partial<Layer>) => void;
  /** 松手 / 点击时提交一次。 */
  onCommit: (patch: Partial<Layer>) => void;
  aod?: boolean;
  onOpenFonts?: (kind: 'official' | 'open' | 'upload') => void;
  onDelete?: () => void;
  /** 一键修复：越界 / 重叠 / 重复时间。 */
  onFixLayout?: () => void;
  /** 官方图标按目标机型屏取帧。 */
  screen?: number;
  /** FX-2658：画布右下角「下一页」切到的指标（只影响面板显示与图标选择，不改设计稿）。 */
  slotPreviewOverride?: string;
  /** FX-2672：控件槽的独立图标层当前是否显示（「显示图标」开关回显）。 */
  splitIconOn?: boolean;
  /** FX-2681：拆分指标的配对层（数据层 ↔ 独立图标层）；用于「统一颜色」一键同步。 */
  sibling?: Layer | null;
  /** FX-2681：给配对层提交颜色补丁（走同一条 onCommit/patchLayer 链）。 */
  onPatchSibling?: (id: string, patch: Partial<Layer>) => void;
};

const TEXT_KINDS = new Set<Layer['kind']>([
  'time',
  'hours',
  'minutes',
  'seconds',
  'date',
  'weekday',
  'steps',
  'calories',
  'heart',
  'battery',
  'slot',
  'text',
]);

const SLOT_METRICS: {id: string; label: string}[] = [
  {id: 'steps', label: '步数'},
  {id: 'heartRate', label: '心率'},
  {id: 'calories', label: '卡路里'},
  {id: 'distance', label: '距离'},
  {id: 'floors', label: '爬楼'},
  {id: 'temperature', label: '温度'},
  {id: 'stress', label: '压力'},
  {id: 'stamina', label: '体力'},
  {id: 'sleep_score', label: '睡眠'},
  {id: 'barometer', label: '气压'},
  {id: 'battery', label: '电量'},
  {id: 'exercise', label: '运动时间'},
];

function isTextLike(layer: Layer): boolean {
  return TEXT_KINDS.has(layer.kind);
}

function Section({title, children}: {title: string; children: React.ReactNode}) {
  return (
    <View style={styles.section}>
      <Text variant="caption" weight="700" style={styles.sectionTitle}>
        {title}
      </Text>
      {children}
    </View>
  );
}

/** 2026-12-26：滑杆 onLive 合并节流（本地数值即时跟手，整张设计稿/预览最多每 180ms 重建一次）。
 *  以前每个 tick 都改 design → 整个 WizardScreen 重渲 + 重算预览载荷/字模缓存，字号/字距/样式连续调整会把
 *  JS 线程占满，松手后十几秒都点不动。父组件 value 回流时若没有待发节流值则同步本地值（撤销/重做/切层）。 */
export const SLIDER_LIVE_THROTTLE_MS = 180;
function RangeRow({
  label,
  value,
  min,
  max,
  step = 1,
  unit = '',
  formatValue,
  onLive,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  formatValue?: (v: number) => string;
  onLive?: (v: number) => void;
  onCommit: (v: number) => void;
}) {
  const [local, setLocal] = useState(value);
  const localRef = useRef(value);
  const pendingRef = useRef<number | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSentRef = useRef(0);
  const liveRef = useRef(onLive);
  const commitRef = useRef(onCommit);
  liveRef.current = onLive;
  commitRef.current = onCommit;
  const clearTimer = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
  };
  useEffect(() => {
    /* 外部值变化（撤销/重做/切层/拖动提交）且没有待发送的滑杆值时回到受控值。 */
    if (pendingRef.current === null && Math.abs(Number(value) - Number(localRef.current)) > 1e-9) {
      localRef.current = value;
      setLocal(value);
    }
  }, [value]);
  useEffect(() => () => clearTimer(), []);
  const flush = () => {
    clearTimer();
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (pending === null) return;
    lastSentRef.current = Date.now();
    liveRef.current?.(pending);
  };
  const display = Number.isFinite(Number(local)) ? local : value;
  return (
    <View style={styles.rangeRow}>
      <Text variant="caption" style={styles.rangeLabel}>
        {label}
      </Text>
      <View style={styles.rangeSlider}>
        <Slider
          value={display}
          min={min}
          max={max}
          step={step}
          onLive={v => {
            const next = Number(v);
            if (!Number.isFinite(next)) return;
            localRef.current = next;
            setLocal(next);
            pendingRef.current = next;
            const wait = SLIDER_LIVE_THROTTLE_MS - (Date.now() - lastSentRef.current);
            if (wait <= 0) flush();
            else if (!timerRef.current) timerRef.current = setTimeout(flush, wait);
          }}
          onCommit={v => {
            const next = Number(v);
            clearTimer();
            pendingRef.current = null;
            if (Number.isFinite(next)) {
              localRef.current = next;
              setLocal(next);
            }
            lastSentRef.current = Date.now();
            commitRef.current(Number.isFinite(next) ? next : display);
          }}
          accessibilityLabel={label}
        />
      </View>
      <Text variant="label" color="muted2" style={styles.rangeValue}>
        {formatValue ? formatValue(display) : `${Number.isInteger(display) ? Math.round(display) : display.toFixed(2)}${unit}`}
      </Text>
    </View>
  );
}

/** FX-2755：稳定文字输入 —— 本地受控状态 + 最新值 ref，键盘弹出/父组件重渲/异步草稿更新都不会打断输入法组合态或把光标跳回。
 *  FX-2762：输入框内容即时响应；渲染预览按「停止输入 180ms」合并，不再每敲一个字就重建整张画布。
 *  失焦只提交一次终稿（不再 live + commit 重复写两遍）；中文拼音组合/选区修改/连续删除都留在本地受控输入框内。 */
export const TEXT_LIVE_DEBOUNCE_MS = 180;
function StableTextInput({
  layerId,
  initialText,
  onLive,
  onCommit,
}: {
  layerId: string;
  initialText: string;
  onLive: (patch: Partial<Layer>) => void;
  onCommit: (patch: Partial<Layer>) => void;
}) {
  const [value, setValue] = useState(initialText);
  const latestRef = useRef(initialText);
  const committedRef = useRef(initialText);
  const lastLiveRef = useRef(initialText);
  const focusedRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const liveRef = useRef(onLive);
  const commitRef = useRef(onCommit);
  liveRef.current = onLive;
  commitRef.current = onCommit;
  const clearTimer = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
  };
  /* 切图层：重置本地草稿；同一图层父组件异步回写不覆盖正在输入的内容，避免打断拼音/移动光标。 */
  useEffect(() => {
    clearTimer();
    focusedRef.current = false;
    latestRef.current = initialText;
    committedRef.current = initialText;
    lastLiveRef.current = initialText;
    setValue(initialText);
    return () => {
      clearTimer();
      /* 2026-12-26：切层/离开编辑时若还处于输入态，必须恢复后台渲染，否则后续预热永远被暂停。 */
      if (focusedRef.current) {
        focusedRef.current = false;
        resumeEngineBackground();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layerId]);
  useEffect(() => () => resumeEngineBackground(), []);
  /* 同一图层未聚焦时（撤销/重做/草稿恢复）同步外部文本；聚焦中一律不回写。 */
  useEffect(() => {
    if (focusedRef.current) return;
    if (initialText === latestRef.current) return;
    latestRef.current = initialText;
    committedRef.current = initialText;
    lastLiveRef.current = initialText;
    setValue(initialText);
  }, [initialText]);
  const scheduleLive = () => {
    clearTimer();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      const next = latestRef.current;
      if (next === lastLiveRef.current) return;
      /* FX-2762：live 可能已经把设计稿改成中间态；即使回退到原文本也必须再发一次，
         否则输入框显示 A、画布仍是 AB（此前用 next !== committedRef 会漏掉回退）。 */
      lastLiveRef.current = next;
      liveRef.current({text: next});
    }, TEXT_LIVE_DEBOUNCE_MS);
  };
  const commitOnBlur = () => {
    clearTimer();
    focusedRef.current = false;
    /* 2026-12-26：输入法收起后恢复后台预热/预取（输入期间暂停，避免引擎 WebView 渲染抢焦点把键盘顶掉）。 */
    resumeEngineBackground();
    const next = latestRef.current;
    /* 输入框与设计稿都已是终稿才跳过；只和 committedRef 比会在「AB→A 后失焦」时漏提交，
       让 live 预览的 AB 留在设计稿里。 */
    if (next === committedRef.current && next === lastLiveRef.current) return;
    committedRef.current = next;
    lastLiveRef.current = next;
    /* 终稿只提交一次（之前的 180ms 合并预览是 live，不写历史；这里统一落历史）。 */
    commitRef.current({text: next});
  };
  return (
    <TextInput
      value={value}
      onFocus={() => {
        focusedRef.current = true;
        /* 2026-12-26：一聚焦就暂停后台渲染（并取消排队中的预热），避免打字时被后台大图渲染卡住/抢焦点。 */
        pauseEngineBackground();
      }}
      onChangeText={text => {
        latestRef.current = text;
        setValue(text);
        scheduleLive();
      }}
      onBlur={commitOnBlur}
      placeholder="输入文字"
      placeholderTextColor={colors.muted2}
      style={styles.input}
      blurOnSubmit={false}
      autoCorrect={false}
      autoCapitalize="none"
      spellCheck={false}
      underlineColorAndroid="transparent"
    />
  );
}

function Toggle({
  label,
  on,
  onPress,
}: {
  label: string;
  on: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      scaleTo={0.96}
      accessibilityState={{selected: on}}
      style={[styles.toggle, on && styles.toggleOn]}>
      <Text variant="label" weight="600" color={on ? 'accent' : 'muted'}>
        {label}
      </Text>
    </Pressable>
  );
}

/** 样式面板：第 3 步与第 6 步共用同一套（同一形态原则）。 */
export function StyleControls({
  layer,
  onLive,
  onCommit,
  aod = false,
  onOpenFonts,
  onDelete,
  onFixLayout,
  screen = 466,
  slotPreviewOverride = '',
  splitIconOn = false,
  sibling = null,
  onPatchSibling,
}: Props) {
  const [more, setMore] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [iconOpen, setIconOpen] = useState(false);

  if (!layer) {
    return (
      <View style={styles.empty}>
        <Text variant="caption" color="muted2" align="center">
          先在画布上点一个元素，这里才能改它的样式。
        </Text>
      </View>
    );
  }

  const screenPx = Math.max(1, Number(screen) || 466);
  const iconOnly = layer.iconOnly === true;
  const isText = isTextLike(layer) && !iconOnly;
  const isImage = layer.kind === 'image' || layer.kind === 'bgImage';
  const isShape = layer.kind === 'shape';
  const isSlot = layer.kind === 'slot';
  /* FX-2672：控件槽默认拆成数据层 + 独立图标层；旧稿/导入槽（slotShowIcon=true 或非手绘）
     仍保留原来的单层图标控件。 */
  const slotLegacyIconControls = isSlot && !iconOnly && (layer.slotShowIcon === true || layer.added !== true);
  /* FX-2668（站长）：「输入文字没办法用官方字模，就不要显示官方字模按钮；哪个元素支持什么功能
     就显示对应菜单卡」。官方字模能落哪些层与网页/编译共用 `officialKindFor` 一份判据
     （普通输入文字 / 进度没有官方字模；时间、日期、数据、电量、控件槽才有）。 */
  const layerComponent = componentOfLayer(layer, 0);
  const officialKind = layerComponent ? String(officialKindFor(layerComponent) || '') : '';
  const canUseOfficialFont = Boolean(officialKind);
  /* 非文字 / 非形状 / 非图片（如进度）只给主色卡（与网页简易向导 graphicColor 同口径）。 */
  const isGraphicColor = !isText && !isShape && !isImage && !iconOnly;
  /* FX-2630：单独添加的步数 / 心率 / 卡路里也能换图标（与控件槽共用同一个三类图标选择器）。
     FX-2666：电量也能换图标（选中后按静态图标槽画，百分比数字自动让位，预览=表上）。
     FX-2672：拆开后只有独立图标层能换图标；数据层不再挂回图标。 */
  const metricIconLabel = layer.kind === 'steps' ? '步数' : layer.kind === 'heart' ? '心率' : layer.kind === 'calories' ? '卡路里' : layer.kind === 'battery' ? '电量' : '';
  const canPickMetricIcon = Boolean(metricIconLabel)
    && (iconOnly || (layer.showIcon !== false && !(layer.kind === 'battery' && layer.batteryShowIcon === false)));
  /* FX-2675：电量独立图标层支持自定义 12 帧（选一张图/图标自动生成 12 帧，或从相册选 12 张序列帧）。 */
  const isBatteryIconLayer = iconOnly && layer.kind === 'battery';
  const batteryHasCustomFrames = Boolean(Array.isArray(layer.batteryFrames) && layer.batteryFrames.length);
  const pickBatteryFrameSet = () => {
    void launchImageLibrary(
      {mediaType: 'photo', selectionLimit: 12},
      res => {
        const assets = [...(res.assets || [])]
          .filter(a => Boolean(a?.base64 || a?.uri))
          .sort((a, b) => String(a.fileName || '').localeCompare(String(b.fileName || ''), undefined, {numeric: true}));
        if (!assets.length) return;
        void Promise.all(assets.map(a => photoDataUrl(a, 'animation'))).then(urls => {
          const list = urls.filter((u): u is string => Boolean(u));
          if (!list.length) return;
          const next: string[] = [];
          if (list.length === 1) {
            next.push(list[0]);
          } else {
            for (let i = 0; i < 12; i += 1) next.push(list[i % Math.min(list.length, 12)]);
          }
          onCommit({
            batteryFrames: next,
            iconGlyph: undefined,
            iconImage: undefined,
            iconPaint: undefined,
          });
        });
      },
    );
  };
  const shadowOn = (layer.shadowBlur ?? 0) > 0;
  const glowOn = (layer.glow ?? 0) > 0;
  const strokeOn = (layer.strokeWidth ?? 0) > 0;
  const bold = (layer.fontWeight ?? 600) >= 700;
  const italic = (layer.italicAngle ?? 0) !== 0;
  const textGrad = layer.textGradient ?? {enabled: false, from: layer.color, to: '#000000', angle: 0};
  const iconGrad = layer.iconGradient ?? {enabled: false, from: layer.iconColor || layer.color, to: '#000000', angle: 0};
  const shapeGrad = layer.shapeGradient ?? {enabled: false, from: layer.fillColor || layer.color, to: '#000000', angle: 0};

  const slotMetrics = layer.slotMetrics ?? ['steps', 'heartRate', 'calories'];
  const slotPreview = slotPreviewOverride && slotMetrics.includes(slotPreviewOverride)
    ? slotPreviewOverride
    : (layer.slotPreview || slotMetrics[0] || 'steps');
  const slotIconTitle = `换图标（${SLOT_METRICS.find(m => m.id === slotPreview)?.label || slotPreview}）`;
  /* FX-2682：图标选择器的「智能推荐」要按当前元素/预览指标算（控件槽看 slotPreview，其余看 kind/metric）。 */
  const recoMetric = isSlot
    ? slotPreview
    : layer.kind === 'heart'
      ? 'heartRate'
      : layer.kind === 'steps'
        ? 'steps'
        : layer.kind === 'calories'
          ? 'calories'
          : layer.kind === 'battery'
            ? 'battery'
            : String((layerComponent as any)?.binding?.metric || layer.kind);
  const iconSheetTitle = isSlot ? slotIconTitle : isBatteryIconLayer ? '换图标（电量 · 自动生成 12 帧）' : `换图标（${metricIconLabel}）`;

  const setSlot = (patch: Partial<Layer>) => onCommit(patch);

  /* FX-2666：图标大小与位置（大小 / 左右 / 上下）抽成同一份 —— 控件槽和单加的心率/步数/
     卡路里/电量都用它；拖动时 onLive 实时改（不再等松手才动），− / + 由 Slider 单次提交。 */
  const iconPositionRows = (
    <>
      <RangeRow
        label="大小"
        value={layer.iconScale ?? 1}
        min={0.5}
        max={3}
        step={0.05}
        onLive={v => onLive({iconScale: v})}
        onCommit={v => onCommit({iconScale: v})}
      />
      <RangeRow
        label="左右"
        value={layer.iconOffsetX ?? 0}
        min={-300}
        max={300}
        onLive={v => onLive({iconOffsetX: v})}
        onCommit={v => onCommit({iconOffsetX: v})}
      />
      <RangeRow
        label="上下"
        value={layer.iconOffsetY ?? 0}
        min={-300}
        max={300}
        onLive={v => onLive({iconOffsetY: v})}
        onCommit={v => onCommit({iconOffsetY: v})}
      />
    </>
  );

  const pickImage = () =>
    launchImageLibrary(
      {mediaType: 'photo'},
      res => {
        const asset = res.assets?.[0];
        void photoDataUrl(asset, 'foreground').then(data => {
          if (!data) return;
          onCommit({
            imageData: data,
            imageId: `img-${Date.now()}`,
          });
        });
      },
    );

  return (
    <View>
      <Text variant="caption" color="muted2" style={styles.current}>
        正在改：<Text variant="caption" weight="700">{layer.name}</Text>
      </Text>

      {isImage ? (
        <Section title="图片">
          <Button label={layer.imageData ? '换一张图片' : '选一张图片'} onPress={pickImage} full />
          <Text variant="label" color="muted2" style={styles.note}>
            拖四角改大小；拖图片本身是移动位置。
          </Text>
        </Section>
      ) : null}

      {isShape ? (
        <>
          <Section title="形状">
            <View style={styles.segRow}>
              {(['rect', 'circle'] as const).map(v => (
                <Pressable
                  key={v}
                  onPress={() => onCommit({shape: v})}
                  scaleTo={0.94}
                  style={[styles.seg, (layer.shape ?? 'rect') === v && styles.segOn]}>
                  <Text variant="label" weight="600" color={(layer.shape ?? 'rect') === v ? 'accent' : 'muted'}>
                    {v === 'rect' ? '方块' : '圆形'}
                  </Text>
                </Pressable>
              ))}
            </View>
            <ColorField label="填充颜色" value={layer.fillColor ?? layer.color} onChange={c => onCommit({fillColor: c})} />
          </Section>
          <Section title="描边与圆角">
            <RangeRow label="圆角" value={layer.radius ?? 0} min={0} max={200} onCommit={v => onCommit({radius: v})} />
            <RangeRow
              label="描边粗细"
              value={layer.shapeStrokeWidth ?? 0}
              min={0}
              max={64}
              onCommit={v => onCommit({shapeStrokeWidth: v})}
            />
            <ColorField
              label="描边颜色"
              value={layer.shapeStrokeColor ?? '#000000'}
              onChange={c => onCommit({shapeStrokeColor: c})}
            />
          </Section>
        </>
      ) : null}

      {layer.kind === 'text' && !layer.textLocked && String(layer.text || '').trim() !== ':' ? (
        <Section title="文字内容">
          <StableTextInput
            layerId={layer.id}
            initialText={layer.text || ''}
            onLive={onLive}
            onCommit={onCommit}
          />
        </Section>
      ) : null}

      {isGraphicColor ? (
        <Section title="颜色">
          <ColorField label="颜色" value={layer.color || '#FF5A1F'} onChange={c => onCommit({color: c})} />
        </Section>
      ) : null}

      {/* FX-2672：拆分后的独立图标层 —— 只给图标本身的入口（换图标 / 颜色），不再混入文字字体卡。 */}
      {iconOnly ? (
        <>
          <Section title="图标">
            {isSlot ? (
              <Button
                label={`换图标（${SLOT_METRICS.find(m => m.id === slotPreview)?.label || slotPreview}）`}
                onPress={() => setIconOpen(true)}
                full
              />
            ) : isBatteryIconLayer ? (
              <>
                <Button
                  label={batteryHasCustomFrames ? '换图标（重新生成 12 帧）' : '换图标（电量 · 自动生成 12 帧）'}
                  onPress={() => setIconOpen(true)}
                  full
                />
                <Button
                  label="选择 12 帧（序列帧）"
                  variant="secondary"
                  onPress={pickBatteryFrameSet}
                  full
                  style={styles.iconAltBtn}
                />
                <Text variant="label" color="muted2" style={styles.batteryFrameHint}>
                  {batteryHasCustomFrames
                    ? (layer.batteryFrames?.length === 1 ? '已用一张图自动生成 12 帧电量图标' : `已选择 ${layer.batteryFrames?.length || 0} 帧电量图标`)
                    : '默认使用内置 12 帧电量图标；换图标会自动生成 12 帧。'}
                </Text>
              </>
            ) : canPickMetricIcon ? (
              <Button label={`换图标（${metricIconLabel}）`} onPress={() => setIconOpen(true)} full />
            ) : null}
            {isBatteryIconLayer ? (
              batteryHasCustomFrames ? (
                <Pressable
                  onPress={() => onCommit({batteryFrames: undefined, iconGlyph: undefined, iconImage: undefined, iconPaint: undefined})}
                  scaleTo={0.98}
                  style={styles.linkRow}>
                  <Text variant="label" color="accent">
                    恢复默认 12 帧
                  </Text>
                </Pressable>
              ) : null
            ) : (isSlot
              ? Boolean(layer.slotIcons?.[slotPreview]?.icon || layer.slotIcons?.[slotPreview]?.image)
              : Boolean(layer.iconGlyph || layer.iconImage)) ? (
              <Pressable
                onPress={() => {
                  if (isSlot) {
                    const prev = {...(layer.slotIcons || {})};
                    const current = prev[slotPreview];
                    if (!current) return;
                    const nextSpec = {...current};
                    delete nextSpec.icon;
                    delete nextSpec.image;
                    delete nextSpec.paint;
                    if (Object.keys(nextSpec).length) prev[slotPreview] = nextSpec;
                    else delete prev[slotPreview];
                    onCommit({slotIcons: prev});
                    return;
                  }
                  onCommit({iconGlyph: undefined, iconImage: undefined, iconPaint: undefined});
                }}
                scaleTo={0.98}
                style={styles.linkRow}>
                <Text variant="label" color="accent">
                  恢复默认图标
                </Text>
              </Pressable>
            ) : null}
          </Section>
          <Section title="颜色">
            <ColorField label="图标颜色" value={layer.color || '#FF5A1F'} onChange={c => onCommit({color: c})} />
            {sibling && sibling.iconOnly !== true ? (
              <Pressable
                onPress={() => onCommit({color: sibling.color, autoContrast: sibling.autoContrast === true})}
                scaleTo={0.98}
                style={styles.linkRow}>
                <Text variant="label" color="accent">
                  统一颜色（跟随{isTextLike(sibling) ? '文字' : '数据'}颜色）
                </Text>
              </Pressable>
            ) : null}
          </Section>
          {/* FX-2673：控件槽/指标图标可以自由放大缩小（也可直接在画布上拖四角）。 */}
          <Section title="图标大小">
            <RangeRow
              label="大小"
              value={Math.round(Math.max(Number(layer.w) || 0.0834, Number(layer.h) || 0.0834) * screenPx)}
              min={8}
              max={Math.round(screenPx * 0.9)}
              step={1}
              unit="px"
              onLive={v => onLive({w: v / screenPx, h: v / screenPx})}
              onCommit={v => onCommit({w: v / screenPx, h: v / screenPx})}
            />
          </Section>
        </>
      ) : null}

      {isText ? (
        <>
          <Section title="颜色">
            <ColorField label="文字颜色" value={layer.color} onChange={c => onCommit({color: c})} />
            {(isSlot && slotLegacyIconControls) || (!isSlot && canPickMetricIcon) ? (
              <ColorField
                label="图标颜色"
                value={layer.iconColor ?? layer.color}
                onChange={c => onCommit({iconColor: c})}
              />
            ) : null}
            {(isSlot && slotLegacyIconControls) || (!isSlot && canPickMetricIcon) ? (
              <Pressable onPress={() => onCommit({iconColor: undefined})} scaleTo={0.98} style={styles.linkRow}>
                <Text variant="label" color="accent">
                  图标跟随文字颜色
                </Text>
              </Pressable>
            ) : null}
            {sibling && sibling.iconOnly === true && onPatchSibling ? (
              <Pressable
                onPress={() => onPatchSibling(sibling.id, {color: layer.color, autoContrast: layer.autoContrast === true})}
                scaleTo={0.98}
                style={styles.linkRow}>
                <Text variant="label" color="accent">
                  统一颜色（图标跟随文字颜色）
                </Text>
              </Pressable>
            ) : null}
            {layer.kind === 'text' ? (
              <>
                <Pressable
                  onPress={() =>
                    onCommit({
                      textGradient: {...textGrad, enabled: !textGrad.enabled},
                    })
                  }
                  scaleTo={0.98}
                  style={styles.linkRow}>
                  <Text variant="label" color="accent">
                    {textGrad.enabled ? '关闭文字渐变' : '高级：文字渐变'}
                  </Text>
                </Pressable>
                {textGrad.enabled ? (
                  <>
                    <ColorField
                      label="起始色"
                      value={textGrad.from}
                      onChange={c => onCommit({textGradient: {...textGrad, from: c, enabled: true}})}
                    />
                    <ColorField
                      label="结束色"
                      value={textGrad.to}
                      onChange={c => onCommit({textGradient: {...textGrad, to: c, enabled: true}})}
                    />
                    <RangeRow
                      label="角度"
                      value={textGrad.angle}
                      min={0}
                      max={360}
                      unit="°"
                      onCommit={v => onCommit({textGradient: {...textGrad, angle: v, enabled: true}})}
                    />
                  </>
                ) : null}
              </>
            ) : null}
          </Section>

          <Section title="字号与字体">
            <RangeRow
              label="字号"
              value={layer.fontSize}
              min={8}
              max={200}
              unit="px"
              /* FX-2206：拖动过程中就实时改字号，松手再记账。 */
              onLive={v => onLive({fontSize: v})}
              /* FX-2688：记下用户手动改过字号；旧稿迁移不再把「恰好等于旧默认值」的手调字号放大。 */
              onCommit={v => onCommit({fontSize: v, fontSizeTouched: true})}
            />
            {onOpenFonts ? (
              /* FX-2762：当前字体名常驻显示 —— 异步换字体/关掉字体面板后仍能一眼确认当前用的是哪套字体。 */
              <View style={styles.currentFontRow}>
                <Text variant="caption" color="muted2">
                  当前字体
                </Text>
                <Text
                  variant="label"
                  weight="600"
                  color="text"
                  numberOfLines={1}
                  accessibilityLabel="当前字体"
                  style={styles.currentFontName}>
                  {layer.officialFont?.name || layer.fontFamily || '默认字体'}
                </Text>
              </View>
            ) : null}
            {onOpenFonts ? (
              /* FX-2207：三个入口改成等宽卡片（图标 + 一行文字），不再是一排小字按钮；
                 不显示任何「多大」的信息，避免挤出第二行。 */
              <View style={styles.fontRow}>
                {(
                  [
                    ...(canUseOfficialFont ? [['official', '官方字库', 'star'] as const] : []),
                    ['open', '开源字体', 'text'] as const,
                    ['upload', '上传字体', 'image'] as const,
                  ] as const
                ).map(([kind, label, icon]) => (
                  <Pressable
                    key={kind}
                    onPress={() => onOpenFonts(kind)}
                    scaleTo={0.97}
                    accessibilityLabel={label}
                    /* FX-2695：flex:1 必须在 containerStyle（Pressable 内层 style 拿不到 row 的 flex，
                       三个按钮会缩成文字宽、右侧多出大片空白）。 */
                    containerStyle={styles.fontBtnWrap}
                    style={styles.fontBtn}>
                    <Icon name={icon} size={18} color="accent" />
                    <Text
                      variant="label"
                      weight="600"
                      color="text"
                      numberOfLines={1}
                      allowFontScaling={false}
                      style={styles.fontBtnLabel}>
                      {label}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            {/* 2026-12-15（站长）：官方字库不能调字重 —— 不显示这一条。 */}
            {!layer.officialFont ? (
              <RangeRow
                label="字重"
                value={layer.fontWeight ?? 600}
                min={100}
                max={900}
                step={100}
                /* FX-2208：加粗多少 = 字重（100–900），拖动时就能看到变化。 */
                onLive={v => onLive({fontWeight: v})}
                onCommit={v => onCommit({fontWeight: v})}
              />
            ) : null}
            {['time', 'hours', 'minutes', 'seconds', 'date'].includes(String(layer.kind))
              || (layer.kind === 'text' && (layer.text || '').trim().length > 1) ? (
              <RangeRow
                label="字距"
                value={Math.max(-0.35, Math.min(0.25, Number(layer.letterSpacing) || 0))}
                min={-0.35}
                max={0.25}
                step={0.01}
                formatValue={v => `${Math.round(Number(v) * 100)}%`}
                onLive={v => onLive({letterSpacing: v})}
                onCommit={v => onCommit({letterSpacing: v})}
              />
            ) : null}
          </Section>
        </>
      ) : null}

      {!iconOnly && canPickMetricIcon ? (
        <>
          <Section title="图标">
            <Button label={`换图标（${metricIconLabel}）`} onPress={() => setIconOpen(true)} full />
            {layer.iconGlyph || layer.iconImage ? (
              <Pressable
                onPress={() => onCommit({iconGlyph: undefined, iconImage: undefined, iconPaint: undefined})}
                scaleTo={0.98}
                style={styles.linkRow}>
                <Text variant="label" color="accent">
                  恢复默认图标
                </Text>
              </Pressable>
            ) : null}
          </Section>
          {/* FX-2666：单加的心率/步数/卡路里/电量也能调图标大小与左右/上下（=图标和数据之间的空隙）。 */}
          <Section title="图标大小与位置">{iconPositionRows}</Section>
        </>
      ) : null}

      {layer.kind === 'date' || layer.kind === 'weekday' ? (
        <Section title="日期语言">
          <View style={styles.dateLangGrid}>
            {DATE_LANGUAGE_OPTIONS.map(opt => {
              const on = (layer.dateLanguage || DEFAULT_DATE_LANGUAGE) === opt.id;
              return (
                <Pressable
                  key={opt.id}
                  onPress={() => onCommit({dateLanguage: opt.id})}
                  scaleTo={0.95}
                  accessibilityLabel={`日期语言 ${opt.label}`}
                  accessibilityState={{selected: on}}
                  style={[styles.slotChip, on && styles.slotChipOn]}>
                  <Text variant="label" weight="600" color={on ? 'accent' : 'muted'}>
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          {layer.kind === 'weekday' ? (
            <>
              <Text variant="label" color="muted2" style={styles.note}>星期写法</Text>
              <View style={styles.slotGrid}>
                {([['upper', '周二'], ['full', '星期二']] as const).map(([id, label]) => {
                  const on = (layer.dateLabelStyle || 'upper') === id;
                  return (
                    <Pressable
                      key={id}
                      onPress={() => onCommit({dateLabelStyle: id})}
                      scaleTo={0.95}
                      style={[styles.slotChip, on && styles.slotChipOn]}>
                      <Text variant="label" weight="600" color={on ? 'accent' : 'muted'}>{label}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </>
          ) : null}
          {layer.kind === 'date' && (layer.datePart === 'month' || !layer.datePart) ? (
            <>
              <Text variant="label" color="muted2" style={styles.note}>月份写法</Text>
              <View style={styles.slotGrid}>
                {([['digits', '数字 12'], ['labels', '12月']] as const).map(([id, label]) => {
                  const on = (layer.monthFormat || 'digits') === id;
                  return (
                    <Pressable
                      key={id}
                      onPress={() => onCommit({monthFormat: id})}
                      scaleTo={0.95}
                      style={[styles.slotChip, on && styles.slotChipOn]}>
                      <Text variant="label" weight="600" color={on ? 'accent' : 'muted'}>{label}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </>
          ) : null}
        </Section>
      ) : null}

      <Section title="位置">
        {/* 2026-12-15（站长）：与网页 `fw-subcap 上下` + `fw-actions` / `fw-seg` 同一布局：
            上下三颗（上面/中间/下面），文字类再一行左右（靠左/居中/靠右）。 */}
        <Text variant="label" color="muted2" style={styles.subcap}>上下</Text>
        <View style={styles.posRow}>
          {(() => {
            const h =
              layer.kind === 'image' || layer.kind === 'bgImage' || layer.kind === 'shape'
                ? layer.h ?? 0.3
                : Math.min(0.3, Math.max(0.06, ((layer.fontSize || 20) / 466) * 1.5));
            const spots = [
              ['上面', 0.12 + h / 2],
              ['中间', 0.5],
              ['下面', 0.88 - h / 2],
            ] as const;
            return spots.map(([label, y]) => {
              const on = Math.abs(layer.y - y) < 0.02;
              return (
                <Pressable
                  key={label}
                  onPress={() => onCommit({y: Number(y.toFixed(4))})}
                  scaleTo={0.95}
                  containerStyle={styles.posBtnWrap}
                  style={[styles.posBtn, on && styles.posBtnOn]}>
                  <Text variant="label" weight={on ? '700' : '600'} color={on ? 'accent' : 'muted'}>
                    {label}
                  </Text>
                </Pressable>
              );
            });
          })()}
        </View>
        {isText ? (
          <>
            <Text variant="label" color="muted2" style={styles.subcap}>左右</Text>
            <View style={styles.posRow}>
              {(['left', 'center', 'right'] as const).map(a => {
                const on = layer.align === a || (a === 'center' && !layer.align);
                return (
                  <Pressable
                    key={a}
                    onPress={() => onCommit({align: a})}
                    scaleTo={0.95}
                    containerStyle={styles.posBtnWrap}
                    style={[styles.posBtn, on && styles.posBtnOn]}>
                    <Text variant="label" weight={on ? '700' : '600'} color={on ? 'accent' : 'muted'}>
                      {a === 'left' ? '靠左' : a === 'center' ? '居中' : '靠右'}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </>
        ) : null}
        {/* FX-2686（站长：选中元素后调整坐标的滑块被取消，现在只能手指拖动）：
            位置卡恢复 X / Y 坐标滑块 —— 拖动中 onLive 实时更新画布，松手 onCommit 记账；
            画布拖动/方向按钮改的是同一份 layer.x/layer.y，滑块与画布天然双向同步。 */}
        <RangeRow
          label="X 坐标"
          value={Math.round((Number(layer.x ?? 0.5)) * 100)}
          min={0}
          max={100}
          step={1}
          unit="%"
          onLive={v => onLive({x: Math.max(0, Math.min(1, v / 100))})}
          onCommit={v => onCommit({x: Math.max(0, Math.min(1, v / 100))})}
        />
        <RangeRow
          label="Y 坐标"
          value={Math.round((Number(layer.y ?? 0.5)) * 100)}
          min={0}
          max={100}
          step={1}
          unit="%"
          onLive={v => onLive({y: Math.max(0, Math.min(1, v / 100))})}
          onCommit={v => onCommit({y: Math.max(0, Math.min(1, v / 100))})}
        />
      </Section>

      {isText ? (
        <Section title="效果">
          <View style={styles.segRow}>
            <Toggle label={strokeOn ? '已描边' : '描边'} on={strokeOn} onPress={() => onCommit({strokeWidth: strokeOn ? 0 : 2})} />
            <Toggle label={bold ? '已加粗' : '加粗'} on={bold} onPress={() => onCommit({fontWeight: bold ? 400 : 700})} />
            {/* 2026-12-14（站长）：倾斜要**先点开**才出现下面的角度摇杆，默认不占位。 */}
            <Toggle label={italic ? '已倾斜' : '倾斜'} on={italic} onPress={() => onCommit({italicAngle: italic ? 0 : 12})} />
          </View>
          {italic ? (
            <RangeRow
              label="倾斜角度"
              value={layer.italicAngle ?? 0}
              min={-45}
              max={45}
              unit="°"
              onLive={v => onLive({italicAngle: v})}
              onCommit={v => onCommit({italicAngle: v})}
            />
          ) : null}
          {strokeOn ? (
            <>
              <RangeRow
                label="描边粗细"
                value={layer.strokeWidth}
                min={0}
                max={8}
                step={0.5}
                onCommit={v => onCommit({strokeWidth: v})}
              />
              <ColorField label="描边色" value={layer.strokeColor ?? '#000000'} onChange={c => onCommit({strokeColor: c})} />
            </>
          ) : null}
        </Section>
      ) : null}

      {layer.kind === 'text' ? (
        <Section title="文字变换">
          <RangeRow label="倾斜 X" value={layer.skewX ?? 0} min={-30} max={30} unit="°" onCommit={v => onCommit({skewX: v})} />
          <RangeRow label="倾斜 Y" value={layer.skewY ?? 0} min={-30} max={30} unit="°" onCommit={v => onCommit({skewY: v})} />
          <RangeRow label="旋转" value={layer.rotation} min={-180} max={180} unit="°" onCommit={v => onCommit({rotation: v})} />
          <RangeRow
            label="不透明度"
            value={Math.round(layer.opacity * 100)}
            min={0}
            max={100}
            unit="%"
            onCommit={v => onCommit({opacity: v / 100})}
          />
        </Section>
      ) : null}

      {isSlot && !iconOnly ? (
        <>
          {slotLegacyIconControls ? (
            <>
              <Section title="图标">
                {/* 2026-12-15（站长）：「换图标好像两套按钮」——只留这一个入口，打开统一图标选择器
                    （内置 / 开源图标库 / 高驰官方图标）；尺寸与左右/上下也只在图标这一块调。 */}
                <Button
                  label={`换图标（${SLOT_METRICS.find(m => m.id === slotPreview)?.label || slotPreview}）`}
                  onPress={() => setIconOpen(true)}
                  full
                />
              </Section>
              <Section title="图标大小与位置">{iconPositionRows}</Section>
            </>
          ) : null}

          <Section title="控件槽">
            <Text variant="label" color="muted2" style={styles.note}>
              勾选这块表盘上能切换的指标。
            </Text>
            <View style={styles.slotGrid}>
              {SLOT_METRICS.map(m => {
                const on = slotMetrics.includes(m.id);
                return (
                  <Pressable
                    key={m.id}
                    onPress={() => {
                      const next = on ? slotMetrics.filter(x => x !== m.id) : [...slotMetrics, m.id];
                      const list = next.length ? next : ['steps'];
                      setSlot({slotMetrics: list, slotPreview: list.includes(slotPreview) ? slotPreview : list[0]});
                    }}
                    scaleTo={0.95}
                    style={[styles.slotChip, on && styles.slotChipOn]}>
                    <Text variant="label" weight="600" color={on ? 'accent' : 'muted'}>
                      {m.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <Text variant="label" color="muted2" style={styles.note}>
              预览哪个指标
            </Text>
            <View style={styles.slotGrid}>
              {slotMetrics.map(id => (
                <Pressable
                  key={id}
                  onPress={() => setSlot({slotPreview: id})}
                  scaleTo={0.95}
                  style={[styles.slotChip, slotPreview === id && styles.slotChipOn]}>
                  <Text variant="label" weight="600" color={slotPreview === id ? 'accent' : 'muted'}>
                    {SLOT_METRICS.find(m => m.id === id)?.label || id}
                  </Text>
                </Pressable>
              ))}
            </View>
            <View style={styles.switchRow}>
              <Text variant="caption">显示图标</Text>
              <Switch
                value={layer.slotShowIcon === true || splitIconOn === true}
                onValueChange={v => setSlot({slotShowIcon: v})}
                trackColor={{false: colors.panel3, true: colors.accent2}}
                thumbColor={layer.slotShowIcon === true || splitIconOn === true ? colors.accent : colors.panel}
              />
            </View>
          </Section>
        </>
      ) : null}

      {(layer.kind === 'text' || isShape || isSlot) ? (
        <>
          <Pressable onPress={() => setMore(v => !v)} scaleTo={0.98} style={styles.moreBtn}>
            <Text variant="label" weight="600" color="muted">
              {more ? '收起更多效果' : '更多效果：渐变 / 阴影 / 发光'}
            </Text>
          </Pressable>
          {more ? (
            <>
              {isSlot ? (
                <Section title="图标渐变">
                  <Toggle
                    label={iconGrad.enabled ? '已开启渐变' : '开启渐变'}
                    on={iconGrad.enabled}
                    onPress={() => onCommit({iconGradient: {...iconGrad, enabled: !iconGrad.enabled}})}
                  />
                  {iconGrad.enabled ? (
                    <>
                      <ColorField
                        label="起始色"
                        value={iconGrad.from}
                        onChange={c => onCommit({iconGradient: {...iconGrad, from: c, enabled: true}})}
                      />
                      <ColorField
                        label="结束色"
                        value={iconGrad.to}
                        onChange={c => onCommit({iconGradient: {...iconGrad, to: c, enabled: true}})}
                      />
                      <RangeRow
                        label="角度"
                        value={iconGrad.angle}
                        min={0}
                        max={360}
                        unit="°"
                        onCommit={v => onCommit({iconGradient: {...iconGrad, angle: v, enabled: true}})}
                      />
                    </>
                  ) : null}
                </Section>
              ) : null}
              {isShape ? (
                <Section title="形状渐变">
                  <Toggle
                    label={shapeGrad.enabled ? '已开启渐变' : '开启渐变'}
                    on={shapeGrad.enabled}
                    onPress={() => onCommit({shapeGradient: {...shapeGrad, enabled: !shapeGrad.enabled}})}
                  />
                  {shapeGrad.enabled ? (
                    <>
                      <ColorField
                        label="起始色"
                        value={shapeGrad.from}
                        onChange={c => onCommit({shapeGradient: {...shapeGrad, from: c, enabled: true}})}
                      />
                      <ColorField
                        label="结束色"
                        value={shapeGrad.to}
                        onChange={c => onCommit({shapeGradient: {...shapeGrad, to: c, enabled: true}})}
                      />
                      <RangeRow
                        label="角度"
                        value={shapeGrad.angle}
                        min={0}
                        max={360}
                        unit="°"
                        onCommit={v => onCommit({shapeGradient: {...shapeGrad, angle: v, enabled: true}})}
                      />
                    </>
                  ) : null}
                </Section>
              ) : null}
              {isText ? (
                <>
                  <Section title="阴影">
                    <RangeRow
                      label="模糊"
                      value={layer.shadowBlur ?? 0}
                      min={0}
                      max={20}
                      unit="px"
                      onCommit={v => onCommit({shadowBlur: v, shadowAlpha: layer.shadowAlpha ?? 60})}
                    />
                    <RangeRow
                      label="强度"
                      value={layer.shadowAlpha ?? 0}
                      min={0}
                      max={100}
                      unit="%"
                      onCommit={v => onCommit({shadowAlpha: v})}
                    />
                    <ColorField
                      label="阴影颜色"
                      value={layer.shadowColor ?? '#000000'}
                      onChange={c => onCommit({shadowColor: c})}
                    />
                  </Section>
                  <Section title="发光">
                    <RangeRow
                      label="模糊"
                      value={layer.glow ?? 0}
                      min={0}
                      max={20}
                      unit="px"
                      onCommit={v => onCommit({glow: v, glowAlpha: layer.glowAlpha ?? 60})}
                    />
                    <RangeRow
                      label="强度"
                      value={layer.glowAlpha ?? 0}
                      min={0}
                      max={100}
                      unit="%"
                      onCommit={v => onCommit({glowAlpha: v})}
                    />
                    <ColorField
                      label="发光颜色"
                      value={layer.glowColor ?? '#FFFFFF'}
                      onChange={c => onCommit({glowColor: c})}
                    />
                  </Section>
                </>
              ) : null}
            </>
          ) : null}
        </>
      ) : null}

      {/* 2026-12-18（站长）：一键修复以前是最后一张「排版」大卡 + 通栏按钮，权重太高。
          收进最下方默认折叠的低权重「高级工具」，两级点击才找得到；不占主样式区。 */}
      {onFixLayout ? (
        <View style={styles.tools}>
          <Pressable
            onPress={() => setToolsOpen(v => !v)}
            scaleTo={0.98}
            accessibilityLabel="高级工具"
            accessibilityState={{expanded: toolsOpen}}
            style={styles.toolsToggle}>
            <Text variant="label" color="muted2">
              {toolsOpen ? '收起高级工具' : '高级工具'}
            </Text>
          </Pressable>
          {toolsOpen ? (
            <Pressable
              onPress={onFixLayout}
              scaleTo={0.98}
              accessibilityLabel="一键修复排版"
              style={styles.toolsItem}>
              <Text variant="caption" color="muted2">
                一键修复（越界 / 重叠 / 重复时间）
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      <IconPickerSheet
        visible={iconOpen}
        onClose={() => setIconOpen(false)}
        title={iconSheetTitle}
        screen={screen}
        metric={recoMetric}
        onPick={(choice: IconPickChoice) => {
          /* FX-2675（站长：电量点击「换图标」自动生成 12 帧）：选中的字形/图片先栅格成 PNG，
             存成 1 张自定义帧（编译/预览时自动展开成 12 帧电量图标）。 */
          if (isBatteryIconLayer) {
            void (async () => {
              const fallback = () => {
                /* FX-2677：引擎栅格失败时不能静默什么都不做（站长：换了电池图标没变化）。
                   退回静态图标通道（与完整编辑器同一条），至少图标一定跟着变。 */
                if (choice.kind === 'glyph') {
                  onCommit({iconGlyph: choice.id, ...(choice.paint ? {iconPaint: choice.paint} : null), iconImage: undefined, batteryFrames: undefined});
                } else {
                  onCommit({iconImage: choice.dataUrl, iconGlyph: undefined, iconPaint: undefined, batteryFrames: undefined});
                }
              };
              try {
                let bytes: Uint8Array | null = null;
                if (choice.kind === 'image') {
                  /* 图片（官方 PNG / 本机图）直接解 dataURL 字节，不再绕引擎 canvas。 */
                  const comma = String(choice.dataUrl || '').indexOf(',');
                  const raw = comma >= 0 ? String(choice.dataUrl).slice(comma + 1) : '';
                  bytes = raw ? decodeBase64(raw) : null;
                  if (!bytes?.length) bytes = await renderIconPng({imageDataUrl: choice.dataUrl, size: 128});
                } else {
                  const paint = choice.paint || getIconPaint(choice.id);
                  if (!paint) {
                    fallback();
                    return;
                  }
                  bytes = await renderIconPng({
                    paint: paint as any,
                    color: String(layer.iconColor || layer.color || '#FFFFFF'),
                    size: 128,
                  });
                }
                if (!bytes?.length) {
                  fallback();
                  return;
                }
                onCommit({
                  batteryFrames: [`data:image/png;base64,${encodeBase64(bytes)}`],
                  iconGlyph: undefined,
                  iconImage: undefined,
                  iconPaint: undefined,
                });
              } catch {
                /* 栅格失败不写坏图层：退回静态图标通道，保证用户能看到变化。 */
                fallback();
              }
            })();
            return;
          }
          /* FX-2673：选了图片/照片就按图片本身尺寸映射进表盘（方形图标盒取最大边，等比不裁切），
             之后还能在「图标大小」滑杆或画布四角自由放大缩小。 */
          const imageSizePatch = (() => {
            if (!iconOnly || choice.kind !== 'image') return null;
            const w = Number(choice.width) || 0;
            const h = Number(choice.height) || 0;
            if (!(w > 0 && h > 0)) return null;
            const side = Math.min(0.9, Math.max(0.05, Math.max(w, h) / screenPx));
            return {w: side, h: side};
          })();
          if (isSlot) {
            /* FX-2682（站长：选了相册照片后没显示图片、也没法拖动，仍是步数图标）：
              拆分后的控件槽图标属于**独立图标层**（iconOnly）。如果当前选中的是数据层且旁边
              有图标层，图标必须写到图标层（可单独拖动的那个）；以前写到数据层 slotIcons，
              预览/画布上独立图标层仍旧是默认字形，照片也拖不动。 */
            const targetLayer = !iconOnly && sibling?.iconOnly ? sibling : layer;
            const rawPrev = targetLayer.slotIcons?.[slotPreview] || {};
            /* 2026-12-26：新选的图标不再沿用源包残留的绝对几何（x/y/size）——
               图标位置/大小只认图层盒子（「大小」滑杆与拖动），否则预览会按旧坐标画成另一个尺寸。 */
            const {x: _dropX, y: _dropY, size: _dropSize, ...prev} = rawPrev as Record<string, any>;
            const nextSpec =
              choice.kind === 'glyph'
                ? {...prev, icon: choice.id, image: undefined, ...(choice.paint ? {paint: choice.paint} : null)}
                : {...prev, image: choice.dataUrl, icon: undefined, paint: undefined};
            /* FX-2682：同时把当前预览指标/勾选列表同步回图层（patchLayer 的 hasSync 会同步到
               数据层和图标层）—— 以前全局预览页与图层 slotPreview 可能不一致，照片写到「气压」
               但预览还算着「步数」，表盘上看到的仍是步数默认图标。 */
            const patch: Partial<Layer> = {
              slotIcons: {...(targetLayer.slotIcons || {}), [slotPreview]: nextSpec},
              slotPreview,
              slotMetrics,
              ...(imageSizePatch || null),
              ...(targetLayer !== layer ? {visible: true} : null),
            };
            if (targetLayer !== layer && onPatchSibling) {
              onPatchSibling(targetLayer.id, patch);
              return;
            }
            onCommit(patch);
            return;
          }
          if (!canPickMetricIcon) return;
          if (choice.kind === 'glyph') {
            onCommit({iconGlyph: choice.id, ...(choice.paint ? {iconPaint: choice.paint} : null), iconImage: undefined});
          } else {
            onCommit({iconImage: choice.dataUrl, iconGlyph: undefined, iconPaint: undefined, ...(imageSizePatch || null)});
          }
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  dateLangGrid: {flexDirection: 'row', flexWrap: 'wrap', gap: 6},
  empty: {paddingVertical: space.xl, paddingHorizontal: space.l},
  section: {marginTop: space.l},
  sectionTitle: {marginBottom: space.s},
  rangeRow: {flexDirection: 'row', alignItems: 'center', marginBottom: space.m},
  rangeLabel: {width: 64},
  rangeSlider: {flex: 1, marginHorizontal: space.s},
  rangeValue: {width: 48, textAlign: 'right'},
  segRow: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s, marginBottom: space.m},
  seg: {
    paddingHorizontal: space.m,
    paddingVertical: 6,
    borderRadius: radius.sm,
    backgroundColor: colors.panel2,
  },
  segOn: {backgroundColor: colors.panel3, borderWidth: 1, borderColor: colors.accent},
  toggle: {
    paddingHorizontal: space.m,
    paddingVertical: 6,
    borderRadius: radius.sm,
    backgroundColor: colors.panel2,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  toggleOn: {backgroundColor: colors.accentSoft, borderColor: colors.accent},
  fontRow: {flexDirection: 'row', gap: space.s, marginBottom: space.m},
  currentFontRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.s, marginBottom: space.s},
  currentFontName: {flex: 1, textAlign: 'right'},
  fontBtnWrap: {flex: 1, minWidth: 0},
  fontBtn: {
    width: '100%',
    height: 58,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  fontBtnLabel: {width: '100%', textAlign: 'center'},
  subcap: {marginBottom: space.xs, marginTop: space.xs},
  posRow: {flexDirection: 'row', gap: space.s, marginBottom: space.m},
  /* FX-2664：ui/Pressable 的 style 在内层，flex:1 必须放外层 containerStyle，三个按钮才等宽且两行左右对齐。 */
  posBtnWrap: {flex: 1, minWidth: 0},
  posBtnOn: {borderColor: colors.accent, backgroundColor: colors.accentSoft},
  posBtn: {
    paddingVertical: 8,
    borderRadius: radius.sm,
    backgroundColor: colors.panel2,
    alignItems: 'center',
  },
  switchRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: space.s},
  slotGrid: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s, marginTop: space.s},
  slotChip: {
    paddingHorizontal: space.m,
    paddingVertical: 6,
    borderRadius: radius.sm,
    backgroundColor: colors.panel2,
  },
  slotChipOn: {backgroundColor: colors.accentSoft, borderWidth: 1, borderColor: colors.accent},
  moreBtn: {marginTop: space.l, paddingVertical: space.s},
  tools: {marginTop: space.l, alignItems: 'center', paddingBottom: space.m},
  toolsToggle: {paddingVertical: 4, paddingHorizontal: 8},
  toolsItem: {paddingVertical: 6, paddingHorizontal: 10},
  row: {flexDirection: 'row', alignItems: 'center', marginTop: space.l},
  rowLabel: {width: 44},
  input: {
    flex: 1,
    height: 36,
    borderRadius: radius.sm,
    backgroundColor: colors.panel2,
    paddingHorizontal: space.m,
    color: colors.text,
    borderWidth: 1,
    borderColor: colors.line2,
  },
  note: {marginTop: space.xs, lineHeight: 18},
  linkRow: {paddingVertical: 6},
  iconAltBtn: {marginTop: 8},
  batteryFrameHint: {marginTop: 8, lineHeight: 17},
  fix: {
    marginTop: space.l,
    padding: space.m,
    borderRadius: radius.md,
    backgroundColor: colors.accentSoft,
    borderWidth: 1,
    borderColor: colors.accent,
  },
  deleteBtn: {marginTop: space.l},
  hint: {marginTop: space.s},
  current: {marginTop: space.l},
  iconSheet: {paddingHorizontal: space.xl, paddingTop: space.l, paddingBottom: space.xl},
  iconGrid: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s, marginTop: space.m},
  iconCell: {
    width: 48,
    height: 48,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
