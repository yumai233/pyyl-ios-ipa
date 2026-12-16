/**
 * progress.ts — 下载/准备进度的节流器（FX-2323）。
 *
 * XHR 的 progress 事件一秒可能来几十次；每次都 setState 会重渲染整页，进度条反而卡顿/跳。
 * 这里按固定间隔把「最新真实比例」推给界面（只增不减），结束时 flush 到最终值；
 * 比例全部来自真实回调，不造定时假进度。
 */
export type ProgressEmitter = {
  push: (ratio: number) => void;
  flush: () => void;
  reset: () => void;
  cancel: () => void;
};

export function createProgressEmitter(onChange: (ratio: number) => void, intervalMs = 64): ProgressEmitter {
  let lastAt = 0;
  let lastValue = -1;
  let pending: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const clamp = (v: number) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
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
