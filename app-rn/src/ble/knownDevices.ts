/**
 * knownDevices.ts —— 记住连接过的手表（FX-2166 / FX-2321 对齐 CorosLink watchIdentity）。
 *
 * 站长 2026-12-11：「设备页要记住用户连接过的蓝牙设备，不要每次退出都要重新连；
 * 而且手表本来就连着手机蓝牙时，扫描根本扫不到 —— 得能直接连回记住的那只」。
 *
 * 存的是 BLE 标识 + 名字 + 序列号 + 机型号（不含任何账号/密钥），最多 8 条，按最近连接排序。
 * 最近连接的那只（known[0]）就是 Link 口径的「记住的手表」：
 *   · 同名/蓝牙地址轮换时用序列号确认是不是同一只（对齐 Link pinnedId + pinnedSerial）；
 *   · 直接 `bleSession.connect(id, name)` 不需要先扫描（Android/iOS 都能按标识重连）。
 */
import {kv} from '../data/local/kv';
import {normalizeIdentity, normalizeModelNumber, normalizeSerial} from './watchIdentity';

export type KnownDevice = {
  id: string;
  name: string;
  lastAt: number;
  /** Device Information 0x2A25 读到的序列号（用于确认「还是上次那只表」）。 */
  serialNumber?: string;
  /** Device Information 0x2A24 机型号（只用于展示/排查）。 */
  modelNumber?: string;
};

const KEY = 'ble:knownDevices';
const MAX = 8;

function clean(list: unknown): KnownDevice[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((x): x is KnownDevice => Boolean(x) && typeof (x as KnownDevice).id === 'string' && (x as KnownDevice).id.length > 0)
    .map(x => {
      const serialNumber = normalizeSerial(x.serialNumber);
      const modelNumber = normalizeModelNumber(x.modelNumber);
      return {
        id: String(x.id),
        name: String(x.name || ''),
        lastAt: Number(x.lastAt) || 0,
        ...(serialNumber ? {serialNumber} : null),
        ...(modelNumber ? {modelNumber} : null),
      };
    })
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

/**
 * 记住一只连接成功的手表。
 * 同一蓝牙 ID 或同一个序列号（地址轮换后 ID 变了）只保留最新的一条，不产生重复。
 */
export async function rememberDevice(
  id: string,
  name: string,
  identity?: {serialNumber?: string; modelNumber?: string},
): Promise<KnownDevice[]> {
  const key = String(id || '').trim();
  if (!key) return listKnownDevices();
  const normalizeId = normalizeIdentity(key) || key;
  const serialNumber = normalizeSerial(identity?.serialNumber);
  const modelNumber = normalizeModelNumber(identity?.modelNumber);
  const prev = await listKnownDevices();
  const entry: KnownDevice = {
    id: key,
    name: String(name || ''),
    lastAt: Date.now(),
    ...(serialNumber ? {serialNumber} : null),
    ...(modelNumber ? {modelNumber} : null),
  };
  const next = clean([
    entry,
    ...prev.filter(d => {
      if (normalizeIdentity(d.id) === normalizeId) return false;
      if (serialNumber && normalizeSerial(d.serialNumber) === serialNumber) return false;
      return true;
    }),
  ]);
  try {
    await kv.set(KEY, next);
  } catch {
    /* 写失败不影响连接 */
  }
  return next;
}

export async function forgetDevice(id: string, serial?: string): Promise<KnownDevice[]> {
  const prev = await listKnownDevices();
  const rawId = String(id || '');
  const normId = normalizeIdentity(rawId);
  const normSerial = normalizeSerial(serial || '');
  const next = prev.filter(d => {
    const sameId = normId ? normalizeIdentity(d.id) === normId : d.id === rawId;
    const sameSerial = Boolean(normSerial) && normalizeSerial(d.serialNumber) === normSerial;
    return !sameId && !sameSerial;
  });
  try {
    await kv.set(KEY, next);
  } catch {}
  return next;
}
