/**
 * polyfills.js — Hermes 缺的原生对象，在这里一次补齐（必须在任何业务模块之前 import）。
 *
 * 2026-12-09 真机：完整编辑器/草稿打开报 `Property 'structuredClone' doesn't exist`。
 * 内核（DesignKernel/EditorHistory）和我们自己的 snapshot 都用它，Hermes 没有。
 */
type Cloneable = unknown;

function clonePlain(value: Cloneable): Cloneable {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (Array.isArray(value)) return value.map(item => clonePlain(item));
  if (value instanceof Map) {
    const out = new Map();
    for (const [key, item] of value) out.set(key, clonePlain(item));
    return out;
  }
  if (value instanceof Set) {
    const out = new Set();
    for (const item of value) out.add(clonePlain(item));
    return out;
  }
  const proto = Object.getPrototypeOf(value);
  /* 只克隆普通对象；类实例保留引用（内核只克隆 design JSON）。 */
  if (proto !== Object.prototype && proto !== null) return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>)) {
    out[key] = clonePlain((value as Record<string, unknown>)[key]);
  }
  return out;
}

const g = global as unknown as {structuredClone?: (value: Cloneable) => Cloneable};

if (typeof g.structuredClone !== 'function') {
  g.structuredClone = (value: Cloneable) => clonePlain(value);
}

/* FX-2165：底栏取样不再需要 Buffer（改用 raw 像素数组，避免 PNG 解码依赖 zlib）。 */

/**
 * FX-2237ax：把「定时器 / 帧回调」里抛出的异常收住。
 *
 * 崩溃报告（`.ips`）显示：`__cxa_throw ← HermesRuntimeImpl::throwPendingError` 发生在
 * `CA::DisplayLink` 派发的回调里 —— RN 的定时器（`RCTTiming`）和 JS 驱动的动画都挂在这条链上。
 * 回调里**同步抛出**的 JS 异常会一路穿到 C++ → `std::terminate` → `abort()`，
 * 既不会走 `ErrorUtils`，我们的崩溃日志也拿不到。
 *
 * 这里在最早时机（polyfills，先于所有业务模块）给全局 `setTimeout/setInterval/requestAnimationFrame`
 * 包一层 try/catch：出错就记进崩溃日志（下次启动能看到 message），但**不让进程 abort**。
 */
import {recordCrash} from './crashLog';
type AnyFn = (...args: any[]) => any;
const gg = global as unknown as {
  setTimeout: (fn: AnyFn, ms?: number, ...args: any[]) => any;
  setInterval: (fn: AnyFn, ms?: number, ...args: any[]) => any;
  requestAnimationFrame?: (fn: (t: number) => void) => any;
  __pyylTimerGuard?: boolean;
};

if (!gg.__pyylTimerGuard) {
  gg.__pyylTimerGuard = true;
  const guard = (fn: unknown): unknown => {
    if (typeof fn !== 'function') return fn;
    return function guarded(this: unknown, ...args: any[]) {
      try {
        return (fn as AnyFn).apply(this, args);
      } catch (error) {
        /* 静态 import：crashLog 只依赖 AsyncStorage，不会反向依赖 polyfills。 */
        try {
          recordCrash('error', error);
        } catch {
          /* 记录失败也不能影响主流程 */
        }
        return undefined;
      }
    };
  };

  const rawSetTimeout = gg.setTimeout;
  const rawSetInterval = gg.setInterval;
  gg.setTimeout = function guardedSetTimeout(fn: AnyFn, ms?: number, ...args: any[]) {
    return rawSetTimeout(guard(fn) as AnyFn, ms, ...args);
  } as typeof gg.setTimeout;
  gg.setInterval = function guardedSetInterval(fn: AnyFn, ms?: number, ...args: any[]) {
    return rawSetInterval(guard(fn) as AnyFn, ms, ...args);
  } as typeof gg.setInterval;

  const raf = gg.requestAnimationFrame;
  if (typeof raf === 'function') {
    gg.requestAnimationFrame = function guardedRaf(fn: (t: number) => void) {
      return raf(guard(fn) as (t: number) => void);
    };
  }

  const immediate = (global as unknown as {setImmediate?: (fn: AnyFn, ...args: any[]) => any}).setImmediate;
  if (typeof immediate === 'function') {
    (global as unknown as {setImmediate: (fn: AnyFn, ...args: any[]) => any}).setImmediate = function guardedImmediate(
      fn: AnyFn,
      ...args: any[]
    ) {
      return immediate(guard(fn) as AnyFn, ...args);
    };
  }
}
