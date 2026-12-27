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
import {AppState} from 'react-native';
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
  migrateLegacyProDateDesign,
  restoreLegacyProDateDesign,
  type CommandHost,
  type EditorProject,
  type PanelField,
  type ProjectEntry,
  type Scene,
} from '../../editor-core';
import RNFS from 'react-native-fs';
import {movedBoxBy} from '../../editor-core/BoxMove.mjs';
import {mark} from '../../app/breadcrumb';
import {markEditorDiagInactive, setEditorDiagContext} from '../../app/diagnostics/context';
import {normalizeTargetId} from '../../engine/targetId';
import {getDraft, listDrafts, takeDraftTooBig, saveDraft} from '../../data/local/drafts';
import {decodeBase64} from '../../data/local/base64';
import {registerFont, renderDesignPreview} from '../../engine/bridge';
import {buildRenderPayload} from './renderPayload';
import {loadFontBytesWithProgress, loadNativeFont, notePreviewFontLoaded, prepareDesignFonts, saveUploadedFont} from '../../data/local/fonts';
import {hasIconPaint, registerIconPaint} from '../../../../src/watchfaces/editor/FaceIconCatalog.mjs';
import {fetchOfficialIconBytes} from '../../data/remote/iconLibrary';
import {loadStoredProject, saveProProject} from '../../data/local/proProject';
import {loadSourceSnapshot} from '../../data/local/sourceSnapshot';
import {takePendingProProject} from '../../data/local/pendingProProject';
import {buildClockStyleCommands, buildSplitTimeCommands} from '../../../../src/watchfaces/editor/EditorClock.mjs';
import {TEMPLATE_CHOICES, buildTemplate} from '../../../../src/watchfaces/editor/EditorTemplates.mjs';
import {arrangeDataValues} from '../../../../src/watchfaces/editor/EditorLayout.mjs';
import {officialKindFor} from '../../../../src/watchfaces/editor/DesignFontExport.mjs';
import {framesFromDataUrls, readOfficialFontFrames, dataUrlToBytes, type GlyphFrame} from '../../data/remote/officialFonts';
import type {Draft} from '../../domain/types';

/** FX-2688（完整编辑器 parity 审计）：实时数据菜单/旧稿里的短名统一成 DESIGN_METRICS 的规范名。
 *  以前「添加 → 卡路里/睡眠评分/今日跑步…」写的是 kcal/sleepScore/todayRun，
 *  而渲染器/编译链只认 calories/sleep_score/today_run，结果预览空、发布丢组件。 */
const LIVE_METRIC_ALIASES: Record<string, string> = {
  kcal: 'calories',
  sleepScore: 'sleep_score',
  todayRun: 'today_run',
  todayBike: 'today_bike',
  todaySwim: 'today_swim',
  todayElev: 'today_elev',
  weekRun: 'week_run',
  weekBike: 'week_bike',
};
export function normalizeLiveMetricId(metric: unknown): string {
  const m = String(metric ?? '').trim();
  return LIVE_METRIC_ALIASES[m] || m;
}
const LIVE_METRIC_LABELS: Record<string, string> = {
  heartRate: '心率', steps: '步数', calories: '卡路里', exercise: '锻炼时长',
  stress: '压力', stamina: '体能', sleep_score: '睡眠评分',
  today_run: '今日跑步', today_bike: '今日骑行', today_swim: '今日游泳', today_elev: '今日爬升',
  week_run: '本周跑步', week_bike: '本周骑行', date_year: '年份',
};
export function prepareLoadedProDesign(design: any): any {
  const normalized = normalizeDesignLiveMetricAliases(design);
  return migrateLegacyProDateDesign(normalized);
}

function normalizeDesignLiveMetricAliases(design: any): any {
  if (!design || typeof design !== 'object') return design;
  let changed = false;
  const fixList = (list: any) => {
    if (!Array.isArray(list)) return list;
    let listChanged = false;
    const out = list.map((c: any) => {
      const raw = c?.binding?.metric;
      const part = c?.binding?.part;
      const metricNext = typeof raw === 'string' && LIVE_METRIC_ALIASES[raw] ? LIVE_METRIC_ALIASES[raw] : raw;
      const partNext = c?.type === 'date' && part === 'week' ? 'weekday' : part;
      if (metricNext === raw && partNext === part) return c;
      listChanged = true;
      return {...c, binding: {...(c.binding || {}), ...(metricNext !== raw ? {metric: metricNext} : null), ...(partNext !== part ? {part: partNext} : null)}};
    });
    if (listChanged) changed = true;
    return listChanged ? out : list;
  };
  const components = fixList(design.components);
  const aodComponents = fixList(design.modeOverrides?.aod?.components);
  if (!changed) return design;
  return {
    ...design,
    ...(components !== design.components ? {components} : null),
    ...(aodComponents !== design.modeOverrides?.aod?.components
      ? {modeOverrides: {...(design.modeOverrides || {}), aod: {...(design.modeOverrides?.aod || {}), components: aodComponents}}}
      : null),
  };
}

export type ProPanelId =
  | 'watch'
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

/* 2026-12-14（站长）：「添加日期后再加步数，会把日期撞倒」。
   新元素的默认盒子都落在表盘中间，直接叠加就会互相盖住。
   这里只做一件纯几何事：找第一个不与已有可见元素相交的位置（先下、再上、再左右），
   坐标是设计稿 800 母版空间（与 `createComponent` 的 box 同一套）。 */
const DESIGN_SPACE = 800;
const PLACE_GAP = 8;

function boxHit(a: Record<string, number>, b: Record<string, number>) {
  return a.x < b.x + b.w + PLACE_GAP
    && b.x < a.x + a.w + PLACE_GAP
    && a.y < b.y + b.h + PLACE_GAP
    && b.y < a.y + a.h + PLACE_GAP;
}

function placeFreeBox(box: Record<string, number>, existing: Array<Record<string, any>>) {
  const w = Math.max(8, Number(box?.w) || 8);
  const h = Math.max(8, Number(box?.h) || 8);
  const clamp = (value: number, size: number) => Math.max(0, Math.min(DESIGN_SPACE - size, Math.round(value)));
  const taken = existing
    .filter(item => item && item.visible !== false && item.box)
    .map(item => ({
      x: Number(item.box.x) || 0,
      y: Number(item.box.y) || 0,
      w: Math.max(1, Number(item.box.w) || 1),
      h: Math.max(1, Number(item.box.h) || 1),
    }));
  const start = {
    x: clamp(Number(box?.x) || 0, w),
    y: clamp(Number(box?.y) || 0, h),
    w,
    h,
  };
  const candidates: Array<{x: number; y: number}> = [{x: start.x, y: start.y}];
  for (let i = 1; i <= 8; i += 1) {
    candidates.push({x: start.x, y: start.y + i * (h + PLACE_GAP)});
    candidates.push({x: start.x, y: start.y - i * (h + PLACE_GAP)});
  }
  for (let i = 1; i <= 4; i += 1) {
    candidates.push({x: start.x + i * (w + PLACE_GAP), y: start.y});
    candidates.push({x: start.x - i * (w + PLACE_GAP), y: start.y});
  }
  for (const point of candidates) {
    const next = {...start, x: clamp(point.x, w), y: clamp(point.y, h)};
    if (!taken.some(item => boxHit(next, item))) return next;
    if (next.x !== point.x || next.y !== point.y) {
      if (!taken.some(item => boxHit(next, item))) return next;
    }
  }
  return start;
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

/** 编辑画布固定用最高分辨率（466）；发布时再选机型、由编译链转成对应分辨率。 */
export const EDITOR_CANVAS_SIZE = 466;

export function useProEditor(options: Options = {}) {
  const routeDesignId = String(options.designId || '');
  const [draftId, setDraftId] = useState(options.designId ?? newDraftId());
  /* FX-2667：编辑画布仍固定用 466 组，但表盘自己的目标机型（发布默认机型）从入口 targetId
     或草稿记录里带回来（以前写死 pace-4-pro ⇒ 创建/导入 pacepro 表盘最后一步默认成 p4pro）。 */
  const requestedTargetId = options.targetId ? normalizeTargetId(String(options.targetId)) : '';
  const [targetId, setTargetId] = useState(requestedTargetId || 'pace-4-pro');
  const [target] = useState(EDITOR_CANVAS_SIZE);
  const [project, setProject] = useState<EditorProject>(() => {
    const starter = starterDesign({name: '我的表盘'});
    const created = createBlankProject({design: starter.design, name: starter.manifest?.name ?? '我的表盘', manifest: starter.manifest});
    return created;
  });
  const [version, setVersion] = useState(0);
  const [selection, setSelection] = useState<string | null>(null);
  const [panel, setPanel] = useState<ProPanelId | null>(options.initialPanel ?? null);
  const [aodMode, setAodMode] = useState(false);
  /* 常亮预览亮度（只影响预览，不写固件键）。 */
  const [aodDim, setAodDim] = useState(0.6);
  /* 官方字模：style.officialFont（与网页同一字段）+ 已取到的整帧。 */
  const [officialFontFrames, setOfficialFontFrames] = useState<GlyphFrame[] | null>(null);
  const [officialFontName, setOfficialFontName] = useState('');
  const [officialFontId, setOfficialFontId] = useState('');
  const [officialFontKind, setOfficialFontKind] = useState('');
  const [sample, setSample] = useState<SimulationSample>(DEFAULT_SAMPLE);
  const [toast, setToast] = useState('');
  const [saving, setSaving] = useState(false);
  /* 2026-12-15（站长）：顶栏第二行显示保存时间（绿点 = 存储状态）。 */
  const [savedAt, setSavedAt] = useState<Date>(() => new Date());
  const [loading, setLoading] = useState(Boolean(options.designId));
  const [loadError, setLoadError] = useState('');
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  /* 2026-12-16：有 designId 时，读到真实工程之前绝不允许保存——否则 starter 会覆盖原草稿。 */
  const loadedRef = useRef(!options.designId);
  const [bin, setBin] = useState<{bytes: Uint8Array; sha256: string; magic: string; model: string} | null>(null);
  /* 诊断日志：记录完整编辑器当前草稿、表盘名、目标机型、面板、AOD 模式与图层数量。 */
  const proLayerCount = (() => {
    try {
      const d = project.design as Record<string, unknown>;
      let n = 0;
      for (const key of ['components', 'sprites', 'backgroundElements', 'nativeData']) {
        if (Array.isArray(d?.[key])) n += (d[key] as unknown[]).length;
      }
      return n;
    } catch {
      return 0;
    }
  })();
  useEffect(() => {
    const projectName = String(
      (project as unknown as {manifest?: {name?: string}; name?: string})?.manifest?.name
      || (project as unknown as {name?: string})?.name
      || '',
    );
    setEditorDiagContext({
      mode: 'pro',
      draftId: String(draftId || ''),
      name: projectName,
      targetId: String(targetId || ''),
      panel: String(panel || ''),
      aodMode: Boolean(aodMode),
      selection: selection ? String(selection) : null,
      layers: proLayerCount,
      loadError: String(loadError || ''),
      loading: Boolean(loading),
      saving: Boolean(saving),
      active: true,
    });
  }, [draftId, targetId, panel, aodMode, selection, proLayerCount, loadError, loading, saving, project]);
  useEffect(() => () => markEditorDiagInactive(), []);
  /* FX-2237：已经注册进引擎舱的字体家族（避免每次选字体都重下字节）。 */
  const engineFonts = useRef(new Set<string>()).current;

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

  /* FX-2758：安装页改名落回草稿后，就地同步当前工程名（保留撤销栈，不重置 host）；
     否则返回完整编辑器再保存会拿旧 project.name 把草稿名覆盖回去。 */
  const syncProjectName = useCallback(
    (raw: string) => {
      const clean = String(raw || '').trim();
      const p = hostRef.current?.project as any;
      if (!clean || !p) return false;
      const designName = String(p.design?.name || '').trim();
      if (p.name === clean && designName === clean) return false;
      p.name = clean;
      if (p.design && typeof p.design === 'object') p.design.name = clean;
      else p.design = {...(p.design || {}), name: clean};
      bump();
      return true;
    },
    [bump],
  );

  /* 打开已有草稿：先 DB 草稿（简单模式格式），再完整模式工程（带原始包条目）。 */
  useEffect(() => {
    if (!options.designId) return;
    let alive = true;
    (async () => {
      try {
        const pendingProject = takePendingProProject(options.designId as string);
        if (pendingProject) {
          if (!requestedTargetId) {
            const pendingDraft = await getDraft(options.designId as string).catch(() => null);
            if (alive && pendingDraft?.targetId) setTargetId(normalizeTargetId(String(pendingDraft.targetId)));
          }
          if (!alive) return;
          mark('editorpro:load:pending');
          const pendingDesign = prepareLoadedProDesign(pendingProject.design);
          replaceProject(pendingDesign === pendingProject.design ? pendingProject : {...pendingProject, design: pendingDesign});
          loadedRef.current = true;
          setLoadError('');
          mark('editorpro:project-set');
          return;
        }
        mark('editorpro:load:start');
        const stored = await loadStoredProject(options.designId as string);
        mark(`editorpro:load:stored:${stored ? 'yes' : 'no'}`);
        const draft = await getDraft(options.designId as string);
        /* FX-2667：没显式传 targetId 时，从草稿记录恢复表盘自己的目标机型。 */
        if (alive && !requestedTargetId && draft?.targetId) setTargetId(normalizeTargetId(String(draft.targetId)));
        const tooBig = takeDraftTooBig();
        const snapshot = stored && stored.entries.length
          ? null
          : await loadSourceSnapshot(String(options.designId || '')).catch(() => null);
        mark('editorpro:load:draft');
        if (!alive) return;
        if (stored) {
          const entries = stored.entries.length ? stored.entries : (snapshot?.entries || []).map((entry) => ({
            path: entry.path || entry.name,
            data: entry.data,
          }));
          const next = createProject({entries, design: prepareLoadedProDesign(stored.design), manifest: stored.manifest, name: stored.name});
          for (const saved of stored.configs) {
            const doc = next.configs.get(saved.path);
            if (!doc) continue;
            for (const [key, value] of saved.touched) doc.touched.set(key, value);
          }
          next.configDirty = stored.configDirty;
          next.designDirty = stored.designDirty;
          replaceProject(next);
          loadedRef.current = true;
          setLoadError('');
        } else if (draft && Array.isArray((draft.design as any)?.components)) {
          const entries = (snapshot?.entries || []).map((entry) => ({
            path: entry.path || entry.name,
            data: entry.data,
          }));
          replaceProject(createProject({design: prepareLoadedProDesign(draft.design), name: draft.name, entries}));
          loadedRef.current = true;
          setLoadError('');
        } else {
          /* 读不到原稿时绝不能把 starter 当草稿展示/保存（以前退出时会把默认稿写回，原稿就没了）。 */
          const message = tooBig
            ? '这份草稿是旧版存法、太大读不出来，请重新导入一次'
            : '这份草稿没有读到（可能还在写入或本机存储暂时不可用），请返回创作中心重试。';
          loadedRef.current = false;
          setLoadError(message);
          say(message);
        }
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [options.designId, replaceProject, say]);

  /* FX-2704：重新打开带开源/上传字体的工程时，先把字体字节注册进引擎 WebView 再出预览；
     否则重启后预览退回系统族（「应用成功但字体没变」/近似字形）。注册完成后 bump 让画布重画。 */
  const fontsPreparedKeyRef = useRef('');
  useEffect(() => {
    if (loading || !loadedRef.current) return;
    const design = project.design as any;
    const components = [
      ...(Array.isArray(design?.components) ? design.components : []),
      ...(Array.isArray(design?.modeOverrides?.aod?.components) ? design.modeOverrides.aod.components : []),
      ...(Array.isArray(design?.aod?.components) ? design.aod.components : []),
    ];
    const layers: {fontFamily: string; fontFile: string; fontSource: string; fontWeight: number}[] = [];
    const seen = new Set<string>();
    for (const component of components) {
      const style = component?.style && typeof component.style === 'object' ? component.style : {};
      const family = String(style.fontFamily || '').trim();
      if (!family) continue;
      if (!(style.fontFile || style.fontSource === 'upload' || style.fontSource === 'open')) continue;
      const layerKey = `${family}|${String(style.fontFile || '')}|${String(style.fontSource || '')}`;
      if (seen.has(layerKey)) continue;
      seen.add(layerKey);
      layers.push({
        fontFamily: family,
        fontFile: String(style.fontFile || ''),
        fontSource: String(style.fontSource || ''),
        fontWeight: Number(style.fontWeight) || 400,
      });
    }
    if (!layers.length) return;
    const signature = layers.map(l => `${l.fontFamily}|${l.fontFile}|${l.fontSource}`).sort().join(';');
    if (fontsPreparedKeyRef.current === signature) return;
    fontsPreparedKeyRef.current = signature;
    if (layers.every(l => engineFonts.has(l.fontFamily))) return;
    let alive = true;
    void prepareDesignFonts({layers}, undefined, {silent: true})
      .then(() => {
        if (!alive) return;
        for (const l of layers) engineFonts.add(l.fontFamily);
        bump();
      })
      .catch(() => {
        if (alive) fontsPreparedKeyRef.current = '';
      });
    return () => {
      alive = false;
    };
  }, [loading, version, project.design, engineFonts, bump]);

  const scene: Scene = useMemo(
    () =>
      buildScene(project, {
        target,
        mode: aodMode ? 'aod' : 'bright',
        sample,
        officialFont:
          officialFontId && officialFontFrames
            ? {id: officialFontId, kind: officialFontKind, frames: officialFontFrames}
            : null,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [project, version, target, aodMode, sample, officialFontId, officialFontKind, officialFontFrames],
  );

  const host = hostRef.current as CommandHost;

  const commit = useCallback(
    (label: string, mutate: Parameters<CommandHost['run']>[1]) => {
      const result = host.run(label, mutate);
      if (result.ok) {
        /* 2026-12-15：与网页 markImportEdited 同一口径 —— 第一次真正编辑就退出「原件直出」，
           之后按设计稿重新生成 config；没编辑过的官方导入稿保持源包逐字节直出。 */
        try {
          const d = project.design as Record<string, any>;
          if (d?.importMeta?.verbatimConfig === true) {
            d.importMeta = {...d.importMeta, verbatimConfig: false};
          }
        } catch { /* 只读稿忽略 */ }
        bump();
      } else if (!result.unchanged) say(`${label}：没有生效`);
      return result;
    },
    [host, bump, say, project],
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
      const found = findLayer(project, selectedLayer.id);
      const currentBox = found?.component?.box as Record<string, any> | undefined;
      const box = currentBox
        ? movedBoxBy(currentBox, dx, dy, scene.target)
        : {
            x: Math.round(selectedLayer.box.x + dx) * (800 / scene.target),
            y: Math.round(selectedLayer.box.y + dy) * (800 / scene.target),
            w: Math.round(selectedLayer.box.w) * (800 / scene.target),
            h: Math.round(selectedLayer.box.h) * (800 / scene.target),
          };
      command(label, [{op: 'update_component', id: selectedLayer.id, patch: {box}}]);
    },
    [selectedLayer, project, scene.target, command],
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
    const found = findLayer(project, selectedLayer.id);
    const currentBox = found?.component?.box as Record<string, any> | undefined;
    if (currentBox) {
      const w = Number(currentBox.w) || 0;
      const box = {...currentBox, x: Math.round(((800 - w) / 2) * 10000) / 10000};
      command('居中', [{op: 'update_component', id: selectedLayer.id, patch: {box}}]);
      return;
    }
    const x = (scene.target - selectedLayer.box.w) / 2;
    setSelectedBox({...selectedLayer.box, x}, '居中');
  }, [selectedLayer, project, scene.target, setSelectedBox, command]);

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

  const removeComponent = useCallback(
    (id: string) => command('删除元素', [{op: 'remove_component', id}]),
    [command],
  );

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

  /** 时钟版式（Analog / Digital / Stacked / Under the clock…）：命令口径对齐网页 `applyClockCardOption`。 */
  const applyClockStyle = useCallback(
    (id: string, style: string) => {
      const design = project.design as any;
      const components: any[] = Array.isArray(design?.components) ? design.components : [];
      const timeTarget = components.find((c: any) => c?.id === id && c.type === 'time')
        ?? components.find((c: any) => c?.type === 'time' && c.visible !== false)
        ?? components.find((c: any) => c?.type === 'time');
      const analogs = components.filter((c: any) => c?.type === 'analog');
      const hideAnalog = analogs.map((c: any) => ({op: 'update_component' as const, id: c.id, patch: {visible: false}}));
      if (style === 'analog') {
        const existing = analogs[0];
        const hideTimes = components
          .filter((c: any) => c?.type === 'time')
          .map((c: any) => ({op: 'update_component' as const, id: c.id, patch: {visible: false}}));
        if (existing) {
          const result = command('切换指针时钟', [
            ...hideTimes,
            {op: 'update_component', id: existing.id, patch: {visible: true}},
          ]);
          if (result.ok) setSelection(existing.id);
          return result;
        }
        const analog = createComponent({type: 'analog', existing: components as any[]});
        if (!analog) return {ok: false as const};
        const result = command('添加指针', [
          ...hideTimes,
          {op: 'add_component', component: analog},
        ]);
        if (result.ok) setSelection(analog.id);
        return result;
      }
      if (!timeTarget) {
        say('先加一个时间元素再选时钟样式。');
        return {ok: false as const};
      }
      /* 大号数据 / 时间下方：与网页端同一口径 —— 落预设标记，不假造固件版式键。 */
      if (style === 'bigNumbers' || style === 'underClock') {
        const binding = {...(timeTarget.binding ?? {}), part: 'hourMinute', clockPreset: style};
        const patch: Record<string, unknown> = {visible: true, binding};
        if (style === 'bigNumbers' && String(timeTarget.binding?.clockPreset || '') !== 'bigNumbers') {
          const base = Math.max(8, Number(timeTarget.style?.fontSize) || 64);
          patch.style = {...(timeTarget.style ?? {}), fontSize: Math.max(24, Math.round(base * 1.25))};
        }
        const commands: any[] = [
          ...hideAnalog,
          {op: 'update_component', id: timeTarget.id, patch},
          ...components
            .filter((c: any) => c?.type === 'time' && c.id !== timeTarget.id)
            .map((c: any) => ({op: 'update_component', id: c.id, patch: {visible: false}})),
        ];
        if (style === 'underClock') {
          const boxes = (arrangeDataValues(design, {master: 800}) || []) as unknown as {id: string; box: any}[];
          for (const item of boxes) commands.push({op: 'update_component', id: item.id, patch: {box: item.box}});
        }
        return command(`时钟版式：${style}`, commands);
      }
      let newId = '';
      {
        const used = new Set(components.map((c: any) => String(c?.id ?? '')));
        let n = 1;
        while (used.has(`c_time_${n}`)) n += 1;
        newId = `c_time_${n}`;
      }
      let styleCmds = buildClockStyleCommands(design, timeTarget.id, style as any, {newId});
      let splitCmds: any[] = [];
      if (!styleCmds || !styleCmds.length) {
        /* 单层时间（starter 默认）先按 C-LINK 做法拆成时/分，再套版式。
           FX-2688：样式命令在同一份「拆分后的设计副本」上用同一个 newId 计算，
           不再回读旧的 project.design（旧路径既看不到刚拆出的分钟层，也会多记一次撤销）。 */
        const split = buildSplitTimeCommands(design, timeTarget.id, {newId}) as any[] | null;
        if (!split || !split.length) {
          say('这个版式需要时间层：先用「＋ 时间」加一个。');
          return {ok: false as const};
        }
        const postSplit = JSON.parse(JSON.stringify(design));
        for (const cmd of split) {
          if (cmd?.op === 'update_component' && cmd.id) {
            const idx = Array.isArray(postSplit.components) ? postSplit.components.findIndex((c: any) => String(c?.id || '') === String(cmd.id)) : -1;
            if (idx >= 0) postSplit.components[idx] = {...postSplit.components[idx], ...(cmd.patch || {})};
          } else if (cmd?.op === 'add_component' && cmd.component) {
            if (!Array.isArray(postSplit.components)) postSplit.components = [];
            postSplit.components.push(JSON.parse(JSON.stringify(cmd.component)));
          }
        }
        styleCmds = buildClockStyleCommands(postSplit, timeTarget.id, style as any, {newId});
        if (!styleCmds || !styleCmds.length) {
          say('这个版式暂时套不上（缺时/分两层）。');
          return {ok: false as const};
        }
        splitCmds = split;
      }
      if (!styleCmds || !styleCmds.length) {
        say('这个版式暂时套不上（缺时/分两层）。');
        return {ok: false as const};
      }
      const finalStyleCmds = styleCmds as any[];
      return commit(`时钟版式：${style}`, ({applyCommands}) => applyCommands([...hideAnalog, ...splitCmds, ...finalStyleCmds] as any[]).ok);
    },
    [project, commit, command, say, setSelection],
  );

  /**
   * 2026-12-14（站长）：「添加时分秒 / 时针分针，它们应该完全独立」。
   * 把当前时间层拆成 **时 / 分（/ 秒）三个可独立拖动、独立改样式的元素**，并补一个独立冒号层。
   * 用的是网页同一条 `buildSplitTimeCommands`（唯一实现），不在这里另算几何。
   */
  const splitTime = useCallback(
    (withSeconds = false) => {
      const design = project.design as any;
      const components = Array.isArray(design?.components) ? design.components : [];
      const selectedComponent = selection ? (findLayer(project, selection)?.component as any) : null;
      const source = (selectedComponent?.type === 'time' ? selectedComponent : null)
        ?? components.find((c: any) => c?.type === 'time');
      if (!source) {
        say('先加一个时间');
        return {ok: false as const};
      }
      const used = new Set(components.map((c: any) => String(c?.id ?? '')));
      const pickId = (prefix: string) => {
        let index = 1;
        while (used.has(`c_${prefix}_${index}`)) index += 1;
        const id = `c_${prefix}_${index}`;
        used.add(id);
        return id;
      };
      const newId = pickId('time');
      const newIdSeconds = withSeconds ? pickId('time') : '';
      const commands = buildSplitTimeCommands(design, String(source.id), {
        newId,
        newIdSeconds,
        withSeconds,
      }) as any[] | null;
      if (!commands || !commands.length) {
        say('这个时间层拆不开（缺时 / 分信息）');
        return {ok: false as const};
      }
      /* 独立冒号：没有就补一个文字层（有就沿用并让它跟着时间几何走）。 */
      const colon = components.find((c: any) => c?.type === 'text' && (c.name === '冒号' || c.binding?.content === ':'));
      if (!colon) {
        const template = createComponent({type: 'text', existing: components as any[]});
        const sourceBox = source.box ?? {x: 0, y: 0, w: 200, h: 80};
        const sourceStyle = source.style ?? {};
        if (template) {
          const colonComponent = {
            ...template,
            id: pickId('text'),
            name: '冒号',
            box: {
              x: Math.round(Number(sourceBox.x) + Number(sourceBox.w) / 2 - 20),
              y: Math.round(Number(sourceBox.y)),
              w: 40,
              h: Math.max(16, Math.round(Number(sourceBox.h) || 80)),
            },
            style: {
              ...(template.style ?? {}),
              ...(sourceStyle.fontSize ? {fontSize: sourceStyle.fontSize} : {}),
              ...(sourceStyle.color ? {color: sourceStyle.color} : {}),
            },
            binding: {...(template.binding ?? {}), content: ':', followTime: true},
          };
          commands.push({op: 'add_component', component: colonComponent});
        }
      }
      return commit(withSeconds ? '拆分时 / 分 / 秒' : '拆分时 / 分', ({applyCommands}) => applyCommands(commands).ok);
    },
    [project, selection, commit, say],
  );

  /** 样式补丁：走内核 set_style（与 Web 检查器同一条路）。 */
  const setStylePatch = useCallback(
    (id: string, patch: Record<string, unknown>, label = '改样式') => {
      /* FX-2704：官方字模的帧是原图，只有 explicit recolor 才会染色；完整编辑器改颜色时同步置真，
         预览/编译才不会「颜色改了没反应」。 */
      let next = patch;
      const found = (project.design.components ?? []).find((component: any) => String(component?.id || '') === id) as any;
      if (found?.style?.officialFont && typeof patch?.color === 'string' && patch.color !== found.style.color) {
        next = {...patch, officialFont: {...(found.style.officialFont as Record<string, unknown>), recolor: true}};
      }
      return command(label, [{op: 'set_style', id, patch: next}]);
    },
    [command, project.design.components],
  );

  /** 通用组件补丁（位置/样式/绑定都用它，保证一条撤销）。 */
  const patchComponent = useCallback(
    (id: string, patch: Record<string, unknown>, label = '改属性') =>
      command(label, [{op: 'update_component', id, patch}]),
    [command],
  );

  const timeComponent = useCallback(
    () => (project.design.components ?? []).find((component: any) => component.type === 'time' || component.type === 'analog') ?? null,
    [project],
  );

  /** 一键排行：三下/其余上 />6 下方加行（唯一实现 EditorLayout.arrangeDataValues）。 */
  const arrangeLiveData = useCallback(
    () => {
      const boxes = arrangeDataValues(project.design, {master: 800}) as unknown as {id: string; box: any}[];
      if (!boxes.length) {
        say('还没有实时数据元素');
        return {ok: false as const};
      }
      return command('一键排行', boxes.map(item => ({op: 'update_component', id: item.id, patch: {box: item.box}})));
    },
    [project, command, say],
  );

  /** 编组（C-LINK：点 A 再双击 B）；命令来自内核 group。 */
  const groupWith = useCallback(
    (baseId: string, otherId: string) => {
      if (!baseId || !otherId || baseId === otherId) return {ok: false as const};
      const id = `g_${Date.now().toString(36)}`;
      return command('编组', [{op: 'group', id, name: '组', layerIds: [baseId, otherId]}]);
    },
    [command],
  );

  /** FX-2237cg：(网页「已添加 → 成组」) 把当前多选的图层编成一组。 */
  const groupSelection = useCallback(
    (ids: string[]) => {
      const list = (ids ?? []).filter(Boolean);
      if (list.length < 2) return {ok: false as const};
      const id = `g_${Date.now().toString(36)}`;
      return command('成组', [{op: 'group', id, name: '组', layerIds: list}]);
    },
    [command],
  );

  /** 解组：选中层所在的组（或选中的就是组 id）。 */
  const ungroupSelection = useCallback(
    (id?: string) => {
      const target = id || selection || '';
      const groups = (project.design as Record<string, any>).editorGroups ?? [];
      const group = (groups as any[]).find(item => item && (item.id === target || (item.componentIds ?? []).includes(target)));
      if (!group) return {ok: false as const};
      return command('解组', [{op: 'ungroup', id: String(group.id)}]);
    },
    [command, selection, project],
  );

  /** FX-2237cg：负号等「配置资产」的替换（网页 ConfigAssets 的同一份 design 字段）。 */
  const setConfigAsset = useCallback(
    (key: string, override: Record<string, any> | null) => {
      const id = `config:${key}`;
      const design = project.design as Record<string, any>;
      const current = {...(design.configAssetOverrides ?? {})};
      if (override === null) delete current[id];
      else current[id] = {...(current[id] ?? {}), ...override};
      const removed = (Array.isArray(design.removedLayers) ? design.removedLayers : []).filter((item: any) => item !== id);
      const value: Record<string, any> = {configAssetOverrides: current};
      if (removed.length) value.removedLayers = removed;
      return command('部件样式', [{op: 'merge', path: '/design', value}]);
    },
    [command, project],
  );

  /** 删除部件（网页「删除」= removedLayers 记账，不删组件）。 */
  const removeConfigAsset = useCallback(
    (key: string) => {
      const id = `config:${key}`;
      const design = project.design as Record<string, any>;
      const removed = Array.from(new Set([...(Array.isArray(design.removedLayers) ? design.removedLayers : []), id]));
      return command('删除部件', [{op: 'merge', path: '/design', value: {removedLayers: removed}}]);
    },
    [command, project],
  );

  /** FX-2237ch：发布高级设置（网页「高级发布设置」）——写 design.publishMeta，编译时传给引擎。 */
  const setPublishMeta = useCallback(
    (patch: Record<string, any>) => {
      const design = project.design as Record<string, any>;
      const current = {...(design.publishMeta ?? {})};
      for (const key of Object.keys(patch)) {
        const value = patch[key];
        if (value === undefined || value === null || value === '') delete current[key];
        else current[key] = value;
      }
      return command('发布设置', [{op: 'merge', path: '/design', value: {publishMeta: current}}]);
    },
    [command, project],
  );

  /** 恢复部件（从 removedLayers 里拿出来 + 清掉替换）。 */
  const restoreConfigAsset = useCallback(
    (key: string) => {
      const id = `config:${key}`;
      const design = project.design as Record<string, any>;
      const current = {...(design.configAssetOverrides ?? {})};
      delete current[id];
      const removed = (Array.isArray(design.removedLayers) ? design.removedLayers : []).filter((item: any) => item !== id);
      const value: Record<string, any> = {configAssetOverrides: current};
      if (removed.length) value.removedLayers = removed;
      return command('恢复部件', [{op: 'merge', path: '/design', value}]);
    },
    [command, project],
  );

  /** 本机 PNG 字库（00–09 帧）：与官方字模同一条渲染路径。 */
  const applyLocalFont = useCallback(
    (dataUrls: string[]) => {
      const target = timeComponent();
      if (!target) {
        say('先加一个时间元素');
        return {ok: false as const};
      }
      if (dataUrls.length < 10) {
        say('PNG 字库至少需要 10 帧（0–9，按顺序）');
        return {ok: false as const};
      }
      const frames = framesFromDataUrls(dataUrls.slice(0, 10));
      setOfficialFontFrames(frames);
      setOfficialFontId('local-png');
      setOfficialFontKind('digits');
      setOfficialFontName('本机字库');
      return setStylePatch(
        target.id,
        {officialFont: {id: 'local-png', kind: 'digits', name: '本机字库', source: 'local-png', recolor: false}, fontFamily: null, fontId: null},
        '本机字库',
      );
    },
    [timeComponent, setStylePatch, say, project],
  );

  /** 动画帧（预览用；导出需要引擎 build_package）。 */
  const setAnimation = useCallback(
    (frames: string[], delays?: number[]) => {
      const current = (project.design.animation ?? {}) as Record<string, any>;
      const next = {...current, frames, delays: delays ?? current.delays ?? frames.map(() => 100)};
      return commit('动画帧', ({applyCommands}) => applyCommands([{op: 'set', path: '/design/animation', value: next}]).ok);
    },
    [project, commit],
  );

  /** 图表页：number + binding.chartPage（与编译同一判据）。 */
  const addChartPage = useCallback(
    (pageId: string) => {
      const existing = (project.design.components ?? []).find((c: any) => c.type === 'number' && c.binding?.metric === 'chart_page' && c.binding?.chartPage === pageId);
      if (existing) return {ok: true as const};
      const component = createComponent({type: 'number', existing: (project.design.components ?? []) as any[]});
      if (!component) return {ok: false as const};
      component.style = {...(component.style ?? {}), fontSource: 'custom'};
      component.binding = {...(component.binding ?? {}), metric: 'chart_page', chartPage: pageId, pageHidden: false};
      component.box = {x: 120, y: 250, w: 560, h: 340};
      component.style = {...(component.style ?? {}), color: '#8CE1C0', fontSize: 28, align: 'center'};
      const result = command('添加图表页', [{op: 'add_component', component}]);
      if (result.ok) setSelection(component.id);
      return result;
    },
    [project, command],
  );

  const toggleChartPage = useCallback(
    (pageId: string) => {
      const target = (project.design.components ?? []).find((c: any) => c.type === 'number' && c.binding?.chartPage === pageId);
      if (!target) return addChartPage(pageId);
      const binding = {...(target.binding ?? {}), pageHidden: target.binding?.pageHidden !== true};
      return command('显示/隐藏图表页', [{op: 'update_component', id: target.id, patch: {binding}}]);
    },
    [project, command, addChartPage],
  );

  const setChartReadout = useCallback(
    (pageId: string, sourceId: string, visible: boolean) => {
      const target = (project.design.components ?? []).find((c: any) => c.type === 'number' && c.binding?.chartPage === pageId);
      if (!target) return {ok: false as const};
      const readouts = {...(target.binding?.chartReadouts ?? {}), [sourceId]: visible};
      const binding = {...(target.binding ?? {}), chartReadouts: readouts};
      return command('图表读数', [{op: 'update_component', id: target.id, patch: {binding}}]);
    },
    [project, command],
  );

  /** 图片裁剪：crop = {x,y,w,h} 0–1（与网页 crop 字段同义）。 */
  const setCrop = useCallback(
    (id: string, crop: {x: number; y: number; w: number; h: number}) => {
      const found = findLayer(project, id);
      if (!found) return {ok: false as const};
      const style = {...(found.component.style ?? {}), crop};
      return command('裁剪', [{op: 'update_component', id, patch: {style}}]);
    },
    [project, command],
  );

  /** 装机成功后才允许发布（会话级；与网页“装完才发布”一致）。 */
  const [installedOnce, setInstalledOnce] = useState(false);
  const markInstalled = useCallback(() => setInstalledOnce(true), []);

  const officialFontPartOf = useCallback((component: any): string => {
    if (!component || component.type !== 'date') return '';
    return component.binding?.showWeekday === true ? 'weekday' : String(component.binding?.part || '');
  }, []);

  /** FX-2721：应用官方字模（完整编辑器对齐简易编辑器 / CorosLink）。
   *  · style.officialFont 扁平写入（旧代码把 style 套进 set_style，实际写成 style.style.officialFont）；
   *  · 日期 digits 同 scope 月/日一起应用；月份 kind=month 写 binding.monthFormat='labels'；
   *  · 帧写进工程 entries（__official_fonts__/<id>），完整编辑器预览/编译从 entries 解析；
   *  · 不改 box（Link onComponentRasterFontChange 只改 rasterFont/nativeSize/monthFormat）。 */
  const applyOfficialFont = useCallback(
    async (font: {id: string; name?: string; kind?: string}, componentId?: string | null) => {
      /* FX-2192：优先落到当前选中的元素，没选才退回时间层。 */
      const picked = componentId ? findLayer(project, componentId)?.component : null;
      const targetComp = picked && ['time', 'number', 'heartRate', 'battery', 'date'].includes(String(picked.type))
        ? picked
        : timeComponent();
      if (!targetComp) {
        say('先选中一个文字元素');
        return {ok: false as const};
      }
      if (targetComp.locked === true) {
        say('这个图层已锁定，请先解锁再应用官方字模');
        return {ok: false as const};
      }
      const targetPart = officialFontPartOf(targetComp);
      const fontKindInput = String(font.kind || '');
      const kindFor = (kind: string): string => {
        if (targetComp.type === 'date' && targetPart === 'month') {
          return kind === 'month' || kind === 'digits' ? kind : '';
        }
        return officialKindFor(targetComp);
      };
      const expected = targetComp.type === 'date' && targetPart === 'month'
        ? (fontKindInput === 'month' || fontKindInput === 'digits' ? fontKindInput : '')
        : officialKindFor(targetComp);
      if (!expected) {
        say(targetComp.type === 'date'
          ? (targetPart === 'month' ? '当前月份只支持月份字模或数字字模' : '这个日期元素不支持这种官方字模')
          : '这个元素不支持官方字模，请用开源字体或上传字体');
        return {ok: false as const};
      }
      const mismatchMessage = (got: string) => (
        expected === 'week'
          ? (got === 'digits' ? '这套是数字字模，不能用在星期元素上' : '当前元素是星期，请切到「星期」分类里挑字模')
          : expected === 'month'
            ? (got === 'digits' ? '这套是数字字模，不能用在月份标签上' : '当前元素是月份标签，请切到「月份」分类里挑字模')
            : (got === 'week' ? '这套是星期字模，不能用在时间/数字/日期数字元素上'
              : got === 'month' ? '这套是月份字模，不能用在时间/数字/日期数字元素上'
                : '当前元素要数字字模，请切到「数字」分类里挑字模')
      );
      if (fontKindInput && fontKindInput !== expected) {
        say(mismatchMessage(fontKindInput));
        return {ok: false as const};
      }
      const frames = await readOfficialFontFrames(font.id);
      if (!frames.ok) {
        say(frames.message);
        return {ok: false as const};
      }
      const kind = String(frames.kind || fontKindInput || expected);
      if (!kindFor(kind) || kind !== expected) {
        say(mismatchMessage(kind));
        return {ok: false as const};
      }
      const coverage = frames.frames.length;
      const needFrames = kind === 'week' ? 7 : kind === 'month' ? 12 : kind === 'digits' ? 10 : 0;
      if (needFrames && (coverage === 0 || coverage < needFrames)) {
        say(`这套字模只有 ${coverage} 个字形，表盘至少需要 ${needFrames} 个，换一套完整的字模`);
        return {ok: false as const};
      }
      const liveProject = hostRef.current?.project ?? project;
      const safeId = String(font.id || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) || 'font';
      const resDir = String(liveProject.resolutionDir || '').replace(/^\/+|\/+$/g, '')
        || `watchface_${Number(target) || 466}x${Number(target) || 466}`;
      const relDir = `__official_fonts__/${safeId}`;
      const entryPrefix = `${resDir}/${relDir}/`;
      const entries = liveProject.entries.filter(entry => !String(entry.path || '').startsWith(entryPrefix))
        .concat(frames.frames
          .map((frame, index) => ({path: `${entryPrefix}${String(index).padStart(2, '0')}.png`, data: dataUrlToBytes(frame.dataUrl)}))
          .filter(entry => entry.data?.length));
      liveProject.entries = entries;
      if (!liveProject.resolutionDir) liveProject.resolutionDir = resDir;
      setOfficialFontFrames(frames.frames);
      setOfficialFontId(font.id);
      setOfficialFontKind(kind);
      setOfficialFontName(font.name || frames.name || '官方字模');
      const scopeComponents: any[] = Array.isArray((liveProject.design as any)?.components)
        ? (liveProject.design as any).components
        : [];
      const targetId = String(targetComp.id);
      const fontTargets: any[] = [targetComp];
      if (kind === 'digits' && targetComp.type === 'date' && (targetPart === 'month' || targetPart === 'day')) {
        for (const candidate of scopeComponents) {
          if (!candidate || candidate.type !== 'date' || candidate.id === targetId) continue;
          if (candidate.locked === true) continue;
          const part = officialFontPartOf(candidate);
          if ((part === 'month' || part === 'day') && officialKindFor(candidate) === 'digits') fontTargets.push(candidate);
        }
      }
      const fontName = font.name || frames.name || '官方字模';
      const commands: Record<string, any>[] = [];
      for (const comp of fontTargets) {
        const part = officialFontPartOf(comp);
        if (comp.type === 'date' && part === 'month' && (kind === 'digits' || kind === 'month')) {
          commands.push({
            op: 'update_component',
            id: comp.id,
            patch: {binding: {...(comp.binding || {}), monthFormat: kind === 'month' ? 'labels' : 'digits'}},
          });
        }
        commands.push({
          op: 'set_style',
          id: comp.id,
          patch: {
            officialFont: {id: font.id, kind, name: fontName, source: 'asset-library', sourceDir: relDir, recolor: false},
            fontFamily: null,
            fontFile: null,
            fontId: null,
            fontSource: 'custom',
          },
        });
      }
      const applied = command(`官方字模：${fontName}`, commands);
      if (applied.ok) say(`已应用官方字模：${fontName}`);
      return applied;
    },
    [timeComponent, command, say, project, officialFontPartOf, target],
  );

  const clearOfficialFont = useCallback(() => {
    const picked = selection ? findLayer(project, selection)?.component : null;
    const targetComp = picked && ['time', 'number', 'heartRate', 'battery', 'date'].includes(String(picked.type))
      ? picked
      : timeComponent();
    setOfficialFontFrames(null);
    setOfficialFontName('');
    setOfficialFontId('');
    setOfficialFontKind('');
    if (targetComp) {
      if (targetComp.locked === true) {
        say('这个图层已锁定，请先解锁再恢复系统字体');
        return;
      }
      setStylePatch(String(targetComp.id), {officialFont: null}, '恢复系统字体');
    }
  }, [selection, project, timeComponent, setStylePatch, say]);

  const hasLegacyDateBackup = Boolean((project.design as any)?.legacyDateBackup && typeof (project.design as any).legacyDateBackup === 'object');
  const restoreLegacyDateBackup = useCallback(() => {
    const cur = project.design as Record<string, any>;
    const restored = restoreLegacyProDateDesign(cur);
    if (restored === cur) {
      say('没有可恢复的旧日期备份');
      return {ok: false as const};
    }
    const result = command('恢复旧日期写法', [{op: 'replace_design', design: restored}]);
    if (result.ok) say('已恢复旧日期写法（已使用原稿备份）');
    return result;
  }, [project, command, say]);

  /** 电池图标风格（简约=默认 / 描边 / 分段 / 填充）→ binding.batteryStyle。 */
  const setBatteryStyle = useCallback(
    (styleId: string) => {
      const target = (project.design.components ?? []).find((component: any) => component.type === 'battery');
      if (!target) {
        say('先加一个电量元素');
        return {ok: false as const};
      }
      const binding = {...(target.binding ?? {}), batteryStyle: styleId};
      return patchComponent(target.id, {binding}, '电池图标');
    },
    [project, patchComponent, say],
  );

  /** 实时数据：心率用 heartRate 组件，其它指标用 number + binding.metric。 */
  const addLiveMetric = useCallback(
    (metricInput: string) => {
      const metric = normalizeLiveMetricId(metricInput);
      const existing = (project.design.components ?? []).filter((component: any) =>
        component.type === 'heartRate' || component.type === 'number',
      ).length;
      if (existing >= 10) {
        say('最多 10 项实时数据');
        return {ok: false as const};
      }
      const component = createComponent({type: metric === 'heartRate' ? 'heartRate' : 'number', existing: (project.design.components ?? []) as any[]});
      if (!component) return {ok: false as const};
      component.style = {...(component.style ?? {}), fontSource: 'custom'};
      component.binding = {...(component.binding ?? {}), metric};
      const result = command(`添加 ${LIVE_METRIC_LABELS[metric] ?? metric}`, [
        {op: 'add_component', component},
      ]);
      if (result.ok) setSelection(component.id);
      return result;
    },
    [project, command, say],
  );

  /** 改**已选中**的实时数据指标（不再只能新增）。 */
  const setLiveMetric = useCallback(
    (id: string, metricInput: string) => {
      const found = findLayer(project, id);
      if (!found) return {ok: false as const};
      const metric = normalizeLiveMetricId(metricInput);
      const type = metric === 'heartRate' ? 'heartRate' : 'number';
      const binding = {...(found.component.binding ?? {}), metric};
      return command(`改为 ${LIVE_METRIC_LABELS[metric] ?? metric}`, [
        {op: 'update_component', id, patch: {type, binding}},
      ]);
    },
    [project, command],
  );

  /** 改已选中的状态 spot（蓝牙/勿扰/久坐）。 */
  const setStatusKind = useCallback(
    (id: string, kind: string) => {
      const found = findLayer(project, id);
      if (!found) return {ok: false as const};
      const binding = {...(found.component.binding ?? {}), kind};
      return command(`改为 ${{bluetooth: '蓝牙', noDisturb: '勿扰', sedentary: '久坐'}[kind] ?? kind}`, [
        {op: 'update_component', id, patch: {binding}},
      ]);
    },
    [project, command],
  );

  /** 状态 spot（蓝牙/飞行、勿扰/睡眠、久坐）。 */
  const addStatusSpot = useCallback(
    (kind: string) => {
      const component = createComponent({type: 'stateIcon', existing: (project.design.components ?? []) as any[]});
      if (!component) return {ok: false as const};
      component.binding = {...(component.binding ?? {}), kind};
      const result = command(`添加 ${{bluetooth: '蓝牙', noDisturb: '勿扰', sedentary: '久坐'}[kind] ?? kind}`, [
        {op: 'add_component', component},
      ]);
      if (result.ok) setSelection(component.id);
      return result;
    },
    [project, command, setSelection],
  );

  /** 角色颜色（表盘/时间/日期/实时数据）：内核唯一入口 set_role_color。 */
  const setRoleColor = useCallback(
    (role: string, color: string | null) =>
      command(`颜色：${role}`, [{op: 'set_role_color', role, color}]),
    [command],
  );

  /** 套用内置模板（C-LINK 的「从模板开始」）。整份 design 替换 = 一条撤销。 */
  const applyTemplate = useCallback(
    (templateId: string) => {
      const built = buildTemplate(templateId as any, {name: project.name, seed: Date.now() % 100000});
      if (!built?.design) {
        say('这个模板不可用');
        return {ok: false as const};
      }
      return commit(`模板：${built.label ?? templateId}`, ({applyCommands}) =>
        applyCommands([{op: 'replace_design', design: built.design}]).ok,
      );
    },
    [project.name, commit, say],
  );

  /** 背景：颜色 / 渐变（都写 design.background，编译与预览同一份）。 */
  const setBackground = useCallback(
    (patch: Record<string, unknown>, label = '改背景') => {
      const current = (project.design.background ?? {}) as Record<string, unknown>;
      const next = {...current, ...patch};
      return commit(label, ({applyCommands}) =>
        applyCommands([{op: 'set', path: '/design/background', value: next}]).ok,
      );
    },
    [project, commit],
  );

  const templates = useCallback(() => TEMPLATE_CHOICES, []);

  const addComponent = useCallback(
    (type: string, patch?: {name?: string; binding?: Record<string, any>; box?: Record<string, number>; style?: Record<string, any>}) => {
      const component = createComponent({type, existing: (project.design.components ?? []) as any[]});
      if (!component) return {ok: false};
      /* FX-2665：官方模板上加的新动态文字元素默认 fontSource:'template'、没有官方字模/字体族；
         有源模板时编译端 fallbackToCustom=false，旧行为让表上退回内置小字模（预览是默认字体原字号）。
         显式标 custom，让预览与安装都按同一字号现栅格随包字库。 */
      if (['time', 'number', 'heartRate', 'date', 'battery'].includes(String(component.type))
        && !component.style?.officialFont && !String(component.style?.fontFamily || '').trim()) {
        component.style = {...(component.style ?? {}), fontSource: 'custom'};
      }
      if (patch?.name) component.name = patch.name;
      if (patch?.binding) component.binding = {...(component.binding ?? {}), ...patch.binding};
      if (patch?.box) component.box = {...(component.box ?? {}), ...patch.box};
      else component.box = placeFreeBox(component.box as Record<string, number>, (project.design.components ?? []) as any[]);
      if (patch?.style) component.style = {...(component.style ?? {}), ...patch.style};
      const label = ({time: '时间', text: '文字', image: '图片', shape: '形状', date: '日期', battery: '电量', heartRate: '心率', number: '数字', progress: '进度', stateIcon: '状态图标', analog: '指针'} as Record<string, string>)[type] ?? type;
      const result = command(`添加${label}`, [{op: 'add_component', component}]);
      if (result.ok) setSelection(component.id);
      return result;
    },
    [project, command],
  );

  /** 图标目标：选中的数据元素；没有就第一个数字/心率。 */
  const iconTarget = useCallback(() => {
    const selected = selection ? findLayer(project, selection) : null;
    /* 2026-12-14（站长）：控件槽也要能换图标（网页有，这里以前直接排除）。 */
    const usable = ['number', 'heartRate', 'battery', 'progress', 'stateIcon', 'complication'];
    if (selected && usable.includes(selected.component.type)) return selected.component;
    return (project.design.components ?? []).find((c: any) => c.type === 'number' || c.type === 'heartRate') ?? null;
  }, [project, selection]);

  /** 内置 / 开源图标（Material、Bootstrap、Phosphor）：写 style.iconGlyph。 */
  const applyBuiltinIcon = useCallback(
    (glyphId: string, paint?: any) => {
      const target = iconTarget();
      if (!target) {
        say('先加一个数字或心率元素');
        return {ok: false as const};
      }
      if (paint && glyphId) registerIconPaint(glyphId, paint);
      if (glyphId && !hasIconPaint(glyphId)) {
        say('这个图标还没注册到本机');
        return {ok: false as const};
      }
      const result = setStylePatch(
        target.id,
        {iconGlyph: glyphId || null, iconAssetId: null, iconAssetFile: null, iconStyle: 'simple'},
        `图标：${glyphId || "默认"}` ,
      );
      if (result.ok) {
        setBindingValue(target.id, 'showIcon', true);
        /* FX-2666：完整编辑器给电量选图标也走静态图标通道，否则电量仍画 12 帧、图标选了不生效。 */
        if (target.type === 'battery') setBindingValue(target.id, 'iconMode', 'static');
      }
      return result;
    },
    [iconTarget, setStylePatch, setBindingValue, say],
  );

  /** 官方图标：下载真实 PNG 进包，写 iconAssetId（与网页同一字段）。 */
  const applyOfficialIcon = useCallback(
    async (asset: {id: string; frames: {file: string}[]}) => {
      const target = iconTarget();
      if (!target) {
        say('先加一个数字或心率元素');
        return {ok: false as const};
      }
      const assetId = `official_${asset.id}`;
      const bytes = await fetchOfficialIconBytes(asset as any);
      const dir = project.resolutionDir || `watchface_${target}x${target}`;
      const path = `${dir}/assets/images/${assetId}.png`;
      const existing = project.entries.findIndex((entry: any) => entry.path === path);
      if (existing >= 0) project.entries[existing] = {path, data: bytes};
      else project.entries.push({path, data: bytes});
      const result = setStylePatch(
        target.id,
        {iconAssetId: assetId, iconAssetFile: asset.frames[0]?.file || '', iconGlyph: null},
        '官方图标',
      );
      if (result.ok) {
        setBindingValue(target.id, 'showIcon', true);
        if (target.type === 'battery') setBindingValue(target.id, 'iconMode', 'static');
      }
      return result;
    },
    [project, target, iconTarget, setStylePatch, setBindingValue, say],
  );

  /** 网页字体库：写 fontFamily + fontFile（编译时下载并注册真字体）。
      FX-2237：**选字体时就把字节注册进引擎舱**——完整模式的画布是引擎渲染的，
      引擎里没有这个 FontFace 时预览会回退系统字体（用户看到「选完没变化」）。 */
  const applyLibraryFont = useCallback(
    async (entry: {family: string; file: string; nameZh?: string; bytes?: number}) => {
      const selected = selection ? findLayer(project, selection) : null;
      const target =
        selected && ['text', 'time', 'date', 'number', 'heartRate', 'battery'].includes(selected.component.type)
          ? selected.component
          : timeComponent();
      if (!target) {
        say('先加一个文字或时间元素');
        return {ok: false as const};
      }
      if (!engineFonts.has(entry.family)) {
        try {
          say(`正在加载字体 ${entry.nameZh || entry.family}…`);
          const bytes = await loadFontBytesWithProgress({
            id: entry.family,
            family: entry.family,
            nameZh: entry.nameZh || entry.family,
            file: entry.file,
            bytes: entry.bytes ?? 0,
            cjk: false,
            categories: [],
          });
          await registerFont(entry.family, 400, bytes);
          notePreviewFontLoaded(entry.family);
          engineFonts.add(entry.family);
        } catch (error) {
          say(`字体没加载成功：${String((error as Error).message ?? error)}（仍会写进设计，装表用真字体）`);
        }
      }
      return setStylePatch(
        target.id,
        {fontFamily: entry.family, fontFile: entry.file, fontId: null, officialFont: null},
        `字体：${entry.nameZh || entry.family}` ,
      );
    },
    [project, selection, timeComponent, setStylePatch, say],
  );

  /** 导入 TTF/OTF 字体：注册进引擎舱（导出用真字体），预览回退系统族。 */
  const importFontFile = useCallback(
    async (uri: string, fileName: string) => {
      const target = timeComponent();
      if (!target) {
        say('先加一个时间元素');
        return {ok: false as const};
      }
      const path = decodeURI(String(uri).replace(/^file:\/\//, ''));
      const base64 = await RNFS.readFile(path, 'base64');
      const bytes = decodeBase64(base64);
      if (bytes.length < 1024) {
        say('字体文件太小，可能不是 TTF/OTF');
        return {ok: false as const};
      }
      const magic = String.fromCharCode(...bytes.slice(0, 4));
      const valid =
        magic === '\u0000\u0001\u0000\u0000' ||
        magic === 'OTTO' ||
        magic === 'true' ||
        magic === 'wOFF';
      if (!valid) {
        say('只支持 TTF / OTF / WOFF 字体文件');
        return {ok: false as const};
      }
      const saved = await saveUploadedFont(bytes, fileName || 'CustomFont.ttf');
      const family = saved.family;
      try {
        await registerFont(family, 400, bytes);
        notePreviewFontLoaded(family);
        /* FX-2237：预览也要用真实字形（原生 FontLoader 只认 TTF/OTF）。 */
        await loadNativeFont(family, saved.filePath);
        engineFonts.add(family);
      } catch (error) {
        say(`字体注册失败：${String((error as Error).message ?? error)}`);
        return {ok: false as const};
      }
      setOfficialFontId(family);
      setOfficialFontKind('');
      setOfficialFontFrames(null);
      setOfficialFontName(family);
      return setStylePatch(
        target.id,
        {fontFamily: family, fontFile: saved.filePath, fontSource: 'upload', fontId: null, officialFont: null},
        '导入字体',
      );
    },
    [timeComponent, setStylePatch, say],
  );

  /** 添加本机图片：binding.imageId 入 design，style.localUri 给打包读取。 */
  const addImageFromUri = useCallback(
    (uri: string) => {
      const id = `img_${Date.now().toString(36)}`;
      const dir = project.resolutionDir || `watchface_${target}x${target}`;
      project.entries.push({path: `${dir}/assets/images/${id}.png`, data: new Uint8Array(0)});
      const component = createComponent({type: 'image', existing: (project.design.components ?? []) as any[]});
      if (!component) return {ok: false as const};
      component.binding = {...(component.binding ?? {}), imageId: id, fit: 'xMidYMid meet'};
      component.style = {...(component.style ?? {}), localUri: uri};
      const result = command('添加图片', [{op: 'add_component', component}]);
      if (result.ok) setSelection(component.id);
      return result;
    },
    [project, target, command],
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

  /** 当前工程亮屏整张图（800，带当前 sample）—— 封面唯一来源。 */
  const renderCover = useCallback(async (): Promise<string | undefined> => {
    try {
      const out = await renderDesignPreview(buildRenderPayload(project as any, 800, 'bright', sample as any));
      return out.dataUrl || undefined;
    } catch {
      return undefined;
    }
  }, [project, sample]);

  const save = useCallback(async (silent = false, options?: {withCover?: boolean; coverUri?: string}) => {
    if (Boolean(routeDesignId) && !loadedRef.current) {
      if (!silent) say('草稿还没加载好，先不覆盖');
      return false;
    }
    if (mountedRef.current) setSaving(true);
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
      /* FX-2669 铁律：返回/自动保存先把草稿正文落盘（不把保存堵在封面重渲后面）；
         封面渲染只做补充，拿不到也照常保存正文与完整工程。 */
      await saveDraft(draft);
      const coverUri = String(options?.coverUri || '').trim()
        || (options?.withCover ? String(await renderCover() || '').trim() : '');
      const design = coverUri
        ? {...(project.design as any), coverUri}
        : project.design as any;
      if (coverUri && coverUri !== String((project.design as any)?.coverUri || '')) {
        await saveDraft({...draft, design, updatedAt: new Date().toISOString()});
      }
      await saveProProject(draftId, coverUri ? {...project, design} : project);
      host.markSaved();
      if (mountedRef.current) {
        setSavedAt(new Date());
        if (!silent) say('已保存');
      }
      return true;
    } catch (error) {
      if (!silent) say(`保存失败：${String((error as Error).message ?? error)}`);
      return false;
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }, [draftId, project, targetId, host, say, renderCover, routeDesignId]);

  /* 2026-12-15（FX-2285 推荐未做项）：完整编辑器自动保存。
     以前顶栏的「已保存 10:23」只在手动保存/打开时更新，用户画了半天还是旧时间。
     2026-12-18（站长：做两步操作就该存一下）：改成「操作计数 + 防抖」双保险 ——
     距上次保存累计 2 次改动立刻落盘，否则 1.2s 空转后落盘（拖拽/连续改参数不会每帧写盘）。 */
  const saveRef = useRef(save);
  saveRef.current = save;
  /* FX-2669 铁律：切后台/锁屏也补存一次（返回路径由 EditorProScreen 的 beforeRemove/返回键/顶栏调用保存）。 */
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state !== 'background' && state !== 'inactive') return;
      if (!loadedRef.current) return;
      void saveRef.current(true);
    });
    return () => sub.remove();
  }, []);
  /* FX-2661（站长：打开过的表盘就会去到创作中心草稿，没有例外）：
     完整编辑器载入完成后，只要索引里还没有这个 id，立刻补写一份轻草稿（不写 proProject）。
     这样不管从哪个入口打开（改编 / 官方稿 / 特殊深链），创作中心都不会漏掉这一份。 */
  const draftEnsuredRef = useRef('');
  useEffect(() => {
    if (loading || !loadedRef.current || draftEnsuredRef.current === draftId) return;
    draftEnsuredRef.current = draftId;
    let alive = true;
    void listDrafts().then(async list => {
      if (!alive || list.some(item => item.id === draftId)) return;
      await saveDraft({
        id: draftId,
        name: project.name,
        targetId,
        updatedAt: new Date().toISOString(),
        design: project.design as any,
        editorMode: 'advanced',
      });
    }).catch(() => {});
    return () => {
      alive = false;
    };
  }, [loading, draftId, project, targetId]);
  const proEditsSinceSave = useRef(0);
  useEffect(() => {
    if (loading || saving) return;
    if (!host.isDirty?.()) return;
    proEditsSinceSave.current += 1;
    if (proEditsSinceSave.current >= 2) {
      proEditsSinceSave.current = 0;
      void saveRef.current(true);
      return;
    }
    const timer = setTimeout(() => {
      proEditsSinceSave.current = 0;
      void saveRef.current(true);
    }, 1200);
    return () => clearTimeout(timer);
  }, [project, version, loading, saving, host]);

  const importPackage = useCallback(
    async (payload: {name: string; design: Record<string, any>; entries?: ProjectEntry[]; manifest?: Record<string, any> | null}) => {
      const nextId = payload.name ? `pro-${Date.now().toString(36)}` : draftId;
      /* FX-2237g：官方预览在缓存目录，复制到 Documents/draft-covers 后草稿卡长期可用。 */
      let design = payload.design;
      const cover = String(design?.coverUri || '');
      if (cover.startsWith('file://')) {
        try {
          const dir = `${RNFS.DocumentDirectoryPath}/draft-covers`;
          if (!(await RNFS.exists(dir))) await RNFS.mkdir(dir);
          const dest = `${dir}/${nextId.replace(/[^A-Za-z0-9._-]/g, '-')}.png`;
          await RNFS.copyFile(cover.slice('file://'.length), dest);
          design = {...design, coverUri: `file://${dest}`};
        } catch {
          /* 复制失败就继续用缓存路径；不影响打开。 */
        }
      }
      const next = createProject({
        entries: payload.entries ?? [],
        design,
        manifest: payload.manifest ?? null,
        name: payload.name,
      });
      replaceProject(next);
      setDraftId(nextId);
      say(`已导入：${payload.name}（${next.entries.length} 个文件）`);
    },
    [replaceProject, say, draftId],
  );

  const packageEntries = useCallback(() => exportEntries(project), [project, version]);
  const mainConfig = useMemo(() => mainConfigPath(project), [project, version]);

  return {
    draftId,
    syncProjectName,
    project,
    host,
    scene,
    version,
    target,
    targetId,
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
    loadError,
    saving,
    savedAt,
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
    removeComponent,
    aodDim,
    setAodDim,
    renameLayer,
    reorderLayer,
    setStyleValue,
    setBindingValue,
    applyClockStyle,
    splitTime,
    applyTemplate,
    setBackground,
    templates,
    patchComponent,
    setStylePatch,
    timeComponent,
    applyOfficialFont,
    clearOfficialFont,
    restoreLegacyDateBackup,
    hasLegacyDateBackup,
    officialFontFrames,
    officialFontName,
    officialFontId,
    officialFontKind,
    setBatteryStyle,
    addLiveMetric,
    setLiveMetric,
    setStatusKind,
    addStatusSpot,
    setRoleColor,
    arrangeLiveData,
    applyLocalFont,
    setAnimation,
    addChartPage,
    toggleChartPage,
    setChartReadout,
    setCrop,
    groupWith,
    groupSelection,
    ungroupSelection,
    setConfigAsset,
    removeConfigAsset,
    restoreConfigAsset,
    setPublishMeta,
    installedOnce,
    markInstalled,
    addComponent,
    addImageFromUri,
    importFontFile,
    applyBuiltinIcon,
    applyOfficialIcon,
    applyLibraryFont,
    iconTarget,
    undo,
    redo,
    save,
    renderCover,
    importPackage,
    writeConfig: (path: string, key: string, value: string | null) => writeConfig(project, path, key, value),
    findLayer: (id: string) => findLayer(project, id),
  };
}

export type ProEditor = ReturnType<typeof useProEditor>;
