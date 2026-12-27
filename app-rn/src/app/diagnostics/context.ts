/**
 * 诊断上下文（内存同步保存）：崩溃/卡死发生时，把「当时在干什么」一起写进崩溃记录。
 *
 *  · 编辑器（简易 Wizard / 完整 EditorPro）：草稿 id、表盘名、目标机型、当前步骤/面板、亮屏/息屏图层数、选中元素、加载错误；
 *  · 安装页 / 详情页：当前表盘 id / 名称 / key / 安装阶段与错误；
 *  · 只用于本机诊断报告，不联网、不上传；读不到就不写，绝不影响主流程。
 */
export type EditorDiagContext = {
  mode: 'wizard' | 'pro' | string;
  draftId?: string;
  name?: string;
  targetId?: string;
  step?: string;
  panel?: string;
  aodMode?: boolean;
  selection?: string | null;
  layers?: number;
  aodLayers?: number;
  loadError?: string;
  loading?: boolean;
  saving?: boolean;
  active?: boolean;
  updatedAt?: string;
};

export type ScreenDiagContext = {
  screen: 'detail' | 'install' | 'editor' | string;
  workId?: string;
  workKey?: string;
  workName?: string;
  targetId?: string;
  installStage?: string;
  installPercent?: number;
  installError?: string;
  installVerification?: string;
  installWarn?: string;
  updatedAt?: string;
};

export type DiagSnapshot = {
  editor: EditorDiagContext | null;
  screen: ScreenDiagContext | null;
};

let editorContext: EditorDiagContext | null = null;
let screenContext: ScreenDiagContext | null = null;

function stamp(): string {
  try {
    return new Date().toISOString();
  } catch {
    return '';
  }
}

/** 更新编辑器上下文；传 null 清空。 */
export function setEditorDiagContext(patch: Partial<EditorDiagContext> | null): void {
  if (patch === null) {
    editorContext = null;
    return;
  }
  editorContext = {...(editorContext || {mode: 'wizard'}), ...patch, updatedAt: stamp()};
}

/** 标记编辑器已离开（保留最后一份上下文给后续崩溃参考）。 */
export function markEditorDiagInactive(): void {
  if (!editorContext) return;
  editorContext = {...editorContext, active: false, updatedAt: stamp()};
}

/** 更新当前屏幕/表盘/安装上下文；传 null 清空。 */
export function setScreenDiagContext(patch: Partial<ScreenDiagContext> | null): void {
  if (patch === null) {
    screenContext = null;
    return;
  }
  screenContext = {...(screenContext || {screen: ''}), ...patch, updatedAt: stamp()};
}

/** 仅当当前屏幕上下文属于指定 screen 时清空，避免子页面卸载误清父页面上下文。 */
export function clearScreenDiagContext(screen?: string): void {
  if (!screenContext) return;
  if (screen && screenContext.screen !== screen) return;
  screenContext = null;
}

export function getDiagSnapshot(): DiagSnapshot {
  return {
    editor: editorContext ? {...editorContext} : null,
    screen: screenContext ? {...screenContext} : null,
  };
}