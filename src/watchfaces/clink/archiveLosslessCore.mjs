/* ============================================================
   archiveLosslessCore — Link 无损压缩层的纯 JS 可移植实现（P0 / FX-2727）
   ------------------------------------------------------------
   只做真正像素无损的优化：
     1) 相同内容分组（sha256 + 长度，长度不同绝不归并）；
     2) 元数据清理 + 多候选过滤重压（仅严格更小时替换，写回后验证像素）；
     3) <=256 色的精确调色板（逐像素校验一致且严格更小时替换）。
   不量化、不改色、不缩字模、不碰非 PNG 条目。
   平台适配器提供 deflate / inflate / sha256Hex。
   ============================================================ */
import {
  normalizeCompressionPolicy,
  resourceGroupKey,
  COMPRESSION_CODES,
} from './compressionPolicy.mjs';
import {
  recompressPngLosslessCore,
  exactPalettePngCore,
} from './pngLosslessCore.mjs';
import {storeZipOverhead} from './zipStoreCore.mjs';
import {sha256Hex} from './sha256Core.mjs';

async function sha256Of(adapter, bytes) {
  if (typeof adapter.sha256Hex === 'function') return String(await adapter.sha256Hex(bytes));
  /* P0 FX-2727：适配器没有原生哈希时用纯 JS 全字节 SHA-256（不再抽样 FNV，防碰撞）。 */
  return sha256Hex(bytes);
}

/**
 * @param {Array<{name:string,data:Uint8Array}>} entries
 * @param {{maxBytes?:number,targetBytes?:number,losslessOnly?:boolean,concurrency?:number,candidates?:number[],maxPixelBytes?:number}} options
 * @param {{deflate:Function,inflate:Function,sha256Hex?:Function}} adapter
 */
export async function fitArchiveEntriesLossless(entries, options = {}, adapter) {
  const listIn = (Array.isArray(entries) ? entries : []).map((entry) => ({
    name: String(entry.name),
    data: entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data || []),
  }));
  const policy = normalizeCompressionPolicy({...options, losslessOnly: true});
  if (!adapter || typeof adapter.deflate !== 'function' || typeof adapter.inflate !== 'function') {
    return {
      ok: false,
      code: COMPRESSION_CODES.UNAVAILABLE,
      unavailable: true,
      reason: 'compression-adapter-unavailable',
      entries: listIn,
      stats: {losslessImages: 0, exactPaletteImages: 0, reducedImages: 0, optimizedImages: 0, unchangedImages: 0},
      beforeBytes: 0,
      afterBytes: 0,
    };
  }
  const fixedBytes = storeZipOverhead(listIn);
  const groups = new Map();
  for (const entry of listIn) {
    if (!/\.png$/i.test(entry.name)) continue;
    const sha = await sha256Of(adapter, entry.data);
    const key = resourceGroupKey(sha, entry.data.length);
    const hit = groups.get(key);
    if (hit) {
      hit.names.push(entry.name);
    } else {
      groups.set(key, {
        key,
        sha256: sha,
        names: [entry.name],
        original: entry.data,
        output: entry.data,
        method: 'unchanged',
      });
    }
  }
  const groupList = [...groups.values()];
  const signal = options?.signal;
  if (signal?.aborted) {
    return {ok: false, aborted: true, code: 'ABORTED', entries: listIn, stats: {losslessImages: 0, exactPaletteImages: 0, reducedImages: 0, optimizedImages: 0, unchangedImages: 0}, beforeBytes: 0, afterBytes: 0};
  }
  let next = 0;
  let doneGroups = 0;
  const progress = typeof options?.onProgress === 'function' ? options.onProgress : null;
  const worker = async () => {
    while (next < groupList.length && !signal?.aborted) {
      const group = groupList[next];
      next += 1;
      let best = group.original;
      let method = 'unchanged';
      let lossless = group.original;
      try {
        lossless = await recompressPngLosslessCore(group.original, adapter, {
          candidates: policy.candidates,
          maxPixelBytes: policy.maxPixelBytes,
        });
        if (lossless.length < best.length) {
          best = lossless;
          method = 'lossless';
        }
      } catch {
        lossless = group.original;
      }
      try {
        const exact = await exactPalettePngCore(group.original, adapter, {
          candidates: policy.candidates,
          maxPixelBytes: policy.maxPixelBytes,
        });
        if (exact && exact.length < best.length) {
          best = exact;
          method = 'exact-palette';
        }
      } catch {
        /* 精确调色板失败不影响无损重压结果 */
      }
      if (signal?.aborted) break;
      group.output = best;
      group.method = method;
      group.recompressed = lossless.length < group.original.length;
      doneGroups += 1;
      try { progress?.({done: doneGroups, total: groupList.length}); } catch { /* ignore */ }
    }
  };
  await Promise.all(Array.from({length: Math.min(policy.concurrency, Math.max(1, groupList.length))}, worker));
  if (signal?.aborted) {
    return {ok: false, aborted: true, code: 'ABORTED', entries: listIn, stats: {losslessImages: 0, exactPaletteImages: 0, reducedImages: 0, optimizedImages: 0, unchangedImages: 0}, beforeBytes: 0, afterBytes: 0};
  }

  let beforeBytes = fixedBytes;
  let afterBytes = fixedBytes;
  let losslessImages = 0;
  let exactPaletteImages = 0;
  let optimizedImages = 0;
  let unchangedImages = 0;
  let dedupSavedOccurrences = 0;
  for (const group of groupList) {
    const occurrences = group.names.length;
    beforeBytes += group.original.length * occurrences;
    afterBytes += group.output.length * occurrences;
    if (group.method === 'exact-palette') {
      exactPaletteImages += occurrences;
      optimizedImages += occurrences;
    } else if (group.method === 'lossless') {
      losslessImages += occurrences;
      optimizedImages += occurrences;
    } else {
      unchangedImages += occurrences;
    }
    if (occurrences > 1 && group.output.length < group.original.length) {
      dedupSavedOccurrences += (occurrences - 1) * (group.original.length - group.output.length);
    }
  }
  const byName = new Map();
  for (const group of groupList) for (const name of group.names) byName.set(name, group);
  const outputEntries = listIn.map((entry) => {
    const group = byName.get(entry.name);
    return {name: entry.name, data: group ? group.output : entry.data};
  });
  return {
    ok: afterBytes <= policy.maxBytes,
    code: afterBytes <= policy.maxBytes ? 'OK' : COMPRESSION_CODES.STILL_TOO_LARGE,
    entries: outputEntries,
    policy,
    stats: {
      losslessImages,
      exactPaletteImages,
      reducedImages: 0,
      optimizedImages,
      unchangedImages,
      groups: groupList.length,
      duplicateGroups: groupList.filter((g) => g.names.length > 1).length,
      dedupSavedOccurrences,
    },
    beforeBytes,
    afterBytes,
    groups: groupList.map((g) => ({
      names: [...g.names],
      originalBytes: g.original.length,
      outputBytes: g.output.length,
      method: g.method,
    })),
  };
}