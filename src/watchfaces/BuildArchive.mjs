/**
 * watchfaces/BuildArchive.mjs —— 在**模板存档**上改，而不是从零生成（FX-2156）。
 *
 * 对应 C-LINK `desktop/watchface/archive/build.ts` 的核心纪律（MIT，已读过源码）：
 *   · 基底是 starter（官方模板的完整 ZIP）；
 *   · 输出**沿用 starter 的条目与顺序**，只替换/覆盖需要改的字节；
 *   · 配置是**文本级**覆盖：没点名的键、注释、空行、键顺序全部原样保留；
 *   · `info.json` 不做 JSON 往返（`o_template_id` 超过 2^53，往返必丢精度）。
 *
 * 这一层不负责「设计 → 覆盖集」的映射（那是编辑器 adapter 的事）；它只保证：
 * 同一份 starter + 同一份覆盖集，产出的包与模板同构，且空覆盖时逐条字节相同。
 */
import crypto from "node:crypto";
import { listZipEntries, readZipEntryBytes, writeZipDeflate } from "../backup/ZipReader.mjs";
import { pngSizeOf, resizePngBytes } from "./ServerImageScale.mjs";

export const MAX_ARCHIVE_BYTES = 100 * 1024 * 1024;
export const MAX_ARCHIVE_FILES = 15_000;

const ROOT_RE = /^watchface_(\d+)x(\d+)\//;

export class StarterError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function fail(code, message) {
  throw new StarterError(code, message);
}

/** 打开一份模板存档：按归档顺序保留条目字节。 */
export function openStarter(bytes) {
  if (!bytes || !bytes.length) fail("STARTER_EMPTY", "模板存档是空的。");
  if (bytes.length > MAX_ARCHIVE_BYTES) fail("STARTER_TOO_LARGE", "模板存档超过 100MB。");
  if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) fail("STARTER_NOT_ZIP", "模板存档不是 ZIP。");

  let entries = [];
  try { entries = listZipEntries(bytes).filter((e) => !String(e.name).endsWith("/")); }
  catch (e) { fail("STARTER_READ_FAILED", `模板存档读不出来：${e?.message || e}`); }
  if (!entries.length) fail("STARTER_EMPTY_ARCHIVE", "模板存档里没有文件。");
  if (entries.length > MAX_ARCHIVE_FILES) fail("STARTER_TOO_MANY_FILES", "模板存档文件数超过上限。");

  const files = entries.map((e) => ({ name: e.name, data: readZipEntryBytes(bytes, e.name) }));
  const byName = new Map(files.map((f) => [f.name, f.data]));
  if (!byName.has("info.json")) fail("STARTER_NO_INFO", "模板存档缺 info.json。");

  const layouts = [...new Set(files
    .map((f) => (ROOT_RE.exec(f.name) || [])[0] || "")
    .filter(Boolean)
    .map((r) => r.replace(/\/$/, "")))];
  if (!layouts.length) fail("STARTER_NO_LAYOUT", "模板存档里没有 watchface_<W>x<H>/ 目录。");

  let info = null;
  try { info = JSON.parse(byName.get("info.json").toString("utf8")); }
  catch { fail("STARTER_INFO_INVALID", "模板存档的 info.json 不是合法 JSON。"); }

  return {
    bytes,
    sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
    entries: files,
    byName,
    order: files.map((f) => f.name),
    layouts,
    info,
    firmwareType: String(info?.corosWebTool?.firmwareProfile?.firmwareType || ""),
    name: String(info?.watchFaceTemplateName || ""),
  };
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 配置文本的**键级**覆盖：`[key]=value`。
 * - 值 `null` ⇒ 删掉这一行；
 * - 不存在的键追加到末尾；
 * - 其余字节（注释、空行、键顺序、未点名的键）一个不变。
 */
export function patchConfigText(text, patch = {}) {
  const keys = Object.keys(patch);
  if (!keys.length) return text;
  const raw = String(text);
  /* 行尾必须沿用原文件（官方 config 多是 CRLF）：只改点名的键，别顺手把整份文件换行符改了。 */
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const trailing = /\r?\n$/.test(raw);
  const body = trailing ? raw.replace(/\r?\n$/, "") : raw;
  const seen = new Set();
  const out = [];
  for (const line of body.split(/\r?\n/)) {
    const m = /^(\s*\[([^\]]+)\]\s*=)([^\r\n]*)$/.exec(line);
    if (!m) { out.push(line); continue; }
    const key = m[2].trim();
    if (!Object.prototype.hasOwnProperty.call(patch, key)) { out.push(line); continue; }
    seen.add(key);
    if (patch[key] === null) continue;
    out.push(`${m[1]}${patch[key]}`);
  }
  for (const key of keys) {
    if (seen.has(key) || patch[key] === null) continue;
    out.push(`[${key}]=${patch[key]}`);
  }
  return out.join(eol) + (trailing ? eol : "");
}

/**
 * `info.json` 的**原文**键覆盖：只动点名的键，其它字节（尤其超 2^53 的 id）原样保留。
 * 支持字符串 / 数字 / 布尔 / null。
 */
export function patchInfoText(text, patch = {}) {
  let out = String(text);
  for (const [key, value] of Object.entries(patch)) {
    const re = new RegExp(`("${escapeRegExp(key)}"\\s*:\\s*)("(?:[^"\\\\]|\\\\.)*"|-?\\d+(?:\\.\\d+)?|true|false|null)`, "u");
    if (!re.test(out)) continue;
    const literal = typeof value === "string" ? JSON.stringify(value) : String(value);
    out = out.replace(re, (_m, prefix) => `${prefix}${literal}`);
  }
  return out;
}

function sideOf(layout) {
  const m = /watchface_(\d+)x(\d+)/.exec(String(layout || ""));
  return m ? Number(m[1]) : 0;
}

/**
 * 在 starter 上构建一个包。
 *
 * @param {object} opts
 * @param {Buffer} opts.starterBytes
 * @param {{background?: Buffer, preview?: Buffer}} [opts.artwork]  800 母版底图 / 封面
 * @param {Record<string, Buffer>} [opts.replace]                   按完整路径替换字节
 * @param {Record<string, Record<string, string|null>>} [opts.config] 按 config 文件路径做键级覆盖
 * @param {Record<string, string>} [opts.configTexts]               整份替换（谨慎用）
 * @param {Record<string, string|number|boolean|null>} [opts.info]   info.json 原文键覆盖
 */
export function buildArchive({ starterBytes, starter = null, artwork = null, replace = {}, config = {}, configTexts = {}, info = {} } = {}) {
  const base = starter || openStarter(starterBytes);
  const files = base.entries.map((f) => ({ name: f.name, data: f.data }));
  const index = new Map(files.map((f, i) => [f.name, i]));
  const replaced = [];
  const added = [];
  const configChanged = [];

  const setEntry = (name, data) => {
    const at = index.get(name);
    if (at === undefined) {
      index.set(name, files.length);
      files.push({ name, data });
      added.push(name);
    } else {
      files[at] = { name, data };
      replaced.push(name);
    }
  };

  /* 1) 显式路径替换 */
  for (const [name, data] of Object.entries(replace || {})) {
    if (data && Buffer.isBuffer(data)) setEntry(name, data);
  }

  /* 2) 800 母版底图 → 各分辨率 background.png（按目标边长缩放） */
  const bg = artwork?.background && Buffer.isBuffer(artwork.background) ? artwork.background : null;
  if (bg) {
    let srcSide = 0;
    try { srcSide = pngSizeOf(bg).width; } catch { srcSide = 0; }
    for (const entry of [...files]) {
      if (!srcSide) break;
      if (!/(^|\/)background\.png$/i.test(entry.name)) continue;
      const m = /^watchface_(\d+)x(\d+)\//.exec(entry.name);
      if (!m) continue;
      const side = Number(m[1]);
      if (side === srcSide) { setEntry(entry.name, bg); continue; }
      try { setEntry(entry.name, resizePngBytes(bg, side, side)); }
      catch { /* 单张缩放失败不阻塞整包，保留模板原图 */ }
    }
  }
  if (artwork?.preview && Buffer.isBuffer(artwork.preview)) {
    setEntry("watchface_customize.png", artwork.preview);
  }

  /* 3) 配置：键级覆盖优先，整份替换兜底；模板没有这份配置时按覆盖集新建 */
  for (const [path, patch] of Object.entries(config || {})) {
    const at = index.get(path);
    if (at === undefined) {
      const lines = Object.entries(patch || {})
        .filter(([, v]) => v !== null && v !== undefined)
        .map(([k, v]) => `[${k}]=${v}`);
      if (!lines.length) continue;
      setEntry(path, Buffer.from(`${lines.join("\r\n")}\r\n`, "utf8"));
      configChanged.push(path);
      continue;
    }
    const data = files[at].data;
    const next = Buffer.from(patchConfigText(data.toString("utf8"), patch), "utf8");
    if (!next.equals(data)) { setEntry(path, next); configChanged.push(path); }
  }
  for (const [path, text] of Object.entries(configTexts || {})) {
    if (typeof text !== "string") continue;
    if (!index.has(path)) continue;
    setEntry(path, Buffer.from(text, "utf8"));
    configChanged.push(path);
  }

  /* 4) info.json 原文补丁（不 JSON 往返） */
  if (info && Object.keys(info).length) {
    const at = index.get("info.json");
    if (at !== undefined) {
      const before = files[at].data.toString("utf8");
      const after = patchInfoText(before, info);
      if (after !== before) setEntry("info.json", Buffer.from(after, "utf8"));
    }
  }

  const bytes = writeZipDeflate(files);
  return {
    ok: true,
    bytes,
    sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
    entryCount: files.length,
    order: files.map((f) => f.name),
    layouts: base.layouts,
    replaced,
    added,
    configChanged,
  };
}

/** 空覆盖时应当与 starter 逐条字节相同 —— 用于双跑对账。 */
export function sameEntriesAsStarter(starter, rebuiltBytes) {
  const rebuilt = listZipEntries(rebuiltBytes).filter((e) => !String(e.name).endsWith("/"));
  if (rebuilt.length !== starter.entries.length) return { ok: false, reason: `条目数不同：${starter.entries.length} vs ${rebuilt.length}` };
  for (let i = 0; i < starter.entries.length; i++) {
    const a = starter.entries[i];
    const b = rebuilt[i];
    if (a.name !== b.name) return { ok: false, reason: `第 ${i} 条名字不同：${a.name} vs ${b.name}` };
    if (!a.data.equals(readZipEntryBytes(rebuiltBytes, b.name))) return { ok: false, reason: `第 ${i} 条字节不同：${a.name}` };
  }
  return { ok: true };
}
