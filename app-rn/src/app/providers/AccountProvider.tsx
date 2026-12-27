import React, {createContext, useCallback, useContext, useEffect, useMemo, useState} from 'react';
import {
  accountCall,
  clearAccountToken,
  getAccountToken,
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
};

type Ctx = {
  user: WebsiteUser | null;
  booting: boolean;
  error: string | null;
  login: (handle: string, password: string) => Promise<WebsiteUser>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
};

const AccountContext = createContext<Ctx | null>(null);

/** FX-2198：身份也要固化 —— 断网启动时先用上次的资料，不再显示成「未登录」。 */
const USER_KEY = 'account:user';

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
    const fullAvatar = rawAvatar
      ? /^https?:\/\//i.test(rawAvatar) || rawAvatar.startsWith('data:')
        ? rawAvatar
        : `https://pyyl.club${rawAvatar.startsWith('/') ? '' : '/'}${rawAvatar}`
      : '';
    /* 头像地址带 v=秒级时间，同一秒内换头像 v 不变会被 Image 缓存吃掉；
       这里统一加一次 _t，保证 refresh 后立刻显示新头像。 */
    const avatarUrl = fullAvatar && /\/api\/public\/author-avatar/.test(fullAvatar)
      ? `${fullAvatar}${fullAvatar.includes('?') ? '&' : '?'}_t=${Date.now()}`
      : fullAvatar;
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
    } satisfies WebsiteUser;
  }, []);

  const refresh = useCallback(async () => {
    try {
      setError(null);
      const me = await readMe();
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

  const value = useMemo<Ctx>(
    () => ({user, booting, error, login, logout, refresh}),
    [user, booting, error, login, logout, refresh],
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
