/**
 * FX-2226/2233：系统里「已经连着的设备」。
 *  - iOS：CoreBluetooth retrieveConnectedPeripheralsWithServices + retrievePeripheralsWithIdentifiers
 *  - Android：BluetoothAdapter.getBondedDevices
 * 手表被系统 / 高驰 App 连着时不再广播，扫描看不到，只能走这里。
 */
import {NativeModules} from 'react-native';
import {listKnownDevices} from './knownDevices';

export type BondedDevice = {id: string; name: string; connected?: boolean};

/* 与扫描侧（ble/scanMatch.ts）同一口径：COROS 要么独立成词，要么型号打头。
   以前是 `/PACE|APEX|.../` 裸包含 —— 一串随机蓝牙名里只要碰巧有 DURA/PACE 也会被当成高驰。 */
const COROS_NAME = /(^|[\s_-])coros([\s_-]|$)/i;
const COROS_MODEL = /^(pace|apex|vertix|nomad|dura)\b/i;
const MAC = /^[0-9A-F:]{17}$/i;
const UUID = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i;

export function isCorosLike(name: string): boolean {
  const text = String(name || '').trim();
  return Boolean(text) && (COROS_NAME.test(text) || COROS_MODEL.test(text));
}

export async function listBondedDevices(): Promise<BondedDevice[]> {
  try {
    const mod = (NativeModules as Record<string, any>).BondedBle;
    if (!mod) return [];
    const knownList = await listKnownDevices().catch(() => [] as Array<{id: string}>);
    const known = (knownList || []).map(d => String(d?.id || '')).filter(Boolean);
    const rows =
      typeof mod.listWithIds === 'function' ? await mod.listWithIds(known) : await mod.list();
    return (Array.isArray(rows) ? rows : [])
      .map((r: any) => ({
        id: String(r?.id || ''),
        name: String(r?.name || ''),
        connected: r?.connected === true,
      }))
      .filter(d => MAC.test(d.id) || UUID.test(d.id));
  } catch {
    return [];
  }
}

/**
 * FX-2712：Android 上尽力尝试解除系统配对（BluetoothDevice.removeBond 是隐藏 API，原生侧用反射）。
 * 失败/没有模块（iOS 没有公开解绑 API）都安静返回 false，绝不阻止本地遗忘。
 */
export async function unpairBondedDevice(id: string): Promise<boolean> {
  try {
    const mod = (NativeModules as Record<string, any>).BondedBle;
    if (!mod || typeof mod.removeBond !== 'function') return false;
    const ok = await mod.removeBond(String(id || ''));
    return ok === true;
  } catch {
    return false;
  }
}
