/* FX-104：发布产物的重打包必须用 deflate（与 COROS 官方 / CorosLink 产物同构）。
   取证：能装的包 method=8，此前我们写的是 method=0(stored)，包体大 18.7%。 */
import { readZipEntries, writeZipDeflate } from "../backup/ZipReader.mjs";

const ID_RE = /^\d{1,20}$/;

function reject(message, code = "PUBLISH_ARCHIVE_INVALID") {
  const error = new Error(message);
  error.code = code;
  return error;
}

function safeJsonText(text) {
  return text.replace(/(\"(?:o_template_id|oTemplateId|watchFaceTemplateId|srcWatchFaceTemplateId)\"\s*:\s*)(\d{16,})(?=\s*[,}])/g, "$1\"$2\"");
}

function findValue(object, keys) {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(object, key)) return object[key];
  }
  return undefined;
}

function decimalText(value) {
  const text = String(value ?? "").trim();
  return ID_RE.test(text) ? text : "";
}

/**
 * COROS 分享页/定制页的预览入口必须指向 800 展示目录。
 * 导入包里常见 m_app=watchface_390x390；这会让 800 防盗目录即使已替换也不生效。
 * 只改 info.json 的 m_app，不改设备分辨率目录、模板 ID 或其它字段。
 */
export function rewritePreviewApp(bytes) {
  let entries;
  try { entries = readZipEntries(bytes); }
  catch (error) { throw reject(`表盘归档不是可读取的 ZIP：${error.message}`); }
  const info = entries.find(({ name }) => String(name).toLowerCase() === "info.json");
  if (!info) throw reject("归档缺少 info.json 清单。");
  const next = rewritePreviewAppData(info.data);
  if (next.equals(Buffer.from(info.data))) return Buffer.from(bytes);
  return repackArchive(writeZipDeflate(entries.map(({ name, data }) => ({ name, data: name === info.name ? next : Buffer.from(data) }))));
}

/** 只改 info.json 的 m_app（不碰其它条目）；文件化流水线按条目调用这一份。 */
export function rewritePreviewAppData(data) {
  const text = Buffer.from(data).toString("utf8");
  let manifest;
  try { manifest = JSON.parse(safeJsonText(text)); }
  catch { throw reject("info.json 不是合法 JSON。"); }
  const current = String(manifest.m_app ?? manifest.mApp ?? "").trim();
  if (Object.prototype.hasOwnProperty.call(manifest, "m_app")) manifest.m_app = "watchface_800x800";
  else if (Object.prototype.hasOwnProperty.call(manifest, "mApp")) manifest.mApp = "watchface_800x800";
  else manifest.m_app = "watchface_800x800";
  if (current === "watchface_800x800") return Buffer.from(data);
  return Buffer.from(JSON.stringify(manifest, null, 2), "utf8");
}

export function repackArchive(bytes) {
  let entries;
  try { entries = readZipEntries(bytes); }
  catch (error) { throw reject(`表盘归档不是可读取的 ZIP：${error.message}`); }
  const kept = entries.filter(({ name }) => {
    const path = String(name);
    return path && !path.endsWith("/") && !path.startsWith("/") && !path.includes("../") && !path.includes("..\\");
  }).map(({ name, data }) => ({ name, data: Buffer.from(data) }));
  if (!kept.length) throw reject("表盘归档没有可发布的文件。");
  try { return writeZipDeflate(kept); }
  catch (error) { throw reject(`表盘归档重新打包失败：${error.message}`); }
}

export function extractMetadata(bytes) {
  let entries;
  try { entries = readZipEntries(bytes); }
  catch (error) { throw reject(`表盘归档不是可读取的 ZIP：${error.message}`); }
  const info = entries.find(({ name }) => String(name).toLowerCase() === "info.json");
  if (!info) throw reject("归档缺少 info.json 清单。");
  const preview = entries.find(({ name }) => String(name).toLowerCase() === "watchface_customize.png");
  if (!preview) throw reject("归档缺少 watchface_customize.png（DIY 预览图）。");
  const text = Buffer.from(info.data).toString("utf8");
  let manifest;
  try { manifest = JSON.parse(safeJsonText(text)); }
  catch { throw reject("info.json 不是合法 JSON。"); }
  const sourceTemplateId = decimalText(findValue(manifest, ["o_template_id", "oTemplateId", "src_template_id", "srcTemplateId"]));
  if (!sourceTemplateId) throw reject("info.json 缺少合法 o_template_id（源模板 ID）。");
  const diyVersion = Number(findValue(manifest, ["o_diy_version", "oDiyVersion"]) ?? 1);
  if (!Number.isInteger(diyVersion) || diyVersion < 1) throw reject("o_diy_version 必须 ≥1。");
  const watchfaceVersion = Number(findValue(manifest, ["o_wf_ver", "oWfVer"]) ?? 0);
  if (!Number.isInteger(watchfaceVersion) || watchfaceVersion < 0 || watchfaceVersion > 999) throw reject("o_wf_ver 必须在 0-999 范围内。");
  const backgroundImageId = findValue(manifest, ["backgroundImageId"]);
  return {
    sourceTemplateId,
    firmwareType: String(findValue(manifest, ["firmwareType", "firmware_type"]) ?? "").trim(),
    watchFaceTemplateName: String(findValue(manifest, ["watchFaceTemplateName", "name", "m_name", "title"]) ?? "").trim(),
    diyVersion,
    watchfaceVersion,
    backgroundImageId: backgroundImageId == null || backgroundImageId === "" ? undefined : backgroundImageId,
  };
}

export function rewriteOTemplateId(bytes, newId) {
  const candidate = decimalText(newId);
  if (!candidate) throw reject("用于回退的源模板 ID 无效。", "PUBLISH_SOURCE_TEMPLATE_INVALID");
  let entries;
  try { entries = readZipEntries(bytes); }
  catch (error) { throw reject(`表盘归档不是可读取的 ZIP：${error.message}`); }
  const info = entries.find(({ name }) => String(name).toLowerCase() === "info.json");
  if (!info) throw reject("归档缺少 info.json 清单。");
  const text = Buffer.from(info.data).toString("utf8");
  const rewritten = text.replace(/(\"o_template_id\"\s*:\s*)(\"?\d+\"?)/, `$1${candidate}`);
  if (rewritten === text) throw reject("info.json 缺少可改写的 o_template_id。", "PUBLISH_SOURCE_TEMPLATE_MISSING");
  return repackArchive(writeZipDeflate(entries.map(({ name, data }) => ({ name, data: name === info.name ? Buffer.from(rewritten, "utf8") : Buffer.from(data) }))));
}
