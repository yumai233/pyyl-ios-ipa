/* ============================================================
   CLINK-G26：C-LINK「换机型」转换的真实产品实现（薄适配）
   ------------------------------------------------------------
   直接复用已入库的 C-LINK 转换核心（src/watchfaces/clink/archiveConversion.mjs /
   archiveTemplate.mjs / zipStore.mjs，逐字节来自 C-LINK v0.2.0-clink.12
   desktop/watchface/archive/conversion.ts 与 desktop/main/watchface/convert.ts）。
   本文件只做 convert.ts 的流程编排（校验 → 本地载体 → 转换 → 校验 → 打包），
   不含任何自研算法；未登录 / 无模板目录时使用 localConversionCarrier（模板 ID 0），
   与 convert.ts:133-134 的兜底一致。
   ============================================================ */
import {
  MAX_ARCHIVE_BYTES,
  MAX_ARCHIVE_ENTRY_BYTES,
  MAX_ARCHIVE_EXPANDED_BYTES,
  MAX_ARCHIVE_FILES,
  openTemplate,
  validateArchiveInventory,
} from "./archiveTemplate.mjs";
import {
  convertWatchfaceEntries,
  isLocalTemplateId,
  localConversionCarrier,
} from "./archiveConversion.mjs";
import { validateConfigTextReplacements } from "./archiveConfig.mjs";
import { createStoreZip } from "./zipStore.mjs";
import { getWatchfaceTarget } from "./watchfaceTargets.mjs";

export { isLocalTemplateId };

/** convert.ts:57-62 的 entriesOf：按模板口径检查并读出全部非目录条目。 */
function entriesOf(bytes, label) {
  if (!bytes || bytes.length <= 0 || bytes.length > MAX_ARCHIVE_BYTES) {
    throw new Error(label === "conversion template"
      ? "The conversion template must be between 1 byte and 100 MB."
      : "The watch-face archive must be between 1 byte and 100 MB.");
  }
  const { files } = openTemplate(bytes);
  validateArchiveInventory(files, MAX_ARCHIVE_FILES, MAX_ARCHIVE_EXPANDED_BYTES, MAX_ARCHIVE_ENTRY_BYTES, 7, label);
  return files.map((entry) => ({ name: entry.path, data: entry.read() }));
}

/**
 * 把一个含 800 母版的表盘归档转换为目标机型的归档（C-LINK WatchfaceConverter.convert 的无 Electron 版）。
 *
 * @param {Buffer|Uint8Array} sourceBytes 源归档（最终表盘 ZIP）
 * @param {string|object} targetModelOrTarget 机型 model（如 'pace-4-pro'）或目标对象
 * @param {{ configTextEdits?: Record<string,string>, generateAod?: boolean, preferSourceScreen?: number }} [options]
 *   preferSourceScreen>0：把指定分辨率目录当母版（2026-12-25，本地迁移表盘 800 目录残缺时传 466）。
 * @returns {{ starter: Buffer, sourceTemplateId: string, appliedRawConfigEditCount: number,
 *             generatedAod: boolean, aodDesignScale: number, entryCount: number }}
 */
export function convertWatchfaceArchive(sourceBytes, targetModelOrTarget, options = {}) {
  const source = Buffer.from(sourceBytes || Buffer.alloc(0));
  const target = typeof targetModelOrTarget === "string"
    ? getWatchfaceTarget(targetModelOrTarget)
    : targetModelOrTarget;
  if (!target || !target.model) throw new Error("TARGET_UNKNOWN");

  const sourceEntries = entriesOf(source, "watch-face archive");
  const preferSourceScreen = Math.max(0, Math.floor(Number(options.preferSourceScreen) || 0));
  const preferredConfig = preferSourceScreen > 0 ? `watchface_${preferSourceScreen}x${preferSourceScreen}/config.txt` : "";
  const hasPreferred = Boolean(preferredConfig) && sourceEntries.some((entry) => entry.name === preferredConfig);
  // convert.ts:86-88：没有 800 母版不能转换；例外：显式指定了已存在的替代母版目录（如迁移表盘的 466）。
  if (!hasPreferred && !sourceEntries.some((entry) => entry.name === "watchface_800x800/config.txt")) {
    throw new Error("This face has no 800 px master, so it can't be converted yet.");
  }
  // convert.ts:89-90：设计稿里的原样配置替换先过校验（保持键序/路径口径与参考一致）。
  const edits = Object.fromEntries(validateConfigTextReplacements(
    Object.entries(options.configTextEdits || {}).map(([path, text]) => ({ path, text })),
  ));
  // convert.ts:116-136：未带模板目录（未登录/离线）时走本地载体（模板 ID 0）。
  const carrier = localConversionCarrier(target);
  // convert.ts:92：与参考同参调用转换核心。
  const converted = convertWatchfaceEntries(sourceEntries, carrier, target, edits, options.generateAod !== false, hasPreferred ? preferSourceScreen : 0);
  // convert.ts:93-94：转换结果按归档清单校验。
  validateArchiveInventory(
    converted.entries.map((entry) => ({ path: entry.name, size: entry.data.length })),
    MAX_ARCHIVE_FILES, MAX_ARCHIVE_EXPANDED_BYTES, MAX_ARCHIVE_ENTRY_BYTES, 7, "converted watch-face archive",
  );
  // convert.ts:95-96：store ZIP（C-LINK 自己的 zipStore）。
  const starter = Buffer.from(createStoreZip(converted.entries));
  if (starter.length > MAX_ARCHIVE_BYTES) throw new Error("The converted archive exceeds 100 MB.");
  // convert.ts:68-73/97-100：本地载体没有 COROS 模板身份，o_template_id = 0（见 isLocalTemplateId）。
  const info = converted.entries.find((entry) => entry.name === "info.json")?.data.toString("utf8") || "";
  const sourceTemplateId = info.match(/"o_template_id"\s*:\s*"?(\d+)"?/)?.[1];
  if (!sourceTemplateId) throw new Error("The destination has no template identity.");
  return {
    starter,
    sourceTemplateId,
    appliedRawConfigEditCount: converted.appliedRawConfigEditCount,
    generatedAod: converted.generatedAod,
    aodDesignScale: converted.aodDesignScale,
    entryCount: converted.entries.length,
  };
}