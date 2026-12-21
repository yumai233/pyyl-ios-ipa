/**
 * progress.ts — 下载/准备进度的节流器（FX-2323 / FX-2689）。
 *
 * XHR 的 progress 事件一秒可能来几十次；每次都 setState 会重渲染整页，进度条反而卡顿/跳。
 * 这里按固定间隔把「最新真实比例」推给界面（只增不减），结束时 flush 到最终值。
 *
 * FX-2689（站长：安装/改编读条在 80% / 97% 顿一下，不连贯）：
 * 默认模式保持原样（只推真实值，旧测试依赖逐值语义）；新增 `{smooth:true}` 模式：
 *   · 每个真实值只作为「锚点」，界面值向锚点平滑追近；
 *   · 等待下一阶段（例如本机编译、保存草稿）时缓慢爬向当前阶段上限，不越过下一里程碑；
 *   · 单调不回退，结束时平滑补到 100%；
 *   · 仍然不编造阶段：标签由调用方按真实阶段切换，进度只是同一阶段的平滑插值。
 */
export type ProgressEmitterOptions = {
  /** 平滑补间 + 等待阶段缓慢推进（用于按钮上的准备安装包/改编读条）。 */
  smooth?: boolean;
  /** 等待下一阶段时最多向前爬多少（默认 0.09，小于 1，绝不提前到 100%）。 */
  creepSpan?: number;
};

export type ProgressEmitter = {
  push: (ratio: number) => void;
  flush: () => void;
  reset: () => void;
  cancel: () => void;
};

export function createProgressEmitter(
  onChange: (ratio: number) => void,
  intervalMs = 64,
  options: ProgressEmitterOptions = {},
): ProgressEmitter {
  const clamp = (v: number) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));

  /* 默认模式（旧行为）：只推真实值，按 interval 合并。 */
  if (!options.smooth) {
    let lastAt = 0;
    let lastValue = -1;
    let pending: number | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const clear = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const emit = (value: number) => {
      const next = clamp(value);
      if (next <= lastValue) return;
      lastValue = next;
      lastAt = Date.now();
      onChange(next);
    };
    return {
      push(ratio: number) {
        const value = clamp(ratio);
        if (value <= lastValue) return;
        const now = Date.now();
        if (now - lastAt >= intervalMs) {
          clear();
          pending = null;
          emit(value);
          return;
        }
        pending = pending == null ? value : Math.max(pending, value);
        if (timer) return;
        timer = setTimeout(() => {
          timer = null;
          if (pending == null) return;
          const next = pending;
          pending = null;
          emit(next);
        }, intervalMs);
      },
      flush() {
        clear();
        if (pending != null) {
          const next = pending;
          pending = null;
          emit(next);
        }
      },
      reset() {
        clear();
        pending = null;
        lastValue = -1;
        lastAt = 0;
      },
      cancel() {
        clear();
        pending = null;
      },
    };
  }

  /* 平滑模式：真实值做锚点，UI 线程/定时器把显示值平滑追上去。 */
  const creepSpan = Math.max(0.02, Math.min(0.2, Number(options.creepSpan) || 0.09));
  const tickMs = Math.max(16, Math.min(32, intervalMs || 64));
  let target = 0;
  let shown = 0;
  let lastValue = -1;
  let lastTick = Date.now();
  let started = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  const emit = (value: number, force = false) => {
    const next = clamp(value);
    if (!force && next - lastValue < 0.0008) return;
    if (next < lastValue) return;
    lastValue = next;
    onChange(next);
  };
  const stop = () => {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  };
  const tick = () => {
    const now = Date.now();
    const dt = Math.max(8, Math.min(96, now - lastTick));
    lastTick = now;
    if (target >= 1) {
      /* 收尾要快：140ms 内基本到 100%，不拖进安装屏。 */
      const k = 1 - Math.exp(-dt / 42);
      shown += (1 - shown) * k;
      if (1 - shown < 0.0015) {
        shown = 1;
        emit(shown, true);
        stop();
        return;
      }
    } else {
      const ceiling = Math.min(0.995, target + creepSpan);
      const gapToAnchor = target - shown;
      if (gapToAnchor > 0.004) {
        /* 收到新的真实锚点：较快追近，但不瞬跳。 */
        const k = 1 - Math.exp(-dt / 60);
        shown += gapToAnchor * k;
      } else {
        if (shown < target) shown = target;
        const remaining = ceiling - shown;
        if (remaining > 0.0004) {
          /* 已到当前真实锚点、等待下一阶段（编译/保存）时：缓慢靠近阶段上限。 */
          const k = 1 - Math.exp(-dt / 520);
          shown = Math.min(ceiling, shown + remaining * k);
        }
      }
    }
    emit(shown);
  };
  const ensureStarted = () => {
    if (started) return;
    started = true;
    lastTick = Date.now();
    timer = setInterval(tick, tickMs);
  };

  return {
    push(ratio: number) {
      const value = clamp(ratio);
      if (value > target) target = value;
      if (value <= 0 && !started) {
        emit(0, true);
        return;
      }
      ensureStarted();
    },
    flush() {
      target = 1;
      if (!started) {
        started = true;
        lastTick = Date.now();
        timer = setInterval(tick, tickMs);
      }
      tick();
    },
    reset() {
      stop();
      target = 0;
      shown = 0;
      lastValue = -1;
      lastTick = Date.now();
      started = false;
    },
    cancel() {
      stop();
    },
  };
}
