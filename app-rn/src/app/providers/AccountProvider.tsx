import React, {createContext, useCallback, useContext, useEffect, useMemo, useState} from 'react';
import {
  accountCall,
  clearAccountToken,
  getAccountToken,
  setAccountToken,
} from '../../web/account/client';

export type WebsiteUser = {
  handle: string;
  displayName: string;
  email: string;
  status: string;
  emailVerified?: boolean;
  regNo?: number | null;
  uid?: number | null;
  avatarUrl?: string;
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

/**
 * 原生网页账号（Bearer token）。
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
    const avatarUrl = rawAvatar
      ? /^https?:\/\//i.test(rawAvatar) || rawAvatar.startsWith('data:')
        ? rawAvatar
        : `https://pyyl.club${rawAvatar.startsWith('/') ? '' : '/'}${rawAvatar}`
      : '';
    return {
      handle: String(u.handle ?? ''),
      displayName: String(u.displayName ?? u.handle ?? ''),
      email: String(u.email ?? ''),
      status: String(u.status ?? ''),
      emailVerified: Boolean(u.emailVerified),
      regNo: typeof u.regNo === 'number' ? u.regNo : null,
      uid: profile && typeof profile.uid === 'number' ? profile.uid : null,
      avatarUrl,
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
      setUser(me);
    } catch (e) {
      // 没网：保持当前身份，不挡主流程
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [readMe]);

  useEffect(() => {
    let alive = true;
    const boot = async () => {
      try {
        const token = await getAccountToken();
        if (!token) {
          if (alive) setBooting(false);
          return;
        }
        const me = await readMe();
        if (!alive) return;
        setUser(me);
      } catch {
        // 离线 / token 过期：按访客处理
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
      const me = await readMe();
      if (!me) throw new Error('登录成功但读不到账号信息，请稍后再试');
      setUser(me);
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
