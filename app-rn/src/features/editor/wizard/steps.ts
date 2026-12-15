/**
 * steps.ts —— App 简易编辑器（向导）的步骤唯一真源：8 步。
 * 息屏拆成「壁纸 / 元素 / 样式」三步（FX-2237s），第 8 步测试里带随机填充。
 * 2026-12-15（站长）：步骤标题按「选表 → 亮屏壁纸 → 亮屏元素 → 亮屏样式 →
 * 息屏壁纸 → 息屏元素 → 息屏样式 → 测试」；每步下面不再放解释文字。
 */
export type StepId = 'model' | 'background' | 'elements' | 'style' | 'aodBackground' | 'aodElements' | 'aodStyle' | 'publish';

export type WizardStep = {
  id: StepId;
  title: string;
  hint: string;
  required: boolean;
  /** 该步骤是息屏编辑：MIP 手表没有息屏显示，但仍允许编辑（供以后上架网页给 A 屏用户下载）。 */
  mipSkip: boolean;
};

export const WIZARD_STEPS: readonly WizardStep[] = Object.freeze([
  {id: 'model', title: '选择一块表', hint: '', required: true, mipSkip: false},
  {id: 'background', title: '选择亮屏壁纸', hint: '', required: false, mipSkip: false},
  {id: 'elements', title: '放上亮屏元素', hint: '', required: true, mipSkip: false},
  {id: 'style', title: '调整亮屏元素样式', hint: '', required: false, mipSkip: false},
  {id: 'aodBackground', title: '选择息屏壁纸', hint: '', required: false, mipSkip: true},
  {id: 'aodElements', title: '添加息屏元素', hint: '', required: false, mipSkip: true},
  {id: 'aodStyle', title: '调整息屏元素样式', hint: '', required: false, mipSkip: true},
  {id: 'publish', title: '测试', hint: '', required: true, mipSkip: false},
] as const);

export const WIZARD_TOTAL = WIZARD_STEPS.length;

export function visibleSteps(_mip: boolean): WizardStep[] {
  /* 2026-12-15（站长）：M 屏用户也要能编辑息屏，只是装到自己的表上不显示；
     息屏步骤不再按机型跳过，MIP 页面里用醒目提示说明用途。 */
  return WIZARD_STEPS.slice();
}

export function nextStepId(current: StepId, mip: boolean, dir: 1 | -1): StepId | null {
  const ids = visibleSteps(mip).map(s => s.id);
  const i = ids.indexOf(current);
  const target = ids[i + dir];
  return target ?? null;
}

/**
 * 这一页能不能往下走。与网页 `wizardCheck` 同两条硬闸：
 *   第 1 步必须有机型；第 3 步必须有时间。
 * 其它页一律放行（都有默认值）。
 */
export function checkStep(
  id: StepId,
  {hasModel, hasTime}: {hasModel: boolean; hasTime: boolean},
): {ok: boolean; message: string} {
  if (id === 'model' && !hasModel) {
    return {ok: false, message: '先选一块表 —— 屏幕尺寸和息屏都由它决定'};
  }
  if (id === 'elements' && !hasTime) {
    return {ok: false, message: '至少放一份时间（时 / 分），其它都可以以后再加'};
  }
  return {ok: true, message: ''};
}
