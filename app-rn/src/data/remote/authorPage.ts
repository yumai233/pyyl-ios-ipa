/**
 * authorPage.ts —— 公开作者主页（与网页 `#/author/<slug>` 同一接口）。
 *
 * `GET /api/public/authors/<slug>` → { author, designs, stats, canonicalSlug, requestedSlug }
 * 访客也能看（与卡片列表同一份公开投影），不需要登录。
 */
import {accountCall} from '../../web/account/client';
import {normalizeDesign} from './RemoteMarketRepository';
import type {Design} from '../../domain/types';

export type AuthorLink = {type: string; url: string};

export type PublicAuthor = {
  slug: string;
  name: string;
  uid: number | null;
  regNo: number | null;
  avatarUrl: string;
  bio: string;
  verified: boolean;
  verifiedNote: string;
  links: AuthorLink[];
  mine?: boolean;
  reviewStatus?: string;
  reviewNote?: string;
};

export type AuthorStats = {total: number; listed: number; likes: number; models: number};

export type AuthorPageResult =
  | {ok: true; author: PublicAuthor; designs: Design[]; stats: AuthorStats; canonicalSlug: string}
  | {ok: false; code: string; message: string};

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function numOrNull(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export async function fetchAuthorPage(slug: string): Promise<AuthorPageResult> {
  const key = String(slug || '').trim();
  if (!key) return {ok: false, code: 'SLUG_REQUIRED', message: '缺少作者标识'};
  const res = await accountCall('GET', `/api/public/authors/${encodeURIComponent(key)}`, undefined, 20000);
  if (res.status !== 200 || res.body?.ok !== true) {
    return {
      ok: false,
      code: String(res.body?.code ?? `HTTP_${res.status}`),
      message: String(res.body?.message ?? '作者主页暂时打不开'),
    };
  }
  const raw = (res.body.author ?? {}) as Record<string, unknown>;
  const links: AuthorLink[] = Array.isArray(raw.links)
    ? (raw.links as Record<string, unknown>[]).flatMap(l => {
        const url = str(l?.url);
        return url ? [{type: str(l?.type) || 'website', url}] : [];
      })
    : [];
  const author: PublicAuthor = {
    slug: str(raw.slug) || key,
    name: str(raw.name) || '作者',
    uid: numOrNull(raw.uid),
    regNo: numOrNull(raw.regNo),
    avatarUrl: str(raw.avatarUrl),
    bio: str(raw.bio),
    verified: Boolean(raw.verified),
    verifiedNote: str(raw.verifiedNote),
    links,
    mine: raw.mine === true,
    reviewStatus: str(raw.reviewStatus) || undefined,
    reviewNote: str(raw.reviewNote) || undefined,
  };
  const designs = (Array.isArray(res.body.designs) ? (res.body.designs as unknown[]) : [])
    .map(normalizeDesign)
    .filter((d): d is Design => Boolean(d));
  const statsRaw = (res.body.stats ?? {}) as Record<string, unknown>;
  return {
    ok: true,
    author,
    designs,
    canonicalSlug: str(res.body.canonicalSlug) || author.slug,
    stats: {
      total: Number(statsRaw.total) || designs.length,
      listed: Number(statsRaw.listed) || designs.length,
      likes: Number(statsRaw.likes) || 0,
      models: Number(statsRaw.models) || 0,
    },
  };
}

/** 站点上的作者主页地址（分享用；与网页同一个 hash 路由）。 */
export function authorPageUrl(slug: string): string {
  /* FX-2709：分享链接走 /@slug 短地址（服务端能按 slug 注入作者真实姓名 + 头像的分享卡片）；
     微信外仍由服务端 302 收敛到 /user#/author/<slug>。 */
  return `https://pyyl.club/@${encodeURIComponent(String(slug || ''))}`;
}
