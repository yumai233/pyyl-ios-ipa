import {kv} from '../data/local/kv';

export type BatterySample = {at: number; level: number};

const KEY = 'battery:history';
const MAX_PER_DEVICE = 1500;
const MIN_GAP_MS = 60_000;

type Store = Record<string, BatterySample[]>;

async function readStore(): Promise<Store> {
  const raw = await kv.get<Store>(KEY);
  return raw && typeof raw === 'object' ? raw : {};
}

/** 记录一次电量（同一设备 60 秒内重复值只留一条）。 */
export async function recordBattery(deviceId: string, level: number | null): Promise<BatterySample[]> {
  if (!deviceId || level == null || !Number.isFinite(level)) return [];
  const store = await readStore();
  const list = Array.isArray(store[deviceId]) ? store[deviceId].slice() : [];
  const last = list[list.length - 1];
  const now = Date.now();
  if (!last || now - last.at >= MIN_GAP_MS || last.level !== level) {
    list.push({at: now, level: Math.max(0, Math.min(100, Math.round(level)))});
  }
  const trimmed = list.slice(-MAX_PER_DEVICE);
  store[deviceId] = trimmed;
  await kv.set(KEY, store);
  return trimmed;
}

export async function readBattery(deviceId: string): Promise<BatterySample[]> {
  if (!deviceId) return [];
  const store = await readStore();
  return Array.isArray(store[deviceId]) ? store[deviceId] : [];
}

export type BatterySummary = {
  current: number | null;
  dailyDrop: number | null;
  daysLeft: number | null;
  daysFull: number | null;
  lastChargeAt: number | null;
  lastSampleAt: number | null;
  sampleCount: number;
};

/** 用最近样本估算：每日消耗、约可用天数、上次充电。 */
export function summarizeBattery(list: BatterySample[]): BatterySummary {
  if (!list.length) {
    return {current: null, dailyDrop: null, daysLeft: null, daysFull: null, lastChargeAt: null, lastSampleAt: null, sampleCount: 0};
  }
  const sorted = list.slice().sort((a, b) => a.at - b.at);
  const last = sorted[sorted.length - 1];
  /* 每次明显上升 > 5% 视为一次充电。 */
  let lastChargeAt: number | null = null;
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i].level - sorted[i - 1].level > 5) lastChargeAt = sorted[i].at;
  }
  /* 取最近 7 天内的下降段估算每日消耗。 */
  const cutoff = last.at - 7 * 24 * 3600_000;
  const recent = sorted.filter((s) => s.at >= cutoff);
  let dropPerDay: number | null = null;
  if (recent.length >= 2) {
    let drop = 0;
    let span = 0;
    for (let i = 1; i < recent.length; i += 1) {
      const d = recent[i - 1].level - recent[i].level;
      if (d > 0) drop += d;
      span += recent[i].at - recent[i - 1].at;
    }
    if (span > 0 && drop > 0) dropPerDay = drop / (span / 86400_000);
  }
  return {
    current: last.level,
    dailyDrop: dropPerDay,
    daysLeft: dropPerDay && dropPerDay > 0 ? last.level / dropPerDay : null,
    daysFull: dropPerDay && dropPerDay > 0 ? 100 / dropPerDay : null,
    lastChargeAt,
    lastSampleAt: last.at,
    sampleCount: sorted.length,
  };
}
