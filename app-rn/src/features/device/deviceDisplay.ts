import {DEVICE_MODEL_FAMILIES, baseDeviceModelCode, resolveDeviceModelCode} from '../../assets/deviceModels';
import {normalizeSerial} from '../../ble/watchIdentity';

const MODEL_TOKEN_RE = /^(COROS|PACE|APEX|VERTIX|NOMAD|DURA|PRO|PLUS|MAX|GPS|KIPRUN)$/i;
const escapeRe = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export type DeviceDisplayIdentity = {title: string; code: string};

/**
 * 连接页两行标识：第一行完整型号（品牌+型号），第二行设备识别码/序列号。
 * 优先用真实型号字段/机模产品名；识别不了的设备保留原始名称，不做会破坏 PACE 4 / APEX 2 Pro 的硬截断。
 */
export function splitDeviceDisplayName(input: {
  id?: string;
  name?: string;
  modelNumber?: string;
  serialNumber?: string;
}): DeviceDisplayIdentity {
  const raw = String(input?.name || '').trim();
  const fallback = raw && raw !== '未命名设备' ? raw : String(input?.id || '').trim();
  if (!raw || raw === '未命名设备') return {title: fallback || raw, code: ''};
  const serial = normalizeSerial(input?.serialNumber || '');
  const resolvedCode = resolveDeviceModelCode({deviceName: raw, modelNumber: input?.modelNumber});
  const family = resolvedCode ? baseDeviceModelCode(resolvedCode) : '';
  const product = String((family && DEVICE_MODEL_FAMILIES[family]?.productName) || '').trim();
  if (product) {
    const upperRaw = raw.toUpperCase();
    const upperProduct = product.toUpperCase();
    if (upperRaw === upperProduct) return {title: product, code: serial};
    if (upperRaw.startsWith(upperProduct + ' ') || upperRaw.startsWith(upperProduct + '_') || upperRaw.startsWith(upperProduct + '-')) {
      const rest = raw.slice(product.length).replace(/^[\s_-]+/, '').trim();
      if (rest && /^[0-9A-F]{4,8}$/i.test(rest) && !MODEL_TOKEN_RE.test(rest)) {
        return {title: product, code: rest.toUpperCase()};
      }
      if (rest && rest.length <= 12 && /\d/.test(rest) && /^[0-9A-Za-z_-]+$/.test(rest)) {
        return {title: product, code: rest.toUpperCase()};
      }
    }
    const suffix = raw.match(new RegExp('^' + escapeRe(product) + '[\\s_-]+(?=[0-9A-F]*\\d)[0-9A-F]{4,8}$', 'i'));
    if (suffix) {
      const token = raw.slice(raw.length - suffix[0].length).replace(/^[\s_-]+/, '').toUpperCase();
      if (!MODEL_TOKEN_RE.test(token)) return {title: product, code: token};
    }
  }
  const tail = raw.match(/^(.*?)[\s_-]+(?=[0-9A-F]*\d)[0-9A-F]{4,8}$/i);
  if (tail && tail[1].trim().length >= 2 && !MODEL_TOKEN_RE.test(tail[1].trim())) {
    const token = raw.slice(tail[1].length).replace(/^[\s_-]+/, '').toUpperCase();
    return {title: tail[1].trim(), code: token};
  }
  return {title: raw, code: serial};
}
