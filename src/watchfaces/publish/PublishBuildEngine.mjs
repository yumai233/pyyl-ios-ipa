/* ============================================================
   PublishBuildEngine — P18：发布链的「新旧编译」开关与切换判据
   ------------------------------------------------------------
   原则：
     · 默认旧链（`CLINK_PUBLISH_ENGINE=off`）；
     · 只有 `beta` 档 + 本次请求是有效测试链接（或本机回环）才切新链；
     · `on` 仅用于本机调试，不要在生产环境设。
     · 切之前必须**双跑比对**：条目顺序一致、config 文本逐字节一致、
       PNG 逐像素一致（字节可不同：PNG 编码器不同）；任一不满足 ⇒ 保留旧链并记录差异。
   ============================================================ */
import { listZipEntries, readZipEntryBytes } from "../../backup/ZipReader.mjs";
import { decodePng } from "../clink/png.mjs";

/** off（默认）| beta（仅测试链接/本机）| on（本机调试）。 */
export function publishEngineFor({ isBetaRequest = false, isLocal = false, env = process.env } = {}) {
  const flag = String(env.CLINK_PUBLISH_ENGINE || "off").trim().toLowerCase();
  if (flag === "on") return "clink";
  if (flag === "beta") return isBetaRequest || isLocal ? "clink" : "legacy";
  return "legacy";
}

function pixelDiff(a, b) {
  let x, y;
  try { x = decodePng(a); y = decodePng(b); } catch { return { unreadable: true }; }
  if (x.width !== y.width || x.height !== y.height) return { sizeChanged: true };
  let differing = 0, max = 0;
  for (let i = 0; i < x.data.length; i++) {
    const d = Math.abs(x.data[i] - y.data[i]);
    if (d) { differing++; if (d > max) max = d; }
  }
  return { differing, max, total: x.data.length };
}

/**
 * 旧包 vs 新包是否「可切换」。
 * 允许的差异：PNG 的**编码字节**不同（像素必须一致）。
 * 不允许：条目名/顺序、config 文本、非 PNG 字节、PNG 像素。
 */
export function comparePackagesForSwitch(oldBytes, newBytes) {
  const oldNames = listZipEntries(oldBytes).filter((e) => !e.name.endsWith("/")).map((e) => e.name);
  const newNames = listZipEntries(newBytes).filter((e) => !e.name.endsWith("/")).map((e) => e.name);
  const result = { ok: true, reasons: [], entryDiffs: 0, configDiffs: 0, pngDiffs: 0, byteDiffs: 0, pixelMax: 0 };
  const sameOrder = oldNames.length === newNames.length && oldNames.every((n, i) => n === newNames[i]);
  if (!sameOrder) {
    result.ok = false;
    result.reasons.push("entry-order");
    result.entryDiffs = Math.abs(oldNames.length - newNames.length) + oldNames.filter((n, i) => n !== newNames[i]).length;
    return result;
  }
  for (const name of oldNames) {
    const a = readZipEntryBytes(oldBytes, name);
    const b = readZipEntryBytes(newBytes, name);
    if (Buffer.compare(a, b) === 0) continue;
    if (/config\.txt$/i.test(name)) {
      result.ok = false;
      result.reasons.push(`config:${name}`);
      result.configDiffs++;
      continue;
    }
    if (/\.png$/i.test(name)) {
      const d = pixelDiff(a, b);
      if (d.unreadable || d.sizeChanged) { result.ok = false; result.reasons.push(`png:${name}`); result.pngDiffs++; continue; }
      if (d.differing) { result.ok = false; result.reasons.push(`pixels:${name}`); result.pngDiffs++; if (d.max > result.pixelMax) result.pixelMax = d.max; }
      continue;
    }
    result.ok = false;
    result.reasons.push(`bytes:${name}`);
    result.byteDiffs++;
  }
  return result;
}
