/**
 * client.ts — 原生账号通道（不再借网页 WebView / Cookie）
 *
 * 站长 2026-12-07：「App 完全独立于网页端」。
 * 登录：`POST /api/account/login` 直接拿会话 token（服务端同时接受 `Authorization: Bearer`）。
 * token 存在 AsyncStorage；每次请求带 Bearer，服务端 `siteTokenOf()` 落回同一个
 * `accountRepo.sessionUser()`，所以账号数据只有一份，不靠网页页面。
 */
import {Platform} from 'react-native';
import {kv} from '../../data/local/kv';
import {encodeBase64} from '../../data/local/base64';

export const ACCOUNT_TOKEN_KEY = 'account:token';
const API_BASE = 'https://pyyl.club';

/** FX-2177：给每个会话一个能认出来的设备名（以前全是 okhttp，根本分不清手机）。 */
function appUserAgent(): string {
  const c = (Platform.constants ?? {}) as unknown as Record<string, unknown>;
  const brand = String(c.Manufacturer || c.Brand || '').trim();
  const model = String(c.Model || '').trim();
  const device = [brand, model].filter(Boolean).join(' ').trim() || (Platform.OS === 'ios' ? 'iPhone' : 'Android 手机');
  const os = Platform.OS === 'ios' ? 'iOS' : 'Android';
  return `PyylApp (${os} ${String(Platform.Version)}; ${device})`;
}
const APP_UA = appUserAgent();

export async function getAccountToken(): Promise<string> {
  return (await kv.get<string>(ACCOUNT_TOKEN_KEY)) || '';
}

export async function setAccountToken(token: string): Promise<void> {
  if (token) await kv.set(ACCOUNT_TOKEN_KEY, token);
  else await kv.remove(ACCOUNT_TOKEN_KEY);
}

export async function clearAccountToken(): Promise<void> {
  await kv.remove(ACCOUNT_TOKEN_KEY);
}

export async function accountCall(
  method: 'GET' | 'POST',
  path: string,
  body?: Record<string, unknown>,
  timeoutMs = 20000,
): Promise<{status: number; body: Record<string, unknown>; error?: string}> {
  const token = await getAccountToken();
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-App-Client': 'pyyl-app',
    'User-Agent': APP_UA,
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    let json: Record<string, unknown> = {};
    try {
      const parsed = await res.json();
      if (parsed && typeof parsed === 'object') json = parsed as Record<string, unknown>;
    } catch {
      json = {};
    }
    /* token 失效：清掉，下一轮按访客处理（不清会让所有页面持续 401） */
    if (res.status === 401 && token) await clearAccountToken();
    return {status: res.status, body: json};
  } catch (e) {
    return {status: 0, body: {}, error: e instanceof Error ? e.message : String(e)};
  } finally {
    clearTimeout(timer);
  }
}

/** 兼容旧测试入口；原生通道没有注入器，清掉 token 即可。 */
export async function __resetAccountForTests(): Promise<void> {
  await clearAccountToken();
}

/** 带 Bearer 取二进制（官方模板/表盘预览图需要账号，React Native <Image> 不会带 token）。 */
export async function accountGetDataUrl(path: string): Promise<string> {
  const token = await getAccountToken();
  const headers: Record<string, string> = {
    Accept: 'image/*',
    'X-App-Client': 'pyyl-app',
    'User-Agent': APP_UA,
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  try {
    const res = await fetch(`${API_BASE}${path}`, {headers});
    if (!res.ok) return '';
    const buf = new Uint8Array(await res.arrayBuffer());
    const mime = res.headers.get('content-type') || 'image/jpeg';
    return `data:${mime};base64,${encodeBase64(buf)}`;
  } catch {
    return '';
  }
}
