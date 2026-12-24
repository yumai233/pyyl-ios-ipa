/**
 * FX-SECURITY-P1：安全自动更新策略校验（纯函数，可单测）。
 *
 * 规则：
 * - 只信任 HTTPS + 官方域（pyyl.club / www.pyyl.club）的更新地址；
 * - 服务端下发的安装包必须与当前安装包身份一致（Android 包名 + 正式签名证书指纹，iOS Bundle ID）；
 * - 绝不允许把「最新版本」降级到当前构建号以下（防回退 / 防降级攻击）；
 * - 下载文件的 SHA-256 / 大小必须与官方元数据一致；缺失或格式不合法一律视为不可信。
 */

export const OFFICIAL_HOSTS = ['pyyl.club', 'www.pyyl.club'];
export const OFFICIAL_DOWNLOAD_URL = 'https://pyyl.club/download';
export const OFFICIAL_API_BASE = 'https://pyyl.club';
export const DEFAULT_PROMPT_TITLE = '需要更新';
export const DEFAULT_PROMPT_BUTTON = '前往微信公众号「跑有引力」更新';

function cleanPromptText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export type OfficialLatest = {
  version: string;
  versionCode: number;
  size?: number;
  sha256?: string;
  builtAt?: string;
  uploadedAt?: string;
  publishedAt?: string;
  packageName?: string;
  bundleId?: string;
  signingCertSha256?: string;
  downloadUrl?: string;
  url?: string;
  notes?: string[];
};

export type PolicyShape = {
  ok?: boolean;
  mustUpdate: boolean;
  latest: OfficialLatest | null;
  latestKnown?: {version: string; versionCode: number} | null;
  policy: {
    forceUpdate: boolean;
    minVersionCode: number;
    note: string;
    promptTitle?: string;
    promptButton?: string;
    promptHint?: string;
    updatedAt?: string;
    disabled?: boolean;
  };
  prompt?: {title: string; message: string; buttonLabel: string; hint?: string};
  updateUrl?: string;
  downloadUrl?: string;
  page?: string;
  message?: string;
};

export type LocalIdentity = {
  platform?: 'android' | 'ios' | string;
  packageName?: string;
  bundleId?: string;
  signingCertSha256?: string;
  versionCode?: number;
  buildNumber?: number;
};

export function normalizeFingerprint(s: unknown): string {
  return String(s ?? '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
}

export function isSha256Hex(s: unknown): boolean {
  return /^[0-9a-fA-F]{64}$/.test(String(s ?? ''));
}

export function isOfficialHttpsUrl(raw: unknown): boolean {
  try {
    const u = new URL(String(raw ?? ''));
    if (u.protocol !== 'https:') return false;
    if (!OFFICIAL_HOSTS.includes(u.hostname.toLowerCase())) return false;
    if (u.username || u.password) return false;
    if (u.port && u.port !== '443') return false;
    return true;
  } catch {
    return false;
  }
}

export function sanitizeUpdateUrl(raw: unknown): string {
  return isOfficialHttpsUrl(raw) ? String(raw) : OFFICIAL_DOWNLOAD_URL;
}

export function computeMustUpdate(policy: Pick<PolicyShape, 'latest' | 'policy'> | null | undefined, currentVersionCode: number): boolean {
  if (!policy) return false;
  const code = Number(currentVersionCode) || 0;
  const latest = policy.latest || null;
  const required = Math.max(
    Number(policy.policy?.minVersionCode) || 0,
    policy.policy?.forceUpdate && latest ? Number(latest.versionCode) || 0 : 0,
  );
  if (policy.policy?.disabled === true) return true;
  return Boolean(latest && code > 0 && code < required);
}

export type PolicyCheckResult =
  | {ok: true; policy: PolicyShape; staleIgnored: boolean}
  | {ok: false; reason: string};

/**
 * 校验并清洗服务端 / 缓存里的更新策略。
 * 返回 ok:false 时调用方必须丢弃本次响应（不能拿它锁更新页 / 跳转下载）。
 */
export function validateOfficialPolicy(raw: unknown, local: LocalIdentity = {}): PolicyCheckResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {ok: false, reason: 'bad_payload'};
  const r = raw as any;
  if (r.ok !== true) return {ok: false, reason: 'not_ok'};

  let staleIgnored = false;
  let latest: OfficialLatest | null = null;
  if (r.latest != null) {
    const l = r.latest;
    if (typeof l !== 'object' || Array.isArray(l)) return {ok: false, reason: 'bad_latest'};
    const versionCode = Number(l.versionCode);
    if (!Number.isFinite(versionCode) || versionCode <= 0 || Math.floor(versionCode) !== versionCode) {
      return {ok: false, reason: 'bad_version_code'};
    }
    if (!String(l.version || '').trim()) return {ok: false, reason: 'bad_version'};
    if (l.sha256 != null && l.sha256 !== '' && !isSha256Hex(l.sha256)) return {ok: false, reason: 'bad_sha256'};
    if (l.size != null && (!Number.isFinite(Number(l.size)) || Number(l.size) <= 0)) return {ok: false, reason: 'bad_size'};

    /* 安装包身份匹配：Android 包名 / 正式签名证书；iOS Bundle ID。 */
    if (l.packageName && local.packageName && String(l.packageName) !== String(local.packageName)) {
      return {ok: false, reason: 'package_mismatch'};
    }
    if (l.bundleId && local.bundleId && String(l.bundleId) !== String(local.bundleId)) {
      return {ok: false, reason: 'bundle_mismatch'};
    }
    const expectedFp = normalizeFingerprint(local.signingCertSha256);
    if (l.signingCertSha256 && expectedFp) {
      const given = normalizeFingerprint(l.signingCertSha256);
      if (!/^[0-9A-F]{64}$/.test(given) || given !== expectedFp) {
        return {ok: false, reason: 'signing_cert_mismatch'};
      }
    }
    /* 更新地址：服务端若明确给了地址，必须是官方 HTTPS 域，否则拒绝整份策略。 */
    for (const rawUrl of [l.downloadUrl, l.url]) {
      if (rawUrl != null && rawUrl !== '') {
        const abs = /^https:\/\//i.test(String(rawUrl)) ? String(rawUrl) : `${OFFICIAL_API_BASE}${String(rawUrl).startsWith('/') ? '' : '/'}${rawUrl}`;
        if (!isOfficialHttpsUrl(abs)) return {ok: false, reason: 'untrusted_download_url'};
      }
    }
    if (r.updateUrl != null && r.updateUrl !== '' && !isOfficialHttpsUrl(r.updateUrl)) {
      return {ok: false, reason: 'untrusted_update_url'};
    }

    const current = Number(local.platform === 'ios' ? local.buildNumber : local.versionCode) || 0;
    if (current > 0 && versionCode < current) {
      /* 防回退：旧版本元数据不能作为「最新版」下发，也不得借此强制降级。 */
      staleIgnored = true;
    } else {
      latest = {
        ...l,
        version: String(l.version),
        versionCode,
        notes: Array.isArray(l.notes) ? l.notes.map((s: unknown) => String(s || '')).filter(Boolean) : [],
        url: l.url || l.downloadUrl || '/download/latest.apk',
      };
    }
  }

  const p = r.policy && typeof r.policy === 'object' ? r.policy : {};
  const minVersionCode = Math.max(0, Number(p.minVersionCode) || 0);
  const rawPrompt = r.prompt && typeof r.prompt === 'object' && !Array.isArray(r.prompt) ? r.prompt : {};
  const promptTitle = cleanPromptText(rawPrompt.title ?? p.promptTitle, 60) || DEFAULT_PROMPT_TITLE;
  const promptMessage = cleanPromptText(rawPrompt.message ?? p.note ?? r.message, 500);
  const promptButton = cleanPromptText(rawPrompt.buttonLabel ?? p.promptButton, 30) || DEFAULT_PROMPT_BUTTON;
  const promptHint = cleanPromptText(rawPrompt.hint ?? p.promptHint, 200);
  const serverMessage = cleanPromptText(r.message, 500) || promptMessage;
  const policy: PolicyShape = {
    ok: true,
    mustUpdate: false,
    latest,
    policy: {
      forceUpdate: staleIgnored ? false : p.forceUpdate === true,
      minVersionCode,
      note: cleanPromptText(p.note, 500),
      promptTitle: cleanPromptText(p.promptTitle, 60),
      promptButton: cleanPromptText(p.promptButton, 30),
      promptHint: cleanPromptText(p.promptHint, 200),
      updatedAt: String(p.updatedAt || ''),
      disabled: p.disabled === true,
    },
    prompt: {
      title: promptTitle,
      message: promptMessage,
      buttonLabel: promptButton,
      hint: promptHint,
    },
    updateUrl: sanitizeUpdateUrl(r.updateUrl),
    downloadUrl: sanitizeUpdateUrl(r.downloadUrl),
    page: '/download',
    message: serverMessage,
  };
  policy.mustUpdate = computeMustUpdate(policy, Number(local.platform === 'ios' ? local.buildNumber : local.versionCode) || 0);
  return {ok: true, policy, staleIgnored};
}

/**
 * 下载完成后校验文件（供未来真正内置下载时调用；当前官方更新走系统浏览器/应用商店，
 * 由系统校验安装包签名，此函数也可用于校验下载的元数据完整性）。
 */
export function verifyUpdateArtifact(input: {
  bytesLength: number;
  sha256: string;
  expected: {size?: number; sha256?: string};
}): {ok: boolean; reason?: string} {
  const expectedSha = String(input.expected.sha256 || '');
  if (!isSha256Hex(expectedSha)) return {ok: false, reason: 'missing_expected_sha256'};
  if (input.expected.size != null && input.expected.size > 0 && Number(input.bytesLength) !== Number(input.expected.size)) {
    return {ok: false, reason: 'size_mismatch'};
  }
  if (String(input.sha256 || '').toLowerCase() !== expectedSha.toLowerCase()) {
    return {ok: false, reason: 'sha256_mismatch'};
  }
  return {ok: true};
}