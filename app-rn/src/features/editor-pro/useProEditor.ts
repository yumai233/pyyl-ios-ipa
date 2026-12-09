/**
 * useProEditor.ts — 完整模式的状态机（唯一写入口）
 *
 * 纪律：
 *   · 所有改动都经过 `CommandHost.run(label, ...)` ⇒ 一次操作 = 一步撤销；
 *   · design 改动只能发内核命令（不在这里拼 design JSON）；
 *   · config 改动只能走 `setConfig`（touched 表 + 原文 passthrough）；
 *   · 本文件不渲染任何东西。
 */
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  buildScene,
  createBlankProject,
  createCommandHost,
  createProject,
  createComponent,
  exportEntries,
  mainConfigPath,
  setConfig as writeConfig,
  starterDesign,
  validateProject,
  type CommandHost,
  type EditorProject,
  type PanelField,
  type ProjectEntry,
  type Scene,
} from '../../editor-core';
import {getDraft, saveDraft} from '../../data/local/drafts';
import {loadStoredProject, saveProProject} from '../../data/local/proProject';
import {buildClockStyleCommands} from '../../../../src/watchfaces/editor/EditorClock.mjs';
import type {Draft} from '../../domain/types';

export type ProPanelId =
  | 'layers'
  | 'inspector'
  | `config:${string}`
  | 'aod'
  | 'simulate'
  | 'publish'
  | 'import'
  | 'install'
  | 'automation';

export type SimulationSample = {at: string; values: Record<string, number>; sceneId?: string};

export const DEFAULT_SAMPLE: SimulationSample = {
  at: '2026-03-14T10:08:00.000Z',
  values: {battery: 62, steps: 8200, heartRate: 72},
  sceneId: 'daily',
};

const TARGETS: {id: string; resolution: number; label: string}[] = [
  {id: 'pace-4', resolution: 390, label: 'PACE 4'},
  {id: 'pace-3', resolution: 240, label: 'PACE 3'},
  {id: 'pace-pro', resolution: 416, label: 'PACE Pro'},
  {id: 'apex-4', resolution: 416, label: 'APEX 4'},
  {id: 'nomad', resolution: 466, label: 'NOMAD'},
];

export function targetOptions() {
  return TARGETS;
}

function resolutionFor(targetId: string): number {
  return TARGETS.find(target => target.id === targetId)?.resolution ?? 390;
}

function newDraftId(): string {
  return `pro-${Date.now().toString(36)}`;
}

/** 在 design 的四个图层数组里找组件（scene 的 id 可能来自 sprites/elements/nativeData）。 */
export function findLayer(project: EditorProject, id: string): {list: string; component: Record<string, any>} | null {
  const design = project.design as Record<string, any>;
  for (const list of ['components', 'sprites', 'backgroundElements', 'nativeData']) {
    const items = Array.isArray(design[list]) ? (design[list] as Record<string, any>[]) : [];
    const found = items.find(item => item?.id === id);
    if (found) return {list, component: found};
  }
  return null;
}

type Options = {designId?: string; targetId?: string; initialPanel?: ProPanelId | null};

export function useProEditor(options: Options = {}) {
  const [draftId, setDraftId] = useState(options.designId ?? newDraftId());
  const [targetId, setTargetId] = useState(options.targetId ?? 'pace-4');
  const [target, setTarget] = useState(() => resolutionFor(options.targetId ?? 'pace-4'));
  const [project, setProject] = useState<EditorProject>(() => {
    const starter = starterDesign({name: '我的表盘'});
    const created = createBlankProject({design: starter.design, name: starter.manifest?.name ?? '我的表盘', manifest: starter.manifest});
    return created;
  });
  const [version, setVersion] = useState(0);
  const [selection, setSelection] = useState<string | null>(null);
  const [panel, setPanel] = useState<ProPanelId | null>(options.initialPanel ?? null);
  const [aodMode, setAodMode] = useState(false);
  const [sample, setSample] = useState<SimulationSample>(DEFAULT_SAMPLE);
  const [toast, setToast] = useState('');
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(Boolean(options.designId));
  const [bin, setBin] = useState<{bytes: Uint8Array; sha256: string; magic: string; model: string} | null>(null);

  const hostRef = useRef<CommandHost | null>(null);
  if (!hostRef.current) hostRef.current = createCommandHost(project);

  const bump = useCallback(() => setVersion(value => value + 1), []);
  const say = useCallback((message: string) => {
    setToast(message);
    setTimeout(() => setToast(current => (current === message ? '' : current)), 2200);
  }, []);

  const replaceProject = useCallback(
    (next: EditorProject) => {
      hostRef.current = createCommandHost(next);
      setProject(next);
      bump();
    },
    [bump],
  );

  /* 打开已有草稿：先 DB 草稿（简单模式格式），再完整模式工程（带原始包条目）。 */
  useEffect(() => {
    if (!options.designId) return;
    let alive = true;
    (async () => {
      try {
        const stored = await loadStoredProject(options.designId as string);
        const draft = await getDraft(options.designId as string);
        if (!alive) return;
        if (stored) {
          const next = createProject({entries: stored.entries, design: stored.design, manifest: stored.manifest, name: stored.name});
          for (const saved of stored.configs) {
            const doc = next.configs.get(saved.path);
            if (!doc) continue;
            for (const [key, value] of saved.touched) doc.touched.set(key, value);
          }
          next.configDirty = stored.configDirty;
          next.designDirty = stored.designDirty;
          replaceProject(next);
        } else if (draft && Array.isArray((draft.design as any)?.components)) {
          replaceProject(createProject({design: draft.design as any, name: draft.name, entries: []}));
        }
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [options.designId, replaceProject]);

  const scene: Scene = useMemo(
    () => buildScene(project, {target, mode: aodMode ? 'aod' : 'bright', sample}),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [project, version, target, aodMode, sample],
  );

  const host = hostRef.current as CommandHost;

  const commit = useCallback(
    (label: string, mutate: Parameters<CommandHost['run']>[1]) => {
      const result = host.run(label, mutate);
      if (result.ok) bump();
      else if (!result.unchanged) say(`${label}：没有生效`);
      return result;
    },
    [host, bump, say],
  );

  const command = useCallback(
    (label: string, commands: Record<string, any>[]) => commit(label, ({applyCommands}) => {
      const result = applyCommands(commands);
      if (!result.ok) say(result.errors?.[0] ?? '命令失败');
      return result.ok;
    }),
    [commit, say],
  );

  const setConfigField = useCallback(
    (path: string, field: PanelField, value: string | null) =>
      commit(`改 ${field.label}`, ({setConfig}) => setConfig(path, field.key, value)),
    [commit],
  );

  const selectedLayer = useMemo(() => scene.layers.find(layer => layer.id === selection) ?? null, [scene, selection]);

  const moveSelectedBy = useCallback(
    (dx: number, dy: number, label = '移动') => {
      if (!selectedLayer) return;
      const scale = 800 / scene.target;
      const box = {
        x: Math.round(selectedLayer.box.x + dx) * scale,
        y: Math.round(selectedLayer.box.y + dy) * scale,
        w: Math.round(selectedLayer.box.w) * scale,
        h: Math.round(selectedLayer.box.h) * scale,
      };
      command(label, [{op: 'update_component', id: selectedLayer.id, patch: {box}}]);
    },
    [selectedLayer, scene.target, command],
  );

  const setSelectedBox = useCallback(
    (box: {x: number; y: number; w: number; h: number}, label = '调整位置') => {
      if (!selectedLayer) return;
      const scale = 800 / scene.target;
      command(label, [
        {
          op: 'update_component',
          id: selectedLayer.id,
          patch: {box: {x: Math.round(box.x * scale), y: Math.round(box.y * scale), w: Math.round(box.w * scale), h: Math.round(box.h * scale)}},
        },
      ]);
    },
    [selectedLayer, scene.target, command],
  );

  const centerSelected = useCallback(() => {
    if (!selectedLayer) return;
    const x = (scene.target - selectedLayer.box.w) / 2;
    setSelectedBox({...selectedLayer.box, x}, '居中');
  }, [selectedLayer, scene.target, setSelectedBox]);

  const toggleVisible = useCallback(
    (id: string) => {
      const found = findLayer(project, id);
      if (!found) return;
      command('显示 / 隐藏', [{op: 'set_visibility', id, visible: found.component.visible === false}]);
    },
    [project, command],
  );

  const toggleLock = useCallback(
    (id: string) => {
      const found = findLayer(project, id);
      if (!found) return;
      command('锁定 / 解锁', [{op: 'set_locked', id, locked: !found.component.locked}]);
    },
    [project, command],
  );

  const duplicateSelected = useCallback(() => {
    if (!selectedLayer) return;
    command('复制图层', [{op: 'duplicate_component', id: selectedLayer.id}]);
  }, [selectedLayer, command]);

  const removeSelected = useCallback(() => {
    if (!selectedLayer) return;
    command('删除图层', [{op: 'remove_component', id: selectedLayer.id}]);
    setSelection(null);
  }, [selectedLayer, command]);

  const renameLayer = useCallback(
    (id: string, name: string) => command('重命名', [{op: 'update_component', id, patch: {name}}]),
    [command],
  );

  const reorderLayer = useCallback(
    (id: string, direction: -1 | 1) => {
      const order = scene.layers.slice().sort((a, b) => a.order - b.order).map(layer => layer.id);
      const index = order.indexOf(id);
      const next = index + direction;
      if (index < 0 || next < 0 || next >= order.length) return;
      [order[index], order[next]] = [order[next], order[index]];
      command('调整层级', [{op: 'set', path: '/design/layerOrder', value: order}]);
    },
    [scene, command],
  );

  const setStyleValue = useCallback(
    (id: string, path: string, value: unknown) => {
      if (path.startsWith('style.')) {
        command('改属性', [{op: 'set_style', id, patch: {[path.slice('style.'.length)]: value}}]);
        return;
      }
      command('改属性', [{op: 'update_component', id, patch: {[path]: value}}]);
    },
    [command],
  );

  /** binding 层的值（文字内容 / 日期语言 / 时钟版式…）：浅合并后整块写回。 */
  const setBindingValue = useCallback(
    (id: string, key: string, value: unknown) => {
      const found = findLayer(project, id);
      if (!found) return;
      const binding = {...(found.component.binding ?? {}), [key]: value};
      command('改内容', [{op: 'update_component', id, patch: {binding}}]);
    },
    [project, command],
  );

  /** 时钟版式（Analog / Digital / Stacked / Under the clock…）：命令由 EditorClock 给。 */
  const applyClockStyle = useCallback(
    (id: string, style: string) => {
      const commands = buildClockStyleCommands(project.design, id, style as any);
      if (!commands || !commands.length) {
        say('这个版式需要先有时/分两层（C-LINK 同）。');
        return {ok: false as const};
      }
      return commit(`时钟版式：${style}`, ({applyCommands}) => applyCommands(commands).ok);
    },
    [project, commit, say],
  );

  const addComponent = useCallback(
    (type: string) => {
      const component = createComponent({type, existing: (project.design.components ?? []) as any[]});
      if (!component) return {ok: false};
      const label = ({time: '时间', text: '文字', image: '图片', shape: '形状', date: '日期', battery: '电量', heartRate: '心率', number: '数字', progress: '进度', stateIcon: '状态图标', analog: '指针'} as Record<string, string>)[type] ?? type;
      const result = command(`添加${label}`, [{op: 'add_component', component}]);
      if (result.ok) setSelection(component.id);
      return result;
    },
    [project, command],
  );

  const undo = useCallback(() => {
    const result = host.undo();
    if (result.ok) bump();
    say(result.ok ? `撤销：${result.label ?? ''}` : '没有可撤销的操作');
  }, [host, bump, say]);

  const redo = useCallback(() => {
    const result = host.redo();
    if (result.ok) bump();
    say(result.ok ? `重做：${result.label ?? ''}` : '没有可重做的操作');
  }, [host, bump, say]);

  const setConfigForSelectedZone = useCallback(
    (path: string, key: string, value: string | null) => commit(`改 ${key}`, ({setConfig}) => setConfig(path, key, value)),
    [commit],
  );

  const validation = useMemo(() => {
    try {
      return validateProject(project);
    } catch (error) {
      return {ok: false, items: [{severity: 'error', message: String((error as Error).message)}]};
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, version]);

  const save = useCallback(async () => {
    setSaving(true);
    try {
      const draft: Draft = {
        id: draftId,
        name: project.name,
        targetId,
        updatedAt: new Date().toISOString(),
        // 完整模式的草稿 = 内核 design（DesignKernelSchema），与简易模式同一个草稿信封
        design: project.design as any,
        editorMode: 'advanced',
      };
      await saveDraft(draft);
      await saveProProject(draftId, project);
      host.markSaved();
      say('已保存');
      return true;
    } catch (error) {
      say(`保存失败：${String((error as Error).message ?? error)}`);
      return false;
    } finally {
      setSaving(false);
    }
  }, [draftId, project, targetId, host, say]);

  const importPackage = useCallback(
    async (payload: {name: string; design: Record<string, any>; entries?: ProjectEntry[]; manifest?: Record<string, any> | null}) => {
      const next = createProject({
        entries: payload.entries ?? [],
        design: payload.design,
        manifest: payload.manifest ?? null,
        name: payload.name,
      });
      replaceProject(next);
      setDraftId(payload.name ? `pro-${Date.now().toString(36)}` : draftId);
      say(`已导入：${payload.name}（${next.entries.length} 个文件）`);
    },
    [replaceProject, say, draftId],
  );

  const packageEntries = useCallback(() => exportEntries(project), [project, version]);
  const mainConfig = useMemo(() => mainConfigPath(project), [project, version]);

  return {
    draftId,
    project,
    host,
    scene,
    version,
    target,
    targetId,
    setTargetId: (id: string) => {
      setTargetId(id);
      setTarget(resolutionFor(id));
    },
    selection,
    setSelection,
    selectedLayer,
    panel,
    setPanel,
    aodMode,
    setAodMode,
    sample,
    setSample,
    toast,
    say,
    loading,
    saving,
    validation,
    bin,
    setBin,
    mainConfig,
    packageEntries,
    commit,
    command,
    setConfigField,
    setConfigForSelectedZone,
    moveSelectedBy,
    setSelectedBox,
    centerSelected,
    toggleVisible,
    toggleLock,
    duplicateSelected,
    removeSelected,
    renameLayer,
    reorderLayer,
    setStyleValue,
    setBindingValue,
    applyClockStyle,
    addComponent,
    undo,
    redo,
    save,
    importPackage,
    writeConfig: (path: string, key: string, value: string | null) => writeConfig(project, path, key, value),
    findLayer: (id: string) => findLayer(project, id),
  };
}

export type ProEditor = ReturnType<typeof useProEditor>;
