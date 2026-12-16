import React, {useEffect, useState} from 'react';
import {StyleSheet, View, Image, type TextStyle} from 'react-native';
import Svg, {Circle, ClipPath, Defs, G, Image as SvgImage, LinearGradient, Path, RadialGradient, Rect, Stop, Text as SvgText} from 'react-native-svg';
import {colors, radius} from '../../../design/tokens';
import {withAlpha} from '../../../design/colors';
import type {EditorDesign, Layer} from '../../../domain/types';
import {Text} from '../../../ui/Text';
import {Icon, type IconName} from '../../../ui/Icon';
import {IconGlyph} from '../../editor-pro/IconGlyph';
import {getIconPaint} from '../../../../../src/watchfaces/editor/FaceIconCatalog.mjs';
import {defaultMetricGlyph} from '../../../../../src/watchfaces/editor/DesignRenderIcons.mjs';
import {simpleBackgroundZoom} from '../../../editor-core/designFromEditor.mjs';
import {watchfaceDateLabels} from '../../../../../src/watchfaces/editor/WatchfaceLanguages.mjs';
import {CANVAS_SIZE} from '../../../design/tokens';
import {previewFontFamily} from '../../../data/local/fonts';
import {glyphLayout, glyphPunctWidth} from '../../../data/remote/officialFonts';

type Props = {
  design: EditorDesign;
  size: number;
  /** 息屏预览：压暗 0.55，只画 AOD 图层（或跟随亮屏）。 */
  aod?: boolean;
  selectedId?: string | null;
  onSelect?: (id: string | null) => void;
  showSelection?: boolean;
  /** 动态时间（第 7 步模拟器拖动用）。 */
  time?: string;
  /** 模拟数值（步数/心率/电量…），不传就用默认示例。 */
  values?: Record<string, number>;
  /** 画布缩略：不画外圈阴影。 */
  flat?: boolean;
};

const DEFAULT_TEXT: Record<string, string> = {
  time: '10:24',
  hours: '10',
  minutes: '24',
  date: '12月07日',
  steps: '8,420',
  calories: '620',
  weekday: '周日',
  heart: '142',
  battery: '86%',
  progress: '60%',
  slot: '8,432',
  text: '文字',
};

const WEEKDAY_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const pad2 = (n: number) => String(n).padStart(2, '0');

/**
 * 2026-12-14（站长）：「编译器永远都要用手机当前的时间 —— 秒可以不用实时刷新，
 * 但分钟、小时得是当前时间。」
 * 以前画布默认写死 `10:24`，日期写死 `12月07日`。现在不传 `time` 时取**手机本地时间**，
 * 组件里每 20 秒对齐一次（跨分钟就会更新；秒不实时）。
 */
function clockOf(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function dateTextOf(date: Date, options: {format?: string; weekdayOnly?: boolean; showWeekday?: boolean; withYear?: boolean}): string {
  const weekday = WEEKDAY_CN[date.getDay()];
  if (options.weekdayOnly || options.format === 'weekday') return weekday;
  if (options.format === 'MM/DD') {
    const base = `${pad2(date.getMonth() + 1)}/${pad2(date.getDate())}`;
    return options.showWeekday ? `${base} ${weekday}` : base;
  }
  const base = `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
  const short = `${date.getMonth() + 1}月${date.getDate()}日`;
  const text = options.withYear ? base : short;
  return options.showWeekday ? `${text} ${weekday}` : text;
}

/** 2026-12-15：官方稿的日期层按部件（月份 / 日 / 星期）和源语言出字 ——
    以前所有 date 层都按一整段日期画，月份层和日层叠成两块「12月25日」。 */
function dateLayerText(layer: Layer, now: Date): string {
  const lang = String(layer.dateLanguage || 'english');
  const labelStyle = String(layer.dateLabelStyle || 'upper');
  const part = layer.kind === 'weekday'
    ? 'weekday'
    : (layer.datePart || (layer.showWeekday || layer.dateFormat === 'weekday' ? 'weekday' : ''));
  if (part === 'weekday') {
    const idx = (now.getDay() + 6) % 7;
    return watchfaceDateLabels('week', labelStyle, lang)[idx] ?? WEEKDAY_CN[now.getDay()];
  }
  if (part === 'month') {
    return layer.monthFormat === 'labels'
      ? (watchfaceDateLabels('month', labelStyle, lang)[now.getMonth()] ?? String(now.getMonth() + 1))
      : pad2(now.getMonth() + 1);
  }
  if (part === 'day') return pad2(now.getDate());
  if (part === 'monthDay' && layer.dateFormat !== undefined) return dateTextOf(now, {format: layer.dateFormat});
  if (part === 'monthDay') return `${pad2(now.getMonth() + 1)}/${pad2(now.getDate())}`;
  return dateTextOf(now, {
    format: layer.dateFormat,
    weekdayOnly: layer.kind === 'weekday',
    showWeekday: Boolean(layer.showWeekday),
  });
}

const SLOT_SAMPLE: Record<string, string> = {
  steps: '8,432',
  heartRate: '142',
  calories: '620',
  distance: '5.2',
  floors: '12',
  temperature: '24°',
  stress: '38',
  stamina: '72%',
  sleep_score: '86',
  barometer: '1013',
  battery: '86%',
  exercise: '42:10',
};

/* FX-2237am：控件槽的指标 → 通用字形。
   源包带图标时画原图（见 SlotIcon），这里只给「没有源包图标」的槽兜底。
   以前只有 6 项，HRV / 久坐这类一律掉到 sliders（看起来就是「图标丢了」）。 */
const SLOT_ICON: Record<string, IconName> = {
  steps: 'dial',
  heartRate: 'heart',
  calories: 'shape',
  distance: 'compass',
  battery: 'battery',
  exercise: 'clock',
  floors: 'layers',
  elevation: 'shape',
  temperature: 'info',
  sunrise: 'star',
  sunset: 'star',
  date_year: 'clock',
  hrv: 'heart',
  sleep_hrv: 'heart',
  rhr: 'heart',
  sedentary: 'clock',
  stress: 'info',
  stamina: 'shape',
  sleep_score: 'star',
  training_load: 'shape',
  recovery: 'heart',
  notification: 'info',
  weather_temp: 'cloud',
  weather_temp_min: 'cloud',
  weather_temp_max: 'cloud',
  weather_wind: 'cloud',
  weather_rainfall: 'cloud',
  weather_humidity: 'cloud',
  weather_uv: 'cloud',
  weather_aqi: 'cloud',
};

const TEXT_LIKE = new Set(['time', 'hours', 'minutes', 'seconds', 'date', 'weekday', 'steps', 'calories', 'heart', 'battery', 'progress', 'slot', 'text']);

/** FX-2237aq：息屏「跟随亮屏」时，亮屏的深色字在黑底上根本看不见（看起来就是「全黑」）。
 *  预览按手表的行为把深色文字提成白色（只改预览，不动设计稿）。 */
function aodReadableLayer(layer: Layer): Layer {
  if (!TEXT_LIKE.has(layer.kind)) return layer;
  const hex = String(layer.color || '').trim();
  const m = hex.match(/^#([0-9a-f]{6})$/i);
  if (!m) return layer;
  const n = parseInt(m[1], 16);
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum < 0.55 ? {...layer, color: '#FFFFFF'} : layer;
}

function WatchCanvasImpl({
  design,
  size,
  aod = false,
  selectedId = null,
  onSelect,
  showSelection = false,
  time,
  values,
  flat = false,
}: Props) {
  const scale = size / CANVAS_SIZE;
  /* 不传 time 时用手机当前时间；每 20 秒对齐一次（跨分钟才变，秒不实时）。 */
  const [now, setNow] = useState(() => new Date());
  /* FX-2628：背景长宽比 —— zoom<1 时按真实比例缩小，和引擎/发布同一张几何。 */
  const [bgAspect, setBgAspect] = useState<number | null>(null);
  useEffect(() => {
    const uri = !aod ? design.backgroundImage : undefined;
    if (!uri) {
      setBgAspect(null);
      return;
    }
    let alive = true;
    try {
      Image.getSize(
        uri,
        (w, h) => {
          if (alive && w > 0 && h > 0) setBgAspect(w / h);
        },
        () => {},
      );
    } catch {
      /* 拿不到尺寸时沿用 1:1 cover，不阻断预览 */
    }
    return () => {
      alive = false;
    };
  }, [aod, design.backgroundImage]);
  useEffect(() => {
    if (time) return;
    const timer = setInterval(() => setNow(new Date()), 20000);
    return () => clearInterval(timer);
  }, [time]);
  const clockText = time ?? clockOf(now);
  const aodCustom = design.aod.mode === 'custom';
  /* 2026-12-15（站长）：「息屏壁纸那一步只该显示息屏的壁纸，默认纯黑。」
     息屏没有自己的元素时就是空的（以前这里回退到亮屏图层，看起来像亮屏布局被保留了）。
     从亮屏复制元素由用户点「跟随亮屏」明确执行。 */
  const layers = aod ? (aodCustom ? design.aod.layers : []) : design.layers;
  const ordered = [...layers].sort((a, b) => {
    const rank = (l: Layer) =>
      l.imageLayer === 'background' || l.kind === 'bgImage' ? 0 : l.imageLayer === 'foreground' ? 2 : 1;
    return rank(a) - rank(b);
  });
  const dim = aod ? 0.55 : 1;

  const dial = (
    <View
      style={[
        styles.root,
        {width: size, height: size, borderRadius: size / 2},
        !flat && styles.ring,
      ]}>
      {/* FX-2237ay：背景照片用普通 <Image> 画，不再塞进 <SvgImage>。
          react-native-svg 处理几 MB 的 base64 背景会卡到几十秒（安卓实测），而这里外层
          本来就有 overflow:hidden + 圆形圆角，用普通 Image 视觉一致、快一个量级。 */}
      {!aod && design.backgroundImage ? (
        (() => {
          /* FX-2322：与第 2 步拖动预览、引擎打包共用同一倍率（100% 也含 15% 拖动余量）。
             FX-2628：缩放不再夹 1–2.25；按图片真实长宽比算 cover 基准盒，再乘 zoom。 */
          const zoom = simpleBackgroundZoom(design);
          const aspect = bgAspect && bgAspect > 0 ? bgAspect : 1;
          const w = size * Math.max(1, aspect) * zoom;
          const h = size * Math.max(1, 1 / aspect) * zoom;
          const x = (size - w) / 2 + (design.backgroundX ?? 0) * size;
          const y = (size - h) / 2 + (design.backgroundY ?? 0) * size;
          return (
            <Image
              source={{uri: design.backgroundImage}}
              style={{position: 'absolute', left: x, top: y, width: w, height: h}}
              resizeMode="cover"
              fadeDuration={0}
            />
          );
        })()
      ) : null}
      <Svg width={size} height={size} viewBox={`0 0 ${CANVAS_SIZE} ${CANVAS_SIZE}`}>
        <Defs>
          <ClipPath id="dialClip">
            <Circle cx={CANVAS_SIZE / 2} cy={CANVAS_SIZE / 2} r={CANVAS_SIZE / 2} />
          </ClipPath>
          {(() => {
            const g = design.backgroundGradient;
            if (!g?.enabled) {
              return (
                <LinearGradient id="dialBg" x1="0" y1="0" x2="1" y2="1">
                  <Stop offset="0" stopColor={design.palette[0]} />
                  <Stop offset="1" stopColor={design.palette[1]} />
                </LinearGradient>
              );
            }
            if (g.type === 'radial') {
              return (
                <RadialGradient id="dialBg" cx="0.5" cy="0.5" r="0.72">
                  <Stop offset="0" stopColor={g.from} />
                  <Stop offset="1" stopColor={g.to} />
                </RadialGradient>
              );
            }
            const rad = ((g.angle ?? 45) * Math.PI) / 180;
            const dx = Math.cos(rad) / 2;
            const dy = Math.sin(rad) / 2;
            return (
              <LinearGradient
                id="dialBg"
                x1={0.5 - dx}
                y1={0.5 - dy}
                x2={0.5 + dx}
                y2={0.5 + dy}>
                {[
                  <Stop key="from" offset="0" stopColor={g.from} />,
                  ...(g.type === 'mirror' ? [<Stop key="mid" offset="0.5" stopColor={g.to} />] : []),
                  <Stop key="to" offset="1" stopColor={g.type === 'mirror' ? g.from : g.to} />,
                ]}
              </LinearGradient>
            );
          })()}
        </Defs>
        <G clipPath="url(#dialClip)">
          {!aod && design.backgroundImage ? null : (
            <Rect
              x={0}
              y={0}
              width={CANVAS_SIZE}
              height={CANVAS_SIZE}
              fill={aod ? design.aod.backgroundColor : 'url(#dialBg)'}
            />
          )}
          {!aod && !flat ? (
            <>
              <Circle
                cx={CANVAS_SIZE / 2}
                cy={CANVAS_SIZE / 2}
                r={CANVAS_SIZE / 2 - 16}
                stroke={colors.line2}
                strokeWidth={1}
                fill="none"
              />
              <Circle
                cx={CANVAS_SIZE / 2}
                cy={CANVAS_SIZE / 2}
                r={CANVAS_SIZE / 2 - 30}
                stroke={colors.line}
                strokeWidth={1}
                strokeDasharray="2 10"
                fill="none"
              />
            </>
          ) : null}
          <Path
            d={`M${CANVAS_SIZE / 2} ${CANVAS_SIZE / 2 - CANVAS_SIZE / 2 + 8} A ${
              CANVAS_SIZE / 2 - 8
            } ${CANVAS_SIZE / 2 - 8} 0 0 1 ${CANVAS_SIZE / 2} ${CANVAS_SIZE - 8}`}
            stroke={colors.text}
            strokeOpacity={0.06}
            strokeWidth={2}
            fill="none"
          />
        </G>
      </Svg>

      {ordered.map(layer => (
        <LayerView
          key={layer.id}
          layer={layer}
          size={size}
          scale={scale}
          dim={dim}
          selected={showSelection && selectedId === layer.id}
          onSelect={onSelect}
          time={clockText}
          now={now}
          values={values}
        />
      ))}

      {aod ? <View pointerEvents="none" style={[styles.aodDim, {borderRadius: size / 2}]} /> : null}
    </View>
  );
  if (flat) return dial;
  return (
    <View style={[styles.bezel, {borderRadius: (size + 18) / 2, padding: 5}]}>
      <View style={[styles.bezelInner, {borderRadius: (size + 8) / 2, padding: 4}]}>{dial}</View>
    </View>
  );
}

function LayerView({
  layer,
  size,
  scale,
  dim,
  selected,
  onSelect,
  time,
  now,
  values,
}: {
  layer: Layer;
  size: number;
  scale: number;
  dim: number;
  selected: boolean;
  onSelect?: (id: string | null) => void;
  time?: string;
  now: Date;
  values?: Record<string, number>;
}) {
  /* FX-2319（官方模板第 4/5 步画布崩溃根因）：hooks 必须在任何条件 return 之前调用。
     官方稿的 AOD 层里有不少 visible:false 的组件；以前这一层在 `if (!layer.visible) return null`
     之后才 useState，亮屏→息屏（同一个层组件被复用）时 hook 数从 2 变 0，React 抛
     「Rendered fewer hooks than expected」→ CanvasStage 只显示「预览画布出了点问题」并一直卡住。 */
  /* FX-2237bn：模型里 x/y 是**元素中心**（网页渲染器与发布都按中心），
     以前这里直接当左上角用 ⇒ 元素整体偏右下半个身位、与网页对不上。
     现在按实测尺寸居中（onLayout 量一次；量到之前先按 0 偏置，只影响第一帧）。 */
  const [box, setBox] = useState({w: 0, h: 0});
  if (!layer.visible) return null;
  const left = layer.x * size - box.w / 2;
  const top = layer.y * size - box.h / 2;
  /* FX-2208：网页的斜体是**连续角度**（tan 叠加到 skew），不是 italic 关键字；
     这里同一公式，倾斜滑杆才会真的歪。 */
  const skewDeg = (() => {
    const sx = Math.tan(((Number(layer.skewX) || 0) * Math.PI) / 180);
    const it = Math.tan(((Number(layer.italicAngle) || 0) * Math.PI) / 180);
    return (Math.atan(sx - it) * 180) / Math.PI;
  })();
  const skewYDeg = Math.atan(Math.tan(((Number(layer.skewY) || 0) * Math.PI) / 180)) * (180 / Math.PI);
  /* 2026-12-15（站长）：「控件槽前面的图标跟后面数字不在一条水平线上」——
     用户自己加的控件槽（没有源包图标坐标）改成 icon + 数字同一行、alignItems:center，
     不再把图标绝对定位到数字上方；导入稿带源包 icon.x/y 的仍按源坐标贴。 */
  const inlineSlotIcon = layer.kind === 'slot' && layer.slotShowIcon !== false && !slotIconHasAt(layer);

  return (
    <View
      pointerEvents={onSelect ? 'auto' : 'none'}
      onTouchEnd={onSelect ? () => onSelect(layer.id) : undefined}
      onLayout={onSelect ? e => {
        const {width, height} = e.nativeEvent.layout;
        if (Math.abs(width - box.w) > 0.5 || Math.abs(height - box.h) > 0.5) setBox({w: width, h: height});
      } : undefined}
      style={[
        styles.layer,
        inlineSlotIcon && styles.slotRow,
        {
          left,
          top,
          transform: [
            {scale: layer.scale},
            {rotate: `${layer.rotation}deg`},
            ...(Math.abs(skewDeg) > 0.01 ? [{skewX: `${skewDeg}deg`}] : []),
            ...(Math.abs(skewYDeg) > 0.01 ? [{skewY: `${skewYDeg}deg`}] : []),
          ],
        },
        selected && styles.selected,
      ]}>
      {inlineSlotIcon ? (
        <View style={{marginRight: Math.max(2, layer.fontSize * scale * 0.06)}}>
          <SlotGlyph layer={layer} size={size} scale={scale} dim={dim} iconSize={slotIconSize(layer, scale)} />
        </View>
      ) : null}
      <LayerVisual layer={layer} size={size} scale={scale} dim={dim} time={time} now={now} values={values} />
      {!inlineSlotIcon && layer.kind === 'slot' && layer.slotShowIcon !== false ? (
        <SlotIcon
          layer={layer}
          size={size}
          scale={scale}
          dim={dim}
          centerX={box.w ? box.w / 2 : ((layer.w ?? 0.3) * size) / 2}
          centerY={box.h ? box.h / 2 : ((layer.h ?? 0.12) * size) / 2}
        />
      ) : null}
    </View>
  );
}

export function slotIconHasAt(layer: Layer): boolean {
  const metric = layer.slotPreview || 'steps';
  const spec = layer.slotIcons?.[metric];
  return Number.isFinite(Number(spec?.x)) && Number.isFinite(Number(spec?.y));
}

export function slotIconSize(layer: Layer, scale: number): number {
  const metric = layer.slotPreview || 'steps';
  const spec = layer.slotIcons?.[metric];
  const px = Math.max(8, Number(spec?.size) || layer.fontSize * scale * 0.95);
  return Math.max(8, px * (layer.iconScale ?? 1));
}

/** 图标本体（不带定位）：Image（官方 PNG）/ IconGlyph（内置 & 开源矢量）/ Tabler 兜底。 */
export function SlotGlyph({
  layer,
  size,
  scale,
  dim,
  iconSize,
}: {
  layer: Layer;
  size: number;
  scale: number;
  dim: number;
  iconSize: number;
}) {
  const metric = layer.slotPreview || 'steps';
  const spec = layer.slotIcons?.[metric];
  const opacity = layer.opacity * dim;
  const color = spec?.color || layer.iconColor || layer.color || '#FFFFFF';
  if (spec?.image) {
    return (
      <Image
        source={{uri: spec.image}}
        style={{width: iconSize, height: iconSize, opacity}}
        resizeMode="contain"
      />
    );
  }
  const paint = spec?.icon ? getIconPaint(String(spec.icon)) : null;
  if (paint) return <IconGlyph paint={paint} size={iconSize} color={color} />;
  const iconName = ((spec?.icon as IconName) || SLOT_ICON[metric] || 'sliders') as IconName;
  return <Icon name={iconName} size={iconSize} color={color} />;
}

/**
 * FX-2237am：控件槽的**唯一**图标（与官方 Link 同一套位置/大小）。
 *
 *  · 源包带图标（导入稿：`control_<metric>_icon` + `_icon_pos`）⇒ 贴原图，尺寸就是帧图原尺寸；
 *  · 用户自己选的图标 ⇒ 画那一个字形；
 *  · 都没有 ⇒ 用该指标的默认字形。
 * 图标按源包绝对坐标定位（相对本图层中心），不会再塞到文字行里把读数挤偏。
 */
export function SlotIcon({layer, size, scale, dim, centerX = 0, centerY = 0}: {layer: Layer; size: number; scale: number; dim: number; centerX?: number; centerY?: number}) {
  const metric = layer.slotPreview || 'steps';
  const spec = layer.slotIcons?.[metric];
  const iconSize = slotIconSize(layer, scale);
  /* spec.x / spec.y 是 466 画布坐标（bridge 里已按 466/800 换算）；换成「相对图层中心」的偏移。
     FX-2237bn：图层现在按中心锚定（父容器左上角 = 中心 - 半个盒子），所以再加回 centerX/centerY。 */
  const hasAt = slotIconHasAt(layer);
  const left = hasAt ? Number(spec!.x) * scale - layer.x * size + centerX : -iconSize - 2;
  /* 2026-12-15：默认叠放时图标垂直居中在数字盒里（以前 top=-iconSize/2 靠在盒顶，图标偏高）。 */
  const top = hasAt ? Number(spec!.y) * scale - layer.y * size + centerY : centerY - iconSize / 2;
  const offsetX = (layer.iconOffsetX ?? 0) * scale;
  const offsetY = (layer.iconOffsetY ?? 0) * scale;
  const opacity = layer.opacity * dim;
  if (spec?.image) {
    return (
      <Image
        source={{uri: spec.image}}
        style={{
          position: 'absolute',
          left: left + offsetX,
          top: top + offsetY,
          width: iconSize,
          height: iconSize,
          opacity,
        }}
        resizeMode="contain"
      />
    );
  }
  const paint = spec?.icon ? getIconPaint(String(spec.icon)) : null;
  if (paint) {
    return (
      <View style={{position: 'absolute', left: left + offsetX, top: top + offsetY, opacity}}>
        <IconGlyph paint={paint} size={iconSize} color={spec?.color || layer.iconColor || layer.color} />
      </View>
    );
  }
  const iconName = ((spec?.icon as IconName) || SLOT_ICON[metric] || 'sliders') as IconName;
  return (
    <View style={{position: 'absolute', left: left + offsetX, top: top + offsetY, opacity}}>
      <Icon name={iconName} size={iconSize} color={spec?.color || layer.iconColor || layer.color} />
    </View>
  );
}

/** FX-2322：简易编辑器的指标层（心率/步数/卡路里）默认 showIcon:true，引擎与编译都会在
    左侧画图标；矢量画布以前只画数字，一选中图层/改成纯矢量画布图标就消失。几何与引擎同源。 */
function MetricLayerGlyph({kind, color, iconSize}: {kind: string; color: string; iconSize: number}) {
  const glyph = defaultMetricGlyph(kind);
  const paint = glyph ? getIconPaint(glyph) : null;
  if (paint) return <IconGlyph paint={paint} size={iconSize} color={color} />;
  const fallback: IconName = kind === 'heartRate' ? 'heart' : kind === 'calories' ? 'shape' : 'dial';
  return <Icon name={fallback} size={iconSize} color={color} />;
}

/** 单个图层的可见内容（画布 / 编辑器 / 缩略图共用这一份）。 */
export function LayerVisual({
  layer,
  size,
  scale,
  dim = 1,
  time,
  now,
  values,
}: {
  layer: Layer;
  size: number;
  scale: number;
  dim?: number;
  time?: string;
  now?: Date;
  values?: Record<string, number>;
}) {
  const fontSize = layer.fontSize * scale;
  const sim = values?.[layer.kind === 'slot' ? '' : layer.kind];
  const content =
    layer.kind === 'slot'
      ? (() => {
          const key = layer.slotPreview || 'steps';
          const n = values?.[key === 'heartRate' ? 'heart' : key];
          if (typeof n === 'number') {
            if (key === 'battery') return `${Math.round(n)}%`;
            if (key === 'steps') return Math.round(n).toLocaleString('en-US');
            return String(Math.round(n));
          }
          return SLOT_SAMPLE[key] || SLOT_SAMPLE.steps;
        })()
      : layer.kind === 'steps' && typeof sim === 'number'
      ? Math.round(sim).toLocaleString('en-US')
      : layer.kind === 'heart' && typeof sim === 'number'
      ? String(Math.round(sim))
      : layer.kind === 'calories' && typeof sim === 'number'
      ? String(Math.round(sim))
      : layer.kind === 'battery' && typeof sim === 'number'
      ? `${Math.round(sim)}%`
      : layer.kind === 'progress' && typeof sim === 'number'
      ? `${Math.round(sim)}%`
      : layer.kind === 'time'
      ? (() => {
          const base = time ?? clockOf(now ?? new Date());
          if (!layer.showSeconds) return base;
          const sec = pad2((now ?? new Date()).getSeconds());
          return base.length === 5 ? `${base}:${sec}` : base;
        })()
      /* FX-2237aq：时 / 分可以分开摆放（网页端就是这样）；冒号用 text 层单独调。 */
      : layer.kind === 'hours'
      ? (time ?? clockOf(now ?? new Date())).slice(0, 2)
      : layer.kind === 'minutes'
      ? (time ?? clockOf(now ?? new Date())).slice(3, 5)
      : layer.kind === 'seconds'
      ? pad2((now ?? new Date()).getSeconds())
      : layer.kind === 'date' || layer.kind === 'weekday'
      ? dateLayerText(layer, now ?? new Date())
      : layer.text ?? DEFAULT_TEXT[layer.kind] ?? '';

  /* 指标数字层：图标在左、数字让位，与 DesignRenderPainters.paintIcon / IconSlot 同一套几何。 */
  const metricKind = layer.kind === 'heart' ? 'heartRate' : (layer.kind === 'steps' || layer.kind === 'calories') ? layer.kind : '';
  if (metricKind) {
    const boxW = (layer.w ?? 0.3) * size;
    const boxH = (layer.h ?? 0.12) * size;
    const iconScale = Math.max(0.5, Math.min(8, Number(layer.iconScale) || 1));
    const iconSize = Math.max(4 * scale, Math.min(boxH * 0.72, boxW * 0.28) * iconScale);
    const iconX = 2 * scale + (Number(layer.iconOffsetX) || 0) * scale;
    const iconY = (boxH - iconSize) / 2 + (Number(layer.iconOffsetY) || 0) * scale;
    const gap = Math.max(2 * scale, Math.round(iconSize * 0.22));
    const textLeft = Math.min(boxW - 1, iconX + iconSize + gap);
    const textW = Math.max(1, boxW - textLeft);
    const iconColor = layer.iconColor || layer.color || '#FFFFFF';
    return (
      <View style={{width: boxW, height: boxH, opacity: layer.opacity * dim}}>
        <View style={{position: 'absolute', left: iconX, top: iconY, width: iconSize, height: iconSize}}>
          <MetricLayerGlyph kind={metricKind} color={iconColor} iconSize={iconSize} />
        </View>
        <Text
          numberOfLines={1}
          style={{
            position: 'absolute',
            left: textLeft,
            top: 0,
            width: textW,
            height: boxH,
            lineHeight: boxH,
            fontSize,
            color: layer.color,
            fontWeight: (layer.fontWeight ?? 400) as TextStyle['fontWeight'],
            fontFamily: previewFontFamily(layer.fontFamily),
            textAlign: layer.align ?? 'center',
          }}>
          {content}
        </Text>
      </View>
    );
  }

  if (layer.kind === 'shape') {
    const w = (layer.w ?? 0.24) * size;
    const h = (layer.h ?? 0.24) * size;
    const round = layer.shape === 'circle' || (layer.radius ?? 0) > 0;
    const grad = layer.shapeGradient;
    if (grad?.enabled) {
      const gid = `sg-${layer.id.replace(/[^a-zA-Z0-9_-]/g, '')}`;
      const rad = ((grad.angle ?? 0) * Math.PI) / 180;
      return (
        <Svg width={w} height={h}>
          <Defs>
            <LinearGradient
              id={gid}
              x1={0.5 - Math.cos(rad) / 2}
              y1={0.5 - Math.sin(rad) / 2}
              x2={0.5 + Math.cos(rad) / 2}
              y2={0.5 + Math.sin(rad) / 2}>
              <Stop offset="0" stopColor={grad.from} />
              <Stop offset="1" stopColor={grad.to} />
            </LinearGradient>
          </Defs>
          <Rect
            x={0}
            y={0}
            width={w}
            height={h}
            rx={layer.shape === 'circle' ? Math.min(w, h) / 2 : (layer.radius ?? 0)}
            fill={`url(#${gid})`}
            stroke={layer.shapeStrokeColor ?? '#000000'}
            strokeWidth={layer.shapeStrokeWidth ?? 0}
            opacity={layer.opacity}
          />
        </Svg>
      );
    }
    return (
      <View
        style={{
          width: w,
          height: h,
          borderRadius: layer.shape === 'circle' ? Math.min(w, h) / 2 : (layer.radius ?? 0),
          borderWidth: layer.shapeStrokeWidth ?? 0,
          borderColor: layer.shapeStrokeColor ?? '#000000',
          backgroundColor: layer.fillColor ?? layer.color,
          opacity: layer.opacity,
          transform: [{rotate: `${layer.rotation}deg`}],
          ...(round ? null : {borderRadius: 0}),
        }}
      />
    );
  }

  /* FX-2192 / FX-2237：官方字模（PNG 帧）——与完整编辑器同一套：按帧宽逐格贴，标点用文字。
     FX-2237 修：以前用 `layer.text`（时间层没有这个字段，是空串）⇒ 选了官方字模也永远不进这里。
     现在用画布同一份 `content`（时间/步数/电量都算好了）；数字走帧，冒号/逗号/百分号/斜杠用文字。 */
  const glyphFrames = layer.officialFont && Array.isArray(layer.officialFont.frames) ? layer.officialFont.frames : null;
  const glyphText = String(content ?? '');
  /* 官方星期 / 月份字模是「一张帧 = 一个标签」（7 / 12 帧），不是逐字符贴帧。 */
  const officialKind = String(layer.officialFont?.kind || '');
  if (glyphFrames && glyphFrames.length && !/[0-9]/.test(glyphText)
      && (officialKind === 'week' || officialKind === 'month' || glyphFrames.length === 7 || glyphFrames.length === 12)) {
    const d = now ?? new Date();
    const frameIndex = glyphFrames.length === 7
      ? (d.getDay() + 6) % 7
      : glyphFrames.length === 12
        ? d.getMonth()
        : 0;
    const frame = glyphFrames[Math.min(frameIndex, glyphFrames.length - 1)] || glyphFrames[0];
    if (frame?.dataUrl) {
      const height = Math.max(6, Number(layer.fontSize || 40) * scale);
      const ratio = frame.w > 0 && frame.h > 0 ? frame.w / frame.h : 0.62;
      const width = Math.max(1, height * ratio * Math.max(1, glyphText.length));
      return (
        <Svg width={width} height={height} opacity={layer.opacity}>
          <SvgImage x={0} y={0} width={width} height={height} href={{uri: frame.dataUrl}} preserveAspectRatio="xMidYMid meet" />
        </Svg>
      );
    }
  }
  if (glyphFrames && glyphFrames.length && /[0-9]/.test(glyphText)) {
    const height = Math.max(6, Number(layer.fontSize || 40) * scale);
    const boxes = glyphLayout(glyphText, glyphFrames, height);
    const total = Math.max(1, boxes.reduce((sum, box, index) => sum + (box ? box.w : glyphPunctWidth(glyphText[index], height)), 0));
    /* FX-2237bk（站长：「应用字模之后位置偏移、把手也对不上」）：
       以前这里用 `marginLeft/marginTop` 把整块字形「拽回」元素中心，但元素本身的盒子没动 ⇒
       画出来的字跑出边框。现在整块字形就是一个 total×height 的盒子，和文字块一样锚在左上角，
       边框 = 字形块，位置不再跳。 */
    let cursor = 0;
    return (
      <Svg
        width={total}
        height={height}
        opacity={layer.opacity}>
        {boxes.map((box, index) => {
          const char = glyphText[index];
          const at = cursor;
          cursor += box ? box.w : glyphPunctWidth(char, height);
          if (!box) {
            if (/\s/.test(char)) return null;
            return (
              <SvgText
                key={`g${index}`}
                x={at + glyphPunctWidth(char, height) / 2}
                y={height * 0.68}
                fill={layer.color}
                fontSize={height * (char === '%' ? 0.62 : 0.82)}
                textAnchor="middle">
                {char}
              </SvgText>
            );
          }
          return (
            <SvgImage
              key={`g${index}`}
              x={at}
              y={0}
              width={box.w}
              height={height}
              href={{uri: glyphFrames[box.index].dataUrl}}
              preserveAspectRatio="xMidYMid meet"
            />
          );
        })}
      </Svg>
    );
  }

  if (layer.kind === 'image' || layer.kind === 'bgImage') {
    const w = (layer.w ?? 0.3) * size;
    const h = (layer.h ?? 0.3) * size;
    if (layer.imageData) {
      return (
        <Image
          source={{uri: layer.imageData}}
          style={{width: w, height: h, borderRadius: radius.sm}}
          resizeMode="contain"
        />
      );
    }
    return (
      <View
        style={{
          width: w,
          height: h,
          borderWidth: 1,
          borderStyle: 'dashed',
          borderColor: layer.color,
          borderRadius: radius.sm,
          alignItems: 'center',
          justifyContent: 'center',
        }}>
        <Text variant="label" style={{color: layer.color, fontSize: Math.max(9, 10 * scale)}}>
          图片
        </Text>
      </View>
    );
  }

  /* FX-2237am：控件槽只画**一个**图标，且优先贴源包原图。
     官方 Link 的表上是「图标 + 读数」；以前这里把图标和读数排成一行、用的是通用字形
     （`fontSize × 0.8` 那么小），导入稿的源包图标在简易编辑器里根本不出现 ——
     于是看起来就是「少图标 / 特别小」。
     现在：图标在 LayerView 里按绝对位置单独画（源包原图 / 原尺寸），这里只画读数，
     不再把图标塞进文字行（也就不会再把文字挤偏、不会出现第二枚图标）。 */
  if (layer.kind === 'slot') {
    return (
      <Text
        style={{
          fontSize,
          lineHeight: fontSize * 1.15,
          color: layer.color,
          fontWeight: (layer.fontWeight ?? 400) as TextStyle['fontWeight'],
          fontFamily: previewFontFamily(layer.fontFamily),
          opacity: layer.opacity * dim,
          textAlign: layer.align ?? 'center',
        }}>
        {content}
      </Text>
    );
  }

  if (layer.textGradient?.enabled) {
    const gid = `tg-${layer.id.replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const grad = layer.textGradient;
    const rad = ((grad.angle ?? 0) * Math.PI) / 180;
    const boxW = Math.max(80, content.length * fontSize * 0.8);
    return (
      <Svg width={boxW} height={fontSize * 1.5}>
        <Defs>
          <LinearGradient
            id={gid}
            x1={0.5 - Math.cos(rad) / 2}
            y1={0.5 - Math.sin(rad) / 2}
            x2={0.5 + Math.cos(rad) / 2}
            y2={0.5 + Math.sin(rad) / 2}>
            <Stop offset="0" stopColor={grad.from} />
            <Stop offset="1" stopColor={grad.to} />
          </LinearGradient>
        </Defs>
        <SvgText
          x={boxW / 2}
          y={fontSize * 1.12}
          fontSize={fontSize}
          fontWeight={String(layer.fontWeight ?? 400)}
          fontFamily={previewFontFamily(layer.fontFamily)}
          fill={`url(#${gid})`}
          textAnchor={layer.align === 'left' ? 'start' : layer.align === 'right' ? 'end' : 'middle'}
          opacity={layer.opacity * dim}>
          {content}
        </SvgText>
      </Svg>
    );
  }

  return (
    <Text
      style={{
        fontSize,
        lineHeight: fontSize * 1.15,
        color: layer.color,
        fontWeight: (layer.fontWeight ?? 400) as TextStyle['fontWeight'],
        fontStyle: (layer.italicAngle ?? 0) !== 0 ? 'italic' : 'normal',
        fontFamily: previewFontFamily(layer.fontFamily),
        textAlign: layer.align,
        letterSpacing: (layer.letterSpacing ?? 0) * fontSize,
        opacity: layer.opacity * dim,
        ...((layer.shadowBlur ?? 0) > 0
          ? {
              textShadowColor: withAlpha(layer.shadowColor ?? '#000000', (layer.shadowAlpha ?? 60) / 100),
              textShadowRadius: (layer.shadowBlur ?? 0) * scale,
            }
          : (layer.glow ?? 0) > 0
          ? {
              textShadowColor: withAlpha(layer.glowColor ?? '#FFFFFF', (layer.glowAlpha ?? 60) / 100),
              textShadowRadius: (layer.glow ?? 0) * scale,
            }
          : layer.strokeWidth
          ? {textShadowColor: layer.strokeColor ?? colors.text, textShadowRadius: layer.strokeWidth}
          : null),
      }}>
      {content}
    </Text>
  );
}

const styles = StyleSheet.create({
  root: {
    overflow: 'hidden',
    backgroundColor: colors.panel2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bezel: {
    backgroundColor: '#ffffff',
    shadowColor: '#6b6256',
    shadowOpacity: 0.18,
    shadowRadius: 18,
    shadowOffset: {width: 0, height: 10},
    elevation: 8,
  },
  bezelInner: {borderWidth: 1, borderColor: '#ded7cb', backgroundColor: '#f7f4ee'},
  ring: {
    borderWidth: 1,
    borderColor: colors.heroRing,
    shadowColor: '#000000',
    shadowOpacity: 0.06,
    shadowRadius: 16,
    shadowOffset: {width: 0, height: 8},
    elevation: 3,
  },
  layer: {position: 'absolute', alignItems: 'center', justifyContent: 'center'},
  slotRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center'},
  selected: {
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: colors.accent,
    borderRadius: radius.sm,
    padding: 2,
  },
  aodDim: {...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.15)'},
});

/* FX-2211：画布是纯渲染（design 引用 / 尺寸 / 模式 / 选中变化才需要重画）。
   父级因为收藏、弹窗等无关状态重渲染时直接跳过，省掉一整棵 SVG 的 reconcile。 */
export const WatchCanvas = React.memo(WatchCanvasImpl, (a, b) => {
  return (
    a.design === b.design &&
    a.size === b.size &&
    a.aod === b.aod &&
    a.flat === b.flat &&
    a.selectedId === b.selectedId &&
    a.time === b.time &&
    a.values === b.values
  );
});
