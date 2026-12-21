/**
 * fonts.ts —— 网页字体库（`/api/editor/font-library`）+ 按需下载缓存。
 *
 * 事实：`src/web/font-library` 只有 index.json（元数据），字体字节由站点
 * `/assets/fonts/<file>` 提供。App 不预置字体（CJK 单个 2–12MB），
 * 只在用户选了字体并编译时按需下载，缓存在 App 私有目录。
 */
import RNFS from 'react-native-fs';
import {NativeModules, Platform} from 'react-native';
import {decodeBase64, encodeBase64} from './base64';
import {registerFont} from '../../engine/bridge';
import {PREVIEW_FONT_FAMILIES} from './previewFonts.generated';
import {
  beginDownloadProgress,
  endDownloadProgress,
  hideDownloadProgress,
  updateDownloadProgress,
} from './downloadProgress';

export type FontEntry = {
  id: string;
  family: string;
  nameZh: string;
  file: string;
  bytes: number;
  cjk: boolean;
  categories: string[];
  /** 中文覆盖说明（网页卡片上那一行）。 */
  coverage?: string;
  /** 许可（例如 OFL-1.1）。 */
  license?: string;
  /** 字重（400 / 100 900 可变）。 */
  weight?: string;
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
    coverage: String(raw.coverage ?? ''),
    license: String(raw.license ?? ''),
    weight: String(raw.weight ?? ''),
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

export type FontManifest = {
  total: number;
  categories: {id: string; count: number}[];
};

/** FX-2237cj：与网页「开源字体库」同一份目录清单（分类 + 计数）。 */
export async function fetchFontManifest(): Promise<FontManifest> {
  try {
    const res = await fetch(`${API}?for=editor&manifest=1`, {headers: {Accept: 'application/json'}});
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as {total?: number; categories?: {id?: string; count?: number}[]};
    const categories = Array.isArray(body.categories)
      ? body.categories.map(item => ({id: String(item.id ?? ''), count: Number(item.count) || 0})).filter(item => item.id)
      : [];
    return {total: Number(body.total) || 0, categories};
  } catch {
    /* 兜底：用本机兜底清单算分类。 */
    const cats = new Map<string, number>();
    for (const font of FALLBACK_FONTS) for (const cat of font.categories) cats.set(cat, (cats.get(cat) || 0) + 1);
    return {
      total: FALLBACK_FONTS.length,
      categories: [...cats.entries()].map(([id, count]) => ({id, count})),
    };
  }
}

export type FontPage = {total: number; families: FontEntry[]; hasMore: boolean};

/** 服务端分页（q / category / coverage / offset / limit），与网页同一条接口。 */
export async function listFontPage(
  params: {q?: string; category?: string; coverage?: string; offset?: number; limit?: number} = {},
): Promise<FontPage> {
  const {q = '', category = '', coverage = '', offset = 0, limit = 24} = params;
  const query = [
    'for=editor',
    `limit=${encodeURIComponent(String(limit))}`,
    `offset=${encodeURIComponent(String(offset))}`,
    q ? `q=${encodeURIComponent(q)}` : '',
    category ? `category=${encodeURIComponent(category)}` : '',
    coverage ? `coverage=${encodeURIComponent(coverage)}` : '',
  ].filter(Boolean).join('&');
  try {
    const res = await fetch(`${API}?${query}`, {headers: {Accept: 'application/json'}});
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as {
      total?: number;
      hasMore?: boolean;
      families?: Record<string, unknown>[];
    };
    const families = (body.families ?? []).map(normalize).filter((f): f is FontEntry => Boolean(f));
    return {
      total: Number(body.total) || families.length,
      families,
      hasMore: body.hasMore === true || offset + families.length < (Number(body.total) || 0),
    };
  } catch {
    /* 断网：本机兜底清单按同样的条件过滤（至少能选那 10 款）。 */
    const needle = q.trim().toLowerCase();
    let list = FALLBACK_FONTS;
    if (category) list = list.filter(font => font.categories.includes(category));
    if (coverage === 'cjk') list = list.filter(font => font.cjk);
    else if (coverage === 'non-cjk') list = list.filter(font => !font.cjk);
    if (needle) list = list.filter(font => `${font.id} ${font.family} ${font.nameZh}`.toLowerCase().includes(needle));
    const sliced = list.slice(offset, offset + limit);
    return {total: list.length, families: sliced, hasMore: offset + sliced.length < list.length};
  }
}

export function fontUrl(file: string): string {
  return `${BASE}${file.replace(/^\/+/, '')}`;
}

function cachePath(file: string): string {
  return `${DIR}/${file.replace(/[^a-zA-Z0-9._-]/g, '__')}`;
}

/** 读缓存 → 没有就下载 → 写缓存。返回真实字节。
    FX-2237：下载走 XHR，带真实字节进度（RN 的 fetch 拿不到 progress）。 */
export async function loadFontBytes(
  entry: FontEntry,
  onProgress?: (ratio: number | null) => void,
): Promise<Uint8Array> {
  const path = cachePath(entry.file);
  if (await RNFS.exists(path)) {
    onProgress?.(1);
    return decodeBase64(await RNFS.readFile(path, 'base64'));
  }
  const url = fontUrl(entry.file);
  const bytes = await downloadFontBytes(url, onProgress);
  if (!bytes.length) throw new Error('字体字节为空');
  if (!(await RNFS.exists(DIR))) await RNFS.mkdir(DIR);
  await RNFS.writeFile(path, encodeBase64(bytes), 'base64');
  return bytes;
}

function downloadFontBytes(
  url: string,
  onProgress?: (ratio: number | null) => void,
): Promise<Uint8Array> {
  if (typeof XMLHttpRequest === 'undefined') {
    /* 非 RN 环境（Node 测试）退回 fetch：没有 progress，但行为一致。 */
    return fetch(url)
      .then(res => {
        if (!res.ok) throw new Error(`字体下载失败 HTTP ${res.status}`);
        onProgress?.(1);
        return res.arrayBuffer().then(buf => new Uint8Array(buf));
      });
  }
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', url);
    xhr.responseType = 'arraybuffer';
    xhr.timeout = 120000;
    xhr.onprogress = event => {
      if (event.lengthComputable && event.total > 0) onProgress?.(event.loaded / event.total);
      else onProgress?.(null);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300 && xhr.response) {
        onProgress?.(1);
        resolve(new Uint8Array(xhr.response as ArrayBuffer));
      } else {
        reject(new Error(`字体下载失败 HTTP ${xhr.status}`));
      }
    };
    xhr.onerror = () => reject(new Error('字体下载失败（网络错误）'));
    xhr.ontimeout = () => reject(new Error('字体下载超时'));
    xhr.send();
  });
}

/** 单独选一个网页字体时用：自动开/关全局进度浮层。 */
export async function loadFontBytesWithProgress(entry: FontEntry): Promise<Uint8Array> {
  const label = `正在下载字体 ${entry.nameZh || entry.family}`;
  beginDownloadProgress(label, 0);
  try {
    const bytes = await loadFontBytes(entry, ratio => updateDownloadProgress(ratio, label));
    endDownloadProgress();
    return bytes;
  } catch (error) {
    hideDownloadProgress();
    throw error;
  }
}

/** 选中字体时顺手把字节下到本机（下次编译不用再等）；失败只影响速度，不挡选字体。 */
export async function prefetchFont(entry: FontEntry): Promise<boolean> {
  try {
    await loadFontBytesWithProgress(entry);
    return true;
  } catch {
    return false;
  }
}

export async function fontCacheBytes(): Promise<{files: number; bytes: number}> {
  if (!(await RNFS.exists(DIR))) return {files: 0, bytes: 0};
  const list = await RNFS.readDir(DIR);
  const files = list.filter(f => f.isFile());
  return {files: files.length, bytes: files.reduce((a, f) => a + (Number(f.size) || 0), 0)};
}

/**
 * FX-2209 / FX-2237：RN 不能直接加载 WOFF2，但可以加载 **随包 TTF**（assets/fonts）。
 * build-preview-fonts.mjs 已把网页字体库里的 44 个拉丁家族转成同名 TTF 打进 APK，
 * 所以：
 *   · 字体库里的拉丁字体 ⇒ 直接用真实家族（所见即所得）；
 *   · 上传的 TTF/OTF ⇒ 由原生 FontLoader 在运行时注册（也会进 loadedFamilies）；
 *   · 中文家族 / 确实没有随包字体 ⇒ 按类别退回系统族，至少能看出衬线/等宽/窄体/手写。
 */
const BUNDLED = new Set<string>(PREVIEW_FONT_FAMILIES as unknown as string[]);
const loadedFamilies = new Set<string>();

/** 类别代表：保证每个类别都能加载到一张真实 TTF（没有随包原字体时才用）。 */
const CATEGORY_FALLBACK = {
  serif: 'Lora',
  mono: 'Fira Code',
  condensed: 'Barlow Condensed',
  script: 'Caveat',
  tech: 'Orbitron',
  display: 'Bebas Neue',
  sans: 'Archivo',
} as const;

let fontLoaderWarned = false;
/** 上传字体文件名（family）→ 原生注册后的实际 PostScript/family 名（iOS/Android 都可能不同）。 */
const nativeFontAliases = new Map<string, string>();

/**
 * 运行时注册上传字体（TTF/OTF）；失败返回 false，由调用方回退并如实提示。
 * Android: FontLoaderModule（Typeface + ReactFontManager）
 * iOS (FX-2700): PyylFontLoader（CoreText 持久注册 + Application Support/PyylFonts 落盘 + NSUserDefaults 索引）
 */
export async function loadNativeFont(family: string, filePath: string): Promise<boolean> {
  if (loadedFamilies.has(family)) return true;
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') return false;
  const loader = NativeModules.PyylFontLoader as
    | {
        loadFont?: (f: string, p: string) => Promise<unknown>;
        getFont?: (f: string) => Promise<Record<string, unknown> | undefined>;
      }
    | undefined;
  if (!loader?.loadFont) {
    fontLoaderWarned = true; /* 可选能力不许拖垮主流程：没有原生模块就退回系统族，不抛错。 */
    return false;
  }
  try {
    let result: unknown = await loader.loadFont(family, filePath);
    if (!result && loader.getFont) {
      result = await loader.getFont(family).catch(() => null);
    }
    const record = (result && typeof result === 'object' ? result : {}) as Record<string, unknown>;
    const actual = String(record.postScriptName || record.fontFamily || '').trim();
    if (actual) {
      nativeFontAliases.set(family, actual);
      loadedFamilies.add(actual);
    }
    loadedFamilies.add(family);
    return true;
  } catch {
    return false;
  }
}

/** 当前字体能不能在预览里用真实字形（随包 TTF 或已注册的上传字体）。 */
export function hasPreviewFont(family?: string): boolean {
  const name = String(family || '').trim();
  if (!name) return false;
  return BUNDLED.has(name) || loadedFamilies.has(name);
}

export function previewFontFamily(family?: string): string | undefined {
  const name = String(family || '').trim();
  if (!name) return undefined;
  if (BUNDLED.has(name)) return name;
  if (loadedFamilies.has(name)) return nativeFontAliases.get(name) || name;
  const f = name.toLowerCase();
  /* 中文家族不可能靠拉丁 TTF 显示；用系统衬线/黑体，至少语义正确。 */
  if (/noto sans sc|思源黑体|lxgw|zcool|mashan|long cang|zhi mang|liu jian/.test(f)) return 'sans-serif';
  if (/noto serif sc|思源宋体|serif|song|宋|明朝|lora|cinzel|merriweather|baskerville|playfair|source serif/.test(f)) return CATEGORY_FALLBACK.serif;
  if (/mono|code|等宽|console|vt323|share tech|press start|jetbrains/.test(f)) return CATEGORY_FALLBACK.mono;
  if (/condensed|narrow|bebas|anton|oswald|impact|barlow|teko|rajdhani|saira/.test(f)) return CATEGORY_FALLBACK.condensed;
  if (/hand|script|casual|cursive|round|圆|comic|pacifico|lobster|caveat|dancing/.test(f)) return CATEGORY_FALLBACK.script;
  if (/tech|orbitron|exo|chakra|audiowide|syncopate|michroma|space grotesk/.test(f)) return CATEGORY_FALLBACK.tech;
  if (/bold|black|heavy|标题|righteous|major mono/.test(f)) return CATEGORY_FALLBACK.display;
  return CATEGORY_FALLBACK.sans;
}

type FontUser = {fontFamily?: string; fontFile?: string; fontWeight?: number; fontSource?: string};

/**
 * 编译前准备：把设计里用到的字体下载/缓存并注册到引擎舱。
 * 返回失败清单（空 = 全部就绪）；调用方决定是否阻断（当前策略：提示后继续，回退内置字体）。
 */
export async function prepareDesignFonts(
  design: {layers: FontUser[]},
  onProgress?: (label: string) => void,
  options: {
    /** true = 不驱动全局 DownloadProgressBar（安装流程自己用统一进度条，不再弹第二个窗口）。 */
    silent?: boolean;
    /** 本函数内部的真实施工比例（字体数 + 单字体下载比例）。 */
    onRatio?: (ratio: number, label?: string) => void;
  } = {},
): Promise<string[]> {
  const seen = new Set<string>();
  const jobs: FontUser[] = [];
  for (const layer of design.layers) {
    const family = String(layer.fontFamily || '').trim();
    if (!family || !(layer.fontFile || layer.fontSource === 'upload')) continue;
    if (seen.has(family)) continue;
    seen.add(family);
    jobs.push(layer);
  }
  const silent = options.silent === true;
  if (!jobs.length) {
    options.onRatio?.(1);
    return [];
  }
  const catalog = await listFonts();
  const failed: string[] = [];
  const total = jobs.length;
  let done = 0;
  const report = (ratio: number, label: string) => {
    const safe = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
    options.onRatio?.(safe, label);
    if (!silent) updateDownloadProgress(safe, label);
  };
  if (!silent) beginDownloadProgress('正在准备字体…', 0);
  try {
    for (const layer of jobs) {
      const family = String(layer.fontFamily);
      const label = `字体 ${family}`;
      report(done / total, label);
      onProgress?.(label);
      /* FX-2209：「上传字体」不在字体库目录里，直接把本地文件注册进引擎。 */
      const local = String(layer.fontFile || '');
      if (layer.fontSource === 'upload' || /^(file:|\/)/.test(local)) {
        try {
          const path = local.replace(/^file:\/\//, '');
          /* 原生预览注册（Android Typeface / iOS CoreText 持久字体），与引擎舱共用同一份字节。 */
          await loadNativeFont(family, local);
          const b64 = await RNFS.readFile(path, 'base64');
          await registerFont(family, layer.fontWeight || 400, decodeBase64(b64));
        } catch (e) {
          failed.push(`${family}（上传文件读不到：${e instanceof Error ? e.message : '未知错误'}）`);
        }
        done += 1;
        report(done / total, label);
        continue;
      }
      const entry = catalog.find(f => f.file === layer.fontFile || f.family === family);
      if (!entry) {
        failed.push(`${family}（字体库里没有）`);
        done += 1;
        report(done / total, label);
        continue;
      }
      try {
        const bytes = await loadFontBytes(entry, ratio =>
          report((done + (ratio ?? 0)) / total, `正在下载 ${entry.nameZh || entry.family}`),
        );
        await registerFont(entry.family, layer.fontWeight || 600, bytes);
      } catch (e) {
        failed.push(`${family}（${e instanceof Error ? e.message : '注册失败'}）`);
      }
      done += 1;
      report(done / total, label);
    }
    options.onRatio?.(1);
    if (!silent) endDownloadProgress();
    return failed;
  } catch (error) {
    if (!silent) hideDownloadProgress();
    throw error;
  }
}
