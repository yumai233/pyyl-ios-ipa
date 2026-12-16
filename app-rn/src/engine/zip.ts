/**
 * zip.ts —— 最小 ZIP 写入/读取器（store，不压缩）。
 * 用途：把编辑器 design.json 打成一个真实可解压的 .zip 包（发布 / 导出）；
 * 读取公开作品的设计源包 ZIP（R01 design-package 全是 STORE，不压 deflate）。
 * 不依赖 zlib / node:zlib，因此能在 Hermes 上跑。
 */
import {decodeUtf8} from '../editor-core/bytes.mjs';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = (CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)) >>> 0;
  return (c ^ 0xffffffff) >>> 0;
}

const enc = (s: string): Uint8Array => {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
};

function u16(v: number): number[] {
  return [v & 0xff, (v >>> 8) & 0xff];
}
function u32(v: number): number[] {
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
}

export type ZipEntry = {name: string; data: Uint8Array};

/** 生成 ZIP 字节（UTF-8 文件名标记，无压缩）。 */
export function buildZip(entries: ZipEntry[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  const central: number[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = enc(entry.name);
    const crc = crc32(entry.data);
    const local = [
      ...u32(0x04034b50),
      ...u16(20),
      ...u16(0x0800),
      ...u16(0),
      ...u16(0),
      ...u16(0),
      ...u32(crc),
      ...u32(entry.data.length),
      ...u32(entry.data.length),
      ...u16(name.length),
      ...u16(0),
    ];
    const localBytes = new Uint8Array(local.length + name.length + entry.data.length);
    localBytes.set(local, 0);
    localBytes.set(name, local.length);
    localBytes.set(entry.data, local.length + name.length);
    chunks.push(localBytes);

    central.push(
      ...u32(0x02014b50),
      ...u16(20),
      ...u16(20),
      ...u16(0x0800),
      ...u16(0),
      ...u16(0),
      ...u16(0),
      ...u32(crc),
      ...u32(entry.data.length),
      ...u32(entry.data.length),
      ...u16(name.length),
      ...u16(0),
      ...u16(0),
      ...u16(0),
      ...u16(0),
      ...u32(0),
      ...u32(offset),
    );
    central.push(...name);
    offset += localBytes.length;
  }

  const centralBytes = new Uint8Array(central);
  const end = new Uint8Array([
    ...u32(0x06054b50),
    ...u16(0),
    ...u16(0),
    ...u16(entries.length),
    ...u16(entries.length),
    ...u32(centralBytes.length),
    ...u32(offset),
    ...u16(0),
  ]);

  const total = offset + centralBytes.length + end.length;
  const out = new Uint8Array(total);
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.length;
  }
  out.set(centralBytes, p);
  p += centralBytes.length;
  out.set(end, p);
  return out;
}

/**
 * 读取 STORE-only ZIP（设计源包 / 自己写的导出包）。
 * 从中央目录读条目，再用本地文件头定位数据；不支持的压缩方式如实拒绝。
 */
export function readZipStored(bytes: Uint8Array): ZipEntry[] {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (data.length < 22) throw new Error('不是有效的 ZIP 文件（太短）');
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let eocd = -1;
  const min = Math.max(0, data.length - 0xffff - 22);
  for (let i = data.length - 22; i >= min; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 ZIP 文件（找不到目录）');
  const count = view.getUint16(eocd + 10, true);
  let cd = view.getUint32(eocd + 16, true);
  const out: ZipEntry[] = [];
  for (let index = 0; index < count; index += 1) {
    if (cd + 46 > data.length || view.getUint32(cd, true) !== 0x02014b50) {
      throw new Error('ZIP 目录损坏');
    }
    const method = view.getUint16(cd + 10, true);
    const compSize = view.getUint32(cd + 20, true);
    const nameLen = view.getUint16(cd + 28, true);
    const extraLen = view.getUint16(cd + 30, true);
    const commentLen = view.getUint16(cd + 32, true);
    const localOffset = view.getUint32(cd + 42, true);
    const name = decodeUtf8(data.subarray(cd + 46, cd + 46 + nameLen));
    if (localOffset + 30 > data.length || view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error(`ZIP 条目头损坏：${name}`);
    }
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const start = localOffset + 30 + localNameLen + localExtraLen;
    if (start + compSize > data.length) throw new Error(`ZIP 条目被截断：${name}`);
    if (method !== 0) throw new Error(`设计包里的 ${name} 使用了压缩格式，暂不支持`);
    out.push({name, data: new Uint8Array(data.subarray(start, start + compSize))});
    cd += 46 + nameLen + extraLen + commentLen;
  }
  if (!out.length) throw new Error('ZIP 里没有文件');
  return out;
}
