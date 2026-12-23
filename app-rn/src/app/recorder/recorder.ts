/**
 * 开发者模式「记录模式」：
 *  · 悬浮球 + 红色手指轨迹（点击 / 单指拖动 / 双指都可见）；
 *  · 录制期间把触摸、页面切换、关键函数调用、网络请求、console 日志写成一份 JSON；
 *  · 停止后轨迹消失，日志落盘到 App 文档目录并同步一份到手机可访问目录（Android 下载 / iOS「文件」）。
 *
 * 约定：所有采集只在 recording=true 时工作；未开启记录模式时零订阅、零定时器、零网络。
 */
import {AppState, Dimensions, NativeModules, Share} from 'react-native';
import RNFS from 'react-native-fs';
import {kv} from '../../data/local/kv';
import {isIOS, osVersion} from '../../design/platform';

export const RECORD_MODE_KEY = 'settings:recordMode';
const LAST_LOG_KEY = 'settings:recordModeLastLog';

export type RecorderLogInfo = {
  name: string;
  path: string;
  localPath?: string;
  location: string;
  bytes: number;
  durationMs: number;
  eventCount: number;
  savedAt: number;
};

export type RecorderState = {
  enabled: boolean;
  recording: boolean;
  menuOpen: boolean;
  startedAt: number;
  now: number;
  eventCount: number;
  saving: boolean;
  lastLog: RecorderLogInfo | null;
};

export type TrailPoint = {x: number; y: number};
export type TrailStroke = {id: number; points: TrailPoint[]; endedAt: number};

type LogEvent = Record<string, unknown>;
type TouchLike = {identifier?: number | string; pageX?: number; pageY?: number; locationX?: number; locationY?: number};

const MAX_EVENTS = 60000;
const TRAIL_KEEP_MS = 4500;
const MOVE_LOG_MIN_MS = 45;
const MOVE_LOG_MIN_PX = 6;

let state: RecorderState = {
  enabled: false,
  recording: false,
  menuOpen: false,
  startedAt: 0,
  now: 0,
  eventCount: 0,
  saving: false,
  lastLog: null,
};
const listeners = new Set<() => void>();
let events: LogEvent[] = [];
let appVersionLabel = '';
let droppedEvents = 0;
let sessionSeq = 0;
let currentScreen = '';
let recordingStartedAt = 0;
let recordingFileName = '';
let recordingFilePath = '';
let hooksInstalled = false;
let persistTimer: ReturnType<typeof setInterval> | null = null;
let rawLogTimer: ReturnType<typeof setInterval> | null = null;
let rawEventsSinceFlush = 0;
const lastMoveLog = new Map<string, {t: number; x: number; y: number}>();
const activeTrails = new Map<string, TrailStroke>();
let finishedTrails: TrailStroke[] = [];

function emit() {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      /* 订阅者异常不影响记录 */
    }
  }
}

function setState(patch: Partial<RecorderState>) {
  let changed = false;
  for (const key of Object.keys(patch) as Array<keyof RecorderState>) {
    if (state[key] !== patch[key]) {
      changed = true;
      break;
    }
  }
  if (!changed) return;
  state = {...state, ...patch};
  emit();
}

export function subscribeRecorder(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getRecorderState(): RecorderState {
  return state;
}

function nowIso(ts = Date.now()): string {
  try {
    return new Date(ts).toISOString();
  } catch {
    return String(ts);
  }
}

function safeDetail(detail: unknown): unknown {
  if (detail === undefined || detail === null) return undefined;
  if (typeof detail === 'string') return detail.length > 500 ? `${detail.slice(0, 500)}…` : detail;
  if (typeof detail === 'number' || typeof detail === 'boolean') return detail;
  if (Array.isArray(detail)) return detail.slice(0, 20).map(safeDetail);
  if (typeof detail === 'object') {
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [k, v] of Object.entries(detail as Record<string, unknown>)) {
      if (count >= 24) break;
      if (typeof v === 'function' || typeof v === 'symbol' || typeof v === 'bigint') continue;
      if (v === undefined) continue;
      out[k] = safeDetail(v);
      count += 1;
    }
    return out;
  }
  return String(detail).slice(0, 200);
}

function pushEvent(event: LogEvent) {
  if (!state.recording) return;
  if (events.length >= MAX_EVENTS) {
    droppedEvents += 1;
    return;
  }
  events.push(event);
  rawEventsSinceFlush += 1;
  if (rawEventsSinceFlush >= 20) {
    rawEventsSinceFlush = 0;
    flushRawLog();
  }
  const count = events.length;
  if (count % 20 === 0 || count < 6) setState({eventCount: count});
}

function ensureHooks() {
  if (hooksInstalled) return;
  hooksInstalled = true;

  /* console 原文捕获（保留原行为；仅在录制中记录） */
  const g = console as unknown as Record<string, (...args: unknown[]) => void>;
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    const orig = g[level]?.bind(console);
    if (typeof orig !== 'function') continue;
    g[level] = (...args: unknown[]) => {
      try {
        if (state.recording) {
          pushEvent({
            t: Date.now(),
            kind: 'console',
            level,
            text: args
              .map(a => {
                try {
                  if (typeof a === 'string') return a;
                  if (a instanceof Error) return `${a.name}: ${a.message}`;
                  return JSON.stringify(safeDetail(a));
                } catch {
                  return String(a);
                }
              })
              .join(' ')
              .slice(0, 800),
          });
        }
      } catch {
        /* 记录失败不影响业务日志 */
      }
      return orig(...args);
    };
  }

  /* fetch 请求/响应摘要 */
  const gAny = globalThis as unknown as {fetch?: typeof fetch};
  if (typeof gAny.fetch === 'function') {
    const origFetch = gAny.fetch.bind(globalThis);
    gAny.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const t0 = Date.now();
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : String((input as Request)?.url || '');
      const method = String(init?.method || (typeof input === 'object' && input && 'method' in input ? (input as Request).method : 'GET') || 'GET').toUpperCase();
      try {
        const res = await origFetch(input as never, init as never);
        if (state.recording) {
          pushEvent({
            t: t0,
            kind: 'fetch',
            url: url.slice(0, 260),
            method,
            status: res.status,
            ok: res.ok,
            ms: Date.now() - t0,
          });
        }
        return res;
      } catch (error) {
        if (state.recording) {
          pushEvent({
            t: t0,
            kind: 'fetch',
            url: url.slice(0, 260),
            method,
            error: String((error as Error)?.message || error).slice(0, 200),
            ms: Date.now() - t0,
          });
        }
        throw error;
      }
    };
  }

  /* 未捕获错误 */
  const errorUtils = (globalThis as unknown as {ErrorUtils?: {getGlobalHandler?: () => ((e: Error, fatal?: boolean) => void) | undefined; setGlobalHandler?: (fn: (e: Error, fatal?: boolean) => void) => void}}).ErrorUtils;
  if (errorUtils?.getGlobalHandler && errorUtils?.setGlobalHandler) {
    const prev = errorUtils.getGlobalHandler();
    errorUtils.setGlobalHandler((error: Error, fatal?: boolean) => {
      try {
        if (state.recording) {
          pushEvent({
            t: Date.now(),
            kind: 'error',
            fatal: fatal === true,
            message: String(error?.message || error || 'unknown').slice(0, 500),
            stack: String(error?.stack || '').slice(0, 1000),
          });
        }
      } catch {
        /* 忽略 */
      }
      if (typeof prev === 'function') prev(error, fatal);
    });
  }

  try {
    AppState.addEventListener('change', next => {
      if (state.recording) pushEvent({t: Date.now(), kind: 'appstate', state: next});
    });
  } catch {
    /* 忽略 */
  }
}

function resetTrails() {
  activeTrails.clear();
  finishedTrails = [];
}

function touchIdOf(touch: TouchLike, fallback: number): string {
  const id = touch?.identifier;
  return id === undefined || id === null ? `p${fallback}` : `t${String(id)}`;
}

function coordinatesOf(touch: TouchLike, offset: {x: number; y: number}): {x: number; y: number} {
  const rawX = Number(touch?.pageX ?? touch?.locationX ?? 0);
  const rawY = Number(touch?.pageY ?? touch?.locationY ?? 0);
  return {
    x: Math.round(Math.max(0, rawX - offset.x) * 10) / 10,
    y: Math.round(Math.max(0, rawY - offset.y) * 10) / 10,
  };
}

function recordTrailPoint(id: string, x: number, y: number, ts: number) {
  if (!state.recording) return;
  const stroke = activeTrails.get(id);
  const points = stroke?.points;
  const last = points?.[points.length - 1];
  if (last && Math.hypot(x - last.x, y - last.y) < 1.2) return;
  if (stroke) {
    stroke.points.push({x, y});
    if (stroke.points.length > 1200) stroke.points.shift();
  }
  const prev = lastMoveLog.get(id);
  const farEnough = !prev || Math.hypot(x - prev.x, y - prev.y) >= MOVE_LOG_MIN_PX;
  if (!prev || ts - prev.t >= MOVE_LOG_MIN_MS || farEnough) {
    lastMoveLog.set(id, {t: ts, x, y});
    pushEvent({t: ts, kind: 'touch', action: 'move', id, x, y});
  }
}

export type TouchCapture = {
  touches?: TouchLike[];
  changedTouches?: TouchLike[];
};

export function recorderTouchStart(e: TouchCapture, offset: {x: number; y: number}) {
  if (!state.recording) return;
  const ts = Date.now();
  const list = (e.changedTouches?.length ? e.changedTouches : e.touches) || [];
  (e.touches || []).forEach((touch, index) => {
    const id = touchIdOf(touch, index);
    if (!activeTrails.has(id)) {
      const {x, y} = coordinatesOf(touch, offset);
      activeTrails.set(id, {id: Date.now() + index, points: [{x, y}], endedAt: 0});
    }
  });
  list.forEach((touch, index) => {
    const id = touchIdOf(touch, index);
    const {x, y} = coordinatesOf(touch, offset);
    if (!activeTrails.has(id)) activeTrails.set(id, {id: Date.now() + index, points: [{x, y}], endedAt: 0});
    pushEvent({t: ts, kind: 'touch', action: 'down', id, x, y, fingers: e.touches?.length || 1});
  });
}

export function recorderTouchMove(e: TouchCapture, offset: {x: number; y: number}) {
  if (!state.recording) return;
  const ts = Date.now();
  (e.touches || []).forEach((touch, index) => {
    const id = touchIdOf(touch, index);
    const {x, y} = coordinatesOf(touch, offset);
    if (!activeTrails.has(id)) activeTrails.set(id, {id: Date.now() + index, points: [{x, y}], endedAt: 0});
    recordTrailPoint(id, x, y, ts);
  });
}

export function recorderTouchEnd(e: TouchCapture, offset: {x: number; y: number}, cancelled = false) {
  if (!state.recording) return;
  const ts = Date.now();
  const list = (e.changedTouches?.length ? e.changedTouches : e.touches) || [];
  list.forEach((touch, index) => {
    const id = touchIdOf(touch, index);
    const {x, y} = coordinatesOf(touch, offset);
    const active = activeTrails.get(id);
    if (active) {
      active.endedAt = ts;
      finishedTrails.push(active);
      activeTrails.delete(id);
    }
    lastMoveLog.delete(id);
    pushEvent({
      t: ts,
      kind: 'touch',
      action: cancelled ? 'cancel' : 'up',
      id,
      x,
      y,
      fingers: e.touches?.length || 0,
    });
  });
}

export function recorderTrails(): TrailStroke[] {
  if (!state.recording) return [];
  const now = Date.now();
  finishedTrails = finishedTrails.filter(item => now - item.endedAt <= TRAIL_KEEP_MS);
  return [...Array.from(activeTrails.values()), ...finishedTrails];
}

export function pruneTrails(now = Date.now()): void {
  finishedTrails = finishedTrails.filter(item => now - item.endedAt <= TRAIL_KEEP_MS);
}

export function recordScreen(screen: string) {
  const name = String(screen || '').trim().slice(0, 80);
  if (!name) return;
  currentScreen = name;
  if (state.recording) pushEvent({t: Date.now(), kind: 'nav', screen: name});
}

/** 记录一次函数调用；detail 只放短字段，避免把整份设计稿写进日志。 */
export function traceFunction(name: string, detail?: unknown) {
  if (!state.recording) return;
  pushEvent({t: Date.now(), kind: 'fn', name: String(name || '').slice(0, 120), detail: safeDetail(detail)});
}

export function traceAction(action: string, detail?: unknown) {
  if (!state.recording) return;
  pushEvent({t: Date.now(), kind: 'action', action: String(action || '').slice(0, 100), detail: safeDetail(detail)});
}

function freshSessionMeta() {
  const dims = Dimensions.get('window');
  return {
    schema: 'pyyl.record-mode.v1',
    appSession: sessionSeq,
    platform: isIOS ? 'ios' : 'android',
    platformVersion: osVersion,
    screen: currentScreen,
    window: {width: Math.round(dims.width), height: Math.round(dims.height), scale: dims.scale, fontScale: dims.fontScale},
    startedAt: recordingStartedAt,
    startedAtIso: nowIso(recordingStartedAt),
  };
}

function flushRawLog() {
  if (!state.recording || !recordingFilePath || !events.length) return;
  const text = events.map(item => JSON.stringify(item)).join('\n');
  /* 覆盖写当前完整事件流，崩溃时也至少拿到已经 flush 的部分。 */
  try {
    void RNFS.writeFile(recordingFilePath, text, 'utf8').catch(() => {});
  } catch {
    /* 忽略 */
  }
}

function startTimers() {
  stopTimers();
  persistTimer = setInterval(() => {
    if (!state.recording) return;
    setState({now: Date.now()});
  }, 500);
  rawLogTimer = setInterval(() => flushRawLog(), 1200);
}

function stopTimers() {
  if (persistTimer) clearInterval(persistTimer);
  if (rawLogTimer) clearInterval(rawLogTimer);
  persistTimer = null;
  rawLogTimer = null;
}

function timestampName(ts: number): string {
  const d = new Date(ts);
  const p = (n: number, len = 2) => String(n).padStart(len, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function setRecorderAppVersion(version: string): void {
  appVersionLabel = String(version || '').slice(0, 32);
}

export async function hydrateRecorder(): Promise<void> {
  ensureHooks();
  try {
    const enabled = (await kv.get<boolean>(RECORD_MODE_KEY)) === true;
    setState({enabled});
  } catch {
    /* 忽略 */
  }
  try {
    const last = await kv.get<RecorderLogInfo>(LAST_LOG_KEY);
    if (last && typeof last === 'object' && last.path) setState({lastLog: last});
  } catch {
    /* 忽略 */
  }
}

export async function setRecordModeEnabled(next: boolean): Promise<void> {
  ensureHooks();
  if (!next && state.recording) {
    await stopRecording();
  }
  setState({enabled: next === true, menuOpen: next === true ? state.menuOpen : false});
  try {
    await kv.set(RECORD_MODE_KEY, next === true);
  } catch {
    /* 忽略 */
  }
}

export function readRecordModeEnabled(): Promise<boolean> {
  return kv
    .get<boolean>(RECORD_MODE_KEY)
    .then(v => v === true)
    .catch(() => false);
}

export function setRecorderMenuOpen(open: boolean): void {
  setState({menuOpen: open === true});
}

export function startRecording(): void {
  ensureHooks();
  if (state.recording) return;
  sessionSeq += 1;
  events = [];
  droppedEvents = 0;
  rawEventsSinceFlush = 0;
  lastMoveLog.clear();
  resetTrails();
  const ts = Date.now();
  recordingStartedAt = ts;
  recordingFileName = `pyyl-record-${timestampName(ts)}.json`;
  recordingFilePath = `${RNFS.DocumentDirectoryPath}/pyyl-recordings/${recordingFileName}`;
  try {
    void RNFS.mkdir(`${RNFS.DocumentDirectoryPath}/pyyl-recordings`).catch(() => {});
  } catch {
    /* 忽略 */
  }
  setState({recording: true, startedAt: ts, now: ts, eventCount: 0, menuOpen: false, saving: false});
  pushEvent({t: ts, kind: 'session', action: 'start', meta: freshSessionMeta()});
  startTimers();
  flushRawLog();
}

export async function stopRecording(): Promise<RecorderLogInfo | null> {
  if (!state.recording) return state.lastLog;
  const endedAt = Date.now();
  const durationMs = Math.max(0, endedAt - recordingStartedAt);
  pushEvent({t: endedAt, kind: 'session', action: 'stop', durationMs, eventCount: events.length});
  stopTimers();
  const finalEvents = events.slice();
  const meta = freshSessionMeta();
  resetTrails();
  lastMoveLog.clear();
  setState({recording: false, now: endedAt, eventCount: finalEvents.length, saving: true});
  const payload = {
    ...meta,
    appVersion: appVersionLabel,
    endedAt,
    endedAtIso: nowIso(endedAt),
    durationMs,
    summary: {
      events: finalEvents.length,
      droppedEvents,
      touches: finalEvents.filter(e => e.kind === 'touch').length,
      functions: finalEvents.filter(e => e.kind === 'fn').length,
      fetches: finalEvents.filter(e => e.kind === 'fetch').length,
      console: finalEvents.filter(e => e.kind === 'console').length,
      screens: finalEvents.filter(e => e.kind === 'nav').length,
    },
    events: finalEvents,
  };
  const json = JSON.stringify(payload, null, 1);
  const fileName = recordingFileName || `pyyl-record-${timestampName(endedAt)}.json`;
  const localPath = recordingFilePath || `${RNFS.DocumentDirectoryPath}/pyyl-recordings/${fileName}`;
  let location = 'App 文档/pyyl-recordings';
  let finalPath = localPath;
  try {
    const dir = `${RNFS.DocumentDirectoryPath}/pyyl-recordings`;
    if (!(await RNFS.exists(dir))) await RNFS.mkdir(dir);
    await RNFS.writeFile(localPath, json, 'utf8');
    const native = (NativeModules as unknown as {PyylMediaExport?: {saveFile?: (sourcePath: string, displayName: string) => Promise<{path?: string; uri?: string; name?: string; location?: string}>}}).PyylMediaExport;
    if (native && typeof native.saveFile === 'function') {
      try {
        const saved = await native.saveFile(localPath, fileName);
        if (saved?.path) finalPath = String(saved.path);
        if (saved?.location) location = String(saved.location);
      } catch {
        /* 原生另存失败仍保留 App 文档目录里的日志 */
      }
    }
  } catch {
    /* 写文件失败时仍保留内存里的最后日志 */
  }
  const info: RecorderLogInfo = {
    name: fileName,
    path: finalPath,
    localPath,
    location,
    bytes: json.length,
    durationMs,
    eventCount: finalEvents.length,
    savedAt: endedAt,
  };
  try {
    await kv.set(LAST_LOG_KEY, info);
  } catch {
    /* 忽略 */
  }
  setState({lastLog: {...info}, saving: false});
  events = [];
  return info;
}

export async function shareLastLog(): Promise<void> {
  const info = state.lastLog;
  if (!info) throw new Error('还没有保存过录制日志');
  const localPath = info.localPath || info.path;
  const native = (NativeModules as unknown as {PyylMediaExport?: {shareFile?: (sourcePath: string, displayName: string) => Promise<unknown>}}).PyylMediaExport;
  if (native && typeof native.shareFile === 'function') {
    try {
      await native.shareFile(localPath, info.name);
      return;
    } catch {
      /* 原生分享不可用时退回 RN 系统分享 */
    }
  }
  const fileUri = localPath.startsWith('file://') ? localPath : `file://${localPath}`;
  if (isIOS) {
    await Share.share({title: info.name, url: fileUri});
    return;
  }
  await Share.share({
    title: info.name,
    message: `引力表盘录制日志：${info.path}\n应用内位置：${info.location}`,
  });
}

export async function exportLastLogWithPicker(): Promise<{name: string} | null> {
  const info = state.lastLog;
  if (!info) throw new Error('还没有保存过录制日志');
  const localPath = info.localPath || info.path;
  let picker: {saveDocuments?: (opts: Record<string, unknown>) => Promise<unknown>} | null = null;
  try {
    picker = require('@react-native-documents/picker');
  } catch {
    picker = null;
  }
  if (!picker || typeof picker.saveDocuments !== 'function') {
    await Share.share({title: info.name, message: `录制日志位置：${localPath}`});
    return null;
  }
  const localUri = localPath.startsWith('file://') ? localPath : `file://${localPath}`;
  await picker.saveDocuments({
    sourceUris: [localUri],
    fileName: info.name,
    mimeType: 'application/json',
    copy: true,
  });
  return {name: info.name};
}