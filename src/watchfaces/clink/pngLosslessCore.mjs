/* ============================================================
   pngLosslessCore — 纯 JS PNG 无损重编码 / 精确调色板核心
   ------------------------------------------------------------
   不依赖 Buffer / node:zlib / node:crypto；deflate / inflate /
   sha256 由平台适配器提供：
     adapter.deflate(Uint8Array, {level, memLevel}) -> Promise<Uint8Array>
     adapter.inflate(Uint8Array, {maxOutputLength})   -> Promise<Uint8Array>
   算法逐条对齐 C-LINK 0.2.0 pngRecompress：
     · 丢弃纯元数据 chunk（iTXt/tEXt/zTXt/pHYs/tIME/eXIf）；
     · 8-bit 非隔行按候选过滤器（None / Sub / Up / Average / Paeth /
       adaptive）重滤 + 最高级别 deflate，只有严格更小才替换；
     · 精确调色板保留 gAMA/cHRM/sRGB/iCCP，透明度项排前写 tRNS；
     · 写回后再解一次校验未滤波像素逐字节不变，避免错误改写。
   ============================================================ */
import {
  PNG_METADATA_DROP_CHUNKS,
  PNG_COLOR_CHUNKS,
  LINK_FILTER_CANDIDATES,
  DEFAULT_MAX_PIXEL_BYTES,
} from './compressionPolicy.mjs';

const SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const DROP = new Set(PNG_METADATA_DROP_CHUNKS);
const COLOR = new Set(PNG_COLOR_CHUNKS);
const BPP = {0: 1, 2: 3, 4: 2, 6: 4};

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes, start = 0, end = bytes.length) {
  let crc = 0xffffffff;
  for (let i = start; i < end; i += 1) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export function concatBytes(parts) {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export function bytesEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

function asciiType(view, offset) {
  let s = '';
  for (let i = 0; i < 4; i += 1) s += String.fromCharCode(view.getUint8(offset + i));
  return s;
}

function writeU32(out, at, value) {
  out[at] = (value >>> 24) & 0xff;
  out[at + 1] = (value >>> 16) & 0xff;
  out[at + 2] = (value >>> 8) & 0xff;
  out[at + 3] = value & 0xff;
}

export function readPngChunks(png) {
  const bytes = png instanceof Uint8Array ? png : new Uint8Array(png || []);
  if (bytes.length < 33) return undefined;
  for (let i = 0; i < 8; i += 1) if (bytes[i] !== SIGNATURE[i]) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks = [];
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset);
    const end = offset + 12 + length;
    if (end > bytes.length) return undefined;
    const type = asciiType(view, offset + 4);
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    chunks.push({type, data, length});
    offset = end;
    if (type === 'IEND') return chunks;
  }
  return undefined;
}

export function writePngChunk(type, data) {
  const body = data instanceof Uint8Array ? data : new Uint8Array(data || []);
  const out = new Uint8Array(12 + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, body.length);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i) & 0xff;
  out.set(body, 8);
  const crcInput = concatBytes([out.subarray(4, 8), body]);
  view.setUint32(8 + body.length, crc32(crcInput));
  return out;
}

export function parsePngHeader(chunks) {
  const header = chunks?.[0];
  if (!header || header.type !== 'IHDR' || header.data.length !== 13) return null;
  const v = new DataView(header.data.buffer, header.data.byteOffset, header.data.byteLength);
  return {
    width: v.getUint32(0),
    height: v.getUint32(4),
    bitDepth: header.data[8],
    colorType: header.data[9],
    compression: header.data[10],
    filter: header.data[11],
    interlace: header.data[12],
    raw: header.data,
  };
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

export function unfilterRows(raw, height, stride, bpp) {
  if (!raw || raw.length !== height * (stride + 1)) return undefined;
  const pixels = new Uint8Array(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const source = y * (stride + 1) + 1;
    const row = y * stride;
    const previous = row - stride;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= bpp ? pixels[row + x - bpp] : 0;
      const up = y > 0 ? pixels[previous + x] : 0;
      const upLeft = y > 0 && x >= bpp ? pixels[previous + x - bpp] : 0;
      const value = raw[source + x];
      switch (filter) {
        case 0: pixels[row + x] = value; break;
        case 1: pixels[row + x] = (value + left) & 0xff; break;
        case 2: pixels[row + x] = (value + up) & 0xff; break;
        case 3: pixels[row + x] = (value + ((left + up) >> 1)) & 0xff; break;
        case 4: pixels[row + x] = (value + paeth(left, up, upLeft)) & 0xff; break;
        default: return undefined;
      }
    }
  }
  return pixels;
}

function filterRow(pixels, y, stride, bpp, filter, out, at) {
  const row = y * stride;
  const previous = row - stride;
  out[at] = filter;
  for (let x = 0; x < stride; x += 1) {
    const value = pixels[row + x];
    const left = x >= bpp ? pixels[row + x - bpp] : 0;
    const up = y > 0 ? pixels[previous + x] : 0;
    const upLeft = y > 0 && x >= bpp ? pixels[previous + x - bpp] : 0;
    let predicted = 0;
    if (filter === 1) predicted = left;
    else if (filter === 2) predicted = up;
    else if (filter === 3) predicted = (left + up) >> 1;
    else if (filter === 4) predicted = paeth(left, up, upLeft);
    out[at + 1 + x] = (value - predicted) & 0xff;
  }
}

/** filter=-1 时逐行比较 0..4 的绝对残差和，选最小（与 Link 一致，平手取靠前）。 */
export function filterImage(pixels, height, stride, bpp, filter) {
  const out = new Uint8Array(height * (stride + 1));
  const scratch = new Uint8Array(stride + 1);
  for (let y = 0; y < height; y += 1) {
    const at = y * (stride + 1);
    if (filter >= 0) {
      filterRow(pixels, y, stride, bpp, filter, out, at);
      continue;
    }
    let best = Infinity;
    for (let candidate = 0; candidate <= 4; candidate += 1) {
      filterRow(pixels, y, stride, bpp, candidate, scratch, 0);
      let sum = 0;
      for (let x = 1; x <= stride; x += 1) sum += scratch[x] < 128 ? scratch[x] : 256 - scratch[x];
      if (sum < best) {
        best = sum;
        out.set(scratch, at);
      }
    }
  }
  return out;
}

async function deflateBest(filtered, adapter) {
  const out = await adapter.deflate(filtered, {level: 9, memLevel: 9});
  if (!(out instanceof Uint8Array)) throw new Error('adapter.deflate must return Uint8Array');
  return out;
}

async function bestFilteredDeflate(pixels, height, stride, bpp, candidates, adapter) {
  let best;
  for (const filter of candidates) {
    const encoded = await deflateBest(filterImage(pixels, height, stride, bpp, filter), adapter);
    if (!best || encoded.length < best.length) best = encoded;
  }
  return best;
}

/**
 * 无损重编码：不改变像素、IHDR 格式与颜色信息。
 * 只有严格更小才返回新字节，否则原样返回（同一 Uint8Array 引用）。
 */
export async function recompressPngLosslessCore(png, adapter, options = {}) {
  const bytes = png instanceof Uint8Array ? png : new Uint8Array(png || []);
  if (!adapter || typeof adapter.deflate !== 'function' || typeof adapter.inflate !== 'function') return bytes;
  const chunks = readPngChunks(bytes);
  const header = parsePngHeader(chunks);
  if (!chunks || !header) return bytes;
  const idatParts = chunks.filter((c) => c.type === 'IDAT').map((c) => c.data);
  if (!idatParts.length) return bytes;
  const idat = concatBytes(idatParts);
  const maxPixelBytes = Number(options.maxPixelBytes) || DEFAULT_MAX_PIXEL_BYTES;
  const candidates = Array.isArray(options.candidates) && options.candidates.length
    ? options.candidates
    : LINK_FILTER_CANDIDATES;

  let imageData = idat;
  const bpp = BPP[header.colorType];
  if (header.bitDepth === 8 && bpp && header.interlace === 0 && header.width > 0 && header.height > 0) {
    const stride = header.width * bpp;
    const expected = header.height * (stride + 1);
    if (expected > 0 && expected <= maxPixelBytes) {
      let pixels;
      try {
        const raw = await adapter.inflate(idat, {maxOutputLength: expected});
        pixels = unfilterRows(raw, header.height, stride, bpp);
      } catch {
        pixels = undefined;
      }
      if (pixels) {
        try {
          const best = await bestFilteredDeflate(pixels, header.height, stride, bpp, candidates, adapter);
          if (best && best.length < imageData.length) {
            /* 写回前先校验：新流解出来必须与原未滤波像素逐字节一致。 */
            const checkRaw = await adapter.inflate(best, {maxOutputLength: expected});
            const checkPixels = unfilterRows(checkRaw, header.height, stride, bpp);
            if (checkPixels && bytesEqual(checkPixels, pixels)) imageData = best;
          }
        } catch {
          /* deflate 失败按原样处理 */
        }
      }
    }
  }

  const parts = [SIGNATURE];
  let wroteImageData = false;
  for (const chunk of chunks) {
    if (DROP.has(chunk.type)) continue;
    if (chunk.type === 'IDAT') {
      if (!wroteImageData) parts.push(writePngChunk('IDAT', imageData));
      wroteImageData = true;
      continue;
    }
    parts.push(writePngChunk(chunk.type, chunk.data));
  }
  const rewritten = concatBytes(parts);
  return rewritten.length < bytes.length ? rewritten : bytes;
}

function channelsOf(colorType) {
  if (colorType === 0) return 1;
  if (colorType === 2) return 3;
  if (colorType === 3) return 1;
  if (colorType === 4) return 2;
  if (colorType === 6) return 4;
  return 0;
}

/**
 * 解码常见 8-bit 非隔行 PNG 到直通 RGBA8（用于精确调色板与像素校验）。
 * 16-bit/隔行/其它不支持格式返回 undefined（调用方按不处理）。
 */
export async function decodeRgba8(png, adapter) {
  const chunks = readPngChunks(png);
  const header = parsePngHeader(chunks);
  if (!chunks || !header) return undefined;
  if (header.bitDepth !== 8 || header.interlace !== 0 || !header.width || !header.height) return undefined;
  const channels = channelsOf(header.colorType);
  if (!channels) return undefined;
  const paletteChunk = chunks.find((c) => c.type === 'PLTE');
  const trnsChunk = chunks.find((c) => c.type === 'tRNS');
  if (header.colorType === 3 && (!paletteChunk || !paletteChunk.data.length)) return undefined;
  const idat = concatBytes(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data));
  const stride = header.width * channels;
  const expected = header.height * (stride + 1);
  if (expected > DEFAULT_MAX_PIXEL_BYTES) return undefined;
  let raw;
  try {
    raw = await adapter.inflate(idat, {maxOutputLength: expected});
  } catch {
    return undefined;
  }
  const pixels = unfilterRows(raw, header.height, stride, channels);
  if (!pixels) return undefined;
  const out = new Uint8Array(header.width * header.height * 4);
  const palette = paletteChunk?.data || new Uint8Array(0);
  const trns = trnsChunk?.data || new Uint8Array(0);
  const transparentGray = header.colorType === 0 && trns.length >= 2 ? (trns[0] << 8) | trns[1] : -1;
  const transparentRgb = header.colorType === 2 && trns.length >= 6
    ? [(trns[0] << 8) | trns[1], (trns[2] << 8) | trns[3], (trns[4] << 8) | trns[5]]
    : null;
  for (let i = 0; i < header.width * header.height; i += 1) {
    const at = i * channels;
    const outAt = i * 4;
    if (header.colorType === 0) {
      const g = pixels[at];
      out[outAt] = g; out[outAt + 1] = g; out[outAt + 2] = g;
      out[outAt + 3] = g === transparentGray ? 0 : 255;
    } else if (header.colorType === 2) {
      const r = pixels[at], g = pixels[at + 1], b = pixels[at + 2];
      out[outAt] = r; out[outAt + 1] = g; out[outAt + 2] = b;
      out[outAt + 3] = transparentRgb && transparentRgb[0] === r && transparentRgb[1] === g && transparentRgb[2] === b ? 0 : 255;
    } else if (header.colorType === 3) {
      const idx = pixels[at];
      if (idx * 3 + 2 >= palette.length) return undefined;
      out[outAt] = palette[idx * 3];
      out[outAt + 1] = palette[idx * 3 + 1];
      out[outAt + 2] = palette[idx * 3 + 2];
      out[outAt + 3] = idx < trns.length ? trns[idx] : 255;
    } else if (header.colorType === 4) {
      const g = pixels[at], a = pixels[at + 1];
      out[outAt] = g; out[outAt + 1] = g; out[outAt + 2] = g; out[outAt + 3] = a;
    } else {
      out[outAt] = pixels[at];
      out[outAt + 1] = pixels[at + 1];
      out[outAt + 2] = pixels[at + 2];
      out[outAt + 3] = pixels[at + 3];
    }
  }
  return {width: header.width, height: header.height, data: out};
}

/** 精确调色板：首次出现顺序收集颜色，超过 256 色返回 null（与 Link toLut256 同序）。 */
export function toExactPalette(rgba) {
  const pixels = rgba.width * rgba.height;
  const indices = new Uint8Array(pixels);
  const seen = new Map();
  const palette = [];
  for (let i = 0; i < pixels; i += 1) {
    const at = i * 4;
    const key = ((rgba.data[at] << 24) | (rgba.data[at + 1] << 16) | (rgba.data[at + 2] << 8) | rgba.data[at + 3]) >>> 0;
    let index = seen.get(key);
    if (index === undefined) {
      if (seen.size >= 256) return null;
      index = seen.size;
      seen.set(key, index);
      palette.push(rgba.data[at], rgba.data[at + 1], rgba.data[at + 2], rgba.data[at + 3]);
    }
    indices[i] = index;
  }
  return {indices, palette: Uint8Array.from(palette), colors: seen.size};
}

/** 写入 8-bit 调色板 PNG（PLTE + 透明度在前 + tRNS），保留原图颜色 chunk。 */
export async function encodeIndexedPngCore(width, height, indices, palette, source, adapter, options = {}) {
  const entries = palette.length / 4;
  if (!Number.isInteger(entries) || entries < 1 || entries > 256 || width < 1 || height < 1 || indices.length !== width * height) {
    throw new Error('Invalid indexed image.');
  }
  const order = Array.from({length: entries}, (_, entry) => entry)
    .sort((a, b) => Number(palette[a * 4 + 3] === 255) - Number(palette[b * 4 + 3] === 255));
  const remap = new Uint8Array(entries);
  const plte = new Uint8Array(entries * 3);
  const alphas = [];
  order.forEach((from, to) => {
    remap[from] = to;
    plte[to * 3] = palette[from * 4];
    plte[to * 3 + 1] = palette[from * 4 + 1];
    plte[to * 3 + 2] = palette[from * 4 + 2];
    if (palette[from * 4 + 3] !== 255) alphas.push(palette[from * 4 + 3]);
  });
  const pixels = new Uint8Array(indices.length);
  for (let i = 0; i < indices.length; i += 1) {
    if (indices[i] >= entries) throw new Error('Invalid indexed image.');
    pixels[i] = remap[indices[i]];
  }
  const candidates = Array.isArray(options.candidates) && options.candidates.length
    ? options.candidates
    : LINK_FILTER_CANDIDATES;
  const imageData = await bestFilteredDeflate(pixels, height, width, 1, candidates, adapter);
  const header = new Uint8Array(13);
  const hv = new DataView(header.buffer);
  hv.setUint32(0, width);
  hv.setUint32(4, height);
  header[8] = 8;
  header[9] = 3;
  const sourceChunks = source ? readPngChunks(source) || [] : [];
  const colorChunks = sourceChunks.filter((chunk) => COLOR.has(chunk.type));
  const parts = [
    SIGNATURE,
    writePngChunk('IHDR', header),
    ...colorChunks.map((chunk) => writePngChunk(chunk.type, chunk.data)),
    writePngChunk('PLTE', plte),
    ...(alphas.length ? [writePngChunk('tRNS', Uint8Array.from(alphas))] : []),
    writePngChunk('IDAT', imageData),
    writePngChunk('IEND', new Uint8Array(0)),
  ];
  return concatBytes(parts);
}

/**
 * 把 <=256 色的 8-bit PNG 无损转成精确调色板 PNG。
 * 只有像素逐字节一致且严格更小时才返回新字节，否则返回 null。
 */
export async function exactPalettePngCore(png, adapter, options = {}) {
  const bytes = png instanceof Uint8Array ? png : new Uint8Array(png || []);
  const rgba = await decodeRgba8(bytes, adapter);
  if (!rgba) return null;
  const lut = toExactPalette(rgba);
  if (!lut) return null;
  if (rgba.data.length > (Number(options.maxPixelBytes) || DEFAULT_MAX_PIXEL_BYTES)) return null;
  let encoded;
  try {
    encoded = await encodeIndexedPngCore(rgba.width, rgba.height, lut.indices, lut.palette, bytes, adapter, options);
  } catch {
    return null;
  }
  if (!encoded || encoded.length >= bytes.length) return null;
  const verify = await decodeRgba8(encoded, adapter);
  if (!verify || verify.width !== rgba.width || verify.height !== rgba.height || !bytesEqual(verify.data, rgba.data)) return null;
  return encoded;
}