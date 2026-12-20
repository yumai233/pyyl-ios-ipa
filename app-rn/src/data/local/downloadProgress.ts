/**
 * downloadProgress.ts —— 字体下载的全局进度（FX-2237 追加）
 *
 * 为什么放全局：字体字节会在三个地方下载（完整编辑器选字体、简易编辑器编译前准备、
 * 发布前准备），三处各自做进度条会变成三套 UI。这里只有一个状态源 + 一个浮层，
 * 任何下载入口只要调用 `beginDownloadProgress / updateDownloadProgress / endDownloadProgress` 即可。
 *
 * 纪律：
 *   · 只表示「真实字节下载/注册」的进度，不拿假定时器冒充；
 *   · 拿不到总字节时 ratio 传 null，浮层显示不确定态（滚动条），不写 100%；
 *   · 失败也要 `endDownloadProgress()`，不许把浮层留在屏幕上。
 */
import {useEffect, useState} from 'react';
import {progressDuration} from '../../design/progressMotion';

export type DownloadProgressState = {
  active: boolean;
  label: string;
  /** 0..1；null = 不知道总大小（不确定态）。 */
  ratio: number | null;
};

let current: DownloadProgressState = {active: false, label: '', ratio: 0};
const listeners = new Set<(state: DownloadProgressState) => void>();
let hideTimer: ReturnType<typeof setTimeout> | null = null;

function emit() {
  for (const listener of listeners) listener(current);
}

function clearHideTimer() {
  if (hideTimer) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
}

export function beginDownloadProgress(label: string, ratio: number | null = 0) {
  clearHideTimer();
  current = {active: true, label, ratio};
  emit();
}

export function updateDownloadProgress(ratio: number | null, label?: string) {
  clearHideTimer();
  current = {
    active: true,
    label: label ?? current.label,
    ratio: ratio == null ? null : Math.max(0, Math.min(1, ratio)),
  };
  emit();
}

export function endDownloadProgress(delayMs = 320) {
  clearHideTimer();
  const prev = typeof current.ratio === 'number' ? current.ratio : 1;
  current = {...current, active: true, ratio: 1};
  emit();
  /* 2026-12-18：补间时长随跨度走（0→100% 约 780ms）；收起定时器至少等到补间走完再留一点余量，
     不然浮层会在 40% 左右就突然关掉。 */
  const wait = prev < 1 ? Math.max(delayMs, progressDuration(prev, 1) + 120) : delayMs;
  hideTimer = setTimeout(() => {
    current = {active: false, label: '', ratio: 0};
    emit();
    hideTimer = null;
  }, wait);
}

/** 失败/中断：立刻收起，不留下一个永远 100% 的假进度。 */
export function hideDownloadProgress() {
  clearHideTimer();
  current = {active: false, label: '', ratio: 0};
  emit();
}

export function peekDownloadProgress(): DownloadProgressState {
  return current;
}

export function useDownloadProgress(): DownloadProgressState {
  const [state, setState] = useState<DownloadProgressState>(current);
  useEffect(() => {
    const listener = (next: DownloadProgressState) => setState(next);
    listeners.add(listener);
    listener(current);
    return () => {
      listeners.delete(listener);
    };
  }, []);
  return state;
}
