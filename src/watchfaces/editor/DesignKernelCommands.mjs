/* ============================================================
   R05 · 命令执行（JSON-Pointer 通用命令 + 语义命令）
   ------------------------------------------------------------
   移植自 CorosLink-0.1.68：
     · `watchfaceAutomationCommands.ts:60-215` —— `decodePointer` / `atPointer` / `setPointer` /
       `unsetPointer` / `assertExactKeys` / `requireString` / `requireInteger`（语义逐条照抄）
     · `watchfaceAutomationCommands.ts:308-491` —— `applySemantic` / `applyPointer`
     · `watchfaceAutomationLayoutCommands.ts:40-160` —— 四个布局命令 + 对齐/分布算法
     · `watchfaceEditorLayout.ts:27-118` —— `unionWatchfaceBounds` / `alignWatchfaceItems` /
       `distributeWatchfaceItems`（**算法照抄**，只是包围盒来源换成 R04 的 `componentBounds`）

   ★本模块只做"改一份已经克隆好的文档"这一件事：
     闸在 `DesignKernelGuards.mjs`，前后双校验与历史栈在 `DesignKernel.mjs`。
     三件事分开放，是为了让每条命令都能被单独调用、单独判红（不用先起一个内核）。

   ★错误一律 `throw`：`applyKernelCommand` 抛 `DesignKernelError{code, path, commandIndex}`，
     由内核在**批次边界**接住并转成 `{ok:false, errors}` —— 工单 §2.2 的"抛错"指的是这条内部契约，
     对外返回值仍是 §2.1 定死的 `{ok, errors?, design}`（见 docs/R05-STATUS.md 偏差 ②）。
   ============================================================ */

import { DESIGN_MASTER } from "./DesignSchema.mjs";
/* FX-1345：删组件时把完整快照写进 design.removedLayers（可放回）。 */
import { componentSnapshotOf, normalizeRemovedLayers } from "./RemovedLayers.mjs";
/* FX-1388：固件固定键只能有一个（与 UI 共用同一份判定）。 */
import { findSingletonConflict, singletonKeyOf } from "./DesignSingleton.mjs";
/* FX-1347：组锁定 / 组隐藏的纯逻辑。 */
import { groupLocked, groupOfComponent } from "./EditorGroups.mjs";
import {
  KERNEL_ALIGNMENTS,
  KERNEL_DANGEROUS_KEYS,
  KERNEL_DISTRIBUTIONS,
  KERNEL_LIMITS,
  KERNEL_PLACEMENT_ANCHORS,
  KERNEL_POINTER_MAX_LENGTH,
  KERNEL_REORDER_PLACEMENTS,
  kernelOp,
} from "./DesignKernelSchema.mjs";
import { boundsFromBox } from "./DesignHitTest.mjs";
import { componentBounds } from "./DesignLayers.mjs";
import { orderComponentsForPaint } from "./DesignRender.mjs";
/* FX-1361：时间层的固件槽位（同槽只能有一个写入者；上层与内核共用这一份）。 */
import { timeConflictText, timeOccupancy, timeOccupancyConflicts } from "./EditorClock.mjs";
/* FX-1273：三类层与组件共用一个操作入口（投影 id → 数组记录）。 */
import { LAYER_CLASSES, LAYER_CLASS_KEYS, layerListOf, projectedComponentId } from "./DesignLayerModel.mjs";
import { normalizeTheme, isThemeColor, themeColorHex, THEME_ROLES } from "./DesignTheme.mjs";
import { normalizeReplacedParts, designOriginOf } from "./RemixModel.mjs";

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

/** 命令层错误。字段名与上游 `WatchfaceAutomationDiagnostic` 对齐，方便 R10 直接展示。 */
export function kernelError(code, message, options = {}) {
  const error = new Error(message);
  error.name = "DesignKernelError";
  error.code = code;
  error.path = options.path ?? null;
  error.commandIndex = Number.isInteger(options.commandIndex) ? options.commandIndex : null;
  return error;
}

function fail(code, message, path = null, commandIndex = null) {
  throw kernelError(code, message, { path, commandIndex });
}

/* ============================================================
   1. 指针工具（RFC 6901）
   ============================================================ */

/**
 * 解析路径。根只允许 `design` / `manifest`（上游是 `/design` + `/projectName`，见 schema 头 偏差 ①）。
 * @param {string} path
 * @param {number|null} [commandIndex]
 * @returns {string[]}
 */
export function decodeKernelPointer(path, commandIndex = null) {
  if (typeof path !== "string" || !path.trim()) fail("pointer.invalid", "path 必须是非空字符串", null, commandIndex);
  if (path === "") fail("pointer.root", "不能对文档根整块操作（根上只有 design / manifest 两个键）", path, commandIndex);
  if (!path.startsWith("/") || path.length > KERNEL_POINTER_MAX_LENGTH) {
    fail("pointer.invalid", `路径必须是 RFC 6901 JSON Pointer（以 / 开头、不超过 ${KERNEL_POINTER_MAX_LENGTH} 字符）`, path, commandIndex);
  }
  const segments = path.slice(1).split("/").map((segment) => {
    if (/~(?:[^01]|$)/.test(segment)) fail("pointer.invalid", "路径里有非法的 JSON Pointer 转义（只认 ~0 / ~1）", path, commandIndex);
    const decoded = segment.replace(/~1/g, "/").replace(/~0/g, "~");
    if (KERNEL_DANGEROUS_KEYS.has(decoded)) fail("pointer.dangerous", `路径段 ${decoded} 不允许出现（原型污染防护）`, path, commandIndex);
    return decoded;
  });
  if (!["design", "manifest"].includes(segments[0])) {
    fail("pointer.scope", "可编辑路径必须以 /design 或 /manifest 开头", path, commandIndex);
  }
  return segments;
}

function atPointer(root, segments, path, commandIndex) {
  let cursor = root;
  for (const segment of segments) {
    if (Array.isArray(cursor)) {
      const offset = Number(segment);
      if (!Number.isSafeInteger(offset) || offset < 0 || offset >= cursor.length) fail("pointer.missing", `路径不存在：${path}`, path, commandIndex);
      cursor = cursor[offset];
    } else if (isObject(cursor) && own(cursor, segment)) {
      cursor = cursor[segment];
    } else {
      fail("pointer.missing", `路径不存在：${path}`, path, commandIndex);
    }
  }
  return cursor;
}

function parentAtPointer(root, segments, path, commandIndex) {
  if (segments.length === 0) fail("pointer.root", "文档根不能被指针命令整体替换", path, commandIndex);
  const key = segments[segments.length - 1];
  const parent = atPointer(root, segments.slice(0, -1), path, commandIndex);
  if (!isObject(parent) && !Array.isArray(parent)) fail("pointer.parent", "路径的父级不是一个对象/数组", path, commandIndex);
  return { parent, key };
}

function arrayIndex(key, length, allowEnd, path, commandIndex) {
  if (!/^(?:0|[1-9]\d*)$/.test(key)) fail("pointer.index", "数组下标必须是规范的十进制非负整数", path, commandIndex);
  const offset = Number(key);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > length || (!allowEnd && offset === length)) {
    fail("pointer.index", "数组下标越界", path, commandIndex);
  }
  return offset;
}

function setPointer(root, segments, value, path, commandIndex) {
  const { parent, key } = parentAtPointer(root, segments, path, commandIndex);
  if (Array.isArray(parent)) parent[arrayIndex(key, parent.length, false, path, commandIndex)] = structuredClone(value);
  else parent[key] = structuredClone(value);
}

function unsetPointer(root, segments, path, commandIndex) {
  const { parent, key } = parentAtPointer(root, segments, path, commandIndex);
  if (Array.isArray(parent)) parent.splice(arrayIndex(key, parent.length, false, path, commandIndex), 1);
  else {
    if (!own(parent, key)) fail("pointer.missing", `路径不存在：${path}`, path, commandIndex);
    delete parent[key];
  }
}

/* ============================================================
   2. 字段校验小工具（与上游同名同义）
   ============================================================ */

function assertExactKeys(command, allowed, commandIndex) {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(command)) {
    if (KERNEL_DANGEROUS_KEYS.has(key) || !allowedSet.has(key)) {
      fail("command.unknown_field", `命令 ${String(command.op)} 不接受字段 ${key}（允许：${allowed.join(", ")}）`, null, commandIndex);
    }
  }
}

/** patch / merge 的值只查**一层**：深层的危险键由批前 `scanKernelLimits` 负责（两处分工见 guards 头）。 */
function assertNoDangerousKeys(value, field, commandIndex) {
  if (!isObject(value)) return;
  for (const key of Object.keys(value)) {
    if (KERNEL_DANGEROUS_KEYS.has(key)) fail("object.dangerous_key", `${field} 里不允许出现 ${key}`, null, commandIndex);
  }
}

function requireString(value, field, commandIndex) {
  if (typeof value !== "string" || !value.trim() || value.length > 512) {
    fail("command.field", `${field} 必须是非空字符串（≤512 字符）`, null, commandIndex);
  }
  return value;
}

function requireObject(value, field, commandIndex) {
  if (!isObject(value)) fail("command.field", `${field} 必须是对象`, null, commandIndex);
  return value;
}

function requireInteger(value, field, commandIndex) {
  if (!Number.isSafeInteger(value) || Number(value) < 0) fail("command.field", `${field} 必须是非负整数`, null, commandIndex);
  return Number(value);
}

function requireFinite(value, field, commandIndex) {
  if (typeof value !== "number" || !Number.isFinite(value)) fail("command.field", `${field} 必须是有限数字`, null, commandIndex);
  return value;
}

/* ============================================================
   3. 组件访问与锁
   ============================================================ */

function componentList(design) {
  if (!Array.isArray(design?.components)) fail("design.components", "design.components 不是数组，命令无法执行", null, null);
  return design.components;
}

export function findComponent(design, id) {
  const components = Array.isArray(design?.components) ? design.components : [];
  return components.find((component) => component?.id === id) ?? null;
}

function requireComponent(design, id, commandIndex) {
  const component = findComponent(design, id);
  if (!component) fail("layer.missing", `图层 ${id} 不存在`, null, commandIndex);
  return component;
}

function requireUnlocked(design, ids, commandIndex) {
  for (const id of ids) {
    const component = findComponent(design, id);
    if (component?.locked === true) fail("layer.locked", `图层 ${id} 已锁定，先解锁再改`, null, commandIndex);
    const layered = findLayerTarget(design, id);
    if (layered?.item?.locked === true) fail("layer.locked", `图层 ${id} 已锁定，先解锁再改`, null, commandIndex);
    /* FX-1347：组锁定 = 整组只读（命中仍可选中查看，但所有写命令都拒绝）。 */
    const group = groupOfComponent(design, id) || (layered?.item?.id ? groupOfComponent(design, String(layered.item.id)) : null);
    if (groupLocked(group)) fail("group.locked", `组「${group.name || group.id}」已锁定，先在图层组行解锁`, null, commandIndex);
  }
}

/* ---------------- FX-1273：三类层的统一入口 ---------------- */

/**
 * 按 id 找三类层（raw id 或投影 id 都认）。
 * 投影 id 由 `projectedComponentId()` 生成（含短哈希），这里逐项比对，不反解字符串。
 * @returns {{className:string, list:Array, index:number, item:object}|null}
 */
export function findLayerTarget(design, id) {
  const text = String(id || "");
  if (!text) return null;
  for (const className of LAYER_CLASSES) {
    const list = layerListOf(design, className);
    const index = list.findIndex((item) => {
      const raw = String(item?.id || "");
      return raw === text || (raw && projectedComponentId(className, raw) === text);
    });
    if (index >= 0) return { className, list, index, item: list[index] };
  }
  return null;
}

/** 普通组件优先；不是组件再看三类层（返回数组里的**可变**记录）。 */
function requireAnyLayer(design, id, commandIndex) {
  const component = findComponent(design, id);
  if (component) return component;
  const layered = findLayerTarget(design, id);
  if (!layered) fail("layer.missing", `图层 ${id} 不存在`, null, commandIndex);
  return layered.item;
}

/** 所有类层 id（组件 + 三类层），用于新 id 去重。 */
function layerIdTaken(design, id) {
  return Boolean(findComponent(design, id)) || Boolean(findLayerTarget(design, id));
}

/**
 * 这条命令**会动到哪些图层**（锁检查的输入）。
 * 指针命令按路径反推：`/design/components/<i>/...` → 第 i 个组件的 id。
 * 数组整体替换/删除按"全都要检查"处理 —— 宁可多拦一次，也不能让一条 `set /design/components`
 * 把锁住的层悄悄换掉（上游 `affectedLayerIds` 的用意，:225-249）。
 */
export function affectedLayerIds(doc, command) {
  const design = doc?.design ?? {};
  if (isObject(command)) {
    if (typeof command.id === "string") return [command.id];
    if (Array.isArray(command.layerIds)) return command.layerIds.filter((id) => typeof id === "string");
    if (typeof command.path !== "string") return [];
  }
  const segments = decodeKernelPointer(command.path);
  if (segments[0] !== "design") return [];
  const components = Array.isArray(design.components) ? design.components : [];
  const allIds = components.map((component) => String(component?.id ?? ""));
  if (segments.length === 1) return allIds;
  if (segments[1] === "background") return [];
  if (segments[1] === "modeOverrides") {
    const items = Array.isArray(command.value?.components) ? command.value.components : [];
    return items.map((item) => (isObject(item) ? item.id : null)).filter((id) => typeof id === "string");
  }
  if (segments[1] !== "components") return [];
  const offsetOf = (value) => (Number.isSafeInteger(value) && value >= 0 ? components[value] : null);
  if (segments[2] === undefined) {
    if (command.op === "array_remove") { const item = offsetOf(command.index); return item ? [String(item.id)] : []; }
    if (command.op === "array_move") { const item = offsetOf(command.from); return item ? [String(item.id)] : []; }
    if (command.op === "array_insert") return typeof command.value?.id === "string" ? [command.value.id] : [];
    return allIds;
  }
  if (segments[2] === "-") return [];
  const item = offsetOf(Number(segments[2]));
  return item ? [String(item.id)] : [];
}

/* ============================================================
   4. 指针命令
   ============================================================ */

function applyPointer(doc, command, commandIndex) {
  const op = command.op;
  if (op === "replace_design") {
    const replacement = requireObject(command.design, "design", commandIndex);
    // 整块替换最容易"顺手删掉一个锁住的层"：被锁的组件必须全都还在新文档里。
    const locked = (Array.isArray(doc.design?.components) ? doc.design.components : [])
      .filter((component) => component?.locked === true).map((component) => String(component.id));
    const nextComponents = Array.isArray(replacement.components) ? replacement.components : [];
    const survivor = new Set(nextComponents.map((component) => String(component?.id ?? "")));
    const lost = locked.filter((id) => !survivor.has(id));
    if (lost.length) fail("layer.locked", `replace_design 会删掉锁定的图层 ${lost.join(", ")}，先解锁`, null, commandIndex);
    doc.design = structuredClone(replacement);
    return;
  }

  const path = requireString(command.path, "path", commandIndex);
  const segments = decodeKernelPointer(path, commandIndex);
  if (segments.length === 1 && segments[0] === "design" && op !== "merge") {
    fail("pointer.design_root", "整块替换 design 请用 replace_design", path, commandIndex);
  }
  if (segments.length === 1 && segments[0] === "design" && op === "merge" && isObject(command.value)) {
    for (const key of Object.keys(command.value)) {
      if (key === "components" || key === "version") {
        fail("pointer.protected", `merge 不能改 ${key}（会绕过组件级校验）；请逐条用指针或 replace_design`, path, commandIndex);
      }
    }
  }
  requireUnlocked(doc.design, affectedLayerIds(doc, command), commandIndex);

  if (op === "set") {
    if (!own(command, "value")) fail("command.field", "set 需要 value", path, commandIndex);
    setPointer(doc, segments, command.value, path, commandIndex);
    return;
  }
  if (op === "unset") {
    unsetPointer(doc, segments, path, commandIndex);
    return;
  }

  const target = atPointer(doc, segments, path, commandIndex);
  if (op === "merge") {
    if (!isObject(target)) fail("command.target", "merge 的目标必须是对象", path, commandIndex);
    const patch = requireObject(command.value, "value", commandIndex);
    assertNoDangerousKeys(patch, "merge.value", commandIndex);
    for (const [key, value] of Object.entries(patch)) target[key] = structuredClone(value);
    return;
  }

  if (!Array.isArray(target)) fail("command.target", `${op} 的目标必须是数组`, path, commandIndex);
  if (op === "array_insert") {
    if (target.length >= KERNEL_LIMITS.maximumCollectionLength) fail("limit.array", "目标数组已到上限", path, commandIndex);
    const offset = command.index === undefined ? target.length : requireInteger(command.index, "index", commandIndex);
    if (offset > target.length) fail("command.index", "插入下标越界", path, commandIndex);
    target.splice(offset, 0, structuredClone(command.value));
    return;
  }
  if (op === "array_remove") {
    const offset = requireInteger(command.index, "index", commandIndex);
    if (offset >= target.length) fail("command.index", "删除下标越界", path, commandIndex);
    target.splice(offset, 1);
    return;
  }
  const from = requireInteger(command.from, "from", commandIndex);
  const to = requireInteger(command.to, "to", commandIndex);
  if (from >= target.length || to >= target.length) fail("command.index", "移动下标越界", path, commandIndex);
  const [item] = target.splice(from, 1);
  target.splice(to, 0, item);
}

/* ============================================================
   5. 组件增删改查
   ============================================================ */

function nextZ(design) {
  const components = componentList(design);
  return components.reduce((max, component) => (Number.isFinite(component?.z) ? Math.max(max, component.z) : max), 0) + 1;
}

/** FX-1273：删层时一并清掉组引用与 AOD 覆盖（与旧 remove_component 同一套清理）。 */
function cleanupRemovedLayer(design, id) {
  const modeOverrides = design.modeOverrides;
  if (isObject(modeOverrides)) {
    for (const mode of Object.keys(modeOverrides)) {
      const block = modeOverrides[mode];
      if (isObject(block) && Array.isArray(block.components)) {
        block.components = block.components.filter((item) => item?.id !== id);
      }
    }
  }
  if (Array.isArray(design.editorGroups)) {
    design.editorGroups = design.editorGroups
      .map((group) => (isObject(group) && Array.isArray(group.componentIds)
        ? { ...group, componentIds: group.componentIds.filter((member) => member !== id) }
        : group))
      .filter((group) => !isObject(group) || !Array.isArray(group.componentIds) || group.componentIds.length >= 2);
    if (!design.editorGroups.length) delete design.editorGroups;
  }
}

const LAYER_OP_CLASS = {
  add_sprite: "sprite", update_sprite: "sprite", remove_sprite: "sprite", duplicate_sprite: "sprite",
  add_element: "backgroundElement", update_element: "backgroundElement", remove_element: "backgroundElement", duplicate_element: "backgroundElement",
  add_native_field: "nativeData", update_native_field: "nativeData", remove_native_field: "nativeData", duplicate_native_field: "nativeData",
};

const LAYER_PATCH_KEYS = {
  sprite: ["imageId", "box", "style", "rotation", "opacity", "visible", "locked", "name"],
  backgroundElement: ["kind", "binding", "box", "style", "rotation", "opacity", "visible", "locked", "name"],
  nativeData: ["metric", "binding", "box", "style", "visible", "locked", "name"],
};

/** FX-1273：三类层的增删改查（与组件命令同一张表、同一套护栏）。 */
function applyLayerCommand(doc, command, commandIndex) {
  const design = doc.design;
  const op = command.op;
  const className = LAYER_OP_CLASS[op];
  if (!className) fail("command.kind", `未登记的三类层命令 ${op}`, null, commandIndex);
  const key = LAYER_CLASS_KEYS[className];
  const existingList = Array.isArray(design[key]) ? design[key] : [];

  if (op.startsWith("add_")) {
    let item;
    if (className === "sprite") item = requireObject(command.sprite, "sprite", commandIndex);
    else if (className === "backgroundElement") item = requireObject(command.element, "element", commandIndex);
    else {
      const id = requireString(command.id, "id", commandIndex);
      const box = isObject(command.box) ? structuredClone(command.box) : {
        x: requireFinite(command.x ?? 0, "x", commandIndex),
        y: requireFinite(command.y ?? 0, "y", commandIndex),
        w: 200,
        h: 80,
      };
      item = {
        id,
        metric: String(command.metric || id),
        box,
        style: isObject(command.style) ? structuredClone(command.style) : {},
        visible: true,
        locked: false,
      };
    }
    const id = requireString(item.id, `${className}.id`, commandIndex);
    if (layerIdTaken(design, id)) fail("id.duplicate", `图层 id ${id} 已存在`, null, commandIndex);
    if (existingList.length >= KERNEL_LIMITS.maximumCollectionLength) {
      fail("limit.array", `图层数已到上限 ${KERNEL_LIMITS.maximumCollectionLength}`, null, commandIndex);
    }
    const allowed = [...LAYER_PATCH_KEYS[className], "id"];
    for (const field of Object.keys(item)) {
      if (!allowed.includes(field)) fail("command.field", `${className} 不接受字段 ${field}（允许：${allowed.join(", ")}）`, null, commandIndex);
    }
    assertNoDangerousKeys(item, className, commandIndex);
    design[key] = [...existingList, structuredClone(item)];
    return;
  }

  const id = requireString(command.id, "id", commandIndex);
  const index = existingList.findIndex((item) => String(item?.id || "") === id);
  if (index < 0) fail("layer.missing", `图层 ${id} 不存在`, null, commandIndex);
  const item = existingList[index];

  if (op.startsWith("update_")) {
    requireUnlocked(design, [id], commandIndex);
    const patch = requireObject(command.patch, "patch", commandIndex);
    if (own(patch, "id")) fail("id.immutable", "图层 id 不能改（要换 id 请复制一份）", null, commandIndex);
    assertNoDangerousKeys(patch, "patch", commandIndex);
    const allowed = LAYER_PATCH_KEYS[className];
    for (const field of Object.keys(patch)) {
      if (!allowed.includes(field)) fail("command.field", `${className} 不接受字段 ${field}（允许：${allowed.join(", ")}）`, null, commandIndex);
    }
    Object.assign(item, structuredClone(patch));
    return;
  }

  if (op.startsWith("remove_")) {
    requireUnlocked(design, [id], commandIndex);
    existingList.splice(index, 1);
    if (!existingList.length) delete design[key];
    cleanupRemovedLayer(design, id);
    return;
  }

  // duplicate_*
  const newId = requireString(command.newId, "newId", commandIndex);
  if (layerIdTaken(design, newId)) fail("id.duplicate", `图层 id ${newId} 已存在`, null, commandIndex);
  requireUnlocked(design, [id], commandIndex);
  const offset = command.offset === undefined ? 16 : requireFinite(Number(command.offset), "offset", commandIndex);
  const copy = structuredClone(item);
  copy.id = newId;
  copy.name = `${String(item.name || "图层").slice(0, 55)} 副本`;
  if (isObject(copy.box)) {
    if (Number.isFinite(copy.box.x)) copy.box.x += offset;
    if (Number.isFinite(copy.box.y)) copy.box.y += offset;
  }
  existingList.push(copy);
}

function applyComponentCommand(doc, command, commandIndex) {
  const design = doc.design;
  const op = command.op;

  if (op === "add_component") {
    const incoming = requireObject(command.component, "component", commandIndex);
    const components = componentList(design);
    if (components.length >= KERNEL_LIMITS.maximumCollectionLength) {
      fail("limit.array", `组件数已到上限 ${KERNEL_LIMITS.maximumCollectionLength}`, null, commandIndex);
    }
    const id = requireString(incoming.id, "component.id", commandIndex);
    if (findComponent(design, id)) fail("id.duplicate", `组件 id ${id} 已存在`, null, commandIndex);
    const next = structuredClone(incoming);
    if (!Number.isInteger(next.z)) next.z = nextZ(design);
    assertNoDangerousKeys(next, "component", commandIndex);
    /* FX-1361：时间层占同一组固件键（time_hour_* / time_minute_* / time_second_*），
       固件/编译都是"先写先得" ⇒ 第二层在表上根本不出现。从源头拒绝，别让用户白摆。 */
    const occupancy = timeOccupancy(next);
    if (occupancy.length) {
      const conflict = components.find((component) => component && component.type === "time"
        && component.visible !== false && timeOccupancyConflicts(timeOccupancy(component), occupancy));
      if (conflict) fail("time.slot_conflict", timeConflictText(design, next), null, commandIndex);
    }
    /* FX-1388：固件固定键（电量 / 步数 / 心率 / 指针…）只能有一个 —— 两个只会互相覆盖。 */
    const singleton = findSingletonConflict(components, next);
    if (singleton) {
      fail("component.duplicate", `同一个固件项只能有一个（已有 ${singleton.id}），请改现有那一项`, null, commandIndex);
    }
    design.components = [...components, next];
    return;
  }

  if (op === "update_component") {
    const id = requireString(command.id, "id", commandIndex);
    const patch = requireObject(command.patch, "patch", commandIndex);
    if (own(patch, "id") || own(patch, "type")) fail("id.immutable", "组件的 id / type 不能改（要换类型请新建一个）", null, commandIndex);
    assertNoDangerousKeys(patch, "patch", commandIndex);
    const target = findComponent(design, id);
    if (!target) {
      /* FX-1273：三类层也走同一条 update（投影 id 或 raw id 都认）。 */
      const layered = findLayerTarget(design, id);
      if (!layered) fail("layer.missing", `图层 ${id} 不存在`, null, commandIndex);
      requireUnlocked(design, [id], commandIndex);
      const allowed = {
        sprite: ["imageId", "box", "style", "rotation", "opacity", "visible", "locked", "name"],
        backgroundElement: ["kind", "binding", "box", "style", "rotation", "opacity", "visible", "locked", "name"],
        nativeData: ["metric", "binding", "box", "style", "visible", "locked", "name"],
      }[layered.className];
      for (const key of Object.keys(patch)) {
        if (!allowed.includes(key)) fail("command.field", `${layered.className} 不接受字段 ${key}（允许：${allowed.join(", ")}）`, null, commandIndex);
      }
      Object.assign(layered.item, structuredClone(patch));
      return;
    }
    requireUnlocked(design, [id], commandIndex);
    /* FX-1661：时间层一旦被移动/缩放/改字号/改对齐，源包那套逐槽坐标就过期了。
       不删的话，编辑器按新盒子排版、编译仍写旧 slotPos ⇒ 「编辑器对齐、表上错位」。
       删掉后让编译按当前盒子重新均分（导入后原样不动时仍保留）。 */
    const patchStyle = isObject(patch.style) ? patch.style : null;
    const metricChanged = Boolean(patchStyle && ["fontSize", "align", "letterSpacing"].some((key) => own(patchStyle, key)));
    /* FX-1967：换字模后，导入时记下的「十位/个位源字库」就过期了（导出会继续写源目录、
       无视用户新选的字体）⇒ 一起删掉，让编译回到当前字体。 */
    const fontChanged = Boolean(patchStyle && ["fontId", "officialFont", "fontSource", "fontFamily"].some((key) => own(patchStyle, key)));
    if (fontChanged && isObject(target.style)) {
      delete target.style.slotFonts;
      delete target.style.slotFontDirs;
      if (patchStyle) { delete patchStyle.slotFonts; delete patchStyle.slotFontDirs; }
    }
    if (String(target.type || "") === "time" && metricChanged) {
      /* 字模格宽变了 ⇒ 旧锚点真的过期，删（预览与编译都回落到新盒子）。 */
      if (isObject(target.style)) delete target.style.slotPos;
      if (patchStyle) delete patchStyle.slotPos;
    } else if (String(target.type || "") === "time" && isObject(patch.box) && isObject(target.style)) {
      /* 只改盒子 ⇒ 逐槽坐标跟着平移 / 等比缩放（FX-1679）。 */
      const oldBox = { ...(target.box || {}) };
      shiftSlotPos(target.style, oldBox, { ...oldBox, ...patch.box });
    }
    Object.assign(target, structuredClone(patch));
    return;
  }

  if (op === "remove_component") {
    const id = requireString(command.id, "id", commandIndex);
    const layered = findLayerTarget(design, id);
    if (!findComponent(design, id)) {
      if (!layered) fail("layer.missing", `图层 ${id} 不存在`, null, commandIndex);
      requireUnlocked(design, [id], commandIndex);
      layered.list.splice(layered.index, 1);
      if (!layered.list.length) delete design[LAYER_CLASS_KEYS[layered.className]];
      cleanupRemovedLayer(design, id);
      if (layered.item?.id) {
        cleanupRemovedLayer(design, String(layered.item.id));
        cleanupRemovedLayer(design, projectedComponentId(layered.className, String(layered.item.id)));
      }
      return;
    }
    requireUnlocked(design, [id], commandIndex);
    const removedComponent = findComponent(design, id);
    if (removedComponent) {
      const snapshot = componentSnapshotOf(removedComponent, {
        removedAt: typeof command.removedAt === "string" && command.removedAt
          ? command.removedAt
          : new Date().toISOString(),
      });
      if (snapshot) {
        const kept = (Array.isArray(design.removedLayers) ? design.removedLayers : [])
          .filter((item) => !(item && typeof item === "object" && item.id === snapshot.id));
        design.removedLayers = normalizeRemovedLayers([...kept, snapshot]);
      }
    }
    design.components = componentList(design).filter((component) => component?.id !== id);
    cleanupRemovedLayer(design, id);
    return;
  }

  if (op === "duplicate_component") {
    const id = requireString(command.id, "id", commandIndex);
    const newId = requireString(command.newId, "newId", commandIndex);
    const offset = command.offset === undefined ? 16 : requireFinite(Number(command.offset), "offset", commandIndex);
    const source = findComponent(design, id);
    if (!source) {
      /* FX-1273：三类层复制到同一个数组（顺序 = 绘制序，副本落在最上）。 */
      const layered = findLayerTarget(design, id);
      if (!layered) fail("layer.missing", `图层 ${id} 不存在`, null, commandIndex);
      if (layerIdTaken(design, newId) || findLayerTarget(design, newId)) fail("id.duplicate", `图层 id ${newId} 已存在`, null, commandIndex);
      requireUnlocked(design, [id], commandIndex);
      const copy = structuredClone(layered.item);
      copy.id = newId;
      copy.name = `${String(layered.item.name || "图层").slice(0, 55)} 副本`;
      if (isObject(copy.box)) {
        if (Number.isFinite(copy.box.x)) copy.box.x += offset;
        if (Number.isFinite(copy.box.y)) copy.box.y += offset;
      }
      layered.list.push(copy);
      return;
    }
    if (layerIdTaken(design, newId) || findLayerTarget(design, newId)) fail("id.duplicate", `组件 id ${newId} 已存在`, null, commandIndex);
    requireUnlocked(design, [id], commandIndex);
    const copy = structuredClone(source);
    copy.id = newId;
    copy.name = `${String(source.name || "图层").slice(0, 55)} 副本`;
    if (isObject(copy.box)) {
      if (Number.isFinite(copy.box.x)) copy.box.x += offset;
      if (Number.isFinite(copy.box.y)) copy.box.y += offset;
    }
    copy.z = nextZ(design);
    /* FX-1388：复制「电量 / 步数…」会得到两个抢同一组固件键的组件 ⇒ 拒绝复制。 */
    const singleton = findSingletonConflict(componentList(design), copy);
    if (singleton) {
      fail("component.duplicate", `「${String(source.name || source.type)}」只能有一个，不能复制出第二份`, null, commandIndex);
    }
    design.components = [...componentList(design), copy];
    return;
  }

  if (op === "reorder_layer") {
    const id = requireString(command.id, "id", commandIndex);
    const targetId = requireString(command.targetId, "targetId", commandIndex);
    const placement = command.placement;
    if (!KERNEL_REORDER_PLACEMENTS.includes(placement)) {
      fail("command.field", `placement 只能是 ${KERNEL_REORDER_PLACEMENTS.join(" / ")}`, null, commandIndex);
    }
    const layered = findLayerTarget(design, id);
    const layeredTarget = findLayerTarget(design, targetId);
    if (layered || layeredTarget) {
      /* FX-1273：三类层只在**同一个数组**内换序；跨类换序没有定义，明确拒绝（不猜）。 */
      if (!layered || !layeredTarget || layered.className !== layeredTarget.className) {
        fail("order.scope", "三类层只能在同一个类里换序（跨类顺序由 z 分带决定）", null, commandIndex);
      }
      requireUnlocked(design, [id, targetId], commandIndex);
      const list = layered.list;
      const moved = list[layered.index];
      const next = list.filter((item) => item !== moved);
      const at = next.indexOf(layeredTarget.item);
      // 数组是「下 → 上」；before = 看得见的上方 = 数组里更靠后。
      next.splice(placement === "before" ? at + 1 : at, 0, moved);
      list.splice(0, list.length, ...next);
      return;
    }
    requireComponent(design, id, commandIndex);
    requireComponent(design, targetId, commandIndex);
    requireUnlocked(design, [id, targetId], commandIndex);
    const ordered = orderComponentsForPaint(componentList(design)).map((item) => item.component);
    const next = ordered.filter((component) => component !== findComponent(design, id));
    const at = next.indexOf(findComponent(design, targetId));
    if (at < 0) fail("order.reference", `找不到参照层 ${targetId}`, null, commandIndex);
    next.splice(placement === "before" ? at + 1 : at, 0, findComponent(design, id));
    // z 按绘制序重编（0..n-1）：顺序的唯一真源是数组，z 只是它的投影。
    next.forEach((component, index) => { component.z = index; });
  }
}

/* ============================================================
   6. 布局命令（四个）
   ============================================================ */

function unionBounds(list) {
  if (!list.length) return null;
  return list.slice(1).reduce(
    (result, box) => ({
      x0: Math.min(result.x0, box.x0),
      y0: Math.min(result.y0, box.y0),
      x1: Math.max(result.x1, box.x1),
      y1: Math.max(result.y1, box.y1),
    }),
    { ...list[0] },
  );
}

function requireLayerIds(value, field, commandIndex) {
  if (!Array.isArray(value) || value.length === 0 || value.length > KERNEL_LIMITS.maximumCommands) {
    fail("command.field", `${field} 必须是 1–${KERNEL_LIMITS.maximumCommands} 个图层 id 的数组`, null, commandIndex);
  }
  if (value.some((id) => typeof id !== "string" || !id.length) || new Set(value).size !== value.length) {
    fail("command.field", `${field} 里必须是不重复的非空字符串`, null, commandIndex);
  }
  return value;
}

/**
 * FX-1679（站长 2026-11-27，两份真包：只能看时间 / 数据墙）：
 * 时间层的逐槽坐标（`style.slotPos`）以前**一移动/缩放就删**，
 * 编译于是按盒子均分重排 —— 源包的小时间距是 72/122、分钟 209/275（不等距、基线还不同），
 * 均分必然错位，装到表上就是「时针偏了」。现在改成**跟着一起变**：
 *   · 只平移 ⇒ 每个锚点 += (dx,dy)（间距不变）
 *   · 改宽高 ⇒ 以旧盒子左上角为原点，按 kx/ky 等比缩放锚点
 *   · 只有改字号 / 对齐 / 字间距才真的失效（字模格宽变了）—— 那两种仍删。
 */
function shiftSlotPos(style, oldBox, newBox) {
  const sp = style && isObject(style.slotPos) ? style.slotPos : null;
  if (!sp) return false;
  const ox = Number(oldBox?.x), oy = Number(oldBox?.y);
  const ow = Number(oldBox?.w), oh = Number(oldBox?.h);
  const nx = Number(newBox?.x), ny = Number(newBox?.y);
  const nw = Number(newBox?.w), nh = Number(newBox?.h);
  const moveOnly = Number.isFinite(ox) && Number.isFinite(nx) && Number.isFinite(ny)
    && Math.abs((Number.isFinite(ow) ? ow : nw) - (Number.isFinite(nw) ? nw : ow)) < 1e-6
    && Math.abs((Number.isFinite(oh) ? oh : nh) - (Number.isFinite(nh) ? nh : oh)) < 1e-6;
  const dx = Number.isFinite(nx) && Number.isFinite(ox) ? nx - ox : 0;
  const dy = Number.isFinite(ny) && Number.isFinite(oy) ? ny - oy : 0;
  const kx = Number.isFinite(ow) && ow > 0 && Number.isFinite(nw) && nw > 0 ? nw / ow : 1;
  const ky = Number.isFinite(oh) && oh > 0 && Number.isFinite(nh) && nh > 0 ? nh / oh : 1;
  let touched = false;
  for (const level of ["high", "low"]) {
    const p = sp[level];
    if (!p || !Number.isFinite(Number(p.x)) || !Number.isFinite(Number(p.y))) continue;
    const round = (v) => Math.round(v * 1000) / 1000;
    if (moveOnly) {
      p.x = round(Number(p.x) + dx);
      p.y = round(Number(p.y) + dy);
    } else {
      p.x = round(ox + (Number(p.x) - ox) * kx + dx * 0);
      p.y = round(oy + (Number(p.y) - oy) * ky);
    }
    touched = true;
  }
  return touched;
}

function moveComponents(design, ids, dx, dy, commandIndex) {
  for (const id of ids) {
    const component = requireAnyLayer(design, id, commandIndex);
    if (!isObject(component.box)) fail("placement.unsupported", `图层 ${id} 没有可用的 box`, null, commandIndex);
    const box = boundsFromBox(component.box);
    if (!box) fail("placement.unsupported", `图层 ${id} 的 box 不合法，无法定位`, null, commandIndex);
    const oldBox = { ...component.box };
    component.box.x += dx;
    component.box.y += dy;
    /* FX-1679：不再删 —— 逐槽坐标跟着平移，源包的间距与基线才保得住。 */
    if (String(component.type || "") === "time" && isObject(component.style)) shiftSlotPos(component.style, oldBox, component.box);
  }
}

function layoutItems(design, ids, commandIndex) {
  return ids.map((id) => {
    const component = requireAnyLayer(design, id, commandIndex);
    const bounds = componentBounds(component);
    if (!bounds) fail("placement.unsupported", `图层 ${id} 没有可用的包围盒`, null, commandIndex);
    return { id, component, bounds };
  });
}

function applyLayoutCommand(doc, command, commandIndex) {
  const design = doc.design;
  const op = command.op;
  const ids = op === "move_layer" ? [requireString(command.id, "id", commandIndex)] : requireLayerIds(command.layerIds, "layerIds", commandIndex);
  requireUnlocked(design, ids, commandIndex);
  const items = layoutItems(design, ids, commandIndex);

  if (op === "move_layer") {
    const dx = requireFinite(command.dx, "dx", commandIndex);
    const dy = requireFinite(command.dy, "dy", commandIndex);
    moveComponents(design, ids, dx, dy, commandIndex);
    return;
  }

  if (op === "place_layers") {
    if (command.x === undefined && command.y === undefined) fail("command.field", "place_layers 至少给 x 或 y", null, commandIndex);
    const anchor = command.anchor ?? "center";
    if (typeof anchor !== "string" || !own(KERNEL_PLACEMENT_ANCHORS, anchor)) {
      fail("command.field", `未知锚点 ${String(anchor)}（可用：${Object.keys(KERNEL_PLACEMENT_ANCHORS).join(", ")}）`, null, commandIndex);
    }
    const [ax, ay] = KERNEL_PLACEMENT_ANCHORS[anchor];
    const union = unionBounds(items.map((item) => item.bounds));
    const dx = command.x === undefined ? 0 : requireFinite(command.x, "x", commandIndex) - (union.x0 + (union.x1 - union.x0) * ax);
    const dy = command.y === undefined ? 0 : requireFinite(command.y, "y", commandIndex) - (union.y0 + (union.y1 - union.y0) * ay);
    moveComponents(design, ids, dx, dy, commandIndex);
    return;
  }

  if (op === "align_layers") {
    const alignment = command.alignment;
    if (!KERNEL_ALIGNMENTS.includes(alignment)) {
      fail("command.field", `alignment 只能是 ${KERNEL_ALIGNMENTS.join(" / ")}`, null, commandIndex);
    }
    const reference = command.reference ?? (items.length === 1 ? "canvas" : "selection");
    let target;
    if (reference === "canvas") target = { x0: 0, y0: 0, x1: DESIGN_MASTER.width, y1: DESIGN_MASTER.height };
    else if (reference === "selection") target = unionBounds(items.map((item) => item.bounds));
    else if (isObject(reference) && Object.keys(reference).length === 1 && typeof reference.layerId === "string") {
      if (ids.includes(reference.layerId)) fail("placement.reference", "参照层不能是被对齐的层自己", null, commandIndex);
      const referenceBounds = componentBounds(requireAnyLayer(design, reference.layerId, commandIndex));
      if (!referenceBounds) fail("placement.reference", `参照层 ${reference.layerId} 没有包围盒`, null, commandIndex);
      target = referenceBounds;
    } else {
      fail("command.field", 'reference 只能是 "canvas" / "selection" / {layerId}', null, commandIndex);
    }
    for (const item of items) {
      let dx = 0;
      let dy = 0;
      if (alignment === "left") dx = target.x0 - item.bounds.x0;
      if (alignment === "center-x") dx = (target.x0 + target.x1 - item.bounds.x0 - item.bounds.x1) / 2;
      if (alignment === "right") dx = target.x1 - item.bounds.x1;
      if (alignment === "top") dy = target.y0 - item.bounds.y0;
      if (alignment === "center-y") dy = (target.y0 + target.y1 - item.bounds.y0 - item.bounds.y1) / 2;
      if (alignment === "bottom") dy = target.y1 - item.bounds.y1;
      moveComponents(design, [item.id], dx, dy, commandIndex);
    }
    return;
  }

  // distribute_layers
  const direction = command.direction;
  if (!KERNEL_DISTRIBUTIONS.includes(direction)) {
    fail("command.field", `direction 只能是 ${KERNEL_DISTRIBUTIONS.join(" / ")}`, null, commandIndex);
  }
  const horizontal = direction === "horizontal";
  if (items.length < (command.gap === undefined ? 3 : 2)) {
    fail("placement.selection",
      command.gap === undefined ? "等距分布至少要 3 层" : "按固定间距铺开至少要 2 层", null, commandIndex);
  }
  const centre = (item) => (horizontal ? (item.bounds.x0 + item.bounds.x1) / 2 : (item.bounds.y0 + item.bounds.y1) / 2);
  const sorted = [...items].sort((left, right) => centre(left) - centre(right));
  if (command.gap === undefined) {
    const spanStart = horizontal ? sorted[0].bounds.x0 : sorted[0].bounds.y0;
    const spanEnd = horizontal ? sorted[sorted.length - 1].bounds.x1 : sorted[sorted.length - 1].bounds.y1;
    const totalSize = sorted.reduce(
      (sum, item) => sum + (horizontal ? item.bounds.x1 - item.bounds.x0 : item.bounds.y1 - item.bounds.y0), 0);
    const gap = (spanEnd - spanStart - totalSize) / (sorted.length - 1);
    let cursor = spanStart;
    for (const item of sorted) {
      const start = horizontal ? item.bounds.x0 : item.bounds.y0;
      moveComponents(design, [item.id], horizontal ? cursor - start : 0, horizontal ? 0 : cursor - start, commandIndex);
      cursor += (horizontal ? item.bounds.x1 - item.bounds.x0 : item.bounds.y1 - item.bounds.y0) + gap;
    }
    return;
  }
  const gap = requireFinite(command.gap, "gap", commandIndex);
  if (gap < 0) fail("command.field", "gap 不能为负", null, commandIndex);
  let cursor = horizontal ? sorted[0].bounds.x0 : sorted[0].bounds.y0;
  for (const item of sorted) {
    const start = horizontal ? item.bounds.x0 : item.bounds.y0;
    moveComponents(design, [item.id], horizontal ? cursor - start : 0, horizontal ? 0 : cursor - start, commandIndex);
    cursor += (horizontal ? item.bounds.x1 - item.bounds.x0 : item.bounds.y1 - item.bounds.y0) + gap;
  }
}

/* ============================================================
   7. 结构 / 样式
   ============================================================ */

function applyStructureCommand(doc, command, commandIndex) {
  const design = doc.design;
  if (command.op === "set_locked") {
    const id = requireString(command.id, "id", commandIndex);
    if (typeof command.locked !== "boolean") fail("command.field", "locked 必须是布尔", null, commandIndex);
    const target = requireAnyLayer(design, id, commandIndex);
    /* FX-1347：锁定组里的成员不能单方面改 locked（先解锁组）。 */
    const layeredTarget = findLayerTarget(design, id);
    const lockedGroup = groupOfComponent(design, id)
      || (layeredTarget?.item?.id ? groupOfComponent(design, String(layeredTarget.item.id)) : null);
    if (groupLocked(lockedGroup)) fail("group.locked", `组「${lockedGroup.name || lockedGroup.id}」已锁定，先在图层组行解锁`, null, commandIndex);
    // 锁定命令自己**不做**锁检查：否则锁上的层永远解不开。
    target.locked = command.locked;
    return;
  }
  if (command.op === "add_part_with_replacement") {
    if (designOriginOf(design) !== "remix") {
      fail("replacement.origin", "只有 Remix 稿才能“加部件替换原部件”（普通/导入稿行为不变）", null, commandIndex);
    }
    const part = requireObject(command.part, "part", commandIndex);
    const originalId = requireString(command.originalId, "originalId", commandIndex);
    const components = Array.isArray(design.components) ? design.components : [];
    const original = findComponent(design, originalId);
    if (!original) fail("component.missing", `原部件 ${originalId} 不存在`, null, commandIndex);
    const incoming = structuredClone(part);
    const id = requireString(incoming.id, "part.id", commandIndex);
    if (id === originalId) fail("id.duplicate", "part.id 不能与 originalId 相同", null, commandIndex);
    if (findComponent(design, id)) fail("id.duplicate", `组件 id ${id} 已存在`, null, commandIndex);
    assertNoDangerousKeys(incoming, "part", commandIndex);
    requireUnlocked(design, [originalId], commandIndex);

    /* 替换必须是“同一种部件”：固件键相同（number metric / date part / progress target…）；
       text / image / shape 没有固件键，则要求 type 相同。 */
    const originalKey = singletonKeyOf(original);
    const newKey = singletonKeyOf(incoming);
    if ((originalKey || newKey) && originalKey !== newKey) {
      fail("replacement.part", `替换件必须是同一种部件（${originalKey || "none"} ≠ ${newKey || "none"}）`, null, commandIndex);
    }
    if (!originalKey && !newKey && String(incoming.type || "") !== String(original.type || "")) {
      fail("replacement.part", `替换件类型必须相同（${original.type} ≠ ${incoming.type}）`, null, commandIndex);
    }

    const occupancy = timeOccupancy(incoming);
    if (occupancy.length) {
      const conflict = components.find((component) => component && component !== original && component.type === "time"
        && component.visible !== false && timeOccupancyConflicts(timeOccupancy(component), occupancy));
      if (conflict) fail("time.slot_conflict", timeConflictText(design, incoming), null, commandIndex);
    }
    const singleton = findSingletonConflict(components.filter((component) => component !== original), incoming);
    if (singleton) fail("component.duplicate", `同一个固件项只能有一个（已有 ${singleton.id}）`, null, commandIndex);

    if (!Number.isInteger(incoming.z)) incoming.z = nextZ(design);
    original.visible = false;
    design.components = [...components, incoming];
    const pairs = normalizeReplacedParts(design.replacedParts).filter((pair) => pair.originalId !== originalId);
    pairs.push({ originalId, newId: id });
    design.replacedParts = pairs;
    return;
  }
  if (command.op === "restore_replaced_part") {
    if (designOriginOf(design) !== "remix") {
      fail("replacement.origin", "只有 Remix 稿才有“显示原部件”（普通/导入稿行为不变）", null, commandIndex);
    }
    const originalId = requireString(command.originalId, "originalId", commandIndex);
    const pairs = normalizeReplacedParts(design.replacedParts);
    const pair = pairs.find((item) => item.originalId === originalId);
    if (!pair) fail("replacement.missing", `原部件 ${originalId} 没有替换记录`, null, commandIndex);
    const original = findComponent(design, originalId);
    if (!original) fail("component.missing", `原部件 ${originalId} 不存在`, null, commandIndex);
    requireUnlocked(design, [originalId], commandIndex);
    const replacement = findComponent(design, pair.newId);
    if (replacement) {
      requireUnlocked(design, [pair.newId], commandIndex);
      applyComponentCommand(doc, { op: "remove_component", id: pair.newId }, commandIndex);
    }
    original.visible = true;
    design.replacedParts = pairs.filter((item) => item.originalId !== originalId);
    return;
  }
  if (command.op === "group") {
    const id = requireString(command.id, "id", commandIndex);
    const layerIds = Array.isArray(command.layerIds)
      ? command.layerIds.filter((layerId) => typeof layerId === "string" && layerId)
      : [];
    if (layerIds.length < 2) fail("group.members", "一组至少要有 2 个图层", null, commandIndex);
    if (new Set(layerIds).size !== layerIds.length) fail("group.members", "layerIds 不能重复", null, commandIndex);
    /* FX-1276：三类层也能编组（组只影响选择/移动，不改变渲染/发布）。 */
    for (const layerId of layerIds) {
      if (!findComponent(design, layerId) && !findLayerTarget(design, layerId)) {
        fail("layer.missing", `图层 ${layerId} 不存在`, null, commandIndex);
      }
    }
    requireUnlocked(design, layerIds, commandIndex);
    if (command.name !== undefined && typeof command.name !== "string") fail("command.field", "name 必须是字符串", null, commandIndex);
    const groups = Array.isArray(design.editorGroups) ? design.editorGroups : [];
    if (groups.some((group) => group?.id === id)) fail("id.duplicate", `组 id ${id} 已存在`, null, commandIndex);
    if (groups.length >= KERNEL_LIMITS.maximumCollectionLength) {
      fail("limit.array", `组数已到上限 ${KERNEL_LIMITS.maximumCollectionLength}`, null, commandIndex);
    }
    /* 一个组件只能属于一个组：先从旧组摘掉；空组删掉。 */
    const next = groups.map((group) => ({
      ...group,
      componentIds: Array.isArray(group.componentIds)
        ? group.componentIds.filter((member) => !layerIds.includes(member))
        : [],
    })).filter((group) => group.componentIds.length > 0);
    next.push({
      id,
      name: String(command.name || `组 ${next.length + 1}`).slice(0, 60),
      componentIds: [...layerIds],
      z: next.reduce((max, group) => Math.max(max, Number.isInteger(group.z) ? group.z : 0), -1) + 1,
      /* FX-1347：新组默认不锁、可见；旧组缺省由读取方补。 */
      locked: false,
      visible: true,
    });
    design.editorGroups = next;
    return;
  }
  if (command.op === "update_group") {
    const id = requireString(command.id, "id", commandIndex);
    const groups = Array.isArray(design.editorGroups) ? design.editorGroups : [];
    const group = groups.find((item) => item?.id === id);
    if (!group) fail("group.missing", `组 ${id} 不存在`, null, commandIndex);
    const patch = requireObject(command.patch, "patch", commandIndex);
    for (const key of Object.keys(patch)) {
      if (!["name", "locked", "visible"].includes(key)) fail("command.field", `update_group 不接受字段 ${key}（允许 name / locked / visible）`, null, commandIndex);
    }
    if (patch.name !== undefined) {
      if (typeof patch.name !== "string") fail("command.field", "组名必须是字符串", null, commandIndex);
      const name = patch.name.trim().slice(0, 60);
      if (!name) fail("command.field", "组名不能为空", null, commandIndex);
      group.name = name;
    }
    if (patch.locked !== undefined) {
      if (typeof patch.locked !== "boolean") fail("command.field", "locked 必须是布尔", null, commandIndex);
      group.locked = patch.locked;
    }
    if (patch.visible !== undefined) {
      if (typeof patch.visible !== "boolean") fail("command.field", "visible 必须是布尔", null, commandIndex);
      group.visible = patch.visible;
    }
    return;
  }
  if (command.op === "ungroup") {
    const id = requireString(command.id, "id", commandIndex);
    const groups = Array.isArray(design.editorGroups) ? design.editorGroups : [];
    const index = groups.findIndex((group) => group?.id === id);
    if (index < 0) fail("group.missing", `组 ${id} 不存在`, null, commandIndex);
    if (groupLocked(groups[index])) fail("group.locked", `组「${groups[index].name || id}」已锁定，先解锁再解组`, null, commandIndex);
    groups.splice(index, 1);
    if (!groups.length) delete design.editorGroups;
    return;
  }
  // set_visibility
  const id = requireString(command.id, "id", commandIndex);
  if (typeof command.visible !== "boolean") fail("command.field", "visible 必须是布尔", null, commandIndex);
  if (id === "background") fail("background.visibility", "背景层不能隐藏（R01 的 background 没有 visible 字段）", null, commandIndex);
  const target = requireAnyLayer(design, id, commandIndex);
  requireUnlocked(design, [id], commandIndex);
  target.visible = command.visible;
}

function applyStyleCommand(doc, command, commandIndex) {
  const design = doc.design;
  if (command.op === "set_style") {
    const id = requireString(command.id, "id", commandIndex);
    const target = requireAnyLayer(design, id, commandIndex);
    requireUnlocked(design, [id], commandIndex);
    const patch = requireObject(command.patch, "patch", commandIndex);
    assertNoDangerousKeys(patch, "patch", commandIndex);
    if (!isObject(target.style)) target.style = {};
    Object.assign(target.style, structuredClone(patch));
    return;
  }

  // set_mode_overrides
  if (command.mode !== "aod") fail("command.field", "只支持 aod 模式（R01 只定义 aod）", null, commandIndex);
  if (command.copyFrom !== undefined && command.copyFrom !== "current") {
    fail("command.field", 'copyFrom 目前只支持 "current"', null, commandIndex);
  }
  if (command.overrides !== undefined && command.overrides !== null && !isObject(command.overrides)) {
    fail("command.field", "overrides 必须是对象或 null（null = 删除 aod 覆盖）", null, commandIndex);
  }
  assertNoDangerousKeys(command.overrides, "overrides", commandIndex);
  requireUnlocked(design, affectedLayerIds(doc, command), commandIndex);

  if (command.overrides === null) {
    if (isObject(design.modeOverrides)) {
      delete design.modeOverrides.aod;
      if (Object.keys(design.modeOverrides).length === 0) delete design.modeOverrides;
    }
    return;
  }
  const current = isObject(design.modeOverrides?.aod) ? design.modeOverrides.aod : {};
  /* FX-1204：覆盖项只能指向**当前存在**的组件。
     老草稿 / 旧客户端可能带着已删组件的覆盖；这里静默丢掉（打开草稿时还会再修一次），
     保证内核永远不写出 `MODE_COMPONENT_UNKNOWN_ID` 的文档。重复 id 只留第一条。 */
  /* `overrides` 可以不传（只有 copyFrom 时就是"照当前布局复制一份"）—— 缺省当空对象。 */
  const incoming = command.overrides === undefined ? {} : structuredClone(command.overrides);
  if (Array.isArray(incoming.components)) {
    const ids = new Set(componentList(design).map((component) => component?.id).filter((id) => typeof id === "string" && id));
    const seen = new Set();
    incoming.components = incoming.components.filter((item) => {
      const id = isObject(item) && typeof item.id === "string" ? item.id : "";
      /* FX-1661：完整对象（有 type）= 息屏专属组件；只校验重复 id，不再要求它在亮屏组件表里。 */
      const aodOnly = isObject(item) && typeof item.type === "string";
      if (!id || (!ids.has(id) && !aodOnly) || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }
  const base = command.copyFrom === "current"
    ? {
      ...current,
      components: componentList(design).map((component) => ({
        id: component.id,
        box: structuredClone(component.box),
        visible: component.visible !== false,
        opacity: Number.isFinite(component.opacity) ? component.opacity : 1,
      })),
    }
    : current;
  design.modeOverrides = {
    ...(isObject(design.modeOverrides) ? design.modeOverrides : {}),
    aod: { ...base, ...incoming },
  };
}

/* ============================================================
   8. 分派
   ============================================================ */

/**
 * CLINK-G13：设计时主题命令（唯一写入口）。
 * design.theme = { rows, groupColors, roleColors }；固件 14 行主题色不在这里。
 */
function applyThemeCommand(doc, command, commandIndex) {
  const design = doc.design;
  if (command.op === "apply_theme") {
    if (!Array.isArray(command.rows)) fail("command.field", "rows 必须是二维颜色数组", null, commandIndex);
    for (const row of command.rows) {
      if (!Array.isArray(row)) fail("command.field", "rows 的每一行必须是颜色数组", null, commandIndex);
      for (const color of row) {
        if (!isThemeColor(color)) fail("theme.color", `主题色必须是 #RRGGBB，收到：${color}`, null, commandIndex);
      }
    }
    const groupColors = command.groupColors === undefined ? {} : command.groupColors;
    const roleColors = command.roleColors === undefined ? {} : command.roleColors;
    if (!isObject(groupColors) || !isObject(roleColors)) {
      fail("command.field", "groupColors / roleColors 必须是对象", null, commandIndex);
    }
    for (const [role, color] of Object.entries(roleColors)) {
      if (!THEME_ROLES.includes(role)) fail("theme.role", `未知颜色角色：${role}`, null, commandIndex);
      if (!isThemeColor(color)) fail("theme.color", `${role} 必须是 #RRGGBB`, null, commandIndex);
    }
    for (const [groupId, color] of Object.entries(groupColors)) {
      if (!groupId) fail("theme.group", "组 id 不能为空", null, commandIndex);
      if (!isThemeColor(color)) fail("theme.color", `组 ${groupId} 必须是 #RRGGBB`, null, commandIndex);
    }
    design.theme = normalizeTheme({ rows: command.rows, groupColors, roleColors });
    /* Background 角色就是背景色本身：让 background.color 跟着镜像，颜色面板读到的不是旧值。 */
    if (design.theme.roleColors.Background && design.background && typeof design.background === "object") {
      design.background.color = design.theme.roleColors.Background;
    }
    return;
  }
  if (command.op === "set_group_color") {
    const groupId = requireString(command.groupId, "groupId", commandIndex);
    const groups = Array.isArray(design.editorGroups) ? design.editorGroups : [];
    if (!groups.some((group) => String(group?.id || "") === groupId)) {
      fail("group.missing", `组 ${groupId} 不存在`, null, commandIndex);
    }
    const color = command.color;
    if (color !== null && color !== undefined && color !== "" && !isThemeColor(color)) {
      fail("theme.color", "组颜色必须是 #RRGGBB 或 null", null, commandIndex);
    }
    const theme = normalizeTheme(design.theme);
    if (!color) delete theme.groupColors[groupId];
    else theme.groupColors[groupId] = themeColorHex(color);
    design.theme = theme;
    return;
  }
  if (command.op === "set_role_color") {
    const role = requireString(command.role, "role", commandIndex);
    if (!THEME_ROLES.includes(role)) fail("theme.role", `未知颜色角色：${role}`, null, commandIndex);
    const color = command.color;
    if (color !== null && color !== undefined && color !== "" && !isThemeColor(color)) {
      fail("theme.color", "角色颜色必须是 #RRGGBB 或 null", null, commandIndex);
    }
    const theme = normalizeTheme(design.theme);
    if (!color) delete theme.roleColors[role];
    else theme.roleColors[role] = themeColorHex(color);
    design.theme = theme;
    /* Background 角色与背景色是同一件事：改角色 = 改背景；清除则保留当前背景色。 */
    if (role === "Background" && color && theme.roleColors.Background && design.background && typeof design.background === "object") {
      design.background.color = theme.roleColors.Background;
    }
    return;
  }
}

/**
 * 执行**一条**命令（就地修改传入的文档草稿）。失败抛 `DesignKernelError`。
 * 调用方负责：先克隆、再逐条调用、最后整体校验（内核就是这么用的）。
 * @param {{manifest:object, design:object}} doc
 * @param {object} command
 * @param {number} [commandIndex]
 */
export function applyKernelCommand(doc, command, commandIndex = 0) {
  if (!isObject(command) || typeof command.op !== "string" || !command.op) {
    fail("command.invalid", "每条命令必须是带 op 字符串的对象", null, commandIndex);
  }
  const entry = kernelOp(command.op);
  if (!entry) fail("command.op", `未登记的命令 ${command.op}（见 DesignKernelSchema.KERNEL_OPS）`, null, commandIndex);
  if (entry.status !== "implemented") {
    const replacement = entry.alt ? `；请改用 ${entry.alt}` : "";
    const reason = entry.reason ? `（${entry.reason}）` : "";
    fail(
      entry.status === "stub" ? "command.not_implemented" : "command.unsupported",
      `命令 ${command.op} 本轮${entry.status === "stub" ? "只留了接口" : "不支持"}${reason}${replacement}`,
      null,
      commandIndex,
    );
  }
  assertExactKeys(command, entry.keys, commandIndex);
  if (entry.kind === "pointer") return applyPointer(doc, command, commandIndex);
  if (entry.kind === "component") return applyComponentCommand(doc, command, commandIndex);
  if (entry.kind === "layers") return applyLayerCommand(doc, command, commandIndex);
  if (entry.kind === "layout") return applyLayoutCommand(doc, command, commandIndex);
  if (entry.kind === "structure") return applyStructureCommand(doc, command, commandIndex);
  if (entry.kind === "style") return applyStyleCommand(doc, command, commandIndex);
  if (entry.kind === "theme") return applyThemeCommand(doc, command, commandIndex);
  fail("command.kind", `命令 ${command.op} 的 kind=${entry.kind} 没有分派实现`, null, commandIndex);
}

/**
 * 跑一整批（**不克隆、不做前后校验**：那两件事在内核里，见文件头）。
 * 中途失败直接抛，调用方丢掉草稿即可回滚 —— 这是"批量原子"的实现方式：
 * 不是撤销已做的命令，而是**根本不让半成品落地**。
 */
export function applyKernelCommands(doc, commands) {
  commands.forEach((command, index) => applyKernelCommand(doc, command, index));
  return doc;
}
