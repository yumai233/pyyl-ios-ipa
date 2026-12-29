import React, {createContext, useCallback, useContext, useEffect, useMemo, useState} from 'react';
import {
  accountCall,
  clearAccountToken,
  getAccountToken,
  onAccountSessionInvalidated,
  setAccountToken,
} from '../../web/account/client';
import {kv} from '../../data/local/kv';

export type WebsiteUser = {
  handle: string;
  displayName: string;
  email: string;
  status: string;
  emailVerified?: boolean;
  regNo?: number | null;
  uid?: number | null;
  avatarUrl?: string;
  bio?: string;
  authorReview?: {status: string; note: string} | null;
  /** FX-2807：账号是否已有支付回调确认的打赏（有则安装完成后不再主动弹窗）。 */
  hasDonated?: boolean;
  donationTotalFen?: number;
  donationCount?: number;
  lastDonatedAt?: string;
};

type Ctx = {
  user: WebsiteUser | null;
  booting: boolean;
  error: string | null;
  login: (handle: string, password: string) => Promise<WebsiteUser>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  /** 资料保存/换头像接口已经返回最新 profile 时直接合入，不依赖紧随其后的 refresh 一定成功。 */
  applyProfile: (profile: Record<string, unknown> | null | undefined) => void;
};

const AccountContext = createContext<Ctx | null>(null);

/** FX-2198：身份也要固化 —— 断网启动时先用上次的资料，不再显示成「未登录」。 */
const USER_KEY = 'account:user';

function avatarUrlWithBust(rawAvatar: string): string {
  const fullAvatar = rawAvatar
    ? /^https?:\/\//i.test(rawAvatar) || rawAvatar.startsWith('data:')
      ? rawAvatar
      : `https://pyyl.club${rawAvatar.startsWith('/') ? '' : '/'}${rawAvatar}`
    : '';
  /* 头像地址带 v=毫秒/秒级版本，同一时刻连续换头像可能撞版本被 Image 缓存吃掉；
     这里统一加一次 _t，保证每次拿到新资料都立刻显示新头像。 */
  return fullAvatar && /\/api\/public\/author-avatar/.test(fullAvatar)
    ? `${fullAvatar}${fullAvatar.includes('?') ? '&' : '?'}_t=${Date.now()}`
    : fullAvatar;
}

/**
 * 原生引力号（Bearer token）。
 * - 登录 / 注册 / 退出走 `https://pyyl.club/api/account/*`，token 存 AsyncStorage；
 * - 不再加载隐藏 WebView，也不再依赖网页 Cookie；
 * - 密码不落地、不进日志。
 */
export function AccountProvider({children}: {children: React.ReactNode}) {
  const [user, setUser] = useState<WebsiteUser | null>(null);
  const [booting, setBooting] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const readMe = useCallback(async () => {
    const res = await accountCall('GET', '/api/account/me');
    const body = res.body;
    if (res.status === 401) return null;
    if (res.status !== 200 || !body) return null;
    if (body.authenticated !== true || !body.user) return null;
    const u = body.user as Record<string, unknown>;
    const profile = body.profile as Record<string, unknown> | null;
    const rawAvatar = profile ? String((profile as Record<string, unknown>).avatarUrl ?? '') : '';
    const avatarUrl = avatarUrlWithBust(rawAvatar);
    const donation = (body.donation && typeof body.donation === 'object'
      ? body.donation
      : {}) as Record<string, unknown>;
    return {
      handle: String(u.handle ?? ''),
      displayName: String(u.displayName ?? u.handle ?? ''),
      email: String(u.email ?? ''),
      status: String(u.status ?? ''),
      emailVerified: Boolean(u.emailVerified),
      regNo: typeof u.regNo === 'number' ? u.regNo : null,
      uid: profile && typeof profile.uid === 'number' ? profile.uid : null,
      avatarUrl,
      bio: profile ? String((profile as Record<string, unknown>).bio ?? '') : '',
      authorReview: body.authorReview
        ? {
            status: String((body.authorReview as Record<string, unknown>).status ?? ''),
            note: String((body.authorReview as Record<string, unknown>).note ?? ''),
          }
        : null,
      hasDonated: donation.paid === true,
      donationTotalFen: Number(donation.totalFen || 0) || 0,
      donationCount: Number(donation.count || 0) || 0,
      lastDonatedAt: String(donation.lastPaidAt || ''),
    } satisfies WebsiteUser;
  }, []);

  const refresh = useCallback(async () => {
    try {
      setError(null);
      let me = await readMe();
      /* 保存接口刚成功时网络可能抖一下：再读一次，避免「提示已保存但界面还是旧资料」。 */
      if (!me) {
        await new Promise<void>(resolve => setTimeout(resolve, 280));
        me = await readMe().catch(() => null);
      }
      if (me) {
        setUser(me);
        await kv.set(USER_KEY, me);
        return;
      }
      /* FX-2791：断网 / 服务端抖动时 readMe 也是 null，不能因此把已登录身份清掉；
         只有本机确实没有 token 才视为未登录。 */
      const token = await getAccountToken();
      if (!token) {
        setUser(null);
        await kv.remove(USER_KEY);
      }
    } catch (e) {
      // 没网：保持当前身份（含上次缓存的资料），不挡主流程
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [readMe]);

  /* 被踢下线（本机在「登录设备」里退出当前设备，或另一台设备把本机踢掉）时：
     accountCall 已确认服务端判定会话失效并清掉 token，这里同步清掉界面身份，个人页立刻回到未登录并出现登录入口。 */
  useEffect(() => {
    const off = onAccountSessionInvalidated(() => {
      setUser(null);
      setError(null);
      void kv.remove(USER_KEY).catch(() => {});
    });
    return off;
  }, []);

  useEffect(() => {
    let alive = true;
    const boot = async () => {
      try {
        /* 先用上次的资料把身份立起来（断网/慢网也不显示成未登录）。 */
        const cached = await kv.get<WebsiteUser>(USER_KEY);
        if (cached && alive) setUser(cached);
        const token = await getAccountToken();
        if (!token) {
          if (alive) {
            setUser(null);
            await kv.remove(USER_KEY);
          }
          return;
        }
        const me = await readMe().catch(() => null);
        if (!alive || !me) return;
        setUser(me);
        await kv.set(USER_KEY, me);
      } catch {
        /* 离线：保留缓存身份 */
      } finally {
        if (alive) setBooting(false);
      }
    };
    void boot();
    return () => {
      alive = false;
    };
  }, [readMe]);

  const login = useCallback(
    async (handle: string, password: string) => {
      setError(null);
      const res = await accountCall('POST', '/api/account/login', {handle: handle.trim(), password});
      if (res.status !== 200 || res.body?.ok !== true) {
        const message = String(res.body?.message ?? res.error ?? '登录失败');
        throw new Error(message);
      }
      const token = String(res.body?.token || '');
      if (token) await setAccountToken(token);
      /* FX-2791：登录成功瞬间网络/鉴权可能抖动一次，读账号资料重试两次再报错，
         避免 token 已存好却因为一次 readMe 失败让用户再输一遍密码。 */
      let me = await readMe();
      for (let attempt = 0; attempt < 2 && !me; attempt += 1) {
        await new Promise<void>(resolve => setTimeout(resolve, 500 * (attempt + 1)));
        me = await readMe();
      }
      if (!me) throw new Error('登录成功但读不到账号信息，请稍后再试');
      setUser(me);
      await kv.set(USER_KEY, me);
      return me;
    },
    [readMe],
  );

  const logout = useCallback(async () => {
    try {
      await accountCall('POST', '/api/account/logout');
    } catch {
      // 断网也要能退出本地显示
    }
    await clearAccountToken();
    await kv.remove(USER_KEY);
    setUser(null);
  }, []);

  const applyProfile = useCallback((profile: Record<string, unknown> | null | undefined) => {
    if (!profile) return;
    setUser(prev => {
      if (!prev) return prev;
      const rawAvatar = String(profile.avatarUrl ?? '');
      const rawName = String(profile.name ?? profile.displayName ?? '').trim();
      const next: WebsiteUser = {
        ...prev,
        displayName: rawName || prev.displayName,
        uid: typeof profile.uid === 'number' ? profile.uid : prev.uid,
        avatarUrl: rawAvatar ? avatarUrlWithBust(rawAvatar) : prev.avatarUrl,
        bio: String(profile.bio ?? ''),
      };
      void kv.set(USER_KEY, next).catch(() => {});
      return next;
    });
  }, []);

  const value = useMemo<Ctx>(
    () => ({user, booting, error, login, logout, refresh, applyProfile}),
    [user, booting, error, login, logout, refresh, applyProfile],
  );

  return <AccountContext.Provider value={value}>{children}</AccountContext.Provider>;
}

export function useAccount(): Ctx {
  const ctx = useContext(AccountContext);
  if (!ctx) throw new Error('useAccount 必须在 AccountProvider 内使用');
  return ctx;
}

/** 测试/调试：清掉本地会话。 */
export async function resetAccountHost(): Promise<void> {
  await clearAccountToken();
}
