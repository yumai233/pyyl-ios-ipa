/**
 * C9：Android V25 Backup ZIP 导入（Path C）。
 *
 * Android 证据（10 号档）：
 * - backup.zip = manifest.json + watchfaces.json + settings.json + checksums.json；
 * - 按文件头/内容识别格式，绝不按 .zip/.json 后缀（历史大坑）；
 * - 导入前保护当前数据、失败可回滚、绝不因导入失败破坏当前库；
 * - 旧 ZIP 无 displayText 等新字段 → null，不报错。
 *
 * 原子性：
 * - 全部写入包在一个 SQLite transaction 里；任何错误 ROLLBACK，当前库不动；
 * - overwrite 模式在动手前把当前 watchfaces+bindings 导出为 JSON 快照文件（真实回滚保护）。
 */
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { listZipEntries, openZipFile, readZipEntries, ZipFormatError } from "./ZipReader.mjs";
import { sniffFormat } from "../coros/CorosArchiveDownload.mjs";

export class BackupImportError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const REQUIRED_ENTRIES = ["manifest.json", "watchfaces.json"];
const OPTIONAL_ENTRIES = ["settings.json", "checksums.json", "link_history.json", "renewal_logs.json"];

/** 解析 Backup ZIP 为结构化对象（含 checksum 校验与格式 sniff）。 */
export function parseBackupZip(buffer) {
  if (sniffFormat(buffer) !== "zip") {
    throw new BackupImportError("BACKUP_INVALID_ZIP", "文件内容不是 ZIP（已按文件头识别，与后缀无关）。");
  }
  let entries;
  try { entries = readZipEntries(buffer); }
  catch (error) {
    if (error instanceof ZipFormatError) throw new BackupImportError("BACKUP_INVALID_ZIP", error.message);
    throw error;
  }
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  return finishBackupParse({ byName, entryNames: entries.map((e) => e.name) });
}

/**
 * FX-1493 R23：从磁盘**按需读取** Backup 的 JSON 条目 —— 不再把整包读进内存。
 * 与 `parseBackupZip(bytes)` 返回完全相同的结构（共用 `finishBackupParse`）；
 * 只读取 manifest/watchfaces/settings/checksums/link_history/renewal_logs 这 6 个名字，
 * 其余条目（若有）只出现在 `entryNames` 里，不加载字节。
 * @param {string} filePath
 */
export async function parseBackupZipFile(filePath) {
  let zip;
  try { zip = await openZipFile(filePath); }
  catch (error) {
    if (error instanceof ZipFormatError) throw new BackupImportError("BACKUP_INVALID_ZIP", error.message);
    throw error;
  }
  try {
    const byName = new Map();
    try {
      for (const name of [...REQUIRED_ENTRIES, ...OPTIONAL_ENTRIES]) {
        const data = await zip.read(name);
        if (data) byName.set(name, { name, data });
      }
    } catch (error) {
      if (error instanceof ZipFormatError) throw new BackupImportError("BACKUP_INVALID_ZIP", error.message);
      throw error;
    }
    return finishBackupParse({ byName, entryNames: zip.entries.map((e) => e.name) });
  } finally {
    await zip.close().catch(() => { /* 关不掉不影响解析结果 */ });
  }
}

function finishBackupParse({ byName, entryNames = [] }) {
  if (!byName.has("manifest.json")) throw new BackupImportError("BACKUP_MANIFEST_MISSING", "Backup 缺少 manifest.json。");
  if (!byName.has("watchfaces.json")) throw new BackupImportError("BACKUP_WATCHFACES_MISSING", "Backup 缺少 watchfaces.json。");

  const json = (name) => {
    const entry = byName.get(name);
    if (!entry) return null;
    try { return JSON.parse(entry.data.toString("utf8")); }
    catch { throw new BackupImportError("BACKUP_ENTRY_INVALID", `${name} 不是合法 JSON。`); }
  };

  const manifest = json("manifest.json");
  if (!manifest || typeof manifest !== "object") throw new BackupImportError("BACKUP_MANIFEST_INVALID", "manifest.json 无效。");
  // 版本识别：两种已知格式（PC node-web / Android V25）都是 schemaVersion=1；
  // 缺失或未知版本一律 BACKUP_VERSION_UNSUPPORTED，绝不误报 manifest 缺失。
  if (manifest.schemaVersion !== 1) {
    throw new BackupImportError("BACKUP_VERSION_UNSUPPORTED", `不支持的 Backup 版本（schemaVersion=${JSON.stringify(manifest.schemaVersion ?? null)}）。`);
  }
  const watchfaces = json("watchfaces.json");
  if (!Array.isArray(watchfaces)) throw new BackupImportError("BACKUP_WATCHFACES_INVALID", "watchfaces.json 必须是数组。");

  // checksum 校验（§4）：支持两种真实布局，逐条重算并比较，不匹配 fail closed。
  //  A. PC Web 导出：按文件名键控（"manifest.json": "<md5|sha256 hex>"）
  //  B. Android V25：按 <name>Sha256 键控（"watchfacesSha256": "<sha256 hex>"）
  const checksums = json("checksums.json");
  const checksumWarnings = [];
  if (checksums && typeof checksums === "object" && !Array.isArray(checksums)) {
    const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
    const md5 = (data) => crypto.createHash("md5").update(data).digest("hex");
    const checks = [];
    for (const name of [...REQUIRED_ENTRIES, ...OPTIONAL_ENTRIES]) {
      const byFilename = checksums[name];
      const byNamed = checksums[name.replace(/\.json$/, "") + "Sha256"];
      if (typeof byFilename === "string" && byFilename.trim()) checks.push({ name, expected: byFilename.trim().toLowerCase(), algo: "any" });
      else if (typeof byNamed === "string" && byNamed.trim()) checks.push({ name, expected: byNamed.trim().toLowerCase(), algo: "sha256" });
    }
    if (checks.length === 0) {
      throw new BackupImportError("BACKUP_CHECKSUM_MISSING", "checksums.json 存在，但没有可识别的校验和条目（既无文件名键也无 <name>Sha256 键）。");
    }
    for (const c of checks) {
      const entry = byName.get(c.name);
      if (!entry) throw new BackupImportError("BACKUP_CHECKSUM_MISMATCH", `checksums.json 引用了 ZIP 中不存在的文件：${c.name}。`);
      const actual = c.algo === "sha256" ? [sha256(entry.data)] : [sha256(entry.data), md5(entry.data)];
      if (!actual.includes(c.expected)) {
        throw new BackupImportError("BACKUP_CHECKSUM_MISMATCH", `${c.name} 校验和验证失败（expected=${c.expected.slice(0, 12)}… actual=${actual[0].slice(0, 12)}…）。`);
      }
    }
  } else if (checksums !== null) {
    checksumWarnings.push("checksums.json 格式未识别，已跳过校验和验证");
  }

  // 历史留痕（§25）：容错解析——历史文件存在但损坏时不影响主数据导入，只追加告警。
  const optionalJson = (name) => {
    const entry = byName.get(name);
    if (!entry) return null;
    try { return JSON.parse(entry.data.toString("utf8")); }
    catch {
      checksumWarnings.push(`${name} 解析失败，已忽略该文件（主数据不受影响）。`);
      return null;
    }
  };
  const linkHistory = optionalJson("link_history.json");
  const renewalLogs = optionalJson("renewal_logs.json");

  return {
    manifest, watchfaces,
    settings: json("settings.json"),
    linkHistory: Array.isArray(linkHistory) ? linkHistory : null,
    renewalLogs: Array.isArray(renewalLogs) ? renewalLogs : null,
    checksumWarnings,
    entryNames,
  };
}

/** Backup watchface 条目 → PC watchfaces 行。
 *  同时兼容两种真实格式（字段名以 Android V25 实际 schema 为准做回退链）：
 *  - PC node-web：oTemplateId / shareUrl / expireTimestamp / deviceType / targetCell
 *  - Android V25：watchFaceTemplateId / currentShareUrl|originalShareUrl / currentExpireAt / category / feishuTargetCell
 *  字段缺失/非法的条目会被跳过并给出原因。 */
export function mapBackupWatchface(entry) {
  const templateId = String(entry?.oTemplateId ?? entry?.watchFaceTemplateId ?? "").trim();
  if (!/^\d{1,20}$/.test(templateId)) {
    return { skipped: true, reason: `缺少合法 oTemplateId（${String(entry?.oTemplateId ?? entry?.watchFaceTemplateId ?? "无")}）` };
  }
  const shareUrl = String(entry?.shareUrl ?? entry?.currentShareUrl ?? entry?.originalShareUrl ?? "").trim();
  if (!/^https?:\/\//.test(shareUrl)) {
    return { skipped: true, reason: "缺少分享链接 shareUrl" };
  }
  // 过期时间：PC 为毫秒时间戳；Android 为 ISO 字符串（也容忍毫秒/秒时间戳）。
  let expireAt = null;
  const ts = Number(entry?.expireTimestamp ?? 0);
  if (Number.isFinite(ts) && ts > 0) {
    expireAt = new Date(ts < 1e11 ? ts * 1000 : ts).toISOString();
  } else if (typeof entry?.currentExpireAt === "string" && entry.currentExpireAt.trim()) {
    const parsed = new Date(entry.currentExpireAt);
    if (!Number.isNaN(parsed.getTime())) expireAt = parsed.toISOString();
  }
  if (!expireAt) return { skipped: true, reason: "缺少过期时间（expireTimestamp / currentExpireAt）" };
  // 历史 Binding 候选：targetCell（PC）/ feishuTargetCell（Android）；设备：deviceType（PC）/ category（Android）。
  const rawCell = typeof entry?.targetCell === "string" && entry.targetCell.trim() ? entry.targetCell : entry?.feishuTargetCell;
  return {
    skipped: false,
    row: {
      name: String(entry?.name ?? "").trim() || `表盘 ${templateId}`,
      sourceTemplateId: String(entry?.srcWatchFaceTemplateId ?? "").trim() || templateId,
      watchfaceTemplateId: templateId,
      // PC 列 NOT NULL；缺失只能以 0 占位（仅入库；createLink 永远以目录刷新为准，绝不取这个值）
      backgroundImageId: Number.isSafeInteger(Number(entry?.backgroundImageId)) && Number(entry?.backgroundImageId) >= 0 ? Number(entry.backgroundImageId) : 0,
      firmwareType: String(entry?.firmwareType ?? "").trim() || "UNKNOWN",
      originalShareUrl: String(entry?.originalShareUrl ?? shareUrl).trim() || shareUrl,
      currentShareUrl: shareUrl,
      currentExpireAt: expireAt,
      previewImageUrl: typeof entry?.previewImageUrl === "string" && entry.previewImageUrl ? entry.previewImageUrl : null,
      historicalTargetCell: typeof rawCell === "string" ? rawCell.trim().toUpperCase() : null,
      // 设备归一化与飞书表格解析一致（P2P3→P2/P3、PRO/Pace Pro→Pro），保证历史候选能与识别建议匹配
      historicalDevice: deviceTypeOf(String(entry?.deviceType ?? entry?.category ?? "").trim()),
    },
  };
}

/**
 * 执行导入。
 * @param {{
 *   driver: SqliteDriver,                       // 需要支持 .transaction(fn)
 *   watchfaceRepo: { upsert(record): any, list(): any[] },
 *   bindingRepo: { bind(input): any },          // targetCell 唯一 SQL 写入口（不直接 UPDATE）
 *   backupBytes: Buffer|Uint8Array,
 *   mode?: "merge"|"overwrite",
 *   snapshotDir?: string,                       // overwrite 前的数据快照目录（真实回滚保护）
 * }} input
 * @returns {Promise<{imported:number, skipped:{templateId:string, reason:string}[], rebound:number, mode:string, snapshotPath:string|null, checksumWarnings:string[]}>}
 */
export async function importBackupZip(input) {
  const { driver, watchfaceRepo, backupBytes, backupFile = "", mode = "merge", snapshotDir = null } = input;
  /* FX-1493 R23：给了文件路径就按需读条目（不整包进内存）；否则沿用字节解析（兼容既有调用方/测试）。 */
  const parsed = backupFile ? await parseBackupZipFile(backupFile) : parseBackupZip(backupBytes);

  const mapped = parsed.watchfaces.map((entry) => ({ entry, ...mapBackupWatchface(entry) }));
  const skipped = mapped.filter((m) => m.skipped).map((m) => ({ templateId: String(m.entry?.oTemplateId ?? m.entry?.watchFaceTemplateId ?? "?"), reason: m.reason }));
  const rows = mapped.filter((m) => !m.skipped).map((m) => m.row);
  // 合法的空 Backup（本工具在尚无表盘时导出）必须能安全往返；
  // 非空数据却全部无效仍 fail closed，避免把损坏备份伪装成成功。
  const isLegitEmptyBackup = parsed.watchfaces.length === 0 && Number(parsed.manifest?.watchfaceCount ?? 0) === 0;
  if (rows.length === 0 && !isLegitEmptyBackup) throw new BackupImportError("BACKUP_NO_IMPORTABLE_WATCHFACES", "Backup 中没有任何可导入的表盘记录。");

  let snapshotPath = null;
  if (mode === "overwrite" && snapshotDir) {
    snapshotPath = path.join(snapshotDir, `pre-import-snapshot-${Date.now()}.json`);
    await fs.mkdir(snapshotDir, { recursive: true });
    await fs.writeFile(snapshotPath, JSON.stringify({ exportedAt: new Date().toISOString(), watchfaces: watchfaceRepo.list() }, null, 2), "utf8");
  }

  // 历史留痕（§25）恢复：Backup 内 watchface_id 指向「导出时」的本地 id；
  // 导入会重建 watchfaces（overwrite 后新随机 id），因此必须按 watchfaceTemplateId 重映射，
  // 否则 FK 约束会让事务失败或产生 dangling 历史。
  const exportOrder = mapped.filter((m) => !m.skipped);
  const newIdByOldId = new Map();

  const restoreHistoryStats = { linkHistory: 0, renewalLogs: 0, historySkipped: 0, historyDuplicates: 0 };
  driver.transaction(() => {
    if (mode === "overwrite") {
      // 顺序：先删依赖方；飞书两张表已在迁移 046 删除（FX-1452），这里不再碰。
      driver.prepare("DELETE FROM renewal_logs").run();
      driver.prepare("DELETE FROM link_history").run();
      driver.prepare("DELETE FROM watchfaces").run();
    }
    for (let i = 0; i < rows.length; i += 1) {
      const created = watchfaceRepo.upsert(rows[i]);
      const oldId = exportOrder[i]?.entry?.id ?? null;
      if (oldId != null) newIdByOldId.set(String(oldId), created.id);
    }
    // 历史文件恢复（ROUND 2 §25）：表内存在同 id 的 renewal 行 / 同 watchface+captured_at+url 的 link 行 → 跳过，避免重复。
    if (Array.isArray(parsed.linkHistory)) {
      const ins = driver.prepare("INSERT INTO link_history (watchface_id, share_url, expire_at, captured_at, source) VALUES (?, ?, ?, ?, ?)");
      const dup = driver.prepare("SELECT 1 FROM link_history WHERE watchface_id = ? AND captured_at = ? AND share_url = ?");
      for (const h of parsed.linkHistory) {
        const newId = newIdByOldId.get(String(h?.watchface_id ?? ""));
        if (!newId) { restoreHistoryStats.historySkipped += 1; continue; }
        if (dup.get(newId, String(h.captured_at ?? ""), String(h.share_url ?? ""))) { restoreHistoryStats.historyDuplicates += 1; continue; }
        ins.run(newId, String(h.share_url ?? ""), h.expire_at == null ? null : String(h.expire_at), String(h.captured_at ?? new Date().toISOString()), String(h.source ?? "UNKNOWN"));
        restoreHistoryStats.linkHistory += 1;
      }
    }
    if (Array.isArray(parsed.renewalLogs)) {
      const ins = driver.prepare("INSERT OR IGNORE INTO renewal_logs (id, watchface_id, attempted_at, outcome, old_url, new_url, error_code, error_message) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
      for (const h of parsed.renewalLogs) {
        const newId = newIdByOldId.get(String(h?.watchface_id ?? ""));
        if (!newId) { restoreHistoryStats.historySkipped += 1; continue; }
        const outcome = ins.run(String(h?.id ?? crypto.randomUUID()), newId, String(h?.attempted_at ?? new Date().toISOString()), String(h?.outcome ?? "UNKNOWN"), h?.old_url == null ? null : String(h.old_url), h?.new_url == null ? null : String(h.new_url), h?.error_code == null ? null : String(h.error_code), h?.error_message == null ? null : String(h.error_message));
        if ((outcome?.changes ?? 0) > 0) restoreHistoryStats.renewalLogs += 1; else restoreHistoryStats.historyDuplicates += 1;
      }
    }
  });

  // Phase 1.1：导入不是用户对当前 Sheet 布局的确认，不能自动写 targetCell。
  // 历史 Binding 信息持久化在 watchfaces.historical_* 列（Migration 004，§15 与 feishu_bindings 明确区分）；
  // 用户应读取当前表格后在动态 Preview 中明确确认（USER_BULK_LAYOUT_CONFIRM）。
  const bindingCandidates = rows
    .filter((row) => row.historicalTargetCell && /^E[1-9]\d*$/.test(row.historicalTargetCell) && row.historicalDevice)
    .map((row) => ({ name: row.name, device: row.historicalDevice, historicalTargetCell: row.historicalTargetCell }));
  const rebindWarnings = bindingCandidates.length
    ? [`已导入 ${bindingCandidates.length} 条历史 Binding 信息，但未自动恢复 Target Cell；请读取当前飞书表格并在动态预览中确认。`]
    : [];

  return {
    imported: rows.length,
    skipped,
    rebound: 0,
    bindingCandidates,
    rebindWarnings,
    history: restoreHistoryStats,
    mode,
    snapshotPath,
    checksumWarnings: parsed.checksumWarnings,
    manifest: parsed.manifest,
  };
}

function deviceTypeOf(label) {
  const text = label == null ? "" : String(label).trim();
  if (/^P2\/P3$/i.test(text) || /^P2P3$/i.test(text) || /^P2 \/ P3$/i.test(text)) return "P2/P3";
  if (/^P4$/i.test(text)) return "P4";
  if (/^Pro$/i.test(text) || /^PRO$/i.test(text) || /^Pace Pro$/i.test(text)) return "Pro";
  return null;
}
