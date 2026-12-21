/**
 * beijingTime.ts —— 全 App 诊断日志 / 面包屑统一显示北京时间（UTC+8）。
 *
 * 站长 2026-12-21：「面包屑、日志这边时间和当前北京时间完全对不上」。
 * 以前面包屑直接写 `new Date().toISOString()`（UTC 带 Z），诊断页也原样显示；
 * 北京时间 01:05 在日志里变成前一天 17:05。这里只做一件事：把时间戳固定按
 * Asia/Shanghai（UTC+8，无夏令时）格式化，不依赖设备时区设置。
 */
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

type TimeInput = Date | number | string | null | undefined;

function toMs(input: TimeInput): number {
  if (input instanceof Date) return input.getTime();
  if (typeof input === 'number') return input;
  if (typeof input === 'string' && input.trim()) {
    const ms = Date.parse(input);
    if (Number.isFinite(ms)) return ms;
  }
  return NaN;
}

function shifted(input: TimeInput): Date | null {
  const ms = toMs(input);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + BEIJING_OFFSET_MS);
}

const pad = (n: number, len = 2) => String(n).padStart(len, '0');

/** `YYYY-MM-DD HH:mm:ss`（`millis: true` 时带 `.SSS`），固定北京时间。 */
export function formatBeijingTime(input: TimeInput = new Date(), options: {millis?: boolean} = {}): string {
  const d = shifted(input);
  if (!d) return '';
  const base = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  return options.millis ? `${base}.${pad(d.getUTCMilliseconds(), 3)}` : base;
}

/** `HH:mm:ss`，固定北京时间。 */
export function formatBeijingClock(input: TimeInput = new Date()): string {
  const d = shifted(input);
  if (!d) return '';
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

/** `YYYY-MM-DD`，固定北京时间。 */
export function formatBeijingDate(input: TimeInput = new Date()): string {
  const d = shifted(input);
  if (!d) return '';
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** 旧面包屑行是 `2026-12-20T17:04:53.580Z label`（UTC）——读回/显示前统一换成北京时间。 */
export function normalizeBeijingCrumbLine(line: string): string {
  const text = String(line || '');
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)\s*(.*)$/.exec(text);
  if (!m) return text;
  const formatted = formatBeijingTime(m[1], {millis: true});
  if (!formatted) return text;
  return m[2] ? `${formatted} ${m[2]}` : formatted;
}
