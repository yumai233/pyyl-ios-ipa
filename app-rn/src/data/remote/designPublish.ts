/**
 * designPublish.ts —— 新 App 发布客户端（FX-2161）。
 *
 * 发布只上传**设计包 + 静态层背景**：服务端在官方模板上重建、按机型编译 BIN。
 * 不再上传 BIN（旧 `/api/editor/publish-bin` 留给没升级的客户端）。
 */
import {encodeBase64} from '../local/base64';
import {accountCall} from '../../web/account/client';

export type PublishDesignInput = {
  designZip: Uint8Array;
  name: string;
  authorName: string;
  description: string;
  /** 只渲染静态层（文字/图片/形状）得到的背景，PNG base64（任意边长，服务端缩放）。 */
  artworkBase64?: string;
  coverDataUrl?: string;
  tags?: string[];
  model?: string;
  watchfaceVersion?: number;
};

export type PublishDesignResult = {
  key: string;
  status: string;
  targets: string[];
  dualRun: boolean;
  message: string;
};

export async function publishDesign(input: PublishDesignInput): Promise<PublishDesignResult> {
  if (!input.designZip?.length) throw new Error('设计包为空');
  const coverBase64 = String(input.coverDataUrl || '').replace(/^data:image\/png;base64,/i, '');
  const body = {
    designZipBase64: encodeBase64(input.designZip),
    artworkBase64: String(input.artworkBase64 || '').replace(/^data:image\/png;base64,/i, ''),
    name: input.name.trim(),
    authorName: input.authorName.trim(),
    description: input.description.trim(),
    tags: input.tags ?? [],
    coverBase64,
    model: input.model ?? '',
    watchfaceVersion: input.watchfaceVersion ?? 0,
  };
  const res = await accountCall('POST', '/api/editor/publish-design', body, 180000);
  if (res.status !== 200 || res.body?.ok !== true) {
    throw new Error(String(res.body?.message || res.body?.code || '发布失败'));
  }
  return {
    key: String(res.body.key ?? ''),
    status: String(res.body.status ?? 'pending'),
    targets: Array.isArray(res.body.targets) ? res.body.targets.map(String) : [],
    dualRun: res.body.dualRun === true,
    message: String(res.body.message ?? '已提交，等待后台上架。'),
  };
}
