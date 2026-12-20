/**
 * paintedGlyphs.ts — FX-2631 远程开源图标（非引擎内置 51 枚）发布/预览前栅格成 PNG。
 *
 * 开源图标库接口有数千枚（Bootstrap / Phosphor），App 内置进引擎字表的只有精选 51 枚；
 * 用户从「开源图标库」选了其它图标时，layer.iconGlyph 只是运行时 id，打包后引擎字表里没有
 * 它 → 选中的心率图标在表上丢失/退回默认。现在选择时把 paint 一并存进图层，这里在
 * 预览/编译前用真实 `renderIconPng` 栅格成 PNG（走 iconImage 资产链路），发布的图标与编辑器
 * 所见一致。内置图标仍走字形（可以跟图标颜色实时染色，不栅格）。
 *
 * FX-2634（拍案 9-A）：旧草稿（FX-2631 前选的远程图标）没有保存 layer.iconPaint /
 * slotIcons[].paint。这里对缺失 paint 的非内置 glyph 自动按 id 调图标库拉取并注册，
 * 再继续栅格化；没网/拉取失败保持原 glyph 走旧兜底，不阻断预览和编译。
 *
 * V2-11：
 *   · 栅格缓存键必须带内容摘要（paths/viewBox），同一 glyphId 不同路径不得串图；
 *   · prefetchMissingPaints 只补「自建远程图标」——原包自带资源（iconImage 已存在 /
 *     源稿 baseline 上就是这个 glyph）绝不拿去开源图标库覆盖。
 */
import {FACE_ICONS, getIconPaint, registerIconPaint} from '../../../../../src/watchfaces/editor/FaceIconCatalog.mjs';
import {metricIconSlot} from '../../../../../src/watchfaces/editor/IconSlot.mjs';
import {renderIconPng} from '../../../engine/bridge';
import {encodeBase64} from '../../../data/local/base64';
import {fetchIconsByIds} from '../../../data/remote/iconLibrary';

type Paint = {viewBox?: string; paths: Array<Record<string, any>>};

const BUNDLED_ICONS = new Set<string>((FACE_ICONS as any[]).map(item => String(item?.id || '')));
const rasterCache = new Map<string, string>();

function canonicalJson(value: any): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

/** 图标 paint 的内容摘要（viewBox + paths 全量、键序稳定）。 */
export function glyphPaintDigest(paint: Paint | null | undefined): string {
  const text = canonicalJson({
    viewBox: String(paint?.viewBox ?? ''),
    paths: Array.isArray(paint?.paths) ? paint!.paths : [],
  });
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ code, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

async function rasterizePaintedGlyph(id: string, paint: Paint, color: string, size: number): Promise<string> {
  const key = `${id}|${glyphPaintDigest(paint)}|${color}|${size}`;
  const hit = rasterCache.get(key);
  if (hit) return hit;
  try {
    const bytes = await renderIconPng({paint: paint as any, color, size});
    if (!bytes?.length) return '';
    const url = `data:image/png;base64,${encodeBase64(bytes)}`;
    if (rasterCache.size > 120) rasterCache.clear();
    rasterCache.set(key, url);
    return url;
  } catch {
    return '';
  }
}

/**
 * 这个 glyph 是否属于**原包资源**（不是用户从开源图标库新选的远程图标）：
 *   · 图层已经带了源包/上传的 iconImage；
 *   · 源稿 baseline 上同一个位置就是该 glyph（原包本来就用它）。
 * 原包资源缺 paint 也不从开源图标库按名字补——那会把原包图标换成另一套免费图标。
 */
export function isSourceOwnedGlyph(layer: any, glyph: string, slot?: string): boolean {
  const id = String(glyph || '').trim();
  if (!id) return false;
  const base = layer?.sourceBaseline && typeof layer.sourceBaseline === 'object' ? layer.sourceBaseline : null;
  /* 组件槽的图标属于 slotIcons[metric]：slot 自己的 spec.image/sourceBaseline 才是源图，
     图层自己的 iconImage 不该替槽位挡掉远程图标补拉。 */
  if (slot) {
    if (!base) return false;
    const styleSlot = base.style && typeof base.style === 'object' ? base.style : base;
    const icons = styleSlot?.controlIcons && typeof styleSlot.controlIcons === 'object' ? styleSlot.controlIcons : null;
    const spec = icons ? icons[slot] : null;
    return String(spec?.iconGlyph || spec?.icon || '').trim() === id;
  }
  if (String(layer?.iconImage || '').trim()) return true;
  if (!base) return false;
  const style = base.style && typeof base.style === 'object' ? base.style : base;
  if (String(style?.iconGlyph || '').trim() === id) return true;
  return false;
}

/** 旧草稿缺 iconPaint 的远程 glyph：按 id 从图标库补拉 paint（失败静默）。 */
async function prefetchMissingPaints(design: any): Promise<void> {
  const missing = new Set<string>();
  const scan = (layers: any) => {
    if (!Array.isArray(layers)) return;
    for (const layer of layers) {
      if (!layer || typeof layer !== 'object') continue;
      const own = String(layer.iconGlyph || '').trim();
      if (own && !BUNDLED_ICONS.has(own) && !layer.iconPaint && !getIconPaint(own)
        && !isSourceOwnedGlyph(layer, own)) missing.add(own);
      if (layer.kind !== 'slot' || !layer.slotIcons || typeof layer.slotIcons !== 'object') continue;
      for (const [metric, spec] of Object.entries<any>(layer.slotIcons)) {
        if (!spec || spec.image || spec.paint) continue;
        const id = String(spec.icon || '').trim();
        if (id && !BUNDLED_ICONS.has(id) && !getIconPaint(id)
          && !isSourceOwnedGlyph(layer, id, metric)) missing.add(id);
      }
    }
  };
  scan(design?.layers);
  scan(design?.aod?.layers);
  if (!missing.size) return;
  try {
    /* FX-2660：fetchIconsByIds 内部带请求超时（iconLibrary.json），接口无响应时不会把编译卡死。 */
    const icons = await fetchIconsByIds([...missing]);
    for (const icon of Array.isArray(icons) ? icons : []) {
      const id = String(icon?.id || '').trim();
      if (!id || !missing.has(id)) continue;
      const paint = icon?.paint;
      if (!paint || !Array.isArray(paint.paths) || !paint.paths.length) continue;
      registerIconPaint(id, paint);
    }
  } catch {
    /* 离线 / 接口失败：保留原 glyph，走旧兜底 */
  }
}

export async function materializePaintedGlyphLayers<T>(design: T, screen: number): Promise<T> {
  if (!design || typeof design !== 'object') return design;
  const px = Math.max(120, Number(screen) || 466);
  let changed = false;

  await prefetchMissingPaints(design as any);

  const convertLayer = async (layer: any): Promise<any> => {
    if (!layer || typeof layer !== 'object') return layer;
    let next = layer;
    const glyph = String(layer.iconGlyph || '').trim();
    const ownPaint = layer.iconPaint || (glyph ? getIconPaint(glyph) : null);
    if (glyph && ownPaint && !BUNDLED_ICONS.has(glyph)) {
      const box = {
        x: 0,
        y: 0,
        w: Math.max(0.05, Number(layer.w) || 0.3) * px,
        h: Math.max(0.05, Number(layer.h) || 0.12) * px,
      };
      const slot = metricIconSlot(box, {iconScale: Number(layer.iconScale) || 1});
      const size = Math.max(24, Math.min(256, Math.round(Number(slot.size || 24) * 2)));
      const url = await rasterizePaintedGlyph(glyph, ownPaint as Paint, String(layer.iconColor || layer.color || '#FFFFFF'), size);
      if (url) {
        next = {...next, iconGlyph: undefined, iconImage: url};
        changed = true;
      }
    }
    if (next.kind === 'slot' && next.slotIcons && typeof next.slotIcons === 'object') {
      const icons: Record<string, any> = {...next.slotIcons};
      let slotChanged = false;
      for (const [metric, spec] of Object.entries<any>(icons)) {
        const g = String(spec?.icon || '').trim();
        const paint = spec?.paint || (g ? getIconPaint(g) : null);
        if (!g || !paint || BUNDLED_ICONS.has(g)) continue;
        const baseSize = Number(spec.size) > 0
          ? Number(spec.size) * (px / 466)
          : Math.max(12, (Number(layer.fontSize) || 20) * (px / 466) * 0.95);
        const size = Math.max(24, Math.min(256, Math.round(baseSize * 2)));
        const url = await rasterizePaintedGlyph(g, paint as Paint, String(spec.color || layer.iconColor || layer.color || '#FFFFFF'), size);
        if (url) {
          icons[metric] = {...spec, image: url, icon: undefined, paint: undefined};
          slotChanged = true;
          changed = true;
        }
      }
      if (slotChanged) next = {...next, slotIcons: icons};
    }
    return next;
  };

  const mapLayers = async (layers: any): Promise<any> => {
    if (!Array.isArray(layers)) return layers;
    const out: any[] = [];
    for (const layer of layers) out.push(await convertLayer(layer));
    return out;
  };

  const layers = await mapLayers((design as any).layers);
  const rawAod = (design as any).aod;
  const aod = rawAod && typeof rawAod === 'object'
    ? {...rawAod, ...(Array.isArray(rawAod.layers) ? {layers: await mapLayers(rawAod.layers)} : null)}
    : rawAod;
  if (!changed) return design;
  return {...(design as any), layers, ...(aod ? {aod} : null)} as T;
}