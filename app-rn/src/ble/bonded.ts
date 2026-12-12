/**
 * FX-2226：系统已配对设备（bonded）。手表被高驰 App 连着时不再广播，
 * 只靠 BLE 扫描看不到它；这里把系统配对表补进扫描结果，用户就能选到并直连。
 */
import {NativeModules} from 'react-native';

export type BondedDevice = {id: string; name: string; connected?: boolean};

const COROS_NAME = /PACE|APEX|NOMAD|VERTIX|DURA|COROS/i;

export function isCorosLike(name: string): boolean {
  return COROS_NAME.test(String(name || ''));
}

export async function listBondedDevices(): Promise<BondedDevice[]> {
  try {
    const mod = (NativeModules as Record<string, any>).BondedBle;
    if (!mod || typeof mod.list !== 'function') return [];
    const rows = await mod.list();
    return (Array.isArray(rows) ? rows : [])
      .map((r: any) => ({id: String(r?.id || ''), name: String(r?.name || ''), connected: r?.connected === true}))
      /* Android 给 MAC（AA:BB:…），iOS 给 CBPeripheral.identifier 的 UUID —— 两种都要收 */
      .filter(d => /^[0-9A-F:]{17}$/i.test(d.id) || /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i.test(d.id));
  } catch {
    return [];
  }
}
