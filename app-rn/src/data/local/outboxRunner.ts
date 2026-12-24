/**
 * outboxRunner.ts — 待上传队列的真实执行器（2026-12-15）
 *
 * 以前 OfflineCenter 的「待上传」只是本地记录、失败重试只改 status —— 没有任何调用方入队，
 * 也没有任何代码真正重发。现在：
 *   · 发布失败时把 draftId / 编辑器类型 / 名称 / 作者 / 简介 / 机型 记进 outbox（只本机，不含 token）；
 *   · 打开离线中心 / 回到前台时自动重试 pending；「立即重试」按条目重跑；
 *   · 简易稿走 compileSimpleDesign，完整稿走 compileFullProject，再走 publishPackage 同一条上传口；
 *   · 成功即移除条目；失败如实写 reason，不伪造成功。
 *
 * 安装类失败不做自动重试（需要真机连接/槽位确认），会明确提示去设备页重新安装。
 */
import {getAccountToken} from '../../web/account/client';
import {publishPackage} from '../remote/binPublish';
import {compileSimpleDesign, compileFullProject} from '../../features/publish/compilePipeline';
import {getDraft} from './drafts';
import {loadStoredProject} from './proProject';
import {enqueueOutbox, readOutbox, removeOutboxItem, updateOutbox} from './outbox';
import {linkPublishedDraft} from './publishedLinks';
import type {OutboxItem} from '../../domain/types';
import {MARKET_UPLOAD_BLOCKED_MESSAGE} from '../../app/marketUploadGate';

export type PublishFailurePayload = {
  draftId: string;
  editorMode: 'wizard' | 'advanced';
  name: string;
  author: string;
  description: string;
  targetId: string;
  /** FX-2688：改稿重提失败入队时保留原投稿 key，重试走同一 key 覆盖。 */
  workKey?: string;
};

function coverDataUrlOf(value: unknown): string | undefined {
  const text = String(value || '');
  return /^data:image\/(png|jpe?g|webp);base64,/i.test(text) ? text : undefined;
}

/** 发布失败入队；同 draftId + 名称的未完成条目只更新，不重复堆。 */
export async function enqueuePublishFailure(payload: PublishFailurePayload, reason: string): Promise<OutboxItem[]> {
  if (!payload?.draftId) return readOutbox();
  const list = await readOutbox();
  const existing = list.find(item =>
    item.kind === 'publish'
    && item.status !== 'done'
    && String(item.payload?.draftId || '') === payload.draftId
    && String(item.payload?.name || '') === payload.name,
  );
  if (existing) {
    return updateOutbox(existing.id, {
      status: 'pending',
      reason,
      payload: {...existing.payload, ...payload},
    });
  }
  const now = new Date();
  const item: OutboxItem = {
    id: `outbox-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    kind: 'publish',
    label: payload.name || '未命名表盘',
    status: 'pending',
    reason,
    createdAt: now.toISOString(),
    attempts: 0,
    payload: {...payload},
  };
  return enqueueOutbox(item);
}

export async function retryOutboxItem(item: OutboxItem): Promise<{ok: boolean; message: string}> {
  if (item.kind !== 'publish') {
    return {ok: false, message: '安装记录需要在设备页重新连接手表后安装，不能后台重试。'};
  }
  /* 2026-12-24：早期版本禁止市场投稿，待上传队列也不得在后台偷偷上传。 */
  const MARKET_UPLOAD_ENABLED = false;
  if (!MARKET_UPLOAD_ENABLED) {
    return {ok: false, message: MARKET_UPLOAD_BLOCKED_MESSAGE};
  }
  const payload = item.payload as Partial<PublishFailurePayload> | undefined;
  const draftId = String(payload?.draftId || '');
  if (!draftId) return {ok: false, message: '这条队列缺少草稿 id，无法重试；请回编辑器重新发布。'};
  if (!(await getAccountToken())) return {ok: false, message: '请先登录引力号，再重试上传。'};
  const targetId = String(payload?.targetId || 'pace-4');
  try {
    let zip: Uint8Array | undefined;
    let coverDataUrl: string | undefined;
    if (payload?.editorMode === 'advanced') {
      const stored = await loadStoredProject(draftId);
      if (!stored) throw new Error('完整稿工程已经不在本机，请重新打开并保存一次。');
      const result = await compileFullProject(
        {name: stored.name, entries: stored.entries, design: stored.design, manifest: stored.manifest},
        targetId,
        undefined,
        {includeArchive: true},
      );
      zip = result.archiveZip;
      coverDataUrl = coverDataUrlOf((stored.design as Record<string, any>)?.coverUri);
    } else {
      const draft = await getDraft(draftId);
      if (!draft?.design) throw new Error('草稿已经不在本机，请重新打开并发布。');
      const result = await compileSimpleDesign({...draft.design, targetId}, targetId, undefined, {includeArchive: true});
      zip = result.archiveZip;
      coverDataUrl = coverDataUrlOf((draft.design as Record<string, any>)?.coverUri);
    }
    if (!zip?.length) throw new Error('这次重编没有生成 COROS 成品归档');
    const out = await publishPackage({
      name: String(payload?.name || item.label || '我的表盘'),
      authorName: String(payload?.author || ''),
      description: String(payload?.description || ''),
      targetId,
      archiveZip: zip,
      coverDataUrl,
      ...(String(payload?.workKey || '').trim() ? {workKey: String(payload?.workKey || '').trim()} : null),
    });
    const linkedKey = String(out.key || out.id || payload?.workKey || '').trim();
    if (linkedKey) {
      try {
        await linkPublishedDraft(linkedKey, draftId);
      } catch { /* 关联失败不影响上传结果 */ }
    }
    await removeOutboxItem(item.id);
    return {ok: true, message: out.message || '已重新上传，等待后台上架。'};
  } catch (error) {
    const message = String((error as Error)?.message || error);
    await updateOutbox(item.id, {
      status: 'failed',
      reason: message,
      attempts: (Number(item.attempts) || 0) + 1,
    });
    return {ok: false, message};
  }
}

/** 只自动跑 pending（用户点过重试的 failed 由界面显式触发，避免每次进页面反复重试同一个错误）。 */
export async function retryPendingOutbox(): Promise<{ok: number; failed: number}> {
  const list = await readOutbox();
  const pending = list.filter(item => item.status === 'pending');
  let ok = 0;
  let failed = 0;
  for (const item of pending) {
    const result = await retryOutboxItem(item);
    if (result.ok) ok += 1;
    else failed += 1;
  }
  return {ok, failed};
}
