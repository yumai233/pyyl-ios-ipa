/* ============================================================
   FX-1495（#16-B 第 6 阶段）— 文件化发布收口
   ------------------------------------------------------------
   目标：把 preparePublishBytes 的「sanitize → preview → repack → month labels →
   barometer/battery/strip → AOD sprites」整条链改成**按条目**处理：
     · 只把 config/AODconfig（小文本）和 AOD 专用图读进内存；
     · 其它图片/素材逐条目流过，不在内存里同时持有整包；
     · 输出用 FileZipArchive.rewriteZipFile 逐条写。

   口径必须与 Buffer 路径一致；test/fx1495-publish-file-parity.test.mjs
   用真实归档逐条对拍（条目名/顺序/内容）。
   ============================================================ */
import { listZipFileEntries, readZipEntryPrefix, rewriteZipFile, isSafeZipEntryName } from "../backup/FileZipArchive.mjs";
import { rewritePreviewAppData } from "./CorosPublishArchive.mjs";
import { finalizeWatchfaceDeviceLayout } from "./CorosMonthLabels.mjs";
import {
  finalizeCorosWatchfaceBarometerConfig,
  repairStandaloneBatteryConfigOverrides,
  stripBlankCorosWatchfaceConfigKeys,
} from "./CorosConfigGuards.mjs";
import { aodOnlySpritePaths, aodBackgroundPath, sanitizeAodPngBytes } from "./CorosAodPixels.mjs";
import { decodeConfigText, encodeConfigText } from "./EditorPack.mjs";
import { CorosAuthError } from "../coros/CorosAuth.mjs";

const CONFIG_ENTRY = /^(watchface_\d+x\d+)\/((?:AOD)?config)\.txt$/i;
const STUDIO_BATTERY = /^(watchface_\d+x\d+)\/cl_battery_icon\/.+/i;
const PNG_ENTRY = /\.png$/i;

/** 与 PublishPipeline.updateBatteryFolder 同一实现（只补缺，不覆盖已有）。 */
function updateBatteryFolder(text, folder) {
  const lines = String(text).split(/\r?\n/);
  const has = lines.some((l) => /^\s*\[battery_icon_dir\]\s*=/.test(l));
  if (has) return { text, added: false };
  const insertAt = lines.findIndex((l) => /^\s*\[battery_icon_pos\]\s*=/.test(l));
  const line = `[battery_icon_dir]=${folder}`;
  if (insertAt >= 0) lines.splice(insertAt + 1, 0, line);
  else lines.push(line);
  return { text: lines.join(/\r\n/.test(text) ? "\r\n" : "\n"), added: true };
}

function configTextOf(data) {
  const buf = Buffer.from(data);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buf); }
  catch { return buf.toString("latin1"); }
}

/**
 * @param {string} inputPath
 * @param {string} outputPath
 * @param {object} [sanitize]
 * @returns {Promise<{path:string, guards:object, mode:"file-strict"}>}
 */
export async function preparePublishFileStrict(inputPath, outputPath, sanitize = {}) {
  const meta = await listZipFileEntries(inputPath);
  const names = meta.map((e) => e.name);
  const entryPaths = new Set(names);
  const configNames = names.filter((n) => CONFIG_ENTRY.test(n));
  const infoName = names.find((n) => n.toLowerCase() === "info.json") || null;

  /* ① 读小文本：info.json + 所有 config/AODconfig。 */
  const infoData = infoName ? await readZipEntryPrefix(inputPath, infoName, Number.MAX_SAFE_INTEGER) : null;
  const configs = new Map();
  for (const name of configNames) configs.set(name, await readZipEntryPrefix(inputPath, name, Number.MAX_SAFE_INTEGER));

  /* ② 月份标签收口：需要一个 entries 视图；PNG 只读前 24 字节（IHDR 宽高）。 */
  const monthView = [];
  for (const e of meta) {
    if (CONFIG_ENTRY.test(e.name)) monthView.push({ name: e.name, data: configs.get(e.name) });
    else if (PNG_ENTRY.test(e.name)) monthView.push({ name: e.name, data: (await readZipEntryPrefix(inputPath, e.name, 24)) || Buffer.alloc(0) });
    else monthView.push({ name: e.name, data: Buffer.alloc(0) });
  }
  const finalized = finalizeWatchfaceDeviceLayout(monthView);
  for (let i = 0; i < finalized.length; i += 1) {
    if (CONFIG_ENTRY.test(finalized[i].name) && finalized[i] !== monthView[i]) configs.set(finalized[i].name, finalized[i].data);
  }

  /* ③ 装机收口：气压 / 电池 / 空键。 */
  const report = { barometerChecked: [], batteryRepaired: [], strippedFiles: [], aodSprites: [], aodSkipped: [] };
  const hasStudioBattery = new Set(names.map((n) => STUDIO_BATTERY.exec(n)?.[1]).filter(Boolean));
  const guardedConfigs = new Map();
  for (const [name, data] of configs) {
    const at = CONFIG_ENTRY.exec(name);
    if (!at) { guardedConfigs.set(name, data); continue; }
    const dir = at[1];
    const isAod = /AODconfig/i.test(name) || /^aod$/i.test(at[2]);
    const { text, codec } = decodeConfigText(data);
    let next;
    try { next = finalizeCorosWatchfaceBarometerConfig(text); }
    catch (e) { throw new CorosAuthError(e?.code || "COROS_BAROMETER_INCOMPLETE", `${dir}/${at[2]}.txt：${e?.message || e}`); }
    if (next !== text) report.barometerChecked.push(`${dir}/${at[2]}.txt`);
    if (!isAod && hasStudioBattery.has(dir)) {
      const repaired = repairStandaloneBatteryConfigOverrides(next, {}, true);
      if (repaired.battery_icon_dir) {
        const { text: updated, added } = updateBatteryFolder(next, repaired.battery_icon_dir);
        if (added) report.batteryRepaired.push(`${dir}/config.txt`);
        next = updated;
      }
    }
    if (sanitize.blankKeys === "strip") {
      const stripped = stripBlankCorosWatchfaceConfigKeys(next);
      if (stripped !== next) report.strippedFiles.push(`${dir}/${at[2]}.txt`);
      next = stripped;
    }
    guardedConfigs.set(name, next === text ? data : encodeConfigText(next, codec));
  }

  /* ④ AOD 专用素材：只读这些图，不碰其它图片。 */
  const replacements = new Map();
  if (sanitize.aodAlphaBinary === true) {
    const byDir = new Map();
    for (const [name, data] of guardedConfigs) {
      const m = CONFIG_ENTRY.exec(name);
      if (!m) continue;
      const bucket = byDir.get(m[1]) || {};
      bucket[/AODconfig/i.test(name) ? "aod" : "main"] = configTextOf(data);
      byDir.set(m[1], bucket);
    }
    for (const [dir, bucket] of byDir) {
      if (!bucket.aod) continue;
      const bg = aodBackgroundPath({ aodText: bucket.aod, dir, entryPaths });
      for (const p of aodOnlySpritePaths({ configText: bucket.main || "", aodText: bucket.aod, dir, entryPaths })) {
        const raw = await readZipEntryPrefix(inputPath, p, Number.MAX_SAFE_INTEGER);
        if (!raw) { report.aodSkipped.push({ path: p, status: "missing" }); continue; }
        const result = sanitizeAodPngBytes(raw, { blackKey: sanitize.aodBlackKey !== false && p === bg });
        if (result.data) { replacements.set(p, result.data); report.aodSprites.push(p); }
        else if (result.status !== "already-binary") report.aodSkipped.push({ path: p, status: result.status });
      }
    }
  }

  /* ⑤ 单次逐条写：info.json / config / AOD 专用图 变换，其余原样流过。 */
  const infoRewritten = infoData ? rewritePreviewAppData(infoData) : null;
  await rewriteZipFile(inputPath, outputPath, {
    shouldDrop: (entry) => !isSafeZipEntryName(entry.name),
    transformEntry: ({ name, data }) => {
      if (infoName && name === infoName) return infoRewritten;
      if (guardedConfigs.has(name)) return guardedConfigs.get(name);
      if (replacements.has(name)) return replacements.get(name);
      return data;
    },
  });
  return { path: outputPath, guards: report, mode: "file", strict: true };
}
