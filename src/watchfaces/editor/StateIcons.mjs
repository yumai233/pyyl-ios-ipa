/* ============================================================
   FX-1520m / V2-11 · 固件状态图标（蓝牙 / 勿扰）的唯一契约
   ------------------------------------------------------------
   来源（MIT）：CorosLink 0.2.0 `desktop/watchface/engine/watchfaceStatusPairs.ts:24-41`
     bluetooth : bluetooth_icon_pos + bluetooth_on_icon → bluetooth_icon（旧名）/ bluetooth_off_icon / airplane_icon
     no_disturb: no_disturb_icon_pos + no_disturb_on_icon（旧名 no_disturb_icon）/ no_disturb_off_icon / sleep_mode_icon
   状态表顺序固定：on → off → 模式位（airplane / sleep）；固件按当前状态在同一个位置只贴一张。
   `binding.state` 只决定预览画哪一帧（0=on / 1=off / 2=模式位），不上表。
   ============================================================ */

export const STATE_ICON_KINDS = Object.freeze(["bluetooth", "no_disturb"]);

export const STATE_ICON_DEFS = Object.freeze({
  bluetooth: {
    pos: "bluetooth_icon_pos", on: "bluetooth_icon", off: "bluetooth_off_icon",
    mode: "airplane", modeKey: "airplane_icon",
  },
  no_disturb: {
    pos: "no_disturb_icon_pos", on: "no_disturb_icon", off: "no_disturb_off_icon",
    mode: "sleep", modeKey: "sleep_mode_icon",
  },
});

/** 组件 → 帧在包内的名字（编译与发布共用这一份，绝不各算一套）。 */
export function stateIconPlan(component) {
  const safeId = String(component?.id || "stateIcon").replace(/[^A-Za-z0-9_-]/g, "");
  const frames = component?.binding?.frames && typeof component.binding.frames === "object" ? component.binding.frames : {};
  const modeSlot = STATE_ICON_DEFS[component?.binding?.kind]?.mode || "";
  const one = (slot) => {
    const frame = frames[slot];
    if (!slot || !frame || typeof frame !== "object") return null;
    return {
      slot,
      assetId: String(frame.assetId || ""),
      screen: Number(frame.screen) || 0,
      width: Number(frame.width) || 0,
      height: Number(frame.height) || 0,
      file: `icons/${safeId}-${slot}.png`,
    };
  };
  return { id: safeId, on: one("on"), off: one("off"), mode: one(modeSlot) };
}