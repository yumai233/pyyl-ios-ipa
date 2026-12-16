/* ============================================================
   StatusFramePlan.mjs — 状态帧（久坐 / UV / AQI / HRV / 风向）与状态图标的
   纯计算口径（FX-2627，App compilePipeline 与 Node 测试共用同一份实现）
   ------------------------------------------------------------
   以前这段算式埋在 app-rn/src/features/publish/compilePipeline.ts 里，
   Node 测试只能正则读源码；现在抽成纯函数：
     · statusFrameHeight：状态帧层按整框高（statusBoxH * scaleUnit）换算，
       普通图标集保持 0.72/0.28 文字槽口径；
     · stateIconFrameTarget / planStateIconFrame：状态图标同分辨率（ratio=1）
       直接透传源 PNG 字节（不改色/不重采样），跨分辨率才按比例缩放。
   不依赖 DOM / RN / Node Buffer —— 只通过参数注入 base64 解码与缩放函数。
   ============================================================ */

/** 图标集 / 状态帧层的目标帧高。 */
export function statusFrameHeight({ statusKind = false, box = null, iconScale = 1, declaredH = 0, scaleUnit = 1 } = {}) {
  const safeBox = box && typeof box === "object" ? box : {};
  const scale = Number(iconScale) || 1;
  const unit = Number(scaleUnit) > 0 ? Number(scaleUnit) : 1;
  const masterH = Math.min((Number(safeBox.h) || 0) * 0.72, (Number(safeBox.w) || 0) * 0.28) * scale;
  const statusBoxH = statusKind && Number(safeBox.h) > 0 ? Number(safeBox.h) * scale : 0;
  return Math.max(8, Math.round(
    statusBoxH > 0
      ? statusBoxH * unit
      : (declaredH > 0 ? declaredH : masterH) * unit,
  ));
}

/** 状态图标帧：同分辨率 ratio=1 透传；跨分辨率按目标屏/源屏比例算目标高。 */
export function stateIconFrameTarget(frame = null, screen = 0, dataUrlHeight = 1) {
  const native = Number(frame?.screen) || 0;
  const ratio = native > 0 && screen > 0 ? screen / native : 1;
  const ih = Number(frame?.height) || Number(dataUrlHeight) || 1;
  const targetH = Math.max(1, Math.round(ih * ratio));
  return { ratio, targetH, passthrough: Math.abs(ratio - 1) <= 1e-6 };
}

/**
 * 生成状态图标 extraFile 计划。
 * @param {object} args
 * @param {object} args.frame stateIconPlan 的 on/off frame（file/assetId/screen/width/height）
 * @param {string} args.dataUrl 源图 PNG data URL
 * @param {number} args.screen 目标屏宽
 * @param {number} [args.dataUrlHeight] 源图实际像素高（frame.height 缺失时兜底）
 * @param {(url:string)=>string} args.dataUrlBase64 取 data URL base64 段
 * @param {(text:string)=>Uint8Array} args.decodeBase64 base64 → 字节
 * @param {(frames:string[], targetH:number)=>Promise<string>} [args.normalize] 跨分辨率缩放（返回 data URL）
 */
export async function planStateIconFrame({
  frame = null,
  dataUrl = "",
  screen = 0,
  dataUrlHeight = 1,
  dataUrlBase64,
  decodeBase64,
  normalize = null,
} = {}) {
  if (!frame || !dataUrl) return null;
  const target = stateIconFrameTarget(frame, screen, dataUrlHeight);
  if (target.passthrough) {
    return {
      name: String(frame.file),
      bytes: decodeBase64(dataUrlBase64(String(dataUrl))),
      ratio: target.ratio,
      targetH: target.targetH,
      passthrough: true,
    };
  }
  if (typeof normalize !== "function") return null;
  const scaled = await normalize([String(dataUrl)], target.targetH);
  if (!scaled) return null;
  return {
    name: String(frame.file),
    bytes: decodeBase64(dataUrlBase64(String(scaled))),
    ratio: target.ratio,
    targetH: target.targetH,
    passthrough: false,
  };
}

export default { statusFrameHeight, stateIconFrameTarget, planStateIconFrame };
