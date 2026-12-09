/* ============================================================
   zipRead — 内存 ZIP 读取（P15，我们自己的实现）
   ------------------------------------------------------------
   为什么不用 C-LINK 的 zipRead.ts：它在 P01 里是「C-LINK 自写」（E 组），
   行为很短（EOCD/中央目录、store + deflate、拒绝 ZIP64/加密），我们按行为重写。
   接口与存档层期望的一致：readZip(buf) → ZipEntry[]（.path/.directory/.size/
   .compressedSize/.read()），另有 ZipError 与 unsafeZipPath。
   ============================================================ */
import { inflateRawSync } from "node:zlib";

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

export class ZipError extends Error {}

export function readZip(zip) {
  const buf = Buffer.isBuffer(zip) ? zip : Buffer.from(zip);
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === SIG_EOCD) { end = i; break; }
  }
  if (end < 0) throw new ZipError("This isn't a ZIP archive.");
  const count = buf.readUInt16LE(end + 10);
  const size = buf.readUInt32LE(end + 12);
  const start = buf.readUInt32LE(end + 16);
  if (count === 0xffff || start === 0xffffffff) throw new ZipError("ZIP64 archives aren't supported.");
  if (start + size > end) throw new ZipError("The ZIP archive is damaged.");

  const entries = [];
  let at = start;
  for (let n = 0; n < count; n++) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== SIG_CENTRAL) throw new ZipError("The ZIP archive is damaged.");
    const flags = buf.readUInt16LE(at + 8);
    const method = buf.readUInt16LE(at + 10);
    const compressedSize = buf.readUInt32LE(at + 20);
    const uncompressed = buf.readUInt32LE(at + 24);
    const nameLength = buf.readUInt16LE(at + 28);
    const extraLength = buf.readUInt16LE(at + 30);
    const commentLength = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.toString(flags & 0x800 ? "utf8" : "latin1", at + 46, at + 46 + nameLength);
    at += 46 + nameLength + extraLength + commentLength;
    if (flags & 0x1) throw new ZipError("Encrypted ZIP archives aren't supported.");
    if (method !== 0 && method !== 8) throw new ZipError(`The ZIP archive uses a compression method this app can't read (${method}).`);
    entries.push({
      path: name,
      directory: name.endsWith("/"),
      size: uncompressed,
      compressedSize,
      read() {
        if (local + 30 > buf.length || buf.readUInt32LE(local) !== SIG_LOCAL) throw new ZipError("The ZIP archive is damaged.");
        const dataAt = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
        if (dataAt + compressedSize > buf.length) throw new ZipError("The ZIP archive is truncated.");
        const raw = buf.subarray(dataAt, dataAt + compressedSize);
        const data = method === 0 ? Buffer.from(raw) : inflateRawSync(raw, { maxOutputLength: Math.max(uncompressed, 1) });
        if (data.length !== uncompressed) throw new ZipError("The ZIP archive contains a truncated file.");
        return data;
      },
    });
  }
  return entries;
}

export function unsafeZipPath(name) {
  return !name
    || name.startsWith("/")
    || name.includes("\\")
    || name.split("/").includes("..")
    || /[\u0000-\u001f]/.test(name)
    || /^[a-z]:/i.test(name);
}
