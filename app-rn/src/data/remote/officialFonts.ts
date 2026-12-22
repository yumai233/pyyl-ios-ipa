/**
 * officialFonts.ts — 官方字模（数字/星期/月份帧）客户端
 *
 * 网页端同一套接口（会员可见）：
 *   GET /api/editor/official-fonts?kind=&role=&limit=
 *   GET /api/editor/official-font?id=
 * 列表只带 4 张预览；选中后才取整帧（10/7/12 张 dataUrl）。
 * 纯函数（PNG 尺寸 / 逐字排版）在 `officialFontsCore.ts`，单测不碰网络。
 */
import {accountCall} from '../../web/account/client';
import {framesFromDataUrls, type GlyphFrame} from './officialFontsCore';

export {framesFromDataUrls, glyphLayout, glyphBlockSize, glyphPunctWidth, pngSizeOf, dataUrlToBytes, type GlyphFrame, type GlyphBox} from './officialFontsCore';

export type OfficialFontItem = {
  id: string;
  name: string;
  kind: string;
  kindLabel: string;
  role: string;
  roleLabel: string;
  previews: string[];
};

export type OfficialFontsResult =
  | {
      ok: true;
      items: OfficialFontItem[];
      total: number;
      hasMore: boolean;
      kinds: {id: string; label: string; count: number}[];
      roles: {id: string; label: string; count: number}[];
      screens: {screen: number; count: number}[];
      view: 'unique' | 'face';
    }
  | {ok: false; code: string; message: string; needLogin: boolean};

export async function listOfficialFonts(
  params: {kind?: string; role?: string; screen?: number; limit?: number; q?: string; view?: 'unique' | 'face'; offset?: number; ids?: string[]; thumb?: boolean; seed?: string} = {},
): Promise<OfficialFontsResult> {
  /* FX-2209：React Native 的 URLSearchParams 没实现 set()，一调就报
     「URLSearchParams.set is not implemented」⇒ 官方字库整页打不开。这里手拼查询串。 */
  const query = [
    params.kind ? `kind=${encodeURIComponent(params.kind)}` : '',
    params.role ? `role=${encodeURIComponent(params.role)}` : '',
    params.screen && Number(params.screen) > 0 ? `screen=${encodeURIComponent(String(Math.floor(Number(params.screen))))}` : '',
    `view=${params.view === 'face' ? 'face' : 'unique'}`,
    `offset=${encodeURIComponent(String(params.offset ?? 0))}`,
    `limit=${encodeURIComponent(String(params.limit ?? 24))}`,
    /* FX-2663：App 列表卡片只要小预览（服务端缩到最长边 64px）—— 旧接口 40 套 1.5MB，
       手机网络容易 30 秒超时，界面一直转圈后报「官方字体没读出来」。 */
    params.thumb ? 'thumb=64' : '',
    params.q ? `q=${encodeURIComponent(params.q)}` : '',
    params.ids?.length ? `ids=${encodeURIComponent(params.ids.slice(0, 200).join(','))}` : '',
    /* FX-2714：每次打开字库弹窗带新 seed，服务端对整份目录重新洗牌（推荐区仍保留）。 */
    params.seed ? `seed=${encodeURIComponent(params.seed)}` : '',
  ]
    .filter(Boolean)
    .join('&');
  let res = await accountCall('GET', `/api/editor/official-fonts?${query}`, undefined, 60000);
  /* 网络抖动/超时重试一次（与改编下载同一口径）；只有 status=0 才重试，4xx/5xx 不重试。 */
  if (res.status === 0) {
    await new Promise(resolve => setTimeout(resolve, 320));
    res = await accountCall('GET', `/api/editor/official-fonts?${query}`, undefined, 60000);
  }
  if (res.status !== 200 || res.body?.ok !== true) {
    const timeoutLike = res.status === 0;
    return {
      ok: false,
      code: String(res.body?.code ?? (timeoutLike ? 'NETWORK_ERROR' : `HTTP_${res.status}`)),
      message: String(res.body?.message ?? (timeoutLike ? '官方字体库连接超时，请检查网络后重试' : '官方字体没读出来')),
      needLogin: res.status === 401 || res.status === 403,
    };
  }
  const fonts = Array.isArray(res.body.fonts) ? (res.body.fonts as Record<string, unknown>[]) : [];
  const listOf = (raw: unknown): {id: string; label: string; count: number}[] =>
    Array.isArray(raw)
      ? (raw as Record<string, unknown>[])
          .map(item => ({
            id: String(item.id ?? ''),
            label: String(item.label ?? item.id ?? ''),
            count: Number(item.count) || 0,
          }))
          .filter(item => item.id)
      : [];
  return {
    ok: true,
    total: Number(res.body.total) || fonts.length,
    hasMore: res.body.hasMore === true,
    kinds: listOf(res.body.kinds),
    roles: listOf(res.body.roles),
    screens: Array.isArray(res.body.screens)
      ? (res.body.screens as Record<string, unknown>[])
          .map(item => ({screen: Number(item.screen) || 0, count: Number(item.count) || 0}))
          .filter(item => item.screen > 0)
      : [],
    view: res.body.view === 'face' ? 'face' : 'unique',
    items: fonts.map(font => ({
      id: String(font.id ?? ''),
      name: String(font.name ?? '官方字模'),
      kind: String(font.kind ?? ''),
      kindLabel: String(font.kindLabel ?? ''),
      role: String(font.role ?? ''),
      roleLabel: String(font.roleLabel ?? ''),
      previews: Array.isArray(font.previews) ? font.previews.map(String).filter(Boolean) : [],
    })),
  };
}

export type OfficialFontFramesResult =
  | {ok: true; id: string; kind: string; name: string; frames: GlyphFrame[]}
  | {ok: false; code: string; message: string; needLogin: boolean};

/* FX-2712：同一套官方字模反复应用不再重复请求/解析字模帧（只保留最近 12 套）。 */
const framesCache = new Map<string, OfficialFontFramesResult>();

export async function readOfficialFontFrames(id: string): Promise<OfficialFontFramesResult> {
  const cacheKey = String(id || '');
  const hit = framesCache.get(cacheKey);
  if (hit) return hit;
  let res = await accountCall('GET', `/api/editor/official-font?id=${encodeURIComponent(id)}`, undefined, 60000);
  if (res.status === 0) {
    await new Promise(resolve => setTimeout(resolve, 320));
    res = await accountCall('GET', `/api/editor/official-font?id=${encodeURIComponent(id)}`, undefined, 60000);
  }
  if (res.status !== 200 || res.body?.ok !== true) {
    return {
      ok: false,
      code: String(res.body?.code ?? (res.status === 0 ? 'NETWORK_ERROR' : `HTTP_${res.status}`)),
      message: String(res.body?.message ?? (res.status === 0 ? '取官方字模超时，请检查网络后重试' : '这套官方字模没取到')),
      needLogin: res.status === 401 || res.status === 403,
    };
  }
  const frames = Array.isArray(res.body.frames) ? res.body.frames.map(String) : [];
  const result: OfficialFontFramesResult = {
    ok: true,
    id: String(res.body.id ?? id),
    kind: String(res.body.kind ?? ''),
    name: String(res.body.name ?? ''),
    frames: framesFromDataUrls(frames),
  };
  framesCache.set(cacheKey, result);
  while (framesCache.size > 12) {
    const oldest = framesCache.keys().next().value;
    if (oldest == null) break;
    framesCache.delete(oldest);
  }
  return result;
}
