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

const MASTER = 800;
const EDITOR_CANVAS = 466;
const K = MASTER / EDITOR_CANVAS; // 1.716

const clamp01 = (v, fallback = 0.5) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback;
};

const px = (v) => Math.round(Number(v) * K * 100) / 100;

const TIME_PARTS = {hours: 'hours', minutes: 'minutes'};
const NUMBER_METRICS = {steps: 'steps', calories: 'calories'};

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
  if (Number(layer.letterSpacing)) style.letterSpacing = px(layer.letterSpacing);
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
  if (Number(layer.skewX)) style.skewX = Number(layer.skewX);
  if (Number(layer.skewY)) style.skewY = Number(layer.skewY);
  if (Number(layer.italicAngle)) style.italicAngle = Number(layer.italicAngle);
  if (layer.fontSource) style.fontSource = String(layer.fontSource);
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
      ...(layer.officialFont.source ? {source: String(layer.officialFont.source)} : null),
      ...(layer.officialFont.sourceDir ? {sourceDir: String(layer.officialFont.sourceDir)} : null),
    };
    style.fontSource = 'official';
  }
  if (layer.fontId) style.fontId = String(layer.fontId);
  if (layer.textGradient?.enabled) style.gradient = {from: layer.textGradient.from, to: layer.textGradient.to, angle: layer.textGradient.angle};

  if (type === 'text') binding.content = String(layer.text || '');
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
    binding.timeFormat = layer.timeFormat === '12' ? '12' : '24';
  }
  if (type === 'date') {
    const part = layer.kind === 'weekday'
      ? 'weekday'
      : (layer.datePart
        || (layer.showWeekday || layer.dateFormat === 'weekday'
          ? 'weekday'
          : (layer.dateFormat ? '' : 'monthDay')));
    if (part) binding.part = String(part);
    if (layer.monthFormat) binding.monthFormat = String(layer.monthFormat);
    if (layer.dateLanguage) binding.language = String(layer.dateLanguage);
    if (layer.dateFormat) binding.dateFormat = String(layer.dateFormat);
    if (layer.showWeekday) binding.showWeekday = true;
  }
  if (type === 'number' && kind === 'slot') {
    binding.controlMetrics = Array.isArray(layer.slotMetrics) ? layer.slotMetrics.map(String) : ['steps', 'heartRate', 'calories'];
    binding.controlPreview = String(layer.slotPreview || 'steps');
    binding.showIcon = layer.slotShowIcon !== false;
    /* FX-2237bv：导入稿的控件槽官方图标要能跟着走（预览 + 发布）。
       约定：图标素材 id = `sloticons:<层 id>:<指标>`，发布时把字节写到这个 id 下。 */
    if (layer.slotIcons && typeof layer.slotIcons === 'object') {
      const icons = {};
      for (const [metric, spec] of Object.entries(layer.slotIcons)) {
        if (!spec || typeof spec !== 'object') continue;
        const entry = {
          ...(typeof spec.icon === 'string' && spec.icon ? {iconGlyph: spec.icon} : null),
          ...(typeof spec.color === 'string' && spec.color ? {color: spec.color} : null),
          ...(typeof spec.image === 'string' && spec.image
            ? {iconAssetId: `sloticons:${String(layer.id || index)}:${metric}`}
            : null),
          ...(Number.isFinite(Number(spec.x)) && Number.isFinite(Number(spec.y)) && Number(spec.size) > 0
            ? {iconAt: {x: Number(spec.x), y: Number(spec.y), size: Number(spec.size)}}
            : null),
        };
        if (Object.keys(entry).length) icons[metric] = entry;
      }
      if (Object.keys(icons).length) style.controlIcons = icons;
    }
    /* FX-2237am：导入稿的逐项矩形 / 图标原样写回（Link 的 control_<metric>_{rect,icon,icon_pos}）。
       盒子没被挪动才写回；挪过就按新盒子重算，避免「拖了却弹回原处」。 */
    const src = layer.slotSource;
    if (src && Array.isArray(src.slots) && src.slots.length && src.box) {
      const tol = 1.2;
      const sameBox =
        Math.abs(w - Number(src.box.w || 0)) <= tol &&
        Math.abs(h - Number(src.box.h || 0)) <= tol &&
        Math.abs(cx - (Number(src.box.x || 0) + Number(src.box.w || 0) / 2)) <= tol &&
        Math.abs(cy - (Number(src.box.y || 0) + Number(src.box.h || 0) / 2)) <= tol;
      if (sameBox) {
        binding.controlSlots = JSON.parse(JSON.stringify(src.slots));
        binding.showIcon = src.showIcon !== false;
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
 * @param {object} design App 的 EditorDesign
 * @param {{name?:string, author?:string, targetId?:string, allowEmptyComponents?:boolean}} options
 * @returns {{ok:boolean, design?:object, backgroundAsset?:boolean, imageIds:string[], message?:string}}
 */
export function designJsonFromEditor(design, options = {}) {
  if (!design || !Array.isArray(design.layers)) return {ok: false, message: '没有可发布的设计'};

  const components = [];
  const imageIds = [];
  design.layers.forEach((layer, index) => {
    if (!layer || layer.visible === false) return;
    const built = componentOfLayer(layer, index);
    if (!built) return;
    if (built.binding?.imageId && !imageIds.includes(built.binding.imageId)) imageIds.push(built.binding.imageId);
    components.push(built);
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
  }
  if (Number(design.backgroundZoom) && Number(design.backgroundZoom) !== 1) background.zoom = Number(design.backgroundZoom);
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

  if (design.aod && design.aod.mode === 'custom' && Array.isArray(design.aod.layers)) {
    const known = new Set(components.map((c) => c.id));
    const aodComponents = [];
    design.aod.layers.forEach((layer, index) => {
      if (!layer) return;
      const id = String(layer.id || `aod${index}`).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80) || `aod${index}`;
      const isKnown = known.has(id);
      /* AOD 专属且已隐藏：不用出现在覆盖里。亮屏已有的 id 必须留着，才能把「在息屏隐藏」传到引擎。 */
      if (!isKnown && layer.visible === false) return;
      /* ⚠ 2026-12-14（站长：「息屏元素没有采用上一层，反而是重新给了一套字体」）：
         以前亮屏已有的 id 只写 `{id}` —— 那等于「完全跟随」，**在息屏里改的字号/颜色/位置全部丢失**；
         而 AOD 专属 id 又是完整对象 ⇒ 引擎在亮屏组件之上再叠一套，出现双层字/字体变大。
         现在一律写完整覆盖（同 id = 覆盖原组件；新 id = 息屏专属组件），两种形状都对。 */
      const built = componentOfLayer(layer, index);
      if (built) {
        if (built.binding?.imageId && !imageIds.includes(built.binding.imageId)) imageIds.push(built.binding.imageId);
        aodComponents.push(built);
      } else if (isKnown) {
        aodComponents.push({id});
      }
    });
    out.modeOverrides = {
      aod: {
        background: {color: String(design.aod.backgroundColor || '#000000'), opacity: 1},
        components: aodComponents,
      },
    };
  }

  return {ok: true, design: out, backgroundAsset, imageIds};
}
