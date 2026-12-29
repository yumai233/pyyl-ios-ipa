/**
 * SourceEditModel.mjs —— 严格 V2 第 08 轮：无损来源编辑模型（模型版本 2）。
 *
 * 目标：官方源包导入简易编辑器后，编辑动作只以“显式补丁”叠加到原始 design.json，
 * 未建模 / 未知字段 / 原始 ID / 多语言字模等一律按源快照保留；UI 层 id 只用于交互。
 *
 * 不可变来源标识（sourceRef）包含三要素：
 *   - mode：light（亮屏 components） / aod（modeOverrides.aod.components）
 *   - id：源组件原始 ID（不 sanitize、不截断，可重复、可含中文/冒号）
 *   - index：源数组中的原始层序（0 基，导入时冻结，之后 UI 重排不改变）
 * 另带 key = `${mode}:${index}:${JSON.stringify(id)}`，作为补丁与删除墓碑的唯一键。
 */

export const SOURCE_EDIT_MODEL_VERSION = 2;

export function sourceRefKey(mode, id, index) {
  const m = mode === 'aod' ? 'aod' : 'light';
  const i = Number.isFinite(Number(index)) ? Math.max(0, Math.trunc(Number(index))) : 0;
  const rawId = id == null ? '' : String(id);
  return `${m}:${i}:${JSON.stringify(rawId)}`;
}

export function makeSourceRef(mode, id, index) {
  const m = mode === 'aod' ? 'aod' : 'light';
  const i = Number.isFinite(Number(index)) ? Math.max(0, Math.trunc(Number(index))) : 0;
  const rawId = id == null ? '' : String(id);
  return Object.freeze({
    version: 1,
    mode: m,
    id: rawId,
    index: i,
    key: sourceRefKey(m, rawId, i),
  });
}

export function sourceRefKeyOf(ref) {
  if (!ref || typeof ref !== 'object') return '';
  if (typeof ref.key === 'string' && ref.key) return ref.key;
  if (ref.mode == null || ref.index == null) return '';
  return sourceRefKey(ref.mode, ref.id, ref.index);
}

/** 旧 bridge 的 UI id 清洗公式；仅用于 UI id 与旧草稿迁移映射，不参与源组件输出。 */
export function uiSourceId(rawId) {
  return String(rawId ?? '').replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80);
}

/** 与 designFromEditor.isSimpleAddedLayer 同口径；此模块不能反向 import 它（避免环）。 */
export function isLegacyAddedLayer(layer) {
  if (!layer || typeof layer !== 'object') return false;
  if (layer.added === true) return true;
  return /^[A-Za-z][A-Za-z0-9]*-\d{13}-\d+$/.test(String(layer.id || ''));
}

export function cloneJson(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function oldAodKind(comp) {
  const type = String(comp?.type ?? '');
  const binding = comp?.binding && typeof comp.binding === 'object' ? comp.binding : {};
  if (type === 'time') return 'time';
  if (type === 'date') return 'date';
  if (type === 'number') {
    const metric = String(binding.metric || '');
    return metric === 'complication' ? 'slot' : metric === 'calories' ? 'calories' : 'steps';
  }
  if (type === 'heartRate') return 'heart';
  if (type === 'battery') return 'battery';
  if (type === 'progress') return 'progress';
  if (type === 'text') return 'text';
  if (type === 'shape') return 'shape';
  if (type === 'image') return 'image';
  return null;
}

/** V2 亮屏可建模类型（未知 metric 绝不再冒充 steps）。 */
function newLightKind(comp, sourceDesign) {
  const type = String(comp?.type ?? '');
  const binding = comp?.binding && typeof comp.binding === 'object' ? comp.binding : {};
  if (type === 'number') {
    const metric = String(binding.metric || '');
    if (metric === 'complication') return 'slot';
    if (metric === 'calories') return 'calories';
    if (metric === 'steps') return 'steps';
    if (metric.startsWith('status_')) {
      const fills = sourceDesign?.stateFrameFills && typeof sourceDesign.stateFrameFills === 'object'
        ? sourceDesign.stateFrameFills[metric.replace(/^status_/, '')]
        : null;
      return Array.isArray(fills) && fills.length ? 'image' : null;
    }
    return null;
  }
  if (type === 'stateIcon') return 'image';
  if (['time', 'date', 'heartRate', 'battery', 'progress', 'text', 'shape', 'image'].includes(type)) return type;
  return null;
}

function newAodKind(comp) {
  const type = String(comp?.type ?? '');
  const binding = comp?.binding && typeof comp.binding === 'object' ? comp.binding : {};
  if (type === 'number') {
    const metric = String(binding.metric || '');
    if (metric === 'complication') return 'slot';
    if (metric === 'calories') return 'calories';
    if (metric === 'steps') return 'steps';
    return null;
  }
  if (['time', 'date', 'heartRate', 'battery', 'progress', 'text', 'shape', 'image'].includes(type)) return type;
  return null;
}

/**
 * 旧草稿（无 sourceEditModel）→ 模型版本 2 的迁移。
 * 只补来源标识 / 墓碑 / 版本元数据，不改任何图层字段；可被 rollbackSourceEditMigration 还原。
 * 返回 { design, migrated, report }。
 */
export function migrateSourceEditModel(design) {
  if (!design || typeof design !== 'object') {
    return { design, migrated: false, report: { from: 0, to: 0, reason: 'not-object', changed: 0 } };
  }
  if (design.sourceEditModel && Number(design.sourceEditModel.version) >= SOURCE_EDIT_MODEL_VERSION) {
    return {
      design,
      migrated: false,
      report: { from: Number(design.sourceEditModel.version), to: SOURCE_EDIT_MODEL_VERSION, changed: 0, already: true },
    };
  }
  const src = design.sourceDesign;
  if (!src || typeof src !== 'object' || !Array.isArray(src.components)) {
    return { design, migrated: false, report: { from: 0, to: 0, reason: 'no-source-snapshot', changed: 0 } };
  }

  const next = cloneJson(design);
  const srcLight = Array.isArray(src.components) ? src.components : [];
  const srcAod = Array.isArray(src.modeOverrides?.aod?.components) ? src.modeOverrides.aod.components : [];
  const items = [];
  const deleted = [];

  /* ---------- 亮屏：按旧 bridge 的行为模拟每个已建模组件的 UI id ---------- */
  const modeledFlags = new Array(srcLight.length).fill(false);
  if (Array.isArray(design.sourceModeledIds)) {
    const counts = new Map();
    for (const raw of design.sourceModeledIds) {
      const id = String(raw ?? '');
      counts.set(id, (counts.get(id) || 0) + 1);
    }
    for (let i = 0; i < srcLight.length; i++) {
      const id = srcLight[i] && srcLight[i].id != null ? String(srcLight[i].id) : '';
      const left = counts.get(id) || 0;
      if (left > 0) {
        modeledFlags[i] = true;
        counts.set(id, left - 1);
      }
    }
  } else {
    /* 无旧清单时保守推断：图层里存在原 id / 清洗后 id 的才算已建模。 */
    const ids = new Set();
    for (const l of Array.isArray(next.layers) ? next.layers : []) {
      if (l && l.id && !isLegacyAddedLayer(l)) ids.add(String(l.id));
    }
    for (let i = 0; i < srcLight.length; i++) {
      const raw = srcLight[i] && srcLight[i].id != null ? String(srcLight[i].id) : '';
      if (ids.has(raw) || (uiSourceId(raw) && ids.has(uiSourceId(raw)))) modeledFlags[i] = true;
    }
  }
  /* 旧 bridge 把未知 metric 的 number 也当 steps；V2 不再建模，迁移时别把旧层绑回源组件。
     但旧 UI id 模拟仍按旧 modeled 清单走，保证后面的重复/冲突 id 与旧稿一致。 */
  const oldModeledFlags = modeledFlags.slice();
  for (let i = 0; i < srcLight.length; i++) {
    if (modeledFlags[i] && srcLight[i] && !newLightKind(srcLight[i], src)) modeledFlags[i] = false;
  }

  const oldLightIdByIndex = new Map();
  const oldUsedLight = new Set();
  for (let i = 0; i < srcLight.length; i++) {
    if (!oldModeledFlags[i]) continue;
    const sourceId = uiSourceId(srcLight[i] && srcLight[i].id != null ? srcLight[i].id : '');
    const oldId = sourceId && !oldUsedLight.has(sourceId) ? sourceId : `imp-${i}`;
    oldUsedLight.add(oldId);
    oldLightIdByIndex.set(i, oldId);
  }

  const layers = Array.isArray(next.layers) ? next.layers : [];
  const lightQueues = new Map();
  for (let li = 0; li < layers.length; li++) {
    const layer = layers[li];
    if (!layer || typeof layer !== 'object' || !layer.id || isLegacyAddedLayer(layer)) continue;
    const id = String(layer.id);
    if (!lightQueues.has(id)) lightQueues.set(id, []);
    lightQueues.get(id).push(li);
  }

  for (let i = 0; i < srcLight.length; i++) {
    const comp = srcLight[i];
    if (!comp || typeof comp !== 'object') continue;
    const rawId = comp.id == null ? '' : String(comp.id);
    const ref = makeSourceRef('light', rawId, i);
    let matched = -1;
    if (modeledFlags[i]) {
      const queue = lightQueues.get(oldLightIdByIndex.get(i));
      while (queue && queue.length) {
        const li = queue.shift();
        if (layers[li] && !layers[li].sourceRef) { matched = li; break; }
      }
    }
    if (matched >= 0) {
      layers[matched].sourceRef = ref;
      items.push({ mode: 'light', id: rawId, index: i, key: ref.key, modeled: true, layerId: String(layers[matched].id) });
    } else {
      if (modeledFlags[i]) deleted.push(ref.key);
      items.push({ mode: 'light', id: rawId, index: i, key: ref.key, modeled: false });
    }
  }

  /* ---------- 息屏：旧 bridge 不 sanitize 原始 id，重复用 aod-<id|oi> ---------- */
  const oldAodIdByIndex = new Map();
  const oldUsedAod = new Set();
  for (let oi = 0; oi < srcAod.length; oi++) {
    const comp = srcAod[oi];
    if (!comp || typeof comp !== 'object') continue;
    if (!oldAodKind(comp)) continue;
    if (!newAodKind(comp)) continue;
    if (!String(comp.type ?? '')) continue;
    const rawId = comp.id == null ? '' : String(comp.id);
    const candidate = rawId && !oldUsedAod.has(rawId) ? rawId : `aod-${rawId || oi}`;
    oldUsedAod.add(candidate);
    oldAodIdByIndex.set(oi, candidate);
  }

  const aodLayers = Array.isArray(next.aod?.layers) ? next.aod.layers : [];
  const aodQueues = new Map();
  for (let li = 0; li < aodLayers.length; li++) {
    const layer = aodLayers[li];
    if (!layer || typeof layer !== 'object' || !layer.id) continue;
    const id = String(layer.id);
    if (!aodQueues.has(id)) aodQueues.set(id, []);
    aodQueues.get(id).push(li);
  }
  const sourceAodUiIds = new Set((Array.isArray(design.sourceAodIds) ? design.sourceAodIds : []).map(String));
  const hiddenAod = [];
  for (let oi = 0; oi < srcAod.length; oi++) {
    const comp = srcAod[oi];
    if (!comp || typeof comp !== 'object') continue;
    const rawId = comp.id == null ? '' : String(comp.id);
    const ref = makeSourceRef('aod', rawId, oi);
    const oldId = oldAodIdByIndex.get(oi);
    let matched = -1;
    if (oldId != null) {
      const queue = aodQueues.get(oldId);
      while (queue && queue.length) {
        const li = queue.shift();
        if (aodLayers[li] && !aodLayers[li].sourceRef) { matched = li; break; }
      }
    }
    if (matched >= 0) {
      aodLayers[matched].sourceRef = ref;
      items.push({ mode: 'aod', id: rawId, index: oi, key: ref.key, modeled: true, layerId: String(aodLayers[matched].id) });
    } else {
      if (oldId != null && sourceAodUiIds.has(oldId)) hiddenAod.push(ref.key);
      items.push({ mode: 'aod', id: rawId, index: oi, key: ref.key, modeled: false });
    }
  }

  next.sourceEditModel = {
    version: SOURCE_EDIT_MODEL_VERSION,
    migratedFrom: 0,
    items,
    deleted: [...new Set(deleted)],
    ...(hiddenAod.length ? { hiddenAod: [...new Set(hiddenAod)] } : null),
  };
  const changed = items.filter(x => x.modeled).length + deleted.length + hiddenAod.length + 1;
  return {
    design: next,
    migrated: true,
    report: {
      from: 0,
      to: SOURCE_EDIT_MODEL_VERSION,
      changed,
      modeled: items.filter(x => x.modeled).length,
      deleted: deleted.length,
      hiddenAod: hiddenAod.length,
      unmodeled: items.filter(x => !x.modeled).length,
    },
  };
}

/** 把迁移结果还原成迁移前形状（只去掉模型元数据与 sourceRef，不动图层值）。 */
export function rollbackSourceEditMigration(design) {
  if (!design || typeof design !== 'object' || !design.sourceEditModel) return design;
  const next = cloneJson(design);
  delete next.sourceEditModel;
  for (const list of [next.layers, next.aod?.layers]) {
    if (!Array.isArray(list)) continue;
    for (const layer of list) {
      if (layer && typeof layer === 'object') delete layer.sourceRef;
    }
  }
  return next;
}

/**
 * commit 前调用：对比前后两版图层，只有「前有后无」的来源绑定层才写删除墓碑。
 * 这样删除必须经过显式移除，隐藏（layer.visible=false）不会误删源组件。
 */
export function withExplicitSourceDeletions(prev, next) {
  if (!next || typeof next !== 'object') return next;
  const model = next.sourceEditModel;
  if (!model || Number(model.version) < SOURCE_EDIT_MODEL_VERSION) return next;
  const keysOf = (d) => {
    const out = new Set();
    for (const layer of (Array.isArray(d?.layers) ? d.layers : [])) {
      if (layer?.sourceRef?.mode === 'light') {
        const key = sourceRefKeyOf(layer.sourceRef);
        if (key) out.add(key);
      }
    }
    for (const layer of (Array.isArray(d?.aod?.layers) ? d.aod.layers : [])) {
      if (layer?.sourceRef?.mode === 'aod') {
        const key = sourceRefKeyOf(layer.sourceRef);
        if (key) out.add(key);
      }
    }
    return out;
  };
  const prevKeys = keysOf(prev);
  const nextKeys = keysOf(next);
  const removed = [...prevKeys].filter(k => !nextKeys.has(k));
  /* FX-2666：息屏里删掉「跟随亮屏复制进来的层」（sourceRef 是 light）或源 AOD 层时，
     不能只靠源 AOD 墓碑 —— 复制层没有 aod sourceRef，而删掉源 AOD 覆盖后亮屏同 id
     组件会继承回息屏（表现：息屏莫名出现控件槽、删除删不掉）。按层 id 记一份
     aodHiddenIds，渲染/编译混合稿时写成显式 visible:false 覆盖；重新加回同 id 层即恢复。 */
  const oldHidden = Array.isArray(model.aodHiddenIds) ? model.aodHiddenIds.map(String) : [];
  const hidden = new Set(oldHidden);
  const nextAodIds = new Set((Array.isArray(next?.aod?.layers) ? next.aod.layers : [])
    .map((layer) => String(layer?.id || '')).filter(Boolean));
  for (const id of [...hidden]) if (nextAodIds.has(id)) hidden.delete(id);
  const prevLightLayers = Array.isArray(prev?.layers) ? prev.layers : [];
  const lightIds = new Set(prevLightLayers.map((layer) => String(layer?.id || '')).filter(Boolean));
  /* FX-2812：息屏默认 follow 模式没有自己的 aod.layers，删除时先 materialize 再提交；
     这里对比的 prev 仍是 follow 稿（aod.layers 为空），以前会漏记被删层的隐藏墓碑。
     所以 prev 是 follow 时，把亮屏层（前景图不进息屏）当作「上一份生效的息屏层」。 */
  const isForeground = (layer) => {
    if (!layer || typeof layer !== 'object') return false;
    const kind = String(layer.kind || '');
    if (kind === 'image') return String(layer.imageLayer || 'foreground') === 'foreground';
    if (kind === 'bgImage') return String(layer.imageLayer || 'background') === 'foreground';
    return false;
  };
  const prevAodLayers = prev?.aod?.mode === 'custom'
    ? (Array.isArray(prev?.aod?.layers) ? prev.aod.layers : [])
    : prevLightLayers.filter((layer) => !isForeground(layer));
  for (const layer of prevAodLayers) {
    const id = String(layer?.id || '');
    if (!id || nextAodIds.has(id)) continue;
    /* 记住所有「亮屏也有同 id 组件」或带 sourceRef 的层：删掉后必须写显式隐藏覆盖，
       否则混合稿/编译时亮屏组件会继承回息屏（删了控件槽，表盘页又冒出来且选不中）。 */
    if (layer?.sourceRef || lightIds.has(id)) hidden.add(id);
  }
  const hiddenChanged = hidden.size !== new Set(oldHidden).size
    || [...hidden].some(id => !oldHidden.includes(id));
  if (!removed.length && !hiddenChanged) return next;
  const old = Array.isArray(model.deleted) ? model.deleted.map(String) : [];
  const merged = [...old];
  for (const key of removed) if (!merged.includes(key)) merged.push(key);
  const nextModel = { ...model, deleted: merged };
  if (hidden.size) nextModel.aodHiddenIds = [...hidden];
  else delete nextModel.aodHiddenIds;
  return { ...next, sourceEditModel: nextModel };
}

export function hasUsableSourceDesign(design) {
  const src = design && typeof design === 'object' ? design.sourceDesign : null;
  return Boolean(src && typeof src === 'object' && Array.isArray(src.components));
}

/**
 * 缺源快照判断：带任何“源自导入包”的痕迹（sourceEditModel / sourceEntries / sourceModeledIds /
 * sourceAodIds / origin=import|remix / importMeta）但读不到 sourceDesign 时，必须拒绝普通编译，
 * 否则会把简化图层重造整表，覆盖原包。
 */
export function sourceSnapshotRequirement(design) {
  if (!design || typeof design !== 'object') return { required: false, reason: '' };
  if (hasUsableSourceDesign(design)) return { required: false, reason: '' };
  const reasons = [];
  if (design.sourceEditModel) reasons.push('sourceEditModel');
  if (Array.isArray(design.sourceEntries) && design.sourceEntries.length) reasons.push('sourceEntries');
  if (Array.isArray(design.sourceModeledIds) && design.sourceModeledIds.length) reasons.push('sourceModeledIds');
  if (Array.isArray(design.sourceAodIds) && design.sourceAodIds.length) reasons.push('sourceAodIds');
  if (design.origin === 'import' || design.origin === 'remix') reasons.push(`origin=${design.origin}`);
  if (design.importMeta && typeof design.importMeta === 'object') reasons.push('importMeta');
  if (Object.prototype.hasOwnProperty.call(design, 'sourceDesign')) reasons.push('malformed sourceDesign');
  if (!reasons.length) return { required: false, reason: '' };
  return { required: true, reason: reasons.join(',') };
}