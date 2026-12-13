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
 */
import RNFS from 'react-native-fs';

const THRESHOLD = 24 * 1024; // 24KB 以上才落文件（小图标留着更省事）
const DIR = `${RNFS.DocumentDirectoryPath}/pyyl-assets`;

let dirReady = false;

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

/** 便宜的确定性哈希（djb2 + 长度）；同一个 data URI 永远落到同一个文件。 */
function hashOf(text: string): string {
  let h = 5381;
  const step = Math.max(1, Math.floor(text.length / 4096));
  for (let i = 0; i < text.length; i += step) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return `${(h >>> 0).toString(36)}${text.length.toString(36)}`;
}

/** data:image/png;base64,xxxx → file:///.../pyyl-assets/<hash>.png */
async function toFile(uri: string): Promise<string> {
  if (uri.length < THRESHOLD) return uri;
  const m = /^data:image\/([a-z0-9.+-]+);base64,(.+)$/i.exec(uri);
  if (!m) return uri;
  const ok = await ensureDir();
  if (!ok) return uri;
  const ext = m[1].toLowerCase().replace('jpeg', 'jpg');
  const path = `${DIR}/${hashOf(uri)}.${ext}`;
  try {
    if (!(await RNFS.exists(path))) {
      /* 保留原始 base64（`decodeBase64` 只接受纯 base64，去掉头部即可）。 */
      await RNFS.writeFile(path, m[2], 'base64');
    }
    return `file://${path}`;
  } catch {
    return uri;
  }
}

async function walk(value: unknown, depth = 0): Promise<unknown> {
  if (depth > 12 || value == null) return value;
  if (typeof value === 'string') {
    return value.startsWith('data:image/') ? await toFile(value) : value;
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) out.push(await walk(item, depth + 1));
    return out;
  }
  if (typeof value === 'object') {
    /* 只处理普通对象；Uint8Array / 类实例原样保留。 */
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = await walk(item, depth + 1);
    }
    return out;
  }
  return value;
}

/**
 * 把设计对象里的大图落成文件。返回**新对象**（不改原对象）。
 *
 * FX-2237bh：先做一次「有没有 data:image」的只读探测 —— 没有就直接返回原对象。
 * 编辑器每 900ms 自动存一次草稿，轻稿（只有 file:// 路径）不该每次都被整棵复制一遍。
 */
export async function materializeDesignAssets<T>(design: T): Promise<T> {
  try {
    if (!hasDataImage(design)) return design;
    return (await walk(design)) as T;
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
