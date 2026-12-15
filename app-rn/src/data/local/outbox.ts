import {kv} from './kv';
import type {InstalledRecord, OutboxItem} from '../../domain/types';

const OUTBOX = 'outbox';
const INSTALLED = 'installed';

export async function readOutbox(): Promise<OutboxItem[]> {
  return (await kv.get<OutboxItem[]>(OUTBOX)) ?? [];
}

export async function enqueueOutbox(item: OutboxItem): Promise<OutboxItem[]> {
  const list = await readOutbox();
  const next = [item, ...list].slice(0, 50);
  await kv.set(OUTBOX, next);
  return next;
}

export async function updateOutbox(id: string, patch: Partial<OutboxItem>): Promise<OutboxItem[]> {
  const list = await readOutbox();
  const next = list.map(item => (item.id === id ? {...item, ...patch, updatedAt: new Date().toISOString()} : item));
  await kv.set(OUTBOX, next);
  return next;
}

export async function removeOutboxItem(id: string): Promise<OutboxItem[]> {
  const list = await readOutbox();
  const next = list.filter(item => item.id !== id);
  await kv.set(OUTBOX, next);
  return next;
}

export async function readInstalled(): Promise<InstalledRecord[]> {
  return (await kv.get<InstalledRecord[]>(INSTALLED)) ?? [];
}

export async function recordInstalled(record: InstalledRecord): Promise<InstalledRecord[]> {
  const list = await readInstalled();
  const next = [record, ...list.filter(r => r.designId !== record.designId)].slice(0, 100);
  await kv.set(INSTALLED, next);
  return next;
}

export async function clearOutbox(): Promise<void> {
  await kv.remove(OUTBOX);
}
