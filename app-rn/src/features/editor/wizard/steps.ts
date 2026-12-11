/**
 * steps.ts —— 七步向导，唯一真源是 src/web/components/face-wizard.js 第 18–24 行。
 * 顺序、id、标题、hint 一字不改；这里只是 TS 化。
 */
export type StepId = 'model' | 'background' | 'elements' | 'style' | 'aod' | 'aodStyle' | 'publish';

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
    id: 'aod',
    title: '加息屏',
    hint: '只做一件事：加息屏元素，或者让整个息屏跟随亮屏。',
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
    title: '模拟与发布',
    hint: '最后一步在模拟器里看效果，然后发布或直接装到表上。',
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
