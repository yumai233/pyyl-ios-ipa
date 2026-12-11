/**
 * FX-2178：把「硬件码 / 机型标签 / 分辨率 / 大小写变体」收敛到 App 的 targetId。
 *
 * 独立成**无 import** 的纯模块：测试可以直接 import（Node 不会解析 extensionless TS 引用）。
 * 下面这张表必须与 `domain/fixtures.ts` 的 WATCH_TARGETS 一致（fx2178 测试会逐条比对）。
 */
const TARGETS: {id: string; label: string; width: number; hardware: string}[] = [
  {id: 'pace-pro', label: 'PACE Pro', width: 416, hardware: 'W332'},
  {id: 'pace-4-pro', label: 'PACE 4 Pro', width: 466, hardware: 'W337'},
  {id: 'pace-4', label: 'PACE 4', width: 390, hardware: 'W336'},
  {id: 'pace-3', label: 'PACE 3', width: 240, hardware: 'W331'},
  {id: 'nomad', label: 'NOMAD', width: 260, hardware: 'W942'},
  {id: 'vertix-2', label: 'VERTIX 2', width: 280, hardware: 'B19'},
  {id: 'vertix-2s', label: 'VERTIX 2S', width: 280, hardware: 'B19S'},
  {id: 'apex-4', label: 'APEX 4', width: 260, hardware: 'W541'},
];

export function normalizeTargetId(raw: unknown): string {
  const id = String(raw || '').trim();
  if (!id) return id;
  if (TARGETS.some(t => t.id === id)) return id;
  const upper = id.toUpperCase();
  const byHardware = TARGETS.find(t => t.hardware.toUpperCase() === upper);
  if (byHardware) return byHardware.id;
  const byLabel = TARGETS.find(t => t.label.toUpperCase() === upper || `COROS ${t.label}`.toUpperCase() === upper);
  if (byLabel) return byLabel.id;
  /* 390x390 这类分辨率也收敛到机型 id（官方包偶尔写分辨率）。 */
  const res = /^(\d{2,4})x(\d{2,4})$/i.exec(id);
  if (res) {
    const w = Number(res[1]);
    const bySize = TARGETS.find(t => t.width === w);
    if (bySize) return bySize.id;
  }
  return id;
}
