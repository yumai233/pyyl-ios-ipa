/**
 * deviceModelSelection.ts — FX-2688 手动选机模配色（按基础代号保存本机选择）。
 *
 * 蓝牙 0x2A24 / 广播名只报硬件代号，不带颜色；官方机模里同型号有多套颜色/外观变体。
 * 这里保存「基础代号 → 变体代号」，所有 WatchModel 读取同一份选择；选择持久化在本机 kv。
 *
 * 2026-12-24 站长：机模固定用智能检测结果，不再允许用户手动切换（检测不准也固定）。
 * 暂时关闭本模块的读写：旧版本存过的本机选择也一律忽略，界面不再出现配色切换器。
 */
import {useEffect, useSyncExternalStore} from 'react';
import {kv} from '../data/local/kv';
import {baseDeviceModelCode, normalizeDeviceModelCode} from '../assets/deviceModels';

/** 手动切换机模开关：站长明确要求暂时关闭；以后要恢复时改回 true。 */
const VARIANT_SWITCH_ENABLED = false;

const KEY = 'device-model:variants';
let state: Record<string, string> = {};
let hydrated = false;
let hydrating: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of [...listeners]) {
    try { fn(); } catch { /* 单个订阅者失败不影响其它 */ }
  }
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

async function hydrate(): Promise<void> {
  if (hydrated) return;
  if (hydrating) return hydrating;
  hydrating = kv.get<Record<string, string>>(KEY)
    .then(stored => {
      if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
        const next: Record<string, string> = {...state};
        for (const [rawFamily, rawVariant] of Object.entries(stored)) {
          const family = baseDeviceModelCode(rawFamily);
          const variant = normalizeDeviceModelCode(rawVariant);
          if (family && variant) next[family] = variant;
        }
        state = next;
        emit();
      }
    })
    .catch(() => {})
    .finally(() => {
      hydrated = true;
      hydrating = null;
    });
  return hydrating;
}

export function getSelectedDeviceModelVariant(familyCode: string | null | undefined): string {
  if (!VARIANT_SWITCH_ENABLED) return '';
  void hydrate();
  const family = baseDeviceModelCode(familyCode);
  return family ? (state[family] || '') : '';
}

export function setSelectedDeviceModelVariant(familyCode: string | null | undefined, variantCode: string | null | undefined): void {
  if (!VARIANT_SWITCH_ENABLED) return;
  const family = baseDeviceModelCode(familyCode);
  if (!family) return;
  const variant = normalizeDeviceModelCode(variantCode);
  if (variant === family) delete state[family];
  else if (variant) state[family] = variant;
  else delete state[family];
  state = {...state};
  emit();
  void kv.set(KEY, state).catch(() => {});
}

export function useDeviceModelVariant(familyCode: string | null | undefined): string {
  const family = baseDeviceModelCode(familyCode);
  useEffect(() => { if (VARIANT_SWITCH_ENABLED) void hydrate(); }, []);
  return useSyncExternalStore(
    subscribe,
    () => (VARIANT_SWITCH_ENABLED && family ? (state[family] || '') : ''),
    () => (VARIANT_SWITCH_ENABLED && family ? (state[family] || '') : ''),
  );
}
