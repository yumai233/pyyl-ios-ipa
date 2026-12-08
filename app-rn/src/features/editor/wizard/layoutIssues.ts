import type {EditorDesign, Layer} from '../../../domain/types';

export type LayoutReport = {
  outOfBoard: Layer[];
  overlaps: [string, string][];
  duplicateTime: Layer[];
  count: number;
};

/** 与网页 layoutIssues 同义：越界 / 重叠 / 重复时间。 */
export function layoutIssues(design: EditorDesign, scope: 'light' | 'aod' = 'light'): LayoutReport {
  const layers = (scope === 'aod' ? design.aod.layers : design.layers).filter(l => l.visible);
  const outOfBoard = layers.filter(l => l.x < 0.04 || l.x > 0.96 || l.y < 0.04 || l.y > 0.96);
  const overlaps: [string, string][] = [];
  for (let i = 0; i < layers.length; i += 1) {
    for (let j = i + 1; j < layers.length; j += 1) {
      const a = layers[i];
      const b = layers[j];
      if (Math.abs(a.x - b.x) < 0.07 && Math.abs(a.y - b.y) < 0.07) {
        overlaps.push([a.id, b.id]);
      }
    }
  }
  const times = layers.filter(l => l.kind === 'time' || l.kind === 'hours' || l.kind === 'minutes');
  const duplicateTime = times.length > 1 ? times.slice(1) : [];
  return {outOfBoard, overlaps, duplicateTime, count: outOfBoard.length + overlaps.length + duplicateTime.length};
}

/** 一键修复：夹回画布、把重叠的上下错开、只留第一份时间。 */
export function fixLayout(design: EditorDesign, scope: 'light' | 'aod' = 'light'): EditorDesign {
  const source = scope === 'aod' ? design.aod.layers : design.layers;
  const seenTime = new Set<string>();
  const kept: Layer[] = [];
  for (const layer of source) {
    if (layer.kind === 'time' || layer.kind === 'hours' || layer.kind === 'minutes') {
      const key = layer.kind === 'time' ? 'time' : 'time';
      if (seenTime.has(key)) continue;
      seenTime.add(key);
    }
    kept.push(layer);
  }
  const fixed = kept.map((layer, i) => {
    let y = Math.min(0.9, Math.max(0.1, layer.y));
    let x = Math.min(0.9, Math.max(0.1, layer.x));
    const clash = kept.findIndex((other, j) => j !== i && Math.abs(other.x - layer.x) < 0.07 && Math.abs(other.y - layer.y) < 0.07);
    if (clash >= 0) y = Math.min(0.9, y + 0.08);
    return {...layer, x, y};
  });
  return scope === 'aod'
    ? {...design, aod: {...design.aod, layers: fixed}}
    : {...design, layers: fixed};
}
