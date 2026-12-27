/* ============================================================
   R05 · 无头命令内核（工单 §2.1 的**固定入口**，后面所有轮按它调用）
   ------------------------------------------------------------
   `design JSON + 命令列表 → 新 design JSON`，外加撤销/重做。**零 React、零 DOM、零 Node**。

   签名（工单原文，不许改）：
     createStudioKernel({ details, loadAssets }) → {
       getDocument(), applyCommands(cmds), undo(), redo(), canUndo(), canRedo(), isDirty()
     }
   额外方法（工单 §2.4 的事务、R10 要的总线）在下面逐个注明 —— **只增不改**。

   ★一次 applyCommands 的完整链路（顺序不能换）：
     ① 条数闸（不做任何拷贝之前先问）
     ② 危险键 / 深度 / 体积闸（扫**命令**，不是扫文档）
     ③ 基线 = 当前文档的校验错误键（`code\0where`）
     ④ 深拷贝当前文档 → 逐条执行 → 重算 manifest.stats
     ⑤ 后用 R01 校验器再验一遍，**只让新增错误失败**（老错误降级成警告，文档仍可被修好）
     ⑥ 通过才进历史栈（事务中则更新事务快照）
   任何一步失败 ⇒ **草稿直接丢掉**，present 从未被改过 —— 这就是"批量原子"。
   不是"执行完再撤销"，而是半成品根本没落地（所以第 ⑥ 步之前不存在任何中间状态）。

   ★为什么 `design` 每次返回**克隆**：历史栈里存的是快照对象，`present.value` 与 `past[i].value`
     可能就是同一批引用。调用方（R07 拖拽预览、R10 导出）要是能就地改它，撤销栈会静默错位 ——
     那种 bug 没有任何报错，只会在"撤销之后画面对不上"时被发现。克隆成本 = 一次结构拷贝，值得。
   ============================================================ */

import {
  WATCHFACE_EDITOR_HISTORY_LIMIT,
  beginWatchfaceEditorHistoryTransaction,
  canRedoWatchfaceEditorHistory,
  canUndoWatchfaceEditorHistory,
  cancelWatchfaceEditorHistoryTransaction,
  commitWatchfaceEditorHistoryTransaction,
  createWatchfaceEditorCheckpoint,
  createWatchfaceEditorHistory,
  createWatchfaceEditorSessionId,
  isWatchfaceEditorHistoryDirty,
  recordWatchfaceEditorHistory,
  redoWatchfaceEditorHistory,
  undoWatchfaceEditorHistory,
  updateWatchfaceEditorHistoryTransaction,
} from "./EditorHistory.mjs";
import { designAssetRefs, validateDesignPackage } from "./DesignValidate.mjs";
import { describeEditorLayers } from "./DesignLayers.mjs";
import { applyKernelCommands, kernelError } from "./DesignKernelCommands.mjs";
import { cloneDeep } from "./SafeClone.mjs";
import { checkKernelCommandCount, kernelViolationMessages, scanKernelLimits } from "./DesignKernelGuards.mjs";
import {
  KERNEL_OPS,
  KERNEL_OP_STATUS,
  KERNEL_READ_BY_METHOD,
  implementedKernelOps,
  kernelOpTitle,
  stubKernelOps,
  unsupportedKernelOps,
} from "./DesignKernelSchema.mjs";

/** 工单 §2.1 钉死的七个方法（判据逐个 typeof，少一个就红）。 */
export const STUDIO_KERNEL_METHODS = [
  "getDocument", "applyCommands", "undo", "redo", "canUndo", "canRedo", "isDirty",
];

/** 事务与总线（R07/R08/R10 用的扩展面）。 */
export const STUDIO_KERNEL_EXTRA_METHODS = [
  "beginTransaction", "commitTransaction", "cancelTransaction", "inTransaction",
  "markSaved", "getPackage", "validate", "status", "coverage", "historySteps", "request",
];

/**
 * 两份快照是否"内容相同"。
 * 用 JSON 字面比较而不是 `Object.is`：内核每次都产出新对象，`Object.is` 永远 false ⇒
 * 一次 dx=0 的移动、一次拖回原处的撤销手势都会留下一条**什么都没变的撤销项**。
 * 只在批次边界调用（一次命令批一次），不会进渲染循环。
 */
function sameDocument(left, right) {
  if (left === right) return true;
  return JSON.stringify(left) === JSON.stringify(right);
}

/** 校验结果里"错误"的身份键：`code + where`（上游 `diagnosticKey`，:68-70）。 */
function errorKey(item) {
  return `${item.code}\u0000${item.where ?? ""}`;
}

function errorKeys(result) {
  return new Set((result.items ?? []).filter((item) => item.severity === "error").map(errorKey));
}

function cloneDocument(value) {
  return cloneDeep(value);
}

/**
 * 建立内核。
 * @param {{details?:{manifest:object, design:object, entries?:string[]}, loadAssets?:Function}} [options]
 *   `details` = R01 的已解包文档（`entries` 可选：给了才会查资源存在性）。
 *   `loadAssets` = R10 要用的素材读取器，**本轮不调用**（渲染属 R03/R10），只随内核带走。
 */
export function createStudioKernel(options = {}) {
  const details = options?.details;
  if (!details || typeof details !== "object" || !details.design || typeof details.design !== "object") {
    throw kernelError("kernel.details", "createStudioKernel 需要一个 details = {manifest, design, entries?}");
  }
  if (!details.manifest || typeof details.manifest !== "object") {
    throw kernelError("kernel.manifest", "details.manifest 缺失：内核的前后校验必须有 manifest（stats 会随命令重算）");
  }
  const entries = Array.isArray(details.entries) ? [...details.entries] : undefined;
  const loadAssets = typeof options.loadAssets === "function" ? options.loadAssets : null;

  let history = createWatchfaceEditorHistory(
    cloneDocument({ manifest: details.manifest, design: details.design }),
    { limit: WATCHFACE_EDITOR_HISTORY_LIMIT },
  );
  const sessionId = createWatchfaceEditorSessionId(`kernel:${details.manifest.id || "design"}`);
  let checkpoint = createWatchfaceEditorCheckpoint(history, sessionId);

  /** 当前文档（内部快照；**不对外暴露**，出口一律克隆）。 */
  const presentDocument = () => history.present.value;

  /** R01 校验器：入参与 R10/R12 完全一致（manifest + design + 可选 entries）。 */
  function validateDocument(value) {
    return validateDesignPackage({ manifest: value?.manifest, design: value?.design, entries });
  }

  /**
   * stats 是**冗余快查值**（R01 §4.5）：增删组件后不重算，校验器会判 `STATS_COMPONENT_COUNT_MISMATCH`，
   * 而那是"本次改动引入的新错误" ⇒ 每一条增删命令都会被自己的诚实杀掉。所以在这一层统一重算，
   * 计数口径与校验器同一份 `designAssetRefs`。
   */
  function refreshStats(value) {
    const stats = value?.manifest?.stats;
    if (!stats || typeof stats !== "object" || Array.isArray(stats)) return;
    const components = Array.isArray(value?.design?.components) ? value.design.components : [];
    stats.componentCount = components.length;
    stats.assetCount = designAssetRefs(value.design).unique;
  }

  function commit(nextValue, label = "") {
    if (history.transactionBase) {
      /* 手势内：这条记录描述的是整个手势（拖拽/拉角），不是其中某一帧的命令。 */
      const effective = history.transactionLabel || label;
      history = updateWatchfaceEditorHistoryTransaction(history, nextValue, { label: effective });
      return;
    }
    history = recordWatchfaceEditorHistory(history, nextValue, sameDocument, { label });
  }

  /**
   * FX-1277：一次命令批的**可读操作名**（给「编辑历史」面板）。
   * 显式传了就用显式的；否则按命令的 `kernelOpTitle()` 合成 ——
   * 单条 = 它的短名；同一操作多条 = `短名 ×N`；混合 = `首条 等 N 项`。
   * 返回空串表示"说不出这是什么"（面板就显示"改动"），**不编名字**。
   */
  function commandLabel(commands, explicit) {
    const custom = String(explicit ?? "").replace(/\s+/g, " ").trim();
    if (custom) return custom.slice(0, 80);
    const list = Array.isArray(commands) ? commands : [];
    if (!list.length) return "";
    const titles = [...new Set(list.map((entry) => kernelOpTitle(entry?.op)).filter(Boolean))];
    if (!titles.length) return "";
    if (list.length === 1) return titles[0];
    if (titles.length === 1) return `${titles[0]} ×${list.length}`;
    return `${titles[0]} 等 ${list.length} 项`;
  }

  /**
   * 应用一批命令（**批量原子**）。
   * @param {Array<object>} commands
   * @param {{label?:string}} [options] 可选：这条历史记录的可读名（不给就按命令合成）
   * @returns {{ok:boolean, errors:string[], codes:string[], design:object, warnings?:string[], commandIndex?:number}}
   */
  function applyCommands(commands, options = {}) {
    const current = presentDocument();
    const count = checkKernelCommandCount(commands);
    if (!count.ok) {
      return { ok: false, errors: [`[${count.code}] commands: ${count.message}`], codes: [count.code], design: cloneDocument(current.design) };
    }
    const scan = scanKernelLimits(commands);
    if (!scan.ok) {
      return {
        ok: false,
        errors: kernelViolationMessages(scan.violations),
        codes: [...new Set(scan.violations.map((item) => item.code))],
        design: cloneDocument(current.design),
      };
    }

    const baseline = errorKeys(validateDocument(current));
    const draft = cloneDocument(current);
    try {
      applyKernelCommands(draft, commands);
      refreshStats(draft);
    } catch (error) {
      // 只接住"命令失败"这一种；别的异常（真正的代码 bug）必须原样抛出去，不许伪装成校验失败。
      if (error?.name !== "DesignKernelError") throw error;
      const index = Number.isInteger(error.commandIndex) ? error.commandIndex : 0;
      return {
        ok: false,
        errors: [`[${error.code}] 第 ${index + 1} 条命令: ${error.message}`],
        codes: [error.code],
        commandIndex: index,
        design: cloneDocument(current.design),
      };
    }

    const after = validateDocument(draft);
    const introduced = (after.items ?? []).filter(
      (item) => item.severity === "error" && !baseline.has(errorKey(item)),
    );
    if (introduced.length) {
      return {
        ok: false,
        errors: introduced.map((item) => `[${item.code}] ${item.where}: ${item.message}`),
        codes: [...new Set(introduced.map((item) => item.code))],
        commandIndex: commands.length - 1,
        design: cloneDocument(current.design),
      };
    }

    commit(draft, commandLabel(commands, options?.label));
    const preexisting = (after.items ?? [])
      .filter((item) => item.severity === "error")
      .map((item) => `[preexisting.${item.code}] ${item.where}: ${item.message}（本次改动前就有）`);
    return { ok: true, errors: [], codes: [], warnings: preexisting, design: cloneDocument(draft.design) };
  }

  /** 当前文档的克隆（`{manifest, design}`；R10 的导出入口）。 */
  function getDocument() {
    return cloneDocument(presentDocument());
  }

  /** 完整设计包（含 entries；R10 打包用）。`entries` 未提供时为 undefined。 */
  function getPackage() {
    return { ...cloneDocument(presentDocument()), ...(entries ? { entries: [...entries] } : {}) };
  }

  function undo() {
    const before = presentDocument();
    history = undoWatchfaceEditorHistory(history, sameDocument);
    return presentDocument() !== before;
  }

  function redo() {
    const before = presentDocument();
    history = redoWatchfaceEditorHistory(history, sameDocument);
    return presentDocument() !== before;
  }

  const canUndo = () => canUndoWatchfaceEditorHistory(history);
  const canRedo = () => canRedoWatchfaceEditorHistory(history);
  const isDirty = () => isWatchfaceEditorHistoryDirty(history, checkpoint, sessionId);

  /* ---- 事务（工单 §2.4：一次手势 = 一条撤销记录；R07 拖拽 / R08 滑块现在就要用） ---- */
  function beginTransaction(label = "") {
    history = beginWatchfaceEditorHistoryTransaction(history, { label: String(label ?? "") });
    return true;
  }
  function commitTransaction() {
    const had = history.transactionBase !== null;
    history = commitWatchfaceEditorHistoryTransaction(history, sameDocument);
    return had;
  }
  function cancelTransaction() {
    const had = history.transactionBase !== null;
    history = cancelWatchfaceEditorHistoryTransaction(history);
    return had;
  }
  const inTransaction = () => history.transactionBase !== null;

  /** "刚保存/刚加载"的精确状态：之后撤销回这一点才算干净，改过再撤回来也算干净。 */
  function markSaved() {
    checkpoint = createWatchfaceEditorCheckpoint(history, sessionId);
    return true;
  }

  /** R01 校验器原样出口（R10 发布前自检与 R12 服务端校验同一份代码）。 */
  function validate() {
    return validateDocument(presentDocument());
  }

  function status() {
    const value = presentDocument();
    return {
      sessionId,
      revision: history.present.revision,
      historyLimit: history.limit,
      undoDepth: history.past.length,
      redoDepth: history.future.length,
      canUndo: canUndo(),
      canRedo: canRedo(),
      dirty: isDirty(),
      inTransaction: history.transactionBase !== null,
      /* FX-1277：最近一次改动的可读名（面板/测试用；空串 = 说不出）。 */
      lastLabel: String(history.present?.label || ""),
      componentCount: Array.isArray(value?.design?.components) ? value.design.components.length : 0,
      hasLoadAssets: loadAssets !== null,
      hasEntries: Boolean(entries),
    };
  }

  /**
   * FX-1277：「编辑历史」面板的时间线（过去 → present → 未来）。
   * 每步只带 `label`（内核按命令合成或调用方显式给）与 revision；
   * `position` 是 present 在 steps 里的下标 —— 面板据此标"当前"。
   * 上限仍是 history.limit；更早的已经被丢弃，这里**不伪造**。
   */
  function historySteps() {
    const entries = [...history.past, history.present, ...history.future];
    return {
      steps: entries.map((entry, index) => ({
        index,
        label: String(entry?.label || ""),
        revision: Number(entry?.revision) || 0,
        current: index === history.past.length,
      })),
      position: history.past.length,
      canUndo: canUndo(),
      canRedo: canRedo(),
      limit: history.limit,
    };
  }

  /**
   * 命令覆盖清单（工单 §6：R07/R08 的 UI **只许发出 implemented 的命令**）。
   * 直接把内核认识的表原样带出去，不在这里"再筛一份"。
   */
  function coverage() {
    return {
      implemented: implementedKernelOps(),
      stub: stubKernelOps(),
      unsupported: unsupportedKernelOps(),
      ops: KERNEL_OPS.map((entry) => ({
        op: entry.op,
        kind: entry.kind,
        status: entry.status,
        summary: entry.summary ?? entry.reason ?? "",
        ...(entry.reason ? { reason: entry.reason } : {}),
        ...(entry.alt ? { alt: entry.alt } : {}),
      })),
    };
  }

  /**
   * 与框架无关的总线（照搬上游 `WatchfaceAutomationEditorController.request(method, params)`）。
   * 读回命令（`render_preview` / `check_contrast` / `sample_color`）**留桩**，接口先占位（工单 §3）。
   */
  function request(method, params = {}) {
    const entry = KERNEL_READ_BY_METHOD.get(String(method));
    if (!entry) {
      return {
        ok: false,
        errors: [`[method.unknown] ${String(method)}: 没有这个方法（见 DesignKernelSchema.KERNEL_READ_OPS）`],
        codes: ["method.unknown"],
      };
    }
    if (entry.status !== KERNEL_OP_STATUS.IMPLEMENTED) {
      return {
        ok: false,
        errors: [`[method.not_implemented] ${entry.method}: 本轮留桩（${entry.reason}）`],
        codes: ["method.not_implemented"],
      };
    }
    if (method === "get_document") return { ok: true, result: getDocument() };
    if (method === "get_geometry") {
      const design = presentDocument()?.design ?? {};
      const described = describeEditorLayers(design);
      return {
        ok: true,
        result: {
          ...described,
          placement: { width: described.master.width, height: described.master.height, unit: "pixels" },
        },
      };
    }
    if (method === "validate") return { ok: true, result: validate() };
    if (method === "apply_commands") return { ok: true, result: applyCommands(params?.commands) };
    if (method === "undo") return { ok: true, result: undo() };
    if (method === "redo") return { ok: true, result: redo() };
    return { ok: false, errors: [`[method.unknown] ${String(method)}: 分派缺失`], codes: ["method.unknown"] };
  }

  return {
    getDocument,
    applyCommands,
    undo,
    redo,
    canUndo,
    canRedo,
    isDirty,
    beginTransaction,
    commitTransaction,
    cancelTransaction,
    inTransaction,
    markSaved,
    getPackage,
    validate,
    status,
    coverage,
    historySteps,
    request,
  };
}
