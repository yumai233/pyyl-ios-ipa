/* ============================================================
   FX-469②：**已收口字节的登记处** —— 去掉"同一次发布里把同一份 ZIP 收口两遍"
   ------------------------------------------------------------
   改前实测（读码 + 逐行核对调用链）：
     `uploadWatchfaceZip()`（server.mjs:3616-3671）先
       3627 `preparePublishBytes(bundledBytes, sanitize)` → `publishInputBytes`
       3628 `extractMetadata(publishInputBytes)` / 3629 `parseCorosWatchfaceZip(...)`
       3638 `const publishBytes = publishInputBytes`
       3647 `publishCanonical({ rawBytes: publishBytes, …, sanitize })`
     而 `publishCanonical()` 内部（PublishPipeline.mjs:168）**又调了一次**
       `preparePublishBytesWithReport(rawBytes, sanitize)`；
     `preparePublishBytesWithReport` = `sanitizeDeviceArchive` + `readZipEntries`/`writeZipDeflate`
       （CorosPublishArchive.mjs:34-64）+ `applyCorosPublishGuards`（又一次 readZipEntries/writeZipDeflate）。
     ⇒ **同一次发布里，整包 deflate 重打包做了两遍**，而第二遍的输入正是第一遍的输出。
     server.mjs 里这样的调用点有 **12 处**（2968/3018/3053/3203/3263/3484/3627/3900/11603/11666/11744/12508）。

   为什么可以安全跳过第二遍（两条证据，不是"我觉得"）：
     ① **幂等性已有判据**：`test/publish-pipeline.test.mjs:143-148`
        「preparePublishBytes 幂等（收口 + repack 后再次处理内容不变）」—— 逐字节相等；
     ② 本模块的命中条件比"相信幂等"更硬：**只有内容 sha256 与 sanitize 选项都一致才命中**。
        任何一处不同（换了一份 ZIP、换了 aodPolicy、字节被改动过）⇒ 老老实实跑完整流水线。

   因此这里**不需要**给调用方加任何开关（加了就一定会有人忘）：命中与否由内容自己决定，
   写错的可能性被消掉。所有校验（sanitize / guards / 安装性自检）一条都没有少 ——
   少的只是"把同一份字节再收口一遍"这件被证明是空转的事。
   ============================================================ */

import crypto from "node:crypto";

/** 最多保留几份（越大越省事，也越占内存 —— 3 份够覆盖"准备 → 发布 → 归档登记"这一段）。 */
export const PREPARE_CACHE_MAX_ENTRIES = 3;
/** 总量上限：超过就整体清空（简单、可预测，不做精细 LRU 计数）。 */
export const PREPARE_CACHE_MAX_BYTES = 64 * 1024 * 1024;

const entries = new Map();   // key -> { bytes, report, bytesLen }
let totalBytes = 0;
const stats = { hits: 0, misses: 0, stored: 0, evicted: 0 };

const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

/** sanitize 选项归一成稳定的键（对象键序不同也必须等价）。 */
export function sanitizeKeyOf(sanitize = {}) {
  const s = sanitize && typeof sanitize === "object" ? sanitize : {};
  return Object.keys(s).sort().map((k) => `${k}=${s[k] === undefined ? "" : String(s[k])}`).join("&");
}
export function prepareCacheKey(bytes, sanitize = {}) {
  return `${sha(bytes)}|${sanitizeKeyOf(sanitize)}`;
}

/** 查一份"已经收口过"的结果；没有就返回 null（调用方照常跑完整流水线）。 */
export function lookupPrepared(bytes, sanitize = {}) {
  if (!bytes || !bytes.length) return null;
  const hit = entries.get(prepareCacheKey(bytes, sanitize));
  if (!hit) { stats.misses += 1; return null; }
  stats.hits += 1;
  return hit;
}

/** 把一次完整收口的结果登记下来（键 = **输出**字节的哈希，这正是第二次调用会拿到的输入）。 */
export function rememberPrepared(bytes, sanitize = {}, report = null) {
  if (!bytes || !bytes.length || bytes.length > PREPARE_CACHE_MAX_BYTES) return;
  const key = prepareCacheKey(bytes, sanitize);
  if (entries.has(key)) return;
  if (entries.size >= PREPARE_CACHE_MAX_ENTRIES) { entries.clear(); totalBytes = 0; stats.evicted += 1; }
  entries.set(key, { bytes, report, bytesLen: bytes.length });
  totalBytes += bytes.length;
  stats.stored += 1;
  if (totalBytes > PREPARE_CACHE_MAX_BYTES) { entries.clear(); totalBytes = 0; stats.evicted += 1; }
}

/** 只读观测口（测试用来证明"第二遍真的没跑"）。 */
export function prepareCacheStats() {
  return { ...stats, entries: entries.size, bytes: totalBytes };
}
/** 仅供测试复位。 */
export function __resetPrepareCache() {
  entries.clear(); totalBytes = 0;
  stats.hits = stats.misses = stats.stored = stats.evicted = 0;
}
