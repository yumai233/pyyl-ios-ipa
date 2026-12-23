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

export async function secureGet(key: string): Promise<string> {
  const mod = nativeStore();
  if (!mod) return (await kv.get<string>(key)) || '';
  try {
    const value = await mod.getItem(key);
    return typeof value === 'string' ? value : '';
  } catch {
    return '';
  }
}

export async function secureSet(key: string, value: string): Promise<void> {
  const mod = nativeStore();
  if (!mod) {
    await kv.set(key, value);
    return;
  }
  const ok = await mod.setItem(key, value);
  if (ok === false) throw new Error('安全存储写入失败');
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