/**
 * 真实手表机模资源表（来自 COROS 官方 APK 4.12.8 的 assets/device_image）。
 *
 * 每个型号两张透明底 WebP：
 *   · bg   —— 2040×2040 真实机身/表带，中间是透明圆形屏孔；
 *   · face —— 820×820 默认表盘，叠在屏孔后面。
 * 这里只打包 21 套基础款（颜色变体不靠蓝牙型号区分，先不塞进包里）。
 */
import type {ImageSourcePropType} from 'react-native';

export type DeviceModelArt = {
  bg: ImageSourcePropType;
  face: ImageSourcePropType;
};

export const DEVICE_MODEL_ART: Record<string, DeviceModelArt> = {
  b13: {
    bg: require('../../assets/device-models/coros_b13/bg.webp'),
    face: require('../../assets/device-models/coros_b13/face.webp'),
  },
  b15: {
    bg: require('../../assets/device-models/coros_b15/bg.webp'),
    face: require('../../assets/device-models/coros_b15/face.webp'),
  },
  b15d: {
    bg: require('../../assets/device-models/coros_b15d/bg.webp'),
    face: require('../../assets/device-models/coros_b15d/face.webp'),
  },
  b16: {
    bg: require('../../assets/device-models/coros_b16/bg.webp'),
    face: require('../../assets/device-models/coros_b16/face.webp'),
  },
  b17: {
    bg: require('../../assets/device-models/coros_b17/bg.webp'),
    face: require('../../assets/device-models/coros_b17/face.webp'),
  },
  b18: {
    bg: require('../../assets/device-models/coros_b18/bg.webp'),
    face: require('../../assets/device-models/coros_b18/face.webp'),
  },
  b19: {
    bg: require('../../assets/device-models/coros_b19/bg.webp'),
    face: require('../../assets/device-models/coros_b19/face.webp'),
  },
  b19s: {
    bg: require('../../assets/device-models/coros_b19s/bg.webp'),
    face: require('../../assets/device-models/coros_b19s/face.webp'),
  },
  b20: {
    bg: require('../../assets/device-models/coros_b20/bg.webp'),
    face: require('../../assets/device-models/coros_b20/face.webp'),
  },
  b21: {
    bg: require('../../assets/device-models/coros_b21/bg.webp'),
    face: require('../../assets/device-models/coros_b21/face.webp'),
  },
  m1: {
    bg: require('../../assets/device-models/coros_m1/bg.webp'),
    face: require('../../assets/device-models/coros_m1/face.webp'),
  },
  m1d: {
    bg: require('../../assets/device-models/coros_m1d/bg.webp'),
    face: require('../../assets/device-models/coros_m1d/face.webp'),
  },
  r4: {
    bg: require('../../assets/device-models/coros_r4/bg.webp'),
    face: require('../../assets/device-models/coros_r4/face.webp'),
  },
  w331: {
    bg: require('../../assets/device-models/coros_w331/bg.webp'),
    face: require('../../assets/device-models/coros_w331/face.webp'),
  },
  w332: {
    bg: require('../../assets/device-models/coros_w332/bg.webp'),
    face: require('../../assets/device-models/coros_w332/face.webp'),
  },
  w336: {
    bg: require('../../assets/device-models/coros_w336/bg.webp'),
    face: require('../../assets/device-models/coros_w336/face.webp'),
  },
  w337: {
    bg: require('../../assets/device-models/coros_w337/bg.webp'),
    face: require('../../assets/device-models/coros_w337/face.webp'),
  },
  w541: {
    bg: require('../../assets/device-models/coros_w541/bg.webp'),
    face: require('../../assets/device-models/coros_w541/face.webp'),
  },
  w542: {
    bg: require('../../assets/device-models/coros_w542/bg.webp'),
    face: require('../../assets/device-models/coros_w542/face.webp'),
  },
  w706: {
    bg: require('../../assets/device-models/coros_w706/bg.webp'),
    face: require('../../assets/device-models/coros_w706/face.webp'),
  },
  w942: {
    bg: require('../../assets/device-models/coros_w942/bg.webp'),
    face: require('../../assets/device-models/coros_w942/face.webp'),
  },
};

/** 按最长优先排序，避免 B19 抢先匹配 B19S、B15 抢先匹配 B15D。 */
const MODEL_CODES = [
  'w336', 'w337', 'w706', 'w942', 'w541', 'w542', 'w335', 'w332', 'w331',
  'b15d', 'b19s', 'b13', 'b15', 'b16', 'b17', 'b18', 'b19', 'b20', 'b21',
  'm1d', 'm1', 'r4',
];
const CODE_RE = new RegExp(`(^|[^A-Z0-9])(${MODEL_CODES.join('|')})([^A-Z0-9]|$)`, 'i');

/** 设备名到机型代号的兜底表。只认完整词，不做模糊猜测。 */
const NAME_RULES: Array<[RegExp, string]> = [
  [/\bPACE\s*4\s*PRO\b/, 'w337'],
  [/\bPACE\s*4\b/, 'w336'],
  [/\bPACE\s*PRO\b/, 'w332'],
  [/\bPACE\s*3\b/, 'w331'],
  [/\bPACE\s*2\b/, 'b18'],
  [/\bPACE\b/, 'm1'],
  [/\bAPEX\s*4\s*42(?:MM)?\b/, 'w542'],
  [/\bAPEX\s*4\b/, 'w541'],
  [/\bAPEX\s*2\s*PRO\b/, 'b20'],
  [/\bAPEX\s*2\b/, 'b21'],
  [/\bAPEX\s*PRO\b/, 'b17'],
  [/\bAPEXS?\s*42(?:MM)?\b/, 'b13'],
  [/\bAPEX\s*46(?:MM)?\b/, 'b15'],
  [/\bAPEX\b/, 'b15'],
  [/\bVERTIX\s*2S\b/, 'b19s'],
  [/\bVERTIX\s*2\b/, 'b19'],
  [/\bVERTIX\b/, 'b16'],
  [/\bNOMAD\b/, 'w942'],
  [/GPS\s*900\b/, 'b15d'],
  [/(?:KIPRUN|GPS)\s*500\b/, 'm1d'],
  [/\bM1D\b/, 'm1d'],
  [/\bM1\b/, 'm1'],
];

function cleanModelText(value: unknown): string {
  return String(value ?? '').trim().toUpperCase();
}

/** 从型号串（"W336" / "COROS W336" / "W336-3.2008.0"）里抠出代号。 */
export function normalizeDeviceModelCode(value: unknown): string {
  const raw = cleanModelText(value);
  if (!raw) return '';
  const hit = raw.match(CODE_RE);
  if (hit) return String(hit[2] || '').toLowerCase();
  return '';
}

/** 从扫描到的广播名（"COROS PACE 4 81D0"）里识别代号。 */
export function deviceModelCodeFromName(value: unknown): string {
  let name = cleanModelText(value).replace(/[_\-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!name) return '';
  const byCode = normalizeDeviceModelCode(name);
  if (byCode) return byCode;
  /* 某些固件在广播名末尾带 4~8 位十六进制去重后缀。 */
  name = name.replace(/\s+[0-9A-F]{4,8}$/, '').trim();
  for (const [re, code] of NAME_RULES) {
    if (re.test(name)) return code;
  }
  return '';
}

export type DeviceModelLookup = {
  /** 显式代号（如 "w336"）。 */
  modelCode?: string | null;
  /** GATT 0x2A24 读到的设备型号（如 "W336" / "COROS W336"）。 */
  modelNumber?: string | null;
  /** 广播名 / 设备名（如 "COROS PACE 4 81D0"）。 */
  deviceName?: string | null;
  /** 已经识别过的目标硬件码（如 "W336"）。 */
  targetHardware?: string | null;
};

/** 只按证据优先级取代号：显式代号 → 0x2A24 型号 → 已识别 target → 广播名。 */
export function resolveDeviceModelCode(lookup: DeviceModelLookup): string {
  const explicit = normalizeDeviceModelCode(lookup.modelCode) || normalizeDeviceModelCode(lookup.targetHardware);
  if (explicit && DEVICE_MODEL_ART[explicit]) return explicit;
  const byNumber = normalizeDeviceModelCode(lookup.modelNumber);
  if (byNumber && DEVICE_MODEL_ART[byNumber]) return byNumber;
  const byNumberName = deviceModelCodeFromName(lookup.modelNumber);
  if (byNumberName && DEVICE_MODEL_ART[byNumberName]) return byNumberName;
  const byName = deviceModelCodeFromName(lookup.deviceName);
  return byName && DEVICE_MODEL_ART[byName] ? byName : '';
}

export function modelArtForCode(code: string | null | undefined): DeviceModelArt | null {
  const key = normalizeDeviceModelCode(code);
  return key ? DEVICE_MODEL_ART[key] ?? null : null;
}

export function modelArtForDevice(lookup: DeviceModelLookup): DeviceModelArt | null {
  const code = resolveDeviceModelCode(lookup);
  return code ? DEVICE_MODEL_ART[code] ?? null : null;
}

export function deviceModelCodeForDevice(lookup: DeviceModelLookup): string {
  return resolveDeviceModelCode(lookup);
}