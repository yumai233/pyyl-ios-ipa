/** 颜色工具：唯一实现，画布 / 面板 / 测试共用。 */
export function isHex(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value.trim());
}

export function withAlpha(hex: string, alpha: number): string {
  const h = String(hex || '#000000').replace('#', '');
  if (h.length !== 6) return hex;
  const a = Math.round(Math.max(0, Math.min(1, alpha)) * 255)
    .toString(16)
    .padStart(2, '0');
  return `#${h}${a}`;
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

/** 两色线性混合：t=0 返回 a，t=1 返回 b。 */
export function mixHex(a: string, b: string, t: number): string {
  if (!isHex(a) || !isHex(b)) return a;
  const p = Math.max(0, Math.min(1, t));
  const pa = [1, 3, 5].map(i => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map(i => parseInt(b.slice(i, i + 2), 16));
  const out = pa.map((v, i) => clampByte(v + (pb[i] - v) * p));
  return `#${out.map(v => v.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

/** 把多个停靠点采样成 n 段，用于 App 的裁窗渐变。 */
export function gradientStops(stops: string[], n: number): string[] {
  if (!stops.length) return [];
  if (stops.length === 1 || n <= 1) return [stops[0]];
  return Array.from({length: n}, (_, i) => {
    const t = (i / (n - 1)) * (stops.length - 1);
    const lo = Math.floor(t);
    const hi = Math.min(stops.length - 1, lo + 1);
    return mixHex(stops[lo], stops[hi], t - lo);
  });
}
