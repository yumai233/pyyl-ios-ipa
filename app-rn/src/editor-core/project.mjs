/* ============================================================
   editor-core/project.mjs — 完整模式工程模型（B 层 + A 层 passthrough）
   ------------------------------------------------------------
   一个工程 = 原始包条目（entries，逐字节保留）+ design.json（B 层）+ config/AODconfig 文本（A 层）。
   硬规则（任务书 §1.2 / §7）：
     · 导入之后**什么都不改**导出 ⇒ 原包字节逐字节一致（`exportOriginalBytes()`）；
     · 任何一个键，只要 UI 没改它，就必须原样回去（`renderConfigText` 只应用 touched）；
     · 未知键不删、不改名、不改默认值（touched 里没有 = 不碰）。
   IO 只发生在调用方：这里不 import node:zlib / Buffer，Hermes 与 Node 共用同一份。
   ============================================================ */
import { ANY_CONFIG_PATH_RE, CONFIG_PATH_RE, applyConfigEdits, configKeysInText, parseCorosWatchfaceConfig } from "./config-text.mjs";
import { decodeUtf8, encodeUtf8, fingerprintMany } from "./bytes.mjs";

export { CONFIG_PATH_RE, ANY_CONFIG_PATH_RE };

const isBytes = (value) => value instanceof Uint8Array;

function normalizeEntry(entry) {
  if (!entry || typeof entry.path !== "string") throw new Error("project.entry: 条目必须有 path");
  const data = isBytes(entry.data) ? entry.data : typeof entry.data === "string" ? encodeUtf8(entry.data) : new Uint8Array(0);
  return { path: entry.path.replace(/\\/g, "/"), data };
}

/** 从包条目里找 watchface_<W>x<H> 目录（取出现次数最多的那个；C-LINK 单包单目录）。 */
export function resolutionDirectoryOf(entries) {
  const counts = new Map();
  for (const entry of entries) {
    const match = /^(watchface_\d{3,4}x\d{3,4})\//.exec(entry.path);
    if (match) counts.set(match[1], (counts.get(match[1]) ?? 0) + 1);
  }
  let best = "";
  let bestCount = -1;
  for (const [dir, count] of counts) {
    if (count > bestCount) {
      best = dir;
      bestCount = count;
    }
  }
  return best;
}

export function resolutionOf(project) {
  const match = /watchface_(\d{3,4})x(\d{3,4})/.exec(project.resolutionDir || "");
  return match ? Number(match[1]) : 466;
}

function buildConfigDoc(path, text) {
  return {
    path,
    text,
    parsed: parseCorosWatchfaceConfig(text),
    keys: configKeysInText(text),
    touched: new Map(),
  };
}

/**
 * 建工程。
 * @param {{entries?:Array<{path:string,data:Uint8Array|string}>, design:object, manifest?:object, name?:string}} input
 */
export function createProject(input = {}) {
  const entries = (input.entries ?? []).map(normalizeEntry);
  if (!input.design || typeof input.design !== "object") throw new Error("project.design: 完整模式必须有 design（新建请传 starterDesign().design）");
  const configs = new Map();
  for (const entry of entries) {
    if (!ANY_CONFIG_PATH_RE.test(entry.path)) continue;
    if (!/\.txt$/i.test(entry.path)) continue;
    const text = decodeUtf8(entry.data);
    configs.set(entry.path, buildConfigDoc(entry.path, text));
  }
  const resolutionDir = resolutionDirectoryOf(entries);
  const project = {
    name: String(input.name ?? input.manifest?.name ?? "我的表盘"),
    entries,
    originalFingerprint: fingerprintMany(entries.map((entry) => entry.data)),
    design: input.design,
    manifest: input.manifest ?? null,
    resolutionDir,
    configs,
    designDirty: false,
    configDirty: false,
  };
  return project;
}

/** 新建（无模板包）：只有 design，导出走编译链。 */
export function createBlankProject({ design, name, manifest } = {}) {
  return createProject({ entries: [], design, manifest, name });
}

export function configPaths(project) {
  return [...project.configs.keys()].sort();
}

export function aodConfigPath(project) {
  return configPaths(project).find((path) => /AODconfig\.txt$/i.test(path)) ?? null;
}

export function mainConfigPath(project) {
  return configPaths(project).find((path) => !/AODconfig\.txt$/i.test(path)) ?? null;
}

export function configDoc(project, path) {
  const doc = project.configs.get(path);
  if (!doc) throw new Error(`project.config: 包里没有 ${path}`);
  return doc;
}

export function getConfig(project, path, key) {
  const doc = project.configs.get(path);
  if (!doc) return undefined;
  if (doc.touched.has(key)) return doc.touched.get(key);
  return doc.parsed[key];
}

/** 跨所有 config 找键（AI/自动化/搜索用；返回第一个命中）。 */
export function findConfigKey(project, key) {
  for (const path of configPaths(project)) {
    const value = getConfig(project, path, key);
    if (value !== undefined && value !== null) return { path, key, value };
  }
  return null;
}

/**
 * 写一个键。value === null ⇒ 删这一行（C-LINK DELETE 语义）。
 * 只标 touched，不改 doc.text；真正落文本在 renderConfigText，这样撤销只要恢复 touched。
 */
export function setConfig(project, path, key, value) {
  const doc = configDoc(project, path);
  const before = getConfig(project, path, key);
  const next = value === null ? null : String(value);
  if (before === next) return false;
  doc.touched.set(key, next);
  project.configDirty = true;
  return true;
}

export function configEditsOf(project, path) {
  const doc = project.configs.get(path);
  return doc ? doc.touched : new Map();
}

export function renderConfigText(project, path) {
  const doc = configDoc(project, path);
  return applyConfigEdits(doc.text, doc.touched);
}

/** 逐字节导出：没改 config 的条目原样返回（对象同一引用），改过的只换那一个。 */
export function exportEntries(project) {
  if (!project.configDirty) return project.entries.map((entry) => entry);
  return project.entries.map((entry) => {
    const doc = project.configs.get(entry.path);
    if (!doc || !doc.touched.size) return entry;
    return { path: entry.path, data: encodeUtf8(renderConfigText(project, entry.path)) };
  });
}

/** 「导入→不改→导出」的判据：原包还在就有原始字节；一旦改过就返回 null（上层负责重打包）。 */
export function exportOriginalBytes(project, originalBytes) {
  if (project.designDirty || project.configDirty) return null;
  return originalBytes ?? null;
}

export function isDirty(project) {
  return Boolean(project.designDirty || project.configDirty);
}

/** 所有键的当前值（面板渲染 / 覆盖判据 / 自动化用）。 */
export function configRows(project) {
  const rows = [];
  for (const path of configPaths(project)) {
    const doc = project.configs.get(path);
    for (const key of doc.keys) rows.push({ path, key, value: getConfig(project, path, key), shape: "--" });
  }
  return rows;
}

/** 撤销用快照（design 深拷贝 + touched 表）。 */
export function snapshotProject(project) {
  return {
    design: structuredClone(project.design),
    configs: [...project.configs.values()].map((doc) => ({ path: doc.path, touched: [...doc.touched.entries()] })),
    designDirty: project.designDirty,
    configDirty: project.configDirty,
  };
}

export function restoreProject(project, snapshot) {
  project.design = structuredClone(snapshot.design);
  for (const saved of snapshot.configs) {
    const doc = project.configs.get(saved.path);
    if (!doc) continue;
    doc.touched = new Map(saved.touched);
  }
  project.designDirty = snapshot.designDirty;
  project.configDirty = snapshot.configDirty;
}
