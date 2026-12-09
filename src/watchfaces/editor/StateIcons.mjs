/* ============================================================
   FX-1520m · 固件状态图标（蓝牙 / 勿扰）的唯一契约
   ------------------------------------------------------------
   官方键（CorosLink `electron/watchfaceCompiler/fields.ts`）：
     bluetooth : bluetooth_icon_pos + bluetooth_icon      / bluetooth_off_icon
     no_disturb: no_disturb_icon_pos + no_disturb_icon    / no_disturb_off_icon
   固件按状态贴两张 PNG（on / off），我们只存原图与位置。
   `binding.state` 只决定预览画哪一帧（0=on / 1=off），不上表。
   ============================================================ */

export const STATE_ICON_KINDS = Object.freeze(["bluetooth", "no_disturb"]);

export const STATE_ICON_DEFS = Object.freeze({
  bluetooth: { pos: "bluetooth_icon_pos", on: "bluetooth_icon", off: "bluetooth_off_icon" },
  no_disturb: { pos: "no_disturb_icon_pos", on: "no_disturb_icon", off: "no_disturb_off_icon" },
});

/** 组件 → 两张图在包内的名字（编译与发布共用这一份，绝不各算一套）。 */
export function stateIconPlan(component) {
  const safeId = String(component?.id || "stateIcon").replace(/[^A-Za-z0-9_-]/g, "");
  const frames = component?.binding?.frames && typeof component.binding.frames === "object" ? component.binding.frames : {};
  const one = (slot) => {
    const frame = frames[slot];
    if (!frame || typeof frame !== "object") return null;
    return {
      slot,
      assetId: String(frame.assetId || ""),
      screen: Number(frame.screen) || 0,
      width: Number(frame.width) || 0,
      height: Number(frame.height) || 0,
      file: `icons/${safeId}-${slot}.png`,
    };
  };
  return { id: safeId, on: one("on"), off: one("off") };
}
