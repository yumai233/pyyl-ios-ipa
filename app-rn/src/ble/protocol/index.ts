/**
 * protocol/index.ts —— COROS 表盘 BLE 协议的纯算法层。
 *
 * 逻辑逐字移植自 src/web/components/ble-protocol.js（FX-426），只做 TypeScript 类型化，
 * 不改任何常量与算法（PROMPT 11：逻辑一字不改）。
 * 这一层不认识蓝牙：没有 GATT、没有 DOM，可在 Node 里直接跑。
 * 真蓝牙在 ../transport.ts。
 */

export const FILE_INDEX = 8;
export const MAX_BYTES = 0x320000;
export const BLOCK_BYTES = 4096;
export const HEADER_SIZE = 21;
export const FILE_HEADER_SIZE = 16;
export const MIN_BODY_BYTES = 0x340;

export const OPCODE_AUTH = 0xa5;
export const OPCODE_WATCHFACE_INVENTORY = 0x96;
export const OPCODE_WATCHFACE_BLOCK = 0x78;
/** Link/C-Link 连接后对时：读系统开关（0xA7）保持手表自己的 12/24 小时制，再写 SYNC_TIME（0x8C）。 */
export const OPCODE_SETTINGS_GET = 0xa7;
export const OPCODE_SYNC_TIME = 0x8c;
export const COROS_EPOCH = 1388534400;

export const SERVICE_CONTROL = '6e400001-b5a3-f393-e0a9-77656c6f6f70';
export const SERVICE_BULK = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
export const SERVICE_AUX = '6e400001-b5a3-f393-e0a9-77757c7f7f70';
export const CHAR_CONTROL_WRITE = '6e400002-b5a3-f393-e0a9-77656c6f6f70';
export const CHAR_CONTROL_NOTIFY = '6e400003-b5a3-f393-e0a9-77656c6f6f70';
export const CHAR_BULK_WRITE = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
export const CHAR_BULK_NOTIFY = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';
export const CHAR_AUX_NOTIFY = '6e400003-b5a3-f393-e0a9-77757c7f7f70';
export const CHAR_BATTERY = '00002a19-0000-1000-8000-00805f9b34fb';
export const CHAR_DEVICE_NAME = '00002a00-0000-1000-8000-00805f9b34fb';
export const CHAR_MODEL_NUMBER = '00002a24-0000-1000-8000-00805f9b34fb';

export const REQUEST_MTU = 247;

const CRC16_TABLE: Uint16Array = (() => {
  const t = new Uint16Array(256);
  for (let n = 0; n < 256; n++) {
    let crc = n << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
    t[n] = crc;
  }
  return t;
})();

/** CRC16/CCITT-FALSE，初值 0xFFFF。 */
export function crc16Ccitt(bytes: Uint8Array, offset = 0, length = bytes.length - offset): number {
  let crc = 0xffff;
  const end = offset + length;
  for (let i = offset; i < end; i++) {
    crc = ((crc << 8) ^ CRC16_TABLE[((crc >>> 8) ^ (bytes[i] & 0xff)) & 0xff]) & 0xffff;
  }
  return crc;
}

/** CRC-32/MPEG-2：不反转输出、不异或 0xFFFFFFFF。 */
export function crc32Mpeg2(bytes: Uint8Array): number {
  let crc = 0xffffffff >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    crc = (crc ^ ((bytes[i] & 0xff) << 24)) >>> 0;
    for (let k = 0; k < 8; k++) {
      crc = crc & 0x80000000 ? (((crc << 1) >>> 0) ^ 0x04c11db7) >>> 0 : (crc << 1) >>> 0;
    }
  }
  return crc >>> 0;
}

export function sum8(bytes: Uint8Array, from = 0, to = bytes.length): number {
  let s = 0;
  for (let i = from; i < to; i++) s = (s + (bytes[i] & 0xff)) & 0xff;
  return s;
}

export function encodeWatchfaceFile(body: Uint8Array): {file: Uint8Array; faceId: number; magic: string} {
  const b = toU8(body);
  if (b.length < MIN_BODY_BYTES || b.length + FILE_HEADER_SIZE > MAX_BYTES) {
    throw new Error(`BIN 体积不合法：${b.length} 字节`);
  }
  const storedLen = readU32LE(b, 8);
  const storedCrc = readU16LE(b, 12);
  const bodyCrc = crc16Ccitt(b, 18, b.length - 18);
  if (storedLen !== b.length - 18 || storedCrc !== bodyCrc) {
    throw new Error('BIN 长度字段或 CRC16 校验不通过');
  }
  const faceId = readU32LE(b, 4) >>> 0;
  if (faceId === 0xffffffff) throw new Error('BIN 的 faceId 无效');

  const file = new Uint8Array(FILE_HEADER_SIZE + b.length);
  file[0] = 0x48;
  file[1] = 0x46;
  file[2] = 0;
  file[3] = FILE_INDEX;
  writeU32LE(file, 4, 0);
  writeU32LE(file, 8, b.length);
  writeU16LE(file, 12, crc16Ccitt(b));
  writeU16LE(file, 14, crc16Ccitt(file, 0, 14));
  file.set(b, FILE_HEADER_SIZE);

  let magic = '';
  for (let i = 0; i < 4; i++) magic += String.fromCharCode(b[i] & 0xff);
  return {file, faceId, magic};
}

export function encodeBlockHeader(block: Uint8Array, offset: number, total: number, slot: number): Uint8Array {
  const bl = toU8(block);
  if (!bl.length || bl.length > BLOCK_BYTES) throw new Error(`块大小不合法：${bl.length}`);
  if (!(slot >= 0 && slot <= 9)) throw new Error(`槽位不合法：${slot}`);
  const h = new Uint8Array(HEADER_SIZE);
  h[0] = OPCODE_WATCHFACE_BLOCK;
  h[2] = FILE_INDEX;
  writeU32LE(h, 3, offset >>> 0);
  writeU16LE(h, 7, bl.length);
  writeU32LE(h, 9, (total - offset) >>> 0);
  writeU16LE(h, 13, crc16Ccitt(bl));
  h[15] = sum8(bl);
  h[16] = slot;
  h[19] = 3;
  h[20] = sum8(h, 2, 20);
  return h;
}

/** 解析表盘槽位清单；默认按 10 槽补齐。 */
export function decodeInventory(payload: Uint8Array, padsToTen = true): number[] {
  const p = toU8(payload);
  if (padsToTen && (p.length === 20 || p.length === 40)) {
    const ids = new Array<number>(10).fill(0xffffffff);
    for (let i = 0; i < 10; i++) {
      ids[i] = i * 4 < p.length ? readU32LE(p, i * 4) >>> 0 : 0xffffffff;
    }
    return ids;
  }
  if (p.length % 4 !== 0 || p.length < 4 || p.length > 40) {
    throw new Error(`槽位清单长度不合法：${p.length}`);
  }
  const count = p.length / 4;
  const ids: number[] = [];
  for (let i = 0; i < count; i++) ids.push(readU32LE(p, i * 4) >>> 0);
  return ids;
}

/** C-Link `localeUses12HourClock()`：系统区域是否使用 12 小时制。 */
export function localeUses12HourClock(): boolean {
  try {
    const opts = new Intl.DateTimeFormat(undefined, {hour: 'numeric'} as Intl.DateTimeFormatOptions).resolvedOptions() as Intl.ResolvedDateTimeFormatOptions & {hour12?: boolean; hourCycle?: string};
    if (typeof opts.hour12 === 'boolean') return opts.hour12;
    return opts.hourCycle === 'h11' || opts.hourCycle === 'h12';
  } catch {
    return false;
  }
}

/**
 * 解析 C-Link `decodeSettings()` 的 A7 回复（type, length, value 序列），返回 setting 0 的 32 位开关字。
 * 读不到/被截断返回 null（调用方按 Link 口径不猜、不对时）。
 */
export function settingsSwitchWord(reply: Uint8Array | null): number | null {
  if (!reply || reply.length < 2) return null;
  /* C-Link/CorosLink decodeSettings：settings 是 [type][length][value] 序列，同一 type 超过 255 字节
     会拆成多段同 type 条目（按顺序拼接）。解析整包，任一段截断就返回 null（不猜）。 */
  const chunks: Uint8Array[] = [];
  let total = 0;
  let offset = 0;
  while (offset + 2 <= reply.length) {
    const type = reply[offset] & 0xff;
    const length = reply[offset + 1] & 0xff;
    if (offset + 2 + length > reply.length) return null;
    if (type === 0) {
      chunks.push(reply.subarray(offset + 2, offset + 2 + length));
      total += length;
    }
    offset += 2 + length;
  }
  if (!chunks.length || total < 4) return null;
  const joined = new Uint8Array(Math.min(total, 4));
  let at = 0;
  for (const chunk of chunks) {
    if (at >= joined.length) break;
    const take = Math.min(chunk.length, joined.length - at);
    joined.set(chunk.subarray(0, take), at);
    at += take;
  }
  return readU32LE(joined, 0);
}

/** setting 0 bit 13 = 手表自己的 12 小时制开关（C-Link `WatchSwitches.hour12`）。 */
export function hour12FromSwitchWord(word: number | null): boolean | null {
  if (word == null || !Number.isFinite(word)) return null;
  return (((word >>> 13) & 1) === 1);
}

/**
 * C-Link `syncTime()`：u32 2014 起的秒数、时区（30 分钟单位 / 15 分钟单位）、12 小时制、毫秒（u16 LE）。
 * 偏移按 C-Link 同口径用 trunc（不是 floor），手表端才认。
 */
export function encodeSyncTime(now: Date, hour12: boolean, offsetMinutes = -now.getTimezoneOffset()): Uint8Array {
  const ms = now.getTime();
  const payload = new Uint8Array(9);
  writeU32LE(payload, 0, (Math.floor(ms / 1000) - COROS_EPOCH) >>> 0);
  payload[4] = Math.trunc(offsetMinutes / 30) & 0xff;
  payload[5] = Math.trunc(offsetMinutes / 15) & 0xff;
  payload[6] = hour12 ? 1 : 0;
  writeU16LE(payload, 7, Math.floor(ms) % 1000);
  return payload;
}

export function findEmptySlot(ids: number[]): number {
  for (let i = 0; i < ids.length; i++) if (ids[i] === 0xffffffff) return i;
  throw new Error('手表上没有空槽位，请先删掉一个表盘');
}

/** frame_message：logical = payload + checksum(1B)；每帧 [opcode, remaining] + data。 */
export function frameMessage(opcode: number, payload: Uint8Array, maximum = 20): Uint8Array[] {
  const p = toU8(payload);
  const logical = new Uint8Array(p.length + 1);
  logical.set(p, 0);
  logical[p.length] = sum8(p);
  const frameDataSize = Math.max(1, maximum - 2);
  const frameCount = Math.max(1, Math.ceil(logical.length / frameDataSize));
  const frames: Uint8Array[] = [];
  for (let i = 0; i < frameCount; i++) {
    const from = i * frameDataSize;
    const to = Math.min(from + frameDataSize, logical.length);
    const frame = new Uint8Array(2 + (to - from));
    frame[0] = opcode & 0xff;
    frame[1] = frameCount - i - 1;
    frame.set(logical.subarray(from, to), 2);
    frames.push(frame);
  }
  return frames;
}

/** 把陆续到达的通知帧拼回 payload，并验证校验和。 */
export class MessageDecoder {
  private readonly opcode: number;
  readonly timeoutMs: number;
  private readonly nowFn: () => number;
  readonly deadline: number;
  private remaining: number | null = null;
  private chunks: Uint8Array[] = [];
  private size = 0;
  error = '';

  constructor(expectedOpcode: number, timeoutMs = 15000, now: () => number = () => Date.now()) {
    this.opcode = expectedOpcode & 0xff;
    this.timeoutMs = timeoutMs;
    this.nowFn = now;
    this.deadline = now() + timeoutMs;
  }

  /** null = 还没收完；Uint8Array = 收齐；false = 出错。 */
  push(frame: Uint8Array): Uint8Array | null | false {
    const f = toU8(frame);
    if (!f.length || (f[0] & 0xff) !== this.opcode) return null;
    if (f.length < 3) return null;
    const rem = f[1] & 0xff;
    if (this.remaining !== null && rem !== this.remaining - 1) {
      this.error = `帧序号不连续（期望 ${this.remaining - 1}，实际 ${rem}）`;
      return false;
    }
    this.remaining = rem;
    this.chunks.push(f.subarray(2));
    this.size += f.length - 2;
    if (this.size > 4096) {
      this.error = '响应过大';
      return false;
    }
    if (rem !== 0) return null;
    const full = concat(this.chunks, this.size);
    if (!full.length) return null;
    const data = full.subarray(0, full.length - 1);
    if ((full[full.length - 1] & 0xff) !== sum8(data)) {
      this.error = '响应校验和不通过';
      return false;
    }
    return data;
  }

  expired(): boolean {
    return this.nowFn() > this.deadline;
  }
}

/* 字节工具 */
export function toU8(x: ArrayLike<number> | Uint8Array | ArrayBuffer): Uint8Array {
  if (x instanceof Uint8Array) return x;
  if (ArrayBuffer.isView(x)) return new Uint8Array(x.buffer, x.byteOffset, x.byteLength);
  if (x instanceof ArrayBuffer) return new Uint8Array(x);
  return new Uint8Array(x);
}

export function concat(parts: Uint8Array[], size?: number): Uint8Array {
  const n = size ?? parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function readU32LE(b: Uint8Array, o: number): number {
  return ((b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000) >>> 0;
}

export function readU16LE(b: Uint8Array, o: number): number {
  return (b[o] | (b[o + 1] << 8)) & 0xffff;
}

export function writeU32LE(b: Uint8Array, o: number, v: number): void {
  b[o] = v & 0xff;
  b[o + 1] = (v >>> 8) & 0xff;
  b[o + 2] = (v >>> 16) & 0xff;
  b[o + 3] = (v >>> 24) & 0xff;
}

export function writeU16LE(b: Uint8Array, o: number, v: number): void {
  b[o] = v & 0xff;
  b[o + 1] = (v >>> 8) & 0xff;
}

/** 供 BLE 连接后对时/认证 UI 复用：把错误翻成是否只是「还没登录高驰」。 */
export function isCorosLoginRequiredError(error: unknown): boolean {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  return /COROS_LOGIN|AUTH_REQUIRED|还没有登录|未登录|需要先登录/i.test(raw);
}

export function bytesToHex(b: Uint8Array, limit = 64): string {
  const u = toU8(b);
  let s = '';
  for (let i = 0; i < u.length && i < limit; i++) s += (u[i] & 0xff).toString(16).padStart(2, '0');
  return s + (u.length > limit ? '…' : '');
}
