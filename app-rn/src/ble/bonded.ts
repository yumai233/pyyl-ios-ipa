/**
 * FX-2226/2233：系统里「已经连着的设备」。
 *  - iOS：CoreBluetooth retrieveConnectedPeripheralsWithServices + retrievePeripheralsWithIdentifiers
 *  - Android：BluetoothAdapter.getBondedDevices
 * 手表被系统 / 高驰 App 连着时不再广播，扫描看不到，只能走这里。
 */
import {NativeModules} from 'react-native';
import {listKnownDevices} from './knownDevices';

export type BondedDevice = {id: string; name: string; connected?: boolean};

const COROS_NAME = /PACE|APEX|NOMAD|VERTIX|DURA|COROS/i;
const MAC = /^[0-9A-F:]{17}$/i;
const UUID = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i;

export function isCorosLike(name: string): boolean {
  return COROS_NAME.test(String(name || ''));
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
