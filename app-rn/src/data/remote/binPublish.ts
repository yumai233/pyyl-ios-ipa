/**
 * binPublish.ts —— App 端「BIN 直传上架」。
 *
 * 服务端 `/api/editor/publish-bin` 只收 BIN（+ 名称/作者/简介/机型/可选封面），
 * 落待审收件箱，并用恢复链把 BIN 转回可编辑 ZIP，供后续按其它机型重编。
 * 走 `accountCall` 以带上网页账号的 HttpOnly Cookie。
 */
import {encodeBase64} from '../local/base64';
import {accountCall} from '../../web/account/client';

export type PublishBinInput = {
  name: string;
  authorName: string;
  description: string;
  targetId: string;
  bytes?: Uint8Array;
  /** 多机型成品 BIN（新后台主路径）。 */
  bins?: {targetId: string; label?: string; bytes: Uint8Array}[];
  tags?: string[];
  /** data:image/png;base64,...（画布截图）。 */
  coverDataUrl?: string;
};

export type PublishBinResult = {
  id: string;
  key?: string;
  status: string;
  recovered: boolean;
  message: string;
};

export async function publishBin(input: PublishBinInput): Promise<PublishBinResult> {
  const bins = (input.bins ?? []).filter(b => b.bytes.length);
  if (!bins.length && !(input.bytes && input.bytes.length)) throw new Error('BIN 为空，先编译一次');
  const coverBase64 = String(input.coverDataUrl || '').replace(/^data:image\/png;base64,/i, '');
  const body = {
    name: input.name.trim(),
    authorName: input.authorName.trim(),
    description: input.description.trim(),
    targetId: input.targetId,
    tags: input.tags ?? [],
    coverBase64,
    binBase64: bins.length ? '' : encodeBase64(input.bytes as Uint8Array),
    bins: bins.map(b => ({targetId: b.targetId, label: b.label, binBase64: encodeBase64(b.bytes)})),
  };
  const res = await accountCall('POST', '/api/editor/publish-bin', body, 180000);
  if (res.status !== 200 || res.body?.ok !== true) {
    throw new Error(String(res.body?.message || res.body?.code || '上架失败'));
  }
  const item = res.body.item as Record<string, unknown> | undefined;
  return {
    id: String(res.body.key ?? item?.key ?? ''),
    key: String(res.body.key ?? item?.key ?? ''),
    status: String(res.body.status ?? 'pending'),
    recovered: res.body.recovered === true,
    message: String(res.body.message ?? '已收到 BIN，等待审核。'),
  };
}
