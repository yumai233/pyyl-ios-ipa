/* ============================================================
   studio/layers — 从设计状态推导编辑器图层行（P21）
   ------------------------------------------------------------
   图层只描述「有什么、叫什么、可见/锁定」，不带几何（几何在 layoutOffsets）。
   固件图层（时间/日期/可选槽）来自模板；美术层来自 `design.artwork`。
   ============================================================ */
import { TIME_PARTS, DATE_PARTS, CONTROL_TYPES } from "./designState.mjs";

const TIME_LABEL = { hour: "小时", minute: "分钟", second: "秒" };
const DATE_LABEL = { week: "星期", month: "月", day: "日" };
const CONTROL_LABEL = {
  hr: "心率", step: "步数", kcal: "卡路里", floor: "楼层", elevation: "海拔", exercise: "运动",
  sunrise: "日出", sunset: "日落", temperature: "温度", battery: "电量",
};

/**
 * @returns {Array<{id, kind, label, visible, locked, removed}>}
 *   kind: time | date | control | artwork | background
 */
export function deriveLayers(design, template) {
  const state = design || {};
  const rows = [];
  const visibility = state.layerVisibility || {};
  const locked = new Set(state.lockedLayerIds || []);
  const removed = new Set(state.removedLayerIds || []);
  const seen = new Set();

  const push = (id, kind, label) => {
    if (seen.has(id)) return;
    seen.add(id);
    rows.push({ id, kind, label, visible: visibility[id] !== false, locked: locked.has(id), removed: removed.has(id) });
  };

  const timeParts = Object.keys(state.timeStyles || {});
  for (const part of TIME_PARTS) {
    if (timeParts.includes(part) || (template?.layers?.time || []).includes(part)) push(`time.${part}`, "time", TIME_LABEL[part]);
  }
  const dateParts = Object.keys(state.dateStyles || {});
  for (const part of DATE_PARTS) {
    if (dateParts.includes(part) || (template?.layers?.date || []).includes(part)) push(`date.${part}`, "date", DATE_LABEL[part]);
  }
  for (const type of CONTROL_TYPES) {
    if (state.controlComplicationEnabled?.[type] === true || (template?.layers?.control || []).includes(type)) {
      push(`control.${type}`, "control", CONTROL_LABEL[type]);
    }
  }
  if (state.artwork) push("artwork", "artwork", "美术层");
  push("background", "background", "背景");
  return rows;
}

/** 只返回「表上会画」的图层（去掉隐藏与删除）。 */
export function visibleLayers(design, template) {
  return deriveLayers(design, template).filter((row) => row.visible && !row.removed);
}
