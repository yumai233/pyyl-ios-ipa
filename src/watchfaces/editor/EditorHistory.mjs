/* ============================================================
   FX-88：撤销/重做历史栈 —— 1:1 移植 CorosLink watchfaceEditorHistory.ts
   ------------------------------------------------------------
   原文件：CorosLink/src/watchfaces/watchfaceEditorHistory.ts（259 行）
   移植策略：TS → 纯 ESM，仅去掉类型标注，**算法与语义逐字保留**：
   · past / present / future 三段栈，limit 默认 50
   · revision 单调递增，用于脏检查（present.revision 对比 checkpoint.revision）
   · transactionBase：一次手势（拖拽/滑杆）只记一条历史 —— begin/update/commit
   · undo/redo 前先提交未完成事务（与 CorosLink 行为一致）
   · sessionId 标识"打开的哪个源"，换源必然脏
   ============================================================ */

export const WATCHFACE_EDITOR_HISTORY_LIMIT = 50;

const sameValue = (left, right) => Object.is(left, right);

function normalizedLimit(limit) {
  if (limit === undefined) return WATCHFACE_EDITOR_HISTORY_LIMIT;
  if (!Number.isFinite(limit)) return WATCHFACE_EDITOR_HISTORY_LIMIT;
  return Math.max(1, Math.floor(limit));
}

function appendPast(past, entry, limit) {
  const next = [...past, entry];
  return next.length > limit ? next.slice(next.length - limit) : next;
}

export function createWatchfaceEditorHistory(initialValue, options = {}) {
  return {
    past: [],
    /**
     * 注意：present 的 revision 是"已提交状态的身份"，必须恒为 0，不能随
     * nextRevision 增长。isWatchfaceEditorHistoryDirty 用
     * `checkpoint.revision !== history.present.revision` 判定脏否 ——
     * 若初始 present 拿到非 0 revision，则"打开后未改任何东西"会被误判为脏。
     * CorosLink 原版（watchfaceEditorHistory.ts:69-75）同此语义。
     *
     * FX-1277：每条记录多带一个 `label`（这次改动叫什么），只用于「编辑历史」面板
     * 显示可读操作名；**不参与**任何相等/脏检查（`isEqual` 仍然只比 value）。
     */
    present: { value: initialValue, revision: 0, label: "" },
    future: [],
    limit: normalizedLimit(options.limit),
    nextRevision: 1,
    transactionBase: null,
    /** 进行中的手势标签（beginTransaction 传进来的，提交时才写进记录）。 */
    transactionLabel: "",
  };
}

/** 换项目/换模板/换归档时重置全部撤销状态 */
export function resetWatchfaceEditorHistory(value, previous) {
  return createWatchfaceEditorHistory(value, { limit: previous?.limit });
}

/** 记录一次立即提交的编辑，并清空 redo 分支 */
export function recordWatchfaceEditorHistory(history, value, isEqual = sameValue, meta = {}) {
  const committed = commitWatchfaceEditorHistoryTransaction(history, isEqual);
  if (isEqual(committed.present.value, value)) return committed;
  return {
    ...committed,
    past: appendPast(committed.past, committed.present, committed.limit),
    present: { value, revision: committed.nextRevision, label: normalizeLabel(meta?.label) },
    future: [],
    nextRevision: committed.nextRevision + 1,
  };
}

/** 标签归一到「一行短文本」：去空白、压到 80 字，别让历史面板被长串撑爆。 */
export function normalizeLabel(label) {
  return String(label ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
}

/** 开始一次应合并为单条撤销项的手势 */
export function beginWatchfaceEditorHistoryTransaction(history, meta = {}) {
  if (history.transactionBase) return history;
  return {
    ...history,
    transactionBase: history.present,
    transactionLabel: normalizeLabel(meta?.label),
  };
}

/**
 * 替换进行中的手势值。保留 revision 让脏检查在手势提交前也准确。
 */
export function updateWatchfaceEditorHistoryTransaction(history, value, meta = {}) {
  const started = beginWatchfaceEditorHistoryTransaction(history, meta);
  const label = normalizeLabel(meta?.label) || started.transactionLabel;
  return {
    ...started,
    present: { value, revision: started.nextRevision, label },
  };
}

/** 把一次手势的全部更新提交为单条撤销项 */
export function commitWatchfaceEditorHistoryTransaction(history, isEqual = sameValue) {
  const base = history.transactionBase;
  if (!base) return history;
  if (isEqual(base.value, history.present.value)) {
    return { ...history, present: base, transactionBase: null, transactionLabel: "" };
  }
  return {
    ...history,
    past: appendPast(history.past, base, history.limit),
    future: [],
    nextRevision: history.nextRevision + 1,
    transactionBase: null,
    transactionLabel: "",
  };
}

/** 丢弃未完成的手势，不影响撤销/重做 */
export function cancelWatchfaceEditorHistoryTransaction(history) {
  if (!history.transactionBase) return history;
  return { ...history, present: history.transactionBase, transactionBase: null, transactionLabel: "" };
}

export function undoWatchfaceEditorHistory(history, isEqual = sameValue) {
  const committed = commitWatchfaceEditorHistoryTransaction(history, isEqual);
  const previous = committed.past.at(-1);
  if (!previous) return committed;
  return {
    ...committed,
    past: committed.past.slice(0, -1),
    present: previous,
    future: [committed.present, ...committed.future],
  };
}

export function redoWatchfaceEditorHistory(history, isEqual = sameValue) {
  const committed = commitWatchfaceEditorHistoryTransaction(history, isEqual);
  const [next, ...remaining] = committed.future;
  if (!next) return committed;
  return {
    ...committed,
    past: appendPast(committed.past, committed.present, committed.limit),
    present: next,
    future: remaining,
  };
}

export function canUndoWatchfaceEditorHistory(history) {
  return (
    history.past.length > 0 ||
    (history.transactionBase !== null &&
      history.transactionBase.revision !== history.present.revision)
  );
}

export function canRedoWatchfaceEditorHistory(history) {
  return history.transactionBase === null && history.future.length > 0;
}

let sessionCounter = 0;

/** 为打开的源创建挂载内唯一标识；传 nonce 便于确定性测试 */
export function createWatchfaceEditorSessionId(sourceKey, nonce) {
  const safeSource = String(sourceKey || "").trim() || "watchface";
  const uniquePart = nonce ?? `${Date.now().toString(36)}-${++sessionCounter}`;
  return `${safeSource}:${String(uniquePart)}`;
}

/** 捕获"刚加载/刚保存"的精确状态 */
export function createWatchfaceEditorCheckpoint(history, sessionId, options = {}) {
  return {
    sessionId,
    // 历史 revision 从 0 开始，所以 -1 不会与真实状态冲突。
    // 保存时用普通两参调用把强制脏的 checkpoint 换成当前 revision。
    revision: options.dirty ? -1 : history.present.revision,
  };
}

/**
 * 换源相对旧 checkpoint 必然脏；同源内撤销回已保存 revision 则转为干净。
 */
export function isWatchfaceEditorHistoryDirty(history, checkpoint, sessionId) {
  return (
    checkpoint.sessionId !== sessionId ||
    checkpoint.revision !== history.present.revision
  );
}

/* ============================================================
   P46：快捷键表（与 C-LINK StudioEditor keydown 清单对齐）
   纯函数；UI 只读这张表。Mod = Ctrl / ⌘。
   ============================================================ */
export const SHORTCUT_MODIFIER = "mod"; // Ctrl (Win/Linux) / ⌘ (macOS)

export const CLINK_SHORTCUTS = Object.freeze([
  { id: "save", keys: "Mod+S", label: "保存", action: "save" },
  { id: "undo", keys: "Mod+Z", label: "撤销", action: "undo" },
  { id: "redo", keys: "Mod+Shift+Z / Ctrl+Y", label: "重做", action: "redo" },
  { id: "deselect", keys: "Esc", label: "取消选择", action: "deselect" },
  { id: "duplicate", keys: "Mod+D", label: "复制选中", action: "duplicate" },
  { id: "reorder-up", keys: "Alt+↑", label: "上移一层", action: "reorder", dir: -1 },
  { id: "reorder-down", keys: "Alt+↓", label: "下移一层", action: "reorder", dir: 1 },
  { id: "reorder-front", keys: "Alt+Shift+↑", label: "移到最前", action: "reorder-edge", edge: "front" },
  { id: "reorder-back", keys: "Alt+Shift+↓", label: "移到最后", action: "reorder-edge", edge: "back" },
  { id: "delete", keys: "Delete / Backspace", label: "删除 / 隐藏", action: "delete" },
  { id: "nudge", keys: "↑ ↓ ← →", label: "微调 1px", action: "nudge", step: 1 },
  { id: "nudge-fast", keys: "Shift+↑ ↓ ← →", label: "微调 10px", action: "nudge", step: 10 },
]);

/** 微调步长：Shift = 10，否则 1（与 C-LINK 同一口径）。 */
export function nudgeStep(shiftKey) {
  return shiftKey === true ? 10 : 1;
}

/** 方向键 → 位移（非方向键返回 null）。 */
export function nudgeDelta(key, shiftKey = false) {
  const step = nudgeStep(shiftKey);
  const map = { ArrowUp: [0, -step], ArrowDown: [0, step], ArrowLeft: [-step, 0], ArrowRight: [step, 0] };
  return map[String(key || "")] || null;
}

/** Alt+↑/↓ 是否层序操作；返回 {dir, edge} 或 null。 */
export function reorderIntent({ key, altKey = false, shiftKey = false } = {}) {
  if (!altKey || (key !== "ArrowUp" && key !== "ArrowDown")) return null;
  const dir = key === "ArrowUp" ? -1 : 1;
  if (!shiftKey) return { dir, edge: null };
  return { dir, edge: dir < 0 ? "front" : "back" };
}

/** 键盘事件 → 这一下属于哪个动作（不判断输入框/弹层；那由调用方做）。 */
export function shortcutActionOf(event = {}) {
  const key = String(event.key || "");
  const lower = key.toLowerCase();
  const mod = event.ctrlKey === true || event.metaKey === true;
  if (mod && lower === "s") return { action: "save" };
  if (mod && lower === "z") return { action: event.shiftKey ? "redo" : "undo" };
  if (mod && lower === "y") return { action: "redo" };
  if (key === "Escape") return { action: "deselect" };
  if (mod && lower === "d") return { action: "duplicate" };
  const reorder = reorderIntent({ key, altKey: event.altKey === true, shiftKey: event.shiftKey === true });
  if (reorder) return { action: "reorder", ...reorder };
  if (key === "Delete" || key === "Backspace") return { action: "delete" };
  const delta = nudgeDelta(key, event.shiftKey === true);
  if (delta) return { action: "nudge", delta };
  return null;
}
