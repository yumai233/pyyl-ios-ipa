/**
 * FX-2237p：官方模板/表盘导入后的**内存交接**。
 *
 * 背景：完整模式工程要同时保存 design + 原始包 entries（base64），
 * 官方包常常超过 10MB，AsyncStorage 可能直接写失败；以前写失败就退回默认 starter，
 * 看起来就是「点导入、载入中、进画布还是预设」。
 *
 * 现在导入页先把 `createProject()` 结果放进这里，编辑器按 designId 直接取内存工程；
 * 落盘仍然尽力而为（成功就持久化，失败也不影响这次进入画布）。
 */
import type {EditorProject} from '../../editor-core';

const pending = new Map<string, EditorProject>();

export function setPendingProProject(id: string, project: EditorProject): void {
  if (!id) return;
  pending.set(id, project);
}

export function takePendingProProject(id: string): EditorProject | null {
  if (!id) return null;
  const project = pending.get(id) ?? null;
  pending.delete(id);
  return project;
}
