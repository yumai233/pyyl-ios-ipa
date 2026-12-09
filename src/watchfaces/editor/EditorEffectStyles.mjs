/* ============================================================
   FX-1348 · 描边 / 阴影 / 内阴影样式库（纯模块）
   ------------------------------------------------------------
   目的：把一套 `strokes[]` + `effects[]`（outer + inner）存成本机样式，
   换到另一个组件时复制同一份 IR；「脱离」只清来源标记，保留当前像素值。

   数据只在 localStorage（key `fe.effectStyles.v1`）：
     { version: 1, styles: [{ id, name, strokeStack, shadowStack, innerStack, updatedAt }] }
   **不上传、不云同步、不新增发布键**；发布仍烘焙现有 IR。
   坏数据 / 没有 localStorage ⇒ 空库 + 明确错误，渲染主流程不受影响。
   ============================================================ */
import { normalizeShadowStack, normalizeStrokeStack } from "./DesignRenderEffects.mjs";

export const EFFECT_STYLE_STORAGE_KEY = "fe.effectStyles.v1";
export const EFFECT_STYLE_MAX = 200;
export const EFFECT_STYLE_NAME_MAX = 40;

const ID_RE = /^[A-Za-z0-9._-]{1,80}$/;
const isObj = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const clone = (value) => JSON.parse(JSON.stringify(value));
const nameOf = (value) => String(value || "").trim().slice(0, EFFECT_STYLE_NAME_MAX);

function outerStack(raw) {
  return normalizeShadowStack({ effects: (Array.isArray(raw) ? raw : []).map((item) => ({ ...item, type: "outer" })) });
}

function innerStack(raw) {
  return normalizeShadowStack({ effects: (Array.isArray(raw) ? raw : []).map((item) => ({ ...item, type: "inner" })) });
}

/** 单个样式条目的规范化；坏条目返回 null。 */
export function normalizeEffectStyle(raw) {
  if (!isObj(raw)) return null;
  const id = String(raw.id || "");
  const name = nameOf(raw.name);
  if (!ID_RE.test(id) || !name) return null;
  return {
    id,
    name,
    strokeStack: normalizeStrokeStack({ strokes: Array.isArray(raw.strokeStack) ? raw.strokeStack : [] }),
    shadowStack: outerStack(raw.shadowStack),
    innerStack: innerStack(raw.innerStack),
    updatedAt: typeof raw.updatedAt === "string" && raw.updatedAt ? raw.updatedAt : "",
  };
}

export function normalizeEffectStyleLibrary(raw) {
  const list = Array.isArray(raw) ? raw : (isObj(raw) && Array.isArray(raw.styles) ? raw.styles : []);
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const style = normalizeEffectStyle(item);
    if (!style || seen.has(style.id)) continue;
    seen.add(style.id);
    out.push(style);
    if (out.length >= EFFECT_STYLE_MAX) break;
  }
  return out;
}

/** 从组件 style 生成一条新样式（不写库）。 */
export function effectStyleFromComponent(style, { id, name, now = new Date() } = {}) {
  const base = isObj(style) ? style : {};
  const effects = normalizeShadowStack(base);
  return normalizeEffectStyle({
    id: String(id || ""),
    name,
    strokeStack: normalizeStrokeStack(base),
    shadowStack: effects.filter((item) => item.type !== "inner"),
    innerStack: effects.filter((item) => item.type === "inner"),
    updatedAt: now instanceof Date && !Number.isNaN(now.getTime()) ? now.toISOString() : new Date().toISOString(),
  });
}

export function newEffectStyleId(seed = Date.now()) {
  const text = `${Number(seed) || Date.now()}`.replace(/\D/g, "").slice(-10);
  return `fx_${text || "0"}_${Math.random().toString(36).slice(2, 7)}`;
}

/** 保存一条：同名允许，id 唯一；满 200 条拒绝。 */
export function saveEffectStyle(library, style, now = new Date()) {
  const list = normalizeEffectStyleLibrary(library);
  const item = normalizeEffectStyle({
    ...style,
    id: style?.id || newEffectStyleId(now.getTime()),
    updatedAt: now instanceof Date ? now.toISOString() : new Date().toISOString(),
  });
  if (!item) return { ok: false, error: "样式名为空或 id 不合法", styles: list };
  if (!list.some((entry) => entry.id === item.id) && list.length >= EFFECT_STYLE_MAX) {
    return { ok: false, error: `本机样式库最多 ${EFFECT_STYLE_MAX} 条`, styles: list };
  }
  const next = list.filter((entry) => entry.id !== item.id).concat(item);
  return { ok: true, styles: next, item };
}

export function renameEffectStyle(library, id, name, now = new Date()) {
  const list = normalizeEffectStyleLibrary(library);
  const nextName = nameOf(name);
  if (!nextName) return { ok: false, error: "样式名不能为空", styles: list };
  let found = false;
  const next = list.map((entry) => {
    if (entry.id !== String(id || "")) return entry;
    found = true;
    return { ...entry, name: nextName, updatedAt: now instanceof Date ? now.toISOString() : entry.updatedAt };
  });
  return found ? { ok: true, styles: next } : { ok: false, error: "样式不存在", styles: list };
}

export function deleteEffectStyle(library, id) {
  const list = normalizeEffectStyleLibrary(library);
  const key = String(id || "");
  if (!list.some((entry) => entry.id === key)) return { ok: false, error: "样式不存在", styles: list };
  return { ok: true, styles: list.filter((entry) => entry.id !== key) };
}

export function findEffectStyle(library, id) {
  const key = String(id || "");
  return normalizeEffectStyleLibrary(library).find((entry) => entry.id === key) || null;
}

/**
 * 应用样式的 style patch：复制数组 IR，并清掉旧的单值效果（避免“栈 + legacy”叠两遍）。
 * 不写 effectStyleId 以外的任何新发布键。
 */
export function applyEffectStylePatch(style) {
  const item = normalizeEffectStyle(style);
  if (!item) return null;
  return {
    strokes: clone(item.strokeStack),
    effects: clone([...item.shadowStack, ...item.innerStack]),
    strokeWidth: 0,
    shadowBlur: 0,
    shadowAlpha: 0,
    glow: 0,
    glowAlpha: 0,
    effectStyleId: item.id,
    effectStyleName: item.name,
  };
}

/** 脱离：把当前 IR 复制成组件自己的数组，只清来源标记；像素不变。 */
export function detachEffectStylePatch(style) {
  const base = isObj(style) ? style : {};
  const effects = normalizeShadowStack(base);
  return {
    strokes: normalizeStrokeStack(base),
    effects: effects.map((item) => clone(item)),
    strokeWidth: 0,
    shadowBlur: 0,
    shadowAlpha: 0,
    glow: 0,
    glowAlpha: 0,
    effectStyleId: null,
    effectStyleName: null,
  };
}

/** 当前组件是否标记了来源样式。 */
export function effectStyleSourceOf(style) {
  const id = String(style?.effectStyleId || "");
  return id ? { id, name: String(style?.effectStyleName || "") } : null;
}

/** 本机读写：坏数据 / 无存储一律回退空库 + error，绝不 throw。 */
export function readEffectStyleLibrary(storage = globalThis.localStorage) {
  if (!storage || typeof storage.getItem !== "function") {
    return { ok: false, styles: [], error: "本机存储不可用（样式库为空）" };
  }
  let text = "";
  try { text = String(storage.getItem(EFFECT_STYLE_STORAGE_KEY) || ""); }
  catch (error) { return { ok: false, styles: [], error: `读取本机样式库失败：${error?.message || error}` }; }
  if (!text) return { ok: true, styles: [] };
  try {
    const parsed = JSON.parse(text);
    const styles = normalizeEffectStyleLibrary(parsed);
    if (!Array.isArray(parsed) && !Array.isArray(parsed?.styles)) {
      return { ok: false, styles: [], error: "样式库数据损坏，已按空库处理" };
    }
    return { ok: true, styles };
  } catch (error) {
    return { ok: false, styles: [], error: `样式库数据损坏，已按空库处理（${error?.message || error}）` };
  }
}

export function writeEffectStyleLibrary(styles, storage = globalThis.localStorage) {
  if (!storage || typeof storage.setItem !== "function") {
    return { ok: false, error: "本机存储不可用，样式只在本页有效" };
  }
  try {
    storage.setItem(EFFECT_STYLE_STORAGE_KEY, JSON.stringify({ version: 1, styles: normalizeEffectStyleLibrary(styles) }));
    return { ok: true };
  } catch (error) {
    return { ok: false, error: `样式库没存上：${error?.message || error}` };
  }
}
