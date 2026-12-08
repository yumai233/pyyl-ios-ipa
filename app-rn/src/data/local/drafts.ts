import {kv} from './kv';
import type {Draft} from '../../domain/types';

const KEY = 'drafts';

export async function readDrafts(): Promise<Draft[]> {
  const list = await kv.get<Draft[]>(KEY);
  return Array.isArray(list) ? list : [];
}

export async function saveDraft(draft: Draft): Promise<Draft[]> {
  const list = await readDrafts();
  const next = [draft, ...list.filter(d => d.id !== draft.id)].sort(
    (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
  );
  await kv.set(KEY, next);
  return next;
}

export async function deleteDraft(id: string): Promise<Draft[]> {
  const list = await readDrafts();
  const next = list.filter(d => d.id !== id);
  await kv.set(KEY, next);
  return next;
}

export async function renameDraft(id: string, name: string): Promise<Draft[]> {
  const list = await readDrafts();
  const next = list.map(d =>
    d.id === id ? {...d, name, updatedAt: new Date().toISOString(), design: {...d.design, name}} : d,
  );
  await kv.set(KEY, next);
  return next;
}

export async function getDraft(id: string): Promise<Draft | null> {
  return (await readDrafts()).find(d => d.id === id) ?? null;
}
