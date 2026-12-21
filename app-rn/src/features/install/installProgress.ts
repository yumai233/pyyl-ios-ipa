/**
 * installProgress.ts —— 安装流程唯一进度状态源（FX-2698）。
 *
 * 一条连续 0–100% 的安装进度跨过：
 *   前期准备 → 资源/字体 → 编译 → 文件生成 → 蓝牙连接准备 → 传输 → 设备确认 → 完成
 *
 * 纪律：
 *   · 真实进度（actual）与界面进度（visual）分离；visual 单调不回退，不会提前到 100%；
 *   · 等真实阶段时只向当前阶段上限缓慢推进（减速），到上限后由 UI 做内部微光，不伪造下一阶段；
 *   · 只有 completeInstallProgress() 才允许补到 100%；失败立刻停止在当前位置并带错误原因；
 *   · 从简易编辑器准备阶段进入安装屏槽位页时 pause 保留进度，发送开始时接着走，不归零。
 */
import {useEffect, useState} from 'react';

export type InstallProgressPhase =
  | 'idle'
  | 'prepare'
  | 'resources'
  | 'compile'
  | 'save'
  | 'connect'
  | 'transfer'
  | 'verify'
  | 'done';

export type InstallProgressStatus = 'idle' | 'running' | 'paused' | 'done' | 'failed';

export type InstallProgressSnapshot = {
  status: InstallProgressStatus;
  phase: InstallProgressPhase;
  /** 视觉进度（0..100 的整数），用来显示与画进度条；不会倒退。 */
  percent: number;
  /** 真实阶段进度对应的整数百分比；和 percent 分开，便于排查/测试。 */
  actualPercent: number;
  /** 当前阶段已推进到上限、正在等待真实动作（UI 在条内做内部微光）。 */
  atCeiling: boolean;
  error: string;
  sessionId: number;
};

export type InstallProgressStart = 'prepare' | 'connect';

type FullPhase = Exclude<InstallProgressPhase, 'idle'>;

const ORDER: readonly FullPhase[] = [
  'prepare',
  'resources',
  'compile',
  'save',
  'connect',
  'transfer',
  'verify',
  'done',
];

/** 阶段权重：总和 100；完成阶段保留最后 2%，只由 complete 推进。 */
const WEIGHTS: Record<FullPhase, number> = {
  prepare: 6,
  resources: 16,
  compile: 38,
  save: 10,
  connect: 8,
  transfer: 12,
  verify: 8,
  done: 2,
};

const TICK_MS = 40;

function clamp01(value: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

/** 某次会话（从 prepare 或 connect 开始）里，一个阶段占的归一化区间 [start, end]。 */
export function installPhaseBounds(start: InstallProgressStart, phase: FullPhase): [number, number] {
  const startIndex = Math.max(0, ORDER.indexOf(start));
  let total = 0;
  for (let i = startIndex; i < ORDER.length; i += 1) total += WEIGHTS[ORDER[i]];
  let acc = 0;
  for (let i = startIndex; i < ORDER.length; i += 1) {
    const weight = WEIGHTS[ORDER[i]];
    const from = acc / total;
    acc += weight;
    if (ORDER[i] === phase) return [from, acc / total];
  }
  return [1, 1];
}

const IDLE: InstallProgressSnapshot = {
  status: 'idle',
  phase: 'idle',
  percent: 0,
  actualPercent: 0,
  atCeiling: false,
  error: '',
  sessionId: 0,
};

let snapshot: InstallProgressSnapshot = IDLE;
const listeners = new Set<(next: InstallProgressSnapshot) => void>();

let startPhase: InstallProgressStart = 'prepare';
let actual = 0;
let visual = 0;
let ceiling = 0;
let timer: ReturnType<typeof setInterval> | null = null;
let lastTick = 0;
let sessionSeq = 0;

function phaseIndex(phase: FullPhase): number {
  return ORDER.indexOf(phase);
}

function currentAtCeiling(): boolean {
  if (snapshot.status !== 'running' || snapshot.phase === 'done' || snapshot.phase === 'idle') return false;
  return visual >= Math.max(actual, ceiling - 0.006) - 0.0001;
}

function emit(force = false) {
  const next: InstallProgressSnapshot = {
    ...snapshot,
    percent: Math.round(clamp01(visual) * 100),
    actualPercent: Math.round(clamp01(actual) * 100),
    atCeiling: currentAtCeiling(),
  };
  const changed =
    force ||
    next.status !== snapshot.status ||
    next.phase !== snapshot.phase ||
    next.percent !== snapshot.percent ||
    next.actualPercent !== snapshot.actualPercent ||
    next.atCeiling !== snapshot.atCeiling ||
    next.error !== snapshot.error ||
    next.sessionId !== snapshot.sessionId;
  snapshot = next;
  if (!changed) return;
  for (const listener of listeners) listener(snapshot);
}

function stopTimer() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

function tick() {
  if (snapshot.status !== 'running') return;
  const now = Date.now();
  const dt = Math.max(8, Math.min(160, now - lastTick || TICK_MS));
  lastTick = now;
  const before = visual;
  if (snapshot.phase === 'done') {
    /* 完成阶段：快速但平滑地收尾到 100%。 */
    const k = 1 - Math.exp(-dt / 60);
    visual += (1 - visual) * k;
    if (1 - visual < 0.0015 || visual >= 0.999) {
      visual = 1;
      actual = 1;
      snapshot = {...snapshot, status: 'done'};
      stopTimer();
      emit(true);
      return;
    }
  } else if (actual > visual + 0.0001) {
    /* 收到了新的真实进度：较快但连续地追上去，不瞬跳。 */
    const k = 1 - Math.exp(-dt / 150);
    visual = Math.min(Math.max(ceiling, actual), visual + (actual - visual) * k);
  } else if (snapshot.phase !== 'idle') {
    /* 等待下一真实动作：向当前阶段上限减速靠近，但留一点余量，不越过本阶段。 */
    const softCap = Math.max(actual, ceiling - 0.003);
    if (visual < softCap) {
      const k = 1 - Math.exp(-dt / 1600);
      visual = Math.min(softCap, visual + (softCap - visual) * k);
      if (softCap - visual < 0.00025) visual = softCap;
    }
  }
  /* 单调不回退（除非显式 begin 新任务）。 */
  visual = Math.max(before, visual);
  emit(false);
}

function ensureTimer() {
  if (timer) return;
  lastTick = Date.now();
  timer = setInterval(tick, TICK_MS);
}

/** 新任务：从 0 开始（prepare = 覆盖准备/资源/编译/文件生成；connect = 从蓝牙连接开始）。 */
export function beginInstallProgress(start: InstallProgressStart = 'prepare'): void {
  stopTimer();
  startPhase = start;
  sessionSeq += 1;
  const [from, to] = installPhaseBounds(startPhase, startPhase);
  actual = from;
  visual = 0;
  ceiling = to;
  snapshot = {
    status: 'running',
    phase: startPhase,
    percent: 0,
    actualPercent: Math.round(from * 100),
    atCeiling: false,
    error: '',
    sessionId: sessionSeq,
  };
  lastTick = Date.now();
  ensureTimer();
  emit(true);
}

/**
 * 真实阶段推进（单调）：
 *  - ratio 是当前阶段内部的真实比例（0..1）；拿不到精确值时传 0，由视觉进度缓慢靠近阶段上限。
 *  - 早于当前阶段的回调会被忽略，保证不回退。
 */
export function advanceInstallProgress(phase: FullPhase, ratio = 0): void {
  if (snapshot.status === 'idle' || snapshot.status === 'done' || snapshot.status === 'failed') return;
  if (phase !== 'done') {
    const incomingIndex = phaseIndex(phase);
    const currentIndex = snapshot.phase === 'idle' ? -1 : phaseIndex(snapshot.phase as FullPhase);
    if (currentIndex >= 0 && incomingIndex < currentIndex) return;
  }
  const [from, to] = phase === 'done' ? [1, 1] : installPhaseBounds(startPhase, phase);
  const nextActual = clamp01(from + (to - from) * clamp01(ratio));
  actual = Math.max(actual, nextActual);
  ceiling = phase === 'done' ? 1 : to;
  snapshot = {
    ...snapshot,
    status: 'running',
    phase,
    error: '',
  };
  lastTick = Date.now();
  ensureTimer();
  emit(false);
}

/** 准备完成、等待用户在选择页选安装位置：暂停在当前位置，不发假进度；不重置 visual。 */
export function pauseInstallProgress(): void {
  if (snapshot.status !== 'running') return;
  stopTimer();
  snapshot = {...snapshot, status: 'paused'};
  emit(true);
}

/**
 * 进入发送阶段时调用：有暂停中的准备进度就原地续上；否则从 connect 阶段开始。
 * 这样从编辑器准备 → 槽位选择 → 发送是一条连续进度，不归零。
 */
export function startInstallSending(resumePaused = true): void {
  if (resumePaused && (snapshot.status === 'paused' || snapshot.status === 'running')) {
    resumeInstallProgress();
    advanceInstallProgress('connect', 0.05);
    return;
  }
  beginInstallProgress('connect');
  advanceInstallProgress('connect', 0.05);
}

export function resumeInstallProgress(): void {
  if (snapshot.status !== 'paused') return;
  snapshot = {...snapshot, status: 'running', error: ''};
  lastTick = Date.now();
  ensureTimer();
  emit(true);
}

/** 真实安装完成：只在这里补到 100%。 */
export function completeInstallProgress(): void {
  if (snapshot.status === 'idle' || snapshot.status === 'done') return;
  actual = 1;
  ceiling = 1;
  snapshot = {...snapshot, status: 'running', phase: 'done', error: ''};
  lastTick = Date.now();
  ensureTimer();
  emit(true);
}

/** 失败/取消：立刻停止（保留当前位置与原因），绝不伪造 100%。 */
export function failInstallProgress(message = ''): void {
  stopTimer();
  if (snapshot.status === 'idle' || snapshot.status === 'done') return;
  snapshot = {...snapshot, status: 'failed', error: String(message || '')};
  emit(true);
}

export function resetInstallProgress(): void {
  stopTimer();
  actual = 0;
  visual = 0;
  ceiling = 0;
  snapshot = IDLE;
  emit(true);
}

export function peekInstallProgress(): InstallProgressSnapshot {
  return snapshot;
}

export function useInstallProgress(): InstallProgressSnapshot {
  const [state, setState] = useState<InstallProgressSnapshot>(snapshot);
  useEffect(() => {
    const listener = (next: InstallProgressSnapshot) => setState(next);
    listeners.add(listener);
    listener(snapshot);
    return () => {
      listeners.delete(listener);
    };
  }, []);
  return state;
}

/** 仅测试用：把内部视觉进度快进到上限/清掉计时器，不暴露到业务代码。 */
export function __tickInstallProgressForTest(now = Date.now() + TICK_MS): void {
  lastTick = now - TICK_MS;
  tick();
}
