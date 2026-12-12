/**
 * tabForComponent.ts —— 点画布上的元素 → 打开**能改它的那个面板**（唯一映射表）
 *
 * 站长 2026-12-13：
 *   「点击那个元素，它对应能够编辑它的面板才能够进行修改。
 *    完全照搬网页端编辑器，把两边的优点深度耦合。」
 *
 * 只做一件事：按组件类型/用途给出页签 id。选中后 `useProEditor.selectedLayer`
 * 已经是这个组件，各页签本来就读它，所以不需要第二套选中状态。
 */
import type {EditorTabId} from './panels/EditorTabs';

type AnyComponent = {
  type?: string;
  style?: Record<string, any>;
  binding?: Record<string, any>;
  imageLayer?: string;
};

export function tabForComponent(component: AnyComponent | null | undefined, opts: {aod?: boolean} = {}): EditorTabId {
  if (opts.aod) return 'aod';
  if (!component) return 'arrange';
  const type = String(component.type || '');
  const binding = component.binding || {};
  const style = component.style || {};

  if (String(binding.chartPage || '')) return 'chart';
  if (type === 'time') return 'clock';
  if (type === 'date') return 'date';
  if (type === 'heartRate' || type === 'battery' || type === 'progress') return 'live';
  if (type === 'number') return 'live';
  if (type === 'image') {
    const layer = String(binding.layer || component.imageLayer || style.imageLayer || '');
    if (layer === 'background') return 'background';
    return 'arrange';
  }
  if (type === 'text' || type === 'shape') return 'arrange';
  /* 有图标字形的通用元素（状态/图标层）优先去图标页。 */
  if (style.iconGlyph || style.iconAssetId) return 'icons';
  return 'arrange';
}
