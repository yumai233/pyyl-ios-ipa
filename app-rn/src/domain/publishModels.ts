/**
 * publishModels.ts —— 发布时可选的全部手表机型（唯一真源：`src/coros/CorosDeviceRegistry.mjs`）。
 *
 * 站长 2026-12-13：
 *   「机型一定要全 —— 像 PACE 3 跟 PACE 2 都用的同一组分辨率，但所有机型都要能选；
 *     十几个机型，现在只有几款太少了。」
 *
 * 怎么读这张表：
 *   · `label` 是用户在发布面板里看到的名字；
 *   · `targetId` 是**编译目标**（引擎只认这 8 个分辨率组，见
 *     `src/watchfaces/bincompiler/watchfaceTargets.mjs`）；
 *   · 同一分辨率的机型编译结果完全相同（例如 PACE 3 / PACE 2 / PACE M1 / KIPRUN 都是 240 MIP），
 *     所以它们共用 `pace-3` 这一组 —— 与网页端 linkGroup 同一个口径。
 *
 * 218×218（APEX 42mm）目前编译链没有这一组，先不放进来，避免选完必失败。
 */
export type PublishModel = {
  /** 用户看到的名字。 */
  label: string;
  /** 编译目标（8 个引擎机型之一）。 */
  targetId: string;
  /** 分辨率（只用于显示，不参与编译）。 */
  resolution: number;
  family: string;
};

export const PUBLISH_MODELS: readonly PublishModel[] = Object.freeze([
  {label: 'PACE 4 Pro', targetId: 'pace-4-pro', resolution: 466, family: 'PACE'},
  {label: 'PACE 4', targetId: 'pace-4', resolution: 390, family: 'PACE'},
  {label: 'PACE 3', targetId: 'pace-3', resolution: 240, family: 'PACE'},
  {label: 'PACE 2', targetId: 'pace-3', resolution: 240, family: 'PACE'},
  {label: 'PACE M1', targetId: 'pace-3', resolution: 240, family: 'PACE'},
  {label: 'PACE Pro', targetId: 'pace-pro', resolution: 416, family: 'PACE'},
  {label: 'APEX 4 46mm', targetId: 'apex-4', resolution: 260, family: 'APEX'},
  {label: 'APEX 4 42mm', targetId: 'pace-3', resolution: 240, family: 'APEX'},
  {label: 'APEX 2 Pro', targetId: 'apex-4', resolution: 260, family: 'APEX'},
  {label: 'APEX 2', targetId: 'pace-3', resolution: 240, family: 'APEX'},
  {label: 'APEX Pro', targetId: 'pace-3', resolution: 240, family: 'APEX'},
  {label: 'APEX 46mm', targetId: 'pace-3', resolution: 240, family: 'APEX'},
  {label: 'VERTIX 2', targetId: 'vertix-2', resolution: 280, family: 'VERTIX'},
  {label: 'VERTIX 2S', targetId: 'vertix-2s', resolution: 280, family: 'VERTIX'},
  {label: 'VERTIX', targetId: 'pace-3', resolution: 240, family: 'VERTIX'},
  {label: 'NOMAD', targetId: 'nomad', resolution: 260, family: 'NOMAD'},
  {label: 'KIPRUN GPS 500', targetId: 'pace-3', resolution: 240, family: 'KIPRUN'},
] as const);

export const PUBLISH_FAMILIES = ['PACE', 'APEX', 'VERTIX', 'NOMAD', 'KIPRUN'] as const;

/** 默认选中：分辨率最高的那一款（编辑画布也是它，发布时用户可改）。 */
export const DEFAULT_PUBLISH_MODEL = PUBLISH_MODELS[0];

export function publishModelByLabel(label: string): PublishModel | null {
  return PUBLISH_MODELS.find(model => model.label === label) ?? null;
}
