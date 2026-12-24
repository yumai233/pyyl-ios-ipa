/**
 * FX-2760（编辑器稳定性第 2 轮）：拖动高清 bundle 的有界缓存 / 请求合并 / 预热候选。
 *
 * 设计约束：
 *  - 缓存按真实图片成本估算容量（dataUrl 按 base64 实际解码字节 + 文本开销），
 *    同时有「条目数」与「总字节」两个上限，超出按 LRU 淘汰；
 *  - 单张 bundle 超过总容量时不缓存（绝不为了缓存而突破内存上限）；
 *  - 身份忽略 key/generation/designVersion 等纯代次字段，只看真正决定像素的内容与环境，
 *    这样纯位移后 rebound 到新 key 仍可命中；
 *  - 相同快照的在途请求在调用方合并，本模块只负责稳定的身份与缓存。
 */
import {recordEditorMetric} from './EditorDiagnostics.mjs';

export const DRAG_CACHE_LIMITS = Object.freeze({
  /** 当前选中 + 最近 2~3 个操作层 + 1 个相邻时间层，6 个足够覆盖快速来回切换。 */
  maxEntries: 6,
  /** base64 解码后的有效像素数据上限（6 个 2x 画面在手机上约 8~30MB，48MB 留足余量）。 */
  maxBytes: 48 * 1024 * 1024,
});

function uriBytes(uri) {
  if (typeof uri !== 'string' || !uri) return 0;
  const comma = uri.indexOf(',');
  if (uri.startsWith('data:') && comma >= 0) {
    const payload = uri.slice(comma + 1);
    const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
    /* base64 解码字节 + 原始字符串在 JS 堆里的 JSON 文本成本（约 1 字节/字符，UTF-16 保守估 2）。 */
    return Math.ceil((payload.length * 3) / 4) - padding + payload.length * 2;
  }
  /* file:// / http:// 由原生图片缓存持有，这里只计 uri 文本成本。 */
  return uri.length * 2;
}

export function estimateImageUriBytes(uri) {
  return uriBytes(uri);
}

export function estimateDragBundleBytes(bundle) {
  if (!bundle) return 0;
  let bytes = 512;
  bytes += uriBytes(bundle.baseUri);
  bytes += uriBytes(bundle.sliceUri);
  bytes += uriBytes(bundle.overUri);
  try {
    bytes += JSON.stringify(bundle.meta ?? null).length * 2;
  } catch {
    bytes += 1024;
  }
  return bytes;
}

/** 与 canReuseDragSnapshot 同口径（忽略 key / generation / designVersion / updatedAt）。 */
export function dragBundleReuseIdentity(bundle) {
  const meta = bundle?.meta ?? {};
  return [
    String(bundle?.id ?? meta.layerId ?? ''),
    String(bundle?.scope ?? meta.scope ?? ''),
    meta.stageAod ? '1' : '0',
    String(meta.designId ?? ''),
    String(meta.screen ?? ''),
    String(meta.resourceDigest ?? ''),
    String(meta.controlPage ?? ''),
    String(meta.at ?? ''),
    String(meta.valuesKey ?? ''),
    String(meta.reuseFingerprint ?? ''),
  ].join('\u0001');
}

export function createDragBundleCache(options = {}) {
  const maxEntries = Math.max(1, Number(options.maxEntries) || DRAG_CACHE_LIMITS.maxEntries);
  const maxBytes = Math.max(1, Number(options.maxBytes) || DRAG_CACHE_LIMITS.maxBytes);
  /** @type {Map<string, {bundle: any; bytes: number}>} */
  const entries = new Map();
  let totalBytes = 0;
  let hits = 0;
  let misses = 0;
  let puts = 0;
  let evictions = 0;

  const dropKey = (key) => {
    const entry = entries.get(key);
    if (!entry) return false;
    entries.delete(key);
    totalBytes = Math.max(0, totalBytes - entry.bytes);
    return true;
  };

  const evictOldest = () => {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) return false;
    dropKey(oldest);
    evictions += 1;
    recordEditorMetric('drag_cache_evictions', 1);
    return true;
  };

  return {
    limits() {
      return {maxEntries, maxBytes};
    },
    /** 从最近使用到最久未使用查找；命中即刷新 LRU 顺序。 */
    find(predicate) {
      if (typeof predicate !== 'function') return null;
      const keys = Array.from(entries.keys()).reverse();
      for (const key of keys) {
        const entry = entries.get(key);
        if (!entry) continue;
        let ok = false;
        try {
          ok = predicate(entry.bundle);
        } catch {
          ok = false;
        }
        if (!ok) continue;
        entries.delete(key);
        entries.set(key, entry);
        hits += 1;
        return entry.bundle;
      }
      misses += 1;
      return null;
    },
    get(key) {
      const entry = entries.get(key);
      if (!entry) {
        misses += 1;
        return null;
      }
      entries.delete(key);
      entries.set(key, entry);
      hits += 1;
      return entry.bundle;
    },
    put(bundle) {
      if (!bundle || typeof bundle !== 'object') return false;
      const key = dragBundleReuseIdentity(bundle);
      const bytes = estimateDragBundleBytes(bundle);
      if (bytes > maxBytes) {
        recordEditorMetric('drag_cache_skipped_too_large', 1);
        return false;
      }
      if (entries.has(key)) dropKey(key);
      entries.set(key, {bundle, bytes});
      totalBytes += bytes;
      puts += 1;
      recordEditorMetric('drag_cache_puts', 1);
      while (entries.size > maxEntries || totalBytes > maxBytes) {
        if (!evictOldest()) break;
      }
      return entries.has(key);
    },
    remove(predicate) {
      let removed = 0;
      for (const [key, entry] of Array.from(entries.entries())) {
        let ok = false;
        try {
          ok = typeof predicate === 'function' ? predicate(entry.bundle) : key === predicate;
        } catch {
          ok = false;
        }
        if (ok && dropKey(key)) removed += 1;
      }
      return removed;
    },
    prune(predicate) {
      return this.remove(predicate);
    },
    clear() {
      entries.clear();
      totalBytes = 0;
    },
    size() {
      return entries.size;
    },
    bytes() {
      return totalBytes;
    },
    stats() {
      return {size: entries.size, bytes: totalBytes, maxEntries, maxBytes, hits, misses, puts, evictions};
    },
    snapshot() {
      return Array.from(entries.values()).map(entry => ({bytes: entry.bytes, bundle: entry.bundle}));
    },
  };
}

/**
 * 预热候选：当前选中层最优先，其次最近操作层，再补同一屏里的相邻时间元素
 * （时针/分针/秒针/时间数字；拖动调整它们的样式与位置最容易来回切换）。
 * 返回去重后的 id 列表，不修改入参。
 */
export function preheatCandidatesOf({layers, selectedId, recentIds, max = 4} = {}) {
  const list = Array.isArray(layers) ? layers : [];
  const byId = new Map();
  for (const layer of list) {
    if (!layer || !layer.id) continue;
    if (layer.visible === false) continue;
    byId.set(String(layer.id), layer);
  }
  const out = [];
  const seen = new Set();
  const add = (id) => {
    const key = String(id || '');
    if (!key || seen.has(key) || !byId.has(key)) return;
    seen.add(key);
    out.push(key);
  };
  add(selectedId);
  for (const id of Array.isArray(recentIds) ? recentIds : []) add(id);
  const limit = Math.max(1, Number(max) || 4);
  if (out.length < limit) {
    const timeKinds = new Set(['hours', 'minutes', 'seconds', 'time']);
    for (const [id, layer] of byId) {
      if (out.length >= limit) break;
      const kind = String(layer.kind || '').toLowerCase();
      if (timeKinds.has(kind) || /(hour|minute|second|colon)/i.test(id)) add(id);
    }
  }
  if (out.length < limit) {
    const selectedIndex = list.findIndex(layer => String(layer?.id || '') === String(selectedId || ''));
    if (selectedIndex >= 0) {
      for (let offset = 1; offset < list.length && out.length < limit; offset += 1) {
        add(list[selectedIndex + offset]?.id);
        add(list[selectedIndex - offset]?.id);
      }
    }
  }
  return out.slice(0, limit);
}