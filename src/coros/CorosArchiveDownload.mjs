/**
 * C8：分享链接 → archiveUrl → ZIP 资源下载（Path B）。
 *
 * Android V25 证据（10 号档）：通过表盘链接下载表盘 —— 解析分享页 → archiveUrl
 * （= watchFaceTemplateUrl）→ 下载 ZIP。Android 端未完成闭环，PC 侧新建。
 *
 * 硬约束（真实结果，不做假实现）：
 * - 落盘文件必须真实存在且 bytes > 0；
 * - 下载进度（onProgress）/取消（signal）/超时（timeoutMs）必须真实生效；
 * - 先写 .part 临时文件，成功后原子 rename；任何失败清理临时文件。
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { CorosAuthError } from "./CorosAuth.mjs";
import { readShareOwnerFingerprint, normalizedArchiveUrl, assertArchiveUrl } from "./CorosSharePage.mjs";
/* FX-448：归档文件名走全仓唯一规则。**绝不再用 URL 哈希当归档名** ——
   以前这里兜底成 `coros-archive-<sha1(url)>.zip`，那个名字会一路进 archives 目录、
   进 `/api/state` 的 archives、再进界面里的「本机归档」，用户看到的就是一串随机 hex。 */
import { sanitizeFileName, stampText, watchfaceFileName } from "../shared/SafeFileName.mjs";


export class CorosArchiveDownloadError extends CorosAuthError {}

/** 硬规则 10：archive 下载域名白名单 —— 仅 https 的 s3*.coros.com / oss*.coros.com。 */
function assertHttpUrl(value) {
  try { return assertArchiveUrl(value); }
  catch (error) {
    if (error instanceof CorosAuthError) throw new CorosArchiveDownloadError(error.code, error.message);
    throw error;
  }
}

/**
 * 下载归档到本地文件。
 * @param {{
 *   archiveUrl: string,
 *   saveTo?: string,                       // 目标文件路径；缺省 = destDir/<作品名>.zip
 *   destDir?: string,                      // 缺省保存目录
 *   name?: string,                         // FX-448：作品名（真实表盘名）；缺省时用可读日期兜底，绝不用哈希
 *   firmwareType?: string,                 // FX-448：机型码，作 `<作品名>-<机型码>.zip` 的稳定后缀
 *   fileName?: string,                     // 直接指定文件名（优先级最高，用于既有调用方）
 *   fetchImpl?: typeof fetch,
 *   onProgress?: (info: {bytes:number, totalBytes:number|null, percent:number|null}) => void,
 *   signal?: AbortSignal,
 *   timeoutMs?: number,
 *   maxBytes?: number,
 * }} input
 * @returns {Promise<{filePath:string, bytes:number, sha256:string, archiveUrl:string}>}
 */
/** 下载 archive 到内存，供“分享链接 → 以本人账号重新发布”链路使用。
 *  2026-11-19：上限 512MB → **128MB**（表盘归档通常几 MB；512MB 的整包 arrayBuffer
 *  是单请求内存峰值的最大来源）。要处理更大的备份请走 `downloadArchive`（流式落盘）。 */
export async function downloadArchiveBytes({ archiveUrl, fetchImpl = fetch, timeoutMs = 120_000, maxBytes = 128 * 1024 * 1024 }) {
  const url = assertHttpUrl(archiveUrl);
  let response;
  try { response = await fetchImpl(url, { method: "GET", headers: { Accept: "application/zip, application/octet-stream, */*" }, signal: AbortSignal.timeout(timeoutMs), redirect: "follow" }); }
  catch { throw new CorosArchiveDownloadError("ARCHIVE_DOWNLOAD_NETWORK_ERROR", "归档下载失败。"); }
  if (response.status === 404) throw new CorosArchiveDownloadError("ARCHIVE_NOT_FOUND", "归档不存在（HTTP 404）。");
  if (!response.ok) throw new CorosArchiveDownloadError("ARCHIVE_DOWNLOAD_HTTP_ERROR", `归档下载返回 HTTP ${response.status}。`);
  /* FX-1493 R23：分块读取 + **边读边计数** ⇒ 超限当场停（不再 arrayBuffer 整包之后再判）。
     ⚠ 本函数按契约仍返回 Buffer（调用方要拿整包解析 ZIP）；真正"落盘"的调用方
     请用 `downloadArchive()`（流式写 `.part` + 原子 rename）。这里只保证内存峰值
     不超过 `maxBytes + 单块`，不会因为服务端不报 Content-Length 就把整包吞进来。 */
  let bytes;
  if (response.body && typeof response.body[Symbol.asyncIterator] === "function") {
    const chunks = [];
    let total = 0;
    for await (const chunk of response.body) {
      total += chunk.length;
      if (total > maxBytes) throw new CorosArchiveDownloadError("ARCHIVE_TOO_LARGE", `归档体积超过上限 ${maxBytes}B。`);
      chunks.push(chunk);
    }
    bytes = Buffer.concat(chunks, total);
  } else {
    bytes = Buffer.from(await response.arrayBuffer());
  }
  if (bytes.length === 0) throw new CorosArchiveDownloadError("ARCHIVE_EMPTY", "归档下载完成但文件为空。");
  if (bytes.length > maxBytes) throw new CorosArchiveDownloadError("ARCHIVE_TOO_LARGE", `归档体积超过上限 ${maxBytes}B。`);
  if (sniffFormat(bytes) !== "zip") throw new CorosArchiveDownloadError("ARCHIVE_NOT_ZIP", "分享页归档不是 ZIP 文件。");
  return bytes;
}

export async function downloadArchive(input) {
  const {
    archiveUrl, saveTo, destDir, fileName, name, firmwareType, fetchImpl = fetch,
    onProgress = null, signal = null, timeoutMs = 120_000, maxBytes = 512 * 1024 * 1024,
  } = input;
  const url = assertHttpUrl(archiveUrl);

  let targetPath;
  if (saveTo) {
    await fsp.mkdir(path.dirname(path.resolve(saveTo)), { recursive: true });
    targetPath = path.resolve(saveTo);
  } else {
    if (!destDir) throw new CorosArchiveDownloadError("ARCHIVE_DEST_MISSING", "必须提供 saveTo 或 destDir。");
    await fsp.mkdir(destDir, { recursive: true });
    const base = fileName
      /* 调用方直接指定了文件名 ⇒ 原样用它（只做安全清理，不加机型后缀，免得变成"两次后缀"）。 */
      ? sanitizeFileName(fileName, { ext: ".zip", fallback: `COROS表盘-${stampText()}` })
      /* 否则用**全仓唯一的表盘命名口径**：`<作品名>-<机型码>.zip`。
         名字真取不到时用可读时间戳兜底（`COROS表盘-20261016-153045.zip`），
         调用方拿到后应当提示用户补名字。**永远不再回退成 URL 哈希或内部 ID。** */
      : watchfaceFileName({ name, firmwareType, ext: ".zip" });
    targetPath = uniquePath(destDir, base);
  }
  const partPath = `${targetPath}.part`;

  const signals = [];
  if (signal) signals.push(signal);
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  signals.push(timeoutSignal);
  const composite = signals.length === 1 ? signals[0] : AbortSignal.any(signals);

  let response;
  try {
    response = await fetchImpl(url, { method: "GET", headers: { Accept: "application/zip, application/octet-stream, */*" }, signal: composite, redirect: "follow" });
  } catch (error) {
    if (signal?.aborted) { await cleanup(partPath); throw new CorosArchiveDownloadError("ARCHIVE_CANCELLED", "下载已取消。"); }
    await cleanup(partPath);
    throw new CorosArchiveDownloadError("ARCHIVE_DOWNLOAD_NETWORK_ERROR", `归档下载失败：${error?.cause?.code ?? error?.name ?? "network error"}`);
  }
  if (response.status === 404) { await cleanup(partPath); throw new CorosArchiveDownloadError("ARCHIVE_NOT_FOUND", "归档不存在（HTTP 404）。"); }
  if (!response.ok) { await cleanup(partPath); throw new CorosArchiveDownloadError("ARCHIVE_DOWNLOAD_HTTP_ERROR", `归档下载返回 HTTP ${response.status}。`); }
  if (!response.body) { await cleanup(partPath); throw new CorosArchiveDownloadError("ARCHIVE_DOWNLOAD_EMPTY_RESPONSE", "归档下载响应无内容。"); }

  const contentLength = Number(response.headers?.get?.("content-length") ?? "");
  const totalBytes = Number.isFinite(contentLength) && contentLength > 0 ? contentLength : null;
  if (totalBytes && totalBytes > maxBytes) { await cleanup(partPath); throw new CorosArchiveDownloadError("ARCHIVE_TOO_LARGE", `归档体积 ${totalBytes}B 超过上限 ${maxBytes}B。`); }

  const hash = crypto.createHash("sha256");
  let bytes = 0;
  const source = Readable.fromWeb(response.body);
  const guard = new AbortController();
  const onOuterAbort = () => guard.abort();
  signal?.addEventListener("abort", onOuterAbort, { once: true });
  timeoutSignal.addEventListener("abort", onOuterAbort, { once: true });

  try {
    await pipeline(
      source,
      async function* (chunks) {
        for await (const chunk of chunks) {
          if (guard.signal.aborted) throw new CorosArchiveDownloadError(signal?.aborted ? "ARCHIVE_CANCELLED" : "ARCHIVE_TIMEOUT", signal?.aborted ? "下载已取消。" : "下载超时。");
          bytes += chunk.length;
          if (bytes > maxBytes) throw new CorosArchiveDownloadError("ARCHIVE_TOO_LARGE", `归档体积超过上限 ${maxBytes}B。`);
          hash.update(chunk);
          onProgress?.({ bytes, totalBytes, percent: totalBytes ? Math.round((bytes / totalBytes) * 100) : null });
          yield chunk;
        }
      },
      fs.createWriteStream(partPath, { flags: "wx" }),
    );
  } catch (error) {
    await cleanup(partPath);
    if (error instanceof CorosArchiveDownloadError) throw error;
    if (signal?.aborted) throw new CorosArchiveDownloadError("ARCHIVE_CANCELLED", "下载已取消。");
    throw new CorosArchiveDownloadError("ARCHIVE_DOWNLOAD_WRITE_ERROR", `归档写盘失败：${error?.message ?? "unknown"}`);
  } finally {
    signal?.removeEventListener("abort", onOuterAbort);
    timeoutSignal.removeEventListener("abort", onOuterAbort);
  }

  const stat = await fsp.stat(partPath);
  if (stat.size === 0) { await cleanup(partPath); throw new CorosArchiveDownloadError("ARCHIVE_EMPTY", "下载完成但文件为空（0 字节）。"); }
  await fsp.rename(partPath, targetPath);
  return { filePath: targetPath, bytes: stat.size, sha256: hash.digest("hex"), archiveUrl: url.toString() };
}

async function cleanup(partPath) {
  try { await fsp.rm(partPath, { force: true }); } catch { /* 尽力清理 */ }
}

/** 同目录重名时追加 (2) / (3) … 后缀，绝不覆盖已有文件。
 *  FX-379②：产物归集用的是同一条语义 ⇒ 从私有函数升成导出（实现与规则一字未改）。 */
export function uniquePath(dir, base) {
  const ext = path.extname(base);
  const stem = base.slice(0, base.length - ext.length);
  let candidate = path.join(dir, base);
  let n = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${stem} (${n})${ext}`);
    n += 1;
  }
  return candidate;
}

/**
 * 分享链接 → 分享页解析 → archiveUrl → 下载。Path B 一条龙。
 * archiveUrl 归一化（去 query/hash）后再下载，与 normalizedArchiveUrl 语义一致。
 */
export async function downloadArchiveByShareUrl(input) {
  const shared = await readShareOwnerFingerprint(input.shareUrl, input.fetchImpl);
  const archiveUrl = shared.archiveUrl;
  if (!archiveUrl) throw new CorosArchiveDownloadError("ARCHIVE_URL_MISSING", "分享页未包含可下载的表盘归档地址。");
  const normalized = normalizedArchiveUrl(archiveUrl) ?? archiveUrl;
  /* FX-448：把分享页拿到的**真实作品名**传给下载器当文件名（以前不给 ⇒ 兜底成 URL 哈希）。 */
  const name = input.name || shared.watchFaceTemplateName || "";
  const firmwareType = input.firmwareType || shared.firmwareType || "";
  return { ...(await downloadArchive({ ...input, archiveUrl: normalized, name, firmwareType })), shared };
}

/** 按文件头识别真实格式（绝不按后缀判断）：ZIP = "PK\x03\x04"（含空 ZIP "PK\x05\x06"）。 */
export function sniffFormat(buffer) {
  const head = Buffer.from(buffer?.subarray?.(0, 4) ?? "");
  if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b) {
    if (head[2] === 0x03 && head[3] === 0x04) return "zip";
    if (head[2] === 0x05 && head[3] === 0x06) return "zip-empty";
    if (head[2] === 0x07 && head[3] === 0x08) return "zip-spanned";
  }
  const ascii = head.toString("utf8");
  if (/^\s*[[{]/.test(ascii)) return "json";
  return "unknown";
}
