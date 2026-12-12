/**
 * loginPrompt.ts —— 全 App 唯一的「需要引力号」入口
 *
 * 站长 2026-12-13：
 *   「只要涉及到需要使用引力号的东西，不要只用吐司，直接弹登录窗口让用户点；
 *    吐司很容易被输入法遮挡。」
 *
 * 任何页面调用 `openLoginPrompt(hint)`，根部的 `LoginPromptHost` 就会弹出
 * `AccountLoginSheet`（全 App 唯一一份登录卡片）。没有监听者时先记下 hint，挂载后补弹。
 */
type Listener = (hint: string) => void;

let listener: Listener | null = null;
let pending: string | null = null;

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

export function openLoginPrompt(hint: string = DEFAULT_LOGIN_HINT): void {
  const text = String(hint || '').trim() || DEFAULT_LOGIN_HINT;
  if (listener) {
    listener(text);
    return;
  }
  pending = text;
}
