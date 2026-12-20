/**
 * sourceSnapshotCore.mjs — 共用源包快照的序列化/原子落盘/回读校验（纯逻辑，注入 io）。
 *
 * 快照目录（每个草稿 id 一份，简易/完整编辑器共用）：
 *   snapshot.json        元数据：kind/origin/design/manifest/entryIndex
 *   entry-<index>.bin    条目原始字节（base64 文本，保持逐字节）
 * 先 validatePackageEntryList（路径/重复/上限）再写 staging，回读 CRC/尺寸一致后才换名。
 */
import {validatePackageEntryList, PackageFormatError, PACKAGE_LIMITS} from '../../engine/packageFormat.mjs';
import {base64Encode} from '../../editor-core/bytes.mjs';
import {atomicWriteDirectory} from './atomicFile.mjs';

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
export function base64Decode(text) {
  const clean = String(text || '').replace(/[^A-Za-z0-9+/=]/g, '');
  const out = [];
  for (let i = 0; i < clean.length; i += 4) {
    const a = B64.indexOf(clean[i]);
    const b = B64.indexOf(clean[i + 1]);
    const c = clean[i + 2] === '=' ? -1 : B64.indexOf(clean[i + 2]);
    const d = clean[i + 3] === '=' ? -1 : B64.indexOf(clean[i + 3]);
    if (a < 0 || b < 0) break;
    const triple = (a << 18) | (b << 12) | ((c < 0 ? 0 : c) << 6) | (d < 0 ? 0 : d);
    out.push((triple >> 16) & 0xff);
    if (c >= 0) out.push((triple >> 8) & 0xff);
    if (d >= 0) out.push(triple & 0xff);
  }
  return new Uint8Array(out);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32Of(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ data[i]) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}

export const SNAPSHOT_VERSION = 1;

/** 校验并生成要写盘的文件清单（不碰 io）。 */
export function snapshotFilesOf(id, snapshot, options = {}) {
  const limits = options.limits || PACKAGE_LIMITS;
  if (!snapshot || typeof snapshot !== 'object') throw new PackageFormatError('PACKAGE_INVALID', '源包快照为空');
  const kind = String(snapshot.kind || '');
  if (!['design', 'layers'].includes(kind)) {
    throw new PackageFormatError('PACKAGE_KIND_UNSUPPORTED', `只有设计包/layers 历史包可保存为编辑草稿（收到 ${kind || 'unknown'}）`);
  }
  const rawEntries = Array.isArray(snapshot.entries) ? snapshot.entries : [];
  const checked = validatePackageEntryList(rawEntries.map((entry) => ({
    name: entry.path || entry.name,
    data: entry.data,
    size: entry.data?.length ?? 0,
    method: entry.method ?? 0,
    compressedSize: entry.compressedSize ?? 0,
    crc32: entry.crc32,
  })), limits);
  const entries = checked.entries.map((entry, index) => ({
    index,
    path: entry.name,
    size: entry.data.length,
    method: entry.method ?? 0,
    crc32: crc32Of(entry.data),
    file: `entry-${index}.bin`,
  }));
  const meta = {
    version: SNAPSHOT_VERSION,
    id: String(id),
    kind,
    origin: String(options.origin || snapshot.origin || 'import'),
    manifest: snapshot.manifest || {},
    design: snapshot.design || {},
    entryIndex: entries,
    createdAt: options.createdAt || new Date().toISOString(),
  };
  const files = [{path: 'snapshot.json', text: JSON.stringify(meta, null, 2), encoding: 'utf8'}];
  checked.entries.forEach((entry, index) => {
    files.push({path: `entry-${index}.bin`, text: base64Encode(entry.data), encoding: 'base64'});
  });
  return {meta, files};
}

/** 原子保存快照目录；验证/写失败抛错且旧快照目录保留。 */
export async function saveSnapshotFiles(rootDir, id, snapshot, io, options = {}) {
  const dir = `${rootDir}/${encodeURIComponent(String(id))}`;
  const {meta, files} = snapshotFilesOf(id, snapshot, options);
  await atomicWriteDirectory(dir, files, io);
  return meta;
}

/** 回读并校验快照（尺寸 + CRC）；损坏/截断抛 SNAPSHOT_CORRUPT。 */
export async function loadSnapshotFiles(rootDir, id, io) {
  const dir = `${rootDir}/${encodeURIComponent(String(id))}`;
  let raw;
  try { raw = await io.readFile(`${dir}/snapshot.json`, 'utf8'); }
  catch (e) { throw Object.assign(new Error(`读源包快照失败：${e?.message || e}`), {code: 'SNAPSHOT_MISSING'}); }
  let meta;
  try { meta = JSON.parse(raw); } catch { throw Object.assign(new Error('源包快照 snapshot.json 损坏'), {code: 'SNAPSHOT_CORRUPT'}); }
  if (!meta || meta.version !== SNAPSHOT_VERSION || !Array.isArray(meta.entryIndex)) {
    throw Object.assign(new Error('源包快照版本或格式不合法'), {code: 'SNAPSHOT_CORRUPT'});
  }
  /* FX-2659：条目字节分 8 路并发读回/校验（顺序与读取结果仍按 entryIndex 排列）。 */
  const indexList = Array.isArray(meta.entryIndex) ? meta.entryIndex : [];
  const entries = new Array(indexList.length);
  const loadOne = async (item) => {
    let text;
    try { text = await io.readFile(`${dir}/${item.file}`, 'base64'); }
    catch { throw Object.assign(new Error(`源包快照条目缺失：${item.path}`), {code: 'SNAPSHOT_CORRUPT'}); }
    const data = base64Decode(text);
    const crc = crc32Of(data);
    if (data.length !== Number(item.size) || (item.crc32 !== undefined && crc !== item.crc32)) {
      throw Object.assign(new Error(`源包快照条目校验失败：${item.path}（声明 ${item.size}/${item.crc32}，实际 ${data.length}/${crc}）`), {code: 'SNAPSHOT_CORRUPT'});
    }
    return {index: item.index, path: item.path, name: item.path, data, method: item.method ?? 0, size: data.length, crc32: crc};
  };
  let cursor = 0;
  let firstError = null;
  const worker = async () => {
    while (!firstError) {
      const i = cursor;
      cursor += 1;
      if (i >= indexList.length) return;
      try { entries[i] = await loadOne(indexList[i]); }
      catch (e) { if (!firstError) firstError = e; return; }
    }
  };
  await Promise.all(Array.from({length: Math.min(8, indexList.length)}, worker));
  if (firstError) throw firstError;
  return {
    id: meta.id,
    kind: meta.kind,
    origin: meta.origin,
    manifest: meta.manifest || {},
    design: meta.design || {},
    entryIndex: meta.entryIndex,
    entries,
  };
}