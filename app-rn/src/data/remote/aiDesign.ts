/**
 * aiDesign.ts — 编辑器内 AI 面板（beta）
 *
 * 走账号自鉴权口 `/api/account/ai/chat`（与后台 `/api/ai/chat` 共用同一套模型/提示词/兜底）。
 * 服务端只回 spec + 预览 SVG，不返回密钥、不写盘、不上架；客户端把 spec 转成设计稿后
 * 走完整编辑器同一条 replace 路径，用户可继续手动改。
 */
import {accountCall} from '../../web/account/client';

export type AiSpecElement = {
  type: 'time' | 'date' | 'battery' | 'step' | 'hr' | string;
  size?: number;
  color?: string;
};

export type AiWatchfaceSpec = {
  name?: string;
  resolution?: string;
  style?: string;
  layout?: string;
  bgStyle?: string;
  theme?: {bg?: string; accent?: string; text?: string; sub?: string};
  elements?: AiSpecElement[];
};

export type AiChatResult = {
  ok: true;
  spec: AiWatchfaceSpec;
  fallback?: boolean;
  note?: string;
  previewSvg?: string;
  aodSvg?: string;
  layoutWarnings?: string[];
};

export async function aiChatDesign(input: {
  prompt?: string;
  mode?: 'random' | 'guided' | 'prompt';
  styleBias?: string;
  resolutions?: string[];
}): Promise<AiChatResult> {
  const res = await accountCall('POST', '/api/account/ai/chat', {
    prompt: String(input.prompt || ''),
    mode: input.mode || 'random',
    styleBias: input.styleBias || '极简',
    ...(Array.isArray(input.resolutions) && input.resolutions.length ? {resolutions: input.resolutions} : null),
  }, 120000);
  if (res.status !== 200 || res.body?.ok !== true) {
    throw new Error(String(res.body?.message || res.body?.code || res.error || 'AI 生成失败'));
  }
  return res.body as unknown as AiChatResult;
}
