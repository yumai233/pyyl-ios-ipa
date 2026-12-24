/**
 * watchfaceArchiveSource.ts — 市场 COROS 成品归档 ZIP 的 App 侧唯一取用入口（R4 / INK-031247）。
 *
 * 安装与改编共用同一份成品归档下载：
 *   · 公开作品走 `/api/public/watchface-archive?key=`；
 *   · 作者本人安装/改编自己的未上架投稿走 `/api/account/works/archive?key=`（Bearer，归属由服务端校验）；
 *   · 同一 key + 同一成品 SHA 的在途请求合并；内存/磁盘短缓存只按「作品 key + 成品 SHA」区分，
 *     目录固定 `watchface-archives/`，绝不读取旧 `design-packages/` 设计源包缓存；
 *   · 缓存字节必须通过 SHA-256 核对才允许命中，旧缓存/坏缓存自动丢弃重下。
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

export const ARCHIVE_CACHE_DIR = 'watchface-archives';
export const ARCHIVE_FORMAT = 'coros-archive-v1';

const CACHE_TTL_MS = 60_000;
const CACHE_MAX_ENTRIES = 16;
const CACHE_MAX_BYTES = 32 * 1024 * 1024;
const DISK_CACHE_MAX_FILES = 8;

const inflight = new Map<string, DownloadJob>();
async function deleteDiskCache(key: string, owner: boolean): Promise<void> {
  try {
    const base = diskCacheBase(key, owner);
    const fs = diskFs();
    if (base && fs?.exists && (await fs.exists(`${base}.zip`))) await fs.unlink?.(`${base}.zip`)?.catch?.(() => {});
  } catch {
    /* 清缓存失败不影响重新下载 */
  }
}
const cache = new Map<string, {bytes: Uint8Array; at: number; sha: string}>();
let cacheBytes = 0;
let diskCacheDirReady = false;

function diskFs(): any {
  try {
    return require('react-native-fs');
  } catch {
    return null;
  }
}

function diskCacheDir(): string {
  const fs = diskFs();
  const base = fs?.CachesDirectoryPath || fs?.TemporaryDirectoryPath || '';
  return base ? `${base}/${ARCHIVE_CACHE_DIR}` : '';
}

function diskCacheBase(key: string, owner: boolean): string {
  const dir = diskCacheDir();
  if (!dir) return '';
  const safe = String(key || '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80);
  return safe ? `${dir}/${owner ? 'owner-' : 'public-'}${safe}` : '';
}

async function readDiskCache(key: string, owner: boolean, expectedSha?: string): Promise<Uint8Array | null> {
  try {
    const base = diskCacheBase(key, owner);
    const fs = diskFs();
    if (!base || !fs?.exists) return null;
    if (!(await fs.exists(`${base}.zip`))) return null;
    const b64 = await fs.readFile(`${base}.zip`, 'base64');
    if (!b64) return null;
    const bytes = decodeBase64(b64);
    if (!bytes?.length) return null;
    const sha = sha256Hex(bytes);
    if (expectedSha && sha !== expectedSha.toLowerCase()) {
      await fs.unlink?.(`${base}.zip`).catch?.(() => {});
      return null;
    }
    /* 旧设计源包缓存即使文件名相同也绝不复用：归档必须带 info.json + 目标/800 目录。 */
    if (!hasCorosArchiveSignature(bytes)) return null;
    return bytes;
  } catch {
    return null;
  }
}

function hasAscii(bytes: Uint8Array, needle: string): boolean {
  const n = needle.length;
  if (!n || bytes.length < n) return false;
  const first = needle.charCodeAt(0);
  for (let i = 0; i <= bytes.length - n; i += 1) {
    if (bytes[i] !== first) continue;
    let ok = true;
    for (let j = 1; j < n; j += 1) {
      if (bytes[i + j] !== needle.charCodeAt(j)) { ok = false; break; }
    }
    if (ok) return true;
  }
  return false;
}

function hasCorosArchiveSignature(bytes: Uint8Array): boolean {
  if (!bytes || bytes.length < 22) return false;
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false;
  /* 只做 ZIP 条目的轻量检查：必须能找到 info.json 和 watchface_800x800/config.txt。 */
  return hasAscii(bytes, 'info.json') && hasAscii(bytes, 'watchface_800x800/config.txt');
}

async function writeDiskCache(key: string, owner: boolean, bytes: Uint8Array): Promise<void> {
  try {
    const dir = diskCacheDir();
    const base = diskCacheBase(key, owner);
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

function cacheKeyOf(key: string, owner: boolean): string {
  /* 同一作品只保留最新一份归档，按「作者/公开 + key」缓存；SHA 核对在命中时逐次进行。 */
  return `${owner ? 'owner' : 'public'}:${key}`;
}

function cacheGet(cacheKey: string, expectedSha?: string): Uint8Array | null {
  const hit = cache.get(cacheKey);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS || (expectedSha && hit.sha !== expectedSha.toLowerCase())) {
    cacheDelete(cacheKey);
    return null;
  }
  cache.delete(cacheKey);
  cache.set(cacheKey, hit);
  return hit.bytes;
}

function cachePut(cacheKey: string, bytes: Uint8Array): void {
  if (!bytes.length || bytes.length > CACHE_MAX_BYTES) return;
  cacheDelete(cacheKey);
  cache.set(cacheKey, {bytes, at: Date.now(), sha: sha256Hex(bytes)});
  cacheBytes += bytes.length;
  while (cache.size > CACHE_MAX_ENTRIES || cacheBytes > CACHE_MAX_BYTES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cacheDelete(oldest);
  }
}

/** 测试用：清空模块级缓存/在途表。 */
export function resetWatchfaceArchiveSourceForTests(): void {
  inflight.clear();
  cache.clear();
  cacheBytes = 0;
  diskCacheDirReady = false;
}

function archiveEndpoint(key: string, owner: boolean): string {
  return owner
    ? `${API_BASE}/api/account/works/archive?key=${encodeURIComponent(key)}`
    : `${API_BASE}/api/public/watchface-archive?key=${encodeURIComponent(key)}`;
}

function archiveHeaders(owner: boolean, token: string): Record<string, string> {
  const headers: Record<string, string> = {'X-App-Client': 'pyyl-app', Accept: 'application/zip'};
  if (owner && token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

/**
 * 取一份市场成品归档 ZIP。
 * @param key 作品标识
 * @param options.owner 是否作者本人（走账号端点，身份由服务端校验）
 * @param options.expectedSha256 目录/列表给出的成品归档 SHA-256（有值则必须一致）
 */
export function fetchWatchfaceArchive(
  key: string,
  options: {
    owner?: boolean;
    onProgress?: ProgressListener;
    expectedSha256?: string;
  } = {},
): Promise<DownloadResult> {
  const k = String(key || '').trim();
  const owner = options.owner === true;
  const expectedSha = String(options.expectedSha256 || '').trim().toLowerCase();
  const onProgress = options.onProgress;
  if (!k) return Promise.resolve({ok: false, status: 400, bytes: null, error: '缺少作品标识'});

  const ck = cacheKeyOf(k, owner);
  const cached = cacheGet(ck, expectedSha || undefined);
  if (cached) {
    onProgress?.(1);
    return Promise.resolve({ok: true, status: 200, bytes: cached});
  }

  /* 在途表按「作品 + 期望 SHA」区分：同一个 key 的不同版本/作者/公开请求不会互相串结果。 */
  const jobKey = `${ck}|${expectedSha}`;
  let job = inflight.get(jobKey);
  if (!job) {
    const listeners = new Set<ProgressListener>();
    const broadcast = (ratio: number | null) => {
      for (const listener of listeners) {
        try {
          listener(ratio);
        } catch {
          /* 单个订阅者抛错不影响其它订阅者 */
        }
      }
    };
    const promise = (async (): Promise<DownloadResult> => {
      const fs = diskFs();
      const canUseDisk = Boolean(fs?.exists && fs?.readFile && diskCacheBase(k, owner));
      if (canUseDisk) {
        const onDisk = await readDiskCache(k, owner, expectedSha || undefined);
        if (onDisk) {
          cachePut(ck, onDisk);
          broadcast(1);
          return {ok: true, status: 200, bytes: onDisk};
        }
      }
      let token = '';
      if (owner) {
        try {
          const mod = require('./kv');
          const kvGet = mod.kv.get as (k: string) => Promise<string | null>;
          token = (await kvGet('account:token').catch(() => '')) || '';
        } catch {
          token = '';
        }
      }
      const result = await downloadBytesWithProgress(
        archiveEndpoint(k, owner),
        {
          label: owner ? '正在下载草稿…' : '正在下载表盘…',
          silent: true,
          headers: archiveHeaders(owner, token),
          onProgress: broadcast,
        },
      );
      if (!result.ok || !result.bytes?.length) return result;
      if (!hasCorosArchiveSignature(result.bytes)) {
        return {
          ok: false,
          status: 422,
          bytes: null,
          error: '下载到的不是标准 COROS 成品归档',
          code: 'ARCHIVE_NOT_ZIP',
          detail: `status=${result.status};contentType=${result.contentType || '-'};url=${result.url || archiveEndpoint(k, owner)}`,
        };
      }
      const actualSha = sha256Hex(result.bytes);
      if (expectedSha && actualSha !== expectedSha) {
        cacheDelete(ck);
        await deleteDiskCache(k, owner);
        return {
          ok: false,
          status: 409,
          bytes: null,
          error: '作品成品归档已更新，请返回详情页刷新后重试',
          code: 'ARCHIVE_CHECKSUM_MISMATCH',
          detail: `expected=${expectedSha};actual=${actualSha};url=${result.url || archiveEndpoint(k, owner)}`,
        };
      }
      if (result.serverSha256 && result.serverSha256 !== actualSha) {
        cacheDelete(ck);
        await deleteDiskCache(k, owner);
        return {
          ok: false,
          status: 409,
          bytes: null,
          error: '下载到的成品归档与服务端校验值不一致，请重试',
          code: 'ARCHIVE_CHECKSUM_MISMATCH',
          detail: `server=${result.serverSha256};actual=${actualSha};url=${result.url || archiveEndpoint(k, owner)}`,
        };
      }
      cachePut(ck, result.bytes);
      if (canUseDisk) void writeDiskCache(k, owner, result.bytes);
      return {...result, bytes: result.bytes};
    })()
      .finally(() => {
        inflight.delete(jobKey);
      });
    job = {promise, listeners};
    inflight.set(jobKey, job);
  }

  if (onProgress) job.listeners.add(onProgress);
  const listener = onProgress;
  return job.promise
    .then(result => {
      if (result.ok && result.bytes?.length && expectedSha && sha256Hex(result.bytes) !== expectedSha) {
        cacheDelete(ck);
        return {ok: false, status: 409, bytes: null, error: '作品成品归档已更新，请返回详情页刷新后重试', code: 'ARCHIVE_CHECKSUM_MISMATCH'};
      }
      return result;
    })
    .finally(() => {
      if (listener) job?.listeners.delete(listener);
    });
}