/**
 * 开发者模式「记录模式」：
 *  · 悬浮球 + 红色手指轨迹（点击 / 单指拖动 / 双指都可见）；
 *  · 录制期间把触摸、页面切换、关键函数调用、网络请求、console 日志写成一份 JSON；
 *  · 停止后轨迹消失，日志落盘到 App 文档目录并同步一份到手机可访问目录（Android 下载 / iOS「文件」）。
 *
 * 约定：所有采集只在 recording=true 时工作；未开启记录模式时零订阅、零定时器、零网络。
 */
import {AppState, Dimensions, NativeModules, PixelRatio, Share} from 'react-native';
import RNFS from 'react-native-fs';
import {kv} from '../../data/local/kv';
import {isIOS, osVersion} from '../../design/platform';

export const RECORD_MODE_KEY = 'settings:recordMode';
const LAST_LOG_KEY = 'settings:recordModeLastLog';

export type RecorderLogInfo = {
  name: string;
  path: string;
  localPath?: string;
  uri?: string;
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

export type TrailPoint = {x: number; y: number; t?: number};
export type TrailStroke = {id: number; points: TrailPoint[]; endedAt: number};
export type LiveCursor = {id: string; x: number; y: number};

/**
 * FX-2762：记录模式坐标系版本。
 * Android 原生事件给的是物理像素（screen px），而 SVG 覆盖层与 measureInWindow 是 dp；
 * 旧代码直接把物理像素减 dp 偏移，密度 3 时轨迹会跑到屏外/和手指对不上。
 * 现约定：
 *   screenDp  = screenPx / density                      （屏幕原点，物理像素只除一次 density）
 *   windowDp  = windowPx / density                      （窗口/decorView 原点，含窗口内状态栏）
 *   localDp   = windowDp - rootOffsetDp                  （覆盖层根视图原点，SVG 绘制坐标）
 * 日志同时保留原始物理坐标与上述各级坐标，便于旧记录兼容与事后校验。
 */
export const TOUCH_COORD_VERSION = 'pyyl-touch-v2';
export const TOUCH_COORD_VERSION_NUMBER = 2;
type Vec2 = {x: number; y: number};
export type TouchCoordContext = {
  rootOffsetDp: Vec2;
  density: number;
  viewportDp: {width: number; height: number};
  decorOriginPx?: Vec2;
};
export type NormalizedTouch = {
  x: number;
  y: number;
  localX: number;
  localY: number;
  windowX: number;
  windowY: number;
  screenX: number;
  screenY: number;
  rawX: number;
  rawY: number;
  rawUnit: 'px' | 'dp';
  density: number;
  coordVersion: string;
  source: 'native' | 'js';
  clamped: boolean;
  legacy?: boolean;
};

let rootOffsetDp: Vec2 = {x: 0, y: 0};

function finiteOr(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function currentTouchDensity(): number {
  const d = Number(PixelRatio.get());
  return Number.isFinite(d) && d > 0 ? d : 1;
}

function currentViewportDp(): {width: number; height: number} {
  try {
    const dims = Dimensions.get('window');
    return {
      width: Math.max(0, finiteOr(dims?.width, 0)),
      height: Math.max(0, finiteOr(dims?.height, 0)),
    };
  } catch {
    return {width: 0, height: 0};
  }
}

export function setRecorderRootOffset(offset: Vec2 | null | undefined): void {
  if (!offset) return;
  rootOffsetDp = {x: finiteOr(offset.x, 0), y: finiteOr(offset.y, 0)};
}

function clampLocal(value: number, max: number): {value: number; clamped: boolean} {
  if (max <= 0) return {value, clamped: false};
  if (value < 0) return {value: 0, clamped: true};
  if (value > max) return {value: max, clamped: true};
  return {value, clamped: false};
}

/**
 * 原生事件点规范化：只在这里做一次「物理像素 → dp」，再减去根视图窗口偏移得到画布局部 dp。
 * 新原生载荷带 sx/sy（屏幕物理 px）、wx/wy（窗口物理 px）、density；旧载荷只有 x/y（屏幕物理 px），
 * 这里按屏幕物理 px 兼容换算，不能再次除以 density。
 */
export function normalizeNativeTouchPoint(
  point: {x?: number; y?: number; sx?: number; sy?: number; wx?: number; wy?: number},
  ctx: TouchCoordContext,
): NormalizedTouch {
  const density = Number.isFinite(Number(ctx.density)) && Number(ctx.density) > 0 ? Number(ctx.density) : 1;
  const rawX = Number.isFinite(Number(point?.sx)) ? Number(point.sx) : finiteOr(point?.x, 0);
  const rawY = Number.isFinite(Number(point?.sy)) ? Number(point.sy) : finiteOr(point?.y, 0);
  const decorX = finiteOr(ctx.decorOriginPx?.x, 0);
  const decorY = finiteOr(ctx.decorOriginPx?.y, 0);
  const legacy = !Number.isFinite(Number(point?.sx)) && !Number.isFinite(Number(point?.wx));
  const windowPxX = Number.isFinite(Number(point?.wx)) ? Number(point.wx) : rawX - decorX;
  const windowPxY = Number.isFinite(Number(point?.wy)) ? Number(point.wy) : rawY - decorY;
  const screenX = rawX / density;
  const screenY = rawY / density;
  const windowX = windowPxX / density;
  const windowY = windowPxY / density;
  const localXRaw = windowX - finiteOr(ctx.rootOffsetDp?.x, 0);
  const localYRaw = windowY - finiteOr(ctx.rootOffsetDp?.y, 0);
  const clampX = clampLocal(localXRaw, finiteOr(ctx.viewportDp?.width, 0));
  const clampY = clampLocal(localYRaw, finiteOr(ctx.viewportDp?.height, 0));
  return {
    x: round1(clampX.value),
    y: round1(clampY.value),
    localX: round1(localXRaw),
    localY: round1(localYRaw),
    windowX: round1(windowX),
    windowY: round1(windowY),
    screenX: round1(screenX),
    screenY: round1(screenY),
    rawX: round1(rawX),
    rawY: round1(rawY),
    rawUnit: 'px',
    density,
    coordVersion: TOUCH_COORD_VERSION,
    source: 'native',
    clamped: clampX.clamped || clampY.clamped,
    ...(legacy ? {legacy: true} : null),
  };
}

/** JS 根层触摸（iOS/兜底）：pageX/pageY 是 RN 窗口 dp，减根视图偏移得到画布局部 dp。 */
export function normalizeJsTouchPoint(
  touch: {pageX?: number; pageY?: number; locationX?: number; locationY?: number},
  ctx: TouchCoordContext,
): NormalizedTouch {
  const windowX = finiteOr(touch?.pageX ?? touch?.locationX, 0);
  const windowY = finiteOr(touch?.pageY ?? touch?.locationY, 0);
  const localXRaw = windowX - finiteOr(ctx.rootOffsetDp?.x, 0);
  const localYRaw = windowY - finiteOr(ctx.rootOffsetDp?.y, 0);
  const clampX = clampLocal(localXRaw, finiteOr(ctx.viewportDp?.width, 0));
  const clampY = clampLocal(localYRaw, finiteOr(ctx.viewportDp?.height, 0));
  return {
    x: round1(clampX.value),
    y: round1(clampY.value),
    localX: round1(localXRaw),
    localY: round1(localYRaw),
    windowX: round1(windowX),
    windowY: round1(windowY),
    screenX: round1(windowX),
    screenY: round1(windowY),
    rawX: round1(windowX),
    rawY: round1(windowY),
    rawUnit: 'dp',
    density: finiteOr(ctx.density, 1),
    coordVersion: TOUCH_COORD_VERSION,
    source: 'js',
    clamped: clampX.clamped || clampY.clamped,
  };
}

/** 写入日志的坐标字段（只保留短标量，不写画面/凭据）。 */
export function touchCoordFields(t: NormalizedTouch): Record<string, unknown> {
  return {
    x: t.x,
    y: t.y,
    localX: t.localX,
    localY: t.localY,
    windowX: t.windowX,
    windowY: t.windowY,
    screenX: t.screenX,
    screenY: t.screenY,
    rawX: t.rawX,
    rawY: t.rawY,
    rawUnit: t.rawUnit,
    density: t.density,
    coordVersion: t.coordVersion,
    coordSource: t.source,
    ...(t.clamped ? {coordClamped: true} : null),
    ...(t.legacy ? {coordLegacy: true} : null),
  };
}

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
const livePositions = new Map<string, {x: number; y: number}>();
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
  livePositions.clear();
  finishedTrails = [];
}

export function hasNativeTouchRecorder(): boolean {
  try {
    const native = (NativeModules as unknown as {PyylTouchRecorder?: {setEnabled?: (on: boolean) => void}}).PyylTouchRecorder;
    return !!(native && typeof native.setEnabled === 'function');
  } catch {
    return false;
  }
}

let nativeDrainBusy = false;

/** FX-2756：原生队列轮询入口（Android 新架构下旧桥事件会静默丢，改用 promise 拉取）。 */
export function pollNativeTouches(offset: {x: number; y: number}) {
  setRecorderRootOffset(offset);
  if (!state.recording || nativeDrainBusy) return;
  try {
    const native = (NativeModules as unknown as {PyylTouchRecorder?: {drain?: () => Promise<NativeTouchPayload[]>}}).PyylTouchRecorder;
    if (!native || typeof native.drain !== 'function') return;
    nativeDrainBusy = true;
    native
      .drain()
      .then(list => {
        if (Array.isArray(list)) list.forEach(p => recorderNativeTouch(p, offset));
      })
      .catch(() => {})
      .finally(() => {
        nativeDrainBusy = false;
      });
  } catch {
    nativeDrainBusy = false;
  }
}

function setNativeTouchEnabled(enabled: boolean) {
  try {
    const native = (NativeModules as unknown as {PyylTouchRecorder?: {setEnabled?: (on: boolean) => void}}).PyylTouchRecorder;
    if (native && typeof native.setEnabled === 'function') native.setEnabled(enabled);
  } catch {
    /* 原生采集不可用时退回 JS 根层监听 */
  }
}

export function recorderCursors(): LiveCursor[] {
  if (!state.recording) return [];
  const out: LiveCursor[] = [];
  for (const [id, pos] of livePositions) out.push({id, x: pos.x, y: pos.y});
  return out;
}

function touchIdOf(touch: TouchLike, fallback: number): string {
  const id = touch?.identifier;
  return id === undefined || id === null ? `p${fallback}` : `t${String(id)}`;
}

function coordinatesOf(touch: TouchLike, offset: {x: number; y: number}): NormalizedTouch {
  setRecorderRootOffset(offset);
  return normalizeJsTouchPoint(touch, {
    rootOffsetDp: offset,
    density: currentTouchDensity(),
    viewportDp: currentViewportDp(),
  });
}

const DOT_MIN_PX = 7;
const DOT_MIN_MS = 55;

function recordTrailPoint(id: string, x: number, y: number, ts: number, coord?: NormalizedTouch) {
  if (!state.recording) return;
  livePositions.set(id, {x, y});
  const stroke = activeTrails.get(id);
  if (!stroke) {
    activeTrails.set(id, {id: Date.now() + activeTrails.size, points: [{x, y, t: ts}], endedAt: 0});
  } else {
    const last = stroke.points[stroke.points.length - 1];
    const dist = last ? Math.hypot(x - last.x, y - last.y) : 999;
    const dt = last ? ts - (last.t || 0) : 999;
    if (dist >= DOT_MIN_PX || dt >= DOT_MIN_MS) {
      stroke.points.push({x, y, t: ts});
      if (stroke.points.length > 260) stroke.points.shift();
    }
  }
  const prev = lastMoveLog.get(id);
  const farEnough = !prev || Math.hypot(x - prev.x, y - prev.y) >= MOVE_LOG_MIN_PX;
  if (!prev || ts - prev.t >= MOVE_LOG_MIN_MS || farEnough) {
    lastMoveLog.set(id, {t: ts, x, y});
    pushEvent({t: ts, kind: 'touch', action: 'move', id, ...(coord ? touchCoordFields(coord) : {x, y})});
  }
}

function touchDown(id: string, x: number, y: number, ts: number, fingers: number, coord?: NormalizedTouch) {
  livePositions.set(id, {x, y});
  if (!activeTrails.has(id)) {
    activeTrails.set(id, {id: Date.now() + activeTrails.size, points: [{x, y, t: ts}], endedAt: 0});
  }
  lastMoveLog.delete(id);
  pushEvent({t: ts, kind: 'touch', action: 'down', id, ...(coord ? touchCoordFields(coord) : {x, y}), fingers});
}

function touchMove(id: string, x: number, y: number, ts: number, coord?: NormalizedTouch) {
  livePositions.set(id, {x, y});
  recordTrailPoint(id, x, y, ts, coord);
}

function touchUp(id: string, x: number, y: number, ts: number, cancelled: boolean, fingers: number, coord?: NormalizedTouch) {
  livePositions.delete(id);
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
    ...(coord ? touchCoordFields(coord) : {x, y}),
    fingers,
  });
}

export type TouchCapture = {
  touches?: TouchLike[];
  changedTouches?: TouchLike[];
};

export function recorderTouchStart(e: TouchCapture, offset: {x: number; y: number}) {
  if (!state.recording) return;
  const ts = Date.now();
  const list = (e.changedTouches?.length ? e.changedTouches : e.touches) || [];
  const all = e.touches || [];
  /* 先把所有还在屏上的手指位置刷新一遍，避免多指抬起/落下时另一根手指的残影停住。 */
  all.forEach((touch, index) => {
    const coord = coordinatesOf(touch, offset);
    const id = touchIdOf(touch, index);
    if (livePositions.has(id)) livePositions.set(id, {x: coord.x, y: coord.y});
  });
  list.forEach((touch, index) => {
    const id = touchIdOf(touch, index);
    const coord = coordinatesOf(touch, offset);
    touchDown(id, coord.x, coord.y, ts, all.length || 1, coord);
  });
}

export function recorderTouchMove(e: TouchCapture, offset: {x: number; y: number}) {
  if (!state.recording) return;
  const ts = Date.now();
  (e.touches || []).forEach((touch, index) => {
    const id = touchIdOf(touch, index);
    const coord = coordinatesOf(touch, offset);
    touchMove(id, coord.x, coord.y, ts, coord);
  });
}

export function recorderTouchEnd(e: TouchCapture, offset: {x: number; y: number}, cancelled = false) {
  if (!state.recording) return;
  const ts = Date.now();
  const list = (e.changedTouches?.length ? e.changedTouches : e.touches) || [];
  const all = e.touches || [];
  all.forEach((touch, index) => {
    const coord = coordinatesOf(touch, offset);
    const id = touchIdOf(touch, index);
    if (livePositions.has(id)) livePositions.set(id, {x: coord.x, y: coord.y});
  });
  list.forEach((touch, index) => {
    const id = touchIdOf(touch, index);
    const coord = coordinatesOf(touch, offset);
    touchUp(id, coord.x, coord.y, ts, cancelled, all.length || 0, coord);
  });
}

type NativeTouchPoint = {
  id: number;
  x: number;
  y: number;
  /* FX-2762：原生新字段（物理像素）—— sx/sy 屏幕坐标，wx/wy 窗口坐标。 */
  sx?: number;
  sy?: number;
  wx?: number;
  wy?: number;
};
type NativeTouchPayload = {
  t?: number;
  action?: string;
  touches?: NativeTouchPoint[];
  changed?: NativeTouchPoint[];
  /** FX-2762：采集时的设备密度 + 窗口/decor 的屏幕原点（物理像素），整条事件一致。 */
  density?: number;
  coordVersion?: number;
  decorX?: number;
  decorY?: number;
};

/** FX-2754/2762：Android 原生 dispatchTouchEvent 旁路采集（不会被 RNGH / 滑杆 / WebView 抢走）。 */
export function recorderNativeTouch(payload: NativeTouchPayload, offset: {x: number; y: number}) {
  if (!state.recording || !payload) return;
  setRecorderRootOffset(offset);
  const ts = Number(payload.t) || Date.now();
  const action = String(payload.action || '');
  const touches = Array.isArray(payload.touches) ? payload.touches : [];
  const changed = Array.isArray(payload.changed) && payload.changed.length ? payload.changed : touches;
  const idOf = (p: NativeTouchPoint) => `a${Number(p.id)}`;
  const ctx: TouchCoordContext = {
    rootOffsetDp: offset,
    density: Number(payload.density) > 0 ? Number(payload.density) : currentTouchDensity(),
    viewportDp: currentViewportDp(),
    decorOriginPx: {x: finiteOr(payload.decorX, 0), y: finiteOr(payload.decorY, 0)},
  };
  const pos = (p: NativeTouchPoint) => normalizeNativeTouchPoint(p, ctx);
  /* 双指等场景：每次事件先把所有在屏手指的位置同步，未变化的手指也不会丢。 */
  touches.forEach(p => {
    const id = idOf(p);
    if (action === 'move' && livePositions.has(id)) {
      const coord = pos(p);
      livePositions.set(id, {x: coord.x, y: coord.y});
    }
  });
  if (action === 'down') {
    changed.forEach(p => {
      const id = idOf(p);
      const coord = pos(p);
      touchDown(id, coord.x, coord.y, ts, touches.length || 1, coord);
    });
    return;
  }
  if (action === 'move') {
    touches.forEach(p => {
      const id = idOf(p);
      const coord = pos(p);
      touchMove(id, coord.x, coord.y, ts, coord);
    });
    return;
  }
  if (action === 'up' || action === 'cancel') {
    changed.forEach(p => {
      const id = idOf(p);
      const coord = pos(p);
      touchUp(id, coord.x, coord.y, ts, action === 'cancel', Math.max(0, touches.length - 1), coord);
    });
  }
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
  const density = currentTouchDensity();
  return {
    schema: 'pyyl.record-mode.v1',
    appSession: sessionSeq,
    platform: isIOS ? 'ios' : 'android',
    platformVersion: osVersion,
    screen: currentScreen,
    window: {width: Math.round(dims.width), height: Math.round(dims.height), scale: dims.scale, fontScale: dims.fontScale},
    /* FX-2762：坐标系契约写进会话元数据，旧记录（没有该字段）仍按旧坐标读取。 */
    touchCoord: {
      version: TOUCH_COORD_VERSION,
      coordVersion: TOUCH_COORD_VERSION_NUMBER,
      unit: 'dp',
      origin: 'overlay-root',
      density,
      rootOffsetDp: {x: round1(rootOffsetDp.x), y: round1(rootOffsetDp.y)},
      viewportDp: currentViewportDp(),
      nativeUnit: 'px',
      legacyCompatible: true,
    },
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
  setNativeTouchEnabled(false);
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
  setNativeTouchEnabled(true);
  startTimers();
  flushRawLog();
}

export async function stopRecording(): Promise<RecorderLogInfo | null> {
  if (!state.recording) return state.lastLog;
  setNativeTouchEnabled(false);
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
  let shareUri = '';
  try {
    const dir = `${RNFS.DocumentDirectoryPath}/pyyl-recordings`;
    if (!(await RNFS.exists(dir))) await RNFS.mkdir(dir);
    await RNFS.writeFile(localPath, json, 'utf8');
    const native = (NativeModules as unknown as {PyylMediaExport?: {saveFile?: (sourcePath: string, displayName: string) => Promise<{path?: string; uri?: string; name?: string; location?: string}>}}).PyylMediaExport;
    if (native && typeof native.saveFile === 'function') {
      try {
        const saved = await native.saveFile(localPath, fileName);
        if (saved?.path) finalPath = String(saved.path);
        if (saved?.uri) shareUri = String(saved.uri);
        else if (finalPath.startsWith('content://')) shareUri = finalPath;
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
    uri: shareUri || (finalPath.startsWith('content://') ? finalPath : undefined),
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
  const native = (NativeModules as unknown as {
    PyylMediaExport?: {
      shareFile?: (sourcePath: string, displayName: string) => Promise<unknown>;
      shareUri?: (uri: string, displayName: string) => Promise<unknown>;
    };
  }).PyylMediaExport;
  const shareUri = String(info.uri || (info.path.startsWith('content://') ? info.path : '')).trim();
  /* FX-2754：优先直接分享停止录制时已经写入 MediaStore 的内容 URI，
     不再在点击分享时起线程读文件 / 重新插表，避免分享日志卡死或闪退。 */
  if (shareUri && native && typeof native.shareUri === 'function') {
    try {
      await native.shareUri(shareUri, info.name);
      return;
    } catch {
      /* 继续走文件分享或文本兜底 */
    }
  }
  if (native && typeof native.shareFile === 'function' && !localPath.startsWith('content://')) {
    try {
      await native.shareFile(localPath, info.name);
      return;
    } catch {
      /* 原生分享不可用时退回 RN 系统分享 */
    }
  }
  if (isIOS) {
    const fileUri = localPath.startsWith('file://') ? localPath : `file://${localPath}`;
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