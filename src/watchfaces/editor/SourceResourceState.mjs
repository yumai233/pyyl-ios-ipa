/**
 * SourceResourceState —— 17B 源包快照 / 资源投影 / 设计模型脏跟踪的唯一判定口径。
 *
 * 目的：区分「用户直接打开原始表盘 / 保存未修改 / 只改一个字段 / 主动重编译 / 跨型号转换」。
 * 原则：
 *   · 未修改资源保持源包字节（C-LINK 原始路径就是 passthrough）；
 *   · 缺少编辑器字段 ≠ 用户删除（未建模键一律 passthrough）；
 *   · 资源加载失败 / 未建模 / 仅透传 / 明确清除 必须显式分态；
 *   · 内置字模（固件自带 01/02/03/01A… 与 english_week 等语言字库）不要求包内目录。
 */
import crypto from "node:crypto";

/** 固件内置数字字模号：01 / 02 / 03 / 0 / 01A / 01a。 */
export const BUILTIN_NUMERIC_FONT = /^\d{1,2}[A-Za-z]?$/;
/** 固件内置语言星期/月份字库名：english_week / chinese_week / aod_english_week / de_week … */
export const BUILTIN_LOCALE_FONT = /^(?:aod_)?[A-Za-z0-9]+_(?:week|month)$/i;

export function normalizeFontRef(value) {
  return String(value || "").trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+|\/+$/g, "");
}

/**
 * 这个 `*_font=` 值是否合法使用固件内置字模（无需包内目录）。
 * 全部依据：参考编译器 compiler.ts 对缺失目录只记 warning/pointer 0，真实官方最小包
 * （r17-333 / r17-450 / r17-152 等）config 只有 01/02/03/english_week/chinese_week，
 * 包内没有任何字模目录，固件仍按内置字模绘制。
 */
export function isBuiltinFontRef(value) {
  const ref = normalizeFontRef(value);
  if (!ref) return true;
  if (ref.includes("/")) return false;
  /* 官方包 AOD 周/月字库的固件占位写法：`aod_`（前缀本身，不带目录）。 */
  if (/^aod_$/i.test(ref)) return true;
  return BUILTIN_NUMERIC_FONT.test(ref) || BUILTIN_LOCALE_FONT.test(ref);
}

/** 从 config 文本里收集所有 `*_font=` 引用（按出现顺序去重）。 */
export function collectFontRefs(text) {
  const refs = [];
  const seen = new Set();
  for (const m of String(text || "").matchAll(/^[ \t]*\[([^\]]+_font)\][ \t]*=[ \t]*([^\r\n]*)$/gm)) {
    const key = m[1].trim();
    const value = normalizeFontRef(m[2]);
    if (!value) continue;
    const k = `${key}\u0000${value}`;
    if (seen.has(k)) continue;
    seen.add(k);
    refs.push({ key, value });
  }
  return refs;
}

/** 输出条目里是否存在该字模目录的帧（至少 1 帧 PNG）。 */
export function hasFontDirectoryFrames(entryNames, layoutName, ref) {
  const dir = normalizeFontRef(ref);
  if (!dir) return false;
  const prefix = `${layoutName}/${dir}/`;
  for (const name of entryNames) {
    if (typeof name !== "string" || !name.startsWith(prefix)) continue;
    const rest = name.slice(prefix.length);
    if (!rest || rest.includes("/")) continue;
    if (/\.png$/i.test(rest)) return true;
  }
  return false;
}

/**
 * 校验 config 文本里**真实缺失的外置字模目录**。
 * 返回第一个缺失目录的相对路径（`layout/dir`）或空串。
 * 内置字模号 / 内置语言字库直接放行；只有写死了包内/自定义目录却查无帧的才算真缺失。
 */
export function findMissingExternalFont(text, layoutName, entryNames) {
  for (const { value } of collectFontRefs(text)) {
    if (isBuiltinFontRef(value)) continue;
    /* 带扩展名的具体文件不是目录型字模（由其它资源校验负责）。 */
    if (/\.[A-Za-z0-9]+$/.test(value)) continue;
    if (!hasFontDirectoryFrames(entryNames, layoutName, value)) return `${layoutName}/${value}`;
  }
  return "";
}

/* ---------------- 投影基线 / 脏跟踪 ---------------- */

function sha256(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

/** 稳定序列化（对象键排序），用于设计模型指纹。 */
export function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
}

/** 设计模型指纹：忽略 sourceProjection 自身（否则写入基线会改变自身哈希）。 */
export function modelFingerprint(design) {
  /* 以 JSON 序列化后的形态为准（与 design.json 落盘再读回完全一致：丢 undefined、统一数字）。 */
  let copy;
  try { copy = JSON.parse(JSON.stringify(design || {})); }
  catch { copy = { ...(design || {}) }; }
  if (copy.importMeta && typeof copy.importMeta === "object") {
    const meta = { ...copy.importMeta };
    delete meta.sourceProjection;
    copy.importMeta = meta;
  }
  return sha256(stableStringify(copy));
}

function framesFingerprint(frames) {
  const h = crypto.createHash("sha256");
  for (const frame of frames || []) {
    h.update(String(frame?.name || ""));
    h.update("\u0000");
    h.update(Buffer.from(frame?.bytes || []));
    h.update("\u0000");
  }
  return h.digest("hex");
}

/** 设计模型的区块指纹：用于把「只改了一个字段」与「组件/AOD 被改」区分开。 */
export function sectionFingerprints(design) {
  const d = design || {};
  const fp = (value) => sha256(stableStringify(value === undefined ? null : value));
  return {
    components: fp(d.components ?? null),
    aod: fp(d.modeOverrides?.aod ?? null),
    background: fp(d.background ?? null),
    foreground: fp({ foreground: d.foreground ?? null, aodForeground: d.modeOverrides?.aod?.foreground ?? null }),
    animation: fp(d.animation ?? null),
    configAssets: fp(d.configAssets ?? null),
    removedLayers: fp(d.removedLayers ?? null),
    watchThemeColor: fp(d.watchThemeColor ?? null),
  };
}

/**
 * 在导入时生成投影基线：设计模型 + 资产 + 预览 + 字模 + 源包快照。
 * 全部是内容哈希，不保存源包大字节。
 */
export function buildProjectionBaseline({ design, sourceBytes, previewPng, assets = [], fonts = [] }) {
  const assetHashes = {};
  for (const a of assets) if (a?.id) assetHashes[String(a.id)] = sha256(Buffer.from(a.bytes || []));
  const fontHashes = {};
  for (const f of fonts) if (f?.id) fontHashes[String(f.id)] = framesFingerprint(f.frames);
  return {
    version: 1,
    model: modelFingerprint(design),
    sections: sectionFingerprints(design),
    preview: previewPng ? sha256(Buffer.from(previewPng)) : "",
    assets: assetHashes,
    fonts: fontHashes,
    source: {
      sha256: sourceBytes?.length ? sha256(Buffer.from(sourceBytes)) : "",
      bytes: sourceBytes?.length || 0,
    },
  };
}

/**
 * 编译时对照投影基线，区分：
 *   pristine        未修改（模型 / 资产 / 预览 / 字模全部一致）
 *   modelChanged    设计模型被改（至少一个字段/组件）
 *   assetsChanged   资源字节被改（例如背景图）
 *   assetsRemoved   资产被移除（明确的用户清除；旧包缺字段不算删除）
 *   previewChanged  预览图被改
 *   fontsChanged    字模被改
 *   unmeasured      没有基线（旧设计包）→ 只能按调用方 verbatimConfig 走旧路径
 */
export function diffProjection({ design, baseline, previewPng, assets, fonts }) {
  if (!baseline || typeof baseline !== "object" || !baseline.model) {
    return { available: false, pristine: false, state: "unmeasured", modelChanged: false, assetsChanged: [], assetsRemoved: [], assetsAdded: [], previewChanged: false, fontsChanged: [] };
  }
  const modelChanged = modelFingerprint(design) !== baseline.model;
  const curAssets = assets instanceof Map ? assets : new Map();
  const curFonts = fonts instanceof Map ? fonts : new Map();
  const assetHashes = {};
  for (const [id, a] of curAssets) assetHashes[String(id)] = sha256(Buffer.from(a?.bytes || []));
  const fontHashes = {};
  for (const [id, frames] of curFonts) {
    const norm = frames instanceof Map ? [...frames.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, bytes]) => ({ name, bytes })) : frames;
    fontHashes[String(id)] = framesFingerprint(norm);
  }
  const baseAssets = baseline.assets || {};
  const baseFonts = baseline.fonts || {};
  const assetsChanged = [];
  const assetsRemoved = [];
  for (const [id, hash] of Object.entries(baseAssets)) {
    if (!(id in assetHashes)) assetsRemoved.push(id);
    else if (assetHashes[id] !== hash) assetsChanged.push(id);
  }
  const assetsAdded = Object.keys(assetHashes).filter((id) => !(id in baseAssets));
  const fontsChanged = [];
  for (const [id, hash] of Object.entries(baseFonts)) {
    if (!(id in fontHashes) || fontHashes[id] !== hash) fontsChanged.push(id);
  }
  const previewChanged = Boolean(baseline.preview) && (previewPng ? sha256(Buffer.from(previewPng)) !== baseline.preview : true);
  const curSections = sectionFingerprints(design);
  const baseSections = baseline.sections || {};
  const sectionsChanged = Object.keys(curSections).filter((k) => baseSections[k] !== undefined && baseSections[k] !== curSections[k]);
  const pristine = !modelChanged && !assetsChanged.length && !assetsRemoved.length && !assetsAdded.length && !previewChanged && !fontsChanged.length;
  const state = pristine ? "unmodified"
    : assetsRemoved.length ? "explicitly_cleared"
    : modelChanged ? "explicitly_modified"
    : (assetsChanged.length || previewChanged || fontsChanged.length) ? "explicitly_modified"
    : "unmeasured";
  return { available: true, pristine, state, modelChanged, sectionsChanged, assetsChanged, assetsRemoved, assetsAdded, previewChanged, fontsChanged };
}

/** 面向报告/测试的资源分态表（每个源包资源类别显式标注）。 */
export function resourceStateSummary({ sourceHadAod, projection }) {
  return {
    config: "passthrough_unmodified",
    aod: sourceHadAod ? "passthrough_unmodified" : "absent_in_source",
    fonts: "passthrough_unmodified",
    images: "passthrough_unmodified",
    preview: "passthrough_unmodified",
    projection: projection?.state || "unmeasured",
  };
}