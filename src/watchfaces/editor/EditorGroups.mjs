/* ============================================================
   EditorGroups —— FX-1215：分组的纯逻辑（选择扩展 / 成组 / 解组命令）
   ------------------------------------------------------------
   数据在 FX-1214 已落地：design.editorGroups = [{ id, name, componentIds, z }]。
   这里只做三件纯事：
     · groupOfComponent / expandSelection：点组内任意一个 = 选中整组；
     · buildGroupCommand：≥2 个元素才成组；
     · buildUngroupCommands：只有“整组都被选中”才解组。
   不碰 DOM、不碰内核；壳层拿到命令后一次 run() = 一条撤销。
   ============================================================ */
/* FX-1347：三类层（精灵/背景元素/原生数据）的投影 id，用于隐藏组发布过滤。 */
import { projectedComponentId } from "./DesignLayerModel.mjs";
export function groupsOf(design) {
  return Array.isArray(design?.editorGroups) ? design.editorGroups : [];
}

export function groupById(design, id) {
  const key = String(id || "");
  return groupsOf(design).find((group) => group && group.id === key) || null;
}

export function groupOfComponent(design, componentId) {
  const id = String(componentId || "");
  if (!id) return null;
  return groupsOf(design).find((group) => Array.isArray(group?.componentIds) && group.componentIds.includes(id)) || null;
}

/** FX-1347：组锁定 / 组隐藏（旧组缺省 false / true）。 */
export function groupLocked(group) {
  return group?.locked === true;
}

export function groupVisible(group) {
  return group?.visible !== false;
}

export function componentGroupLocked(design, componentId) {
  return groupLocked(groupOfComponent(design, componentId));
}

export function componentHiddenByGroup(design, componentId) {
  return !groupVisible(groupOfComponent(design, componentId));
}

export function groupDisplayName(group) {
  return String(group?.name || "").trim() || "组";
}

/** 组隐藏 ⇒ 这些成员在预览/画布/发布里都不算“有效可见”。 */
export function hiddenGroupComponentIds(design) {
  const out = new Set();
  for (const group of groupsOf(design)) {
    if (groupVisible(group)) continue;
    for (const id of Array.isArray(group?.componentIds) ? group.componentIds : []) {
      if (typeof id === "string" && id) out.add(id);
    }
  }
  return out;
}

export function buildGroupUpdateCommand(id, patch) {
  const groupId = String(id || "");
  if (!groupId) return null;
  const next = {};
  if (patch && typeof patch.name === "string") next.name = patch.name.trim().slice(0, 60);
  if (patch && typeof patch.locked === "boolean") next.locked = patch.locked;
  if (patch && typeof patch.visible === "boolean") next.visible = patch.visible;
  if (!Object.keys(next).length) return null;
  return { op: "update_group", id: groupId, patch: next };
}

/**
 * FX-1500（站长 2026-11-23）：分组里记录的元素**已经被删掉**时，发布前把这些残留成员清掉。
 * 为什么要有：删元素时分组没跟着更新（老草稿 / 导入稿很常见），于是校验器报
 * 「成员 xxx 不存在」，用户看到的是一串 id，不知道为什么。
 * 规则：只保留真实存在的层；成员少于 2 个的组直接解散（1 个成员的「组」没有意义）。
 * @returns {{design: object, removed: number, groupsDropped: number}}
 */
export function pruneStaleGroupMembers(design) {
  if (!design || typeof design !== "object" || !Array.isArray(design.editorGroups)) {
    return { design, removed: 0, groupsDropped: 0 };
  }
  const known = new Set();
  for (const key of ["components", "sprites", "backgroundElements", "nativeData"]) {
    for (const item of Array.isArray(design[key]) ? design[key] : []) {
      const raw = String(item?.id || "");
      if (!raw) continue;
      known.add(raw);
      known.add(projectedComponentId(key === "sprites" ? "sprite" : key === "backgroundElements" ? "backgroundElement" : key === "nativeData" ? "nativeData" : "component", raw));
    }
  }
  let removed = 0;
  let groupsDropped = 0;
  const groups = [];
  for (const group of design.editorGroups) {
    if (!group || typeof group !== "object") continue;
    const ids = (Array.isArray(group.componentIds) ? group.componentIds : [])
      .filter((id) => {
        const keep = known.has(String(id || ""));
        if (!keep) removed += 1;
        return keep;
      });
    if (ids.length < 2) { groupsDropped += 1; continue; }
    groups.push({ ...group, componentIds: ids });
  }
  if (!removed && !groupsDropped) return { design, removed: 0, groupsDropped: 0 };
  const out = { ...design };
  if (groups.length) out.editorGroups = groups;
  else delete out.editorGroups;
  return { design: out, removed, groupsDropped };
}

/**
 * FX-1347：发布前把隐藏组的成员真正去掉（不写 config 键，直接不进设计）。
 * 同时剪掉 editorGroups / AOD 覆盖 / 三类层里指向它们的引用，避免校验器报孤儿 id。
 */
export function filterHiddenGroupsForPublish(design) {
  const hidden = hiddenGroupComponentIds(design);
  if (!hidden.size || !design || typeof design !== "object") return design;
  const out = { ...design };
  if (Array.isArray(out.components)) {
    out.components = out.components.filter((component) => !hidden.has(String(component?.id || "")));
  }
  for (const key of ["sprites", "backgroundElements", "nativeData"]) {
    if (!Array.isArray(out[key])) continue;
    out[key] = out[key].filter((item) => {
      const raw = String(item?.id || "");
      return !hidden.has(raw) && !hidden.has(projectedComponentId(key === "sprites" ? "sprite" : key === "backgroundElements" ? "backgroundElement" : "nativeData", raw));
    });
    if (!out[key].length) delete out[key];
  }
  if (Array.isArray(out.editorGroups)) {
    out.editorGroups = out.editorGroups
      .map((group) => ({ ...group, componentIds: (group.componentIds || []).filter((id) => !hidden.has(String(id))) }))
      .filter((group) => (group.componentIds || []).length >= 2);
    if (!out.editorGroups.length) delete out.editorGroups;
  }
  if (out.modeOverrides && typeof out.modeOverrides === "object") {
    const modes = { ...out.modeOverrides };
    for (const mode of Object.keys(modes)) {
      const block = modes[mode];
      if (!block || typeof block !== "object" || !Array.isArray(block.components)) continue;
      block.components = block.components.filter((item) => !hidden.has(String(item?.id || "")));
    }
    out.modeOverrides = modes;
  }
  return out;
}

/** 点一个组员 = 选中整组；不在组里就只选自己。顺序保持不变、去重。 */
export function expandSelection(design, ids) {
  const out = [];
  const seen = new Set();
  for (const id of Array.isArray(ids) ? ids : []) {
    if (typeof id !== "string" || !id) continue;
    const group = groupOfComponent(design, id);
    const members = group ? group.componentIds : [id];
    for (const member of members) {
      if (typeof member !== "string" || !member || seen.has(member)) continue;
      seen.add(member);
      out.push(member);
    }
  }
  return out;
}

/** 生成一条 group 命令；少于 2 个元素 / 没有组 id 时返回 null。 */
export function buildGroupCommand(design, layerIds, options = {}) {
  const ids = [];
  const seen = new Set();
  for (const id of Array.isArray(layerIds) ? layerIds : []) {
    if (typeof id !== "string" || !id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  const id = String(options.id || "");
  if (ids.length < 2 || !id) return null;
  return {
    op: "group",
    id,
    name: String(options.name || `组 ${groupsOf(design).length + 1}`).slice(0, 60),
    layerIds: ids,
  };
}

/** 只有整组都被选中才解组；返回 0..N 条 ungroup 命令。 */
export function buildUngroupCommands(design, ids) {
  const selected = new Set(Array.isArray(ids) ? ids : []);
  return groupsOf(design)
    .filter((group) => Array.isArray(group?.componentIds) && group.componentIds.length > 0
      && group.componentIds.every((id) => selected.has(id)))
    .map((group) => ({ op: "ungroup", id: group.id }));
}
