/* ============================================================
   FX-1345 · 从表盘移除的部件：快照 / 放回（纯函数）
   ------------------------------------------------------------
   设计稿 `design.removedLayers` 同时承载两种条目：
     · 字符串：配置图标删除留痕（`configAsset:config:…`，FX-1343/1344 的编译契约）；
     · 对象 ：被删组件的**完整快照**（本单），用于「已移除的部件 / 放回」。

   为什么快照放设计稿：撤销栈只活当前会话；关掉页面后「删掉的模板部件」必须还能找回，
   而上游 CorosLink 的 `removedLayerIds` 只记 id、重建要回读模板 —— 本仓没有那条外部读取，
   所以这里存够重建所需的最小完整字段（不引用外部模板，不伪造来源）。

   ⚠ 发布产物：组件快照不进 design.json；只保留配置图标删除的字符串（编译需要）。
   ⚠ 纯函数：不碰 DOM / 时间（`removedAt` 由调用方传入）。
   ============================================================ */

export const REMOVED_COMPONENT_KEYS = Object.freeze([
  "id", "type", "name", "box", "style", "binding", "rotation", "opacity", "z",
  "visible", "locked", "layerClass", "sourceLayerId", "removedAt", "source",
]);

const ID_RE = /^[A-Za-z0-9._-]{1,80}$/;
const isObj = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const finite = (value) => typeof value === "number" && Number.isFinite(value);
const clone = (value) => JSON.parse(JSON.stringify(value));

function copyBox(box) {
  if (!isObj(box)) return null;
  const out = {};
  for (const axis of ["x", "y", "w", "h"]) {
    const value = Number(box[axis]);
    if (!finite(value)) return null;
    out[axis] = value;
  }
  return out;
}

/** 只接受本仓设计稿真有的字段；未知字段丢弃（不把外部模板/临时状态带进来）。 */
export function normalizeRemovedComponentSnapshot(raw) {
  if (!isObj(raw)) return null;
  const id = String(raw.id || "");
  const type = String(raw.type || "");
  if (!ID_RE.test(id) || !type) return null;
  const box = copyBox(raw.box);
  if (!box) return null;
  const out = {
    id, type, box,
    name: String(raw.name || ""),
    style: isObj(raw.style) ? clone(raw.style) : {},
    binding: isObj(raw.binding) ? clone(raw.binding) : {},
    rotation: finite(Number(raw.rotation)) ? Number(raw.rotation) : 0,
    opacity: finite(Number(raw.opacity)) ? Math.max(0, Math.min(1, Number(raw.opacity))) : 1,
    z: finite(Number(raw.z)) ? Math.round(Number(raw.z)) : 0,
    visible: raw.visible !== false,
    locked: raw.locked === true,
    source: "local",
  };
  if (typeof raw.layerClass === "string" && raw.layerClass) out.layerClass = raw.layerClass;
  if (typeof raw.sourceLayerId === "string" && raw.sourceLayerId) out.sourceLayerId = raw.sourceLayerId;
  if (typeof raw.removedAt === "string" && raw.removedAt) out.removedAt = raw.removedAt;
  return out;
}

/** 从组件对象生成快照（不改入参）。 */
export function componentSnapshotOf(component, { removedAt = "" } = {}) {
  if (!isObj(component)) return null;
  return normalizeRemovedComponentSnapshot({
    ...clone(component),
    source: "local",
    removedAt,
  });
}

/**
 * 规范化 removedLayers（混合数组）：保留配置图标字符串 + 组件快照对象；
 * 同 id 去重（后写的覆盖先写的），顺序按首次出现。
 */
export function normalizeRemovedLayers(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const value of raw) {
    if (typeof value === "string") {
      const id = value.trim();
      if (!id.startsWith("configAsset:") || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
      continue;
    }
    const snapshot = normalizeRemovedComponentSnapshot(value);
    if (!snapshot || seen.has(snapshot.id)) continue;
    seen.add(snapshot.id);
    out.push(snapshot);
  }
  return out;
}

export function removedComponentSnapshots(design) {
  return (Array.isArray(design?.removedLayers) ? design.removedLayers : [])
    .filter((item) => isObj(item));
}

export function findRemovedComponent(design, id) {
  const key = String(id || "");
  return removedComponentSnapshots(design).find((item) => item.id === key) || null;
}

/** 放回后的层序：按 z 插回（同 z 放在同 z 组末尾）；返回插入下标。 */
export function removedInsertIndex(components, snapshot) {
  const list = Array.isArray(components) ? components : [];
  const z = finite(Number(snapshot?.z)) ? Number(snapshot.z) : 0;
  let index = 0;
  for (let i = 0; i < list.length; i += 1) {
    const itemZ = finite(Number(list[i]?.z)) ? Number(list[i].z) : 0;
    if (itemZ <= z) index = i + 1;
  }
  return index;
}

/** 组件 id 是否已被占用（冲突时 UI/内核改用新 id）。 */
export function removedIdConflict(design, snapshot) {
  const id = String(snapshot?.id || "");
  return (Array.isArray(design?.components) ? design.components : []).some((component) => component?.id === id);
}

/**
 * 放回命令（纯函数）：一次 `run()` 内两条命令 = 一条撤销。
 * @returns {{ok:boolean, reason?:string, commands?:Array, component?:object, newId?:boolean}}
 */
export function restoreRemovedComponentPlan(design, snapshotId, { newId = "" } = {}) {
  const snapshot = findRemovedComponent(design, snapshotId);
  if (!snapshot) return { ok: false, reason: "这份稿子里没有这个已移除部件" };
  const conflict = removedIdConflict(design, snapshot);
  const id = conflict ? String(newId || "") : snapshot.id;
  if (!ID_RE.test(id)) return { ok: false, reason: "放回需要一个合法的新 id", conflict };
  const component = {
    id,
    type: snapshot.type,
    name: snapshot.name || snapshot.type,
    box: { ...snapshot.box },
    style: clone(snapshot.style || {}),
    binding: clone(snapshot.binding || {}),
    rotation: Number(snapshot.rotation) || 0,
    opacity: Number.isFinite(Number(snapshot.opacity)) ? Number(snapshot.opacity) : 1,
    z: Number(snapshot.z) || 0,
    visible: snapshot.visible !== false,
    locked: snapshot.locked === true,
  };
  if (snapshot.layerClass) component.layerClass = snapshot.layerClass;
  if (snapshot.sourceLayerId) component.sourceLayerId = snapshot.sourceLayerId;
  const components = Array.isArray(design.components) ? design.components.slice() : [];
  components.splice(removedInsertIndex(components, snapshot), 0, component);
  const removedLayers = (Array.isArray(design.removedLayers) ? design.removedLayers : [])
    .filter((item) => !(isObj(item) && item.id === snapshot.id));
  return {
    ok: true,
    conflict,
    component,
    commands: [
      { op: "set", path: "/design/components", value: components },
      { op: "set", path: "/design/removedLayers", value: removedLayers },
    ],
  };
}

/** 发布用：只留配置图标字符串；组件快照不进包。 */
export function publishRemovedLayers(design) {
  return (Array.isArray(design?.removedLayers) ? design.removedLayers : [])
    .filter((item) => typeof item === "string" && item.startsWith("configAsset:"));
}

/** 面板用的简短时间（本地时区；没有 removedAt 就说不知道）。 */
export function removedAtLabel(value) {
  const text = String(value || "");
  if (!text) return "移除时间未知";
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return "移除时间未知";
  return date.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}
