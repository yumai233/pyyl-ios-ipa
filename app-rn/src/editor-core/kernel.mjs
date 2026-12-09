/* ============================================================
   editor-core/kernel.mjs — 内核接入点（唯一入口）
   ------------------------------------------------------------
   真源：`src/watchfaces/editor/DesignKernel.mjs`（createStudioKernel，零 React / 零 DOM / 零 Node）。
   这里**只做接线**：details 从工程里取，结果写回工程。命令表、历史、校验、事务全在上游那一份，
   绝不在这里重写（任务书 §3.1「禁止把模型/键逻辑在 RN 里再写一遍」）。
   ============================================================ */
import { STUDIO_KERNEL_EXTRA_METHODS, STUDIO_KERNEL_METHODS, createStudioKernel } from "../../../src/watchfaces/editor/DesignKernel.mjs";
import {
  AUTOMATION_DOMAINS,
  KERNEL_LIMITS,
  KERNEL_OPS,
  implementedKernelOps,
  kernelOpTitle,
  stubKernelOps,
  unsupportedKernelOps,
} from "../../../src/watchfaces/editor/DesignKernelSchema.mjs";

export {
  AUTOMATION_DOMAINS,
  KERNEL_LIMITS,
  KERNEL_OPS,
  STUDIO_KERNEL_EXTRA_METHODS,
  STUDIO_KERNEL_METHODS,
  createStudioKernel,
  kernelOpTitle,
};

export { starterDesign, starterId } from "../../../src/watchfaces/editor/DesignStarter.mjs";
export { createComponent, COMPONENT_BY_TYPE } from "../../../src/watchfaces/editor/DesignComponents.mjs";

/** 内核真正实现的命令名（UI 只准发这些；表来自上游，不在这里写死）。 */
export const IMPLEMENTED_OPS = implementedKernelOps().map((op) => (typeof op === "string" ? op : op.name));
export const STUB_OPS = stubKernelOps().map((op) => (typeof op === "string" ? op : op.name));
export const UNSUPPORTED_OPS = unsupportedKernelOps().map((op) => (typeof op === "string" ? op : op.name));

/** 工程 → 内核。manifest 允许为空（新建稿只有 design）。 */
export function createKernelFor(project) {
  return createStudioKernel({
    details: {
      manifest: project.manifest ?? { name: project.name },
      design: project.design,
      entries: project.entries.map((entry) => entry.path),
    },
  });
}

/** 执行一批命令并把结果写回工程；失败时工程一个字节都不动（内核自己保证原子）。 */
export function applyCommandsToProject(project, commands) {
  const kernel = createKernelFor(project);
  const result = kernel.applyCommands(commands);
  if (!result.ok) return { ok: false, errors: result.errors ?? [], codes: result.codes ?? [], design: project.design };
  project.design = result.design;
  project.designDirty = true;
  return { ok: true, errors: [], warning: result.warnings ?? [], design: project.design };
}

/** 只读一次校验（不落盘、不改工程）。 */
export function validateProject(project) {
  return createKernelFor(project).validate();
}
