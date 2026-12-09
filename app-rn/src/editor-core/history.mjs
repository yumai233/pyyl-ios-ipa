/* ============================================================
   editor-core/history.mjs — 统一撤销/重做（design 命令 + config 文本）
   ------------------------------------------------------------
   内核自己有一份 design 历史；但完整模式还有「直接改某个 [key]=value」这类
   不属于 design 的编辑，撤销必须把两者放在同一条时间线上。
   做法：一次操作前快照工程（design 深拷贝 + 每份 config 的 touched 表），撤销 = 恢复快照。
   这是**适配层状态**，没有重写任何模型规则（design 规则仍在 DesignKernel 里）。
   ============================================================ */
import { createKernelFor } from "./kernel.mjs";
import { restoreProject, setConfig as writeConfig, snapshotProject } from "./project.mjs";

export const HISTORY_LIMIT = 100;

export function createCommandHost(project) {
  const past = [];
  const future = [];
  let kernel = createKernelFor(project);
  let savedDesign = JSON.stringify(project.design);
  let savedConfig = project.configDirty;

  function resetKernel() {
    kernel = createKernelFor(project);
  }

  function push(label, snapshot) {
    past.push({ label, snapshot });
    if (past.length > HISTORY_LIMIT) past.shift();
    future.length = 0;
  }

  /** 发一批 design 命令；失败返回内核的 errors，工程不动。 */
  function applyCommands(commands) {
    const result = kernel.applyCommands(commands);
    if (!result.ok) return result;
    project.design = result.design;
    project.designDirty = true;
    return result;
  }

  /**
   * 一次可撤销操作。
   * @param {string} label 中文标签（工具栏 tooltip / 自动化日志用）
   * @param {(tools:{applyCommands:Function,setConfig:Function})=>boolean|void} mutate 返回 false 表示没有变化
   */
  function run(label, mutate) {
    const snapshot = snapshotProject(project);
    const changed = mutate({ applyCommands, setConfig }) !== false;
    if (!changed) return { ok: false, unchanged: true };
    push(label, snapshot);
    resetKernel();
    return { ok: true, label };
  }

  function setConfig(path, key, value) {
    return writeConfig(project, path, key, value);
  }

  function undo() {
    const entry = past.pop();
    if (!entry) return { ok: false, reason: "EMPTY" };
    future.push({ label: entry.label, snapshot: snapshotProject(project) });
    restoreProject(project, entry.snapshot);
    resetKernel();
    return { ok: true, label: entry.label };
  }

  function redo() {
    const entry = future.pop();
    if (!entry) return { ok: false, reason: "EMPTY" };
    past.push({ label: entry.label, snapshot: snapshotProject(project) });
    restoreProject(project, entry.snapshot);
    resetKernel();
    return { ok: true, label: entry.label };
  }

  return {
    project,
    get kernel() {
      return kernel;
    },
    run,
    applyCommands,
    setConfig,
    undo,
    redo,
    canUndo: () => past.length > 0,
    canRedo: () => future.length > 0,
    undoLabel: () => past[past.length - 1]?.label ?? "",
    redoLabel: () => future[future.length - 1]?.label ?? "",
    history: () => past.map((entry) => entry.label),
    /** 脏标记：design 与 config 任一变化过，且与上次保存不同。 */
    isDirty: () => JSON.stringify(project.design) !== savedDesign || project.configDirty !== savedConfig,
    markSaved: () => {
      savedDesign = JSON.stringify(project.design);
      savedConfig = project.configDirty;
      kernel.markSaved?.();
    },
  };
}
