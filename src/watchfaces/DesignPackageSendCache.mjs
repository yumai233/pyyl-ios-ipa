/**
 * DesignPackageSendCache.mjs — 公开设计包下发（/api/public/design-package）的读盘 + 哈希缓存。
 *
 * FX-2683（站长：100 人同时按「安装」服务器会不会卡）：
 *   旧实现每个请求都 `readFile + sha256` 一遍 ZIP（几 MB～几十 MB）。文件本身没变，
 *   重复读盘和重复哈希纯属浪费。这里：
 *     · 按文件路径缓存 { mtimeMs, size, bytes, sha256 }；stat 发现文件被重新发布（mtime/大小变了）
 *       就重新读盘、重新哈希，不会拿旧包；
 *     · 同一文件的并发首次读取 single-flight，只读一次；
 *     · 响应带强 ETag（文件内容 sha256），客户端带 If-None-Match 时由 server.mjs 回 304。
 * 只缓存字节与哈希，不改任何上架/隐藏鉴权顺序（鉴权仍在路由里每次现查）。
 */
import fs from "node:fs/promises";
import crypto from "node:crypto";

const cache = new Map(); // filePath -> { mtimeMs, size, bytes, sha256 }
const inflight = new Map(); // filePath -> Promise<entry|null>

/** 测试用：清空缓存，避免用例之间互相影响。 */
export function clearDesignPackageSendCacheForTests() {
  cache.clear();
  inflight.clear();
}

function sha256Hex(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

/**
 * @param {string} filePath 设计包 ZIP 的绝对路径
 * @returns {Promise<{bytes: Buffer, sha256: string, mtimeMs: number, size: number} | null>}
 *          文件不存在 / 不可读时返回 null（不抛错，由调用方按原有 404 语义处理）。
 */
export async function readDesignPackageForSend(filePath) {
  const p = String(filePath || "");
  if (!p) return null;
  let stat = null;
  try { stat = await fs.stat(p); } catch { cache.delete(p); return null; }
  if (!stat.isFile()) return null;

  const hit = cache.get(p);
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit;

  const running = inflight.get(p);
  if (running) return running;

  const job = (async () => {
    let bytes = null;
    try { bytes = await fs.readFile(p); } catch { cache.delete(p); return null; }
    let after = null;
    try { after = await fs.stat(p); } catch { after = null; }
    if (!after || !after.isFile()) { cache.delete(p); return null; }
    const entry = {
      bytes,
      sha256: sha256Hex(bytes),
      mtimeMs: after.mtimeMs,
      size: after.size,
    };
    /* 若读取期间文件又被替换了，这次结果只用于当前请求，不写入缓存（下次重新读）。 */
    if (after.mtimeMs === stat.mtimeMs && after.size === stat.size) cache.set(p, entry);
    return entry;
  })().finally(() => inflight.delete(p));
  inflight.set(p, job);
  return job;
}