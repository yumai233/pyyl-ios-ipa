/**
 * breadcrumb.ts —— 「走到哪一步」留痕（FX-2237ay）
 *
 * 站长 2026-12-13：「点编辑器马上闪退，安卓也抓不到原因」。
 * 崩溃日志只能记 JS 异常；如果是原生崩溃（或崩得太快），日志是空的 ——
 * 那就至少要能回答「崩溃前走到了哪一步」。
 *
 * 做法：关键节点写一行（AsyncStorage + 本机文件），下次启动在「诊断日志」里按时间看到。
 * 只写本机、不联网；写失败一律吞掉。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import RNFS from 'react-native-fs';
import {formatBeijingTime, normalizeBeijingCrumbLine} from './beijingTime';

const KEY = 'diag:crumbs';
const MAX = 40;
const FILE = `${RNFS.DocumentDirectoryPath}/pyyl-crumbs.log`;

let buffer: string[] = [];

function line(label: string): string {
  /* FX-2676：面包屑时间统一写北京时间（不再写 UTC 的 toISOString Z）。 */
  return `${formatBeijingTime(new Date(), {millis: true})} ${label}`.slice(0, 200);
}

/** 记一步（同步进内存，异步落盘；崩了也不影响主流程）。 */
export function mark(label: string): void {
  const text = line(label);
  buffer.push(text);
  if (buffer.length > MAX) buffer = buffer.slice(-MAX);
  void (async () => {
    try {
      await AsyncStorage.setItem(KEY, JSON.stringify(buffer));
    } catch {
      /* 忽略 */
    }
    try {
      await RNFS.appendFile(FILE, `${text}\n`, 'utf8');
    } catch {
      /* 忽略（文件写不了就只留内存） */
    }
  })();
}

/** 读回最近的面包屑（诊断页用）。 */
export async function readCrumbs(): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const saved = raw ? (JSON.parse(raw) as string[]) : [];
    const list = (Array.isArray(saved) ? saved : []).map(normalizeBeijingCrumbLine);
    /* 内存里的更新（同一次启动内崩溃前没落盘的也算）。 */
    const merged = [...list];
    for (const item of buffer) if (!merged.includes(item)) merged.push(item);
    return merged.slice(-MAX);
  } catch {
    return buffer.map(normalizeBeijingCrumbLine).slice(-MAX);
  }
}

export async function clearCrumbs(): Promise<void> {
  buffer = [];
  try {
    await AsyncStorage.removeItem(KEY);
  } catch {
    /* 忽略 */
  }
  try {
    await RNFS.unlink(FILE);
  } catch {
    /* 忽略 */
  }
}
