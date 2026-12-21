/**
 * exitInfo.ts —— 读 Android 系统记录的「上次进程是怎么没的」（FX-2237bd）
 *
 * 站长 2026-12-13：「编辑器一进去就闪退，日志里什么都没有」。
 * 原生崩溃（abort / 被系统杀）走不到 `ErrorUtils`，面包屑也只能停在最后一步。
 * Android 11+ 有 `ApplicationExitInfo`：能读到退出原因（CRASH_NATIVE / LOW_MEMORY / ANR …）
 * 和 tombstone 文本 —— 这一次崩完，下一次打开诊断页就能看到。
 *
 * 只读本应用自己的记录，不联网；拿不到就返回空数组（绝不影响页面）。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import {NativeModules, Platform} from 'react-native';
import RNFS from 'react-native-fs';
import {formatBeijingClock} from '../../app/beijingTime';

export type ExitInfo = {
  /** 毫秒时间戳。 */
  at: number;
  /** 距今多少秒。 */
  agoSec: number;
  reason: number;
  /** CRASH / CRASH_NATIVE / ANR / LOW_MEMORY / SIGNALED … */
  reasonText: string;
  description: string;
  rssKb: number;
  /** 系统给的 tombstone / 堆栈文本（可能为空）。 */
  trace: string;
};

type Bridge = {list?: () => Promise<ExitInfo[]>};

const EXIT_CLEARED_KEY = 'diag:exit:clearedAt';

export async function readExitInfo(): Promise<ExitInfo[]> {
  if (Platform.OS !== 'android') return [];
  const bridge = (NativeModules as Record<string, Bridge | undefined>).PyylExitInfo;
  if (!bridge?.list) return [];
  try {
    const rows = await bridge.list();
    const list = Array.isArray(rows) ? rows : [];
    /* FX-2678：系统退出记录本身不能删，清空时记下截止时间，早于它的不再展示。 */
    const cutoff = Number(await AsyncStorage.getItem(EXIT_CLEARED_KEY).catch(() => '0')) || 0;
    return cutoff > 0 ? list.filter(row => Number(row?.at) > cutoff) : list;
  } catch {
    return [];
  }
}

/** FX-2678（站长：清空要真的全部清空）：记住清空截止点，旧退出记录不再出现。 */
export async function clearExitInfo(): Promise<void> {
  let maxAt = 0;
  try {
    const bridge = (NativeModules as Record<string, Bridge | undefined>).PyylExitInfo;
    if (bridge?.list) {
      const rows = await bridge.list().catch(() => []);
      for (const row of Array.isArray(rows) ? rows : []) {
        const at = Number(row?.at) || 0;
        if (at > maxAt) maxAt = at;
      }
    }
  } catch {
    /* 读不到旧记录也至少按当前时间截止 */
  }
  const cutoff = Math.max(Date.now(), maxAt + 1);
  try {
    await AsyncStorage.setItem(EXIT_CLEARED_KEY, String(cutoff));
  } catch {
    /* 忽略 */
  }
}

/** 「12:03:44 · 3 分钟前 · CRASH_NATIVE」（时间固定北京时间）。 */
export function exitInfoTitle(row: ExitInfo): string {
  const hhmmss = formatBeijingClock(row.at);
  const ago =
    row.agoSec < 90
      ? `${Math.max(1, Math.round(row.agoSec))} 秒前`
      : row.agoSec < 5400
        ? `${Math.round(row.agoSec / 60)} 分钟前`
        : `${Math.round(row.agoSec / 3600)} 小时前`;
  return `${hhmmss} · ${ago} · ${row.reasonText || 'UNKNOWN'}`;
}

const JAVA_CRASH_FILE = `${RNFS.DocumentDirectoryPath}/pyyl-java-crash.txt`;

/** 原生（Java）层的崩溃堆栈 —— MainApplication 里的默认异常处理器写下来的。 */
export async function readJavaCrashFile(): Promise<string> {
  try {
    if (!(await RNFS.exists(JAVA_CRASH_FILE))) return '';
    const text = await RNFS.readFile(JAVA_CRASH_FILE, 'utf8');
    return text.slice(0, 20000);
  } catch {
    return '';
  }
}

export async function clearJavaCrashFile(): Promise<void> {
  try {
    if (await RNFS.exists(JAVA_CRASH_FILE)) await RNFS.unlink(JAVA_CRASH_FILE);
  } catch {
    /* 忽略 */
  }
}
