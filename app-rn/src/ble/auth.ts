/**
 * auth.ts —— COROS 会话（FX-2198：登录**固化**到本机）。
 *
 * 站长 2026-12-12：
 *   「不管是在哪里登录，引力号 / 高驰账号 / 蓝牙状态，登录之后都要永远保存在那里，
 *    不要因为下次进入软件或清缓存就失效。」
 *
 * 做法：
 *   · 引力号 token：本来就在 `kv`（AsyncStorage）里（`web/account/client.ts`）；
 *   · 高驰凭据：登录成功后让引擎舱导出**不含密码**的一小包（userId / 私钥 DER / accessToken /
 *     unit 等），存进本机 `kv`；启动时 `restore()` 让引擎重新 import 私钥，直接恢复会话，
 *     不需要用户再输一次账号密码；
 *   · 蓝牙：`knownDevices` 一直存在 kv 里，启动时 `watchConnection.bootstrap()` 自动连回。
 *
 * 安全边界（如实写在这里，别自己骗自己）：
 *   · 密码与密码哈希**从不落盘**（登录成功当场丢弃），落盘的只有「手表认证要用的私钥」；
 *   · 数据放在 App 私有目录（AsyncStorage），不经过我们的服务器、不会出现在日志里；
 *   · 设备被 root / 拿到备份时可能读到 —— 这是「不再让用户反复登录」的代价，
 *     彻底防住需要 Android Keystore（要加原生依赖），等有真机验证条件再换。
 */
import {callEngine, isEngineReady} from '../engine/host/client';
import {bindProfile} from '../engine/bridge';
import {decodeBase64, encodeBase64} from '../data/local/base64';
import {kv} from '../data/local/kv';
import {corosUserAdopt} from '../data/remote/corosAccount';

export type CorosSession = {userId: string; unit: number};

/**
 * 登录地区（2026-12-12，对着 CorosLink 的账号页）：
 * 高驰的账号分区域，登录请求要打到对应区域的域名。
 * 证据只有三个域名（CorosLink 桌面端 MOBILE_API_BASE_URLS，
 * 我方 `src/coros/CorosAuth.mjs` 同一份）：
 *   us = api.coros.com（全球）、eu = apieu.coros.com（欧洲）、cn = apicn.coros.com（中国）。
 * C-LINK 手机端还有「新加坡」，但我们没有它的域名证据 —— 按协议不猜，先不出现。
 */
export const COROS_LOGIN_REGIONS = [
  {id: 'cn', label: '中国'},
  {id: 'us', label: '全球'},
  {id: 'eu', label: '欧洲'},
] as const;

export type CorosRegion = (typeof COROS_LOGIN_REGIONS)[number]['id'];

/** 落盘的凭据键（值里没有密码）。FX-2237j：主 + 备份两份，绝不因为一次恢复失败就丢登录。 */
const CRED_KEY = 'coros:credential';
const CRED_BACKUP_KEY = 'coros:credential:backup';

let session: CorosSession | null = null;

async function saveCredential(credential: Record<string, unknown>): Promise<void> {
  await kv.set(CRED_KEY, credential).catch(() => {});
  await kv.set(CRED_BACKUP_KEY, credential).catch(() => {});
}

async function readSavedCredential(): Promise<Record<string, unknown> | null> {
  const primary = await kv.get<Record<string, unknown>>(CRED_KEY);
  if (primary && primary.userId) return primary;
  const backup = await kv.get<Record<string, unknown>>(CRED_BACKUP_KEY);
  if (backup && backup.userId) {
    await kv.set(CRED_KEY, backup).catch(() => {});
    return backup;
  }
  return null;
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** 引擎舱是隐藏 WebView，启动时比 RN 慢一拍：等它就绪再恢复登录。 */
async function waitEngine(timeoutMs = 15000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isEngineReady()) return true;
    await sleep(200);
  }
  return isEngineReady();
}

function friendly(message: string): string {
  const text = String(message || '');
  /* FX-2237ap：引擎只给了错误码时也要说人话（1029 = 账号/密码不对，站长实测就是密码打错）。 */
  const code = (text.match(/\b(10\d\d|11\d\d)\b/) ?? [])[1] || '';
  if (code === '1029' || code === '1030' || code === '1031' || code === '1032') {
    return '账号或密码不对，请检查邮箱/手机号和密码后重试。';
  }
  if (code === '1028') return '这个账号还没有注册过高驰，请先在 COROS App 里注册。';
  if (/Failed to fetch|Network request failed|网络/i.test(text)) return '网络不通，请检查手机网络';
  if (/HTTP\s*\d+/i.test(text)) return `COROS 服务返回 ${(text.match(/HTTP\s*\d+/i) ?? ['HTTP 错误'])[0]}`;
  if (/账号|密码|account|password/i.test(text)) return `账号或密码不对（${text}）`;
  return text || '登录失败';
}

/**
 * FX-2200：把本机固化的高驰 accessToken 交给服务器，建立这个用户自己的服务器侧会话。
 * 官方模板 / 官方表盘目录需要它；没有引力号登录（401）时静默失败，等用户登录后再调。
 */
async function adoptBackend(): Promise<boolean> {
  try {
    const saved = await kv.get<Record<string, unknown>>(CRED_KEY);
    const userId = String(saved?.userId || "");
    const accessToken = String(saved?.accessToken || "");
    if (!userId || !accessToken) return false;
    const res = await corosUserAdopt(userId, accessToken, String(saved?.region || "cn"));
    return Boolean(res.ok && res.loggedIn);
  } catch {
    return false;
  }
}

export const auth = {
  isLoggedIn(): boolean {
    return session !== null;
  },

  current(): CorosSession | null {
    return session;
  },

  /** 有没有落盘过凭据（登录成功一次之后就应该一直为 true）。 */
  /** 官方目录报「高驰未登录/过期」时，UI 可以主动再绑定一次（需要引力号已登录）。 */
  adoptBackend,

  async hasSaved(): Promise<boolean> {
    return Boolean(await readSavedCredential());
  },

  async login(account: string, password: string, region: CorosRegion = 'cn'): Promise<CorosSession> {
    if (!account.trim() || !password) throw new Error('账号或密码不对（请把两个都填上）');
    try {
      const res = await callEngine('login', {account: account.trim(), password, region}, 30000);
      const userId = String(res.userId ?? '');
      if (!userId) throw new Error('登录返回里没有用户 ID');
      session = {userId, unit: Number(res.unit) || 0};
      /* 立刻固化：下次打开 App 不用再登。失败重试 3 次；仍失败也不影响本次使用。 */
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          const exported = await callEngine('exportCredential', {}, 15000);
          const credential = (exported?.credential ?? null) as Record<string, unknown> | null;
          if (credential && credential.userId) {
            await saveCredential(credential);
            break;
          }
        } catch {
          if (attempt < 2) await sleep(800);
        }
      }
      /* 顺手把这个用户的高驰会话交给服务器（官方模板目录要用）；没有引力号就跳过。 */
      void adoptBackend();
      return session;
    } catch (e) {
      throw new Error(friendly(e instanceof Error ? e.message : String(e)));
    }
  },

  /** 启动/回前台时恢复上次的登录；失败重试，**绝不因为一次失败删凭据**。 */
  async restore(): Promise<boolean> {
    if (session) return true;
    const saved = await readSavedCredential();
    if (!saved) return false;
    if (!(await waitEngine())) return false;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const res = await callEngine('restoreCredential', {credential: saved}, 20000);
        const userId = String(res.userId ?? saved.userId ?? '');
        if (!userId) throw new Error('恢复登录失败');
        session = {userId, unit: Number(res.unit) || 0};
        await saveCredential(saved);
        void adoptBackend();
        return true;
      } catch {
        if (attempt < 2) await sleep(1200);
      }
    }
    /* 凭据可能真的失效，但不清：用户下次手动登录会覆盖；保留才能避免“闪退一次就退登录”。 */
    return false;
  },

  async logout(): Promise<void> {
    session = null;
    await kv.remove(CRED_KEY).catch(() => {});
    await kv.remove(CRED_BACKUP_KEY).catch(() => {});
    try {
      await callEngine('forgetCredential', {}, 5000);
    } catch {
      /* 引擎没挂上也照样退出 */
    }
  },

  /** SystemBind 用：17 字节 profile（ble-account.buildBindProfile）。 */
  async profile(deviceName: string): Promise<Uint8Array> {
    /* 2026-12-15：session 还空着（重启后 restore 还没跑完 / 刚连上表就调用）不代表没登录 ——
       先用本机固化凭据恢复一次，真的没有才报 COROS_LOGIN_REQUIRED。 */
    if (!session) await this.restore().catch(() => false);
    if (!session) throw new Error('COROS_LOGIN_REQUIRED');
    return bindProfile(deviceName);
  },

  /** 手表挑战签名：返回可直接写回控制通道的完整 payload 字节。 */
  async signBytes(base: Uint8Array, challenge: Uint8Array, options?: {keyIdReported?: boolean}): Promise<Uint8Array> {
    if (!session) await this.restore().catch(() => false);
    if (!session) throw new Error('COROS_LOGIN_REQUIRED');
    const res = await callEngine(
      'sign',
      {
        base: encodeBase64(base),
        challenge: encodeBase64(challenge),
        ...(options?.keyIdReported ? {keyIdReported: true} : null),
      },
      20000,
    );
    const out = String(res.base64 ?? '');
    if (!out) throw new Error('签名失败：引擎没有返回 payload');
    return decodeBase64(out);
  },
};
