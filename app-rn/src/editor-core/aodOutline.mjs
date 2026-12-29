/* ============================================================
   aodOutline.mjs — 第 7 步「把所有息屏元素描边化」纯函数（FX-2714）
   ------------------------------------------------------------
   站长 2026-12-23：
     「第 7 步调整息屏元素那里加一个按钮，将所有的息屏元素描边化。
       点击之后，不管说字模也好，开源字体也好，都会在对应的元素外层描一圈边，
       然后将内里的填充全部改换为背景的颜色，默认就是纯黑色。」

   做法：不改渲染器，复用现有「填充色 + 外描边」字段：
     · 开源字体 / 上传字体 / 普通文字：color 换成背景色，strokeColor 保留原色，
       strokeWidth = 4（母版 px），并关掉渐变填充；
     · 官方字模：同上，另把 officialFont.recolor 打开（让字模帧按组件 color 重染成背景色），
       并去掉 sourceDir（避免编译在源分辨率把新描边字模换回源模板目录）；
     · 形状：fillColor 换背景色、外描边保留原填充色。
   图标/图片没有「内部填充」概念，保持原样（避免整块消失）。
   ============================================================ */

export const AOD_OUTLINE_WIDTH = 4;
const FONT_LIKE_KINDS = new Set([
  'time', 'hours', 'minutes', 'seconds', 'date', 'weekday',
  'steps', 'calories', 'heart', 'battery', 'progress', 'slot', 'text',
]);

const HEX6 = /^#[0-9a-f]{6}$/i;

function hexOr(value, fallback) {
  return HEX6.test(String(value || '').trim()) ? String(value).trim() : fallback;
}

function outlineWidthOr(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return AOD_OUTLINE_WIDTH;
  return Math.min(64, Math.max(0.5, n));
}

/** 给单个图层套「内部填背景色 + 外圈原色描边」。outlineWidth 复用现有 strokeWidth / shapeStrokeWidth 字段。 */
export function outlineAodLayer(layer, backgroundColor = '#000000', outlineWidth = AOD_OUTLINE_WIDTH) {
  if (!layer || typeof layer !== 'object') return layer;
  const fill = hexOr(backgroundColor, '#000000');
  const width = outlineWidthOr(outlineWidth);
  if (layer.kind === 'shape') {
    const originalFill = hexOr(layer.fillColor, hexOr(layer.color, '#FFFFFF'));
    return {
      ...layer,
      fillColor: fill,
      shapeStrokeWidth: width,
      shapeStrokeColor: originalFill,
    };
  }
  if (!FONT_LIKE_KINDS.has(String(layer.kind || '')) || layer.iconOnly === true) return layer;
  const original = hexOr(layer.color, '#FFFFFF');
  const next = {
    ...layer,
    color: fill,
    strokeWidth: width,
    strokeColor: original,
    autoContrast: false,
  };
  if (next.textGradient && typeof next.textGradient === 'object') {
    next.textGradient = {...next.textGradient, enabled: false};
  }
  if (next.officialFont && typeof next.officialFont === 'object') {
    const official = {...next.officialFont, recolor: true};
    delete official.sourceDir;
    next.officialFont = official;
    next.fontSource = 'official';
  }
  return next;
}

export function outlineAodLayers(layers, backgroundColor = '#000000', outlineWidth = AOD_OUTLINE_WIDTH) {
  const list = Array.isArray(layers) ? layers : [];
  return list.map((layer) => outlineAodLayer(layer, backgroundColor, outlineWidth));
}

/**
 * 只改息屏层：亮屏的 `layers` 引用、顺序、内容一个字节都不动（返回同一份引用）。
 * selectedId 为空 = 所有息屏元素；否则只描边这一层。无改动的层直接沿用原对象。
 * @param {any} design
 * @param {{backgroundColor?: string, selectedId?: string|null, outlineWidth?: number}} [options]
 */
export function outlineAodDesign(design, {
  backgroundColor = '#000000',
  selectedId = null,
  outlineWidth = AOD_OUTLINE_WIDTH,
} = {}) {
  if (!design || typeof design !== 'object') return design;
  const aod = design.aod && typeof design.aod === 'object' ? design.aod : {mode: 'custom', layers: []};
  const sourceLayers = Array.isArray(aod.layers) ? aod.layers : [];
  const selected = selectedId == null ? null : String(selectedId);
  const layers = selected == null
    ? outlineAodLayers(sourceLayers, backgroundColor, outlineWidth)
    : sourceLayers.map((layer) => (
      layer && String(layer.id) === selected
        ? outlineAodLayer(layer, backgroundColor, outlineWidth)
        : layer
    ));
  return {
    ...design,
    layers: design.layers,
    aod: {...aod, mode: 'custom', layers},
  };
}