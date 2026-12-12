/**
 * fonts.ts —— 网页字体库（`/api/editor/font-library`）+ 按需下载缓存。
 *
 * 事实：`src/web/font-library` 只有 index.json（元数据），字体字节由站点
 * `/assets/fonts/<file>` 提供。App 不预置字体（CJK 单个 2–12MB），
 * 只在用户选了字体并编译时按需下载，缓存在 App 私有目录。
 */
import RNFS from 'react-native-fs';
import {decodeBase64, encodeBase64} from './base64';
import {registerFont} from '../../engine/bridge';

export type FontEntry = {
  id: string;
  family: string;
  nameZh: string;
  file: string;
  bytes: number;
  cjk: boolean;
  categories: string[];
};

const API = 'https://pyyl.club/api/editor/font-library';
const BASE = 'https://pyyl.club/assets/fonts/';
const DIR = `${RNFS.DocumentDirectoryPath}/fonts`;

/** 站点字体接口不可达时的兜底清单（这些文件在站点上实测存在）。 */
export const FALLBACK_FONTS: FontEntry[] = [
  {id: 'inter', family: 'Inter', nameZh: 'Inter', file: 'inter-400.woff2', bytes: 23664, cjk: false, categories: ['无衬线']},
  {id: 'montserrat', family: 'Montserrat', nameZh: 'Montserrat', file: 'open/montserrat.woff2', bytes: 215968, cjk: false, categories: ['无衬线']},
  {id: 'roboto', family: 'Roboto', nameZh: 'Roboto', file: 'open/roboto.woff2', bytes: 222128, cjk: false, categories: ['无衬线']},
  {id: 'barlow', family: 'Barlow', nameZh: 'Barlow', file: 'open/barlow.woff2', bytes: 38456, cjk: false, categories: ['无衬线']},
  {id: 'bebasneue', family: 'Bebas Neue', nameZh: 'Bebas Neue', file: 'open/bebasneue.woff2', bytes: 21512, cjk: false, categories: ['标题']},
  {id: 'orbitron', family: 'Orbitron', nameZh: 'Orbitron', file: 'open/orbitron.woff2', bytes: 16028, cjk: false, categories: ['科技']},
  {id: 'anton', family: 'Anton', nameZh: 'Anton', file: 'open/anton.woff2', bytes: 57412, cjk: false, categories: ['标题']},
  {id: 'firacode', family: 'Fira Code', nameZh: 'Fira Code', file: 'open/firacode.woff2', bytes: 106220, cjk: false, categories: ['等宽']},
  {id: 'notosanssc', family: 'Noto Sans SC', nameZh: '思源黑体', file: 'open/notosanssc.woff2', bytes: 7782072, cjk: true, categories: ['无衬线', '中文']},
  {id: 'notoserifsc', family: 'Noto Serif SC', nameZh: '思源宋体', file: 'open/notoserifsc.woff2', bytes: 11032420, cjk: true, categories: ['衬线', '中文']},
];

let cache: FontEntry[] | null = null;

function normalize(raw: Record<string, unknown>): FontEntry | null {
  const family = String(raw.family ?? raw.id ?? '').trim();
  const file = String(raw.file ?? '').trim();
  if (!family || !file) return null;
  return {
    id: String(raw.id ?? family),
    family,
    nameZh: String(raw.nameZh ?? family),
    file,
    bytes: Number(raw.bytes) || 0,
    cjk: raw.cjk === true || raw.coverage === '简体中文广覆盖',
    categories: Array.isArray(raw.categories) ? raw.categories.map(String) : [],
  };
}

export async function listFonts(): Promise<FontEntry[]> {
  if (cache) return cache;
  try {
    const res = await fetch(API, {headers: {Accept: 'application/json'}});
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as {families?: Record<string, unknown>[]};
    const list = (body.families ?? []).map(normalize).filter((f): f is FontEntry => Boolean(f));
    cache = list.length ? list : FALLBACK_FONTS;
  } catch {
    cache = FALLBACK_FONTS;
  }
  return cache;
}

export function fontUrl(file: string): string {
  return `${BASE}${file.replace(/^\/+/, '')}`;
}

function cachePath(file: string): string {
  return `${DIR}/${file.replace(/[^a-zA-Z0-9._-]/g, '__')}`;
}

/** 读缓存 → 没有就下载 → 写缓存。返回真实字节。 */
export async function loadFontBytes(entry: FontEntry): Promise<Uint8Array> {
  const path = cachePath(entry.file);
  if (await RNFS.exists(path)) {
    return decodeBase64(await RNFS.readFile(path, 'base64'));
  }
  const res = await fetch(fontUrl(entry.file));
  if (!res.ok) throw new Error(`字体下载失败 HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (!bytes.length) throw new Error('字体字节为空');
  if (!(await RNFS.exists(DIR))) await RNFS.mkdir(DIR);
  await RNFS.writeFile(path, encodeBase64(bytes), 'base64');
  return bytes;
}

export async function fontCacheBytes(): Promise<{files: number; bytes: number}> {
  if (!(await RNFS.exists(DIR))) return {files: 0, bytes: 0};
  const list = await RNFS.readDir(DIR);
  const files = list.filter(f => f.isFile());
  return {files: files.length, bytes: files.reduce((a, f) => a + (Number(f.size) || 0), 0)};
}

/**
 * RN 不能直接加载 WOFF2/TTF：预览只能退回**系统族**（编译后的 BIN 用真字体）。
 * FX-2209：以前几乎所有字体都落到 'sans-serif'，用户选了什么看起来都一样；
 * 现在按族名映射到几档不同的系统族，至少能明显区分衬线 / 等宽 / 窄体 / 手写 / 圆体。
 */
export function previewFontFamily(family?: string): string | undefined {
  if (!family) return undefined;
  const f = family.toLowerCase();
  if (/serif|song|宋|明朝|noto serif|lora|cinzel|merriweather|baskerville|playfair/.test(f)) return 'serif';
  if (/mono|code|等宽|console|vt323|share tech|press start/.test(f)) return 'monospace';
  if (/condensed|narrow|bebas|anton|barlow|oswald|impact/.test(f)) return 'sans-serif-condensed';
  if (/hand|script|casual|cursive|round|圆|comic|pacifico|lobster/.test(f)) return 'cursive';
  if (/bold|black|heavy|标题/.test(f)) return 'sans-serif-medium';
  return 'sans-serif';
}

type FontUser = {fontFamily?: string; fontFile?: string; fontWeight?: number; fontSource?: string};

/**
 * 编译前准备：把设计里用到的字体下载/缓存并注册到引擎舱。
 * 返回失败清单（空 = 全部就绪）；调用方决定是否阻断（当前策略：提示后继续，回退内置字体）。
 */
export async function prepareDesignFonts(
  design: {layers: FontUser[]},
  onProgress?: (label: string) => void,
): Promise<string[]> {
  const used = design.layers.filter(l => l.fontFamily && (l.fontFile || l.fontSource === 'upload'));
  if (!used.length) return [];
  const catalog = await listFonts();
  const failed: string[] = [];
  const seen = new Set<string>();
  for (const layer of used) {
    const family = String(layer.fontFamily);
    if (seen.has(family)) continue;
    seen.add(family);
    /* FX-2209：「上传字体」不在字体库目录里，直接把本地文件注册进引擎。 */
    const local = String(layer.fontFile || '');
    if (layer.fontSource === 'upload' || /^(file:|\/)/.test(local)) {
      try {
        onProgress?.(`注册上传字体 ${family}`);
        const path = local.replace(/^file:\/\//, '');
        const b64 = await RNFS.readFile(path, 'base64');
        await registerFont(family, layer.fontWeight || 400, decodeBase64(b64));
        continue;
      } catch (e) {
        failed.push(`${family}（上传文件读不到：${e instanceof Error ? e.message : '未知错误'}）`);
        continue;
      }
    }
    const entry = catalog.find(f => f.file === layer.fontFile || f.family === family);
    if (!entry) {
      failed.push(`${family}（字体库里没有）`);
      continue;
    }
    try {
      onProgress?.(`下载字体 ${entry.nameZh || entry.family}`);
      const bytes = await loadFontBytes(entry);
      onProgress?.(`注册字体 ${entry.family}`);
      await registerFont(entry.family, layer.fontWeight || 600, bytes);
    } catch (e) {
      failed.push(`${family}（${e instanceof Error ? e.message : '注册失败'}）`);
    }
  }
  return failed;
}
