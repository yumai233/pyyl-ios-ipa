import {SERVICE_BULK, SERVICE_CONTROL} from './protocol';

/**
 * 网页端 requestDevice 的过滤器是：
 *   filters: [{ services: [SERVICE_CONTROL, SERVICE_BULK] }]
 * Android 上很多 BLE 外设扫描阶段 localName 为 null，所以只看名字会漏；
 * 服务 UUID 才是和网页端一致的真判据，名字只是补充。
 */
export const COROS_SERVICE_UUIDS = [SERVICE_CONTROL.toLowerCase(), SERVICE_BULK.toLowerCase()];

export function isCorosDevice(name: string, serviceUUIDs: string[] | null | undefined): boolean {
  if (name && /^coros\b/i.test(name.trim())) return true;
  if (name && /\bcoros\b/i.test(name)) return true;
  return (serviceUUIDs ?? []).some(u => COROS_SERVICE_UUIDS.includes(String(u).toLowerCase()));
}

export function friendlyScanError(raw: string): string {
  const msg = String(raw || '');
  if (/too frequently|SCAN_FAILED|scan failed/i.test(msg)) {
    return '扫描太频繁，请等几秒再试；或先关掉官方 App 对手机的占用';
  }
  if (/permission|not authorized|denied/i.test(msg)) {
    return '缺少「附近设备」权限，请到系统设置里允许后再扫描';
  }
  return msg || '扫描失败，请确认蓝牙已打开';
}
