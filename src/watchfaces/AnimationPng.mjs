/* ============================================================
   AnimationPng.mjs —— 把「一串 RGBA 帧」打包成一个 **APNG**（.png，动图）
   ------------------------------------------------------------
   为什么用 APNG 而不是 GIF / 视频（2026-11-22 实测结论）：
     · **1 个请求**：40 张 PNG 轮播要 40 次请求，在那台 1Mbps 源站上是灾难；
     · **逐帧解码**：内存峰值 ≈1 帧（几十 KB），不是「整张雪碧图 3.9MB 常驻」；
     · **透明 + 原生自动播放**：不需要 JS，也不像视频会被省电模式拦；
     · **零新依赖**：只用我们已经有的 PNG 编码器 + zlib，不引编解码器。
   APNG = PNG 的超集：IHDR + acTL +（fcTL + IDAT/fdAT）×N + IEND。
   ⚠ 容器里**只搬 IDAT 的 zlib 数据**，不重新压缩，所以字节数是「各帧 PNG 之和 + 少量头」。
   ============================================================ */

import { crc32of } from "../backup/ZipReader.mjs";
import { encodePngRgba } from "./ThumbnailPng.mjs";

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** 一个 PNG chunk：长度 + 类型 + 数据 + CRC（CRC 覆盖「类型 + 数据」）。 */
export function pngChunk(type, data = Buffer.alloc(0)) {
  const typeBuf = Buffer.from(type, "latin1");
  const body = Buffer.concat([typeBuf, data]);
  const out = Buffer.alloc(8 + data.length + 4);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32of(body) >>> 0, 8 + data.length);
  return out;
}

/** 从一张普通 PNG 里取出 IHDR 与拼接后的 IDAT 数据（其余 chunk 丢弃）。 */
export function splitPng(pngBytes) {
  const buf = Buffer.isBuffer(pngBytes) ? pngBytes : Buffer.from(pngBytes);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) throw new Error("不是 PNG。");
  let offset = 8;
  let ihdr = null;
  const idat = [];
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString("latin1", offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") ihdr = Buffer.from(data);
    else if (type === "IDAT") idat.push(Buffer.from(data));
    else if (type === "IEND") break;
    offset += 8 + length + 4;
  }
  if (!ihdr) throw new Error("PNG 里没有 IHDR。");
  if (!idat.length) throw new Error("PNG 里没有 IDAT。");
  return { ihdr, idat: Buffer.concat(idat) };
}

/**
 * 把若干帧打成 APNG。
 * @param {{width:number,height:number,data:Uint8Array}[]} frames 第一帧决定画布尺寸
 * @param {number[]} delaysMs 每帧时长（毫秒）
 * @param {{plays?:number}} opts plays=0 表示无限循环
 * @returns {Buffer}
 */
export function animationApngBytes(frames, delaysMs, opts = {}) {
  if (!Array.isArray(frames) || !frames.length) throw new Error("APNG 至少要一帧。");
  const width = frames[0].width | 0;
  const height = frames[0].height | 0;
  if (frames.some((f) => (f.width | 0) !== width || (f.height | 0) !== height)) {
    throw new Error("每一帧尺寸必须一致。");
  }
  const delays = Array.isArray(delaysMs) && delaysMs.length === frames.length ? delaysMs : null;
  const parts = [SIG];

  /* IHDR：用第一帧编出来的那份（RGBA8），保证与 IDAT 的位深/颜色类型一致。 */
  const encoded = frames.map((f) => splitPng(encodePngRgba(Buffer.from(f.data), width, height)));
  parts.push(pngChunk("IHDR", encoded[0].ihdr));

  /* acTL：帧数 + 播放次数（0 = 无限） */
  const actl = Buffer.alloc(8);
  actl.writeUInt32BE(frames.length, 0);
  actl.writeUInt32BE(Math.max(0, Number(opts.plays) || 0), 4);
  parts.push(pngChunk("acTL", actl));

  let sequence = 0;
  frames.forEach((_, index) => {
    const delayMs = Math.max(1, Math.round(Number(delays?.[index]) || 100));
    /* fcTL：序号、宽高、偏移、delay_num/den、dispose=0（不清理）、blend=0（覆盖） */
    const fctl = Buffer.alloc(26);
    fctl.writeUInt32BE(sequence++, 0);
    fctl.writeUInt32BE(width, 4);
    fctl.writeUInt32BE(height, 8);
    fctl.writeUInt32BE(0, 12);
    fctl.writeUInt32BE(0, 16);
    fctl.writeUInt16BE(delayMs, 20);       // 分子
    fctl.writeUInt16BE(1000, 22);          // 分母 ⇒ 毫秒
    fctl.writeUInt8(0, 24);                // dispose_op
    fctl.writeUInt8(0, 25);                // blend_op
    parts.push(pngChunk("fcTL", fctl));

    if (index === 0) {
      /* 第 0 帧用 IDAT（APNG 规范：首帧的 fcTL 之后仍是 IDAT）。 */
      parts.push(pngChunk("IDAT", encoded[0].idat));
    } else {
      /* 后续帧用 fdAT：序号 + 帧数据。 */
      const seq = Buffer.alloc(4);
      seq.writeUInt32BE(sequence++, 0);
      parts.push(pngChunk("fdAT", Buffer.concat([seq, encoded[index].idat])));
    }
  });

  parts.push(pngChunk("IEND"));
  return Buffer.concat(parts);
}

/**
 * FX-1636（S22）：**已编码好的 PNG 帧** → APNG。
 * 与 `animationApngBytes` 的区别：不要求 RGBA 原始帧，直接搬每帧 PNG 的 IDAT 数据 ——
 * 这样浏览器（canvas.toBlob 出来的 PNG）或任何现成 PNG 帧都能打包，不需要解码器。
 * @param {Buffer[]} pngFrames 每帧一张完整 PNG（尺寸必须一致）
 * @param {number[]} delaysMs
 * @param {{plays?:number}} opts
 */
export function apngFromPngFrames(pngFrames, delaysMs, opts = {}) {
  const list = Array.isArray(pngFrames) ? pngFrames.filter(Boolean) : [];
  if (!list.length) throw new Error("APNG 至少要一帧。");
  const encoded = list.map((png) => splitPng(png));
  const ihdr = encoded[0].ihdr;
  const width = ihdr.readUInt32BE(0);
  const height = ihdr.readUInt32BE(4);
  const delays = Array.isArray(delaysMs) && delaysMs.length === encoded.length ? delaysMs : null;
  const parts = [SIG, pngChunk("IHDR", ihdr)];
  const actl = Buffer.alloc(8);
  actl.writeUInt32BE(encoded.length, 0);
  actl.writeUInt32BE(Math.max(0, Number(opts.plays) || 0), 4);
  parts.push(pngChunk("acTL", actl));
  let sequence = 0;
  encoded.forEach((frame, index) => {
    const delayMs = Math.max(1, Math.round(Number(delays?.[index]) || 100));
    const fctl = Buffer.alloc(26);
    fctl.writeUInt32BE(sequence++, 0);
    fctl.writeUInt32BE(width, 4);
    fctl.writeUInt32BE(height, 8);
    fctl.writeUInt32BE(0, 12);
    fctl.writeUInt32BE(0, 16);
    fctl.writeUInt16BE(Math.min(65535, delayMs), 20);
    fctl.writeUInt16BE(1000, 22);
    fctl.writeUInt8(0, 24);
    fctl.writeUInt8(0, 25);
    parts.push(pngChunk("fcTL", fctl));
    if (index === 0) parts.push(pngChunk("IDAT", frame.idat));
    else {
      const seq = Buffer.alloc(4);
      seq.writeUInt32BE(sequence++, 0);
      parts.push(pngChunk("fdAT", Buffer.concat([seq, frame.idat])));
    }
  });
  parts.push(pngChunk("IEND"));
  return Buffer.concat(parts);
}

/** 读回 APNG 的头（给测试与「发布前自检」用）：帧数、画布尺寸、每帧时长。 */export function readApngInfo(pngBytes) {
  const buf = Buffer.isBuffer(pngBytes) ? pngBytes : Buffer.from(pngBytes);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) throw new Error("不是 PNG。");
  let offset = 8;
  let width = 0, height = 0, frames = 0, plays = 0;
  const delays = [];
  let isApng = false;
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString("latin1", offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") { width = data.readUInt32BE(0); height = data.readUInt32BE(4); }
    else if (type === "acTL") { isApng = true; frames = data.readUInt32BE(0); plays = data.readUInt32BE(4); }
    else if (type === "fcTL") {
      const num = data.readUInt16BE(20), den = data.readUInt16BE(22) || 1000;
      delays.push(Math.round((num / den) * 1000));
    } else if (type === "IEND") break;
    offset += 8 + length + 4;
  }
  return { isApng, width, height, frames, plays, delays };
}
