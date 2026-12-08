import {kv} from './kv';

const KEY = 'favorites';

export async function readFavorites(): Promise<string[]> {
  return (await kv.get<string[]>(KEY)) ?? [];
}

export async function toggleFavorite(id: string): Promise<string[]> {
  const list = await readFavorites();
  const next = list.includes(id) ? list.filter(x => x !== id) : [id, ...list];
  await kv.set(KEY, next);
  return next;
}

export async function isFavorite(id: string): Promise<boolean> {
  return (await readFavorites()).includes(id);
}
