import AsyncStorage from '@react-native-async-storage/async-storage';

const NS = 'pyyl:v1:';

/** AsyncStorage 封装：统一命名空间 + JSON 安全解析（坏数据当没有）。 */
export const kv = {
  async get<T>(key: string): Promise<T | null> {
    try {
      const raw = await AsyncStorage.getItem(NS + key);
      if (!raw) return null;
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  },
  /**
   * FX-2237bc：带体积上限的读。
   *
   * 安卓 AsyncStorage 单条记录几 MB 就会「Row too big」/读极慢；更糟的是 **Hermes 对几十 MB 的
   * JSON 做 `JSON.parse` 会直接 OOM abort（进程被杀、JS 层什么都抓不到）**——
   * 这正是「点编辑器闪一下就没了、诊断页空白」的原因。
   * 所以大键一律先看长度，超过上限就当没有（调用方给可读的提示），绝不把整串塞进 JSON.parse。
   */
  async getBounded<T>(key: string, maxChars: number): Promise<{value: T | null; tooBig: boolean; size: number}> {
    try {
      const raw = await AsyncStorage.getItem(NS + key);
      if (!raw) return {value: null, tooBig: false, size: 0};
      if (raw.length > maxChars) return {value: null, tooBig: true, size: raw.length};
      try {
        return {value: JSON.parse(raw) as T, tooBig: false, size: raw.length};
      } catch {
        return {value: null, tooBig: false, size: raw.length};
      }
    } catch {
      return {value: null, tooBig: false, size: 0};
    }
  },
  async raw(key: string): Promise<string | null> {
    try {
      return await AsyncStorage.getItem(NS + key);
    } catch {
      return null;
    }
  },
  async set(key: string, value: unknown): Promise<void> {
    try {
      await AsyncStorage.setItem(NS + key, JSON.stringify(value));
    } catch {
      // 存储失败不许炸主流程；调用方按「没存上」处理。
    }
  },
  /**
   * FX-2237bc：带体积上限的写。
   * 超过上限**根本不写**（宁可少存一份，也不往 AsyncStorage 里塞一条几十 MB 的行 ——
   * 那样下次读它就会把进程读崩）。返回是否写成功，调用方可以决定降级写法。
   */
  async setBounded(key: string, value: unknown, maxChars: number): Promise<boolean> {
    try {
      const raw = JSON.stringify(value);
      if (raw.length > maxChars) return false;
      await AsyncStorage.setItem(NS + key, raw);
      return true;
    } catch {
      return false;
    }
  },
  /**
   * FX-2661：不吞错的写/删。草稿索引（`drafts:index`）决定「打开过的表盘在不在创作中心」，
   * 以前索引走 `set()`——AsyncStorage 偶发写失败会被吞掉，saveDraft 照常返回成功，
   * 创作中心却看不到刚改编/导入的那份草稿。调用方按返回值重试/走文件兜底。
   */
  async setStrict(key: string, value: unknown): Promise<boolean> {
    try {
      await AsyncStorage.setItem(NS + key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  },
  async removeStrict(key: string): Promise<boolean> {
    try {
      await AsyncStorage.removeItem(NS + key);
      return true;
    } catch {
      return false;
    }
  },
  async remove(key: string): Promise<void> {
    try {
      await AsyncStorage.removeItem(NS + key);
    } catch {}
  },
  async keys(): Promise<string[]> {
    try {
      const all = await AsyncStorage.getAllKeys();
      return all.filter(k => k.startsWith(NS)).map(k => k.slice(NS.length));
    } catch {
      return [];
    }
  },
  async clearAll(): Promise<void> {
    try {
      const all = await AsyncStorage.getAllKeys();
      const mine = all.filter(k => k.startsWith(NS));
      if (mine.length) await AsyncStorage.multiRemove(mine);
    } catch {}
  },
};
