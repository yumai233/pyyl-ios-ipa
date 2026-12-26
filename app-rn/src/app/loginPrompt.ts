/**
 * loginPrompt.ts —— 全 App 唯一的「需要引力号」入口
 *
 * 站长 2026-12-13：
 *   「只要涉及到需要使用引力号的东西，不要只用吐司，直接弹登录窗口让用户点；
 *    吐司很容易被输入法遮挡。」
 *
 * 任何页面调用 `openLoginPrompt(hint)`，根部的 `LoginPromptHost` 就会弹出
 * `AccountLoginSheet`（全 App 唯一一份登录卡片）。没有监听者时先记下 hint，挂载后补弹。
 *
 * 2026-12-26（编辑器里登录框一弹就消失、编辑器卡死）：
 *   iPad/Android 的原生 Modal 不能「叠着开」——抽屉（Sheet，也是原生 Modal）还在场时
 *   再开登录 Modal，系统会把两层互相吞掉：登录框闪一下不见，抽屉/编辑器整页收不到触摸。
 *   两道路保险：
 *     ① 抽屉内优先用 `Sheet` 提供的上下文，把登录卡片直接画在当前抽屉的覆盖层里（不开第二个 Modal）；
 *     ② 兜底：真要走全局登录 Modal 时，先把所有还开着的原生抽屉关掉，等它们真正卸载后再弹。
 */
type Listener = (hint: string) => void;

let listener: Listener | null = null;
let pending: string | null = null;

/** 还挂着的「原生 Modal 抽屉」（inline 抽屉不算）。值为把它关掉的方法。 */
const openSheets = new Set<() => void>();

export function registerOpenSheet(close: () => void): () => void {
  openSheets.add(close);
  return () => {
    openSheets.delete(close);
  };
}

export const DEFAULT_LOGIN_HINT = '请登录引力号后使用';

export function setLoginPromptListener(fn: Listener): () => void {
  listener = fn;
  if (pending) {
    const hint = pending;
    pending = null;
    try {
      fn(hint);
    } catch {
      /* 弹窗失败不影响主流程 */
    }
  }
  return () => {
    if (listener === fn) listener = null;
  };
}

function deliver(text: string): void {
  if (listener) {
    try {
      listener(text);
    } catch {
      /* 弹窗失败不影响主流程 */
    }
    return;
  }
  pending = text;
}

const SHEET_WAIT_MS = 40;
const SHEET_WAIT_MAX_MS = 1000;

export function openLoginPrompt(hint: string = DEFAULT_LOGIN_HINT): void {
  const text = String(hint || '').trim() || DEFAULT_LOGIN_HINT;
  if (!openSheets.size) {
    deliver(text);
    return;
  }
  /* 先把还开着的原生抽屉关掉（触发它们的 onClose），等卸载完成再弹唯一的登录 Modal。 */
  for (const close of [...openSheets]) {
    try {
      close();
    } catch {
      /* 关不掉就等超时兜底 */
    }
  }
  const deadline = Date.now() + SHEET_WAIT_MAX_MS;
  const wait = () => {
    if (!openSheets.size || Date.now() >= deadline) {
      deliver(text);
      return;
    }
    setTimeout(wait, SHEET_WAIT_MS);
  };
  setTimeout(wait, SHEET_WAIT_MS);
}