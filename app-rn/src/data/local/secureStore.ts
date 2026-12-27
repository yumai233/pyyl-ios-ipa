/**
 * secureStore.ts — FX-SECURITY-P0 账号令牌安全存储适配层。
 *
 * 正式 App 使用原生模块 PyylSecureStore：
 *   · Android：Android Keystore 内不可导出的 AES-GCM 密钥加密后存 SharedPreferences；
 *   · iOS：Keychain（AfterFirstUnlockThisDeviceOnly）。
 * 只有原生模块不存在的测试/旧壳环境才退化到 AsyncStorage，方便 Jest 与兼容测试。
 * 原生模块存在但调用失败时绝不把明文令牌写回 AsyncStorage。
 */
import {NativeModules} from 'react-native';
import {kv} from './kv';

type NativeSecureStore = {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<boolean>;
  removeItem: (key: string) => Promise<boolean>;
};

function nativeStore(): NativeSecureStore | null {
  const mod = (NativeModules as Record<string, unknown> | undefined)?.PyylSecureStore as
    | Partial<NativeSecureStore>
    | undefined;
  if (!mod) return null;
  if (typeof mod.getItem !== 'function' || typeof mod.setItem !== 'function' || typeof mod.removeItem !== 'function') {
    return null;
  }
  return mod as NativeSecureStore;
}

export function hasSecureStore(): boolean {
  return nativeStore() !== null;
}

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export async function secureGet(key: string): Promise<string> {
  const mod = nativeStore();
  if (!mod) return (await kv.get<string>(key)) || '';
  /* FX-2791：Keystore/Keychain 偶发读取失败时重试，不能一次失败就把登录判成「没有」。 */
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const value = await mod.getItem(key);
      if (typeof value === 'string') return value;
      if (value === null || value === undefined) return '';
    } catch {
      /* 偶发失败：退避再读 */
    }
    if (attempt < 2) await wait(120 * (attempt + 1));
  }
  return '';
}

export async function secureSet(key: string, value: string): Promise<void> {
  const mod = nativeStore();
  if (!mod) {
    /* 测试/旧壳环境：同样做读回校验，写失败不能假装成功。 */
    const expected = JSON.stringify(value);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await kv.set(key, value);
      if ((await kv.raw(key)) === expected) return;
      if (attempt < 2) await wait(120 * (attempt + 1));
    }
    throw new Error('安全存储写入失败');
  }
  /* FX-2791：原生写入成功后再读回核对一次；失败重试，绝不「返回成功但重启就没了」。 */
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const ok = await mod.setItem(key, value);
      if (ok !== false) {
        const back = await mod.getItem(key);
        if (back === value) return;
      }
      lastError = new Error('安全存储写入后读回不一致');
    } catch (e) {
      lastError = e;
    }
    if (attempt < 2) await wait(120 * (attempt + 1));
  }
  throw lastError instanceof Error ? lastError : new Error('安全存储写入失败');
}

export async function secureRemove(key: string): Promise<void> {
  const mod = nativeStore();
  if (!mod) {
    await kv.remove(key);
    return;
  }
  try {
    await mod.removeItem(key);
  } catch {
    /* 删除失败不阻断退出；下次登录会覆盖 */
  }
}