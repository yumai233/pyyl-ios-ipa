import {SERVICE_BULK, SERVICE_CONTROL} from './protocol';

/**
 * 网页端 requestDevice 的过滤器是：
 *   filters: [{ services: [SERVICE_CONTROL, SERVICE_BULK] }]
 * Android 上很多 BLE 外设扫描阶段 localName 为 null，所以只看名字会漏；
 * 服务 UUID 才是和网页端一致的真判据，名字只是补充。
 */
export const COROS_SERVICE_UUIDS = [SERVICE_CONTROL.toLowerCase(), SERVICE_BULK.toLowerCase()];

/* 名字：官方表盘在广播里通常是 "COROS PACE 4"；有些固件只给型号（PACE / APEX / VERTIX / NOMAD / DURA）。 */
const COROS_NAME_RE = /(^|[\s_-])coros([\s_-]|$)/i;
const COROS_MODEL_RE = /^(pace|apex|vertix|nomad|dura)\b/i;
/* 服务 UUID：COROS 的三个通道共用 6e400001-… 前缀（control/bulk/aux 只差后半段）。 */
const COROS_UUID_PREFIX = '6e400001-';

export function isCorosDevice(name: string, serviceUUIDs: string[] | null | undefined): boolean {
  const text = String(name ?? '').trim();
  if (text && (COROS_NAME_RE.test(text) || COROS_MODEL_RE.test(text))) return true;
  return (serviceUUIDs ?? []).some(u => String(u).toLowerCase().startsWith(COROS_UUID_PREFIX));
}

/** 给 UI 的友好名：没名字的设备显示 MAC，保证「能看到、能点」。 */
export function scannedLabelOf(id: string, name: string): string {
  const text = String(name ?? '').trim();
  if (!text || text === '未命名设备') return id;
  return text;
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
