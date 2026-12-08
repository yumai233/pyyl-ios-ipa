import {kv} from './kv';

type Envelope<T> = {at: number; value: T};

export async function readCache<T>(key: string, ttlMs: number): Promise<T | null> {
  const env = await kv.get<Envelope<T>>(`cache:${key}`);
  if (!env || typeof env.at !== 'number') return null;
  if (Date.now() - env.at > ttlMs) return null;
  return env.value;
}

/** 不管 ttl：断网兜底要能读到任何旧数据。 */
export async function readCacheAny<T>(key: string): Promise<{value: T; at: number} | null> {
  const env = await kv.get<Envelope<T>>(`cache:${key}`);
  if (!env) return null;
  return {value: env.value, at: env.at};
}

export async function writeCache<T>(key: string, value: T): Promise<void> {
  await kv.set(`cache:${key}`, {at: Date.now(), value} satisfies Envelope<T>);
}

export async function clearCache(): Promise<void> {
  const keys = await kv.keys();
  const cacheKeys = keys.filter(k => k.startsWith('cache:'));
  await Promise.all(cacheKeys.map(k => kv.remove(k)));
}
