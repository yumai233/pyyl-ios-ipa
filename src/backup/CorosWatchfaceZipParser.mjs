/**
 * COROS Watchface ZIP 资源解析器（与 App Backup ZIP 严格分流）。
 *
 * 不能把缺 manifest.json/watchfaces.json 的任何 ZIP 当作错误 Backup。
 * 此模块扫描真实 ZIP 条目，并从 JSON/文本元数据中抽取 COROS 模板字段；
 * 成功后构造一个“本地资源、无 Share Link”的 watchface，交给一键补链接补齐。
 *
 * 支持的元数据键（大小写不敏感）：
 * - watchFaceTemplateId / oTemplateId / templateId（必须为 1~20 位十进制）
 * - srcWatchFaceTemplateId
 * - watchFaceTemplateName / name
 * - firmwareType
 * - backgroundImageId
 *
 * 没有任何稳定模板 ID 时 fail closed：不能伪造表盘 ID 入库。
 */
import { readZipEntries } from "./ZipReader.mjs";
import { BackupImportError } from "./BackupImport.mjs";

const TEXT_META = /(?:\.json|\.txt|\.cfg|\.ini|manifest)$/i;
const ID_KEYS = ["watchFaceTemplateId", "oTemplateId", "o_template_id", "templateId"];

function findValueDeep(value, keys) {
  if (!value || typeof value !== "object") return null;
  if (Array.isArray(value)) {
    for (const item of value) { const found = findValueDeep(item, keys); if (found != null) return found; }
    return null;
  }
  for (const [key, child] of Object.entries(value)) {
    if (keys.some((wanted) => wanted.toLowerCase() === key.toLowerCase()) && child != null) return child;
  }
  for (const child of Object.values(value)) { const found = findValueDeep(child, keys); if (found != null) return found; }
  return null;
}

function parseJsonCandidates(entries) {
  const objects = [];
  for (const entry of entries) {
    if (!TEXT_META.test(entry.name) || entry.data.length > 2 * 1024 * 1024) continue;
    const text = entry.data.toString("utf8").replace(/^\uFEFF/, "");
    try {
      // COROS 实际 info.json 会以裸数字保存 18~19 位 o_template_id；
      // 在 JSON.parse 前字符串化，绝不让 JS Number 损失精度。
      const safe = text.replace(/("(?:watchFaceTemplateId|srcWatchFaceTemplateId|oTemplateId|o_template_id|templateId)"\s*:\s*)(\d{16,})(?=\s*[,}])/g, '$1"$2"');
      objects.push({ name: entry.name, value: JSON.parse(safe) });
    } catch { /* 非 JSON 文本可忽略 */ }
  }
  return objects;
}

function asId(value) {
  const id = String(value ?? "").trim();
  return /^\d{1,20}$/.test(id) ? id : null;
}

/**
 * FX-4：本工具命名空间 corosWebTool.firmwareProfile 的读取与校验。
 *
 * 语义边界（FX-4 §16）：firmwareProfile 是「设备/固件 Profile」，与
 * srcWatchFaceTemplateId（模板血统）、o_template_id（分享实例号）严格不同维度。
 * 只信任合法 "COROS Wxxx" 格式；不合法 fail-open 忽略（旧 ZIP 无此字段是常态）。
 * @param {unknown} raw corosWebTool.firmwareProfile 原始值
 * @returns {{id:string, firmwareType:string, displayName:string, source:"zip-metadata"}|null}
 */
export function normalizeFirmwareProfile(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const fw = String(raw.firmwareType ?? "").trim();
  if (!/^(COROS\s+)?W\d{3}$/i.test(fw)) return null;
  const bare = fw.replace(/^COROS\s+/i, "").toUpperCase();
  return {
    id: String(raw.id ?? "").trim() || bare,
    firmwareType: `COROS ${bare}`,
    displayName: String(raw.displayName ?? "").trim(),
    source: "zip-metadata",
  };
}

export function parseCorosWatchfaceZip(buffer) {
  const entries = readZipEntries(buffer);
  const jsons = parseJsonCandidates(entries);
  let meta = null;
  for (const candidate of jsons) {
    const id = asId(findValueDeep(candidate.value, ID_KEYS));
    if (id) { meta = { file: candidate.name, value: candidate.value, id }; break; }
  }
  if (!meta) {
    throw new BackupImportError("COROS_WATCHFACE_METADATA_MISSING", `此 ZIP 不是 App Backup，且未找到可用 COROS 模板 ID。已扫描 ${entries.length} 个条目：${entries.slice(0, 12).map((e) => e.name).join(", ")}${entries.length > 12 ? " …" : ""}`);
  }
  const v = meta.value;
  const string = (keys, fallback = "") => String(findValueDeep(v, keys) ?? fallback).trim();
  // 缺失 backgroundImageId 必须保留为空，createLink 才会省略该字段；不能伪造 0。
  const number = (keys) => { const raw = findValueDeep(v, keys); const n = Number(raw); return raw != null && Number.isSafeInteger(n) && n >= 0 ? n : null; };
  // FX-2：显式 src 与回退必须区分。历史缺陷 = `src ?? meta.id` 把 DIY 模板号当源模板
  // （取证报告 v1 §六 缺陷 ⑥-a）。保留回退值（官方原包 src=meta.id 恰好正确），
  // 但以 sourceTemplateIdIsFallback 标记，供服务端经 getWatchFaceThemeList 找回真实 src。
  const srcExplicit = asId(findValueDeep(v, ["srcWatchFaceTemplateId", "sourceTemplateId"]));
  const src = srcExplicit ?? meta.id;
  // FX-4：读取本工具持久化的 firmwareProfile。优先级（FX-4 §13）：
  // 资产已保存 Profile > 原始 firmwareType 字段 > UNKNOWN。
  // 原始字段在真实 COROS 包中几乎不存在；本工具写入的 Profile 是唯一可靠固件来源。
  const firmwareProfile = normalizeFirmwareProfile(findValueDeep(v, ["corosWebTool"])?.firmwareProfile);
  const rawFirmwareType = string(["firmwareType", "firmware_type", "deviceType", "device_type"], "");
  return {
    type: "COROS_WATCHFACE_ZIP",
    metadataFile: meta.file,
    entryCount: entries.length,
    entryNames: entries.map((e) => e.name),
    firmwareProfile,
    watchface: {
      /* FX-67b 真实故障修复：名字候选链里**不能**含 `m_name`。
         实测 222 个真实归档：`m_name` 只取 `STANDARD`(183) / `DIVIDED`(39) 两个值，
         且在 `watchFaceTemplateName` 已是正常中文名（如「白底额的」）的包里它照样是 STANDARD
         —— 它是**布局风格枚举**（标准 / 分屏），不是用户表名。
         旧实现把它列为第三候选，于是「归档里没有 watchFaceTemplateName」的表盘
         一律被解析成名字「STANDARD」，再一路带到发布与手表端（用户实测故障）。 */
      name: string(["watchFaceTemplateName", "name", "title"], `本地表盘 ${meta.id}`),
      sourceTemplateId: src,
      sourceTemplateIdIsFallback: !srcExplicit,
      watchfaceTemplateId: meta.id,
      backgroundImageId: number(["backgroundImageId", "background_image_id"]),
      firmwareType: firmwareProfile?.firmwareType || rawFirmwareType || "UNKNOWN",
      firmwareProfile,
      watchfaceVersion: number(["watchFaceVersion", "watchfaceVersion", "o_wf_ver"]),
      // 资源 ZIP 本身未必包含分享 URL；使用空值表示“需要一键补链接”。
      originalShareUrl: "",
      currentShareUrl: "",
      currentExpireAt: new Date(0).toISOString(),
      previewImageUrl: string(["previewImageUrl", "previewUrl"], "") || null,
    },
  };
}
