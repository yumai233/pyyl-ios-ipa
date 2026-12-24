/**
 * FX-2760（编辑器稳定性第 2 轮）：拖动渲染/手势诊断开关与计数器。
 * FX-2762（第 4 轮）：增加结构化事件环（gesture / selection / render），默认关闭；
 *   关闭时 recordEditorEvent 只做一次布尔判断，不分配日志对象；事件内容统一脱敏、限长、限条数，
 *   绝不记录凭据、用户原图、完整 base64 / data URL 或无关个人信息。
 *
 * 用法：
 *   setEditorDiagnosticsEnabled(true)
 *   ...操作...
 *   editorDiagnosticsSnapshot() / editorDiagnosticEvents()
 */

const METRIC_NAMES = [
  'drag_render_requests',
  'drag_render_calls',
  'drag_render_dedupe',
  'drag_cache_hits',
  'drag_cache_misses',
  'drag_cache_puts',
  'drag_cache_evictions',
  'drag_cache_skipped_too_large',
  'drag_stale_dropped',
  'drag_preheat_scheduled',
  'drag_preheat_rendered',
  'drag_start',
  'drag_commit',
  'drag_cancel',
  'drag_fail',
  'drag_wait_ms',
  'drag_wait_samples',
  'drag_settle_ms',
  'drag_settle_samples',
];

export const EDITOR_DIAGNOSTIC_EVENT_TYPES = [
  'gesture.begin',
  'gesture.update',
  'gesture.end',
  'gesture.commit',
  'gesture.cancel',
  'gesture.error',
  'selection.hit',
  'selection.miss',
  'render.request',
  'render.ready',
  'render.shown',
  'render.discard',
];

export const EDITOR_DIAGNOSTIC_EVENT_LIMIT = 400;
const EVENT_STRING_MAX = 360;
const EVENT_STACK_MAX = 900;
const SENSITIVE_KEY = /(token|secret|password|passwd|cookie|authorization|credential|base64|data_?url|open_?id|user_?id|phone|email|avatar)/i;
const DROP_KEY = /(^|_)(uri|image|photo|raw|srcuri|source)(_|$)/i;

let enabled = false;
let sink = null;
let eventSink = null;
let counters = Object.create(null);
let last = Object.create(null);
let events = [];
let eventSeq = 0;

function blank() {
  const out = {};
  for (const name of METRIC_NAMES) out[name] = 0;
  return out;
}
counters = blank();
last = blank();

function sanitizeString(value, maxLen = EVENT_STRING_MAX) {
  const text = String(value ?? '');
  if (/^data:/i.test(text) || /;base64,/i.test(text)) return '[redacted-data]';
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen)}…`;
}

function sanitizeValue(value, key = '', depth = 0) {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (key && SENSITIVE_KEY.test(key)) return undefined;
    return sanitizeString(value, /stack/i.test(key) ? EVENT_STACK_MAX : EVENT_STRING_MAX);
  }
  if (value instanceof Error) {
    return {name: value.name, message: sanitizeString(value.message), stack: sanitizeString(value.stack || '', EVENT_STACK_MAX)};
  }
  if (depth >= 3) return undefined;
  if (Array.isArray(value)) {
    return value.slice(0, 20).map(item => sanitizeValue(item, key, depth + 1)).filter(item => item !== undefined);
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 40)) {
      if (SENSITIVE_KEY.test(k) || DROP_KEY.test(k) || /image|photo/i.test(k)) continue;
      const clean = sanitizeValue(v, k, depth + 1);
      if (clean !== undefined) out[k] = clean;
    }
    return out;
  }
  return undefined;
}

export function setEditorDiagnosticsEnabled(next) {
  const want = Boolean(next);
  if (want && !enabled) {
    counters = blank();
    last = Object.create(null);
    events = [];
    eventSeq = 0;
  }
  enabled = want;
  if (!want) {
    events = [];
    eventSeq = 0;
    eventSink = null;
  }
}

export function isEditorDiagnosticsEnabled() {
  return enabled;
}

/** 可选：把每次指标回调给外部（测试/开发面板）；传 null 取消。 */
export function setEditorDiagnosticsSink(next) {
  sink = typeof next === 'function' ? next : null;
}

/** 可选：结构化事件回调（只在诊断开启时触发）；传 null 取消。 */
export function setEditorDiagnosticsEventSink(next) {
  eventSink = typeof next === 'function' ? next : null;
}

export function recordEditorMetric(name, value = 1, extra) {
  if (!enabled) return;
  if (!(name in counters)) counters[name] = 0;
  const n = Number(value);
  if (Number.isFinite(n)) counters[name] += n;
  last[name] = Number.isFinite(n) ? n : value;
  if (extra !== undefined) last[`${name}_extra`] = extra;
  try {
    sink?.(name, n, extra);
  } catch {
    /* 诊断回调失败不能影响手势/渲染 */
  }
}

export function recordEditorWait(name, ms) {
  if (!enabled) return;
  const n = Math.max(0, Number(ms) || 0);
  recordEditorMetric(`${name}_ms`, n);
  recordEditorMetric(`${name}_samples`, 1);
  last[`${name}_ms_last`] = n;
}

export function recordEditorEvent(type, data) {
  if (!enabled) return;
  const cleanType = sanitizeString(type, 64);
  if (!cleanType) return;
  const payload = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  const clean = sanitizeValue(payload, '', 0);
  const record = {
    seq: (eventSeq += 1),
    t: Date.now(),
    type: cleanType,
    ...(clean && typeof clean === 'object' && !Array.isArray(clean) ? clean : {}),
  };
  events.push(record);
  if (events.length > EDITOR_DIAGNOSTIC_EVENT_LIMIT) {
    events.splice(0, events.length - EDITOR_DIAGNOSTIC_EVENT_LIMIT);
  }
  try {
    eventSink?.(record);
  } catch {
    /* 诊断回调失败不能影响手势/渲染 */
  }
}

export function editorDiagnosticEvents(type) {
  const filter = type ? String(type) : '';
  const list = filter ? events.filter(item => item.type === filter) : events;
  return list.map(item => ({...item}));
}

export function editorDiagnosticsSnapshot() {
  return {
    enabled,
    counters: {...counters},
    last: {...last},
    eventCount: events.length,
    eventLimit: EDITOR_DIAGNOSTIC_EVENT_LIMIT,
  };
}

export function resetEditorDiagnostics() {
  counters = blank();
  last = Object.create(null);
  events = [];
  eventSeq = 0;
}