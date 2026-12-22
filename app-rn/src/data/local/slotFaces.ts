/**
 * slotFaces.ts —— 「这个槽位装的是哪张表盘」的本地记录（FX-2199）。
 *
 * 站长 2026-12-12：
 *   「我安装到某个槽位，以后在设备页 / 安装页的槽位上就能看到之前安装的封面和名字；
 *    朋友那个软件能做到，你为什么没做？」
 *
 * 手表只能读回 faceId（槽位里那个数字），读不出封面；所以**我们装的时候自己记**：
 *   · 记录：`kv['watch:slotFaces']` → { [deviceId]: SlotFace[] }；
 *   · 封面：写到 `Documents/slot-covers/<deviceId>-<slot>.png`（不进 AsyncStorage，避免大字符串）。
 * 读不到（例如用户在手表上换了表盘、或换了另一只表）⇒ 调用方回退成通用手表图标。
 */
import RNFS from 'react-native-fs';
import {kv} from './kv';
import {decodeBase64} from './base64';

export type SlotFace = {
  slot: number;
  /* 装的时候手表回的那个 faceId：槽位里的数字变了就说明用户换过表盘，我们的封面不再可信。 */
  faceId: number;
  designId: string;
  name: string;
  coverPath: string;
  installedAt: string;
};

const KEY = 'watch:slotFaces';
const DIR = `${RNFS.DocumentDirectoryPath}/slot-covers`;

const safe = (text: string) => String(text || '').replace(/[^a-zA-Z0-9._-]/g, '_');

/** FX-2632：每次覆盖安装换一个新文件名（含安装时间+随机位），旧封面文件删掉。
    RN `Image` 按 URI 缓存位图 —— 以前反复写同一个 `<deviceId>-<slot>.png`，覆盖安装后
    URI 没变，槽位永远显示上一次的旧封面（站长实测：槽位 6 一直是旧表盘封面）。 */
export function slotCoverName(deviceId: string, slot: number, stamp: string | number = Date.now()): string {
  return `${safe(deviceId)}-${slot}-${String(stamp).replace(/[^a-zA-Z0-9_-]/g, '')}.png`;
}

function coverPathFor(deviceId: string, slot: number, stamp?: string | number): string {
  const tail = stamp === undefined
    ? `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    : stamp;
  return `${DIR}/${slotCoverName(deviceId, slot, tail)}`;
}

async function readAll(): Promise<Record<string, SlotFace[]>> {
  const raw = await kv.get<Record<string, SlotFace[]>>(KEY);
  return raw && typeof raw === 'object' ? raw : {};
}

/** 某只手表各槽位我们装过的表盘（按槽位索引）。 */
export async function listSlotFaces(deviceId: string): Promise<Record<number, SlotFace>> {
  if (!deviceId) return {};
  const all = await readAll();
  const list = Array.isArray(all[deviceId]) ? all[deviceId] : [];
  const out: Record<number, SlotFace> = {};
  for (const item of list) {
    if (!item || !Number.isFinite(item.slot)) continue;
    out[Number(item.slot)] = item;
  }
  return out;
}

async function writeCover(deviceId: string, slot: number, coverUrl?: string): Promise<string> {
  const text = String(coverUrl || '');
  if (!text) return '';
  await RNFS.mkdir(DIR).catch(() => {});
  const path = coverPathFor(deviceId, slot);
  try {
    if (text.startsWith('data:')) {
      const b64 = text.slice(text.indexOf(',') + 1);
      if (!b64) return '';
      decodeBase64(b64); // 校验一下，坏数据直接放弃
      await RNFS.writeFile(path, b64, 'base64');
      return path;
    }
    if (/^https?:\/\//i.test(text)) {
      const tmp = `${path}.tmp`;
      const res = await RNFS.downloadFile({fromUrl: text, toFile: tmp}).promise;
      if (res.statusCode !== 200) {
        await RNFS.unlink(tmp).catch(() => {});
        return '';
      }
      await RNFS.moveFile(tmp, path);
      return path;
    }
    if (text.startsWith('file://') || text.startsWith('/')) {
      const from = text.replace(/^file:\/\//, '');
      if (!(await RNFS.exists(from))) return '';
      await RNFS.copyFile(from, path);
      return path;
    }
  } catch {
    return '';
  }
  return '';
}

/** 装完一个槽位后记下来：谁（designId/名字）+ 封面图 + 时间。 */
export async function rememberSlotFace(
  deviceId: string,
  slot: number,
  face: {designId: string; name?: string; coverUrl?: string; faceId?: number},
): Promise<SlotFace | null> {
  if (!deviceId || !Number.isFinite(slot)) return null;
  const all = await readAll();
  const previous = (Array.isArray(all[deviceId]) ? all[deviceId] : []).find(item => Number(item?.slot) === slot);
  const coverPath = await writeCover(deviceId, slot, face.coverUrl);
  const entry: SlotFace = {
    slot,
    faceId: Number(face.faceId) || 0,
    designId: String(face.designId || ''),
    name: String(face.name || '').slice(0, 40),
    coverPath,
    installedAt: new Date().toISOString(),
  };
  const list = Array.isArray(all[deviceId]) ? all[deviceId].filter(item => Number(item?.slot) !== slot) : [];
  all[deviceId] = [entry, ...list].slice(0, 10);
  await kv.set(KEY, all);
  /* 新封面已落盘后再删旧文件：避免写失败时把唯一一张可用封面删掉。 */
  if (previous?.coverPath && previous.coverPath !== coverPath) {
    await RNFS.unlink(previous.coverPath).catch(() => {});
  }
  return entry;
}

/** FX-2712：断开/忘记这只表时彻底清掉槽位缓存（含同身份不同大小写/冒号的 key 与封面文件）。 */
export async function forgetDeviceSlotFaces(deviceIds: string | string[]): Promise<void> {
  const ids = (Array.isArray(deviceIds) ? deviceIds : [deviceIds])
    .map(id => String(id || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase())
    .filter(Boolean);
  if (!ids.length) return;
  const all = await readAll();
  let changed = false;
  for (const key of Object.keys(all)) {
    const norm = key.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    if (!ids.includes(norm)) continue;
    const list = Array.isArray(all[key]) ? all[key] : [];
    for (const item of list) {
      if (item?.coverPath) await RNFS.unlink(item.coverPath).catch(() => {});
    }
    delete all[key];
    changed = true;
  }
  if (changed) await kv.set(KEY, all);
}
