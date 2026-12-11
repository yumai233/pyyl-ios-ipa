/* ============================================================
   FX-88：PNG 缩放与编码（纯 Node，零第三方依赖）
   ------------------------------------------------------------
   用途：表盘 Hub 的模板/项目缩略图 —— 把 ZIP 里的背景 PNG 缩成方形小图。
   为什么自己写：项目坚持无构建、无重依赖；只处理 COROS 表盘素材这一种图像
   （8bit、非隔行、灰度/RGB/RGBA），范围可控。
   · decodePng：解析 IHDR/IDAT + 反 PNG 逐行滤波 → RGBA 像素
   · scalePngSquare：等比 contain 到方形 + 黑底合成（表盘预览本就是深色底）
   · encodePngRgba：生成标准 PNG（filter 0 + CRC32）
   ============================================================ */
import zlib from "node:zlib";
import { parseConfigLines, normalizePath } from "./FaceScene.mjs";
/* FX-2016：官方包会用 1/2/4-bit 调色板 PNG（PACE Pro 416 背景实测 1-bit palette）。
   本文件原来的快速解码只吃 8bit；不支持时交给 bincompiler 的完整解码器（支持 1/2/4/8/16bit + Adam7）。 */
import { decodePng as decodePngAny } from "./bincompiler/png.mjs";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let crc32Table = null;
function crc32(buf) {
  if (!crc32Table) {
    crc32Table = new Int32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crc32Table[n] = c;
    }
  }
  let crc = -1;
  for (let i = 0; i < buf.length; i += 1) crc = crc32Table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/**
 * 解码 PNG 为 { width, height, rgba }。
 * 支持 8bit、非隔行、colorType 0/2/3/4/6（3 = 调色板；官方字模常见）。
 * 不支持的形态返回 null（调用方退化处理）。
 */
export function decodePng(raw) {
  if (!Buffer.isBuffer(raw) || raw.length < 8 || !raw.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  let offset = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idat = [];
  let palette = null;
  let trns = null;
  while (offset + 8 <= raw.length) {
    const length = raw.readUInt32BE(offset);
    const type = raw.toString("latin1", offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd > raw.length) break;
    if (type === "IHDR") {
      width = raw.readUInt32BE(dataStart);
      height = raw.readUInt32BE(dataStart + 4);
      bitDepth = raw[dataStart + 8];
      colorType = raw[dataStart + 9];
      interlace = raw[dataStart + 12];
    } else if (type === "IDAT") {
      idat.push(raw.subarray(dataStart, dataEnd));
    } else if (type === "PLTE") {
      palette = raw.subarray(dataStart, dataEnd);
    } else if (type === "tRNS") {
      trns = raw.subarray(dataStart, dataEnd);
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }
  if (!width || !height || bitDepth !== 8 || interlace !== 0 || !idat.length) {
    /* FX-2016：1/2/4/16-bit 或隔行 PNG 走完整解码器；失败仍按原约定返回 null。 */
    try {
      const img = decodePngAny(Buffer.from(raw));
      return { width: img.width, height: img.height, rgba: Buffer.from(img.data) };
    } catch {
      return null;
    }
  }
  const channels = colorType === 6 ? 4
    : colorType === 2 ? 3
      : colorType === 4 ? 2
        : colorType === 0 ? 1
          : colorType === 3 && palette && palette.length >= 3 ? 1
            : 0;
  if (!channels) return null;
  let pixels;
  try { pixels = zlib.inflateSync(Buffer.concat(idat)); } catch { return null; }
  const stride = width * channels;
  if (pixels.length < (stride + 1) * height) return null;

  // 反 PNG 逐行滤波
  const img = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = pixels[y * (stride + 1)];
    const srcRow = pixels.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride);
    const outRow = img.subarray(y * stride, (y + 1) * stride);
    const prevRow = y > 0 ? img.subarray((y - 1) * stride, y * stride) : null;
    for (let i = 0; i < stride; i += 1) {
      const rawByte = srcRow[i];
      const left = i >= channels ? outRow[i - channels] : 0;
      const up = prevRow ? prevRow[i] : 0;
      const upLeft = prevRow && i >= channels ? prevRow[i - channels] : 0;
      let value;
      switch (filter) {
        case 0: value = rawByte; break;
        case 1: value = rawByte + left; break;
        case 2: value = rawByte + up; break;
        case 3: value = rawByte + ((left + up) >> 1); break;
        case 4: {
          const p = left + up - upLeft;
          const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - upLeft);
          value = rawByte + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft);
          break;
        }
        default: return null;
      }
      outRow[i] = value & 0xff;
    }
  }
  // 统一转 RGBA，便于后续合成
  const rgba = Buffer.alloc(width * height * 4);
  if (colorType === 3) {
    /* 调色板：索引 → PLTE，tRNS 是逐索引 alpha（缺省不透明）。 */
    for (let i = 0; i < width * height; i += 1) {
      const index = img[i];
      rgba[i * 4] = palette[index * 3] || 0;
      rgba[i * 4 + 1] = palette[index * 3 + 1] || 0;
      rgba[i * 4 + 2] = palette[index * 3 + 2] || 0;
      rgba[i * 4 + 3] = trns && index < trns.length ? trns[index] : 255;
    }
    return { width, height, rgba };
  }
  if (colorType === 4) {
    for (let i = 0; i < width * height; i += 1) {
      const g = img[i * 2];
      rgba[i * 4] = g; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = g;
      rgba[i * 4 + 3] = img[i * 2 + 1];
    }
    return { width, height, rgba };
  }
  for (let i = 0; i < width * height; i += 1) {
    const si = i * channels;
    const r = img[si];
    const g = channels >= 3 ? img[si + 1] : r;
    const b = channels >= 3 ? img[si + 2] : r;
    const a = channels === 4 ? img[si + 3] : 255;
    rgba[i * 4] = r; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = b; rgba[i * 4 + 3] = a;
  }
  return { width, height, rgba };
}

export function encodePngRgba(rgba, width, height) {
  const stride = width * 4;
  const rawRows = Buffer.alloc((stride + 1) * height);
  /* 2026-12-01：大图用自适应 PNG 过滤器（None/Sub/Up/Average/Paeth 取残差绝对值最小）。
     以前固定 filter=0，纯 RGBA 背景/封面压不小，表盘包会超过 COROS 的上传体积限制
     （E1304 / "The file size exceeds limit"）。小图（字模帧等）保持原来的快速路径。 */
  if (width * height >= 64 * 64) {
    const bpp = 4;
    const prev = Buffer.alloc(stride);
    const cur = Buffer.alloc(stride);
    const cand = Array.from({ length: 5 }, () => Buffer.alloc(stride));
    for (let y = 0; y < height; y += 1) {
      rgba.copy(cur, 0, y * stride, (y + 1) * stride);
      let best = 0;
      let bestSum = Infinity;
      for (let f = 0; f < 5; f += 1) {
        const out = cand[f];
        let sum = 0;
        for (let i = 0; i < stride; i += 1) {
          const x = cur[i];
          const a = i >= bpp ? cur[i - bpp] : 0;
          const b = prev[i];
          const c = i >= bpp ? prev[i - bpp] : 0;
          const v = f === 0 ? x
            : f === 1 ? x - a
            : f === 2 ? x - b
            : f === 3 ? x - ((a + b) >> 1)
            : x - paethPredictor(a, b, c);
          out[i] = v & 0xff;
          sum += Math.abs(v > 127 ? v - 256 : v);
        }
        if (sum < bestSum) { bestSum = sum; best = f; }
      }
      rawRows[y * (stride + 1)] = best;
      cand[best].copy(rawRows, y * (stride + 1) + 1);
      cur.copy(prev);
    }
  } else {
    for (let y = 0; y < height; y += 1) {
      rawRows[y * (stride + 1)] = 0; // filter: none
      rgba.copy(rawRows, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
    }
  }
  const idat = zlib.deflateSync(rawRows);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** PNG Paeth 预测器（编码/解码同一公式）。 */
function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : (pb <= pc ? b : c);
}

/**
 * FX-EXT：把矩形 RGBA 像素的「外接圆之外」区域 alpha 置 0，得到完全透明背景的正圆形。
 * 圆心取矩形几何中心，半径取 min(w,h)/2（非方形图取内切圆）。
 * 入参 rgba 原地修改并返回，便于流水线复用。
 */
export function maskCircle(rgba, w, h) {
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  const r = Math.min(w, h) / 2;
  const r2 = r * r;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy > r2) {
        const i = (y * w + x) * 4;
        rgba[i + 3] = 0;
      }
    }
  }
  return rgba;
}

/**
 * FX-EXT：把任意 PNG 收口为「完全透明背景的正圆形图片」。
 * 统一用于表盘预览图 / 封面图的保存，保证导出结果始终是干净的圆形。
 * 解码失败（不支持的色彩类型等）返回 null，调用方退化为原图、不阻断主流程。
 */
export function toCircularPng(raw) {
  const d = decodePng(raw);
  if (!d) return null;
  maskCircle(d.rgba, d.width, d.height);
  return encodePngRgba(d.rgba, d.width, d.height);
}

/** 等比 contain 缩放到方形；FX-EXT：圆外区域强制透明（干净正圆）。解码失败返回 null。 */
export function scalePngSquare(raw, size) {
  const decoded = decodePng(raw);
  if (!decoded) return null;
  const { width, height, rgba } = decoded;
  const out = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i += 1) out[i * 4 + 3] = 255;
  const scale = Math.min(size / width, size / height);
  const drawW = Math.max(1, Math.round(width * scale));
  const drawH = Math.max(1, Math.round(height * scale));
  const padX = Math.floor((size - drawW) / 2);
  const padY = Math.floor((size - drawH) / 2);
  for (let y = 0; y < drawH; y += 1) {
    const srcY = Math.min(height - 1, Math.floor(y / scale));
    for (let x = 0; x < drawW; x += 1) {
      const srcX = Math.min(width - 1, Math.floor(x / scale));
      const si = (srcY * width + srcX) * 4;
      const di = ((y + padY) * size + (x + padX)) * 4;
      const alpha = rgba[si + 3] / 255;
      out[di] = Math.round(rgba[si] * alpha);
      out[di + 1] = Math.round(rgba[si + 1] * alpha);
      out[di + 2] = Math.round(rgba[si + 2] * alpha);
      out[di + 3] = 255;
    }
  }
  maskCircle(out, size, size);
  return encodePngRgba(out, size, size);
}

/**
 * FX-2170：官方表盘预览图「裁掉留白，表盘填满卡片」。
 *
 * 官方预览 PNG 常见两种形态：四周透明留白，或四周纯黑（表盘浮在中间）。
 * 直接 `contain` 到卡片里，表盘只占卡片中间一小块 —— 列表看起来「非常小」。
 * 这里先找**内容外框**（透明边 / 与四角同色的纯色边），按外框裁掉留白，
 * 四周补 3% 透明边（避免圆盘贴边被卡片圆角切到），不放大（不造假清晰度），
 * 超过 `maxSize` 才等比缩小。
 * 解码失败 / 找不到内容 / 内容就是整张图时返回 null，调用方回退原图。
 */
export function cropPngContent(raw, maxSize = 720) {
  const decoded = decodePng(raw);
  if (!decoded) return null;
  const { width, height, rgba } = decoded;
  const box = contentBoxOf(rgba, width, height);
  if (!box || box.w < 2 || box.h < 2) return null;
  /* 已经是整张图（没有可裁的边）：不必重编码。 */
  if (box.x === 0 && box.y === 0 && box.w === width && box.h === height) return null;

  const scale = Math.min(1, maxSize / Math.max(box.w, box.h));
  const drawW = Math.max(1, Math.round(box.w * scale));
  const drawH = Math.max(1, Math.round(box.h * scale));
  const pad = Math.max(2, Math.round(Math.max(drawW, drawH) * 0.03));
  const outW = drawW + pad * 2;
  const outH = drawH + pad * 2;
  const out = Buffer.alloc(outW * outH * 4); // 全透明底

  for (let y = 0; y < drawH; y += 1) {
    const srcY = Math.min(height - 1, box.y + Math.floor(y / scale));
    for (let x = 0; x < drawW; x += 1) {
      const srcX = Math.min(width - 1, box.x + Math.floor(x / scale));
      const si = (srcY * width + srcX) * 4;
      const di = ((y + pad) * outW + (x + pad)) * 4;
      out[di] = rgba[si];
      out[di + 1] = rgba[si + 1];
      out[di + 2] = rgba[si + 2];
      out[di + 3] = rgba[si + 3];
    }
  }
  return encodePngRgba(out, outW, outH);
}

const BORDER_TOL = 10;

function rowEmpty(rgba, w, y) {
  for (let x = 0; x < w; x += 1) {
    if (rgba[(y * w + x) * 4 + 3] > 8) return false;
  }
  return true;
}

function colEmpty(rgba, h, x, w) {
  for (let y = 0; y < h; y += 1) {
    if (rgba[(y * w + x) * 4 + 3] > 8) return false;
  }
  return true;
}

function rowSame(rgba, w, y, r, g, b, a) {
  for (let x = 0; x < w; x += 1) {
    const i = (y * w + x) * 4;
    if (Math.abs(rgba[i] - r) > BORDER_TOL || Math.abs(rgba[i + 1] - g) > BORDER_TOL
      || Math.abs(rgba[i + 2] - b) > BORDER_TOL || Math.abs(rgba[i + 3] - a) > BORDER_TOL) return false;
  }
  return true;
}

function colSame(rgba, h, x, w, r, g, b, a) {
  for (let y = 0; y < h; y += 1) {
    const i = (y * w + x) * 4;
    if (Math.abs(rgba[i] - r) > BORDER_TOL || Math.abs(rgba[i + 1] - g) > BORDER_TOL
      || Math.abs(rgba[i + 2] - b) > BORDER_TOL || Math.abs(rgba[i + 3] - a) > BORDER_TOL) return false;
  }
  return true;
}

/**
 * 内容外框：四角有透明 ⇒ 按 alpha 裁；否则按四角颜色（纯色边）裁。
 * 找不到内容时返回 null。
 */
export function contentBoxOf(rgba, w, h) {
  if (!(w > 0 && h > 0)) return null;
  const corners = [[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1]];
  const transparent = corners.some(([x, y]) => rgba[(y * w + x) * 4 + 3] < 16);

  let top = 0;
  let bottom = h - 1;
  let left = 0;
  let right = w - 1;

  if (transparent) {
    while (top <= bottom && rowEmpty(rgba, w, top)) top += 1;
    while (bottom >= top && rowEmpty(rgba, w, bottom)) bottom -= 1;
    while (left <= right && colEmpty(rgba, h, left, w)) left += 1;
    while (right >= left && colEmpty(rgba, h, right, w)) right -= 1;
  } else {
    const c = 0;
    const r = rgba[c];
    const g = rgba[c + 1];
    const b = rgba[c + 2];
    const a = rgba[c + 3];
    while (top <= bottom && rowSame(rgba, w, top, r, g, b, a)) top += 1;
    while (bottom >= top && rowSame(rgba, w, bottom, r, g, b, a)) bottom -= 1;
    while (left <= right && colSame(rgba, h, left, w, r, g, b, a)) left += 1;
    while (right >= left && colSame(rgba, h, right, w, r, g, b, a)) right -= 1;
  }

  if (top > bottom || left > right) return null;
  return { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
}

/**
 * FX-107b：等比 **cover + 居中裁切** 到方形（用户选择「居中裁切填满」时用）。
 * 与 scalePngSquare（contain，会留黑边）的区别：这里不留边、直接裁掉超出的部分。
 * 解码失败返回 null。
 */
export function cropPngSquare(raw, size) {
  const decoded = decodePng(raw);
  if (!decoded) return null;
  const { width, height, rgba } = decoded;
  const scale = Math.max(size / width, size / height);   // cover：短边正好铺满
  const drawW = Math.max(1, Math.round(width * scale));
  const drawH = Math.max(1, Math.round(height * scale));
  const offX = Math.floor((drawW - size) / 2);
  const offY = Math.floor((drawH - size) / 2);
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    const srcY = Math.min(height - 1, Math.max(0, Math.floor((y + offY) / scale)));
    for (let x = 0; x < size; x += 1) {
      const srcX = Math.min(width - 1, Math.max(0, Math.floor((x + offX) / scale)));
      const si = (srcY * width + srcX) * 4;
      const di = (y * size + x) * 4;
      const alpha = rgba[si + 3] / 255;
      out[di] = Math.round(rgba[si] * alpha);
      out[di + 1] = Math.round(rgba[si + 1] * alpha);
      out[di + 2] = Math.round(rgba[si + 2] * alpha);
      out[di + 3] = 255;
    }
  }
  maskCircle(out, size, size);
  return encodePngRgba(out, size, size);
}

/** 空白占位图（拿不到背景图时用）。FX-EXT：完全透明，不出现任何底色。 */
export function blankPngSquare(size) {
  const pixels = Buffer.alloc(size * size * 4); // 默认全 0 → 全透明
  return encodePngRgba(pixels, size, size);
}

/**
 * 从表盘 ZIP 生成有意义的表盘缩略图。
 * 优先解析配置中的背景引用，避免误把第一张图标/日期字形当表盘；
 * 配置缺失或不完整时，再按尺寸和背景文件名回退。
 */
export function buildWatchfaceThumbnail(entries, readEntry, size) {
  const pngs = entries.filter((n) => /\.png$/i.test(n));
  if (!pngs.length) return null;
  const names = new Set(entries);
  const sizeOfDir = (dir) => Number(/(\d+)x(\d+)/.exec(dir || "")?.[1] || Number.MAX_SAFE_INTEGER);
  const dirs = [...new Set(pngs.map((n) => n.split("/")[0]).filter((d) => /^watchface_\d+x\d+$/i.test(d)))].sort((a,b) => sizeOfDir(a)-sizeOfDir(b));
  const candidates = [];
  const add = (name) => {
    const normalized = normalizePath(name);
    if (normalized && names.has(normalized) && /\.png$/i.test(normalized) && !candidates.includes(normalized)) candidates.push(normalized);
  };
  for (const dir of dirs) {
    const configs = [`${dir}/config.txt`, `${dir}/AODconfig.txt`];
    for (const cfgName of configs) {
      if (!names.has(cfgName)) continue;
      const raw = readEntry(cfgName);
      if (!raw) continue;
      const text = raw.toString("utf8");
      const { values } = parseConfigLines(text);
      const bg = values.get("background_icon") || values.get("background") || "";
      const relative = normalizePath(bg);
      if (relative) {
        add(relative.includes("/") ? relative : `${dir}/${relative}`);
        const basename = relative.split("/").pop();
        const matches = pngs.filter((n) => n.startsWith(`${dir}/`) && n.split("/").pop() === basename);
        for (const match of matches) add(match);
      }
    }
    const inDir = pngs.filter((n) => n.startsWith(`${dir}/`));
    for (const n of inDir.filter((x) => /(^|\/)background(?:_icon)?\.png$/i.test(x))) add(n);
    const largest = [...inDir].sort((a,b) => pngArea(readEntry(b))-pngArea(readEntry(a)));
    for (const n of largest) add(n);
  }
  for (const name of candidates) {
    const raw = readEntry(name);
    if (!raw || raw.length < 8) continue;
    const scaled = scalePngSquare(raw, size);
    if (scaled && !isNearlyBlank(scaled)) return scaled;
  }
  return null;
}

function pngArea(raw) {
  if (!Buffer.isBuffer(raw) || raw.length < 24 || !raw.subarray(0,8).equals(PNG_SIGNATURE)) return 0;
  return raw.readUInt32BE(16) * raw.readUInt32BE(20);
}
function isNearlyBlank(raw) {
  const d = decodePng(raw);
  if (!d || !d.rgba.length) return true;
  // FX-EXT：透明背景的圆形预览里，圆外是透明像素——只统计不透明像素，
  // 避免「透明区域拉低平均亮度」把深色表盘误判为空图。
  let min = 255, max = 0, sum = 0, samples = 0;
  const step = Math.max(4, Math.floor(d.rgba.length / 1024 / 4) * 4);
  for (let i = 0; i < d.rgba.length; i += step) {
    if (d.rgba[i + 3] < 16) continue; // 跳过透明像素
    const luma = Math.round(d.rgba[i] * .299 + d.rgba[i+1] * .587 + d.rgba[i+2] * .114);
    min = Math.min(min,luma); max = Math.max(max,luma); sum += luma; samples++;
  }
  if (!samples) return true; // 整张都透明 → 视为空
  return max-min < 5 || (sum / samples < 3);
}
