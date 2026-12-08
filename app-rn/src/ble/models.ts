/**
 * models.ts —— 从手表读到的设备名 / 型号串认出机型（唯一判据，不许猜）。
 * 与 src/watchfaces/bincompiler/watchfaceTargets.mjs 的 8 个目标逐字对齐。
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
  }

  const name = normalizeName(deviceName);
  if (!name) return null;
  const byExact = WATCH_TARGETS.find(t => `COROS ${t.label}`.toUpperCase() === name);
  if (byExact) return {target: byExact, source: 'name', magic: binMagicFor(byExact)};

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
