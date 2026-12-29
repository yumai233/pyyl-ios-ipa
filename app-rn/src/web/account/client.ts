/**
 * client.ts — 原生账号通道（不再借网页 WebView / Cookie）
 *
 * App 使用原生 Bearer 会话通道；它与网页共用账号数据，不依赖网页页面或 Cookie。
 * 登录：`POST /api/account/login` 直接拿会话 token（服务端同时接受 `Authorization: Bearer`）。
 * token 存原生安全存储（Android Keystore / iOS Keychain，FX-SECURITY-P0）；旧版
 * AsyncStorage 里的 token 首次读取时自动迁移并删除明文。每次请求带 Bearer，服务端
 * `siteTokenOf()` 落回同一个 `accountRepo.sessionUser()`，所以账号数据只有一份。
 */
import {Platform} from 'react-native';
import RNFS from 'react-native-fs';
import {kv} from '../../data/local/kv';
import {encodeBase64} from '../../data/local/base64';
import {secureGet, secureRemove, secureSet} from '../../data/local/secureStore';

export const ACCOUNT_TOKEN_KEY = 'account:token';
const API_BASE = 'https://pyyl.club';

/** FX-2177：给每个会话一个能认出来的设备名（以前全是 okhttp，根本分不清手机）。
 *  2026-12-16：同一份设备名也作为发布来源标识（sourceDevice）上报，供后台「来自 App」按设备细分。 */
function appDeviceName(): string {
  const c = (Platform.constants ?? {}) as unknown as Record<string, unknown>;
  const brand = String(c.Manufacturer || c.Brand || '').trim();
  const model = String(c.Model || '').trim();
  return [brand, model].filter(Boolean).join(' ').trim() || (Platform.OS === 'ios' ? 'iPhone' : 'Android 手机');
}
export const APP_DEVICE_NAME = appDeviceName();
function appUserAgent(): string {
  const device = APP_DEVICE_NAME;
  const os = Platform.OS === 'ios' ? 'iOS' : 'Android';
  return `PyylApp (${os} ${String(Platform.Version)}; ${device})`;
}
const APP_UA = appUserAgent();

export async function getAccountToken(): Promise<string> {
  const secure = await secureGet(ACCOUNT_TOKEN_KEY).catch(() => '');
  if (secure) return secure;
  /* 从旧版 AsyncStorage 迁移：先写安全存储成功，再删除明文。 */
  const legacy = (await kv.get<string>(ACCOUNT_TOKEN_KEY).catch(() => '')) || '';
  if (!legacy) return '';
  try {
    await secureSet(ACCOUNT_TOKEN_KEY, legacy);
    await kv.remove(ACCOUNT_TOKEN_KEY);
    return legacy;
  } catch {
    /* 安全存储不可写：不把明文当成安全存储继续用；旧版本回退可读。 */
    return legacy;
  }
}

export async function setAccountToken(token: string): Promise<void> {
  if (token) {
    await secureSet(ACCOUNT_TOKEN_KEY, token);
    await kv.remove(ACCOUNT_TOKEN_KEY);
  } else {
    await secureRemove(ACCOUNT_TOKEN_KEY);
    await kv.remove(ACCOUNT_TOKEN_KEY);
  }
}

export async function clearAccountToken(): Promise<void> {
  await secureRemove(ACCOUNT_TOKEN_KEY);
  await kv.remove(ACCOUNT_TOKEN_KEY);
}

type AccountSessionListener = () => void;
const accountSessionListeners = new Set<AccountSessionListener>();

/** 会话被服务端判定失效（例如在另一台设备的「登录设备」里被踢掉）时通知账号层清掉本地身份。 */
export function onAccountSessionInvalidated(listener: AccountSessionListener): () => void {
  accountSessionListeners.add(listener);
  return () => {
    accountSessionListeners.delete(listener);
  };
}

async function invalidateAccountSession(): Promise<void> {
  await clearAccountToken().catch(() => {});
  for (const listener of Array.from(accountSessionListeners)) {
    try {
      listener();
    } catch {
      /* 单个监听器失败不影响其他页面收口 */
    }
  }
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
    /* token 失效：清掉，下一轮按访客处理（不清会让所有页面持续 401）
       FX-2237j：普通 401 不自动清 token（一次抖动把用户踢下线不行）；
       但服务端明确判定「会话已失效」时必须清 —— 例如被另一台设备踢下线后：
         · 需要登录的接口返回 401 + code=ACCOUNT_AUTH_REQUIRED；
         · /api/account/me 对这个已带上但已失效的 token 返回 200 + authenticated:false。
       只对这两种确定回执清本地 token 并通知账号层，网络错误/密码错误/403 都不清。 */
    const code = String(json?.code || '');
    const sessionInvalid = Boolean(token) && (
      (res.status === 401 && code === 'ACCOUNT_AUTH_REQUIRED')
      || (path.split('?')[0] === '/api/account/me' && res.status === 200 && json?.authenticated === false)
    );
    if (sessionInvalid) await invalidateAccountSession();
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

/** 带 Bearer 取二进制（官方图标帧等需要登录的小图）。 */
export async function accountGetBytes(
  path: string,
  timeoutMs = 15000,
): Promise<{ok: boolean; status: number; bytes?: Uint8Array; message?: string}> {
  const token = await getAccountToken();
  const headers: Record<string, string> = {
    Accept: 'image/*,application/octet-stream',
    'X-App-Client': 'pyyl-app',
    'User-Agent': APP_UA,
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${API_BASE}${path}`, {headers, signal: controller.signal});
    if (!res.ok) {
      let message = '';
      try {
        const text = await res.text();
        try {
          const parsed = JSON.parse(text);
          if (parsed && typeof parsed === 'object' && typeof parsed.message === 'string') message = parsed.message;
        } catch { /* 非 JSON 错误页 */ }
      } catch { /* 读不到错误正文 */ }
      return {
        ok: false,
        status: res.status,
        message: message || (res.status === 401 || res.status === 403
          ? '官方素材需要登录引力号后使用'
          : `读取失败 HTTP ${res.status}`),
      };
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!bytes.length) return {ok: false, status: res.status, message: '返回内容为空'};
    return {ok: true, status: res.status, bytes};
  } catch (e) {
    return {ok: false, status: 0, message: e instanceof Error && /abort/i.test(e.message) ? '读取超时，请检查网络后重试' : String((e as Error)?.message || e)};
  } finally {
    clearTimeout(timer);
  }
}

/** 稳定短哈希：同一条预览路径永远落到同一个缓存文件。 */
function previewKey(path: string): string {
  let h = 5381;
  for (let i = 0; i < path.length; i++) h = ((h << 5) + h + path.charCodeAt(i)) >>> 0;
  return h.toString(36) + path.length.toString(36);
}

/**
 * FX-2237f：带 Bearer 的预览图**落成文件**再交给 <Image>。
 *
 * 以前 `accountGetDataUrl` 把每张预览都变成 base64 data URL 放在 React state 里：
 * 720px PNG 一张几百 KB，滚几十张就是几十 MB，安卓会直接闪退。
 * 现在只把 `file://` 路径放进 state，图片字节由 Image/系统缓存管。
 */
export async function accountGetImageUri(path: string): Promise<string> {
  const dir = `${RNFS.CachesDirectoryPath}/preview-images`;
  /* FX-2709：缓存键加版本前缀，绕开旧版可能写入的坏缓存（0 字节/错误页）——旧文件不再命中。 */
  const file = `${dir}/${previewKey(`v2|${path}`)}`;
  try {
    const info = await RNFS.stat(file);
    if (Number(info.size) > 16) return `file://${file}`;
  } catch {
    /* 没缓存，下面下载 */
  }
  const token = await getAccountToken();
  const headers: Record<string, string> = {
    Accept: 'image/*',
    'X-App-Client': 'pyyl-app',
    'User-Agent': APP_UA,
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  /* FX-2682（官方图标空白）：以前这个 fetch 没有超时，服务器慢/断网时每个格子永远停在
     空占位；12 秒超时后抛明确错误，让格子显示「加载失败 · 点此重试」。 */
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => { try { controller.abort(); } catch { /* ignore */ } }, 12000) : null;
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {...(controller ? {signal: controller.signal} : null), headers});
  } catch (e) {
    const aborted = e instanceof Error && /abort/i.test(e.message);
    throw new Error(aborted ? '图片服务器响应较慢，加载超时，请点重试' : '网络不可用，图片没有加载出来，请点重试');
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!res.ok) {
    let message = '';
    try {
      const text = await res.text();
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === 'object' && typeof parsed.message === 'string') message = parsed.message;
      } catch { /* 非 JSON 错误页 */ }
    } catch { /* 读不到错误正文 */ }
    throw new Error(message || (res.status === 401 || res.status === 403
      ? '官方素材需要登录引力号后使用'
      : res.status >= 500
        ? `图片服务器暂时不可用（HTTP ${res.status}），请点重试`
        : `预览图读取失败 HTTP ${res.status}`));
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (!bytes.length) throw new Error('预览图为空');
  try {
    if (!(await RNFS.exists(dir))) await RNFS.mkdir(dir);
    await RNFS.writeFile(file, encodeBase64(bytes), 'base64');
    return `file://${file}`;
  } catch {
    /* 写盘失败（极少数沙盒）退回 data URL；至少不阻断预览。 */
    const mime = res.headers.get('content-type') || 'image/png';
    return `data:${mime};base64,${encodeBase64(bytes)}`;
  }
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
