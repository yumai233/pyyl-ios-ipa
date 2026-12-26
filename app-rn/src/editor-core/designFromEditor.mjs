/* ============================================================
   editor-core/designFromEditor.mjs —— 简单编辑器模型 → R01 design.json（FX-2160）
   ------------------------------------------------------------
   为什么需要它：新 App 的发布走服务端 starter 链（`/api/editor/publish-design`），
   服务端只认 R01 设计包（manifest + design.json + assets）。简单编辑器 / 向导的
   `EditorDesign` 不是 design.json，所以要有这个**反向映射**。

   口径与 `engine/bridge.ts#editorDesignFromPackage` 严格互为逆运算：
     · 几何：App 归一化 x/y/w/h（0–1，中心点）↔ 母版 800 的左上角 + 宽高；
     · 字号/描边/发光：App 是 466 画布 px，网页是 800 母版 px ⇒ ×800/466；
     · 未建模的字段一律**不写**（design.json 未知键会直接报错）。
   ============================================================ */

import { metricIconBase, metricIconIdOf, slotIconKey } from '../../../src/watchfaces/editor/ResourceResolver.mjs';
import {SOURCE_EDIT_MODEL_VERSION, sourceRefKey, sourceRefKeyOf} from './SourceEditModel.mjs';
import { DEFAULT_DATE_LANGUAGE } from '../../../src/watchfaces/editor/DateLanguageDefaults.mjs';

const MASTER = 800;
const EDITOR_CANVAS = 466;
const K = MASTER / EDITOR_CANVAS; // 1.716
/** FX-2657：用户确认烧屏风险后自选的息屏壁纸素材 id（design.modeOverrides.aod.background.imageId）。 */
export const AOD_BG_IMAGE_ID = 'aod_bg_photo';
/* FX-2322：简易编辑器照片在 100% 时也保留 15% 余量用于拖动（WizardScreen.PHOTO_OVERSCAN）。
   以前只有第 2 步预览按 1.15 倍画，引擎/表盘/打包仍按 1.0 ⇒ 选完壁纸到第 3 步位置与大小突然变，
   看起来像壁纸错位。现在预览、表盘、打包共用同一个倍率。 */
export const SIMPLE_BACKGROUND_OVERSCAN = 1.15;
export function simpleBackgroundOverscan(design) {
  /* 只有用户在相册重新选的照片（backgroundOverscan=true）或旧的自建草稿（无 importMeta）吃
     15% 拖动余量；导入的官方模板/表盘壁纸保持源包倍率，不被偷偷放大 15%。 */
  const userPicked = design?.backgroundOverscan === true
    || (!design?.importMeta && Boolean(design?.backgroundImage));
  return userPicked ? SIMPLE_BACKGROUND_OVERSCAN : 1;
}
export function simpleBackgroundZoom(design) {
  const n = Number(design?.backgroundZoom);
  // FX-2628：简易编辑器壁纸缩放不再夹在 1–2.25（站长：要能无界放大缩小）；
  // 只拒绝非正/非有限值，其他原样参与预览、发布与打包。
  const base = Number.isFinite(n) && n > 0 ? n : 1;
  return Math.round(base * simpleBackgroundOverscan(design) * 1000) / 1000;
}

/** FX-2658：息屏壁纸的拖动余量（用户自选的息屏壁纸与亮屏同一套 15% 余量；旧稿/源稿无则 1×）。 */
export function simpleAodBackgroundOverscan(design) {
  const aod = design?.aod || {};
  const userPicked = aod.backgroundOverscan === true || (!design?.importMeta && Boolean(aod.backgroundImage));
  return userPicked ? SIMPLE_BACKGROUND_OVERSCAN : 1;
}

/** FX-2658：息屏壁纸最终缩放（用户手感缩放 × 余量），与引擎/发布的 AOD 背景 zoom 同口径。 */
export function simpleAodBackgroundZoom(design) {
  const n = Number(design?.aod?.backgroundZoom);
  const base = Number.isFinite(n) && n > 0 ? n : 1;
  return Math.round(base * simpleAodBackgroundOverscan(design) * 1000) / 1000;
}

const SINGLETON_LAYER_KINDS = new Set(['time', 'steps', 'calories', 'heart', 'battery', 'slot', 'progress']);
const SPLIT_LAYER_KINDS = new Set(['steps', 'heart', 'calories', 'battery', 'slot']);

/** FX-2677：同一种元素（含拆分后的数据层/图标层各算一份）只保留第一个。
 *  以前快速连点「添加控件槽 / 电量」会在旧 state 上重复追加两层，画布/表上叠成两份；
 *  载入旧稿、预览/编译入口统一过一遍，保证每类元素只有一份。 */
export function dedupeSingletonLayers(layers) {
  if (!Array.isArray(layers)) return layers;
  const seen = new Set();
  const out = [];
  for (const layer of layers) {
    if (!layer || typeof layer !== 'object') continue;
    const kind = String(layer.kind || '');
    /* 只去重「手绘新加的层」——源模板本来就可能合法地有多个同类组件（重复 ID / 多个数据层），
       不能因为去重把源稿组件吃掉。 */
    const isSimpleLayer = layer.added === true
      || /^[A-Za-z][A-Za-z0-9]*-\d{13}-\d+$/.test(String(layer.id || ''));
    let role = '';
    if (SPLIT_LAYER_KINDS.has(kind)) role = `${kind}:${layer.iconOnly === true ? 'icon' : 'data'}`;
    else if (kind === 'date') role = `date:${String(layer.datePart || '')}`;
    else if (kind === 'weekday') role = `weekday:${String(layer.datePart || 'weekday')}`;
    else if (SINGLETON_LAYER_KINDS.has(kind)) role = kind;
    if (role && isSimpleLayer) {
      if (seen.has(role)) continue;
      seen.add(role);
    }
    out.push(layer);
  }
  return out.length === layers.length ? layers : out;
}

const clamp01 = (v, fallback = 0.5) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback;
};

const px = (v) => Math.round(Number(v) * K * 100) / 100;

const TIME_PARTS = {hours: 'hours', minutes: 'minutes'};
const NUMBER_METRICS = {steps: 'steps', calories: 'calories'};

/** FX-2630：独立数据层（步数 / 心率 / 卡路里）自选图片图标的稳定素材名（ZIP 内 assets/images/<base>.png）。 */
export function metricIconAssetBase(layer, index, kind) {
  return metricIconBase(layer, index, kind);
}
/** 设计稿 style.iconAssetId 用的引用路径（与 ImportSourceAssets 的 fileRefs 查找口径一致）。 */
export function metricIconAssetId(layer, index, kind) {
  return metricIconIdOf(layer, index, kind);
}

/** FX-2631：简易编辑器新建图层（区别于官方导入图层；旧草稿按 makeLayer 的时间戳 id 识别）。 */
export function isSimpleAddedLayer(layer) {
  if (!layer || typeof layer !== 'object') return false;
  if (layer.added === true) return true;
  return /^[A-Za-z][A-Za-z0-9]*-\d{13}-\d+$/.test(String(layer.id || ''));
}

const DATE_CONFLICT_LABEL = {month: '月', day: '日', week: '星期'};

/** FX-2634（拍案 4-A）：前景图组件（亮屏 image / foreground）不属于 AOD，跟随亮屏时跳过。 */
export function isForegroundImageLayer(layer) {
  if (!layer || typeof layer !== 'object') return false;
  const kind = String(layer.kind || '');
  if (kind === 'image') return String(layer.imageLayer || 'foreground') === 'foreground';
  if (kind === 'bgImage') return String(layer.imageLayer || 'background') === 'foreground';
  return false;
}

/** FX-2634：跟随亮屏 → 复制进 AOD 的图层（排除前景图组件）。 */
export function aodFollowLightLayers(layers) {
  return (Array.isArray(layers) ? layers : []).filter(layer => layer && !isForegroundImageLayer(layer));
}

/** FX-2675：电量自定义帧统一成 12 帧（1 张 → 12 份相同帧；2–11 张 → 循环补齐；>12 截断）。 */
export function normalizeBatteryFrames(frames) {
  const list = (Array.isArray(frames) ? frames : [])
    .map(url => String(url || '').trim())
    .filter(url => url.startsWith('data:image/'));
  if (!list.length) return [];
  if (list.length === 1) return Array(12).fill(list[0]);
  if (list.length >= 12) return list.slice(0, 12);
  const out = [];
  for (let i = 0; i < 12; i += 1) out.push(list[i % list.length]);
  return out;
}

function simpleComponentIdOfLayer(layer, index) {
  return String(layer?.id || `c${index}`).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80) || `c${index}`;
}

/** FX-2675：把简易稿里的自定义电量 12 帧按组件 id 收成一张表（预览/编译共用）。 */
export function customBatteryFramesOfDesign(design) {
  const map = new Map();
  const scan = (layers) => {
    if (!Array.isArray(layers)) return;
    layers.forEach((layer, index) => {
      if (!layer || layer.kind !== 'battery' || layer.iconOnly !== true) return;
      const frames = normalizeBatteryFrames(layer.batteryFrames);
      if (!frames.length) return;
      map.set(simpleComponentIdOfLayer(layer, index), frames);
    });
  };
  scan(design?.layers);
  if (design?.aod?.mode === 'custom') scan(design.aod.layers);
  return map;
}

/** FX-2634（拍案 8-A）：官方源模板已占用的全局日期键（month / day / week）。
 *  源稿亮屏组件 + 源稿 AOD 覆盖组件都算（AOD 会继承亮屏可见层）。 */
export function sourceGlobalDateParts(design) {
  const parts = new Set();
  const src = design && typeof design === 'object' ? design.sourceDesign : null;
  /* V2-09：V2 源快照里已显式删除的源组件不再占用全局日期键；
     否则删掉原日期层后想再加一个新日期层会被旧快照永远拦住（编译时源组件已被墓碑跳过）。 */
  const deleted = new Set(
    design && design.sourceEditModel && Array.isArray(design.sourceEditModel.deleted)
      ? design.sourceEditModel.deleted.map(String) : [],
  );
  const lists = [
    { mode: 'light', list: src && Array.isArray(src.components) ? src.components : [] },
    { mode: 'aod', list: src && src.modeOverrides && src.modeOverrides.aod && Array.isArray(src.modeOverrides.aod.components) ? src.modeOverrides.aod.components : [] },
    { mode: '', list: design && Array.isArray(design.rawComponents) ? design.rawComponents : [] },
  ];
  for (const { mode, list } of lists) {
    for (let index = 0; index < list.length; index += 1) {
      const c = list[index];
      if (!c || c.type !== 'date') continue;
      if (mode && deleted.has(sourceRefKey(mode, c.id, index))) continue;
      const b = c.binding && typeof c.binding === 'object' ? c.binding : {};
      const part = String(b.showWeekday ? 'weekday' : (b.part || ''));
      if (part === 'weekday') parts.add('week');
      else if (part === 'month' || part === 'monthDay' || part === '') {
        parts.add('month');
        if (part !== 'month') parts.add('day');
      } else if (part === 'day') parts.add('day');
    }
  }
  return parts;
}

/**
 * FX-2634：在官方源稿上再添加日期层是否会与源稿的全局日期键冲突。
 * 返回冲突的日期部件中文（如「日」「星期」）；无冲突/普通自建稿返回空串。
 */
export function sourceDateAddConflict(design, kind, extra = {}) {
  if (!design || !design.sourceDesign) return '';
  if (kind !== 'date' && kind !== 'weekday') return '';
  const existing = sourceGlobalDateParts(design);
  if (!existing.size) return '';
  const fmt = String(extra && extra.dateFormat || '').trim();
  const part = String(extra && extra.datePart || '').trim();
  const wants = new Set();
  if (kind === 'weekday' || fmt === 'weekday' || part === 'weekday') wants.add('week');
  else if (part === 'month') wants.add('month');
  else if (part === 'day') wants.add('day');
  else {
    wants.add('month');
    wants.add('day');
    if (extra && extra.showWeekday === true) wants.add('week');
  }
  return ['month', 'day', 'week'].filter((p) => wants.has(p) && existing.has(p))
    .map((p) => DATE_CONFLICT_LABEL[p]).join('/');
}

export function componentOfLayer(layer, index) {
  const kind = String(layer?.kind || '');
  let type = '';
  const binding = {};
  switch (kind) {
    case 'time': type = 'time'; break;
    case 'hours': type = 'time'; binding.part = 'hours'; break;
    case 'minutes': type = 'time'; binding.part = 'minutes'; break;
    case 'seconds': type = 'time'; binding.part = 'seconds'; break;
    case 'date': type = 'date'; break;
    case 'weekday': type = 'date'; binding.part = 'weekday'; break;
    case 'heart': type = 'heartRate'; break;
    case 'battery': type = 'battery'; break;
    case 'progress': type = 'progress'; break;
    case 'steps': type = 'number'; binding.metric = 'steps'; break;
    case 'calories': type = 'number'; binding.metric = 'calories'; break;
    case 'slot': type = 'number'; binding.metric = 'complication'; break;
    case 'text': type = 'text'; break;
    case 'shape': type = 'shape'; break;
    case 'image': type = 'image'; break;
    case 'bgImage': type = 'image'; break;
    default: return null;
  }

  const w = Math.max(0.01, clamp01(layer.w, 0.3)) * MASTER;
  const h = Math.max(0.01, clamp01(layer.h, 0.12)) * MASTER;
  const cx = clamp01(layer.x, 0.5) * MASTER;
  const cy = clamp01(layer.y, 0.5) * MASTER;

  const style = {
    fontSize: px(layer.fontSize ?? 28),
    color: String(layer.color || '#1A1A1A'),
    align: layer.align === 'left' || layer.align === 'right' ? layer.align : 'center',
    ...(layer.alignV === 'top' || layer.alignV === 'bottom' ? {alignV: layer.alignV} : null),
    fontWeight: Number(layer.fontWeight ?? 400) || 400,
  };
  if (Number(layer.strokeWidth)) {
    style.strokeWidth = px(layer.strokeWidth);
    if (layer.strokeColor) style.strokeColor = String(layer.strokeColor);
  }
  /* FX-2755：letterSpacing 是「字号的百分比比例」（-0.35～+0.25，C-LINK 同口径），不是 px；
     以前走 px() 乘了 1.716 且再被引擎当作比例使用，字距被放大/与 BIN 编译不一致。 */
  if (Number(layer.letterSpacing)) {
    style.letterSpacing = Math.max(-0.35, Math.min(0.25, Number(layer.letterSpacing)));
  }
  if (Number(layer.shadowBlur)) {
    style.shadowBlur = px(layer.shadowBlur);
    if (layer.shadowColor) style.shadowColor = String(layer.shadowColor);
    if (layer.shadowAlpha !== undefined) style.shadowAlpha = Number(layer.shadowAlpha);
  }
  if (Number(layer.glow)) {
    style.glow = px(layer.glow);
    if (layer.glowColor) style.glowColor = String(layer.glowColor);
    if (layer.glowAlpha !== undefined) style.glowAlpha = Number(layer.glowAlpha);
  }
  if (layer.iconColor) style.iconColor = String(layer.iconColor);
  if (Number(layer.iconScale) && Number(layer.iconScale) !== 1) style.iconScale = Number(layer.iconScale);
  if (Number(layer.iconOffsetX)) style.iconOffsetX = px(layer.iconOffsetX);
  if (Number(layer.iconOffsetY)) style.iconOffsetY = px(layer.iconOffsetY);
  /* FX-2630：独立数据层自选图标 —— 写进网页/引擎/编译同一套字段 style.iconGlyph / iconAssetId。
     没选图标时不写这两个键（保留源稿原有图标；新建稿缺省走引擎默认字形）。
     互斥口径：原图（iconImage）优先；显式选了图就不再写字形引用，反之亦然。
     两个引用绝不并存 —— 与 applyExplicitPatch 的替换互斥、StyleControls 的提交语义一致，
     重开持久，不会出现「既挂库字形又挂素材图」的二义性。 */
  if (kind === 'steps' || kind === 'heart' || kind === 'calories' || kind === 'battery') {
    const metricGlyph = String(layer.iconGlyph || '').trim();
    const metricHasImage = Boolean(layer.iconImage);
    const customBatteryFrames = kind === 'battery' && layer.iconOnly === true
      && normalizeBatteryFrames(layer.batteryFrames).length > 0;
    if (metricHasImage && !customBatteryFrames) {
      style.iconAssetId = metricIconAssetId(layer, index, kind);
      style.iconStyle = 'asset';
    } else if (metricGlyph && !customBatteryFrames) {
      style.iconGlyph = metricGlyph;
      style.iconStyle = 'library';
    }
    /* FX-2666：电量自选图标（图标库 / 本机图 / 官方帧）走引擎已有的「静态图标」通道：
       预览/烘焙按同一个图标槽画、百分比数字让位；没选自选图标时不写 iconMode，
       仍用原来的 12 帧电量图标。
       FX-2675：自定义 12 帧（单图自动生成 / 12 张序列帧）走 binding.iconMode='frames'，
       不再走静态图标；位置尺寸用 style.iconAt 精确落到图标层盒子（预览/编译同一份）。 */
    if (kind === 'battery') {
      if (customBatteryFrames) {
        binding.iconMode = 'frames';
        style.iconAt = {
          x: Math.round((cx - w / 2) * 100) / 100,
          y: Math.round((cy - h / 2) * 100) / 100,
          size: Math.round(h * 100) / 100,
        };
      } else if (metricGlyph || metricHasImage) {
        binding.iconMode = 'static';
      }
    }
  }
  if (Number(layer.skewX)) style.skewX = Number(layer.skewX);
  if (Number(layer.skewY)) style.skewY = Number(layer.skewY);
  if (Number(layer.italicAngle)) style.italicAngle = Number(layer.italicAngle);
  const rawFontSource = String(layer.fontSource || '');
  if (rawFontSource) style.fontSource = rawFontSource;
  /* FX-2631：简易编辑器新加的动态文字/数据层默认出随包自定义字库（Archivo），
     不再在官方源稿底包里退到内置 df_03 的 15×21 小字模（实测表上步数/心率/控件槽数字成噪点）。
     官方导入图层没有 added 标记，保持源模板字库口径不变。 */
  if (isSimpleAddedLayer(layer) && !layer.officialFont && !style.fontFamily
    && ['time', 'hours', 'minutes', 'seconds', 'date', 'weekday', 'steps', 'calories', 'heart', 'battery', 'slot', 'progress'].includes(kind)
    && (!rawFontSource || rawFontSource === 'open' || rawFontSource === 'template')) {
    style.fontSource = 'custom';
  }
  /* FX-2237：字体链路 —— 以前只写 fontId（位图字库），把 fontFamily / fontFile 丢了，
     结果 App 发布出去的稿子在服务端按默认字体重新编译（用户选了字体、装到表上却是别的字形）。
     网页 design.json 本来就认这两个字段（EditorFontStyles / DesignRenderText 都读它们）。 */
  if (layer.fontFamily) style.fontFamily = String(layer.fontFamily);
  /* 只写「字体库相对路径」；上传字体的 fontFile 是设备上的 file:/// 绝对路径，
     写进发布包服务端也读不到，反而会误导。上传字体发布这一条仍需服务端字体库能力。 */
  if (layer.fontFile && !/^(file:|\/|[A-Za-z]:[\\/])/.test(String(layer.fontFile))) {
    style.fontFile = String(layer.fontFile);
  }
  if (layer.officialFont) {
    style.officialFont = {
      id: String(layer.officialFont.id || ''),
      kind: String(layer.officialFont.kind || 'digits'),
      name: String(layer.officialFont.name || ''),
      w: Number(layer.officialFont.w) || 0,
      h: Number(layer.officialFont.h) || 0,
      /* 2026-12-15：mask/source 必须随设计稿保留，否则编译链判断不出这是导入的蒙版官方字模，
         不会按亮度转 alpha 再染成组件颜色 → 装到表上黑字/像素块。 */
      ...(layer.officialFont.mask === true ? {mask: true} : null),
      ...(layer.officialFont.recolor === true ? {recolor: true} : null),
      ...(layer.officialFont.source ? {source: String(layer.officialFont.source)} : null),
      ...(layer.officialFont.sourceDir ? {sourceDir: String(layer.officialFont.sourceDir)} : null),
    };
    style.fontSource = 'official';
  }
  if (layer.fontId) style.fontId = String(layer.fontId);
  if (layer.textGradient?.enabled) style.gradient = {from: layer.textGradient.from, to: layer.textGradient.to, angle: layer.textGradient.angle};

  if (type === 'text') binding.content = String(layer.text || '');
  if (type === 'battery') {
    /* FX-2632：源稿电池口径（showIcon/showPercent）只在图层**显式**带字段时写回，
       不再用 `!== false` 把缺失字段默认成 true 覆盖源稿（旧导入稿缺 batteryShowIcon 会让
       source 的 showIcon:false 被改回 true，预览凭空多出一个自绘电池图标）。
       简易新建层（makeLayer 带 added）仍按默认两项都显示；桥来的导入层带 batteryShow* 字段。 */
    if (layer.batteryShowPercent !== undefined) binding.showPercent = layer.batteryShowPercent !== false;
    else if (isSimpleAddedLayer(layer)) binding.showPercent = true;
    if (layer.batteryShowIcon !== undefined) binding.showIcon = layer.batteryShowIcon !== false;
    else if (isSimpleAddedLayer(layer)) binding.showIcon = true;
  }
  if ((kind === 'steps' || kind === 'heart' || kind === 'calories' || kind === 'battery') && (layer.iconGlyph || layer.iconImage)) {
    binding.showIcon = true;
  }
  /* FX-2672：拆开后的独立图标层（只画图标）与数据层（不再自带图标）。
     旧稿没有这两个字段 ⇒ 完全沿用上面的原口径。 */
  if (kind === 'steps' || kind === 'heart' || kind === 'calories' || kind === 'battery') {
    if (layer.iconOnly === true) {
      binding.iconOnly = true;
      binding.showIcon = true;
      if (kind === 'battery') binding.showPercent = false;
    } else if (layer.showIcon === false) {
      binding.showIcon = false;
    }
  }
  if (kind === 'battery' && layer.iconOnly === true) {
    /* 电量 12 帧图标尺寸按层宽（默认 0.075 屏宽）；拖大/拖小图标层即同步缩放。 */
    const scale = Math.max(0.5, Math.min(8, (Number(layer.w) || 0.075) / 0.075));
    style.iconScale = Math.round(scale * 100) / 100;
    /* FX-2675：自定义 12 帧已经有 iconAt 绝对盒子，清掉静态图标引用，避免误烘进背景。 */
    if (normalizeBatteryFrames(layer.batteryFrames).length > 0) {
      delete style.iconGlyph;
      delete style.iconAssetId;
      delete style.iconStyle;
    }
  }
  if (type === 'image' && layer.imageId) binding.imageId = String(layer.imageId);
  if (type === 'image' && (layer.imageLayer || kind === 'bgImage')) {
    binding.layer = kind === 'bgImage' ? 'background' : layer.imageLayer;
  }
  /* FX-2304：后景图是「衬于时间之下」的那一层，不能被后加的 z 顶到最上面。
     排序器（orderComponentsForPaint）也认这个形状；这里同时写一个最低 z，
     让任何按 z 读取设计稿的消费者都不会把它画在时间/指针上面。 */
  const backgroundImage = type === 'image' && binding.layer === 'background';
  if (type === 'shape') {
    binding.shape = layer.shape === 'circle' ? 'circle' : 'rect';
    if (Number(layer.radius)) binding.radius = px(layer.radius);
    if (layer.fillColor) binding.fillColor = String(layer.fillColor);
    if (Number(layer.shapeStrokeWidth)) {
      binding.strokeWidth = px(layer.shapeStrokeWidth);
      if (layer.shapeStrokeColor) binding.strokeColor = String(layer.shapeStrokeColor);
    }
  }
  if (type === 'time') {
    if (layer.showSeconds) binding.showSeconds = true;
    if (layer.showAmPmIcon === true) binding.showAmPmIcon = true;
    binding.timeFormat = layer.timeFormat === '12' ? '12' : '24';
  }
  if (type === 'date') {
    /* FX-2631：简易编辑器「12月16日 周三」组合日期走 componentsOfLayer 拆成月/日/星期 + 字面文字；
       这里把原层当作 monthDay（组合时不再把 showWeekday 当「只显示星期」）。 */
    const combinedInline = layer.kind !== 'weekday' && !layer.datePart && layer.showWeekday === true
      && layer.dateFormat && layer.dateFormat !== 'weekday';
    const part = layer.kind === 'weekday'
      ? 'weekday'
      : (layer.datePart
        || (combinedInline
          ? 'monthDay'
          : (layer.showWeekday || layer.dateFormat === 'weekday'
            ? 'weekday'
            : (layer.dateFormat ? '' : 'monthDay'))));
    if (part) binding.part = String(part);
    if (layer.monthFormat) binding.monthFormat = String(layer.monthFormat);
    if (layer.dateLabelStyle) style.labelStyle = String(layer.dateLabelStyle);
    if (layer.dateLanguage) binding.language = String(layer.dateLanguage);
    else if (isSimpleAddedLayer(layer)) binding.language = DEFAULT_DATE_LANGUAGE;
    if (layer.dateFormat) binding.dateFormat = String(layer.dateFormat);
    if (layer.showWeekday && !combinedInline) binding.showWeekday = true;
  }
  if (type === 'number' && kind === 'slot') {
    binding.controlMetrics = Array.isArray(layer.slotMetrics) ? layer.slotMetrics.map(String) : ['steps', 'heartRate', 'calories'];
    binding.controlPreview = String(layer.slotPreview || 'steps');
    /* FX-2675（站长：控件槽前面默认就应该有一个图标）：手绘控件槽默认显示图标；
       只有显式关闭（slotShowIcon === false）才写 showIcon:false。源稿导入槽旧稿缺字段也按显示。 */
    binding.showIcon = layer.slotShowIcon !== false;
    /* FX-2672：控件槽拆出的独立图标层只写图标键（control_*_icon / _pos），数字键由数据层写。 */
    if (layer.iconOnly === true) {
      binding.iconOnly = true;
      binding.showIcon = true;
    }
    /* FX-2237am：导入稿的逐项矩形 / 图标原样写回（Link 的 control_<metric>_{rect,icon,icon_pos}）。
       盒子没被挪动才写回；挪过就按新盒子重算，避免「拖了却弹回原处」。 */
    const src = layer.slotSource;
    const sameSourceBox = Boolean(src && src.box) && (() => {
      const tol = 1.2;
      return Math.abs(w - Number(src.box.w || 0)) <= tol &&
        Math.abs(h - Number(src.box.h || 0)) <= tol &&
        Math.abs(cx - (Number(src.box.x || 0) + Number(src.box.w || 0) / 2)) <= tol &&
        Math.abs(cy - (Number(src.box.y || 0) + Number(src.box.h || 0) / 2)) <= tol;
    })();
    /* FX-2237bv：导入稿的控件槽官方图标要能跟着走（预览 + 发布）。
       约定：图标素材 id = `sloticons:<层 id>:<指标>`，发布时把字节写到这个 id 下。 */
    if (layer.slotIcons && typeof layer.slotIcons === 'object') {
      const icons = {};
      for (const [metric, spec] of Object.entries(layer.slotIcons)) {
        if (!spec || typeof spec !== 'object') continue;
        /* 互斥口径同独立数据层：素材图（spec.image）优先；显式选图就不再挂库字形，
           两者不并存（重开持久，二义性消除）。 */
        const slotImage = typeof spec.image === 'string' && spec.image ? spec.image : '';
        const slotGlyph = typeof spec.icon === 'string' && spec.icon && !slotImage ? spec.icon : '';
        /* 2026-12-26（拖动时图标会自己变大变小 / 和「大小」滑杆对不上）：
           `iconAt` 是 800 母版的**绝对坐标 + 固定尺寸**，只该给「原封没动过的源包数据层」保留。
           · 独立图标层（iconOnly）：盒子本身就是图标盒 —— 绝不写 iconAt，否则残留的源包 x/y/size
             会盖掉图层盒子，预览和编译（编译按盒子算）两套尺寸；
           · 数据层挪过位置/大小：也不再写旧 iconAt，改为跟着图层盒子走。 */
        const keepSourceIconAt =
          layer.iconOnly !== true &&
          (!src || (sameSourceBox && Array.isArray(src.slots) && src.slots.length > 0));
        const entry = {
          ...(slotGlyph ? {iconGlyph: slotGlyph} : null),
          ...(typeof spec.color === 'string' && spec.color ? {color: spec.color} : null),
          ...(slotImage ? {iconAssetId: slotIconKey(layer, metric, slotImage, index)} : null),
          /* FX-2656：layer.slotIcons 是简易画布 466 坐标（bridge 乘过 geomScale=466/800），
             而 `style.controlIcons[].iconAt` 是 800 母版坐标（DesignRender 按 master 绘制）。
             以前直接抄 ⇒ 槽图标缩到 0.58 倍、位置左移盖在数字上。这里乘回 K=800/466。 */
          ...(keepSourceIconAt &&
          Number.isFinite(Number(spec.x)) && Number.isFinite(Number(spec.y)) && Number(spec.size) > 0
            ? {iconAt: {x: Math.round(Number(spec.x) * K * 100) / 100, y: Math.round(Number(spec.y) * K * 100) / 100, size: Math.round(Number(spec.size) * K * 100) / 100}}
            : null),
        };
        if (Object.keys(entry).length) icons[metric] = entry;
      }
      if (Object.keys(icons).length) style.controlIcons = icons;
    }
    if (src && Array.isArray(src.slots) && src.slots.length && src.box) {
      if (sameSourceBox) {
        binding.controlSlots = JSON.parse(JSON.stringify(src.slots));
      } else {
        /* V2 10：挪动控件槽盒子只作废逐槽旧矩形（让编译按新 box 算 rect），
           槽位身份/图标原件（slot.icon）仍是源元数据，不能因一次移动被删掉或误判成替换图。 */
        binding.controlSlots = JSON.parse(JSON.stringify(src.slots)).map((slot) => {
          if (slot && typeof slot === 'object') delete slot.rect;
          return slot;
        });
      }
    }
  }

  return {
    id: String(layer.id || `c${index}`).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80) || `c${index}`,
    type,
    name: String(layer.name || kind || type).slice(0, 60),
    box: {
      x: Math.round((cx - w / 2) * 100) / 100,
      y: Math.round((cy - h / 2) * 100) / 100,
      w: Math.round(w * 100) / 100,
      h: Math.round(h * 100) / 100,
    },
    rotation: Number(layer.rotation || 0),
    opacity: layer.opacity === undefined ? 1 : Math.min(1, Math.max(0, Number(layer.opacity))),
    visible: layer.visible !== false,
    locked: false,
    z: backgroundImage ? -1 : index,
    style,
    binding,
  };
}

/**
 * FX-2704：12 小时制的 AM/PM 后缀只属于「整段时间的最后一个数字部件」
 * （秒 > 分 > 时；单层 hourMinute 不动）。旧稿把 showAmPmIcon 写在 hours 上，
 * 预览/编译就会把 PM 画在小时后面、压住冒号/分钟（真机与预览都出现 `03PM08`）。
 * 这里纯函数幂等迁移：小时只保留 12 小时取模，标记与 timeFormat 一起移到最后一层。
 */
export function normalizeTimeAmPmOwnership(design) {
  if (!design || typeof design !== 'object') return design;
  const normalizeList = (layers) => {
    if (!Array.isArray(layers)) return layers;
    const parts = layers.filter((layer) => layer && ['hours', 'minutes', 'seconds'].includes(String(layer.kind || '')));
    if (!parts.some((layer) => layer.kind === 'hours') || !parts.some((layer) => layer.kind === 'minutes')) return layers;
    const flagged = parts.filter((layer) => layer.showAmPmIcon === true);
    const has12 = parts.some((layer) => layer.timeFormat === '12');
    if (!flagged.length && !has12) return layers;
    const ownerKind = parts.some((layer) => layer.kind === 'seconds') ? 'seconds' : 'minutes';
    const owner = parts.find((layer) => layer.kind === ownerKind);
    if (!owner) return layers;
    let changed = false;
    const nextLayers = layers.map((layer) => {
      if (!layer || !parts.includes(layer)) return layer;
      const isOwner = layer === owner;
      const wantFlag = isOwner ? (flagged.length > 0 || layer.showAmPmIcon === true) : false;
      const wantFormat = has12 ? '12' : layer.timeFormat;
      const flagSame = Boolean(layer.showAmPmIcon === true) === wantFlag;
      const formatSame = layer.timeFormat === wantFormat;
      if (flagSame && formatSame) return layer;
      changed = true;
      const next = {...layer, timeFormat: wantFormat};
      if (wantFlag) next.showAmPmIcon = true;
      else delete next.showAmPmIcon;
      return next;
    });
    return changed ? nextLayers : layers;
  };
  const layers = normalizeList(design.layers);
  const aodLayers = design.aod && typeof design.aod === 'object' ? normalizeList(design.aod.layers) : undefined;
  if (layers === design.layers && aodLayers === design.aod?.layers) return design;
  return {
    ...design,
    layers,
    ...(design.aod && typeof design.aod === 'object'
      ? {aod: {...design.aod, ...(aodLayers !== undefined ? {layers: aodLayers} : null)}}
      : null),
  };
}

/**
 * FX-2666（站长：「添加年月日为什么要后面加上月/日那种中文？逻辑完全跟 Link 一致」）：
 * Link 的日期样式只有数字月/日 + 分隔符 + 星期文字（如 12/07、周日、12/07 周日），
 * 不会在画面里塞「月」「日」中文字面层。旧简易稿的 MM月DD日 / YYYY年MM月DD日 统一按
 * 斜杠口径收口，新加日期的默认格式也是 MM/DD。
 */
export function normalizeSimpleDateFormat(value) {
  const raw = String(value || '').trim();
  if (!raw) return 'MM/DD';
  if (raw === 'weekday') return 'weekday';
  let out = raw
    .replace(/YYYY年/g, 'YYYY/')
    .replace(/MM月/g, 'MM/')
    .replace(/DD日/g, 'DD');
  if (/[年月日]/.test(out)) out = out.replace(/[年月日]/g, '/');
  out = out.replace(/\/{2,}/g, '/').replace(/^\/+|\/+$/g, '');
  return out || 'MM/DD';
}

/**
 * FX-2691：判断一个引擎组件 id 是否属于某个简易图层。
 * 除同名组件外，简易日期会拆成 `<layerId>-month` / `-day` / `-weekday` / `-litN`
 * （见 componentsOfLayer / isolateDesignLayer）。拖动「挖掉选中层」的底图必须把这些
 * 派生组件一起隐藏，否则底图里还烤着旧位置的日期，拖动时会出现「框走了、元素留在原地」。
 */
export function componentBelongsToLayer(componentId, layerId) {
  const cid = String(componentId ?? '');
  const rawId = String(layerId ?? '').trim();
  if (!cid || !rawId) return false;
  if (cid === rawId) return true;
  const safe = rawId.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80);
  const bases = [rawId, safe];
  const short = safe.slice(0, 60);
  if (short && short !== safe) bases.push(short);
  for (const base of bases) {
    if (!base) continue;
    if (cid === base) return true;
    if (!cid.startsWith(base)) continue;
    if (/^-(month|day|weekday|lit\d+)$/.test(cid.slice(base.length))) return true;
  }
  return false;
}

/**
 * FX-2631：一个简易图层 → 引擎组件（通常 1 个；简易编辑器带格式的日期会拆成
 * 月/日/星期 + 分隔符 / 等静态字面层，因为固件日期只有 month / day / week 三组键，
 * 不能在一个 date 组件里同时输出「12/07 周日」）。
 */
export function componentsOfLayer(layer, index) {
  if (!layer) return [];
  const kind = String(layer.kind || '');
  if (kind !== 'date' || layer.datePart || !isSimpleAddedLayer(layer)) {
    const one = componentOfLayer(layer, index);
    return one ? [one] : [];
  }
  const fmt = normalizeSimpleDateFormat(layer.dateFormat);
  if (fmt === 'weekday') {
    const one = componentOfLayer(layer, index);
    return one ? [one] : [];
  }
  const units = [];
  const isCjk = (ch) => /[\u2e80-\u9fff\uf900-\ufaff]/.test(ch);
  for (let i = 0; i < fmt.length;) {
    if (fmt.startsWith('YYYY', i)) { units.push({type: 'year', em: 2.4}); i += 4; continue; }
    if (fmt.startsWith('MM', i)) { units.push({type: 'month', em: 1.32}); i += 2; continue; }
    if (fmt.startsWith('DD', i)) { units.push({type: 'day', em: 1.32}); i += 2; continue; }
    const ch = fmt[i];
    if (ch === ' ') { units.push({type: 'gap', em: 0.35}); i += 1; continue; }
    units.push({type: 'text', text: ch, em: isCjk(ch) ? 1.0 : (ch === '/' || ch === '-' || ch === '.' ? 0.42 : 0.58)});
    i += 1;
  }
  if (!units.some((u) => u.type === 'month' || u.type === 'day')) {
    units.length = 0;
    units.push({type: 'month', em: 1.32}, {type: 'text', text: '/', em: 0.42}, {type: 'day', em: 1.32});
  }
  if (layer.showWeekday) units.push({type: 'gap', em: 0.35}, {type: 'weekday', em: 2.15});

  const fsMaster = px(layer.fontSize ?? 24);
  const totalW = units.reduce((sum, u) => sum + u.em * fsMaster, 0);
  const hNorm = clamp01(layer.h, 0.12);
  const cx = clamp01(layer.x, 0.5) * MASTER;
  const cy = clamp01(layer.y, 0.5) * MASTER;
  let cursor = cx - totalW / 2;
  const baseId = String(layer.id || `date${index}`).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 60);
  const language = String(layer.dateLanguage || DEFAULT_DATE_LANGUAGE);
  const out = [];
  let textSlot = 0;
  for (const u of units) {
    const uw = u.em * fsMaster;
    const centerX = cursor + uw / 2;
    const x = centerX / MASTER;
    const w = Math.max(0.01, uw / MASTER);
    const h = hNorm;
    if (u.type === 'month' || u.type === 'day') {
      const built = componentOfLayer({
        ...layer, id: `${baseId}-${u.type}`, kind: 'date', x, y: cy / MASTER, w, h,
        datePart: u.type, dateFormat: undefined, showWeekday: false, dateLanguage: language,
      }, index);
      if (built) out.push(built);
    } else if (u.type === 'weekday') {
      const built = componentOfLayer({
        ...layer, id: `${baseId}-weekday`, kind: 'weekday', x, y: cy / MASTER, w, h,
        datePart: 'weekday', dateFormat: undefined, showWeekday: true, dateLanguage: language,
      }, index);
      if (built) out.push(built);
    } else if (u.type === 'text') {
      const built = componentOfLayer({
        ...layer, id: `${baseId}-lit${textSlot++}`, kind: 'text', text: u.text,
        x, y: cy / MASTER, w, h, datePart: undefined, dateFormat: undefined, showWeekday: false,
      }, index);
      if (built) out.push(built);
    }
    /* gap / year：只推进游标；简易日期选项不用年份（需要时由年月日多层表达）。 */
    cursor += uw;
  }
  if (out.length) return out;
  const one = componentOfLayer(layer, index);
  return one ? [one] : [];
}

/**
 * FX-2673（站长：控件槽图标 / 控件槽肯定是覆盖于时间之上的，表盘没有图层概念、不给用户留改层级入口）：
 * 手绘控件槽（含拆出的独立图标层）在绘制序里一律抬到所有组件之上，不管它是先加还是后加。
 * 源包导入的控件槽带 binding.controlSlots，保留源稿 z 不动。
 */
function raiseControlSlotsAboveTime(list) {
  if (!Array.isArray(list) || !list.length) return;
  const isHandDrawnSlot = (c) => Boolean(c)
    && String(c.type || '') === 'number'
    && String(c.binding?.metric || '') === 'complication'
    && !Array.isArray(c.binding?.controlSlots);
  if (!list.some(isHandDrawnSlot)) return;
  const maxZ = list.reduce((max, c) => {
    const z = Number(c?.z);
    return Number.isFinite(z) ? Math.max(max, z) : max;
  }, -Infinity);
  const base = Number.isFinite(maxZ) ? maxZ : 0;
  let k = 0;
  for (const c of list) {
    if (!isHandDrawnSlot(c)) continue;
    c.z = base + 1 + k;
    k += 1;
  }
}

/**
 * @param {object} design App 的 EditorDesign
 * @param {{name?:string, author?:string, targetId?:string, allowEmptyComponents?:boolean}} options
 * @returns {{ok:boolean, design?:object, backgroundAsset?:boolean, imageIds:string[], message?:string}}
 */
export function designJsonFromEditor(design, options = {}) {
  if (!design || !Array.isArray(design.layers)) return {ok: false, message: '没有可发布的设计'};
  design = normalizeTimeAmPmOwnership(design);

  const components = [];
  const imageIds = [];
  /* 2026-12-26：拆出来的控件槽独立图标层若 slotIcons 为空（旧稿/先建后选），回退同屏数据层的
     slotIcons/slotPreview —— 否则整帧有图标、拖动透明切片里退回引擎默认实心图标（拖动时图标变大/变样）。 */
  const slotIconSourceOf = (list, iconLayer) => {
    if (!iconLayer || iconLayer.kind !== 'slot' || iconLayer.iconOnly !== true) return iconLayer;
    if (iconLayer.slotIcons && Object.keys(iconLayer.slotIcons).length) return iconLayer;
    const data = (Array.isArray(list) ? list : []).find(l => l && l.kind === 'slot' && l.iconOnly !== true
      && l.visible !== false && l.slotIcons && Object.keys(l.slotIcons).length);
    if (!data) return iconLayer;
    return {...iconLayer, slotIcons: JSON.parse(JSON.stringify(data.slotIcons)), slotPreview: iconLayer.slotPreview || data.slotPreview};
  };
  dedupeSingletonLayers(design.layers).forEach((rawLayer, index) => {
    const layer = slotIconSourceOf(design.layers, rawLayer);
    if (!layer || layer.visible === false) return;
    for (const built of componentsOfLayer(layer, index)) {
      if (!built) continue;
      if (built.binding?.imageId && !imageIds.includes(built.binding.imageId)) imageIds.push(built.binding.imageId);
      components.push(built);
    }
  });
  /* 编辑器要「只渲染背景、元素交给矢量叠加层画」时会传 allowEmptyComponents：
     这时没有任何组件也是合法的（否则拿不到背景图，画布会退回整张矢量）。 */
  if (!components.length && !options.allowEmptyComponents) return {ok: false, message: '这一版没有任何可发布的元素'};

  const palette = Array.isArray(design.palette) ? design.palette : ['#101418', '#F5F5F5'];
  const background = {color: String(palette[0] || '#101418'), opacity: 1};
  let backgroundAsset = false;
  if (design.backgroundImage) {
    background.imageId = 'bgphoto';
    backgroundAsset = true;
    background.zoom = simpleBackgroundZoom(design);
  }
  if (Number(design.backgroundX)) background.offsetX = Math.round(Number(design.backgroundX) * MASTER);
  if (Number(design.backgroundY)) background.offsetY = Math.round(Number(design.backgroundY) * MASTER);

  const out = {
    version: 1,
    background,
    components,
    /* 2026-12-15：导入稿的来源信息（源模板 ID / 源配置原文）随简易编辑器设计稿继续传递，
       否则 simple 编译链拿不到 srcTemplateId，模板底稿回退与完整编辑器不一致。 */
    ...(design.importMeta && typeof design.importMeta === 'object'
      ? {importMeta: JSON.parse(JSON.stringify(design.importMeta))}
      : null),
  };
  /* FX-2237bv：未建模组件（指针等）原样带回网页 design（预览与发布都还能画）。 */
  const rawComponents = Array.isArray(design.rawComponents) ? design.rawComponents : [];
  if (rawComponents.length) {
    const ids = new Set(components.map((c) => String(c.id || '')));
    const extra = rawComponents.filter((c) => c && c.id && !ids.has(String(c.id)));
    if (extra.length) out.components = [...extra, ...components];
  }
  /* FX-2673：手绘控件槽（数据层 + 独立图标层）永远画在时间之上。 */
  raiseControlSlotsAboveTime(out.components);

  if (design.aod && design.aod.mode === 'custom' && Array.isArray(design.aod.layers)) {
    const known = new Set(components.map((c) => c.id));
    const aodComponents = [];
    dedupeSingletonLayers(design.aod.layers).forEach((layer, index) => {
      if (!layer) return;
      const id = String(layer.id || `aod${index}`).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80) || `aod${index}`;
      const isKnown = known.has(id);
      /* AOD 专属且已隐藏：不用出现在覆盖里。亮屏已有的 id 必须留着，才能把「在息屏隐藏」传到引擎。 */
      if (!isKnown && layer.visible === false) return;
      /* ⚠ 2026-12-14（站长：「息屏元素没有采用上一层，反而是重新给了一套字体」）：
         以前亮屏已有的 id 只写 `{id}` —— 那等于「完全跟随」，**在息屏里改的字号/颜色/位置全部丢失**；
         而 AOD 专属 id 又是完整对象 ⇒ 引擎在亮屏组件之上再叠一套，出现双层字/字体变大。
         现在一律写完整覆盖（同 id = 覆盖原组件；新 id = 息屏专属组件），两种形状都对。 */
      const builtList = componentsOfLayer(layer, index);
      if (builtList.length) {
        for (const built of builtList) {
          if (built.binding?.imageId && !imageIds.includes(built.binding.imageId)) imageIds.push(built.binding.imageId);
          /* FX-2704：同 id 的 AOD 覆盖是完整一层；亮屏组件有、这层没有的 style/binding 键
             必须写成 null 显式清掉（例如息屏换掉官方字模/开源字体、关掉描边）。
             否则 applyModeOverrides 合并时会从亮屏继承回来，预览和真机都还是旧样式/旧字体。 */
          const baseComp = components.find((c) => String(c?.id || '') === String(built.id || ''));
          if (baseComp) {
            const nextStyle = {...(built.style || {})};
            let styleChanged = false;
            for (const key of Object.keys(baseComp.style || {})) {
              if (!Object.prototype.hasOwnProperty.call(nextStyle, key)) {
                nextStyle[key] = null;
                styleChanged = true;
              }
            }
            if (styleChanged) built.style = nextStyle;
            const nextBinding = {...(built.binding || {})};
            let bindingChanged = false;
            for (const key of Object.keys(baseComp.binding || {})) {
              if (!Object.prototype.hasOwnProperty.call(nextBinding, key)) {
                nextBinding[key] = null;
                bindingChanged = true;
              }
            }
            if (bindingChanged) built.binding = nextBinding;
          }
          aodComponents.push(built);
        }
      } else if (isKnown) {
        aodComponents.push({id});
      }
    });
    raiseControlSlotsAboveTime(aodComponents);
    /* V2-14：自建稿的息屏是独立一套布局（与参考 C-LINK 的 AOD mode state 一致）：
       亮屏已有、但息屏里没出现的组件必须在覆盖里显式隐藏。
       否则「息屏清空 / 只留部分元素」会从 applyModeOverrides 漏回全部亮屏层，
       预览（buildWizardPayload 的 hiddenBase）和编译（designJsonFromEditor）口径不一致。 */
    if (Array.isArray(out.components)) {
      const covered = new Set(aodComponents.map((item) => String(item?.id || '')));
      for (const comp of out.components) {
        const id = String(comp?.id || '');
        if (id && !covered.has(id)) {
          covered.add(id);
          aodComponents.push({id, visible: false});
        }
      }
    }
    /* FX-2657：息屏默认纯黑；只有用户看过烧屏强提醒并确认后才会写 `aod.backgroundImage`。
       有图时显式用专属 imageId（不继承亮屏背景）；没图时仍然写 imageId:null（FX-2322）。 */
    const aodBgImage = design.aod && typeof design.aod === 'object' && typeof design.aod.backgroundImage === 'string'
      ? String(design.aod.backgroundImage).trim()
      : '';
    out.modeOverrides = {
      aod: {
        /* FX-2322：简易编辑器的息屏只有纯色底 —— 必须显式 imageId:null，否则
           applyModeOverrides 会把亮屏壁纸照片合并进息屏，看起来像壁纸位置/内容全乱了。 */
        background: aodBgImage
          ? {
              color: '#000000',
              opacity: 1,
              imageId: AOD_BG_IMAGE_ID,
              zoom: simpleAodBackgroundZoom(design),
              offsetX: Math.round((Number(design.aod.backgroundX) || 0) * MASTER),
              offsetY: Math.round((Number(design.aod.backgroundY) || 0) * MASTER),
            }
          : {color: String(design.aod.backgroundColor || '#000000'), opacity: 1, imageId: null},
        components: aodComponents,
      },
    };
  }

  return {ok: true, design: out, backgroundAsset, imageIds};
}

const DELETE_FIELD = Symbol('delete-field');
/* FX-2714：源稿组件可能继承一整套多语言/槽位/AOD 字模（langFonts / slotFonts / aodFont…）。
   用户换了新官方字模或开源字体后，这些旧 fontId / sourceDir / 角色字体继续留着，
   预览会按旧 langFonts 合并、编译又把 *_font 换回旧 sourceDir，表现就是
   「预览是新字体、装到表上变回源模板小字」。只清字体引用，保留 langRects 等布局字段。 */
const INHERITED_ROLE_FONT_KEYS = ['langFonts', 'slotFonts', 'slotFontDirs', 'aodFont', 'aodFontId'];
function clearInheritedRoleFonts(style) {
  if (!style || typeof style !== 'object') return;
  for (const key of INHERITED_ROLE_FONT_KEYS) delete style[key];
}
function mergeOfficialFont(style, compStyle, nextOfficial) {
  const prev = compStyle?.officialFont && typeof compStyle.officialFont === 'object'
    ? compStyle.officialFont : null;
  if (nextOfficial && typeof nextOfficial === 'object') {
    const prevId = String(prev?.id || '');
    const nextId = String(nextOfficial.id || '');
    const sameId = Boolean(prev && prevId && prevId === nextId);
    const out = {...(sameId ? prev : {}), ...nextOfficial};
    /* FX-2714：只有还是同一套源字模时才继承旧 sourceDir；换了字库 id 必须丢掉旧目录，
       否则编译在源/目标同分辨率时会把新字模换回源模板那套小字。 */
    if (!sameId) delete out.sourceDir;
    style.officialFont = out;
    if (!sameId) clearInheritedRoleFonts(style);
    return;
  }
  delete style.officialFont;
  clearInheritedRoleFonts(style);
}

function sameJsonValue(a, b) {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameJsonValue(a[i], b[i])) return false;
    return true;
  }
  const ak = Object.keys(a);
  const bk = Object.keys(b);
  if (ak.length !== bk.length) return false;
  for (const key of ak) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (!sameJsonValue(a[key], b[key])) return false;
  }
  return true;
}

function copyJsonValue(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function diffExplicitPatch(base, current) {
  const patch = {};
  if (!base || !current) return patch;
  for (const key of ['name', 'rotation', 'opacity', 'visible']) {
    if (current[key] !== undefined && !sameJsonValue(base[key], current[key])) patch[key] = copyJsonValue(current[key]);
  }
  const box = {};
  if (current.box && typeof current.box === 'object') {
    for (const key of ['x', 'y', 'w', 'h']) {
      if (current.box[key] !== undefined && !sameJsonValue(base.box?.[key], current.box[key])) box[key] = current.box[key];
    }
  }
  if (Object.keys(box).length) patch.box = box;
  const diffSection = (baseObj, curObj) => {
    const out = {};
    const b = baseObj && typeof baseObj === 'object' ? baseObj : {};
    const c = curObj && typeof curObj === 'object' ? curObj : {};
    for (const key of new Set([...Object.keys(b), ...Object.keys(c)])) {
      if (sameJsonValue(b[key], c[key])) continue;
      if (Object.prototype.hasOwnProperty.call(c, key)) out[key] = copyJsonValue(c[key]);
      else out[key] = DELETE_FIELD;
    }
    return out;
  };
  const style = diffSection(base.style, current.style);
  if (Object.keys(style).length) patch.style = style;
  const binding = diffSection(base.binding, current.binding);
  if (Object.keys(binding).length) patch.binding = binding;
  return patch;
}

function applyExplicitPatch(comp, patch) {
  if (!patch || !Object.keys(patch).length) return comp;
  const merged = {...comp};
  for (const key of ['name', 'rotation', 'opacity', 'visible']) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) merged[key] = patch[key];
  }
  if (patch.box) merged.box = {...(comp.box || {}), ...patch.box};
  if (patch.style) {
    merged.style = {...(comp.style || {})};
    // A missing source image may have been absent from the projected baseline.
    // Only an explicit replacement should invalidate its original binding.
    if (typeof patch.style.iconGlyph === 'string' && patch.style.iconGlyph &&
        patch.style.iconGlyph !== DELETE_FIELD) delete merged.style.iconAssetId;
    if (typeof patch.style.iconAssetId === 'string' && patch.style.iconAssetId &&
        patch.style.iconAssetId !== DELETE_FIELD) delete merged.style.iconGlyph;
    for (const [key, value] of Object.entries(patch.style)) {
      if (value === DELETE_FIELD) {
        if (key === 'officialFont') mergeOfficialFont(merged.style, comp.style, null);
        else delete merged.style[key];
        continue;
      }
      if (key === 'officialFont') {
        mergeOfficialFont(merged.style, comp.style, value);
      } else if (key === 'controlIcons') {
        merged.style.controlIcons = {
          ...(comp.style?.controlIcons && typeof comp.style.controlIcons === 'object' ? comp.style.controlIcons : {}),
          ...(value || {}),
        };
      } else {
        merged.style[key] = value;
      }
    }
    /* FX-2714：切到开源/上传字体后，不能再留着源组件的官方字模/角色字模/字库 id。 */
    if (patch.style.fontSource === 'open' || patch.style.fontSource === 'upload'
      || (!merged.style.officialFont && (patch.style.officialFont === DELETE_FIELD || patch.style.fontId === DELETE_FIELD))) {
      clearInheritedRoleFonts(merged.style);
      if (merged.style.fontSource === 'open' || merged.style.fontSource === 'upload') delete merged.style.fontId;
    }
  }
  if (patch.binding) {
    merged.binding = {...(comp.binding || {})};
    for (const [key, value] of Object.entries(patch.binding)) {
      if (value === DELETE_FIELD) delete merged.binding[key];
      else merged.binding[key] = value;
    }
    if (Array.isArray(merged.binding.controlSlots) && patch.style?.controlIcons) {
      const chosenIcons = merged.style?.controlIcons && typeof merged.style.controlIcons === 'object'
        ? merged.style.controlIcons : {};
      for (const slot of merged.binding.controlSlots) {
        const chosen = slot && chosenIcons[String(slot.id || '')];
        if (chosen && (chosen.iconGlyph || chosen.iconAssetId)) delete slot.icon;
      }
    }
  }
  return merged;
}

/* 亮屏 / 息屏共用的 legacy（V1 简化模型）合并：把图层改动叠加回源组件。
   抽出这一份之前，AOD 分支内联复制了同一套 box/style/binding/controlIcons 合并，
   两处各写一遍就是指令里说的「重复转换」；现在只有这一个实现，两边复用。 */
function mergeLegacyInto(comp, layer, index, styleKeys) {
  const simp = componentOfLayer(layer, index) || {};
  const merged = {...comp};
  if (simp.box) merged.box = {...(comp.box || {}), ...simp.box};
  merged.style = {...(comp.style || {})};
  if (simp.style && typeof simp.style === 'object') {
    for (const key of styleKeys) if (key in simp.style) merged.style[key] = simp.style[key];
    if (simp.style.officialFont) {
      /* FX-2714：同一套源字模才保留 sourceDir；换字库 id 时丢掉旧目录并清掉旧
         langFonts/slotFonts/aodFont，预览和编译都只认新字模。 */
      mergeOfficialFont(merged.style, comp.style, simp.style.officialFont);
    } else if (simp.style.fontSource === 'open' || simp.style.fontSource === 'upload') {
      mergeOfficialFont(merged.style, comp.style, null);
      delete merged.style.fontId;
    }
    if (simp.style.controlIcons && typeof simp.style.controlIcons === 'object') {
      merged.style.controlIcons = {
        ...(comp.style?.controlIcons && typeof comp.style.controlIcons === 'object' ? comp.style.controlIcons : {}),
        ...simp.style.controlIcons,
      };
    }
  }
  if (layer.kind === 'steps' || layer.kind === 'heart' || layer.kind === 'calories' || layer.kind === 'battery') {
    if (simp.style?.iconGlyph) merged.style.iconGlyph = simp.style.iconGlyph; else delete merged.style.iconGlyph;
    if (simp.style?.iconAssetId) merged.style.iconAssetId = simp.style.iconAssetId; else delete merged.style.iconAssetId;
    if (simp.style?.iconStyle) merged.style.iconStyle = simp.style.iconStyle; else delete merged.style.iconStyle;
  }
  if (simp.binding && typeof simp.binding === 'object') {
    merged.binding = {...(comp.binding || {})};
    for (const key of ['showSeconds', 'showAmPmIcon', 'timeFormat', 'dateFormat', 'showWeekday', 'showPercent', 'showIcon', 'controlMetrics', 'controlPreview', 'controlIcons', 'part', 'monthFormat', 'language']) {
      if (!(key in simp.binding)) continue;
      merged.binding[key] = simp.binding[key];
    }
    /* FX-2666：电量自选图标走 binding.iconMode='static'；清回默认图标时也要把它删掉。 */
    if (layer.kind === 'battery') {
      if (simp.binding.iconMode) merged.binding.iconMode = simp.binding.iconMode;
      else delete merged.binding.iconMode;
    }
    if (Array.isArray(merged.binding?.controlSlots)) {
      const chosenIcons = merged.style?.controlIcons && typeof merged.style.controlIcons === 'object'
        ? merged.style.controlIcons : {};
      for (const slot of merged.binding.controlSlots) {
        const chosen = slot && chosenIcons[String(slot.id || '')];
        if (chosen && (chosen.iconGlyph || chosen.iconAssetId)) delete slot.icon;
      }
    }
  }
  merged.visible = comp.visible !== false && layer.visible !== false;
  if (layer.opacity !== undefined) merged.opacity = layer.opacity;
  if (layer.rotation !== undefined) merged.rotation = layer.rotation;
  return merged;
}

function mergeLegacyComponent(comp, layer, index, styleKeys) {
  return mergeLegacyInto(comp, layer, index, styleKeys);
}

/**
 * 官方导入稿的简易编辑器：把简化图层改动叠加回源稿（未建模组件/多语言字模/槽位字模保留）。
 * 2026-12-16：预览与编译共用这一份混合稿 —— 以前只有编译叠回源稿，预览仍用简化图层，
 * 导致背景里烧好的图标被引擎再画一套、天气/电量/槽位图标错位或消失（Link 不会出现）。
 */
const sourceDesignJsonCache = new WeakMap();
export function buildHybridDesignFromSource(design) {
  const src = design && typeof design === 'object' ? design.sourceDesign : null;
  if (!src || typeof src !== 'object' || !Array.isArray(src.components)) return null;
  design = normalizeTimeAmPmOwnership(design);
  /* FX-PERF（26.12.25）：源稿对象在一次编辑生命周期内不变，缓存 JSON 文本避免每次滑杆/拖动都重新 stringify。 */
  let srcJson = sourceDesignJsonCache.get(src);
  if (!srcJson) {
    srcJson = JSON.stringify(src);
    sourceDesignJsonCache.set(src, srcJson);
  }
  const hybrid = JSON.parse(srcJson);
  const modelVersion = Number(design?.sourceEditModel?.version || 0);
  const hasV2 = modelVersion >= SOURCE_EDIT_MODEL_VERSION;
  const deleted = new Set((Array.isArray(design?.sourceEditModel?.deleted) ? design.sourceEditModel.deleted : []).map(String));
  const hiddenAod = new Set((Array.isArray(design?.sourceEditModel?.hiddenAod) ? design.sourceEditModel.hiddenAod : []).map(String));
  const modeled = new Set((Array.isArray(design.sourceModeledIds) ? design.sourceModeledIds : []).map(String));
  const layers = dedupeSingletonLayers(Array.isArray(design.layers) ? design.layers : []);
  const raw = Array.isArray(design.rawComponents) ? design.rawComponents : [];
  const rawIds = new Set(raw.map((c) => String(c?.id || '')));
  const sourceIds = new Set((hybrid.components || []).map((c) => String(c?.id || '')));
  /* FX-2677：用户新加的控件槽 / 电量层（没有 sourceRef、id 也不是源组件）要**替换**源稿里同类的
     控件槽 / 电量组件，而不是叠成两份 —— 固件同一时刻只显示一个控件槽、一套电量键，
     叠在一起还会让预览里旧组件压住新组件（看起来换了图标/字体完全没变）。 */
  const isNewSimpleDataLayer = (layer, kind) => Boolean(layer)
    && layer.kind === kind && layer.iconOnly !== true
    && !layer.sourceRef && !sourceIds.has(String(layer.id || ''));
  const hasNewSlot = layers.some((layer) => isNewSimpleDataLayer(layer, 'slot'));
  const hasNewBattery = layers.some((layer) => isNewSimpleDataLayer(layer, 'battery'));
  /* FX-2681（站长：控件槽/步数/心率装上表缩小非常多，官方字模时钟/分钟正常）：
     在导入的官方模板上**新加**的步数 / 卡路里 / 心率层以前只往 hybrid 里追加，源稿里同指标的
     旧组件（例如模板自带 17×28 小字模的 c_number_4）还留着 —— 预绘画两套、编译写配置时
     源组件先占住 `step_*` / `heartreate_level_*` 键，新层的 rect/字模（f_steps/f_heart）根本
     没进 config；表上显示的是源稿那套小字。这里与控件槽/电量同一口径：用户新加的数据层
     替换源稿里同类指标的旧组件。只认「新加的层」（无 sourceRef、id 不在源稿），编辑源层不受影响。 */
  const hasNewSteps = layers.some((layer) => isNewSimpleDataLayer(layer, 'steps'));
  const hasNewCalories = layers.some((layer) => isNewSimpleDataLayer(layer, 'calories'));
  const hasNewHeart = layers.some((layer) => isNewSimpleDataLayer(layer, 'heart'));
  const replacedBySimple = (comp) => {
    if (!comp || typeof comp !== 'object') return false;
    const type = String(comp.type || '');
    const metric = String(comp.binding?.metric || '');
    if (hasNewSlot && (type === 'complication' || (type === 'number' && metric === 'complication'))) return true;
    if (hasNewBattery && type === 'battery') return true;
    if (type === 'number' && metric === 'steps' && hasNewSteps) return true;
    if (type === 'number' && metric === 'calories' && hasNewCalories) return true;
    if (type === 'heartRate' && hasNewHeart) return true;
    return false;
  };
  const layerBySourceKey = new Map();
  const layerById = new Map();
  for (const layer of layers) {
    if (!layer || !layer.id) continue;
    const refKey = sourceRefKeyOf(layer.sourceRef);
    if (refKey && !layerBySourceKey.has(refKey)) layerBySourceKey.set(refKey, layer);
    layerById.set(String(layer.id), layer);
  }
  const styleKeys = [
    'color', 'fontSize', 'align', 'alignV', 'fontWeight', 'fontFamily', 'fontFile', 'letterSpacing',
    'strokeWidth', 'strokeColor', 'shadowBlur', 'shadowAlpha', 'shadowColor', 'shadowOffsetX', 'shadowOffsetY',
    'glow', 'glowAlpha', 'glowColor', 'italicAngle', 'skewX', 'skewY', 'iconColor', 'iconScale',
    'iconOffsetX', 'iconOffsetY', 'iconGlyph', 'iconAssetId', 'iconStyle', 'iconAt', 'gradient', 'iconGradient',
    'fontSource', 'fontId',
  ];
  const out = [];
  for (let ci = 0; ci < hybrid.components.length; ci++) {
    const comp = hybrid.components[ci];
    const id = String(comp?.id ?? '');
    const refKey = sourceRefKey('light', comp?.id, ci);
    if (deleted.has(refKey)) continue;
    if (replacedBySimple(comp)) continue;
    const layer = layerBySourceKey.get(refKey) || (!hasV2 ? layerById.get(id) : null);
    if (layer) {
      const explicit = hasV2 && Boolean(layer.sourceRef) && Boolean(layer.sourceBaseline);
      if (explicit) {
        const current = componentOfLayer(layer, out.length) || {};
        const patch = diffExplicitPatch(layer.sourceBaseline, current);
        out.push(applyExplicitPatch(comp, patch));
      } else {
        out.push(mergeLegacyComponent(comp, layer, out.length, styleKeys));
      }
    } else if (hasV2) {
      /* V2：没有图层也没有删除墓碑 ⇒ 只读保留源组件（隐藏层另有 layer.visible=false 标记路径）。 */
      out.push(comp);
    } else if (!modeled.has(id) || rawIds.has(id)) {
      out.push(comp);
    }
  }
  for (const layer of layers) {
    const id = String(layer?.id || '');
    if (!id || sourceIds.has(id) || layer?.sourceRef?.mode === 'light' || layer.visible === false) continue;
    for (const built of componentsOfLayer(layer, out.length)) {
      if (built) out.push(built);
    }
  }
  hybrid.components = out;
  /* 息屏：保留源包 AOD 覆盖（官方 AOD 字模/字段），把简易编辑器对 AOD 层的改动叠回去。 */
  const srcAodEarly = hybrid.modeOverrides?.aod || {};
  /* V2-14：bridge.ts 把原始间屏底色存在 sourceEditModel.aodBackgroundColor（旧字段
     backgroundBaseline.aodColor 从未写入）。两处都认，否则 aodBgChanged 恒为 true，
     且只改息屏底色的混合稿更新会不稳定。 */
  const aodBgBase = design?.sourceEditModel?.backgroundBaseline?.aodColor
    ?? design?.sourceEditModel?.aodBackgroundColor;
  const aodBgNow = String(design.aod?.backgroundColor || '');
  const aodBgChanged = !hasV2 || aodBgBase == null || aodBgNow.toLowerCase() !== String(aodBgBase).toLowerCase();
  const aodBgEdited = Boolean(design.aod)
    && design.aod.mode === 'custom'
    && aodBgChanged
    && Boolean(aodBgNow.trim())
    && !/^#?0{6}$/i.test(aodBgNow.trim());
  const aodBgImage = design.aod && typeof design.aod === 'object' && typeof design.aod.backgroundImage === 'string'
    ? String(design.aod.backgroundImage).trim()
    : '';
  /* FX-2666：源稿声明的「息屏隐藏」层（visible:false）不再当成 AOD 元素层水合到简易编辑器；
     但旧稿可能带着这些层，且用户可能删除跟随亮屏复制进 AOD 的层 —— `aodHiddenIds` 记录
     这些被删的源/亮屏组件 id，渲染混合稿时写成显式 visible:false 覆盖，不能像以前那样
     把覆盖整个扔掉（扔掉后亮屏层会继承回来，看起来就是息屏莫名出现控件槽、删又删不掉）。 */
  const aodHiddenIds = new Set((Array.isArray(design?.sourceEditModel?.aodHiddenIds) ? design.sourceEditModel.aodHiddenIds : []).map(String));
  if (design.aod && Array.isArray(design.aod.layers)
    && (design.aod.layers.length > 0
      || (Array.isArray(srcAodEarly.components) && srcAodEarly.components.length > 0)
      || srcAodEarly.background
      || aodBgEdited
      || Boolean(aodBgImage)
      || aodHiddenIds.size > 0)) {
    const srcAod = srcAodEarly;
    const srcAodComps = Array.isArray(srcAod.components) ? srcAod.components : [];
    const aodSourceIds = new Set(srcAodComps.map((c) => String(c?.id || '')));
    const aodLayerByKey = new Map();
    const aodLayerById = new Map();
    for (const layer of dedupeSingletonLayers(design.aod.layers)) {
      if (!layer || !layer.id) continue;
      const refKey = sourceRefKeyOf(layer.sourceRef);
      if (refKey && !aodLayerByKey.has(refKey)) aodLayerByKey.set(refKey, layer);
      aodLayerById.set(String(layer.id), layer);
    }
    const initialAod = new Set((Array.isArray(design.sourceAodIds) ? design.sourceAodIds : []).map(String));
    const allAodRemoved = !design.aod.layers.length && srcAodComps.length > 0
      && srcAodComps.every((ov, oi) => (ov && typeof ov === 'object' ? ov.visible === false : false)
        || deleted.has(sourceRefKey('aod', ov?.id, oi)));
    const nextAod = [];
    const hiddenCovered = new Set();
    for (let oi = 0; oi < srcAodComps.length; oi++) {
      const ov = srcAodComps[oi];
      if (!ov || typeof ov !== 'object') continue;
      const id = String(ov?.id ?? '');
      const refKey = sourceRefKey('aod', ov?.id, oi);
      if (allAodRemoved) continue;
      let layer = aodLayerByKey.get(refKey) || (!hasV2 ? aodLayerById.get(id) : null);
      let copiedLightLayer = false;
      /* 「跟随亮屏」把亮屏层复制进 AOD：它保留 light sourceRef，不是源 AOD 绑定层；
         旧行为是同 id 覆盖源 AOD 覆盖组件，这里继续按 legacy 合并。 */
      if (!layer && hasV2) {
        const candidate = aodLayerById.get(id);
        if (candidate && candidate.sourceRef?.mode === 'light') {
          layer = candidate;
          copiedLightLayer = true;
        }
      }
      const removedByUser = (deleted.has(refKey) && !layer) || (aodHiddenIds.has(id) && !layer);
      if (removedByUser) {
        /* 源稿有同 id 亮屏组件时不能把覆盖删掉，否则亮屏层会继承回 AOD；
           改成显式隐藏覆盖。AOD 专属组件也保留同一条隐藏覆盖，避免以后重加时复活。 */
        nextAod.push({...ov, id: ov?.id ?? id, visible: false, opacity: 0});
        hiddenCovered.add(id);
        continue;
      }
      if (layer) {
        const explicit = hasV2 && !copiedLightLayer && Boolean(layer.sourceRef) && Boolean(layer.sourceBaseline);
        if (explicit) {
          const current = componentOfLayer(layer, nextAod.length) || {};
          const patch = diffExplicitPatch(layer.sourceBaseline, current);
          nextAod.push(applyExplicitPatch(ov, patch));
        } else {
          /* V2-14：混合稿 AOD 的 legacy 合并与亮屏共用 mergeLegacyInto（消除重复转换）；
             息屏可见性只跟随图层，不与源覆盖的 visible 做 AND（跟随亮屏复制层口径）。 */
          const merged = mergeLegacyInto(ov, layer, nextAod.length, styleKeys);
          merged.visible = layer.visible !== false;
          nextAod.push(merged);
        }
      } else if (hasV2) {
        if (hiddenAod.has(refKey)) nextAod.push({...ov, visible: false});
        else nextAod.push(ov);
      } else if (initialAod.has(id)) {
        nextAod.push({...ov, visible: false});
      } else {
        nextAod.push(ov);
      }
    }
    /* 被删的亮屏复制层 / 没有源 AOD 覆盖的同 id 亮屏组件：补一条显式隐藏覆盖，
       否则它会从亮屏继承回息屏（源稿没有 AOD 段时也要能删得掉）。 */
    if (!allAodRemoved && aodHiddenIds.size) {
      const outIds = new Set(out.map((comp) => String(comp?.id || '')));
      for (const id of aodHiddenIds) {
        if (!id || hiddenCovered.has(id) || !outIds.has(id)) continue;
        if (nextAod.some((item) => String(item?.id || '') === id)) continue;
        nextAod.push({id, visible: false, opacity: 0});
        hiddenCovered.add(id);
      }
    }
    for (const layer of dedupeSingletonLayers(design.aod.layers)) {
      const id = String(layer?.id || '');
      if (!id || aodSourceIds.has(id) || layer?.sourceRef?.mode === 'aod' || layer.visible === false) continue;
      for (const built of componentsOfLayer(layer, nextAod.length)) {
        if (built) nextAod.push(built);
      }
    }
    /* V2-14：「清空息屏元素」= 源 AOD 覆盖被用户全部删除墓碑。
       此时不能把 nextAod=[] 理解成「全部跟随亮屏」—— 那会让被清掉的息屏又冒出一整套亮屏层。
       显式把亮屏组件全部隐藏，预览（aodPreviewDesign）与编译（buildCorosConfig）同为空白息屏。 */
    if (!nextAod.length && (srcAodComps.length > 0 || initialAod.size > 0)) {
      const hiddenIds = new Set();
      for (const comp of out) {
        const id = String(comp?.id || '');
        if (!id || hiddenIds.has(id)) continue;
        hiddenIds.add(id);
        nextAod.push({id, visible: false, opacity: 0});
      }
    }
    /* 2026-12-18（站长截图 MODE_COMPONENT_UNKNOWN_ID）：简易稿导出的 AOD 里会给
       「亮屏有、息屏没有」的组件写 `{id, visible:false}` 墓碑。再次导入/改编后若该亮屏
       组件被删掉，这条墓碑仍在 AOD 覆盖里 ⇒ 覆盖了不存在的组件。
       保留：base 里存在的 id（普通覆盖）、带 type+box 的 AOD 专属组件；其余孤儿墓碑丢掉。 */
    const baseAodIds = new Set(out.map((comp) => String(comp?.id || '')).filter(Boolean));
    const prunedAod = nextAod.filter((item) => {
      if (!item || typeof item !== 'object') return false;
      const id = String(item.id || '');
      if (baseAodIds.has(id)) return true;
      return typeof item.type === 'string' && item.box && typeof item.box === 'object';
    });
    hybrid.modeOverrides = {
      ...(hybrid.modeOverrides || {}),
      aod: {
        ...srcAod,
        ...(aodBgImage
          ? {
              background: {
                color: '#000000',
                opacity: 1,
                imageId: AOD_BG_IMAGE_ID,
                dataUri: aodBgImage,
                zoom: simpleAodBackgroundZoom(design),
                offsetX: Math.round((Number(design.aod.backgroundX) || 0) * MASTER),
                offsetY: Math.round((Number(design.aod.backgroundY) || 0) * MASTER),
              },
            }
          : (srcAod.background
              ? (aodBgChanged
                  ? {background: {
                      ...srcAod.background,
                      color: String(design.aod.backgroundColor || srcAod.background?.color || '#000000'),
                      ...(srcAod.background?.imageId ? null : {imageId: null}),
                    }}
                  : null)
              : (aodBgChanged && String(design.aod?.backgroundColor || '').trim()
                  ? {background: {color: String(design.aod.backgroundColor || '#000000'), opacity: 1, imageId: null}}
                  : null))),
        components: prunedAod,
      },
    };
  }
  if (!hybrid.modeOverrides?.aod?.background
    && design.aod && typeof design.aod === 'object'
    && aodBgChanged
    && String(design.aod.backgroundColor || '').trim()
    && !/^#?0{6}$/i.test(String(design.aod.backgroundColor).trim())) {
    hybrid.modeOverrides = {
      ...(hybrid.modeOverrides || {}),
      aod: {
        ...(hybrid.modeOverrides?.aod || {}),
        background: {color: String(design.aod.backgroundColor).trim(), opacity: 1, imageId: null},
      },
    };
  }
  const bgBase = design?.sourceEditModel?.backgroundBaseline;
  const bgChanged = !hasV2 || !bgBase || (
    Boolean(design.backgroundImage) !== Boolean(bgBase.present)
    || (design.backgroundOverscan === true) !== Boolean(bgBase.overscan)
    || (Number.isFinite(Number(design.backgroundZoom)) ? Number(design.backgroundZoom) : 1) !== Number(bgBase.zoom ?? 1)
    || (Number(design.backgroundX) || 0) !== Number(bgBase.x ?? 0)
    || (Number(design.backgroundY) || 0) !== Number(bgBase.y ?? 0)
  );
  if (bgChanged && design.backgroundImage) {
    hybrid.background = {
      ...(hybrid.background || {}),
      dataUri: String(design.backgroundImage),
      imageId: 'bgphoto',
      zoom: simpleBackgroundZoom(design),
      offsetX: Math.round((Number(design.backgroundX) || 0) * 800),
      offsetY: Math.round((Number(design.backgroundY) || 0) * 800),
    };
  } else if (bgChanged && design.backgroundOverscan === false) {
    hybrid.background = {
      ...(hybrid.background || {}),
      imageId: null,
      dataUri: undefined,
      zoom: 1,
      offsetX: 0,
      offsetY: 0,
    };
  }
  if (hybrid.importMeta && typeof hybrid.importMeta === 'object') {
    const nextFlag = design.importMeta?.verbatimConfig === true;
    const srcHas = Boolean(src.importMeta && Object.prototype.hasOwnProperty.call(src.importMeta, 'verbatimConfig'));
    const srcFlag = srcHas ? src.importMeta.verbatimConfig === true : false;
    const designHas = Boolean(design.importMeta && Object.prototype.hasOwnProperty.call(design.importMeta, 'verbatimConfig'));
    if (!hasV2 || (designHas && ((nextFlag && !srcFlag) || (!nextFlag && srcFlag)))) {
      hybrid.importMeta = {
        ...hybrid.importMeta,
        verbatimConfig: nextFlag,
      };
    }
  }
  return hybrid;
}
