/**
 * steps.ts —— App 简易编辑器（向导）的步骤唯一真源：8 步。
 * 息屏拆成「壁纸 / 元素 / 样式」三步（FX-2237s），第 8 步测试里带随机填充。
 * 网页 `face-wizard.js` 有自己的步骤表；两边不再逐字对齐。
 */
export type StepId = 'model' | 'background' | 'elements' | 'style' | 'aodBackground' | 'aodElements' | 'aodStyle' | 'publish';

export type WizardStep = {
  id: StepId;
  title: string;
  hint: string;
  required: boolean;
  /** MIP 机型没有息屏，跳过这两步。 */
  mipSkip: boolean;
};

export const WIZARD_STEPS: readonly WizardStep[] = Object.freeze([
  {
    id: 'model',
    title: '选一块表',
    hint: '先告诉我们要做给哪块表 —— 屏幕尺寸、有没有息屏，都由它决定。',
    required: true,
    mipSkip: false,
  },
  {
    id: 'background',
    title: '选壁纸',
    hint: '先定背景：纯色、渐变或照片。后面每一步都会带着它。',
    required: false,
    mipSkip: false,
  },
  {
    id: 'elements',
    title: '放上时间和内容',
    hint: '时间必须有一份；日期、步数、心率、电量、文字、图片、形状按需要加。',
    required: true,
    mipSkip: false,
  },
  {
    id: 'style',
    title: '调一调样式',
    hint: '在画布上点一个元素，这里改字号 / 颜色 / 对齐 / 描边。',
    required: false,
    mipSkip: false,
  },
  {
    id: 'aodBackground',
    title: '息屏壁纸',
    hint: '建议用纯黑/深色；亮色或照片在息屏下容易频闪。',
    required: false,
    mipSkip: true,
  },
  {
    id: 'aodElements',
    title: '加息屏元素',
    hint: '添加息屏要显示的数据，或一键让整个息屏跟随亮屏。',
    required: false,
    mipSkip: true,
  },
  {
    id: 'aodStyle',
    title: '调息屏样式',
    hint: '和亮屏样式同一套：颜色、字号、效果、位置。',
    required: false,
    mipSkip: true,
  },
  {
    id: 'publish',
    title: '测试与发布',
    hint: '随机填充看效果，然后发布或直接装到表上。',
    required: true,
    mipSkip: false,
  },
] as const);

export const WIZARD_TOTAL = WIZARD_STEPS.length;

export function visibleSteps(mip: boolean): WizardStep[] {
  return WIZARD_STEPS.filter(s => !(s.mipSkip && mip));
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
