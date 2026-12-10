/**
 * barTone.ts —— 底栏「智能反色」的最小实现（FX-2162）。
 *
 * 站长 2026-12-10：「它还有智能反射，会根据画面上的内容智能调节图标跟字体的颜色」。
 *
 * 做法：**由页面声明自己的底色**（而不是每帧去截屏取样 —— 那正是卡顿的来源）。
 * 页面在根节点调用 `setTabBarTone(toneFromColor(bg))`，底栏订阅后切换：
 *   · light：浅色底 → 深色图标 / 文字（默认）；
 *   · dark ：深色底 → 白色图标 / 文字 + 深色玻璃。
 * 目前所有页面都是浅色底，所以默认 light；将来出现深色页（全屏图片、深色专题）直接调用即可。
 */

export type BarTone = 'light' | 'dark';

let current: BarTone = 'light';
const listeners = new Set<(tone: BarTone) => void>();

export function getTabBarTone(): BarTone {
  return current;
}

export function setTabBarTone(next: BarTone): void {
  if (next === current) return;
  current = next;
  listeners.forEach(fn => {
    try {
      fn(current);
    } catch {
      /* 单个订阅者出错不影响其它 */
    }
  });
}

export function subscribeTabBarTone(fn: (tone: BarTone) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** #RRGGBB / #RGB → 'light' | 'dark'（按 WCAG 相对亮度的简化版）。 */
export function toneFromColor(hex: string): BarTone {
  const text = String(hex || '').trim();
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text);
  if (!m) return 'light';
  let value = m[1];
  if (value.length === 3) value = value.split('').map(c => c + c).join('');
  const r = parseInt(value.slice(0, 2), 16) / 255;
  const g = parseInt(value.slice(2, 4), 16) / 255;
  const b = parseInt(value.slice(4, 6), 16) / 255;
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const luminance = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return luminance < 0.42 ? 'dark' : 'light';
}
