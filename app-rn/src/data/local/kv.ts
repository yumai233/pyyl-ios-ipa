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
  async set(key: string, value: unknown): Promise<void> {
    try {
      await AsyncStorage.setItem(NS + key, JSON.stringify(value));
    } catch {
      // 存储失败不许炸主流程；调用方按「没存上」处理。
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
