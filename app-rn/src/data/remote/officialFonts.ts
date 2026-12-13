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
  | {ok: true; items: OfficialFontItem[]; total: number}
  | {ok: false; code: string; message: string; needLogin: boolean};

export async function listOfficialFonts(
  params: {kind?: string; role?: string; limit?: number; q?: string} = {},
): Promise<OfficialFontsResult> {
  /* FX-2209：React Native 的 URLSearchParams 没实现 set()，一调就报
     「URLSearchParams.set is not implemented」⇒ 官方字库整页打不开。这里手拼查询串。 */
  const query = [
    params.kind ? `kind=${encodeURIComponent(params.kind)}` : '',
    params.role ? `role=${encodeURIComponent(params.role)}` : '',
    `limit=${encodeURIComponent(String(params.limit ?? 24))}`,
    params.q ? `q=${encodeURIComponent(params.q)}` : '',
  ]
    .filter(Boolean)
    .join('&');
  const res = await accountCall('GET', `/api/editor/official-fonts?${query}`, undefined, 30000);
  if (res.status !== 200 || res.body?.ok !== true) {
    return {
      ok: false,
      code: String(res.body?.code ?? `HTTP_${res.status}`),
      message: String(res.body?.message ?? '官方字体没读出来'),
      needLogin: res.status === 401 || res.status === 403,
    };
  }
  const fonts = Array.isArray(res.body.fonts) ? (res.body.fonts as Record<string, unknown>[]) : [];
  return {
    ok: true,
    total: Number(res.body.total) || fonts.length,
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

export async function readOfficialFontFrames(id: string): Promise<OfficialFontFramesResult> {
  const res = await accountCall('GET', `/api/editor/official-font?id=${encodeURIComponent(id)}`, undefined, 30000);
  if (res.status !== 200 || res.body?.ok !== true) {
    return {
      ok: false,
      code: String(res.body?.code ?? `HTTP_${res.status}`),
      message: String(res.body?.message ?? '这套官方字模没取到'),
      needLogin: res.status === 401 || res.status === 403,
    };
  }
  const frames = Array.isArray(res.body.frames) ? res.body.frames.map(String) : [];
  return {
    ok: true,
    id: String(res.body.id ?? id),
    kind: String(res.body.kind ?? ''),
    name: String(res.body.name ?? ''),
    frames: framesFromDataUrls(frames),
  };
}
