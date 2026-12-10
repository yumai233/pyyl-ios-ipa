/**
 * knownDevices.ts —— 记住连接过的手表（FX-2166）。
 *
 * 站长 2026-12-11：「设备页要记住用户连接过的蓝牙设备，不要每次退出都要重新连；
 * 而且手表本来就连着手机蓝牙时，扫描根本扫不到 —— 得能直接连回记住的那只」。
 *
 * 存的是 BLE 标识 + 名字（不含任何账号/密钥），最多 8 条，按最近连接排序。
 * 直接 `bleSession.connect(id, name)` 不需要先扫描（Android/iOS 都能按标识重连已配对设备）。
 */
import {kv} from '../data/local/kv';

export type KnownDevice = {id: string; name: string; lastAt: number};

const KEY = 'ble:knownDevices';
const MAX = 8;

function clean(list: unknown): KnownDevice[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((x): x is KnownDevice => Boolean(x) && typeof (x as KnownDevice).id === 'string' && (x as KnownDevice).id.length > 0)
    .map(x => ({id: String(x.id), name: String(x.name || ''), lastAt: Number(x.lastAt) || 0}))
    .sort((a, b) => b.lastAt - a.lastAt)
    .slice(0, MAX);
}

export async function listKnownDevices(): Promise<KnownDevice[]> {
  try {
    return clean(await kv.get<unknown>(KEY));
  } catch {
    return [];
  }
}

export async function rememberDevice(id: string, name: string): Promise<KnownDevice[]> {
  const key = String(id || '').trim();
  if (!key) return listKnownDevices();
  const prev = await listKnownDevices();
  const next = clean([
    {id: key, name: String(name || ''), lastAt: Date.now()},
    ...prev.filter(d => d.id !== key),
  ]);
  try {
    await kv.set(KEY, next);
  } catch {
    /* 写失败不影响连接 */
  }
  return next;
}

export async function forgetDevice(id: string): Promise<KnownDevice[]> {
  const prev = await listKnownDevices();
  const next = prev.filter(d => d.id !== String(id || ''));
  try {
    await kv.set(KEY, next);
  } catch {}
  return next;
}
