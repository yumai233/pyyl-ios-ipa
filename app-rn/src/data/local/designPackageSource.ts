/**
 * designPackageSource.ts — 公开作品设计源包（/api/public/design-package）的 App 侧唯一取用入口。
 *
 * FX-2683（站长：安装和改编一起点、100 人同时按安装服务器扛不扛得住）：
 *   以前「安装」和「改编」各自调用 downloadBytesWithProgress 下载同一份源包：
 *     · 同一台手机连点/同时点会发 2 个请求，白占服务器和手机内存；
 *     · 安装完再点改编、或改编完再安装，又重新下载一遍。
 *   现在两边都走这里：
 *     · in-flight 合并：同一作品同时只发 1 个 GET，两个流程共享同一份字节与进度；
 *     · 60 秒短缓存（最多 16 份 / 24MB）：刚下载完马上点另一个动作不再打服务器；
 *       与服务器 `Cache-Control: public, max-age=60` 同一时效，作者更新后最多 60 秒拿到新包；
 *     · 失败结果不缓存，允许正常重试。
 */
import {API_BASE} from '../remote/RemoteMarketRepository';
import {downloadBytesWithProgress, type DownloadResult} from './downloadBytes';
import {encodeBase64, decodeBase64} from './base64';
import {sha256Hex} from '../../engine/sha256';

type ProgressListener = (ratio: number | null) => void;
type DownloadJob = {
  promise: Promise<DownloadResult>;
  listeners: Set<ProgressListener>;
};

const CACHE_TTL_MS = 60_000;
const CACHE_MAX_ENTRIES = 16;
const CACHE_MAX_BYTES = 24 * 1024 * 1024;
/* 落盘缓存：安装后再点改编、或重启 App 后再打开同一作品，直接复用已经下载过的源包。
   有 packageSha256 时先验哈希；作者更新后目录里的哈希变化会自然失效并重新下载。 */
const DISK_CACHE_MAX_FILES = 8;

const inflight = new Map<string, DownloadJob>();
const cache = new Map<string, {bytes: Uint8Array; at: number; sha: string}>();
let cacheBytes = 0;
let diskCacheDirReady = false;

function diskFs(): any {
  try {
    /* 延迟 require：单元测试环境没有原生 FS 模块，不能因为缓存功能把整条下载路径带崩。 */
    return require('react-native-fs');
  } catch {
    return null;
  }
}

function diskCacheDir(): string {
  const fs = diskFs();
  const base = fs?.CachesDirectoryPath || fs?.TemporaryDirectoryPath || '';
  return base ? `${base}/design-packages` : '';
}

function diskCacheBase(key: string): string {
  const dir = diskCacheDir();
  if (!dir) return '';
  const safe = String(key || '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80);
  return safe ? `${dir}/${safe}` : '';
}

async function readDiskCache(key: string, expectedSha?: string): Promise<Uint8Array | null> {
  try {
    const base = diskCacheBase(key);
    const fs = diskFs();
    if (!base || !fs?.exists) return null;
    if (!(await fs.exists(`${base}.zip`))) return null;
    const b64 = await fs.readFile(`${base}.zip`, 'base64');
    if (!b64) return null;
    const bytes = decodeBase64(b64);
    if (!bytes?.length) return null;
    const sha = sha256Hex(bytes);
    if (expectedSha && sha !== expectedSha.toLowerCase()) return null;
    return bytes;
  } catch {
    return null;
  }
}

async function writeDiskCache(key: string, bytes: Uint8Array): Promise<void> {
  try {
    const dir = diskCacheDir();
    const base = diskCacheBase(key);
    const fs = diskFs();
    if (!dir || !base || !bytes?.length || !fs?.writeFile) return;
    if (!diskCacheDirReady) {
      if (fs.exists && !(await fs.exists(dir)) && fs.mkdir) await fs.mkdir(dir);
      diskCacheDirReady = true;
    }
    await fs.writeFile(`${base}.zip`, encodeBase64(bytes), 'base64');
    try {
      const names = await fs.readDir(dir);
      const zips = names
        .filter((f: any) => /\.zip$/i.test(String(f?.name || '')))
        .sort((a: any, b: any) => Number(b?.mtime || 0) - Number(a?.mtime || 0));
      for (const stale of zips.slice(DISK_CACHE_MAX_FILES)) {
        await fs.unlink(`${dir}/${stale.name}`).catch(() => {});
      }
    } catch {
      /* 清理旧缓存失败不影响本次使用 */
    }
  } catch {
    /* 磁盘缓存只是加速，写失败退回纯网络 + 内存缓存 */
  }
}

function cacheDelete(key: string): void {
  const hit = cache.get(key);
  if (!hit) return;
  cache.delete(key);
  cacheBytes -= hit.bytes.length;
}

function cacheGet(key: string, expectedSha?: string): Uint8Array | null {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS || (expectedSha && hit.sha !== expectedSha.toLowerCase())) {
    cacheDelete(key);
    return null;
  }
  // LRU：命中后挪到队尾
  cache.delete(key);
  cache.set(key, hit);
  return hit.bytes;
}

function cachePut(key: string, bytes: Uint8Array): void {
  if (!bytes.length || bytes.length > CACHE_MAX_BYTES) return;
  cacheDelete(key);
  while (cache.size >= CACHE_MAX_ENTRIES || cacheBytes + bytes.length > CACHE_MAX_BYTES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cacheDelete(oldest);
  }
  cache.set(key, {bytes, at: Date.now(), sha: sha256Hex(bytes)});
  cacheBytes += bytes.length;
}

/** 测试用：清空模块级缓存/在途表，避免用例之间互相影响。 */
export function resetDesignPackageSourceForTests(): void {
  inflight.clear();
  cache.clear();
  cacheBytes = 0;
  diskCacheDirReady = false;
}

/**
 * 取一份公开作品的设计源包。
 * 同一个 key 正在下载时，后到的调用者直接挂到同一个 Promise 上（不再发第二个请求）；
 * 进度回调会广播给所有等待者。
 * 第三个参数 expectedSha256 来自公开目录的 packageSha256：有值时缓存必须先通过哈希校验，
 * 作者更新后旧缓存自动失效；无值时也优先复用本机已下载的源包，避免安装后再改编重复下载。
 */
export function fetchPublicDesignPackage(
  key: string,
  onProgress?: ProgressListener,
  expectedSha256?: string,
): Promise<DownloadResult> {
  const k = String(key || '').trim();
  const expectedSha = String(expectedSha256 || '').trim().toLowerCase();
  if (!k) return Promise.resolve({ok: false, status: 400, bytes: null, error: '缺少作品标识'});

  const cached = cacheGet(k, expectedSha || undefined);
  if (cached) {
    onProgress?.(1);
    return Promise.resolve({ok: true, status: 200, bytes: cached});
  }

  let job = inflight.get(k);
  if (!job) {
    const listeners = new Set<ProgressListener>();
    const broadcast = (ratio: number | null) => {
      for (const listener of listeners) {
        try {
          listener(ratio);
        } catch {
          /* 单个订阅者抛错不能影响其它订阅者和下载本身 */
        }
      }
    };
    const promise = (async (): Promise<DownloadResult> => {
      const fs = diskFs();
      const canUseDisk = Boolean(fs?.exists && fs?.readFile && diskCacheBase(k));
      if (canUseDisk) {
        const onDisk = await readDiskCache(k, expectedSha || undefined);
        if (onDisk) {
          cachePut(k, onDisk);
          broadcast(1);
          return {ok: true, status: 200, bytes: onDisk};
        }
      }
      const result = await downloadBytesWithProgress(
        `${API_BASE}/api/public/design-package?key=${encodeURIComponent(k)}`,
        {
          label: '正在下载表盘…',
          silent: true,
          onProgress: broadcast,
        },
      );
      if (result.ok && result.bytes?.length) {
        cachePut(k, result.bytes);
        if (canUseDisk) void writeDiskCache(k, result.bytes);
      }
      return result;
    })()
      .finally(() => {
        inflight.delete(k);
      });
    job = {promise, listeners};
    inflight.set(k, job);
  }

  if (onProgress) job.listeners.add(onProgress);
  const listener = onProgress;
  return job.promise.finally(() => {
    if (listener) job?.listeners.delete(listener);
  });
}

