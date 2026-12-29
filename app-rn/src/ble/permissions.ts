import {PermissionsAndroid, Platform, type Permission} from 'react-native';

/**
 * Android 12+ 要「附近设备」，旧版本要定位；两处（引导页/设备页）共用这一份。
 *
 * 为什么这里要串行 + 先 check：
 * 页面挂载和「重新扫描」可能同时触发权限申请；Android 同一时刻只允许一个
 * requestPermissions 在飞，并发申请在部分机型上会直接让 Activity 崩掉。
 */
let inflight: Promise<boolean> | null = null;

function blePermissions(): Permission[] {
  return Number(Platform.Version) >= 31
    ? [
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
        /* 部分国产 ROM 仍要求定位权限才给 BLE 扫描结果。 */
        PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
      ]
    : [PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION, PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION];
}

export async function getBlePermissionDiagnostics(): Promise<Record<string, unknown>> {
  if (Platform.OS !== 'android') return {platform: Platform.OS, version: String(Platform.Version ?? ''), required: [], granted: true};
  const perms = blePermissions();
  const items: Array<{permission: string; granted: boolean; error?: string}> = [];
  for (const p of perms) {
    try {
      items.push({permission: String(p), granted: await PermissionsAndroid.check(p)});
    } catch (e) {
      items.push({permission: String(p), granted: false, error: String((e as {message?: unknown})?.message || e)});
    }
  }
  return {
    platform: Platform.OS,
    version: String(Platform.Version ?? ''),
    required: perms.map(String),
    items,
    allGranted: items.every(i => i.granted),
    requestInflight: Boolean(inflight),
  };
}

export async function hasBlePermissions(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  try {
    const result = await Promise.all(blePermissions().map(p => PermissionsAndroid.check(p)));
    return result.every(Boolean);
  } catch {
    return false;
  }
}

export async function requestBlePermissions(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  const perms = blePermissions();
  if (await hasBlePermissions()) return true;
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const result = await PermissionsAndroid.requestMultiple(perms as never);
      return perms.every(p => result[p] === PermissionsAndroid.RESULTS.GRANTED);
    } catch {
      // 权限对话框在后台/转场中弹不出来时，宁可当作未授权，也不能把异常丢出去。
      return false;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}
