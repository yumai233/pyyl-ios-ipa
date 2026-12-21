/**
 * models.ts —— 从手表读到的设备名 / 型号串认出机型（唯一判据，不许猜）。
 * 与 src/watchfaces/watchfaceTargets.mjs 的 8 个目标逐字对齐。
 */
import {WATCH_TARGETS} from '../domain/fixtures';
import type {WatchTarget} from '../domain/types';

export type ResolvedWatch = {
  target: WatchTarget;
  source: 'model-number' | 'name';
  /** 编译后 BIN 的 ASCII 魔数（390 → 093A）。 */
  magic: string;
};

export function binMagicFor(target: WatchTarget): string {
  const screen = target.screen ?? target.width;
  return String(screen).split('').reverse().join('') + (target.mip ? 'R' : 'A');
}

/** 与 C-Link `REPORTED_MODELS` 同口径：PACE 4（W336）部分固件蓝牙型号报 R4。 */
const REPORTED_MODEL_ALIASES: Record<string, string> = {R4: 'pace-4'};
/** C-Link 已核对过 0xA7 setting 0 bit13 语义（手表 12/24 小时开关）的 5 个机型；其它机型不读不写 SYNC_TIME。 */
export const CLOCK_FORMAT_CHECKED_MODELS: readonly string[] = ['pace-4', 'pace-4-pro', 'pace-pro', 'apex-4', 'pace-3'];

export function watchSupportsClockFormat(modelId: string | null | undefined): boolean {
  return Boolean(modelId) && CLOCK_FORMAT_CHECKED_MODELS.includes(String(modelId));
}

function normalizeName(deviceName: string): string {
  return String(deviceName || '')
    .trim()
    .replace(/\s+[0-9A-F]{4,8}$/i, '')
    .toUpperCase();
}

/** 型号串里含硬件码（W332/B19S…），按最长码优先；否则用设备名精确匹配。 */
export function resolveWatchModel(deviceName: string, modelNumber: string): ResolvedWatch | null {
  const model = String(modelNumber || '').trim().toUpperCase();
  if (model) {
    const byCode = [...WATCH_TARGETS]
      .filter(t => t.hardware)
      .sort((a, b) => (b.hardware?.length ?? 0) - (a.hardware?.length ?? 0))
      .find(t => new RegExp(`(^|[^A-Z0-9])${t.hardware}([^A-Z0-9]|$)`).test(model));
    if (byCode) return {target: byCode, source: 'model-number', magic: binMagicFor(byCode)};
    const aliasId = Object.entries(REPORTED_MODEL_ALIASES)
      .find(([alias]) => new RegExp(`(^|[^A-Z0-9])${alias}([^A-Z0-9]|$)`).test(model))?.[1];
    const alias = aliasId ? WATCH_TARGETS.find(t => t.id === aliasId) : null;
    if (alias) return {target: alias, source: 'model-number', magic: binMagicFor(alias)};
  }

  const name = normalizeName(deviceName);
  if (!name) return null;
  const byExact = WATCH_TARGETS.find(t => `COROS ${t.label}`.toUpperCase() === name);
  if (byExact) return {target: byExact, source: 'name', magic: binMagicFor(byExact)};

  /* PACE 4 也常广播成 COROS R4（C-Link 同口径别名）：名字解析不到标签时再认。 */
  const reportedName = Object.entries(REPORTED_MODEL_ALIASES)
    .find(([alias]) => new RegExp(`^COROS ${alias}$`).test(name))?.[1];
  const byAlias = reportedName ? WATCH_TARGETS.find(t => t.id === reportedName) : null;
  if (byAlias) return {target: byAlias, source: 'name', magic: binMagicFor(byAlias)};

  // "COROS PACE 4" 这类可能带后缀；按标签最长优先匹配，要求完整词。
  const byLabel = [...WATCH_TARGETS]
    .sort((a, b) => b.label.length - a.label.length)
    .find(t => name.includes(t.label.toUpperCase()));
  if (byLabel) return {target: byLabel, source: 'name', magic: binMagicFor(byLabel)};

  return null;
}

export function targetById(id: string): WatchTarget | undefined {
  return WATCH_TARGETS.find(t => t.id === id);
}
