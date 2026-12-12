/**
 * FX-2237u：官方模板/表盘「简易编辑器」导入的内存交接。
 *
 * 简单编辑器的 `EditorDesign` 里会带官方字模帧/背景 dataURL，直接写 AsyncStorage 可能超限；
 * 导入页先把转换结果放这里，Wizard 按 designId 直接取，落盘仍尽力而为。
 */
import type {EditorDesign} from '../../domain/types';

const pending = new Map<string, EditorDesign>();

export function setPendingSimpleDesign(id: string, design: EditorDesign): void {
  if (!id) return;
  pending.set(id, design);
}

export function takePendingSimpleDesign(id: string): EditorDesign | null {
  if (!id) return null;
  const design = pending.get(id) ?? null;
  pending.delete(id);
  return design;
}
