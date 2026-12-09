/**
 * corosAccount.ts — 用户自己的 COROS 账号（按站内用户隔离，前端只传一次密码）
 *
 * 服务端：`/api/coros/user/{status,login,logout}`，会话按用户加密落盘；
 * App 不保存高驰密码，也不保存会话（只保留引力表盘账号的 Bearer）。
 */
import {accountCall} from '../../web/account/client';

export type UserCorosStatus = {
  ok: boolean;
  loggedIn: boolean;
  sessionState?: string;
  region?: string | null;
  userId?: string | null;
  code?: string;
  message?: string;
};

export async function corosUserStatus(): Promise<UserCorosStatus> {
  const res = await accountCall('GET', '/api/coros/user/status', undefined, 15000);
  if (res.status !== 200 || res.body?.ok !== true) {
    return {
      ok: false,
      loggedIn: false,
      code: String(res.body?.code ?? `HTTP_${res.status}`),
      message: String(res.body?.message ?? '读不到高驰绑定状态'),
    };
  }
  return {
    ok: true,
    loggedIn: Boolean(res.body.loggedIn),
    sessionState: String(res.body.sessionState ?? ''),
    region: res.body.region ? String(res.body.region) : null,
    userId: res.body.userId ? String(res.body.userId) : null,
  };
}

export async function corosUserLogin(
  email: string,
  password: string,
  region = 'cn',
): Promise<UserCorosStatus> {
  const res = await accountCall(
    'POST',
    '/api/coros/user/login',
    {email, password, region},
    60000,
  );
  if (res.status !== 200 || res.body?.ok !== true) {
    return {
      ok: false,
      loggedIn: false,
      code: String(res.body?.code ?? `HTTP_${res.status}`),
      message: String(res.body?.message ?? '高驰登录失败'),
    };
  }
  return {ok: true, loggedIn: Boolean(res.body.loggedIn), sessionState: String(res.body.sessionState ?? ''), region};
}

export async function corosUserLogout(): Promise<UserCorosStatus> {
  const res = await accountCall('POST', '/api/coros/user/logout', {}, 15000);
  return {
    ok: res.status === 200 && res.body?.ok === true,
    loggedIn: false,
    message: res.body?.message ? String(res.body.message) : undefined,
  };
}
