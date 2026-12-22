/**
 * FX-2712：全屏连接舞台布局（纯函数，可被 Jest/Node 直接验证）。
 *
 * 目标：机模中心放在状态栏以下「可用高度」的约 38%–40%，设备名/识别码/状态/按钮
 * 作为一组紧跟机模下方居中；底部留出安全区和底栏空间，小屏（360×640）到大屏（412×915）
 * 都不溢出、不裁切。
 */
export const CONNECT_STAGE_CENTER_RATIO = 0.39;
export const CONNECT_STAGE_DETAILS_GAP = 16;
/** 设备名 + 识别码 + 状态行 + 停止连接按钮 的估算整组高度（含间距）。 */
export const CONNECT_STAGE_DETAILS_HEIGHT = 196;

export type ConnectStageLayoutInput = {
  height: number;
  insetTop?: number;
  insetBottom?: number;
  watchSize: number;
  detailsHeight?: number;
  gap?: number;
};

export type ConnectStageLayout = {
  centerY: number;
  detailsTop: number;
  usableHeight: number;
  ratio: number;
};

export function connectStageLayout({
  height,
  insetTop = 0,
  insetBottom = 0,
  watchSize,
  detailsHeight = CONNECT_STAGE_DETAILS_HEIGHT,
  gap = CONNECT_STAGE_DETAILS_GAP,
}: ConnectStageLayoutInput): ConnectStageLayout {
  const h = Math.max(1, Number(height) || 1);
  const top = Math.max(0, Number(insetTop) || 0);
  const bottom = Math.max(0, Number(insetBottom) || 0);
  const size = Math.max(1, Number(watchSize) || 1);
  const usableHeight = Math.max(1, h - top - bottom);
  const rawCenter = top + usableHeight * CONNECT_STAGE_CENTER_RATIO;
  const minCenter = top + size / 2 + 12;
  /* 底部必须留出安全区 + 整组详情，不被底栏/屏幕底裁切。 */
  const maxCenter = h - bottom - detailsHeight - size / 2 - gap - 12;
  const centerY = Math.round(Math.min(Math.max(rawCenter, minCenter), Math.max(minCenter, maxCenter)));
  return {
    centerY,
    detailsTop: Math.round(centerY + size / 2 + gap),
    usableHeight,
    ratio: CONNECT_STAGE_CENTER_RATIO,
  };
}