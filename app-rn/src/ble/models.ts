/**
 * models.ts —— 从手表读到的设备名 / 型号串认出机型（唯一判据，不许猜）。
 * 与 src/watchfaces/watchfaceTargets.mjs 的 8 个目标逐字对齐。
 */
import {WATCH_TARGETS} from '../domain/fixtures';
import {normalizeTargetId} from '../engine/targetId';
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
  /** 2026-12-26（站长反馈「连上了却提示无法识别这只手表的型号」）：
   *  以前只认 App 自己的 8 个硬件码，C-LINK 已支持但不在表里的型号（W335 / W542 / B20 / B21 / W706…）
   *  会直接返回 null，于是连接、读槽位都正常，一到写 BIN 就报无法识别。
   *  现在复用 targetId.ts 的硬件码/机型别名表（与网页端/编译端同口径）兜底收敛到同一编译组。 */
  const byAliasToken = (raw: string): WatchTarget | null => {
    const tokens = raw.split(/[^A-Z0-9]+/).filter(Boolean).sort((a, b) => b.length - a.length);
    for (const token of tokens) {
      const normalized = normalizeTargetId(token);
      const hit = WATCH_TARGETS.find(t => t.id === normalized);
      if (hit) return hit;
    }
    return null;
  };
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
    const byToken = byAliasToken(model);
    if (byToken) return {target: byToken, source: 'model-number', magic: binMagicFor(byToken)};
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

  /* 2026-12-26：设备名是别名机型（COROS VERTIX 4 / COROS APEX 2 Pro / COROS PACE 2…）时，
     同样按 targetId.ts 的标签/别名表收敛到同一编译组。 */
  const nameForAlias = name.replace(/^COROS\s+/, '');
  for (const candidate of [name, nameForAlias]) {
    if (!candidate) continue;
    const normalized = normalizeTargetId(candidate);
    const hit = WATCH_TARGETS.find(t => t.id === normalized);
    if (hit) return {target: hit, source: 'name', magic: binMagicFor(hit)};
  }

  return null;
}

export function targetById(id: string): WatchTarget | undefined {
  return WATCH_TARGETS.find(t => t.id === id);
}
