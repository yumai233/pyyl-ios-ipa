import {SERVICE_BULK, SERVICE_CONTROL} from './protocol';
import {decodeBase64} from '../data/local/base64';

/**
 * 2026-12-23（对齐 C-LINK `cl2.java`）：C-LINK 自己拆原始广播包，读 AD Type 0x09（完整名）
 * / 0x08（短名），再判断名字里是否包含 "COROS"。Android ble-plx 的 localName 有时为空，
 * 直接读 rawScanRecord 才能和 C-LINK 站在同一条起跑线上。
 */
export function localNameFromRawScanRecord(rawScanRecord: string | null | undefined): string {
  try {
    const raw = String(rawScanRecord || '').trim();
    if (!raw) return '';
    const bytes = decodeBase64(raw);
    let shortName = '';
    let completeName = '';
    let i = 0;
    while (i < bytes.length) {
      const len = bytes[i];
      if (len === 0) break;
      if (i + len >= bytes.length) break;
      const type = bytes[i + 1];
      if (type === 0x08 || type === 0x09) {
        let name = '';
        for (let j = i + 2; j < i + 1 + len; j += 1) name += String.fromCharCode(bytes[j]);
        if (type === 0x09 && !completeName) completeName = name;
        if (type === 0x08 && !shortName) shortName = name;
      }
      i += len + 1;
    }
    return (completeName || shortName).trim();
  } catch {
    return '';
  }
}

/** C-LINK 的过滤口径：名字包含 COROS（忽略大小写）；rawScanRecord 优先，再退回系统/localName。 */
export function scanAdvertisedName(
  rawScanRecord: string | null | undefined,
  candidates: Array<string | null | undefined>,
): string {
  const rawName = localNameFromRawScanRecord(rawScanRecord);
  for (const candidate of [rawName, ...candidates]) {
    const text = String(candidate || '').trim();
    if (text && text.toUpperCase().includes('COROS')) return text;
  }
  return '';
}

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
