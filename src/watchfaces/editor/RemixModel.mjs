/* ============================================================
   RemixModel — CLINK-G15：Remix 血统模型（只做模型/命令，不做 UI）
   ------------------------------------------------------------
   design 新增四个字段（全部可选；旧稿缺省 = 行为不变）：
     origin        "made" | "remix" | "import" | "gallery"
     remixOf       { faceKey, sourceSha, name } | null
     replacedParts [{ originalId, newId }]
     sourceSha     string

   旧稿迁移（只读推导，不改旧字段）：
     · 没有 origin ⇒ "made"
     · 有 design.importMeta ⇒ "import"（importMeta 原样保留）
     · 有 remixOf ⇒ "remix"
   显式 origin 永远优先；四个值以外一律视为缺失，按上面规则推导。

   命令：
     · cloneAsRemix(source, sourceKey, options) → { manifest, design }
       新草稿：原样深拷贝 source，origin="remix"，remixOf 记来源，replacedParts=[]。
     · add_part_with_replacement（内核命令，见 DesignKernelCommands）：
       加新部件 + 隐藏原部件 + 在 design.replacedParts 记 { originalId, newId }。
   ============================================================ */
import { draftManifest } from "./DraftManifest.mjs";

export const REMIX_ORIGINS = ["made", "remix", "import", "gallery"];
const ORIGIN_SET = new Set(REMIX_ORIGINS);
const ID_RE = /^[A-Za-z0-9._-]{1,80}$/;

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function clone(value) {
  try {
    return structuredClone(value);
  } catch {
    return JSON.parse(JSON.stringify(value));
  }
}

function text(value, max = 160) {
  return String(value == null ? "" : value).trim().slice(0, max);
}

/** 显式 origin 是否合法；非法/缺失返回空串（调用方再按旧稿规则推导）。 */
export function normalizeOrigin(value) {
  const origin = String(value || "").trim();
  return ORIGIN_SET.has(origin) ? origin : "";
}

/** 旧稿读取口径：显式 origin 优先，其次 importMeta，再 remixOf，最后 made。 */
export function designOriginOf(design) {
  const explicit = normalizeOrigin(design?.origin);
  if (explicit) return explicit;
  if (isObject(design?.importMeta)) return "import";
  if (isObject(design?.remixOf)) return "remix";
  return "made";
}

/** remixOf 只收 { faceKey, sourceSha, name }；空 faceKey = null。 */
export function normalizeRemixOf(value) {
  if (!isObject(value)) return null;
  const faceKey = text(value.faceKey, 160);
  if (!faceKey) return null;
  return {
    faceKey,
    sourceSha: text(value.sourceSha, 128),
    name: text(value.name, 120),
  };
}

/** replacedParts 只收 { originalId, newId }；同一 originalId 只留最后一条。 */
export function normalizeReplacedParts(value) {
  const list = Array.isArray(value) ? value : [];
  const byOriginal = new Map();
  for (const item of list) {
    if (!isObject(item)) continue;
    const originalId = text(item.originalId, 80);
    const newId = text(item.newId, 80);
    if (!ID_RE.test(originalId) || !ID_RE.test(newId) || originalId === newId) continue;
    byOriginal.set(originalId, { originalId, newId });
  }
  return [...byOriginal.values()];
}

/** 旧稿读回：补齐四个字段；已经完整时**原样返回同一对象**。 */
export function migrateRemixFields(design) {
  if (!isObject(design)) return design;
  const origin = designOriginOf(design);
  const remixOf = design.remixOf === undefined
    ? (origin === "remix" ? normalizeRemixOf(design.remixOf) : null)
    : normalizeRemixOf(design.remixOf);
  const replacedParts = normalizeReplacedParts(design.replacedParts);
  const sourceSha = text(design.sourceSha, 128)
    || text(design.importMeta?.sourceArchiveSha, 128);
  const same = design.origin === origin
    && Object.prototype.hasOwnProperty.call(design, "remixOf")
    && Object.prototype.hasOwnProperty.call(design, "replacedParts")
    && Object.prototype.hasOwnProperty.call(design, "sourceSha")
    && JSON.stringify(design.remixOf ?? null) === JSON.stringify(remixOf)
    && JSON.stringify(design.replacedParts ?? []) === JSON.stringify(replacedParts)
    && String(design.sourceSha ?? "") === sourceSha;
  if (same) return design;
  return { ...design, origin, remixOf, replacedParts, sourceSha };
}

function sourcePartsOf(source) {
  const pkg = isObject(source) && isObject(source.design)
    ? source
    : { manifest: null, design: source };
  return { manifest: isObject(pkg.manifest) ? pkg.manifest : null, design: pkg.design };
}

/**
 * 从一份表盘/设计稿生成新的 Remix 草稿（纯函数；不改 source）。
 * @param {object|{manifest:object,design:object}} source 设计稿或设计包
 * @param {string} sourceKey 来源 faceKey（必填）
 * @param {{id?:string,name?:string,now?:string|Date,sourceSha?:string}} [options]
 * @returns {{manifest:object, design:object}}
 */
export function cloneAsRemix(source, sourceKey, options = {}) {
  const { manifest: sourceManifest, design: sourceDesign } = sourcePartsOf(source);
  if (!isObject(sourceDesign)) throw new TypeError("cloneAsRemix 需要一份 design 对象");
  const faceKey = text(sourceKey, 160);
  if (!faceKey) throw new TypeError("cloneAsRemix 需要 sourceKey（来源 faceKey）");

  const sourceName = text(sourceManifest?.name || options.name, 120);
  const sourceSha = text(
    options.sourceSha || sourceDesign.sourceSha || sourceDesign.importMeta?.sourceArchiveSha,
    128,
  );
  const design = clone(sourceDesign);
  design.origin = "remix";
  design.remixOf = { faceKey, sourceSha, name: sourceName || faceKey };
  design.replacedParts = [];
  design.sourceSha = sourceSha;

  const now = options.now instanceof Date
    ? options.now.toISOString()
    : text(options.now, 40) || new Date().toISOString();
  const manifest = draftManifest({
    id: options.id || "",
    name: sourceName || "我的表盘",
    model: sourceManifest?.model || null,
    createdAt: now,
    updatedAt: now,
    srcTemplateId: sourceManifest?.srcTemplateId || null,
    stats: { componentCount: Array.isArray(design.components) ? design.components.length : 0, assetCount: 0 },
  });
  return { manifest, design };
}

/* 与命令名一致的别名，避免调用方各自记两套拼写。 */
export const clone_as_remix = cloneAsRemix;
