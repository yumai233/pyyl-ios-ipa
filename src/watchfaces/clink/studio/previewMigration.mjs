/* ============================================================
   studio/previewMigration — 切预览前的用户数据迁移（P30）
   ------------------------------------------------------------
   规则（顺序不能反）：
     1. **先备份**：把原始草稿存储文本逐字节留一份（`backup.text`），再动数据；
     2. 迁移是**幂等**的：已经是新版本就原样返回（`changed:false`）；
     3. 认不出的版本 / 坏 JSON **不碰原文**，返回 `ok:false` + 原因（数据宁可不动）；
     4. 旧设计模型（components[].box 母版坐标）原样保留 —— engine 读的就是这套坐标，
        所以迁移只补字段（`previewEngine` 版本戳 + `master`），**不重排、不缩放**。
   ============================================================ */

export const DRAFT_STORE_VERSION = 2;
export const PREVIEW_ENGINE_STAMP = "clink-engine";

/** 草稿存储的最小形状（与编辑器 `fe.drafts.v2` 兼容：version + drafts 数组）。 */
export function parseDraftStore(raw) {
  if (typeof raw !== "string" || !raw.trim()) return { ok: false, reason: "空存储" };
  let parsed = null;
  try { parsed = JSON.parse(raw); } catch { return { ok: false, reason: "不是合法 JSON" }; }
  if (!parsed || typeof parsed !== "object") return { ok: false, reason: "顶层不是对象" };
  if (!Array.isArray(parsed.drafts)) return { ok: false, reason: "缺少 drafts 数组" };
  return { ok: true, state: parsed };
}

/**
 * 迁移一份草稿存储。**不改入参**。
 * @param {string} raw 原始 localStorage 文本
 * @returns {{ok:boolean, changed:boolean, fromVersion:number|null, toVersion:number,
 *            backup:{text:string}|null, text:string|null, state:object|null, warnings:string[], reason?:string}}
 */
export function migrateDraftStore(raw) {
  const base = { ok: false, changed: false, fromVersion: null, toVersion: DRAFT_STORE_VERSION, backup: null, text: null, state: null, warnings: [] };
  const parsed = parseDraftStore(raw);
  if (!parsed.ok) return { ...base, reason: parsed.reason };
  const state = parsed.state;
  const from = Number.isFinite(Number(state.version)) ? Number(state.version) : 1;
  if (from > DRAFT_STORE_VERSION) return { ...base, fromVersion: from, reason: `版本 ${from} 比本机支持的 ${DRAFT_STORE_VERSION} 新，拒绝降级迁移` };
  /* 先备份：无论是否真的改，都留一份原文。 */
  const backup = { text: raw };
  if (from === DRAFT_STORE_VERSION && state.previewEngine === PREVIEW_ENGINE_STAMP) {
    return { ...base, ok: true, changed: false, fromVersion: from, backup, text: raw, state };
  }
  const warnings = [];
  const drafts = state.drafts.map((draft, index) => {
    if (!draft || typeof draft !== "object") { warnings.push(`drafts[${index}] 不是对象，原样保留`); return draft; }
    const design = draft.design && typeof draft.design === "object" ? draft.design : null;
    if (!design) return { ...draft, previewEngine: PREVIEW_ENGINE_STAMP };
    const components = Array.isArray(design.components) ? design.components : [];
    const bad = components.filter((c) => !c || !c.box || !Number.isFinite(Number(c.box.x)) || !Number.isFinite(Number(c.box.w)));
    if (bad.length) warnings.push(`drafts[${index}] 有 ${bad.length} 个图层缺少 box，原样保留（不猜坐标）`);
    return {
      ...draft,
      design: {
        ...design,
        master: design.master || { width: 800, height: 800 },
        components,
      },
      previewEngine: PREVIEW_ENGINE_STAMP,
    };
  });
  const migrated = { ...state, version: DRAFT_STORE_VERSION, previewEngine: PREVIEW_ENGINE_STAMP, drafts };
  return {
    ok: true,
    changed: true,
    fromVersion: from,
    toVersion: DRAFT_STORE_VERSION,
    backup,
    text: JSON.stringify(migrated),
    state: migrated,
    warnings,
  };
}

/** 回滚：拿 `migrateDraftStore().backup.text` 原样写回。 */
export function restoreDraftStore(backup) {
  const text = backup?.text;
  if (typeof text !== "string") throw new Error("备份缺少文本，无法回滚");
  return text;
}
