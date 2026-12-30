/**
 * auth.ts — COROS 账号（对齐 CorosLink 0.1.76 的「云会话」与「手表认证密钥」分离）。
 *
 * 站长 2026-12-16：「高驰账号管理 / 被挤下线 / 密钥保留逻辑完全照着 CorosLink 实现」。
 * CorosLink 的事实（study/coroslink-src/CorosLink-0.1.76/.../corosWatchfaceService.ts）：
 *   · 云端会话（userId / accessToken / region）与蓝牙认证密钥（RSA 私钥 + unit + dataCollectSwitch）
 *     是两份独立存储；
 *   · `logoutCorosWatchfaces()` 只清云端会话，**绝不删手表密钥**——退出/被踢后仍能蓝牙直连手表；
 *   · `forgetCorosWatchKey()` 才删手表密钥（云端会话仍保持登录）；
 *   · 换另一个账号登录时覆盖旧账号的密钥（旧账号的密钥不会留着）；
 *   · 登录返回 1115（账号已在别处登录）时用 checkStatus=0 重试一次拿 token（引擎里同口径）；
 *   · 密钥记录 savedAt / issuedAt / accountEmail / keyId，以及最近一次手表认证的
 *     lastUsed / problem（mismatch / rejected），管理页只展示摘要，不显示密钥材料；
 *   · 业务接口返回 1019（会话失效）只丢云端会话，手表密钥保留。
 *
 * 本机存储拆成：
 *   · `coros:watchKey`    + backup：手表认证密钥（没有 accessToken）
 *   · `coros:session`     ：云端会话（没有私钥）
 *   · `coros:watchKeyCheck`：最近一次手表认证结果（lastUsed / problem）
 * 旧版 `coros:credential`（主 + 备份，混在一起）首次读取时自动拆分并清理。
 *
 * 安全边界（如实写在这里，别自己骗自己）：
 *   · 密码与密码哈希**从不落盘**（登录成功当场丢弃），落盘的只有私钥与 accessToken；
 *   · 数据放在 App 私有目录（AsyncStorage），不经过我们的服务器、不会出现在日志里；
 *   · 设备被 root / 拿到备份时可能读到——这是「不再让用户反复登录」的代价。
 */
import {callEngine, isEngineReady} from '../engine/host/client';
import {requestEngineHost} from '../engine/host/mount';
import {logRuntime, maskAccount} from '../app/diagnostics/runtimeLog';
import {bindProfile} from '../engine/bridge';
import {decodeBase64, encodeBase64} from '../data/local/base64';
import {kv} from '../data/local/kv';
import {corosUserAdopt, corosUserLogout} from '../data/remote/corosAccount';

export type CorosSession = {userId: string; unit: number};

/**
 * 登录地区（2026-12-12，对着 CorosLink 的账号页）：
 * 高驰的账号分区域，登录请求要打到对应区域的域名。
 * 证据只有三个域名（CorosLink 桌面版 MOBILE_API_BASE_URLS / 我方 `src/coros/CorosAuth.mjs` 同一份）：
 *   us = api.coros.com（全球）、eu = apieu.coros.com（欧洲）、cn = apicn.coros.com（中国）。
 * C-LINK 手机端还有「新加坡」，但我们没有它的域名证据——按协议不猜，先不出现。
 */
export const COROS_LOGIN_REGIONS = [
  {id: 'cn', label: '中国'},
  {id: 'us', label: '全球'},
  {id: 'eu', label: '欧洲'},
] as const;

export type CorosRegion = (typeof COROS_LOGIN_REGIONS)[number]['id'];

export type CorosWatchKey = {
  userId: string;
  /** FX-2775：旧版本可能缺这两个字段；缺失保持 undefined，绝不补 0 去改手表设置。 */
  unit?: number;
  dataCollectSwitch?: number;
  /** FX-2822：字段由本次真实登录确认（含显式 0）才为 true；旧版落盘的 0 无此标记，一律拒绝写表。 */
  prefsTrusted?: boolean;
  accountType: number;
  privateKeyDer: string;
  /** 4 位十六进制 key ID（大写）；旧凭据可能为空，恢复时引擎会补算。 */
  keyId?: string;
  /** FX-2803：登录响应里同一账号的其他可读密钥（如 deviceList[] 里的表级密钥），
      按手表上报的 keyId 自动选用；不含任何主密钥。 */
  altKeys?: Array<{privateKeyDer: string; keyId: string; keyIdHex?: string; source?: string}>;
  accountEmail?: string;
  /** 本机保存时间（ms）。 */
  savedAt?: number;
  /** COROS 签发时间（ms，来自 userKey.createTime）。 */
  issuedAt?: number;
};

export type CorosCloudSession = {
  userId: string;
  accessToken: string;
  region: CorosRegion;
  accountEmail?: string;
  savedAt: number;
};

export type CorosWatchCheck = {
  lastUsed?: {at: number; watch: string; keyId: string};
  problem?: {at: number; watch: string; keyId: string; result: 'mismatch' | 'rejected'; watchKeyId?: string};
};

export type CorosAccountSummary = {
  /** 云端会话是否仍在（官方目录 / 同步用）。 */
  hasSession: boolean;
  /** 手表蓝牙认证密钥是否已保存（不依赖云端会话）。 */
  hasWatchKey: boolean;
  region?: CorosRegion;
  /** 脱敏账号（如 ru•••@example.com / •••• 1234）。 */
  accountEmail?: string;
  accountIdTail?: string;
  keyId?: string;
  savedAt?: number;
  issuedAt?: number;
  sessionSavedAt?: number;
  lastUsed?: {at: number; watch: string};
  problem?: {at: number; watch: string; result: 'mismatch' | 'rejected'; watchKeyId?: string};
};

/** 旧版混合凭据键（保留名字用于一次性迁移/清理）。 */
const CRED_KEY = 'coros:credential';
const CRED_BACKUP_KEY = 'coros:credential:backup';
const WATCH_KEY = 'coros:watchKey';
const WATCH_KEY_BACKUP = 'coros:watchKey:backup';
const SESSION_KEY = 'coros:session';
const CHECK_KEY = 'coros:watchKeyCheck';

let session: CorosSession | null = null;
let watchKey: CorosWatchKey | null = null;
let cloudSession: CorosCloudSession | null = null;
let keyCheck: CorosWatchCheck = {};
/* FX-2320：所有页面共用同一份「高驰已登录」状态。登录 / 恢复 / 退出时通知 UI。 */
const authListeners = new Set<() => void>();
function notifyAuth(): void {
  for (const listener of [...authListeners]) {
    try {
      listener();
    } catch {
      /* 单个订阅者异常不影响其它页面 */
    }
  }
}
let authEpoch = 0;
let restorePromise: Promise<boolean> | null = null;
let adoptPromise: Promise<boolean> | null = null;

function normalizeRegion(value: unknown): CorosRegion {
  return value === 'us' || value === 'eu' || value === 'cn' ? value : 'cn';
}

function normalizeKeyId(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return (value & 0xffff).toString(16).toUpperCase().padStart(4, '0');
  }
  const text = String(value ?? '').trim();
  if (/^[0-9A-Fa-f]{4}$/.test(text)) return text.toUpperCase();
  if (/^\d+$/.test(text)) {
    const n = Number(text);
    if (Number.isSafeInteger(n)) return (n & 0xffff).toString(16).toUpperCase().padStart(4, '0');
  }
  return '';
}

function maskEmail(email: unknown): string | undefined {
  const text = String(email ?? '').trim();
  if (!text) return undefined;
  const at = text.indexOf('@');
  if (at > 0) {
    const local = text.slice(0, at);
    return `${local.slice(0, local.length > 2 ? 2 : 1)}•••@${text.slice(at + 1)}`;
  }
  if (/^\+?\d{5,}$/.test(text)) return `••• ${text.slice(-4)}`;
  if (/^[^@\s]+@[^@\s]+$/.test(text)) return text;
  return text.length > 2 ? `${text.slice(0, 1)}•••` : text;
}

function validUnit(value: unknown): value is number {
  return value === 0 || value === 1;
}

function validDataCollectSwitch(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
}

function sanitizeWatchKey(src: unknown): CorosWatchKey | null {
  if (!src || typeof src !== 'object') return null;
  const raw = src as Record<string, unknown>;
  const userId = String(raw.userId ?? '').trim();
  const privateKeyDer = String(raw.privateKeyDer ?? '').trim();
  if (!userId || !privateKeyDer) return null;
  const keyId = normalizeKeyId(raw.keyId ?? raw.keyIdHex ?? raw.keyIdNum);
  const savedAt = Number(raw.savedAt);
  const issuedAt = Number(raw.issuedAt);
  const accountEmail = typeof raw.accountEmail === 'string' && raw.accountEmail.trim() ? raw.accountEmail.trim() : null;
  const altKeys: NonNullable<CorosWatchKey['altKeys']> = [];
  if (Array.isArray(raw.altKeys)) {
    for (const item of raw.altKeys.slice(0, 8)) {
      if (!item || typeof item !== 'object') continue;
      const it = item as Record<string, unknown>;
      const altDer = String(it.privateKeyDer ?? '').trim();
      const altId = normalizeKeyId(it.keyId ?? it.keyIdHex);
      if (!altDer || !altId || altId === keyId || altKeys.some(k => k.keyId === altId)) continue;
      altKeys.push({privateKeyDer: altDer, keyId: altId, keyIdHex: altId, ...(typeof it.source === 'string' && it.source ? {source: it.source.slice(0, 120)} : null)});
    }
  }
  const prefsTrusted = raw.prefsTrusted === true;
  return {
    userId,
    ...(validUnit(raw.unit) ? {unit: raw.unit} : null),
    /* FX-2822：旧版把缺失的 dataCollectSwitch 落盘成 0；没有 prefsTrusted 标记的 0 不再信任，
       丢弃后 buildBindProfile 会报“缺少数据采集开关”并要求重新登录，而不是继续写 0。 */
    ...(validDataCollectSwitch(raw.dataCollectSwitch) && (raw.dataCollectSwitch !== 0 || prefsTrusted) ? {dataCollectSwitch: raw.dataCollectSwitch} : null),
    ...(prefsTrusted ? {prefsTrusted: true} : null),
    accountType: Number(raw.accountType) || 2,
    privateKeyDer,
    ...(keyId ? {keyId} : null),
    ...(altKeys.length ? {altKeys} : null),
    ...(accountEmail ? {accountEmail} : null),
    ...(Number.isFinite(savedAt) && savedAt > 0 ? {savedAt} : null),
    ...(Number.isFinite(issuedAt) && issuedAt > 0 ? {issuedAt} : null),
  };
}

function sanitizeCloudSession(src: unknown): CorosCloudSession | null {
  if (!src || typeof src !== 'object') return null;
  const raw = src as Record<string, unknown>;
  const userId = String(raw.userId ?? '').trim();
  const accessToken = String(raw.accessToken ?? '').trim();
  if (!userId || !accessToken) return null;
  const savedAt = Number(raw.savedAt);
  return {
    userId,
    accessToken,
    region: normalizeRegion(raw.region),
    ...(typeof raw.accountEmail === 'string' && raw.accountEmail.trim() ? {accountEmail: raw.accountEmail.trim()} : null),
    savedAt: Number.isFinite(savedAt) && savedAt > 0 ? savedAt : Date.now(),
  };
}

function sanitizeCheck(raw: unknown): CorosWatchCheck {
  if (!raw || typeof raw !== 'object') return {};
  const src = raw as Record<string, any>;
  const entry = (v: any) => {
    if (!v || typeof v !== 'object') return undefined;
    const at = Number(v.at);
    const watch = typeof v.watch === 'string' ? v.watch.slice(0, 128) : '';
    const keyId = normalizeKeyId(v.keyId);
    if (!Number.isFinite(at) || at <= 0 || !watch || !keyId) return undefined;
    return {at, watch, keyId};
  };
  const lastUsed = entry(src.lastUsed);
  const problemRaw = entry(src.problem);
  const result = src.problem?.result === 'mismatch' || src.problem?.result === 'rejected' ? src.problem.result : null;
  const watchKeyId = normalizeKeyId(src.problem?.watchKeyId);
  return {
    ...(lastUsed ? {lastUsed} : null),
    ...(problemRaw && result
      ? {problem: {...problemRaw, result, ...(result === 'mismatch' && watchKeyId ? {watchKeyId} : null)}}
      : null),
  };
}

function watchKeyFromCredential(credential: Record<string, unknown> | null): CorosWatchKey | null {
  return sanitizeWatchKey(credential);
}

function cloudSessionFromCredential(credential: Record<string, unknown> | null): CorosCloudSession | null {
  return sanitizeCloudSession(credential);
}

/**
 * FX-2791：写入必须「写进去 + 读得回来」才算固化。
 * 以前 `kv.set` 吞掉所有异常，调用方以为已经落盘，实际可能根本没写成功；
 * 用户把 App 从后台一划掉，内存里的密钥没了、磁盘也没有 ⇒ 登录凭空消失。
 * 这里对主/备份都做读回校验 + 退避重试；任意一份读回一致就能被 loadStoredState 恢复。
 */
async function saveWatchKey(key: CorosWatchKey): Promise<boolean> {
  const expected = JSON.stringify(key);
  let primaryOk = false;
  let backupOk = false;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (!primaryOk) {
      await kv.set(WATCH_KEY, key);
      primaryOk = (await kv.raw(WATCH_KEY)) === expected;
    }
    if (!backupOk) {
      await kv.set(WATCH_KEY_BACKUP, key);
      backupOk = (await kv.raw(WATCH_KEY_BACKUP)) === expected;
    }
    if (primaryOk && backupOk) return true;
    if (attempt < 3) await sleep(200 * (attempt + 1));
  }
  return primaryOk || backupOk;
}

async function saveCloudSession(cloud: CorosCloudSession): Promise<boolean> {
  const expected = JSON.stringify(cloud);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await kv.set(SESSION_KEY, cloud);
    if ((await kv.raw(SESSION_KEY)) === expected) return true;
    if (attempt < 3) await sleep(200 * (attempt + 1));
  }
  return false;
}

/** 兼容旧测试/旧调用：把一包凭据拆成手表密钥 + 云端会话分别落盘（不写混合键）。 */
async function saveCredential(credential: Record<string, unknown>): Promise<{watchKey: boolean; cloud: boolean}> {
  const wk = watchKeyFromCredential(credential);
  const cs = cloudSessionFromCredential(credential);
  let watchKeySaved = true;
  let cloudSaved = true;
  if (wk) {
    watchKey = wk;
    session = {userId: wk.userId, unit: wk.unit ?? 0};
    watchKeySaved = await saveWatchKey(wk);
  }
  if (cs) {
    cloudSession = cs;
    cloudSaved = await saveCloudSession(cs);
  }
  if (watchKeySaved && cloudSaved) {
    await kv.remove(CRED_KEY).catch(() => {});
    await kv.remove(CRED_BACKUP_KEY).catch(() => {});
  }
  return {watchKey: watchKeySaved, cloud: cloudSaved};
}

/**
 * 读取两份独立存储；老版混合凭据只在第一次读到新键缺失时迁移一次，然后清掉旧键。
 * 不同账号的手表密钥与云端会话不许并存（对齐 CorosLink：另一账号的 session 先退出）。
 */
async function loadStoredState(): Promise<{watchKey: CorosWatchKey | null; cloudSession: CorosCloudSession | null}> {
  let wk = sanitizeWatchKey(await kv.get(WATCH_KEY));
  if (!wk) {
    const backup = sanitizeWatchKey(await kv.get(WATCH_KEY_BACKUP));
    if (backup) {
      wk = backup;
      await kv.set(WATCH_KEY, backup).catch(() => {});
    }
  }
  let cs = sanitizeCloudSession(await kv.get(SESSION_KEY));
  if (!wk) {
    const primary = await kv.get<Record<string, unknown>>(CRED_KEY);
    const backup = primary && primary.userId ? null : await kv.get<Record<string, unknown>>(CRED_BACKUP_KEY);
    const legacy = primary && primary.userId ? primary : backup && backup.userId ? backup : null;
    if (legacy) {
      const splitKey = watchKeyFromCredential(legacy);
      const splitSession = cloudSessionFromCredential(legacy);
      if (splitKey) {
        wk = splitKey;
        await saveWatchKey(splitKey);
      }
      if (!cs && splitSession) {
        cs = splitSession;
        await saveCloudSession(splitSession);
      }
      await kv.remove(CRED_KEY).catch(() => {});
      await kv.remove(CRED_BACKUP_KEY).catch(() => {});
    }
  }
  if (wk && cs && wk.userId !== cs.userId) {
    /* 一个账号的密钥不跟另一个账号的云端会话并排（CorosLink saveRestoredCorosWatchKey 同口径）。 */
    cs = null;
    await kv.remove(SESSION_KEY).catch(() => {});
  }
  return {watchKey: wk, cloudSession: cs};
}

async function readSavedCredential(): Promise<Record<string, unknown> | null> {
  const stored = await loadStoredState();
  const wk = stored.watchKey;
  const cs = stored.cloudSession;
  if (!wk && !cs) return null;
  return {
    ...(wk
      ? {
          userId: wk.userId,
          ...(validUnit(wk.unit) ? {unit: wk.unit} : null),
          ...(validDataCollectSwitch(wk.dataCollectSwitch) ? {dataCollectSwitch: wk.dataCollectSwitch} : null),
          ...(wk.prefsTrusted === true ? {prefsTrusted: true} : null),
          accountType: wk.accountType,
          privateKeyDer: wk.privateKeyDer,
          ...(wk.keyId ? {keyId: wk.keyId, keyIdHex: wk.keyId} : null),
          ...(wk.altKeys?.length ? {altKeys: wk.altKeys} : null),
          ...(wk.accountEmail ? {accountEmail: wk.accountEmail} : null),
          ...(wk.savedAt ? {savedAt: wk.savedAt} : null),
          ...(wk.issuedAt ? {issuedAt: wk.issuedAt} : null),
        }
      : null),
    ...(cs
      ? {
          userId: cs.userId,
          accessToken: cs.accessToken,
          region: cs.region,
          savedAt: cs.savedAt,
          ...(cs.accountEmail && !wk?.accountEmail ? {accountEmail: cs.accountEmail} : null),
        }
      : null),
  } as Record<string, unknown>;
}

async function readKeyCheck(): Promise<CorosWatchCheck> {
  return sanitizeCheck(await kv.get<CorosWatchCheck>(CHECK_KEY).catch(() => null));
}

/** 兼容当前线上旧引擎：没有 clearSession/forgetWatchKey 时用 forget + restore 达到同样分离效果。 */
async function syncEngineAfterSplit(key: CorosWatchKey | null, cloud: CorosCloudSession | null): Promise<void> {
  try {
    await callEngine('forgetCredential', {}, 5000);
    if (key) {
      await callEngine(
        'restoreCredential',
        {
          credential: {
            userId: key.userId,
            ...(validUnit(key.unit) ? {unit: key.unit} : null),
            ...(validDataCollectSwitch(key.dataCollectSwitch) ? {dataCollectSwitch: key.dataCollectSwitch} : null),
            ...(key.prefsTrusted === true ? {prefsTrusted: true} : null),
            accountType: key.accountType,
            privateKeyDer: key.privateKeyDer,
            ...(key.altKeys?.length ? {altKeys: key.altKeys} : null),
            accessToken: '',
            region: cloud?.region || 'cn',
            ...(key.issuedAt ? {issuedAt: key.issuedAt} : null),
          },
        },
        5000,
      );
    } else if (cloud) {
      /* 新引擎支持只恢复云端会话；旧引擎会立即返回「凭据不可用」，忽略即可（本机云端会话/服务端会话仍在）。 */
      await callEngine(
        'restoreCredential',
        {credential: {userId: cloud.userId, accessToken: cloud.accessToken, region: cloud.region}},
        5000,
      ).catch(() => {});
    }
  } catch {
    /* 引擎没挂上也照样保持本机两份存储的语义 */
  }
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/**
 * 引擎舱是隐藏 WebView，启动时比 RN 慢一拍：等它就绪再恢复登录。
 * FX-2320：引擎舱是按需挂载的（EngineHost 只有第一次 callEngine 才创建 WebView）——
 * 旧实现只轮询 isEngineReady() 却不请求挂载，冷启动永远等不到 ready ⇒ restore 必然失败。
 * 现在先 requestEngineHost() 再等 ready。
 */
async function waitEngine(timeoutMs = 60000): Promise<boolean> {
  requestEngineHost();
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
  if (code === '1115') return '账号在别处登录的会话冲突还在，请稍后再试一次（或先在 COROS App 里操作后重试）。';
  if (/引擎初始化失败|登录模块未加载/.test(text)) {
    const detail = text.replace(/^.*?(引擎初始化失败：|登录模块未加载：)/, "").trim();
    return `登录模块还没准备好${detail ? `（${detail}）` : ""}，请再点一次「登录高驰」；仍不行就彻底关闭 App 重开。`;
  }
  if (/Failed to fetch|Network request failed|网络/i.test(text)) return '网络不通，请检查手机网络';
  if (/HTTP\s*\d+/i.test(text)) return `COROS 服务返回 ${(text.match(/HTTP\s*\d+/i) ?? ['HTTP 错误'])[0]}`;
  if (/账号|密码|account|password/i.test(text)) return `账号或密码不对（${text}）`;
  return text || '登录失败';
}

/**
 * FX-2200：把本机固化的高驰 accessToken 交给服务器，建立这个用户自己的服务器侧会话。
 * 官方模板 / 官方表盘目录需要它；没有引力号登录（401）时静默失败，等用户登录后再调。
 */
function credentialForEngine(wk: CorosWatchKey | null, cs: CorosCloudSession | null): Record<string, unknown> {
  return {
    userId: wk?.userId || cs?.userId || '',
    ...(wk && validUnit(wk.unit) ? {unit: wk.unit} : null),
    ...(wk && validDataCollectSwitch(wk.dataCollectSwitch) ? {dataCollectSwitch: wk.dataCollectSwitch} : null),
    ...(wk?.prefsTrusted === true ? {prefsTrusted: true} : null),
    accountType: wk?.accountType ?? 2,
    privateKeyDer: wk?.privateKeyDer || '',
    ...(wk?.altKeys?.length ? {altKeys: wk.altKeys} : null),
    accessToken: cs?.accessToken || '',
    region: cs?.region || 'cn',
    ...(wk?.issuedAt ? {issuedAt: wk.issuedAt} : null),
  };
}

/**
 * 引擎舱（隐藏 WebView）重载/崩溃后内存里的 CRED 会丢，但 JS 这边 session/watchKey 还在：
 * 不上报「没登录」就不会再走 restore()，于是每次签名都报「还没有登录 COROS 账号」并又被翻成
 * 「绑定了另一个高驰账号」。签名/取 profile 失败时用本机固化的密钥把引擎重新灌一次再重试。
 */
async function reseedEngineCredential(): Promise<boolean> {
  const wk = watchKey;
  if (!wk?.privateKeyDer) return false;
  const stored = await loadStoredState().catch(() => ({watchKey: null, cloudSession: null}));
  const cs = cloudSession ?? stored.cloudSession;
  if (!(await waitEngine())) return false;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const saved = credentialForEngine(wk, cs);
      const res = await callEngine('restoreCredential', {credential: saved}, 20000);
      const userId = String(res.userId ?? saved.userId ?? '');
      if (!userId) throw new Error('恢复手表密钥失败');
      const restoredKeyId = normalizeKeyId(res.keyIdHex ?? res.keyId);
      watchKey = {...wk, ...(restoredKeyId ? {keyId: restoredKeyId} : null)};
      session = {userId: watchKey.userId, unit: watchKey.unit ?? 0};
      if (watchKey.keyId && watchKey.keyId !== wk.keyId) await saveWatchKey(watchKey);
      return true;
    } catch {
      if (attempt === 0) await sleep(600);
    }
  }
  return false;
}

const ENGINE_CREDENTIAL_LOST = /还没有登录\s*COROS|没有登录\s*COROS|not logged|未登录|引擎舱加载失败|引擎舱还没挂上/i;

async function adoptBackendOnce(): Promise<boolean> {
  try {
    const saved = await readSavedCredential();
    const userId = String(saved?.userId || "");
    const accessToken = String(saved?.accessToken || "");
    /* FX-2791：优先用内存里刚登录/恢复的会话；落盘写失败时也能把服务器会话建起来。 */
    if (watchKey || cloudSession) {
      const memoryUserId = String(watchKey?.userId || cloudSession?.userId || userId);
      const memoryToken = String(cloudSession?.accessToken || accessToken);
      const memoryRegion = String(cloudSession?.region || saved?.region || "cn");
      if (!memoryUserId || !memoryToken) return false;
      const memoryRes = await corosUserAdopt(memoryUserId, memoryToken, memoryRegion);
      return Boolean(memoryRes.ok && memoryRes.loggedIn);
    }
    const res = await corosUserAdopt(userId, accessToken, String(saved?.region || "cn"));
    return Boolean(res.ok && res.loggedIn);
  } catch {
    return false;
  }
}

/** 把本机高驰密钥对应的 accessToken 同步给服务器（官方模板 / 官方表盘目录用）；并发调用共用一份。 */
async function adoptBackend(): Promise<boolean> {
  if (adoptPromise) return adoptPromise;
  const run = adoptBackendOnce();
  adoptPromise = run;
  void run.finally(() => {
    if (adoptPromise === run) adoptPromise = null;
  });
  return run;
}

/**
 * FX-2791：把引擎舱里当前有效的账号凭据再次安全落盘（导出 + 读回校验）。
 * 登录时落盘失败、切后台/回前台时都会调它；只允许覆盖同一账号，避免旧会话盖掉新登录。
 */
async function persistCurrentCredential(): Promise<boolean> {
  if (!session && !watchKey && !cloudSession) return false;
  const epoch = authEpoch;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const exported = await callEngine('exportCredential', {}, 15000);
      if (epoch !== authEpoch) return false;
      const credential = (exported?.credential ?? null) as Record<string, unknown> | null;
      if (!credential || !credential.userId) throw new Error('没有可固化的高驰凭据');
      const exportedUserId = String(credential.userId);
      if (watchKey && watchKey.userId !== exportedUserId) return false;
      if (cloudSession && cloudSession.userId !== exportedUserId) return false;
      const full = {
        ...credential,
        accountEmail: watchKey?.accountEmail || cloudSession?.accountEmail || credential.accountEmail,
        savedAt: watchKey?.savedAt || cloudSession?.savedAt || Date.now(),
        region: normalizeRegion(credential.region || cloudSession?.region || 'cn'),
      };
      if (epoch !== authEpoch) return false;
      const saved = await saveCredential(full);
      if (saved.watchKey && (!credential.accessToken || saved.cloud)) return true;
    } catch {
      /* 引擎还没挂上/正在重载：退避后再试 */
    }
    if (attempt < 2) await sleep(800);
  }
  return false;
}

export const auth = {
  /** 订阅高驰登录态变化（React 的 useCorosLoggedIn）。 */
  subscribe(fn: () => void): () => void {
    authListeners.add(fn);
    return () => {
      authListeners.delete(fn);
    };
  },

  /** 蓝牙认证是否可用（有手表密钥就算；退出云端会话不会让它变 false）。 */
  getSnapshot(): boolean {
    return session !== null;
  },

  isLoggedIn(): boolean {
    return session !== null;
  },

  current(): CorosSession | null {
    return session;
  },

  /** 云端会话是否仍在（官方目录 / 模板同步用）。 */
  hasCloudSession(): boolean {
    return Boolean(cloudSession?.accessToken);
  },

  /** 当前手表密钥的 4 位 key ID（大写；没有密钥返回空串）。 */
  keyIdHex(): string {
    return watchKey?.keyId || '';
  },

  /** FX-2803：当前账号可用来认证这只表的所有密钥编号（主密钥 + 登录响应里的备用密钥）。 */
  keyIdsHex(): string[] {
    const ids: string[] = [];
    if (watchKey?.keyId) ids.push(watchKey.keyId);
    for (const item of watchKey?.altKeys ?? []) {
      if (item.keyId && !ids.includes(item.keyId)) ids.push(item.keyId);
    }
    return ids;
  },

  /** 有没有落盘过凭据（手表密钥或云端会话任一即可）。 */
  /** 官方目录报「高驰未登录/过期」时，UI 可以主动再绑定一次（需要引力号已登录）。 */
  adoptBackend,

  /** FX-2791：切后台/回前台时把当前高驰凭据再校验落盘一次（防止写盘偶发失败后进程被杀丢登录）。 */
  async flushCredential(): Promise<boolean> {
    if (!session && !watchKey && !cloudSession) return false;
    return persistCurrentCredential();
  },

  async hasSaved(): Promise<boolean> {
    const stored = await loadStoredState();
    return Boolean(stored.watchKey || stored.cloudSession);
  },

  /** 管理页 / 设置页只读摘要：不返回任何私钥或 accessToken。 */
  getSummary(): CorosAccountSummary {
    const wk = watchKey;
    const cs = cloudSession;
    const keyId = wk?.keyId || '';
    const lastUsed = keyCheck.lastUsed && keyCheck.lastUsed.keyId === keyId ? keyCheck.lastUsed : undefined;
    const problem = keyCheck.problem && keyCheck.problem.keyId === keyId ? keyCheck.problem : undefined;
    const accountIdTail = (wk?.userId || cs?.userId || '').slice(-4);
    const masked = maskEmail(wk?.accountEmail || cs?.accountEmail);
    return {
      hasSession: Boolean(cs?.accessToken),
      hasWatchKey: Boolean(wk),
      ...(cs?.region ? {region: cs.region} : null),
      ...(masked ? {accountEmail: masked} : null),
      ...(accountIdTail ? {accountIdTail} : null),
      ...(keyId ? {keyId} : null),
      ...(wk?.savedAt ? {savedAt: wk.savedAt} : null),
      ...(wk?.issuedAt ? {issuedAt: wk.issuedAt} : null),
      ...(cs?.savedAt ? {sessionSavedAt: cs.savedAt} : null),
      ...(lastUsed ? {lastUsed: {at: lastUsed.at, watch: lastUsed.watch}} : null),
      ...(problem
        ? {
            problem: {
              at: problem.at,
              watch: problem.watch,
              result: problem.result,
              ...(problem.watchKeyId ? {watchKeyId: problem.watchKeyId} : null),
            },
          }
        : null),
    };
  },

  async login(account: string, password: string, region: CorosRegion = 'cn'): Promise<CorosSession> {
    if (!account.trim() || !password) throw new Error('账号或密码不对（请把两个都填上）');
    const loginStarted = Date.now();
    logRuntime('login', 'start', {
      account: maskAccount(account),
      region,
      engineReady: isEngineReady(),
      accountLength: account.trim().length,
      passwordLength: password.length,
    });
    try {
      const res = await callEngine('login', {account: account.trim(), password, region}, 30000);
      logRuntime('login', 'engine-login-ok', {elapsedMs: Date.now() - loginStarted, userId: String(res.userId ?? '')});
      let loginKeyIdLogged = false;
      const userId = String(res.userId ?? '');
      if (!userId) throw new Error('登录返回里没有用户 ID');
      const epoch = ++authEpoch;
      session = {userId, unit: validUnit(res.unit) ? res.unit : 0};
      const now = Date.now();
      const accountEmail = account.trim();
      const previousUserId = watchKey?.userId || '';
      let savedForCurrent = false;
      let cloudSavedForCurrent = false;
      /* 立刻固化：下次打开 App 不用再登。导出 + 落盘都读回校验；任一失败会重试/后台补写。 */
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          const exported = await callEngine('exportCredential', {}, 15000);
          const credential = (exported?.credential ?? null) as Record<string, unknown> | null;
          if (!loginKeyIdLogged) {
            loginKeyIdLogged = true;
            logRuntime('login', 'credential-export', {
              keyId: String(exported?.keyIdHex ?? credential?.keyIdHex ?? credential?.keyId ?? '') || 'unknown',
              altKeyIds: credential && Array.isArray(credential.altKeys) ? credential.altKeys.map((k: any) => String(k?.keyIdHex ?? k?.keyId ?? '')).filter(Boolean) : [],
              hasPrivateKey: Boolean(credential?.privateKeyDer),
            });
          }
          if (credential && credential.userId) {
            const full = {
              ...credential,
              accountEmail,
              savedAt: now,
              region: normalizeRegion(credential.region || region),
            };
            if (epoch === authEpoch) {
              const saved = await saveCredential(full);
              savedForCurrent = saved.watchKey;
              cloudSavedForCurrent = saved.cloud;
              if (savedForCurrent && (!credential.accessToken || cloudSavedForCurrent)) break;
            }
          }
        } catch {
          /* 下面统一退避重试 */
        }
        if (attempt < 2) await sleep(800);
      }
      if (epoch === authEpoch) {
        /* 换账号登录：旧账号的手表密钥已经被覆盖（saveCredential）；它不会留在新账号旁边。
           若导出/落盘失败且换了账号，宁可删掉旧账号的落盘密钥（本次运行仍可凭引擎内存里的新密钥使用）。 */
        if (previousUserId && previousUserId !== userId) {
          keyCheck = {};
          await kv.remove(CHECK_KEY).catch(() => {});
          if (!savedForCurrent) {
            watchKey = null;
            await kv.remove(WATCH_KEY).catch(() => {});
            await kv.remove(WATCH_KEY_BACKUP).catch(() => {});
          }
        }
        /* 即使 export 全部失败，也先用登录返回值建立云端会话（密钥仍在引擎内存里）。 */
        if (!cloudSession || cloudSession.userId !== userId) {
          cloudSession = {userId, accessToken: '', region: normalizeRegion(region), accountEmail, savedAt: now};
        }
        notifyAuth();
        /* 落盘没被读回确认时绝不假装成功：立即后台补写，回前台/退后台还会再刷一次。 */
        if (!savedForCurrent || !cloudSavedForCurrent) {
          void persistCurrentCredential().catch(() => false);
        }
      }
      /* 顺手把这个用户的高驰会话交给服务器（官方模板目录要用）；没有引力号就跳过。 */
      void adoptBackend();
      logRuntime('login', 'success', {elapsedMs: Date.now() - loginStarted});
      return session;
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      const msg = friendly(raw);
      logRuntime('login', 'failed', {
        rawMessage: raw,
        friendlyMessage: msg,
        elapsedMs: Date.now() - loginStarted,
      });
      throw new Error(msg);
    }
  },

  /** 启动/回前台时恢复上次的登录；失败重试，**绝不因为一次失败删凭据**。并发调用共用一份恢复。 */
  async restore(): Promise<boolean> {
    if (session && watchKey) return true;
    if (restorePromise) return restorePromise;
    const epoch = authEpoch;
    const run = (async (): Promise<boolean> => {
      const stored = await loadStoredState();
      const wk = stored.watchKey;
      const cs = stored.cloudSession;
      if (!wk && !cs) return false;
      if (!(await waitEngine())) return false;
      const saved = credentialForEngine(wk, cs);
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          if (epoch !== authEpoch) return session !== null;
          const res = await callEngine('restoreCredential', {credential: saved}, 20000);
          const userId = String(res.userId ?? saved.userId ?? '');
          if (!userId) throw new Error('恢复登录失败');
          if (epoch !== authEpoch) return session !== null;
          const restoredKeyId = normalizeKeyId(res.keyIdHex ?? res.keyId);
          watchKey = wk ? {...wk, ...(restoredKeyId ? {keyId: restoredKeyId} : null)} : null;
          cloudSession = cs;
          session = watchKey ? {userId: watchKey.userId, unit: watchKey.unit ?? 0} : null;
          keyCheck = await readKeyCheck();
          if (watchKey) await saveWatchKey(watchKey);
          notifyAuth();
          void adoptBackend();
          return true;
        } catch {
          if (attempt < 2) await sleep(1200);
        }
      }
      /* 凭据可能真的失效，但不清：用户下次手动登录会覆盖；保留才能避免“闪退一次就退登录”。 */
      return false;
    })();
    restorePromise = run;
    try {
      return await run;
    } finally {
      if (restorePromise === run) restorePromise = null;
    }
  },

  /**
   * 退出高驰账号 = CorosLink `logoutCorosWatchfaces()`：只清云端会话，
   * **保留手表认证密钥**（仍可蓝牙直连手表 / 读槽位 / 装表）。
   */
  async logout(): Promise<void> {
    authEpoch += 1;
    const keptKey = watchKey;
    cloudSession = null;
    notifyAuth();
    await kv.remove(SESSION_KEY).catch(() => {});
    await kv.remove(CRED_KEY).catch(() => {});
    await kv.remove(CRED_BACKUP_KEY).catch(() => {});
    await corosUserLogout().catch(() => {});
    await syncEngineAfterSplit(keptKey, null);
  },

  /** 被挤下线 / 会话失效：只丢云端会话，保留手表密钥（与 logout 同口径，不再请求服务器）。 */
  async dropCloudSession(): Promise<void> {
    authEpoch += 1;
    const keptKey = watchKey;
    cloudSession = null;
    notifyAuth();
    await kv.remove(SESSION_KEY).catch(() => {});
    await syncEngineAfterSplit(keptKey, null);
  },

  /** FX-2801：诊断导出用（只含状态与 keyId 校验摘要，绝不导出私钥/token/密码）。 */
  getDiagnostics(): Record<string, unknown> {
    try {
      return {
        loggedIn: Boolean(session),
        cloudSession: Boolean(cloudSession),
        hasWatchKey: Boolean(watchKey),
        keyIdHex: keyCheck.lastUsed?.keyId || keyCheck.problem?.keyId || '',
        watchKeyStoredId: watchKey?.keyId || '',
        keyCandidates: [
          ...(watchKey?.keyId ? [watchKey.keyId] : []),
          ...(watchKey?.altKeys ?? []).map(k => k.keyId).filter(Boolean),
        ],
        keyCheck: keyCheck ? JSON.parse(JSON.stringify(keyCheck)) : {},
        authEpoch,
        region: cloudSession?.region || '',
        accountEmail: maskEmail(watchKey?.accountEmail || cloudSession?.accountEmail) || '',
        accountIdTail: session?.userId ? String(session.userId).slice(-4) : (cloudSession?.userId ? String(cloudSession.userId).slice(-4) : ''),
        unit: session?.unit ?? watchKey?.unit ?? null,
        dataCollectSwitch: watchKey?.dataCollectSwitch ?? null,
        watchKeySavedAt: watchKey?.savedAt || 0,
        watchKeyIssuedAt: watchKey?.issuedAt || 0,
        cloudSessionSavedAt: cloudSession?.savedAt || 0,
        altKeyCount: watchKey?.altKeys?.length || 0,
        altKeyIds: (watchKey?.altKeys ?? []).map(k => k.keyId).filter(Boolean),
        restorePending: Boolean(restorePromise),
      };
    } catch (error) {
      return {error: String((error as {message?: unknown})?.message || error)};
    }
  },

  /**
   * 移除手表密钥 = CorosLink `forgetCorosWatchKey()`：只删私钥 + 认证检查记录，
   * 云端会话保持登录；下次登录会重新保存一把密钥。
   */
  async forgetWatchKey(): Promise<void> {
    authEpoch += 1;
    const keptCloud = cloudSession;
    watchKey = null;
    session = null;
    keyCheck = {};
    notifyAuth();
    await kv.remove(WATCH_KEY).catch(() => {});
    await kv.remove(WATCH_KEY_BACKUP).catch(() => {});
    await kv.remove(CHECK_KEY).catch(() => {});
    await kv.remove(CRED_KEY).catch(() => {});
    await kv.remove(CRED_BACKUP_KEY).catch(() => {});
    await syncEngineAfterSplit(null, keptCloud);
  },

  /**
   * 记录一次手表认证结果（CorosLink `nextWatchKeyCheck`）：
   * ok 清 problem 并写 lastUsed；mismatch / rejected 只写 problem。
   * 只保存摘要，不保存任何密钥材料。
   */
  async recordWatchKeyCheck(outcome: 'ok' | 'mismatch' | 'rejected', watch: string, watchKeyId?: string): Promise<void> {
    const keyId = watchKey?.keyId || '';
    if (!keyId) return;
    const at = Date.now();
    const name = String(watch || 'COROS watch').slice(0, 128);
    if (outcome === 'ok') {
      keyCheck = {lastUsed: {at, watch: name, keyId}};
    } else {
      const watchId = normalizeKeyId(watchKeyId);
      keyCheck = {
        ...keyCheck,
        problem: {
          at,
          watch: name,
          keyId,
          result: outcome,
          ...(outcome === 'mismatch' && watchId ? {watchKeyId: watchId} : null),
        },
      };
    }
    await kv.set(CHECK_KEY, keyCheck).catch(() => {});
    notifyAuth();
  },

  /** SystemBind 用：17 字节 profile（ble-account.buildBindProfile）。 */
  async profile(deviceName: string): Promise<Uint8Array> {
    /* 2026-12-15：session 还空着（重启后 restore 还没跑完 / 刚连上表就调用）不代表没登录——
       先用本机固化凭据恢复一次，真的没有才报 COROS_LOGIN_REQUIRED。 */
    if (!session) await this.restore().catch(() => false);
    if (!session) throw new Error('COROS_LOGIN_REQUIRED');
    try {
      return await bindProfile(deviceName);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!ENGINE_CREDENTIAL_LOST.test(msg) || !(await reseedEngineCredential())) throw e;
      return await bindProfile(deviceName);
    }
  },

  /** 手表挑战签名：返回可直接写回控制通道的完整 payload 字节。 */
  async signBytes(base: Uint8Array, challenge: Uint8Array): Promise<Uint8Array> {
    if (!session) await this.restore().catch(() => false);
    if (!session) throw new Error('COROS_LOGIN_REQUIRED');
    const signOnce = () => callEngine(
      'sign',
      {
        base: encodeBase64(base),
        challenge: encodeBase64(challenge),
      },
      20000,
    );
    let res: Record<string, unknown>;
    try {
      res = await signOnce();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!ENGINE_CREDENTIAL_LOST.test(msg) || !(await reseedEngineCredential())) throw e;
      res = await signOnce();
    }
    const out = String(res.base64 ?? '');
    if (!out) throw new Error('签名失败：引擎没有返回 payload');
    return decodeBase64(out);
  },
};

/* 仅测试/诊断用：不暴露密钥材料，只重置模块内存状态。 */
export function __resetAuthForTests(): void {
  session = null;
  watchKey = null;
  cloudSession = null;
  keyCheck = {};
  authEpoch += 1;
  restorePromise = null;
  adoptPromise = null;
}
