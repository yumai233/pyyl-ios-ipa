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
  /* FX-2237v：注册表里还有一批同分辨率机型（PACE 2 / APEX 4 42mm / KIPRUN…），
     它们不在 App 的 8 个编译目标里，但必须能收敛到同一个组，否则「机型全」只是看着全、一点就失败。 */
  const alias = TARGET_ALIASES[upper];
  if (alias) return alias;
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

/** 同分辨率 / 同硬件平台的别名 → 8 个编译目标之一（与网页 linkGroup 同口径）。 */
const TARGET_ALIASES: Record<string, string> = {
  W335: 'pace-4',            // PACE 4（与 W336 同产品）
  W542: 'pace-3',            // APEX 4 42mm（240）
  B18: 'pace-3',             // PACE 2（240）
  B20: 'apex-4',             // APEX 2 Pro（260，与 APEX 4 / NOMAD 同一编译组）
  B21: 'pace-3',             // APEX 2（240）
  W706: 'pace-4-pro',        // VERTIX 4（466 AMOLED，与 PACE 4 Pro 同一 664A BIN）
  'VERTIX 4': 'pace-4-pro',
  PACE2: 'pace-3',
  PACEM1: 'pace-3',          // PACE M1（240）
  W522: 'pace-3',            // APEX 2（240）
  B17: 'pace-3',             // APEX Pro（240）
  B15: 'pace-3',             // APEX 46mm（240）
  B16: 'pace-3',             // VERTIX（240）
  KIPRUN: 'pace-3',          // KIPRUN GPS 500（240）
  W521: 'apex-4',            // APEX 2 Pro（260）
  W521B: 'apex-4',
  W942B: 'nomad',            // NOMAD revision（260）
  W280: 'vertix-2',          // VERTIX 2 历史条目（280）
  'APEX 4 46MM': 'apex-4',
  'APEX 4 42MM': 'pace-3',
  'APEX 2 PRO': 'apex-4',
  'APEX 2': 'pace-3',
  'APEX PRO': 'pace-3',
  'APEX 46MM': 'pace-3',
  'APEX 42MM': 'pace-3',
  'PACE M1': 'pace-3',
  'PACE 2': 'pace-3',
  'VERTIX': 'pace-3',
  'KIPRUN GPS 500': 'pace-3',
};
