/**
 * 真实手表机模资源表（来自 COROS 官方 APK 4.12.8 的 assets/device_image）。
 *
 * 每个型号两张透明底 WebP：
 *   · bg   —— 2040×2040 真实机身/表带，中间是透明圆形屏孔；
 *   · face —— 820×820 默认表盘，叠在屏孔后面。
 * FX-2688：已打包官方 49 套（21 套基础款 + 28 套同型号颜色/外观变体）。
 * 蓝牙/型号只报基础代号，颜色变体由用户在界面上手动选（DEVICE_MODEL_FAMILIES）。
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
  r4_a: {
    bg: require('../../assets/device-models/coros_r4_a/bg.webp'),
    face: require('../../assets/device-models/coros_r4_a/face.webp'),
  },
  r4_b: {
    bg: require('../../assets/device-models/coros_r4_b/bg.webp'),
    face: require('../../assets/device-models/coros_r4_b/face.webp'),
  },
  w331: {
    bg: require('../../assets/device-models/coros_w331/bg.webp'),
    face: require('../../assets/device-models/coros_w331/face.webp'),
  },
  w331_a: {
    bg: require('../../assets/device-models/coros_w331_a/bg.webp'),
    face: require('../../assets/device-models/coros_w331_a/face.webp'),
  },
  w331_b: {
    bg: require('../../assets/device-models/coros_w331_b/bg.webp'),
    face: require('../../assets/device-models/coros_w331_b/face.webp'),
  },
  w331_c: {
    bg: require('../../assets/device-models/coros_w331_c/bg.webp'),
    face: require('../../assets/device-models/coros_w331_c/face.webp'),
  },
  w331_d: {
    bg: require('../../assets/device-models/coros_w331_d/bg.webp'),
    face: require('../../assets/device-models/coros_w331_d/face.webp'),
  },
  w331_e: {
    bg: require('../../assets/device-models/coros_w331_e/bg.webp'),
    face: require('../../assets/device-models/coros_w331_e/face.webp'),
  },
  w331_f: {
    bg: require('../../assets/device-models/coros_w331_f/bg.webp'),
    face: require('../../assets/device-models/coros_w331_f/face.webp'),
  },
  w331_g: {
    bg: require('../../assets/device-models/coros_w331_g/bg.webp'),
    face: require('../../assets/device-models/coros_w331_g/face.webp'),
  },
  w331_h: {
    bg: require('../../assets/device-models/coros_w331_h/bg.webp'),
    face: require('../../assets/device-models/coros_w331_h/face.webp'),
  },
  w331_j: {
    bg: require('../../assets/device-models/coros_w331_j/bg.webp'),
    face: require('../../assets/device-models/coros_w331_j/face.webp'),
  },
  w331_k: {
    bg: require('../../assets/device-models/coros_w331_k/bg.webp'),
    face: require('../../assets/device-models/coros_w331_k/face.webp'),
  },
  w332: {
    bg: require('../../assets/device-models/coros_w332/bg.webp'),
    face: require('../../assets/device-models/coros_w332/face.webp'),
  },
  w332_a: {
    bg: require('../../assets/device-models/coros_w332_a/bg.webp'),
    face: require('../../assets/device-models/coros_w332_a/face.webp'),
  },
  w332_b: {
    bg: require('../../assets/device-models/coros_w332_b/bg.webp'),
    face: require('../../assets/device-models/coros_w332_b/face.webp'),
  },
  w332_c: {
    bg: require('../../assets/device-models/coros_w332_c/bg.webp'),
    face: require('../../assets/device-models/coros_w332_c/face.webp'),
  },
  w332_d: {
    bg: require('../../assets/device-models/coros_w332_d/bg.webp'),
    face: require('../../assets/device-models/coros_w332_d/face.webp'),
  },
  w332_e: {
    bg: require('../../assets/device-models/coros_w332_e/bg.webp'),
    face: require('../../assets/device-models/coros_w332_e/face.webp'),
  },
  w336: {
    bg: require('../../assets/device-models/coros_w336/bg.webp'),
    face: require('../../assets/device-models/coros_w336/face.webp'),
  },
  w337: {
    bg: require('../../assets/device-models/coros_w337/bg.webp'),
    face: require('../../assets/device-models/coros_w337/face.webp'),
  },
  w337_a: {
    bg: require('../../assets/device-models/coros_w337_a/bg.webp'),
    face: require('../../assets/device-models/coros_w337_a/face.webp'),
  },
  w337_b: {
    bg: require('../../assets/device-models/coros_w337_b/bg.webp'),
    face: require('../../assets/device-models/coros_w337_b/face.webp'),
  },
  w541: {
    bg: require('../../assets/device-models/coros_w541/bg.webp'),
    face: require('../../assets/device-models/coros_w541/face.webp'),
  },
  w541_a: {
    bg: require('../../assets/device-models/coros_w541_a/bg.webp'),
    face: require('../../assets/device-models/coros_w541_a/face.webp'),
  },
  w541_b: {
    bg: require('../../assets/device-models/coros_w541_b/bg.webp'),
    face: require('../../assets/device-models/coros_w541_b/face.webp'),
  },
  w542: {
    bg: require('../../assets/device-models/coros_w542/bg.webp'),
    face: require('../../assets/device-models/coros_w542/face.webp'),
  },
  w542_a: {
    bg: require('../../assets/device-models/coros_w542_a/bg.webp'),
    face: require('../../assets/device-models/coros_w542_a/face.webp'),
  },
  w542_b: {
    bg: require('../../assets/device-models/coros_w542_b/bg.webp'),
    face: require('../../assets/device-models/coros_w542_b/face.webp'),
  },
  w706: {
    bg: require('../../assets/device-models/coros_w706/bg.webp'),
    face: require('../../assets/device-models/coros_w706/face.webp'),
  },
  w706_a: {
    bg: require('../../assets/device-models/coros_w706_a/bg.webp'),
    face: require('../../assets/device-models/coros_w706_a/face.webp'),
  },
  w706_b: {
    bg: require('../../assets/device-models/coros_w706_b/bg.webp'),
    face: require('../../assets/device-models/coros_w706_b/face.webp'),
  },
  w942: {
    bg: require('../../assets/device-models/coros_w942/bg.webp'),
    face: require('../../assets/device-models/coros_w942/face.webp'),
  },
  w942_a: {
    bg: require('../../assets/device-models/coros_w942_a/bg.webp'),
    face: require('../../assets/device-models/coros_w942_a/face.webp'),
  },
  w942_b: {
    bg: require('../../assets/device-models/coros_w942_b/bg.webp'),
    face: require('../../assets/device-models/coros_w942_b/face.webp'),
  },
  w942_c: {
    bg: require('../../assets/device-models/coros_w942_c/bg.webp'),
    face: require('../../assets/device-models/coros_w942_c/face.webp'),
  },
};


/**
 * FX-2698：21 套基础机模 bg.webp 的 alpha 可见主体包围盒（相对 2040×2040 画布，离线按逐像素 alpha 非透明区域量出）。
 * 官图四周有透明留白；连接页按可见主体而不是整张画布放大，既保持比例又让不同型号视觉重量接近。
 */
export const DEVICE_MODEL_VISIBLE: Record<string, {x0: number; y0: number; x1: number; y1: number}> = {
  b13: {x0: 0.1975, y0: 0.023, x1: 0.8152, y1: 0.9755},
  b15: {x0: 0.199, y0: 0.0446, x1: 0.8098, y1: 0.9554},
  b15d: {x0: 0.2, y0: 0.0426, x1: 0.8127, y1: 0.9623},
  b16: {x0: 0.1843, y0: 0.0363, x1: 0.8569, y1: 0.9588},
  b17: {x0: 0.1966, y0: 0.0593, x1: 0.8387, y1: 0.9407},
  b18: {x0: 0.2206, y0: 0.0873, x1: 0.7843, y1: 0.9309},
  b19: {x0: 0.2064, y0: 0.1029, x1: 0.826, y1: 0.8971},
  b19s: {x0: 0.2069, y0: 0.1172, x1: 0.8265, y1: 0.8848},
  b20: {x0: 0.2167, y0: 0.0676, x1: 0.8181, y1: 0.9225},
  b21: {x0: 0.2123, y0: 0.0784, x1: 0.8265, y1: 0.9},
  m1: {x0: 0.2127, y0: 0.0686, x1: 0.7902, y1: 0.9275},
  m1d: {x0: 0.1887, y0: 0.0382, x1: 0.8098, y1: 0.9627},
  r4: {x0: 0.2181, y0: 0.0725, x1: 0.7863, y1: 0.9358},
  w331: {x0: 0.2245, y0: 0.0583, x1: 0.7858, y1: 0.9216},
  w332: {x0: 0.2176, y0: 0.1098, x1: 0.7819, y1: 0.8882},
  w336: {x0: 0.2181, y0: 0.0725, x1: 0.7863, y1: 0.9358},
  w337: {x0: 0.248, y0: 0.1152, x1: 0.7544, y1: 0.8848},
  w541: {x0: 0.2103, y0: 0.0775, x1: 0.799, y1: 0.9328},
  w542: {x0: 0.2093, y0: 0.0667, x1: 0.802, y1: 0.9402},
  w706: {x0: 0.2353, y0: 0.0799, x1: 0.775, y1: 0.9025},
  w942: {x0: 0.2113, y0: 0.0922, x1: 0.799, y1: 0.9225},
};

/** 按最长优先排序，避免 B19 抢先匹配 B19S、B15 抢先匹配 B15D。 */
const MODEL_CODES = [
  'w331_a', 'w331_b', 'w331_c', 'w331_d', 'w331_e', 'w331_f', 'w331_g', 'w331_h', 'w331_j', 'w331_k',
  'w332_a', 'w332_b', 'w332_c', 'w332_d', 'w332_e', 'w337_a', 'w337_b',
  'w541_a', 'w541_b', 'w542_a', 'w542_b', 'w706_a', 'w706_b', 'w942_a', 'w942_b', 'w942_c',
  'w335', 'w336', 'w337', 'w706', 'w942', 'w541', 'w542', 'w332', 'w331',
  'b15d', 'b19s', 'b13', 'b15', 'b16', 'b17', 'b18', 'b19', 'b20', 'b21',
  'm1d', 'm1', 'r4_a', 'r4_b', 'r4',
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

/** FX-2688：每个基础代号对应的外观/配色变体（来自官方 APK manifest；用户可手动选）。 */
export type DeviceModelVariant = {code: string; label: string};
export type DeviceModelFamily = {productName: string; variants: DeviceModelVariant[]};
export const DEVICE_MODEL_FAMILIES: Record<string, DeviceModelFamily> = {
  b13: {productName: 'COROS APEX 42mm', variants: [{code:'b13', label:'标准款'}]},
  b15: {productName: 'COROS APEX 46mm', variants: [{code:'b15', label:'标准款'}]},
  b15d: {productName: 'Decathlon GPS 900', variants: [{code:'b15d', label:'标准款'}]},
  b16: {productName: 'COROS VERTIX', variants: [{code:'b16', label:'标准款'}]},
  b17: {productName: 'COROS APEX Pro', variants: [{code:'b17', label:'标准款'}]},
  b18: {productName: 'COROS PACE 2', variants: [{code:'b18', label:'标准款'}]},
  b19: {productName: 'COROS VERTIX 2', variants: [{code:'b19', label:'标准款'}]},
  b19s: {productName: 'COROS VERTIX 2S', variants: [{code:'b19s', label:'标准款'}]},
  b20: {productName: 'COROS APEX 2 Pro', variants: [{code:'b20', label:'标准款'}]},
  b21: {productName: 'COROS APEX 2', variants: [{code:'b21', label:'标准款'}]},
  m1: {productName: 'COROS PACE', variants: [{code:'m1', label:'标准款'}]},
  m1d: {productName: 'Kiprun GPS 500', variants: [{code:'m1d', label:'标准款'}]},
  r4: {productName: 'COROS PACE 4', variants: [{code:'r4', label:'标准款'}, {code:'r4_a', label:'配色 A'}, {code:'r4_b', label:'配色 B'}]},
  w331: {productName: 'COROS PACE 3', variants: [{code:'w331', label:'标准款'}, {code:'w331_a', label:'配色 A'}, {code:'w331_b', label:'配色 B'}, {code:'w331_c', label:'配色 C'}, {code:'w331_d', label:'配色 D'}, {code:'w331_e', label:'配色 E'}, {code:'w331_f', label:'配色 F'}, {code:'w331_g', label:'配色 G'}, {code:'w331_h', label:'配色 H'}, {code:'w331_j', label:'配色 J'}, {code:'w331_k', label:'配色 K'}]},
  w332: {productName: 'COROS PACE Pro', variants: [{code:'w332', label:'标准款'}, {code:'w332_a', label:'配色 A'}, {code:'w332_b', label:'配色 B'}, {code:'w332_c', label:'配色 C'}, {code:'w332_d', label:'配色 D'}, {code:'w332_e', label:'配色 E'}]},
  w336: {productName: 'COROS PACE 4', variants: [{code:'w336', label:'标准款'}]},
  w337: {productName: 'COROS PACE 4 Pro', variants: [{code:'w337', label:'标准款'}, {code:'w337_a', label:'配色 A'}, {code:'w337_b', label:'配色 B'}]},
  w541: {productName: 'COROS APEX 4 46mm', variants: [{code:'w541', label:'标准款'}, {code:'w541_a', label:'配色 A'}, {code:'w541_b', label:'配色 B'}]},
  w542: {productName: 'COROS APEX 4 42mm', variants: [{code:'w542', label:'标准款'}, {code:'w542_a', label:'配色 A'}, {code:'w542_b', label:'配色 B'}]},
  w706: {productName: 'COROS VERTIX 4', variants: [{code:'w706', label:'标准款'}, {code:'w706_a', label:'配色 A'}, {code:'w706_b', label:'配色 B'}]},
  w942: {productName: 'COROS NOMAD', variants: [{code:'w942', label:'标准款'}, {code:'w942_a', label:'配色 A'}, {code:'w942_b', label:'配色 B'}, {code:'w942_c', label:'配色 C'}]},
};

export function modelVariantsForCode(code: string | null | undefined): DeviceModelVariant[] {
  const key = normalizeDeviceModelCode(code);
  if (!key) return [];
  const family = DEVICE_MODEL_FAMILIES[key] ? key : familyOfVariantCode(key);
  return family ? DEVICE_MODEL_FAMILIES[family]?.variants || [] : [];
}

function familyOfVariantCode(code: string): string {
  for (const [family, info] of Object.entries(DEVICE_MODEL_FAMILIES)) {
    if (info.variants.some(v => v.code === code)) return family;
  }
  return '';
}

/** 取基础代号（variant 代号归并回 familyCode；未知返回空）。 */
export function baseDeviceModelCode(code: string | null | undefined): string {
  const key = normalizeDeviceModelCode(code);
  if (!key) return '';
  if (DEVICE_MODEL_FAMILIES[key]) return key;
  return familyOfVariantCode(key) || key;
}

/** 解析实际展示的机模：base code + 手动选中的 variant（不合法就回退基础款）。 */
export function modelArtForCode(code: string | null | undefined, variant?: string | null): DeviceModelArt | null {
  const key = normalizeDeviceModelCode(code);
  if (!key) return null;
  const family = baseDeviceModelCode(key);
  const picked = normalizeDeviceModelCode(variant || '');
  if (picked && DEVICE_MODEL_FAMILIES[family]?.variants.some(v => v.code === picked)) {
    return DEVICE_MODEL_ART[picked] || DEVICE_MODEL_ART[family] || null;
  }
  if (DEVICE_MODEL_ART[key]) return DEVICE_MODEL_ART[key];
  return DEVICE_MODEL_ART[family] || DEVICE_MODEL_ART[familyOfVariantCode(key)] || null;
}

/** 按设备证据 + 可选手动配色取机模。 */
export function modelArtForDevice(lookup: DeviceModelLookup, variant?: string | null): DeviceModelArt | null {
  const code = resolveDeviceModelCode(lookup);
  return code ? modelArtForCode(code, variant) : null;
}

export function deviceModelCodeForDevice(lookup: DeviceModelLookup): string {
  return resolveDeviceModelCode(lookup);
}
