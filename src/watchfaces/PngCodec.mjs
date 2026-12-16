import { inflateSync } from "node:zlib";
const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const ADAM7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2]
];
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
function decodePng(file) {
  const bytes = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(SIGNATURE)) throw new Error("Not a PNG image.");
  let width = 0, height = 0, depth = 0, colorType = 0, interlace = 0;
  let palette, transparency;
  const idat = [];
  for (let offset = 8; offset + 12 <= bytes.length; ) {
    const length = bytes.readUInt32BE(offset), type = bytes.toString("latin1", offset + 4, offset + 8);
    const body = bytes.subarray(offset + 8, offset + 8 + length);
    if (body.length !== length) throw new Error("Truncated PNG image.");
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      depth = body[8];
      colorType = body[9];
      interlace = body[12];
    } else if (type === "PLTE") palette = body;
    else if (type === "tRNS") transparency = body;
    else if (type === "IDAT") idat.push(body);
    else if (type === "IEND") break;
    offset += 12 + length;
  }
  const channels = CHANNELS[colorType];
  if (!width || !height || width > 8192 || height > 8192 || !channels || ![1, 2, 4, 8, 16].includes(depth) || colorType === 3 && (!palette || depth === 16) || (colorType === 2 || colorType >= 4) && depth < 8) {
    throw new Error("Unsupported PNG image.");
  }
  const bitsPerPixel = channels * depth, stride = (w) => Math.ceil(w * bitsPerPixel / 8);
  const raw = inflateSync(Buffer.concat(idat), { maxOutputLength: height * (stride(width) + 1) + 7 * height * 2 + 64 });
  const pixelBytes = Math.max(1, bitsPerPixel >> 3);
  const out = new Uint8Array(width * height * 4);
  const rgba8 = colorType === 6 && depth === 8, rgb8 = colorType === 2 && depth === 8 && !transparency;
  let cursor = 0;
  const pass = (x0, y0, dx, dy) => {
    const w = Math.ceil((width - x0) / dx), h = Math.ceil((height - y0) / dy);
    if (w <= 0 || h <= 0) return;
    const rowBytes = stride(w);
    let previous = new Uint8Array(rowBytes), current = new Uint8Array(rowBytes);
    for (let row = 0; row < h; row++) {
      if (cursor + 1 + rowBytes > raw.length) throw new Error("Truncated PNG image data.");
      const filter = raw[cursor++], n = pixelBytes;
      switch (filter) {
        case 0:
          current.set(raw.subarray(cursor, cursor + rowBytes));
          break;
        case 1:
          for (let i = 0; i < rowBytes; i++) current[i] = raw[cursor + i] + (i >= n ? current[i - n] : 0);
          break;
        case 2:
          for (let i = 0; i < rowBytes; i++) current[i] = raw[cursor + i] + previous[i];
          break;
        case 3:
          for (let i = 0; i < rowBytes; i++) current[i] = raw[cursor + i] + ((i >= n ? current[i - n] : 0) + previous[i] >> 1);
          break;
        case 4:
          for (let i = 0; i < rowBytes; i++) {
            const a = i >= n ? current[i - n] : 0, b = previous[i], c = i >= n ? previous[i - n] : 0;
            const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
            current[i] = raw[cursor + i] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          }
          break;
        default:
          throw new Error("Invalid PNG filter.");
      }
      cursor += rowBytes;
      const at = ((y0 + row * dy) * width + x0) * 4;
      if (rgba8 && dx === 1) out.set(current, at);
      else if (rgb8 && dx === 1) for (let column = 0, from = 0, to = at; column < w; column++, from += 3, to += 4) {
        out[to] = current[from];
        out[to + 1] = current[from + 1];
        out[to + 2] = current[from + 2];
        out[to + 3] = 255;
      }
      else for (let column = 0; column < w; column++) writePixel(current, column, out, at + column * dx * 4);
      [previous, current] = [current, previous];
    }
  };
  const sample = (row, index) => {
    if (depth === 8) return row[index];
    if (depth === 16) return row[index * 2];
    const perByte = 8 / depth, shift = 8 - depth * (index % perByte + 1);
    return row[Math.floor(index / perByte)] >> shift & (1 << depth) - 1;
  };
  const scale = (value) => depth >= 8 ? value : Math.round(value * 255 / ((1 << depth) - 1));
  const exact = (row, index) => depth === 16 ? row[index * 2] << 8 | row[index * 2 + 1] : sample(row, index);
  function writePixel(row, column, target, at) {
    const base = column * channels;
    if (colorType === 3) {
      const index = sample(row, column);
      target[at] = palette[index * 3] ?? 0;
      target[at + 1] = palette[index * 3 + 1] ?? 0;
      target[at + 2] = palette[index * 3 + 2] ?? 0;
      target[at + 3] = transparency && index < transparency.length ? transparency[index] : 255;
      return;
    }
    if (colorType === 0 || colorType === 4) {
      target[at] = target[at + 1] = target[at + 2] = scale(sample(row, base));
      target[at + 3] = colorType === 4 ? sample(row, base + 1) : transparency && transparency.length >= 2 && exact(row, base) === transparency.readUInt16BE(0) ? 0 : 255;
      return;
    }
    target[at] = sample(row, base);
    target[at + 1] = sample(row, base + 1);
    target[at + 2] = sample(row, base + 2);
    target[at + 3] = colorType === 6 ? sample(row, base + 3) : transparency && transparency.length >= 6 && [0, 1, 2].every((k) => exact(row, base + k) === transparency.readUInt16BE(k * 2)) ? 0 : 255;
  }
  if (interlace) for (const [x0, y0, dx, dy] of ADAM7) pass(x0, y0, dx, dy);
  else pass(0, 0, 1, 1);
  return { width, height, data: out };
}
/**
 * FX-1496：按**文件头**认出真实图片格式（不看后缀）。
 * 为什么要有这个：站长上传的「png」有一半其实是 JPEG/WebP（Windows 里改个后缀很容易），
 * 而我们的包合同是 `assets/images/<id>.png` ⇒ `decodePng` 只会回一句 "Not a PNG image."，
 * 用户看着一个 .png 后缀被告知"不是 PNG"，无从下手。这里把**真实格式**说出来。
 * @param {Buffer|Uint8Array} bytes
 * @returns {"png"|"jpeg"|"gif"|"webp"|"bmp"|"heic"|"avif"|"unknown"}
 */
export function sniffImageFormat(bytes) {
  const b = bytes && (Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes));
  if (!b || b.length < 12) return "unknown";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b.toString("latin1", 0, 3) === "GIF") return "gif";
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "webp";
  if (b[0] === 0x42 && b[1] === 0x4d) return "bmp";
  if (b.toString("latin1", 4, 8) === "ftyp") {
    const brand = b.toString("latin1", 8, 12);
    if (/^avi[fs]$/.test(brand)) return "avif";
    if (/^(heic|heix|hevc|heim|heis|mif1|msf1)$/.test(brand)) return "heic";
  }
  return "unknown";
}

/** 人话格式名（给报错用）。 */
export function imageFormatLabel(format) {
  return ({ png: "PNG", jpeg: "JPEG", gif: "GIF", webp: "WebP", bmp: "BMP", heic: "HEIC", avif: "AVIF" })[String(format || "")] || "不是图片";
}

/** 一句话说清「为什么 .png 后缀却解不开」。 */
export function imageFormatAdvice(bytes) {
  const format = sniffImageFormat(bytes);
  if (format === "png") return "";
  if (format === "unknown") return "这个文件的头 12 个字节不是任何已知图片格式（可能是文本/压缩包改的后缀）";
  return `这个文件其实是 ${imageFormatLabel(format)}，只是后缀写成了 .png —— 请用图片工具另存为真 PNG 再上传`;
}

export {
  decodePng
};
