/* ============================================================
   studio/edits — 编辑命令（P21）
   ------------------------------------------------------------
   每个命令都是纯函数：`applyStudioEdit(state, edit)` → `{design, undo, changed}`。
   `undo` 是逆命令，可直接再喂给 applyStudioEdit（与内核「一条命令一次撤销」一致）。
   未知命令/非法值一律抛错（不静默）。
   ============================================================ */
import { normalizeDesignState, isHexColor, TIME_PARTS, DATE_PARTS } from "./designState.mjs";

const clone = (v) => JSON.parse(JSON.stringify(v == null ? null : v));

function requirePart(state, kind, part, allowDeclared = false) {
  const table = kind === "time" ? state.timeStyles : state.dateStyles;
  if (table?.[part]) return;
  const known = (kind === "time" ? TIME_PARTS : DATE_PARTS).includes(part);
  const declared = allowDeclared && known && (state.sourceLayouts || []).some((layout) =>
    [layout.config, layout.aod].filter(Boolean).some((config) => Object.keys(config).some((key) =>
      kind === "time"
        ? new RegExp(`^time_${part}_(?:high|low)_(?:pos|font|rect)$`).test(key)
        : new RegExp(`^[a-z_]+_date_${part}_(?:rect|font)$`).test(key))));
  if (!declared) throw new Error(`没有 ${kind} 部件 ${part}`);
}

export const STUDIO_EDIT_COMMANDS = Object.freeze([
  "set_time_style", "set_date_style", "set_layout_offset", "set_layer_visible",
  "set_layer_locked", "set_control_enabled", "set_aod_override", "set_background",
]);

export function applyStudioEdit(state, edit) {
  const s = normalizeDesignState(state);
  const before = clone(s);
  const e = edit || {};
  switch (e.type) {
    case "replace_time_style": {
      requirePart(s, "time", e.part);
      if (e.style === null) delete s.timeStyles[e.part];
      else s.timeStyles[e.part] = clone(e.style || { scale: 1 });
      return { design: s, undo: { type: "replace_time_style", part: e.part, style: before.timeStyles[e.part] ?? null }, changed: JSON.stringify(before) !== JSON.stringify(s) };
    }
    case "replace_date_style": {
      requirePart(s, "date", e.part);
      if (e.style === null) delete s.dateStyles[e.part];
      else s.dateStyles[e.part] = clone(e.style || { scale: 1 });
      return { design: s, undo: { type: "replace_date_style", part: e.part, style: before.dateStyles[e.part] ?? null }, changed: JSON.stringify(before) !== JSON.stringify(s) };
    }
    case "set_time_style": {
      requirePart(s, "time", e.part, true);
      const patch = e.patch || {};
      if (patch.color !== undefined && !isHexColor(patch.color)) throw new Error("颜色必须是 #rrggbb");
      s.timeStyles[e.part] = { ...s.timeStyles[e.part], ...patch };
      break;
    }
    case "set_date_style": {
      requirePart(s, "date", e.part, true);
      const patch = e.patch || {};
      if (patch.color !== undefined && !isHexColor(patch.color)) throw new Error("颜色必须是 #rrggbb");
      s.dateStyles[e.part] = { ...s.dateStyles[e.part], ...patch };
      break;
    }
    case "set_layout_offset": {
      if (typeof e.id !== "string" || !e.id) throw new Error("layout offset 需要 id");
      const dx = Number(e.dx) || 0, dy = Number(e.dy) || 0;
      const prev = s.layoutOffsets[e.id] || { dx: 0, dy: 0 };
      if (!dx && !dy) delete s.layoutOffsets[e.id];
      else s.layoutOffsets[e.id] = { dx, dy };
      return { design: s, undo: { type: "set_layout_offset", id: e.id, dx: prev.dx || 0, dy: prev.dy || 0 }, changed: JSON.stringify(before) !== JSON.stringify(s) };
    }
    case "set_layer_visible": {
      if (typeof e.id !== "string" || !e.id) throw new Error("visible 需要图层 id");
      const prev = s.layerVisibility[e.id] !== false;
      if (e.visible === false) s.layerVisibility[e.id] = false;
      else delete s.layerVisibility[e.id];
      return { design: s, undo: { type: "set_layer_visible", id: e.id, visible: prev }, changed: prev !== (e.visible !== false) };
    }
    case "set_layer_locked": {
      if (typeof e.id !== "string" || !e.id) throw new Error("locked 需要图层 id");
      const was = s.lockedLayerIds.includes(e.id);
      s.lockedLayerIds = e.locked ? [...new Set([...s.lockedLayerIds, e.id])] : s.lockedLayerIds.filter((x) => x !== e.id);
      return { design: s, undo: { type: "set_layer_locked", id: e.id, locked: was }, changed: was !== !!e.locked };
    }
    case "set_control_enabled": {
      if (typeof e.control !== "string") throw new Error("control 需要类型");
      const prev = s.controlComplicationEnabled[e.control] === true;
      if (e.enabled === false) delete s.controlComplicationEnabled[e.control];
      else s.controlComplicationEnabled[e.control] = true;
      return { design: s, undo: { type: "set_control_enabled", control: e.control, enabled: prev }, changed: prev !== (e.enabled !== false) };
    }
    case "set_aod_override": {
      if (typeof e.id !== "string" || !e.id) throw new Error("AOD 覆盖需要 id");
      const list = s.modeDesigns.aod.components;
      const at = list.findIndex((c) => c.id === e.id);
      const prev = at >= 0 ? clone(list[at]) : null;
      if (e.patch === null) s.modeDesigns.aod.components = list.filter((c) => c.id !== e.id);
      else if (at >= 0) s.modeDesigns.aod.components[at] = { ...list[at], ...(e.patch || {}) };
      else s.modeDesigns.aod.components.push({ id: e.id, ...(e.patch || {}) });
      return {
        design: s,
        undo: prev ? { type: "set_aod_override", id: e.id, patch: prev } : { type: "set_aod_override", id: e.id, patch: null },
        changed: JSON.stringify(before.modeDesigns) !== JSON.stringify(s.modeDesigns),
      };
    }
    case "set_background": {
      if (e.color !== undefined && !isHexColor(e.color)) throw new Error("颜色必须是 #rrggbb");
      const prevColor = s.backgroundColor, prevZoom = s.zoom;
      if (e.color !== undefined) s.backgroundColor = e.color;
      if (e.zoom !== undefined) s.zoom = Number(e.zoom) > 0 ? Number(e.zoom) : 1;
      return { design: s, undo: { type: "set_background", color: prevColor, zoom: prevZoom }, changed: prevColor !== s.backgroundColor || prevZoom !== s.zoom };
    }
    default:
      throw new Error(`未知编辑命令：${e.type}`);
  }
  return { design: s, undo: invertSimple(edit, before, s), changed: JSON.stringify(before) !== JSON.stringify(s) };
}

function invertSimple(edit, before, after) {
  switch (edit.type) {
    case "set_time_style": return { type: "replace_time_style", part: edit.part, style: before.timeStyles[edit.part] ?? null };
    case "set_date_style": return { type: "replace_date_style", part: edit.part, style: before.dateStyles[edit.part] ?? null };
    default: throw new Error("没有逆命令");
  }
}

/** 批量：任何一条失败则整体不生效（与内核「整批回滚」一致）。 */
export function applyStudioEdits(state, edits) {
  let current = state;
  for (const edit of edits || []) current = applyStudioEdit(current, edit).design;
  return current;
}
