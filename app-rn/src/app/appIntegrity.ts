import {NativeModules} from 'react-native';
import {OFFICIAL_API_BASE, type LocalIdentity} from './updatePolicy';

export type AppIntegrityInfo = {
  platform: 'android' | 'ios' | string;
  packageName?: string;
  bundleId?: string;
  versionName?: string;
  versionCode?: number;
  buildNumber?: number;
  signingCertSha256?: string;
  teamId?: string;
  installerPackageName?: string;
  isDebug?: boolean;
};

/** 读取本机安装包身份（原生模块不可用时返回 null，不影响主流程与离线使用）。 */
export async function readAppIntegrity(): Promise<AppIntegrityInfo | null> {
  try {
    const mod = (NativeModules as any)?.PyylAppIntegrity;
    if (!mod?.getAppInfo) return null;
    const info = await mod.getAppInfo();
    if (!info || typeof info !== 'object') return null;
    return info as AppIntegrityInfo;
  } catch {
    return null;
  }
}

export function identityFromIntegrity(info: AppIntegrityInfo | null, fallback: {versionCode?: number; version?: string} = {}): LocalIdentity {
  if (!info) return {versionCode: fallback.versionCode, bundleId: undefined};
  return {
    platform: info.platform,
    packageName: info.packageName,
    bundleId: info.bundleId,
    signingCertSha256: info.signingCertSha256,
    versionCode: info.versionCode != null ? Number(info.versionCode) : fallback.versionCode,
    buildNumber: info.buildNumber != null ? Number(info.buildNumber) : fallback.versionCode,
  };
}

export async function fetchOfficialVersion(local: LocalIdentity & {versionCode?: number}): Promise<{status: number; body: any}> {
  const code = Number(local.platform === 'ios' ? local.buildNumber : local.versionCode) || 0;
  const res = await fetch(`${OFFICIAL_API_BASE}/api/public/app/version?versionCode=${encodeURIComponent(String(code))}`, {
    headers: {Accept: 'application/json'},
  });
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return {status: res.status, body};
}