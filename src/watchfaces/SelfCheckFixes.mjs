/**
 * FX-122：自检问题的**程序化修复**（纯函数，改归档字节）。
 *
 * 硬约束（沿用 FX-121 契约）：
 *   1. 每条修复都返回**新的字节**，绝不原地改动入参；
 *   2. 涉及"删除用户素材"的修复（移除息屏 / 剔除未引用图片）必须由调用方保证用户已确认；
 *   3. 落盘前由调用方先备份原归档，界面可回滚。
 *
 * 修复器签名：apply(ctx-ish, params) → { bytes, changes:string[], skipped?:string }
 */
import { readZipEntries, writeZipDeflate } from "../backup/ZipReader.mjs";
import { decodeConfigText, encodeConfigText, parseConfigLines } from "./EditorPack.mjs";

const isUnsafe = (name) => {
  const n = String(name || "");
  return !n || n.endsWith("/") || n.startsWith("/") || n.includes("../") || n.includes("..\\");
};

/** 过滤并重打包 */
function rebuild(bytes, predicate) {
  const entries = readZipEntries(bytes);
  const kept = entries.filter((e) => predicate(e)).map((e) => ({ name: e.name, data: Buffer.from(e.data) }));
  return writeZipDeflate(kept);
}

export const SELFCHECK_FIXES = {
  /** 重新打包为 deflate（与官方/CorosLink 同构） */
  "repack-deflate": {
    target: "archive",
    apply(bytes) {
      return { bytes: rebuild(bytes, () => true), changes: ["重新打包为 deflate(8)"] };
    },
  },

  /** 剔除不安全条目（空名 / 绝对路径 / 含 ..） */
  "drop-unsafe-entries": {
    target: "archive",
    apply(bytes) {
      const entries = readZipEntries(bytes);
      const bad = entries.filter((e) => isUnsafe(e.name));
      if (!bad.length) return { bytes: Buffer.from(bytes), changes: [], skipped: "没有不安全条目" };
      return { bytes: rebuild(bytes, (e) => !isUnsafe(e.name)), changes: [`剔除 ${bad.length} 个不安全条目：${bad.map((e) => e.name).slice(0, 5).join("、")}`] };
    },
  },

  /** 按条目名精确剔除（息屏专用素材 / 未引用图片 / recovery）—— 必须经用户确认 */
  "strip-orphan": {
    target: "archive",
    confirmRequired: true,
    apply(bytes, params = {}) {
      const names = new Set((params.names || []).map(String));
      if (!names.size) return { bytes: Buffer.from(bytes), changes: [], skipped: "没有要剔除的条目" };
      return { bytes: rebuild(bytes, (e) => !names.has(e.name)), changes: [`剔除 ${names.size} 个条目：${[...names].slice(0, 5).join("、")}`] };
    },
  },

  /** 移除息屏元素（AODconfig.txt + 仅它引用的素材）—— 必须经用户确认，不可恢复 */
  "strip-aod": {
    target: "archive",
    confirmRequired: true,
    apply(bytes, params = {}) {
      const names = new Set((params.names || []).map(String));
      if (!names.size) return { bytes: Buffer.from(bytes), changes: [], skipped: "没有息屏元素" };
      return { bytes: rebuild(bytes, (e) => !names.has(e.name)), changes: [`移除息屏元素 ${names.size} 项（不可恢复）`] };
    },
  },

  /** 删除 config 里指向不存在资源的那一行（字节层，保留其余行、注释与编码） */
  "drop-config-line": {
    target: "config",
    apply(bytes, params = {}) {
      const { dir, file = "config.txt", line } = params;
      const name = `${dir}/${file}`;
      const entries = readZipEntries(bytes);
      const target = entries.find((e) => e.name === name);
      if (!target) return { bytes: Buffer.from(bytes), changes: [], skipped: `${name} 不存在` };
      const { text, codec } = decodeConfigText(Buffer.from(target.data));
      const { lines } = parseConfigLines(text);
      const idx = Number(line) - 1;
      if (!(idx >= 0 && idx < lines.length)) return { bytes: Buffer.from(bytes), changes: [], skipped: `行号 ${line} 越界` };
      const removed = lines[idx];
      const next = [...lines.slice(0, idx), ...lines.slice(idx + 1)].map((l) => l.raw).join("\n");
      const data = encodeConfigText(next, codec);
      const out = entries.map((e) => (e.name === name ? { name: e.name, data } : { name: e.name, data: Buffer.from(e.data) }));
      return {
        bytes: writeZipDeflate(out),
        changes: [`删除 ${name} 第 ${line} 行：${String(removed.raw).trim().slice(0, 60)}`],
      };
    },
  },

  /** info.json 字段改写（o_diy_version / o_wf_ver） */
  "set-diy-version": {
    target: "info",
    apply(bytes, params = {}) {
      return patchInfoJson(bytes, (m) => { m.o_diy_version = Number(params.value ?? 1); return `o_diy_version 改为 ${m.o_diy_version}`; });
    },
  },
  "clamp-wf-ver": {
    target: "info",
    apply(bytes, params = {}) {
      return patchInfoJson(bytes, (m) => { m.o_wf_ver = Number(params.value ?? 0); return `o_wf_ver 夹取为 ${m.o_wf_ver}`; });
    },
  },

  /** 名称截断：改的是表盘记录，不是归档 —— 由服务端处理，这里只登记语义 */
  "truncate-name": {
    target: "record",
    confirmRequired: true,
    apply(bytes, params = {}) {
      return { bytes: Buffer.from(bytes), changes: [], recordPatch: { name: String(params.value || "").slice(0, 100) } };
    },
  },
};

/** 改 info.json：保留其余字段与键顺序（只替换目标键的值文本，尽量不重排） */
function patchInfoJson(bytes, mutate) {
  const entries = readZipEntries(bytes);
  const target = entries.find((e) => String(e.name).toLowerCase() === "info.json");
  if (!target) return { bytes: Buffer.from(bytes), changes: [], skipped: "缺少 info.json" };
  const text = Buffer.from(target.data).toString("utf8");
  let manifest;
  try { manifest = JSON.parse(text); } catch { return { bytes: Buffer.from(bytes), changes: [], skipped: "info.json 不是合法 JSON" }; }
  const change = mutate(manifest);
  const next = JSON.stringify(manifest, null, 2);
  const out = entries.map((e) => (String(e.name).toLowerCase() === "info.json" ? { name: e.name, data: Buffer.from(next, "utf8") } : { name: e.name, data: Buffer.from(e.data) }));
  return { bytes: writeZipDeflate(out), changes: [change] };
}

/**
 * 应用一批修复。
 * @param {Buffer} bytes
 * @param {Array<{fixId:string, params?:object, confirmed?:boolean}>} fixes
 * @returns {{bytes:Buffer, applied:string[], skipped:string[], blocked:string[]}}
 */
export function applySelfCheckFixes(bytes, fixes = []) {
  let cur = Buffer.from(bytes);
  const applied = [];
  const skipped = [];
  const blocked = [];
  for (const f of fixes) {
    const fix = SELFCHECK_FIXES[f?.fixId];
    if (!fix) { skipped.push(`未知修复 ${f?.fixId}`); continue; }
    if (fix.confirmRequired && f.confirmed !== true) { blocked.push(`${f.fixId} 需要用户确认`); continue; }
    try {
      const r = fix.apply(cur, f.params || {});
      if (r.bytes) cur = r.bytes;
      (r.changes || []).forEach((c) => applied.push(c));
      if (r.skipped) skipped.push(r.skipped);
    } catch (error) {
      skipped.push(`${f.fixId} 失败：${error?.message || error}`);
    }
  }
  return { bytes: cur, applied, skipped, blocked };
}

export default SELFCHECK_FIXES;
