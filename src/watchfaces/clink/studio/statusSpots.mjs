/* ============================================================
   studio/statusSpots — 状态 spot（P26）
   ------------------------------------------------------------
   表上一组图共用一个位置键，固件按状态只画其中一张。规则的键名是事实：
     · 蓝牙   bluetooth_icon_pos     → on/off/airplane
     · 勿扰   no_disturb_icon_pos   → on/off/sleep
     · 槽蓝牙 control_bluetooth_icon_pos → on/off
     · 槽勿扰 control_no_disturb_icon_pos → on/off
   本轮只做「识别 + 状态键」，不做渲染。
   ============================================================ */

export const SPOTS = Object.freeze([
  { id: "bluetooth", posKey: "bluetooth_icon_pos", states: { on: "bluetooth_on_icon", off: "bluetooth_off_icon", airplane: "airplane_icon" } },
  { id: "dnd", posKey: "no_disturb_icon_pos", states: { on: "no_disturb_on_icon", off: "no_disturb_off_icon", sleep: "sleep_mode_icon" } },
  { id: "control-bluetooth", posKey: "control_bluetooth_icon_pos", states: { on: "control_bluetooth_on_icon", off: "control_bluetooth_off_icon" } },
  { id: "control-dnd", posKey: "control_no_disturb_icon_pos", states: { on: "control_no_disturb_on_icon", off: "control_no_disturb_off_icon" } },
]);

export function spotById(id) {
  return SPOTS.find((s) => s.id === id) || null;
}

/** config 里出现了哪些 spot（有位置键，或任一状态图）。 */
export function spotsInConfig(config) {
  return SPOTS.filter((spot) => spot.posKey in (config || {})
    || Object.values(spot.states).some((key) => key in (config || {})));
}

/** 某个图层/图片键属于哪个 spot 的哪个状态。 */
export function spotForLayerKey(key) {
  const k = String(key || "");
  for (const spot of SPOTS) {
    if (k === spot.posKey) return { spot: spot.id, state: "position" };
    for (const [state, stateKey] of Object.entries(spot.states)) if (k === stateKey) return { spot: spot.id, state };
  }
  return null;
}

/** 某状态的默认位置与共用的位置键（spot 内所有状态同一把位置）。 */
export function spotStatePlan(spotId, state) {
  const spot = spotById(spotId);
  if (!spot) return null;
  const key = spot.states[state];
  if (!key) return null;
  return { posKey: spot.posKey, iconKey: key, sharedPosition: true };
}
