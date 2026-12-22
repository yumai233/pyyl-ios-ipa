/**
 * index.ts — editor-core 的唯一 TS 入口（完整模式 UI 只从这里 import）。
 *
 * 分层（任务书 §3.1）：
 *   features/editor-pro/**（视图+手势） → editor-core（本层，适配） → src/watchfaces/editor/*.mjs（模型真源）
 *
 * 本层不实现任何模型规则：命令、校验、历史、几何、主题全部来自 `.mjs`；
 * 这里只提供 **类型** 和 **工程态**（design + config 文本 + touched）。
 */
import * as projectModule from './project.mjs';
import * as historyModule from './history.mjs';
import * as kernelModule from './kernel.mjs';
import * as panelsModule from './panels.mjs';
import * as sceneModule from './scene.mjs';
import * as labelsModule from './labels.mjs';
import * as configTextModule from './config-text.mjs';

export type ProjectEntry = {path: string; data: Uint8Array};
export type ConfigDoc = {
  path: string;
  text: string;
  parsed: Record<string, string>;
  keys: string[];
  touched: Map<string, string | null>;
};
export type EditorProject = {
  name: string;
  entries: ProjectEntry[];
  originalFingerprint: string;
  design: Record<string, any>;
  manifest: Record<string, any> | null;
  resolutionDir: string;
  configs: Map<string, ConfigDoc>;
  designDirty: boolean;
  configDirty: boolean;
};
export type CommandResult = {ok: boolean; errors?: string[]; codes?: string[]; design?: Record<string, any>};
export type CommandHost = {
  project: EditorProject;
  run: (label: string, mutate: (tools: {applyCommands: (commands: any[]) => CommandResult; setConfig: (path: string, key: string, value: string | null) => boolean}) => boolean | void) => {ok: boolean; label?: string; unchanged?: boolean};
  applyCommands: (commands: any[]) => CommandResult;
  setConfig: (path: string, key: string, value: string | null) => boolean;
  undo: () => {ok: boolean; label?: string};
  redo: () => {ok: boolean; label?: string};
  canUndo: () => boolean;
  canRedo: () => boolean;
  undoLabel: () => string;
  redoLabel: () => string;
  history: () => string[];
  isDirty: () => boolean;
  markSaved: () => void;
};

export type PanelField = {
  key: string;
  label: string;
  control: string;
  zone: string;
  version: number | null;
  native: boolean;
  aliases: string[];
  observed: number;
  sample: string;
};
export type Panel = {
  id: string;
  zone: string;
  order: number;
  title: string;
  subtitle: string;
  kind: 'config';
  fields: PanelField[];
  count: number;
};
export type SceneLayer = {
  id: string;
  type: string;
  box: {x: number; y: number; w: number; h: number};
  visible: boolean;
  order: number;
  text: string;
  color: string | null;
  role: string | null;
  effects: Record<string, any> | null;
  asset: string;
  imageUri: string | null;
  /** 数据图标（官方图标资产）的 data URI。 */
  iconUri: string | null;
  style: Record<string, any> | null;
  binding: Record<string, any> | null;
  rotation: number;
  opacity: number;
  locked: boolean;
  /** 官方字模整帧（数字 0-9），有就按帧渲染文字。 */
  glyphFrames: {dataUrl: string; w: number; h: number}[] | null;
  /** 星期/月份单帧索引（Monday=0 / 月份 0–11）。 */
  glyphFrameIndex: number | null;
};
export type SceneBackground = {
  color: string;
  opacity: number;
  gradient: {enabled?: boolean; kind?: 'linear' | 'radial' | 'mirror'; from?: string; to?: string; angle?: number} | null;
  imageUri: string | null;
};
export type Scene = {
  target: number;
  mode: 'bright' | 'aod';
  master: {width: number; height: number};
  layers: SceneLayer[];
  background: SceneBackground;
  scene: Record<string, any>;
};

const project = projectModule as any;
const history = historyModule as any;
const kernel = kernelModule as any;
const panels = panelsModule as any;
const scene = sceneModule as any;
const labels = labelsModule as any;
const configText = configTextModule as any;

export const createProject = project.createProject as (input: {
  entries?: ProjectEntry[];
  design: Record<string, any>;
  manifest?: Record<string, any> | null;
  name?: string;
}) => EditorProject;
export const createBlankProject = project.createBlankProject as (input: {
  design: Record<string, any>;
  name?: string;
  manifest?: Record<string, any> | null;
}) => EditorProject;
export const configPaths = project.configPaths as (project: EditorProject) => string[];
export const mainConfigPath = project.mainConfigPath as (project: EditorProject) => string | null;
export const aodConfigPath = project.aodConfigPath as (project: EditorProject) => string | null;
export const getConfig = project.getConfig as (project: EditorProject, path: string, key: string) => string | undefined;
export const findConfigKey = project.findConfigKey as (project: EditorProject, key: string) => {path: string; key: string; value: string} | null;
export const setConfig = project.setConfig as (project: EditorProject, path: string, key: string, value: string | null) => boolean;
export const renderConfigText = project.renderConfigText as (project: EditorProject, path: string) => string;
export const exportEntries = project.exportEntries as (project: EditorProject) => ProjectEntry[];
export const isDirty = project.isDirty as (project: EditorProject) => boolean;
export const configRows = project.configRows as (project: EditorProject) => Array<{path: string; key: string; value: string | undefined; shape: string}>;
export const resolutionOf = project.resolutionOf as (project: EditorProject) => number;
export const snapshotProject = project.snapshotProject as (project: EditorProject) => Record<string, any>;
export const restoreProject = project.restoreProject as (project: EditorProject, snapshot: Record<string, any>) => void;

export const createCommandHost = history.createCommandHost as (project: EditorProject) => CommandHost;
export const HISTORY_LIMIT = history.HISTORY_LIMIT as number;

export const createKernelFor = kernel.createKernelFor as (project: EditorProject) => any;
export const applyCommandsToProject = kernel.applyCommandsToProject as (project: EditorProject, commands: any[]) => CommandResult;
export const validateProject = kernel.validateProject as (project: EditorProject) => {ok: boolean; items?: Array<Record<string, any>>};
export const IMPLEMENTED_OPS = kernel.IMPLEMENTED_OPS as string[];
export const KERNEL_OPS = kernel.KERNEL_OPS as Array<Record<string, any>>;
export const KERNEL_LIMITS = kernel.KERNEL_LIMITS as Record<string, number>;
export const AUTOMATION_DOMAINS = kernel.AUTOMATION_DOMAINS as Array<{id: string; title: string; summary: string}>;
export const starterDesign = kernel.starterDesign as (options?: Record<string, any>) => {design: Record<string, any>; manifest: Record<string, any>};
export const createComponent = kernel.createComponent as (options: {
  type: string;
  existing?: Array<Record<string, any>>;
  name?: string;
  z?: number;
  box?: Record<string, any>;
  binding?: Record<string, any>;
  style?: Record<string, any>;
}) => Record<string, any> | null;
export const COMPONENT_BY_TYPE = kernel.COMPONENT_BY_TYPE as Record<string, Record<string, any>>;

export const KEY_INVENTORY = panels.KEY_INVENTORY as Array<Record<string, any>>;
export const KEY_INVENTORY_STATS = panels.KEY_INVENTORY_STATS as Record<string, number>;
export const PANEL_ORDER = panels.PANEL_ORDER as string[];
export const ZONE_TITLES = panels.ZONE_TITLES as Record<string, string>;
export const ZONE_SUBTITLES = panels.ZONE_SUBTITLES as Record<string, string>;
export const INSPECTOR_FIELDS = panels.INSPECTOR_FIELDS as Record<string, string>;
export const INSPECTOR2_GROUPS = panels.INSPECTOR2_GROUPS as Record<string, string[]>;
export const COMPONENTS = panels.COMPONENTS as Array<Record<string, any>>;
export const buildConfigPanels = panels.buildConfigPanels as (inventory?: Array<Record<string, any>>) => Panel[];
export const panelForZone = panels.panelForZone as (zone: string) => Panel | null;
export const fieldForKey = panels.fieldForKey as (key: string) => PanelField | null;
export const coverageStats = panels.coverageStats as () => {total: number; withUi: number; observed: number; passthrough: number; byZone: Record<string, number>};
export const inspectorRows = panels.inspectorRows as () => Array<{id: string; path: string; label: string; control: string; min?: number; max?: number; step?: number; unit?: string; options?: string[]; labels?: string[]}>;
export const inspectorGroupsFor = panels.inspectorGroupsFor as (type: string) => string[];
export const readPath = panels.readPath as (target: any, path: string) => any;
export const writePath = panels.writePath as (target: any, path: string, value: any) => any;

export const buildScene = scene.buildScene as (project: EditorProject, options?: {target?: number; mode?: 'bright' | 'aod'; sample?: Record<string, any>; withImages?: boolean; officialFont?: {id: string; kind?: string; frames: {dataUrl: string; w: number; h: number}[]} | null}) => Scene;
export const buildAodScene = scene.buildAodScene as (project: EditorProject, options?: Record<string, any>) => Scene;
export const hitTest = scene.hitTest as (scene: Scene, x: number, y: number) => SceneLayer | null;
export const selectionBox = scene.selectionBox as (scene: Scene, id: string) => Record<string, any> | null;
export const resolveAsset = scene.resolveAsset as (project: EditorProject, asset: string) => ProjectEntry | null;
export const sceneSize = scene.sceneSize as (scene: Scene, viewWidth: number) => {width: number; height: number; scale: number};
export const DESIGN_MASTER = scene.DESIGN_MASTER as {width: number; height: number};
export const EDITOR_MASTER = scene.EDITOR_MASTER as {width: number; height: number};

export const labelFor = labels.labelFor as (key: string) => string;
export const labelForInspector = labels.labelForInspector as (id: string) => string;

export const parseCorosWatchfaceConfig = configText.parseCorosWatchfaceConfig as (text: string) => Record<string, string>;
export const applyConfigEdits = configText.applyConfigEdits as (text: string, edits: Map<string, string | null>) => string;
export const diffConfigText = configText.diffConfigText as (before: string, after: string) => {changed: Array<{key: string; before: string | null; after: string | null}>; identical: boolean};
export const valueShapeOf = configText.valueShapeOf as (value: string) => string;
export const configKeysInText = configText.configKeysInText as (text: string) => string[];

import * as legacyDateMigrationModule from './legacyDateMigration.mjs';
const legacyDateMigration = legacyDateMigrationModule as any;
export const migrateLegacyProDateDesign = legacyDateMigration.migrateLegacyProDateDesign as (design: Record<string, any>) => Record<string, any>;
export const restoreLegacyProDateDesign = legacyDateMigration.restoreLegacyProDateDesign as (design: Record<string, any>) => Record<string, any>;
export const hasLegacyProDateIssues = legacyDateMigration.hasLegacyProDateIssues as (design: Record<string, any>) => boolean;
