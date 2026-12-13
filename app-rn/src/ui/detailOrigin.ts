/**
 * detailOrigin.ts —— 首页点卡片时记下封面的屏幕矩形（详情页做「从哪来到哪去」的起点）
 *
 * 站长 2026-12-14：「跟 Link 那种从哪来到哪去的打开动画不一样，必须解决，而且不能闪。」
 * 卡片按下时量一次封面位置；详情页用它把封面从卡片位置放大到自己封面位置。
 */
export type DetailOrigin = {
  x: number;
  y: number;
  w: number;
  h: number;
  coverUrl?: string;
  palette?: [string, string];
  seed?: string;
};

let origin: DetailOrigin | null = null;

export function setDetailOrigin(next: DetailOrigin | null) {
  origin = next;
}

export function getDetailOrigin(): DetailOrigin | null {
  return origin;
}

export function clearDetailOrigin() {
  origin = null;
}
