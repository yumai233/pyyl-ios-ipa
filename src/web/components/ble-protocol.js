/**
 * ble-protocol.js —— COROS 手表表盘 BLE 协议的**纯算法层**（FX-426）。
 *
 * 逐行对应材料包源码：
 *   · `source/apk/protocol/Crc16.kt`            → crc16Ccitt
 *   · `source/apk/protocol/WatchfaceProtocol.kt` → encodeWatchfaceFile / encodeBlockHeader /
 *                                                  decodeInventory / findEmptySlot
 *   · `source/apk/bluetooth/CorosBleManager.kt`  → 控制通道分帧 frame_message / MessageDecoder
 *   · `source/apk/auth/CorosAccountAuth.kt`      → crc32Mpeg2（bindProfile 用）
 *
 * 这一层**不认识蓝牙**：没有 navigator.bluetooth、没有 GATT、没有 DOM。
 * 它只把字节变成字节 —— 因此可以在 Node 里直接跑测试（见 test/fx426-*.test.mjs），
 * 不需要真手表、不需要浏览器。真蓝牙在 `ble-transport.js`。
 *
 * ⚠ 纪律：常量与材料包**逐字对齐**，不许"差不多"。改一处就要改测试。
 */

export const FILE_INDEX = 8;          // WatchfaceProtocol.kt:8
export const MAX_BYTES = 0x320000;    // WatchfaceProtocol.kt:9
export const BLOCK_BYTES = 4096;      // WatchfaceProtocol.kt:10
export const HEADER_SIZE = 21;        // WatchfaceProtocol.kt:11
export const FILE_HEADER_SIZE = 16;   // WatchfaceProtocol.kt:12
export const MIN_BODY_BYTES = 0x340;  // WatchfaceProtocol.kt:19

export const OPCODE_AUTH = 0xa5;                 // CorosBleConstants.kt:27
export const OPCODE_WATCHFACE_INVENTORY = 0x96;  // CorosBleConstants.kt:28
export const OPCODE_WATCHFACE_BLOCK = 0x78;      // CorosBleConstants.kt:29

export const SERVICE_CONTROL = "6e400001-b5a3-f393-e0a9-77656c6f6f70";
export const SERVICE_BULK = "6e400001-b5a3-f393-e0a9-e50e24dcca9e";
export const CHAR_CONTROL_WRITE = "6e400002-b5a3-f393-e0a9-77656c6f6f70";
export const CHAR_CONTROL_NOTIFY = "6e400003-b5a3-f393-e0a9-77656c6f6f70";
export const CHAR_BULK_WRITE = "6e400002-b5a3-f393-e0a9-e50e24dcca9e";
export const CHAR_BULK_NOTIFY = "6e400003-b5a3-f393-e0a9-e50e24dcca9e";
export const CHAR_BATTERY = "00002a19-0000-1000-8000-00805f9b34fb";
export const CHAR_DEVICE_NAME = "00002a00-0000-1000-8000-00805f9b34fb";
export const CHAR_MODEL_NUMBER = "00002a24-0000-1000-8000-00805f9b34fb";

export const REQUEST_MTU = 247;       // CorosBleConstants.kt:32

/* ------------------------------------------------------------------ *
 * CRC
 * ------------------------------------------------------------------ */
const CRC16_TABLE = (() => {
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

/** CRC16/CCITT-FALSE，初值 0xFFFF（Crc16.kt:20）。 */
export function crc16Ccitt(bytes, offset = 0, length = bytes.length - offset) {
  let crc = 0xffff;
  const end = offset + length;
  for (let i = offset; i < end; i++) {
    crc = ((crc << 8) ^ CRC16_TABLE[((crc >>> 8) ^ (bytes[i] & 0xff)) & 0xff]) & 0xffff;
  }
  return crc;
}

/** CRC-32/MPEG-2：不反转输出、不异或 0xFFFFFFFF（CorosAccountAuth.kt:151）。 */
export function crc32Mpeg2(bytes) {
  let crc = 0xffffffff >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    crc = (crc ^ ((bytes[i] & 0xff) << 24)) >>> 0;
    for (let k = 0; k < 8; k++) {
      crc = crc & 0x80000000 ? (((crc << 1) >>> 0) ^ 0x04c11db7) >>> 0 : (crc << 1) >>> 0;
    }
  }
  return crc >>> 0;
}

/** 8 位和校验（WatchfaceProtocol.kt:81 / CorosBleManager.kt 各处）。 */
export function sum8(bytes, from = 0, to = bytes.length) {
  let s = 0;
  for (let i = from; i < to; i++) s = (s + (bytes[i] & 0xff)) & 0xff;
  return s;
}

/* ------------------------------------------------------------------ *
 * BIN → 带 HF 头的文件
 * ------------------------------------------------------------------ */

/**
 * 编码表盘文件（加 16 字节 HF 头），并**完整复刻材料包的四项入参校验**。
 * 校验不通过直接抛错 —— 这是"格式校验"能力的真身，与 magic 无关。
 * @param {Uint8Array} body 原始 BIN
 * @returns {{file:Uint8Array, faceId:number, magic:string}}
 */
export function encodeWatchfaceFile(body) {
  const b = toU8(body);
  if (b.length < MIN_BODY_BYTES || b.length + FILE_HEADER_SIZE > MAX_BYTES) {
    throw new Error(`BIN 体积不合法：${b.length} 字节`);
  }
  const storedLen = readU32LE(b, 8);
  const storedCrc = readU16LE(b, 12);
  const bodyCrc = crc16Ccitt(b, 18, b.length - 18);
  if (storedLen !== b.length - 18 || storedCrc !== bodyCrc) {
    throw new Error("BIN 长度字段或 CRC16 校验不通过");
  }
  const faceId = readU32LE(b, 4) >>> 0;
  if (faceId === 0xffffffff) throw new Error("BIN 的 faceId 无效");

  const file = new Uint8Array(FILE_HEADER_SIZE + b.length);
  file[0] = 0x48; file[1] = 0x46;          // "HF"
  file[2] = 0;
  file[3] = FILE_INDEX;
  writeU32LE(file, 4, 0);                   // reserved
  writeU32LE(file, 8, b.length);
  writeU16LE(file, 12, crc16Ccitt(b));
  writeU16LE(file, 14, crc16Ccitt(file, 0, 14));
  file.set(b, FILE_HEADER_SIZE);

  let magic = "";
  for (let i = 0; i < 4; i++) magic += String.fromCharCode(b[i] & 0xff);
  return { file, faceId, magic };
}

/**
 * 21 字节块头（WatchfaceProtocol.kt:61）。
 * @param {Uint8Array} block 块数据（1..4096 字节）
 * @param {number} offset 块在**整个 file（含 HF 头）**里的偏移
 * @param {number} total file 总长
 * @param {number} slot 目标槽位 0..9
 */
export function encodeBlockHeader(block, offset, total, slot) {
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

/** 解析表盘槽位清单（WatchfaceProtocol.kt:100）。 */
export function decodeInventory(payload, padsToTen = true) {
  const p = toU8(payload);
  if (padsToTen && (p.length === 20 || p.length === 40)) {
    const ids = new Array(10).fill(0xffffffff);
    for (let i = 0; i < 10; i++) {
      ids[i] = i * 4 < p.length ? readU32LE(p, i * 4) >>> 0 : 0xffffffff;
    }
    return ids;
  }
  if (p.length % 4 !== 0 || p.length < 4 || p.length > 40) {
    throw new Error(`槽位清单长度不合法：${p.length}`);
  }
  const count = p.length / 4;
  const ids = [];
  for (let i = 0; i < count; i++) ids.push(readU32LE(p, i * 4) >>> 0);
  return ids;
}

/** 找第一个空槽位（0xFFFFFFFF）；没有则抛错（WatchfaceProtocol.kt:124）。 */
export function findEmptySlot(ids) {
  for (let i = 0; i < ids.length; i++) if (ids[i] === 0xffffffff) return i;
  throw new Error("手表上没有空槽位，请先删掉一个表盘");
}

/* ------------------------------------------------------------------ *
 * 控制通道分帧 / 解帧（CorosBleManager.kt:401 起）
 * ------------------------------------------------------------------ */

/**
 * frame_message：logical = payload + checksum(1B)；每帧 [opcode, remaining] + data。
 * remaining 从 frameCount-1 递减到 0。
 */
export function frameMessage(opcode, payload, maximum = 20) {
  const p = toU8(payload);
  const logical = new Uint8Array(p.length + 1);
  logical.set(p, 0);
  logical[p.length] = sum8(p);
  const frameDataSize = Math.max(1, maximum - 2);
  const frameCount = Math.max(1, Math.ceil(logical.length / frameDataSize));
  const frames = [];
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

/**
 * MessageDecoder：把陆续到达的通知帧拼回一个 payload，并验证校验和。
 * 与 Kotlin 版同形 —— **只认 expectedOpcode**，其余帧跳过；序号不连续即失败。
 */
export class MessageDecoder {
  constructor(expectedOpcode, timeoutMs = 15000, now = () => Date.now()) {
    this.opcode = expectedOpcode & 0xff;
    this.timeoutMs = timeoutMs;
    this.now = now;
    this.deadline = now() + timeoutMs;
    this.remaining = null;
    this.chunks = [];
    this.size = 0;
    this.error = "";
  }
  /** 喂一帧通知。@returns {null|Uint8Array|false} null=还没收完；Uint8Array=收齐；false=出错 */
  push(frame) {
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
    if (this.size > 4096) { this.error = "响应过大"; return false; }
    if (rem !== 0) return null;
    const full = concat(this.chunks, this.size);
    if (!full.length) return null;
    const data = full.subarray(0, full.length - 1);
    if ((full[full.length - 1] & 0xff) !== sum8(data)) {
      this.error = "响应校验和不通过";
      return false;
    }
    return data;
  }
  expired() { return this.now() > this.deadline; }
}

/* ------------------------------------------------------------------ *
 * 字节工具
 * ------------------------------------------------------------------ */
export function toU8(x) {
  if (x instanceof Uint8Array) return x;
  if (ArrayBuffer.isView(x)) return new Uint8Array(x.buffer, x.byteOffset, x.byteLength);
  if (x instanceof ArrayBuffer) return new Uint8Array(x);
  return new Uint8Array(x || 0);
}
export function concat(parts, size) {
  const n = size ?? parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
export function readU32LE(b, o) {
  return ((b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000) >>> 0;
}
export function readU16LE(b, o) { return (b[o] | (b[o + 1] << 8)) & 0xffff; }
export function writeU32LE(b, o, v) {
  b[o] = v & 0xff; b[o + 1] = (v >>> 8) & 0xff; b[o + 2] = (v >>> 16) & 0xff; b[o + 3] = (v >>> 24) & 0xff;
}
export function writeU16LE(b, o, v) { b[o] = v & 0xff; b[o + 1] = (v >>> 8) & 0xff; }
export function bytesToHex(b, limit = 64) {
  const u = toU8(b);
  let s = "";
  for (let i = 0; i < u.length && i < limit; i++) s += (u[i] & 0xff).toString(16).padStart(2, "0");
  return s + (u.length > limit ? "…" : "");
}
