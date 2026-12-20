/**
 * packageFormat.mjs — 表盘源包（ZIP/设计包/BIN）的共享纯逻辑。
 *
 * 单一真源：App（RN/Metro）、本地引擎（mobile esbuild → engine-bundle/Android/iOS）
 * 与 Node 测试都从这里取「限制、路径校验、分类、条目快照投影」，
 * 不再各写一份 name/重复/越界/size 规则。
 *
 * 不依赖 Buffer / node:zlib / node:fs —— 解压交给可靠读取器（ZipReader 的
 * readPackageZipEntries，STORE/DEFLATE + CRC + 上限），本模块只做纯校验与分类。
 */
import {decodeUtf8} from '../editor-core/bytes.mjs';

export const PACKAGE_LIMITS = Object.freeze({
  maxEntries: 2000,
  maxEntryBytes: 32 * 1024 * 1024,
  maxTotalBytes: 128 * 1024 * 1024,
  maxPathLength: 512,
});

export class PackageFormatError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = 'PackageFormatError';
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}

/** 文件签名判定：ZIP / 表盘 BIN / 未知。BIN 不是 ZIP 也不是设计源包。 */
export function detectContainerSignature(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  if (
    data.length >= 4 &&
    data[0] === 0x50 &&
    data[1] === 0x4b &&
    ((data[2] === 0x03 && data[3] === 0x04) ||
      (data[2] === 0x05 && data[3] === 0x06) ||
      (data[2] === 0x07 && data[3] === 0x08))
  ) {
    return {container: 'zip', signature: 'PK'};
  }
  const ascii =
    data.length >= 4
      ? String.fromCharCode(data[0]) + String.fromCharCode(data[1]) + String.fromCharCode(data[2]) + String.fromCharCode(data[3])
      : '';
  const literalBin = data.length >= 2 && data[0] === 0x09 && data[1] === 0x3a;
  const magicBin = data.length >= 10 * 1024 && /^[0-9]{3}[AR]$/.test(ascii);
  if (literalBin || magicBin) {
    return {container: 'bin', signature: literalBin ? '0x093A' : ascii};
  }
  return {container: 'unknown', signature: ''};
}

/**
 * 校验单个 ZIP 条目名。返回规范化路径（统一 '/'）。
 * 拒绝：空、控制字符/NUL、绝对路径、Windows 盘符、反斜杠、空段、'.'/'..'、超长。
 */
export function validatePackagePath(name, limits = PACKAGE_LIMITS) {
  if (typeof name !== 'string' || !name.length) {
    throw new PackageFormatError('ZIP_PATH_INVALID', 'ZIP 条目名为空');
  }
  if (name.length > limits.maxPathLength) {
    throw new PackageFormatError('ZIP_LIMIT_EXCEEDED', `ZIP 条目名超过 ${limits.maxPathLength} 字符：${name.slice(0, 80)}…`);
  }
  for (let i = 0; i < name.length; i += 1) {
    const code = name.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      throw new PackageFormatError('ZIP_PATH_INVALID', 'ZIP 条目名包含控制字符/NUL');
    }
  }
  if (name.includes('\\')) {
    throw new PackageFormatError('ZIP_PATH_INVALID', `ZIP 条目名包含反斜杠：${name}`);
  }
  if (name.startsWith('/')) {
    throw new PackageFormatError('ZIP_PATH_TRAVERSAL', `ZIP 条目为绝对路径：${name}`);
  }
  if (/^[A-Za-z]:/.test(name)) {
    throw new PackageFormatError('ZIP_PATH_TRAVERSAL', `ZIP 条目含盘符路径：${name}`);
  }
  const isDirectory = name.endsWith('/');
  const body = isDirectory ? name.slice(0, -1) : name;
  if (!body) {
    throw new PackageFormatError('ZIP_PATH_TRAVERSAL', `ZIP 条目为根目录：${name}`);
  }
  const segments = body.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') {
      throw new PackageFormatError('ZIP_PATH_TRAVERSAL', `ZIP 条目路径越界：${name}`);
    }
  }
  return {path: body, isDirectory};
}

/**
 * 校验条目清单（解压前用 name/size/method，解压后用 name/data）。
 * 返回规范化后的文件条目（目录条目验证后剔除，不进入快照）。
 */
export function validatePackageEntryList(entries, limits = PACKAGE_LIMITS) {
  if (!Array.isArray(entries)) throw new PackageFormatError('PACKAGE_INVALID', 'ZIP 条目清单不是数组');
  if (entries.length > limits.maxEntries) {
    throw new PackageFormatError('ZIP_LIMIT_EXCEEDED', `ZIP 条目数 ${entries.length} 超过上限 ${limits.maxEntries}`);
  }
  const seen = new Map();
  const files = [];
  let total = 0;
  for (let i = 0; i < entries.length; i += 1) {
    const raw = entries[i] || {};
    const name = String(raw.name ?? '');
    const checked = validatePackagePath(name, limits);
    if (seen.has(checked.path)) {
      throw new PackageFormatError(
        'ZIP_DUPLICATE_ENTRY',
        `ZIP 存在重复条目：${checked.path}（第 ${seen.get(checked.path) + 1} 与第 ${i + 1} 项）`,
        {path: checked.path, firstIndex: seen.get(checked.path), duplicateIndex: i},
      );
    }
    seen.set(checked.path, i);
    const method = raw.method;
    if (method !== undefined && method !== 0 && method !== 8) {
      throw new PackageFormatError('ZIP_UNSUPPORTED_METHOD', `条目 ${checked.path} 使用不支持的压缩方法 ${method}（仅支持 STORE/DEFLATE）`);
    }
    const size = Number(raw.size ?? raw.data?.length ?? 0);
    const compressedSize = Number(raw.compressedSize ?? 0);
    if (!Number.isFinite(size) || size < 0 || !Number.isFinite(compressedSize) || compressedSize < 0) {
      throw new PackageFormatError('PACKAGE_INVALID', `条目 ${checked.path} 尺寸非法`);
    }
    if (size > limits.maxEntryBytes) {
      throw new PackageFormatError('ZIP_LIMIT_EXCEEDED', `条目 ${checked.path} 大小 ${size} 超过上限 ${limits.maxEntryBytes}`);
    }
    if (raw.data && raw.data.length !== undefined && Number(raw.data.length) !== size) {
      throw new PackageFormatError('ZIP_SIZE_MISMATCH', `条目 ${checked.path} 声明 ${size} 与实际 ${raw.data.length} 不一致`);
    }
    total += size;
    if (total > limits.maxTotalBytes) {
      throw new PackageFormatError('ZIP_LIMIT_EXCEEDED', `ZIP 解压总大小超过上限 ${limits.maxTotalBytes}`);
    }
    if (raw.data && checked.isDirectory) continue;
    if (checked.isDirectory) continue;
    files.push({...raw, name: checked.path, path: checked.path, index: files.length});
  }
  return {entries: files, totalBytes: total, directoryCount: entries.length - files.length};
}

function parseJsonEntry(entriesByName, name, required) {
  const entry = entriesByName.get(name);
  if (!entry) {
    if (required) throw new PackageFormatError('PACKAGE_FILE_MISSING', `缺少 ${name}`);
    return {};
  }
  const text = decodeUtf8(entry.data || new Uint8Array());
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not object');
    }
    return parsed;
  } catch {
    throw new PackageFormatError('PACKAGE_JSON_INVALID', `${name} 不是合法 JSON 对象`, {path: name});
  }
}

/**
 * 按目录与内容识别包类型：
 *   design   — manifest.json + design.json（components 完整设计）
 *   layers   — 含 design.json 的 layers 历史包（layers 数组；manifest 可缺）
 *   archive  — info.json + watchface_<W>x<H>/ 原始表盘包
 *   bin      — 表盘 BIN（不是 ZIP 源包）
 * 仅 info.json 缺 watchface 目录 → ARCHIVE_INCOMPLETE；其它未知 → PACKAGE_UNKNOWN。
 */
export function classifyPackageEntries(entries, options = {}) {
  const limits = options.limits || PACKAGE_LIMITS;
  const bytes = options.bytes;
  if (bytes) {
    const sig = detectContainerSignature(bytes);
    if (sig.container === 'bin') {
      return {kind: 'bin', editable: false, manifest: {}, design: {}, entryIndex: [], entries: [], signature: sig.signature};
    }
    if (sig.container !== 'zip') {
      throw new PackageFormatError('NOT_ZIP', '文件既不是 ZIP 设计源包，也不是表盘 BIN（签名不识别）');
    }
  }
  const checked = validatePackageEntryList(entries, limits);
  const files = checked.entries;
  const byName = new Map(files.map((entry) => [entry.name, entry]));
  const hasManifest = byName.has('manifest.json');
  const hasDesign = byName.has('design.json');
  const hasInfo = [...byName.keys()].some((name) => name.toLowerCase() === 'info.json');
  const hasWatchfaceDir = [...byName.keys()].some((name) => /^watchface_\d+x\d+\//.test(name));
  const entryIndex = files.map((entry, index) => ({
    index,
    path: entry.name,
    size: entry.data ? entry.data.length : Number(entry.size ?? 0),
    method: entry.method ?? 0,
    compressedSize: Number(entry.compressedSize ?? 0),
    ...(entry.crc32 !== undefined ? {crc32: entry.crc32} : null),
  }));

  if (hasManifest && hasDesign) {
    const manifest = parseJsonEntry(byName, 'manifest.json', true);
    const design = parseJsonEntry(byName, 'design.json', true);
    if (Array.isArray(design.layers)) {
      return {kind: 'layers', editable: true, manifest, design, entryIndex, entries: files};
    }
    if (Array.isArray(design.components)) {
      return {kind: 'design', editable: true, manifest, design, entryIndex, entries: files};
    }
    throw new PackageFormatError('DESIGN_INVALID', 'design.json 既没有 components 数组也没有 layers 数组');
  }
  if (hasDesign) {
    const design = parseJsonEntry(byName, 'design.json', true);
    if (Array.isArray(design.layers)) {
      return {kind: 'layers', editable: true, manifest: {}, design, entryIndex, entries: files};
    }
    if (Array.isArray(design.components)) {
      throw new PackageFormatError('DESIGN_MANIFEST_MISSING', '设计包缺少 manifest.json（只有 design.json）');
    }
    throw new PackageFormatError('DESIGN_INVALID', 'design.json 既没有 components 数组也没有 layers 数组');
  }
  if (hasInfo) {
    if (!hasWatchfaceDir) {
      throw new PackageFormatError('ARCHIVE_INCOMPLETE', '包内只有 info.json，缺少 watchface_<W>x<H>/ 目录');
    }
    const infoName = [...byName.keys()].find((name) => name.toLowerCase() === 'info.json');
    const info = parseJsonEntry(byName, infoName, true);
    return {kind: 'archive', editable: false, manifest: info, design: {}, entryIndex, entries: files};
  }
  throw new PackageFormatError('PACKAGE_UNKNOWN', '包内没有 manifest.json/design.json，也没有 info.json + watchface_* 目录');
}

/** 由已解压条目创建共享快照（纯函数；handle 由引擎/调用方挂上）。 */
export function createPackageSnapshot(input) {
  const {bytes, entries, handle} = input;
  const classified = classifyPackageEntries(entries, {bytes, limits: input.limits});
  return {
    ...(handle !== undefined ? {handle} : null),
    kind: classified.kind,
    editable: classified.editable,
    ...(classified.signature ? {signature: classified.signature} : null),
    manifest: classified.manifest,
    design: classified.design,
    entryIndex: classified.entryIndex,
    entries: (classified.entries || []).map((entry, index) => ({
      index,
      name: entry.name,
      path: entry.name,
      data: entry.data,
      method: entry.method ?? 0,
      size: entry.data ? entry.data.length : Number(entry.size ?? 0),
      ...(entry.crc32 !== undefined ? {crc32: entry.crc32} : null),
    })),
  };
}

/** 按句柄快照的 index 列表取条目（桥只传 handle + indexes，不重复传整包）。 */
export function selectSnapshotEntries(snapshot, indexes) {
  if (!snapshot || !Array.isArray(snapshot.entries)) {
    throw new PackageFormatError('PACKAGE_HANDLE_NOT_FOUND', '源包快照句柄不存在或已释放');
  }
  const wanted = Array.isArray(indexes) && indexes.length
    ? indexes
    : snapshot.entries.map((entry) => entry.index);
  return wanted.map((index) => {
    const entry = snapshot.entries[index];
    if (!entry) throw new PackageFormatError('PACKAGE_ENTRY_MISSING', `源包快照没有索引 ${index}`);
    return entry;
  });
}

/** 快照 → 完整编辑器 createProject 条目（共用源包逐字节，不改路径/字节）。 */
export function projectEntriesForPro(snapshot) {
  if (!snapshot || snapshot.kind === 'bin' || snapshot.kind === 'archive') {
    throw new PackageFormatError('PACKAGE_KIND_UNSUPPORTED', `只有设计包/layers 历史包可进完整编辑器（收到 ${snapshot?.kind || 'unknown'}）`);
  }
  return (snapshot.entries || []).map((entry) => ({
    path: entry.path || entry.name,
    data: entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data || []),
  }));
}

/** layers 历史包 → 简易编辑器模型（保留原 layers 与 origin；不伪造组件）。 */
export function legacyLayersToEditorDesign(design, input = {}) {
  if (!design || !Array.isArray(design.layers)) {
    throw new PackageFormatError('DESIGN_INVALID', 'layers 历史包缺 layers 数组');
  }
  const targetId = String(input.targetId || design.targetId || 'pace-4');
  return {
    ...design,
    id: String(input.id || design.id || `layers-${Date.now()}`),
    name: String(input.name || design.name || '导入的表盘'),
    targetId,
    origin: design.origin || input.origin || 'import',
    palette: Array.isArray(design.palette) ? design.palette : ['#FBF8F2', '#FBF8F2'],
    layers: JSON.parse(JSON.stringify(design.layers)),
    aod: design.aod && Array.isArray(design.aod.layers)
      ? JSON.parse(JSON.stringify(design.aod))
      : {mode: 'custom', backgroundColor: '#000000', layers: []},
    updatedAt: new Date().toISOString(),
  };
}

/** 快照内容摘要输入：条目名+字节（用于两模式/重开逐项哈希核对）。 */
export function snapshotEntryManifest(snapshot) {
  return (snapshot?.entries || []).map((entry) => ({
    index: entry.index,
    path: entry.path || entry.name,
    size: entry.data?.length ?? 0,
  }));
}