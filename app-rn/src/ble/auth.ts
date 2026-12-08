/**
 * auth.ts —— COROS 会话（只在内存里）。
 *
 * 凭据/私钥都在隐藏 WebView 的 ble-account.js 模块内存中；这里只拿 userId/unit，
 * **绝不写本机存储**（`__tests__/auth.guard.test.ts` 会静态检查）。
 */
import {callEngine} from '../engine/host/client';
import {bindProfile} from '../engine/bridge';
import {decodeBase64, encodeBase64} from '../data/local/base64';

export type CorosSession = {userId: string; unit: number};

let session: CorosSession | null = null;

function friendly(message: string): string {
  const text = String(message || '');
  if (/Failed to fetch|Network request failed|网络/i.test(text)) return '网络不通，请检查手机网络';
  if (/HTTP\s*\d+/i.test(text)) return `COROS 服务返回 ${(text.match(/HTTP\s*\d+/i) ?? ['HTTP 错误'])[0]}`;
  if (/账号|密码|account|password/i.test(text)) return `账号或密码不对（${text}）`;
  return text || '登录失败';
}

export const auth = {
  isLoggedIn(): boolean {
    return session !== null;
  },

  current(): CorosSession | null {
    return session;
  },

  async login(account: string, password: string): Promise<CorosSession> {
    if (!account.trim() || !password) throw new Error('账号或密码不对（请把两个都填上）');
    try {
      const res = await callEngine('login', {account: account.trim(), password}, 30000);
      const userId = String(res.userId ?? '');
      if (!userId) throw new Error('登录返回里没有用户 ID');
      session = {userId, unit: Number(res.unit) || 0};
      return session;
    } catch (e) {
      throw new Error(friendly(e instanceof Error ? e.message : String(e)));
    }
  },

  logout(): void {
    session = null;
  },

  /** SystemBind 用：17 字节 profile（ble-account.buildBindProfile）。 */
  async profile(deviceName: string): Promise<Uint8Array> {
    if (!session) throw new Error('还没有登录 COROS 账号');
    return bindProfile(deviceName);
  },

  /** 手表挑战签名：返回可直接写回控制通道的完整 payload 字节。 */
  async signBytes(base: Uint8Array, challenge: Uint8Array): Promise<Uint8Array> {
    if (!session) throw new Error('还没有登录 COROS 账号');
    const res = await callEngine(
      'sign',
      {base: encodeBase64(base), challenge: encodeBase64(challenge)},
      20000,
    );
    const out = String(res.base64 ?? '');
    if (!out) throw new Error('签名失败：引擎没有返回 payload');
    return decodeBase64(out);
  },
};
