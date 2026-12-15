import React, {createContext, useContext, useEffect, useMemo, useState} from 'react';
import {API_BASE} from '../../data/remote/RemoteMarketRepository';

export type Banner = {
  id: string;
  kind: string;
  title: string;
  text: string;
  notice: string;
  /** 点击行为：work=打开作品 / notice=弹窗 / link=外链 / none=不跳转 */
  action: 'work' | 'notice' | 'link' | 'none';
  workKey: string;
  noticeText: string;
  linkUrl: string;
  imageUrl: string;
  noJump?: boolean;
};

export type BrandConfig = {
  title: string;
  subtitle: string;
  logo: string;
  logoImage: string;
  logoSize: number;
  showTitle: boolean;
  dynamic: {enabled: boolean; effect: string; image: string; height: number; duration: number; intensity?: string};
};

export type AppPermissions = {
  login: boolean;
  register: boolean;
  submit: boolean;
  wishes: boolean;
  bugs: boolean;
  suggestions: boolean;
  comments: boolean;
  favorites: boolean;
  collections: boolean;
  uploadBin: boolean;
};

export type ThanksMember = {
  id?: string;
  name?: string;
  role?: string;
  bio?: string;
  avatar?: string;
  link?: string;
  enabled?: boolean;
};
export type ThanksGroup = {
  id?: string;
  name?: string;
  note?: string;
  enabled?: boolean;
  order?: number;
  members?: ThanksMember[];
};
export type ThanksProject = {
  id?: string;
  type?: string;
  name?: string;
  note?: string;
  license?: string;
  version?: string;
  icon?: string;
  link?: string;
  enabled?: boolean;
  order?: number;
};
export type ThanksConfig = {
  enabled: boolean;
  title: string;
  intro: string;
  groups: ThanksGroup[];
  projects: ThanksProject[];
};

type Ctx = {
  brand: BrandConfig | null;
  banners: Banner[];
  thanks: ThanksConfig | null;
  icp: string;
  permissions: AppPermissions;
  loading: boolean;
};

const DEFAULT_PERMISSIONS: AppPermissions = {
  login: true,
  register: true,
  submit: true,
  wishes: true,
  bugs: true,
  suggestions: true,
  comments: true,
  favorites: true,
  collections: true,
  uploadBin: true,
};

const DEFAULTS: BrandConfig = {
  title: '引力表盘',
  subtitle: '',
  logo: '',
  logoImage: '',
  logoSize: 44,
  showTitle: true,
  dynamic: {enabled: false, effect: 'flow', image: '', height: 44, duration: 6000},
};

const SiteConfigContext = createContext<Ctx>({
  brand: null,
  banners: [],
  thanks: null,
  icp: '',
  permissions: DEFAULT_PERMISSIONS,
  loading: true,
});

function absolute(url: string): string {
  if (!url) return '';
  if (/^https?:\/\//i.test(url) || url.startsWith('data:')) return url;
  return `${API_BASE}${url.startsWith('/') ? '' : '/'}${url}`;
}

function httpsOnly(url: unknown): string {
  const s = String(url || '').trim();
  return /^https:\/\//i.test(s) ? s : '';
}

/** 与网页致谢页同一份过滤口径：隐藏停用分组/成员/条目，只保留 https 链接，头像转绝对地址。 */
function normalizeThanks(raw: any): ThanksConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const groups: ThanksGroup[] = (Array.isArray(raw.groups) ? raw.groups : [])
    .filter((g: any) => g && g.enabled !== false)
    .map((g: any) => ({
      id: String(g.id || ''),
      name: String(g.name || '贡献者'),
      note: String(g.note || ''),
      enabled: true,
      order: Number(g.order) || 0,
      members: (Array.isArray(g.members) ? g.members : [])
        .filter((m: any) => m && m.enabled !== false)
        .map((m: any) => ({
          id: String(m.id || ''),
          name: String(m.name || ''),
          role: String(m.role || ''),
          bio: String(m.bio || ''),
          avatar: absolute(String(m.avatar || '')),
          link: httpsOnly(m.link),
          enabled: true,
        })),
    }))
    .filter((g: ThanksGroup) => (g.members || []).some(m => String(m.name || '').trim()))
    .sort((a: ThanksGroup, b: ThanksGroup) => (a.order || 0) - (b.order || 0));
  const projects: ThanksProject[] = (Array.isArray(raw.projects) ? raw.projects : [])
    .filter((p: any) => p && p.enabled !== false)
    .map((p: any) => ({
      id: String(p.id || ''),
      type: String(p.type || ''),
      name: String(p.name || ''),
      note: String(p.note || ''),
      license: String(p.license || ''),
      version: String(p.version || ''),
      icon: absolute(String(p.icon || '')),
      link: httpsOnly(p.link),
      enabled: true,
      order: Number(p.order) || 0,
    }))
    .filter((p: ThanksProject) => String(p.name || '').trim())
    .sort((a: ThanksProject, b: ThanksProject) => (a.order || 0) - (b.order || 0));
  return {
    enabled: raw.enabled !== false,
    title: String(raw.title || '致谢与贡献者'),
    intro: String(raw.intro || ''),
    groups,
    projects,
  };
}

/**
 * App 自己的公开配置（`GET /api/public/app-config`）。
 * 品牌 / Banner / 开关 / 配额都由 `/app-admin` 的「设置」拥有；
 * 旧网页 `site-config` 只在服务端首次导入一次，App 不再读它。
 */
export function SiteConfigProvider({children}: {children: React.ReactNode}) {
  const [brand, setBrand] = useState<BrandConfig | null>(null);
  const [banners, setBanners] = useState<Banner[]>([]);
  const [thanks, setThanks] = useState<ThanksConfig | null>(null);
  const [icp, setIcp] = useState('');
  const [permissions, setPermissions] = useState<AppPermissions>(DEFAULT_PERMISSIONS);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    fetch(`${API_BASE}/api/public/app-config`, {
      signal: controller.signal,
      headers: {accept: 'application/json', 'X-App-Client': 'pyyl-app'},
    })
      .then(r => (r.ok ? r.json() : null))
      .then((json: any) => {
        if (!alive || !json?.config) return;
        const c = json.config;
        const b = c.brand || {};
        setBrand({
          ...DEFAULTS,
          ...b,
          title: String(b.title || DEFAULTS.title),
          dynamic: {...DEFAULTS.dynamic, ...(b.dynamic || {})},
        });
        const raw = Array.isArray(c.ui?.banners) ? c.ui.banners : [];
        setBanners(
          raw
            .filter((x: any) => x && x.enabled !== false)
            .map((x: any) => ({
              id: String(x.id || Math.random()),
              kind: String(x.kind || 'image'),
              title: String(x.title || ''),
              text: String(x.text || ''),
              notice: String(x.notice || ''),
              /* 点击行为由 App 后台配置；没有就按老字段推断，绝不再把相对链接当网页打开。 */
              action: ['work', 'notice', 'link', 'none'].includes(String(x.action))
                ? String(x.action)
                : x.workKey
                  ? 'work'
                  : /^https?:\/\//i.test(String(x.linkUrl || ''))
                    ? 'link'
                    : 'none',
              workKey: String(x.workKey || ''),
              noticeText: String(x.noticeText || x.text || ''),
              linkUrl: /^https?:\/\//i.test(String(x.linkUrl || '')) ? String(x.linkUrl) : '',
              imageUrl: absolute(String(x.imageUrl || '')),
              noJump: x.noJump === true,
            })),
        );
        if (c.permissions && typeof c.permissions === 'object') {
          setPermissions({...DEFAULT_PERMISSIONS, ...c.permissions});
        }
        setIcp(String(c.footer?.icp?.text || c.icp?.text || ''));
        const fromApp = normalizeThanks(c.ui?.thanks);
        if (fromApp) {
          setThanks(fromApp);
        } else {
          /* 旧云端 app-config 还没带 thanks 时回退读网页同一份公开站点配置（同一个 ui.thanks）。 */
          fetch(`${API_BASE}/api/public/site-config`, {
            signal: controller.signal,
            headers: {accept: 'application/json', 'X-App-Client': 'pyyl-app'},
          })
            .then(r => (r.ok ? r.json() : null))
            .then((siteJson: any) => {
              if (!alive) return;
              const fallback = normalizeThanks(siteJson?.config?.ui?.thanks ?? siteJson?.ui?.thanks);
              if (fallback) setThanks(fallback);
            })
            .catch(() => {});
        }
      })
      .catch(() => {})
      .finally(() => {
        clearTimeout(timer);
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, []);

  const value = useMemo<Ctx>(
    () => ({brand, banners, thanks, icp, permissions, loading}),
    [brand, banners, thanks, icp, permissions, loading],
  );
  return <SiteConfigContext.Provider value={value}>{children}</SiteConfigContext.Provider>;
}

export function useSiteConfig(): Ctx {
  return useContext(SiteConfigContext);
}
