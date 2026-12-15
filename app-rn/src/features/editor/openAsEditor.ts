/**
 * openAsEditor.ts —— 「这份东西用哪个编辑器打开」的唯一判断。
 *
 * 站长 2026-12-13：
 *   「未来就只有简易编辑器和完整编辑器……不要再多写了，将其他没有的都删掉，就这两套。」
 *
 * 全 App 只有两条编辑路由：`Wizard`（简易编辑器）/ `EditorPro`（完整编辑器）。
 * 旧的 `EditorScreen` 已删除 —— 它原来只是「草稿 / 市场作品 / ZIP 导入」的分流口，
 * 分流规则搬到这里，任何页面都不要再自己判断第三种编辑器。
 */
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import type {Design} from '../../domain/types';
import type {RootStackParamList} from '../../app/navigation/types';
import {saveDraft} from '../../data/local/drafts';
import {designIdForListing} from '../../engine/bridge';
import {mark} from '../../app/breadcrumb';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** 完整设计（内核 components、没有简易层）→ 只能进完整编辑器。 */
export function isFullDesign(design: unknown): boolean {
  const d = design as {components?: unknown; layers?: unknown} | null | undefined;
  return Array.isArray(d?.components) && !Array.isArray(d?.layers);
}

/** 继续编辑一份草稿：完整设计进完整编辑器，其余一律进简易编辑器。 */
export function openDraftInEditor(nav: Nav, id: string, design: unknown, fromCreate = true): void {
  if (isFullDesign(design)) {
    mark(`nav:EditorPro:${id}`);
    nav.navigate('EditorPro', {designId: id, fromCreate});
    return;
  }
  mark(`nav:Wizard:${id}`);
  nav.navigate('Wizard', {designId: id, fromCreate});
}

/**
 * 「用这个做底稿」：把市场作品转成一份简易草稿，再进简易编辑器。
 * 规则与旧 `EditorScreen` 相同（名称带「副本」、按当前机型），只是入口现在只有这里一处。
 */
export async function openMarketDesignAsDraft(nav: Nav, design: Design, targetId?: string): Promise<void> {
  const seed = designIdForListing(design, targetId || 'pace-4');
  /* 2026-12-14：从社区作品「改编」得到的稿子不是自己做的 —— 安装自用可以，不能投稿。
     `origin` 是 PublishRights（Link G17）唯一判据的输入，不能只在界面藏按钮。 */
  seed.origin = 'import';
  seed.importMeta = {source: 'community', faceId: String(design.id || '')};
  const id = `simple-${Date.now().toString(36)}`;
  await saveDraft({
    id,
    name: seed.name,
    targetId: seed.targetId,
    updatedAt: new Date().toISOString(),
    design: seed,
    editorMode: 'wizard',
    wizardStep: 'model',
  }).catch(() => {});
  mark(`nav:Wizard:${id}`);
  nav.navigate('Wizard', {designId: id, fromCreate: true});
}
