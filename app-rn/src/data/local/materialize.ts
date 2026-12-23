/**
 * materialize.ts —— 把设计里的巨大 `data:image/...;base64,...` 落成本机文件（FX-2237ba）
 *
 * 站长 2026-12-13：「点编辑器就闪退，闪一下页面就没了」。
 * 面包屑显示 `wizard:load:ok` 之后、首帧之前就崩（没有 JS 异常，也没有 `render-ok`）——
 * 最像的是**内存**：官方导入的表盘把背景 / 官方字模帧 / 控件槽图标 / 状态帧全塞成 base64
 * 放在同一个设计对象里，几十 MB 的字符串既在 JS 堆里、又要被 Image 再解一遍 → 安卓 OOM。
 *
 * 这里把超过阈值的 data URI 写成文件（`Documents/pyyl-assets/...`），设计里只留 `file://路径`：
 * · JS 堆不再扛几十 MB 字符串；
 * · Image / SvgImage 走文件解码，不占桥接内存；
 * · 存草稿也只剩路径（配合 FX-2237ay 的「一份一个 key」）。
 *
 * 只处理 image data URI；其它字段原样。写失败就保留原来的 data URI（不影响主流程）。
 *
 * FX-2659（跟 Link 一致：进入编辑器不在 JS 线程逐个文件等 I/O）：
 * 先按 data URI 去重，再用有界并发落盘；同样内容只算一次 hash、只写一次。
 * 文件路径是内容寻址的（hash + 长度），重复写入相同字节是幂等的，省掉每个文件一次
 * RNFS.exists 桥调用。
 */
import RNFS from 'react-native-fs';
import {extOfUri} from '../../../../src/watchfaces/editor/ResourceResolver.mjs';
import {decodeBase64} from '../../../../src/watchfaces/clink/base64Core.mjs';
import {sha256Hex} from '../../../../src/watchfaces/clink/sha256Core.mjs';

const THRESHOLD = 24 * 1024; // 24KB 以上才落文件（小图标留着更省事）
const MATERIALIZE_CONCURRENCY = 8;
const DIR = `${RNFS.DocumentDirectoryPath}/pyyl-assets`;

let dirReady = false;
const verifiedCache = new Map<string, number>();

async function ensureDir(): Promise<boolean> {
  if (dirReady) return true;
  try {
    if (!(await RNFS.exists(DIR))) await RNFS.mkdir(DIR);
    dirReady = true;
    return true;
  } catch {
    return false;
  }
}

/**
 * P0 FX-2727：真正按图片字节做 sha256 内容寻址（不再按 data URL 文本做 FNV 指纹）。
 * 同内容不同头部/换行复用同一文件；跨草稿、跨进程复用；
 * 已存在文件先回读校验 sha256，损坏则原子重写；内存缓存已校验路径避免重复 I/O。
 */
async function toFile(uri: string): Promise<string> {
  if (uri.length < THRESHOLD) return uri;
  const m = /^data:image\/([a-z0-9.+-]+);base64,(.+)$/i.exec(uri);
  if (!m) return uri;
  const ok = await ensureDir();
  if (!ok) return uri;
  const ext = extOfUri(uri, 'png');
  let bytes: Uint8Array;
  try {
    bytes = decodeBase64(m[2]);
  } catch {
    return uri;
  }
  if (!bytes.length) return uri;
  const sha = sha256Hex(bytes);
  const path = `${DIR}/${sha}.${ext}`;
  try {
    if (verifiedCache.get(path) === bytes.length) return `file://${path}`;
    let valid = false;
    try {
      if (await RNFS.exists(path)) {
        const existing = await RNFS.readFile(path, 'base64');
        valid = sha256Hex(decodeBase64(existing)) === sha;
      }
    } catch {
      valid = false;
    }
    if (!valid) {
      if (typeof RNFS.moveFile === 'function' && typeof RNFS.unlink === 'function') {
        const tmp = `${path}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 8)}.tmp`;
        await RNFS.writeFile(tmp, m[2], 'base64');
        try {
          if (await RNFS.exists(path)) await RNFS.unlink(path).catch(() => {});
          await RNFS.moveFile(tmp, path);
        } catch (e) {
          await RNFS.unlink(tmp).catch(() => {});
          throw e;
        }
      } else {
        await RNFS.writeFile(path, m[2], 'base64');
      }
    }
    verifiedCache.set(path, bytes.length);
    return `file://${path}`;
  } catch {
    return uri;
  }
}

/** 只读收集需要落盘的大图 data URI（去重，不改原对象）。 */
function collectDataImages(value: unknown, out: Set<string>, depth = 0): void {
  if (depth > 12 || value == null) return;
  if (typeof value === 'string') {
    if (value.length >= THRESHOLD && value.charCodeAt(0) === 100 && value.startsWith('data:image/')) {
      out.add(value);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectDataImages(item, out, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return;
    for (const item of Object.values(value as Record<string, unknown>)) collectDataImages(item, out, depth + 1);
  }
}

/** 返回新对象：把已落盘的 data URI 替换成 file:// 路径（不改原对象）。 */
function rewriteWithFiles<T>(value: T, resolved: Map<string, string>, depth = 0): T {
  if (depth > 12 || value == null) return value;
  if (typeof value === 'string') {
    const hit = resolved.get(value);
    return (hit !== undefined ? hit : value) as unknown as T;
  }
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map(item => {
      const repl = rewriteWithFiles(item, resolved, depth + 1);
      if (repl !== item) changed = true;
      return repl;
    });
    return (changed ? next : value) as unknown as T;
  }
  if (typeof value === 'object') {
    /* 只处理普通对象；Uint8Array / 类实例原样保留。 */
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    const input = value as Record<string, unknown>;
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(input)) {
      const repl = rewriteWithFiles(item, resolved, depth + 1);
      if (repl !== item) changed = true;
      out[key] = repl;
    }
    return (changed ? out : value) as unknown as T;
  }
  return value;
}

/**
 * 把设计对象里的大图落成文件。返回**新对象**（不改原对象）。
 *
 * FX-2237bh：先做一次「有没有 data:image」的只读探测 —— 没有就直接返回原对象。
 * 编辑器每 900ms 自动存一次草稿，轻稿（只有 file:// 路径）不该每次都被整棵复制一遍。
 * FX-2659：大图去重后并发落盘（最多 8 个并发），避免 99 张图串行等 RNFS 桥。
 */
export async function materializeDesignAssets<T>(design: T): Promise<T> {
  try {
    if (!hasDataImage(design)) return design;
    const uris = new Set<string>();
    collectDataImages(design, uris);
    if (!uris.size) return design;
    const list = [...uris];
    const resolved = new Map<string, string>();
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < list.length) {
        const uri = list[cursor];
        cursor += 1;
        resolved.set(uri, await toFile(uri));
      }
    };
    await Promise.all(Array.from({length: Math.min(MATERIALIZE_CONCURRENCY, list.length)}, worker));
    return rewriteWithFiles(design, resolved);
  } catch {
    return design;
  }
}

/** 只读探测：设计里有没有还带 base64 图片的字符串（不改对象、命中即返回）。 */
function hasDataImage(value: unknown, depth = 0): boolean {
  if (depth > 10 || value == null) return false;
  if (typeof value === 'string') return value.charCodeAt(0) === 100 && value.startsWith('data:image/');
  if (Array.isArray(value)) {
    for (const item of value) if (hasDataImage(item, depth + 1)) return true;
    return false;
  }
  if (typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return false;
    for (const item of Object.values(value as Record<string, unknown>)) {
      if (hasDataImage(item, depth + 1)) return true;
    }
    return false;
  }
  return false;
}
