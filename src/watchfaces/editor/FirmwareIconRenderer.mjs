/* ============================================================
   FirmwareIconRenderer — G34G：固件图标只按真实帧画（电量 / 天气 / 状态 / UV·AQI·久坐）
   ------------------------------------------------------------
   固件图标的唯一形态是**帧**：
     · 电量 `battery_icon_dir`：12 帧（00 充电 / 01 空 / 02–11 = 10%…100%）；
     · 天气 `weather_icon_dir` / `weather_dark_icon_dir`：41 帧 × 日/夜；
     · 状态 `bluetooth_icon/no_disturb_icon`：on/off 两帧；
     · 久坐 / UV / AQI：各自的状态帧（帧数/索引由 `StateFrames.mjs` 唯一给出）。
   预览与编译必须取**同一套帧**；缺帧返回 `FIRMWARE_ICON_FRAMES_MISSING`，
   绝不退回矢量圆点/几何图形。

   本模块只做三件事（纯函数，不碰 DOM）：
     1. `batteryFrameIndex()` / `stateFrameIndexOf()`：选择索引（与编译/固件同一算式）；
     2. `layoutFirmwareIcon()`：帧的整数目标盒（可选 stretch/contain）；
     3. `renderFirmwareIcon()`：只 `drawImage`。
   ============================================================ */

import { batteryStateOf } from "./DesignSample.mjs";
import { stateFrameIndex, stateFrameCount } from "./StateFrames.mjs";
import { WEATHER_FRAME_COUNT } from "./WeatherIconFrames.mjs";

export const FIRMWARE_ICON_FRAMES_MISSING = "FIRMWARE_ICON_FRAMES_MISSING";

const finite = (value) => Number.isFinite(Number(value));

/** 电量 12 帧索引（与 `DesignSample.batteryStateOf` / 预览 / 编译同一份）。 */
export function batteryFrameIndex(percent, charging = false) {
  return batteryStateOf(percent, charging);
}

/** 状态帧索引（久坐 0–6 / UV / AQI …）—— 帧数与索引只在 StateFrames 定义一份。 */
export function stateFrameIndexOf(kind, sample) {
  return { index: stateFrameIndex(kind, sample), count: stateFrameCount(kind) };
}

export function weatherFrameCount() {
  return WEATHER_FRAME_COUNT;
}

function frameAt(frames, index) {
  if (!frames) return null;
  if (typeof frames.get === "function") return frames.get(Number(index)) || frames.get(String(index)) || null;
  return Array.isArray(frames) ? frames[Number(index)] || null : null;
}

function frameSize(frame) {
  const width = Math.round(Number(frame?.width) || 0);
  const height = Math.round(Number(frame?.height) || 0);
  return width > 0 && height > 0 ? { width, height } : null;
}

/**
 * 选一帧并按目标盒排版（整数坐标；stretch 撑满盒，contain 等比居中）。
 * @returns {{ok:true, x:number,y:number,w:number,h:number, frame, index:number}
 *          |{ok:false, code:string, message:string, index:number}}
 */
export function layoutFirmwareIcon({ frames, index, box, fit = "stretch" } = {}) {
  const sized = frameSize(frameAt(frames, index));
  if (!sized) {
    return { ok: false, code: FIRMWARE_ICON_FRAMES_MISSING, index, message: `缺帧：index=${index}` };
  }
  if (!box || !["x", "y", "w", "h"].every((axis) => finite(box[axis]))) {
    return { ok: false, code: FIRMWARE_ICON_FRAMES_MISSING, index, message: "box 不是四个有限数字" };
  }
  if (fit === "contain") {
    const scale = Math.min(Number(box.w) / sized.width, Number(box.h) / sized.height);
    const w = Math.max(1, Math.round(sized.width * scale));
    const h = Math.max(1, Math.round(sized.height * scale));
    return {
      ok: true, index,
      x: Math.round(Number(box.x) + (Number(box.w) - w) / 2),
      y: Math.round(Number(box.y) + (Number(box.h) - h) / 2),
      w, h,
      frame: frameAt(frames, index),
    };
  }
  return {
    ok: true, index,
    x: Math.round(Number(box.x)), y: Math.round(Number(box.y)),
    w: Math.round(Number(box.w)), h: Math.round(Number(box.h)),
    frame: frameAt(frames, index),
  };
}

/** 只贴帧（`drawImage`），不画任何矢量。 */
export function renderFirmwareIcon(ctx, spec = {}) {
  const layout = layoutFirmwareIcon(spec);
  if (!layout.ok) return layout;
  const image = layout.frame?.image || layout.frame;
  if (!ctx || !image) return { ...layout, painted: 0 };
  ctx.drawImage(image, layout.x, layout.y, layout.w, layout.h);
  return { ...layout, painted: 1 };
}
