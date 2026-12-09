import { mipLevel, to2222Pixels } from "../editor/AnimationFit.mjs";

const EXPORTER_FLAG = 32;
const FORMAT_LUT = 1, FORMAT_RGBA = 3;
var InsideType = /* @__PURE__ */ ((InsideType2) => {
  InsideType2[InsideType2["Normal"] = 0] = "Normal";
  InsideType2[InsideType2["Background"] = 1] = "Background";
  InsideType2[InsideType2["Thumbnail"] = 2] = "Thumbnail";
  return InsideType2;
})(InsideType || {});
var CompressStyle = /* @__PURE__ */ ((CompressStyle2) => {
  CompressStyle2[CompressStyle2["Auto"] = 0] = "Auto";
  CompressStyle2[CompressStyle2["Force"] = 1] = "Force";
  CompressStyle2[CompressStyle2["None"] = 2] = "None";
  return CompressStyle2;
})(CompressStyle || {});
const slot = (index) => (index & 15) << 4 | index >> 4;
function cbzCompress(input) {
  const output = Buffer.allocUnsafe(input.length * 2);
  let length = 0;
  for (let i = 0; i < input.length; ) {
    const value = input[i];
    let run = 1;
    while (run < 63 && i + run < input.length && input[i + run] === value) run++;
    if (run > 1 || value >= 192) {
      output[length++] = 192 | run;
      output[length++] = value;
    } else output[length++] = value;
    i += run;
  }
  return output.subarray(0, length);
}
function toLut256(image) {
  const pixels = image.width * image.height, out = new Uint8Array(pixels + 1024);
  const view = new DataView(image.data.buffer, image.data.byteOffset, image.data.byteLength);
  const seen = /* @__PURE__ */ new Map();
  for (let pixel = 0; pixel < pixels; pixel++) {
    const color = view.getUint32(pixel * 4, true);
    let index = seen.get(color);
    if (index === void 0) {
      if (seen.size === 256) return null;
      index = seen.size;
      seen.set(color, index);
      out.set(image.data.subarray(pixel * 4, pixel * 4 + 4), pixels + slot(index) * 4);
    }
    out[pixel] = index;
  }
  return out;
}
function countColors(image, limit = 256) {
  const view = new DataView(image.data.buffer, image.data.byteOffset, image.data.byteLength), seen = /* @__PURE__ */ new Set();
  for (let pixel = 0; pixel < image.width * image.height && seen.size <= limit; pixel++) seen.add(view.getUint32(pixel * 4, true));
  return seen.size;
}
function toQuantLut256(image) {
  const exact = toLut256(image);
  if (exact) return exact;
  const palette = buildPalette(image, 256);
  return remapDithered(image, palette);
}
function toRgba(image) {
  return image.data.slice();
}
function histogram(image) {
  const view = new DataView(image.data.buffer, image.data.byteOffset, image.data.byteLength), counts = /* @__PURE__ */ new Map();
  for (let pixel = 0; pixel < image.width * image.height; pixel++) {
    let color = view.getUint32(pixel * 4, true);
    if (color >>> 24 === 0) color = 0;
    counts.set(color, (counts.get(color) ?? 0) + 1);
  }
  const colors = new Uint32Array(counts.size), weights = new Float64Array(counts.size);
  let i = 0;
  for (const [color, count] of counts) {
    colors[i] = color;
    weights[i++] = count;
  }
  return { colors, weights };
}
const channel = (color, c) => color >>> c * 8 & 255;
const premultiplied = (color, c) => c === 3 ? color >>> 24 : channel(color, c) * (color >>> 24) / 255;
function buildPalette(image, size) {
  const { colors, weights } = histogram(image);
  const order = Array.from(colors.keys());
  const sortedColors = new Uint32Array(order.length), sortedWeights = new Float64Array(order.length);
  order.forEach((from, to) => {
    sortedColors[to] = colors[from];
    sortedWeights[to] = weights[from];
  });
  const measure = (colors2, weights2, start, end) => {
    let best = -1, axis = 0;
    if (end - start >= 2) {
      let total = 0;
      const sum = [0, 0, 0, 0], squares = [0, 0, 0, 0];
      for (let i = start; i < end; i++) {
        const color = colors2[i], w = weights2[i];
        total += w;
        for (let c = 0; c < 4; c++) {
          const value = premultiplied(color, c);
          sum[c] += value * w;
          squares[c] += value * value * w;
        }
      }
      let error = 0;
      for (let c = 0; c < 4; c++) {
        const channelError = squares[c] - sum[c] * sum[c] / total;
        error += channelError;
        if (channelError > best) {
          best = channelError;
          axis = c;
        }
      }
      best = error > 1e-6 ? error : -1;
    }
    return { colors: colors2, weights: weights2, start, end, score: best, axis };
  };
  const boxes = [measure(sortedColors, sortedWeights, 0, sortedColors.length)];
  while (boxes.length < size) {
    let pick = -1, pickScore = 0, pickAxis = 0;
    boxes.forEach((box2, index) => {
      if (box2.score > pickScore) {
        pickScore = box2.score;
        pick = index;
        pickAxis = box2.axis;
      }
    });
    if (pick < 0) break;
    const box = boxes[pick];
    const counts = new Uint32Array(257), colors2 = new Uint32Array(box.end - box.start), boxWeights = new Float64Array(colors2.length);
    for (let i = box.start; i < box.end; i++) counts[channel(box.colors[i], pickAxis) + 1]++;
    for (let v = 0; v < 256; v++) counts[v + 1] += counts[v];
    for (let i = box.start; i < box.end; i++) {
      const to = counts[channel(box.colors[i], pickAxis)]++;
      colors2[to] = box.colors[i];
      boxWeights[to] = box.weights[i];
    }
    box.colors.set(colors2, box.start);
    box.weights.set(boxWeights, box.start);
    let total = 0, squares = 0;
    const sums = [0, 0, 0, 0];
    for (let i = box.start; i < box.end; i++) {
      const color = box.colors[i], w = box.weights[i];
      total += w;
      for (let c = 0; c < 4; c++) {
        const v = premultiplied(color, c);
        sums[c] += v * w;
        squares += v * v * w;
      }
    }
    let leftTotal = 0, leftSquares = 0, split = box.start + 1, bestError = Infinity;
    const left = [0, 0, 0, 0];
    for (let i = box.start; i < box.end - 1; i++) {
      const color = box.colors[i], w = box.weights[i];
      leftTotal += w;
      for (let c = 0; c < 4; c++) {
        const v = premultiplied(color, c);
        left[c] += v * w;
        leftSquares += v * v * w;
      }
      if (channel(color, pickAxis) === channel(box.colors[i + 1], pickAxis)) continue;
      let error = leftSquares + (squares - leftSquares);
      for (let c = 0; c < 4; c++) error -= left[c] * left[c] / leftTotal + (sums[c] - left[c]) ** 2 / (total - leftTotal);
      if (error < bestError) {
        bestError = error;
        split = i + 1;
      }
    }
    boxes.splice(pick, 1, measure(box.colors, box.weights, box.start, split), measure(box.colors, box.weights, split, box.end));
  }
  const palette = new Float64Array(boxes.length * 4);
  boxes.forEach((box, b) => {
    let total = 0;
    const sum = [0, 0, 0, 0];
    for (let i = box.start; i < box.end; i++) {
      const w = box.weights[i];
      total += w;
      for (let c = 0; c < 4; c++) sum[c] += channel(box.colors[i], c) * w;
    }
    for (let c = 0; c < 4; c++) palette[b * 4 + c] = sum[c] / Math.max(total, 1);
  });
  for (let pass = 0; pass < 2; pass++) {
    const sums = new Float64Array(palette.length), totals = new Float64Array(boxes.length), nearestIndex = nearestSearch(palette);
    for (let i = 0; i < sortedColors.length; i++) {
      const nearest = nearestIndex(channel(sortedColors[i], 0), channel(sortedColors[i], 1), channel(sortedColors[i], 2), channel(sortedColors[i], 3));
      const w = sortedWeights[i];
      totals[nearest] += w;
      for (let c = 0; c < 4; c++) sums[nearest * 4 + c] += channel(sortedColors[i], c) * w;
    }
    for (let b = 0; b < totals.length; b++) if (totals[b]) for (let c = 0; c < 4; c++) palette[b * 4 + c] = sums[b * 4 + c] / totals[b];
  }
  return palette;
}
function nearestSearch(palette) {
  const count = palette.length >> 2;
  const axis = (c) => {
    const order = Array.from({ length: count }, (_, i) => i).sort((x, y) => palette[x * 4 + c] - palette[y * 4 + c] || x - y);
    return { order, values: Float64Array.from(order, (i) => palette[i * 4 + c]) };
  };
  const green = axis(1), alpha = axis(3);
  const distance = (i, r, g, b, a) => {
    const at = i * 4, dr = palette[at] - r, dg = palette[at + 1] - g, db = palette[at + 2] - b, da = palette[at + 3] - a;
    return (dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11) * ((a + palette[at + 3]) / 510) + da * da;
  };
  return (r, g, b, a) => {
    const { order, values } = a < 128 ? alpha : green, target = a < 128 ? a : g, bound = a < 128 ? 1 : 0.59 * a / 510;
    let low = 0, high = count;
    while (low < high) {
      const mid = low + high >> 1;
      if (values[mid] < target) low = mid + 1;
      else high = mid;
    }
    let down = low - 1, up = low, best = 0, bestDistance = Infinity;
    while (down >= 0 || up < count) {
      const k = up < count && (down < 0 || values[up] - target <= target - values[down]) ? up++ : down--;
      const gap = values[k] - target;
      if (gap * gap * bound > bestDistance) break;
      const index = order[k], d = distance(index, r, g, b, a);
      if (d < bestDistance || d === bestDistance && index < best) {
        bestDistance = d;
        best = index;
      }
    }
    return best;
  };
}
function remapDithered(image, palette) {
  const { width, height, data } = image, pixels = width * height, out = new Uint8Array(pixels + 1024);
  const entries = palette.length / 4, rounded = new Uint8Array(entries * 4);
  for (let i = 0; i < rounded.length; i++) rounded[i] = Math.max(0, Math.min(255, Math.round(palette[i])));
  for (let i = 0; i < entries; i++) out.set(rounded.subarray(i * 4, i * 4 + 4), pixels + slot(i) * 4);
  let current = new Float32Array((width + 2) * 4), next = new Float32Array((width + 2) * 4);
  const cacheKeys = new Uint32Array(1 << 16), cacheValues = new Int16Array(1 << 16).fill(-1), nearestIndex = nearestSearch(rounded);
  for (let y = 0; y < height; y++) {
    next.fill(0);
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4, e = (x + 1) * 4;
      const r = clamp(data[p] + current[e]), g = clamp(data[p + 1] + current[e + 1]), b = clamp(data[p + 2] + current[e + 2]), a = clamp(data[p + 3] + current[e + 3]);
      const key = ((r | 0) << 24 | (g | 0) << 16 | (b | 0) << 8 | (a | 0)) >>> 0;
      const slot2 = Math.imul(key, 2654435761) >>> 16;
      let index = cacheValues[slot2];
      if (index < 0 || cacheKeys[slot2] !== key) {
        index = nearestIndex(r | 0, g | 0, b | 0, a | 0);
        cacheKeys[slot2] = key;
        cacheValues[slot2] = index;
      }
      out[y * width + x] = index;
      for (let c = 0; c < 4; c++) {
        const error = (c === 0 ? r : c === 1 ? g : c === 2 ? b : a) - rounded[index * 4 + c];
        current[e + 4 + c] += error * 7 / 16;
        next[e - 4 + c] += error * 3 / 16;
        next[e + c] += error * 5 / 16;
        next[e + 4 + c] += error / 16;
      }
    }
    [current, next] = [next, current];
  }
  return out;
}
const clamp = (value) => value < 0 ? 0 : value > 255 ? 255 : value;
function encodeFrame(image, colorFormat, inside) {
  if (colorFormat === 3) return { format: FORMAT_RGBA, data: toRgba(image) };
  const lut = inside === 0 /* Normal */ ? toLut256(image) : null;
  return { format: FORMAT_LUT, data: lut ?? toQuantLut256(image) };
}
function blockHeader(image, compressed, frames, format) {
  const header = Buffer.alloc(10);
  header.writeUInt16LE(image.width, 0);
  header.writeUInt16LE(image.height, 2);
  header[4] = compressed ? 2 : 0;
  header[5] = EXPORTER_FLAG;
  header[6] = frames;
  header[7] = format;
  return header;
}
function encodeImageBlock(image, inside = 0 /* Normal */) {
  const frame = encodeFrame(image, 255, inside);
  const compressed = cbzCompress(frame.data);
  const useRle = compressed.length < frame.data.length;
  const data = useRle ? compressed : Buffer.from(frame.data);
  const table = Buffer.alloc(8);
  table.writeUInt32LE(data.length, 4);
  return Buffer.concat([blockHeader(image, useRle, 1, frame.format), table, data]);
}
function encodeFramesBlock(images) {
  if (!images.length) throw new Error("A frame list needs at least one image.");
  if (images.length > 255) throw new Error("A frame list holds at most 255 images.");
  const frames = images.map((image) => encodeFrame(image, 1, 0 /* Normal */));
  const useRle = cbzCompress(frames[0].data).length < frames[0].data.length;
  const parts = frames.map((frame) => useRle ? cbzCompress(frame.data) : Buffer.from(frame.data));
  const table = Buffer.alloc((images.length + 1) * 4);
  let end = 0;
  parts.forEach((part, i) => {
    end += part.length;
    table.writeUInt32LE(end, (i + 1) * 4);
  });
  return Buffer.concat([blockHeader(images[0], useRle, images.length, frames[0].format), table, ...parts]);
}
const MIP_EXPORTER_FLAG = 8;/* FX-1496 B2：2222 换算只有一份 —— 在 `editor/AnimationFit.mjs`（浏览器也能 import），
   编译器这里只是把行对象拆成 width/height/data 交给它。 */
function to2222(image) {
  return to2222Pixels(image.width, image.height, image.data);
}
const TONE = (() => {
  const points = [[0, 0], [41, 13], [105, 50], [155, 115], [200, 183], [255, 255]];
  return Array.from({ length: 256 }, (_, x) => {
    for (let i = 1; i < points.length; i++) {
      const [x1, y1] = points[i];
      if (x <= x1) {
        const [x0, y0] = points[i - 1];
        return y0 + (x - x0) * (y1 - y0) / (x1 - x0);
      }
    }
    return 255;
  });
})();
/**
 * 这张图是不是已经在 MIP 的四个色阶上（0/85/170/255，含 alpha）？
 * 从编译产物解出来的官方底图就是；画布上自己画的有抗锯齿边缘/中间色，不是。
 * 证据：CorosLink-0.1.80 `electron/watchfaceCompiler/bitmap.ts:640-660`。
 */
function onMipLevels(image) {
  const data = image?.data || [];
  const end = (Number(image?.width) || 0) * (Number(image?.height) || 0) * 4;
  let visible = false;
  for (let at = 0; at < end; at += 4) {
    if (data[at + 3] === 0) continue;
    if (data[at] % 85 || data[at + 1] % 85 || data[at + 2] % 85 || data[at + 3] % 85) return false;
    visible = true;
  }
  return visible;
}

function mipBackground(image) {
  /* FX-1639（S25）：官方 MIP 底图已经是 0/85/170/255 四档（含边缘环）⇒ 直接 to2222 往返，
     不能再做色调映射 + 抖动（上游 0.1.76「官方 MIP 表盘保留细线」就是这个判据）。
     证据：`CorosLink-0.1.80/electron/watchfaceCompiler/bitmap.ts:656-660`。 */
  if (onMipLevels(image)) return to2222(image);
  const { width, height, data: pixels } = image, count = width * height;
  const rgb = new Float64Array(count * 3), out = new Uint8Array(count).fill(255);
  for (let index = 0; index < count; index++) {
    const at = index * 4;
    let r = TONE[pixels[at]], g = TONE[pixels[at + 1]], b = TONE[pixels[at + 2]];
    const maximum = Math.max(r, g, b), minimum = Math.min(r, g, b);
    if (maximum > 0 && maximum > minimum) {
      const saturation = (maximum - minimum) / maximum, scale = Math.min(1, saturation + 25 / 255) / saturation;
      r = maximum - (maximum - r) * scale;
      g = maximum - (maximum - g) * scale;
      b = maximum - (maximum - b) * scale;
    }
    rgb[index * 3] = r;
    rgb[index * 3 + 1] = g - 5;
    rgb[index * 3 + 2] = b;
  }
  const spread = (x, y, c, error) => {
    for (const [dx, dy, weight] of [[1, 0, 7 / 16], [-1, 1, 3 / 16], [0, 1, 5 / 16], [1, 1, 1 / 16]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || nx >= width || ny >= height) continue;
      const neighbour = ny * width + nx;
      if (pixels[neighbour * 4 + 3] >= 64) rgb[neighbour * 3 + c] += error * weight;
    }
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x, alpha = pixels[index * 4 + 3];
      if (alpha < 64) continue;
      const levels = [0, 0, 0];
      for (let c = 0; c < 3; c++) {
        const value = clamp(rgb[index * 3 + c]), chosen = mipLevel(Math.round(value));
        levels[c] = chosen;
        spread(x, y, c, value - chosen * 85);
      }
      out[index] = 3 - (alpha >> 6) << 6 | levels[0] << 4 | levels[1] << 2 | levels[2];
    }
  }
  return out;
}
function mipBlock(frames, width, height) {
  const useRle = cbzCompress(frames[0]).length < frames[0].length;
  const parts = frames.map((frame) => useRle ? cbzCompress(frame) : Buffer.from(frame));
  const header = Buffer.alloc(10 + (frames.length + 1) * 2);
  header.writeUInt16LE(width & 65535, 0);
  header.writeUInt16LE(height & 65535, 2);
  header[4] = useRle ? 2 : 0;
  header[5] = MIP_EXPORTER_FLAG;
  header[6] = frames.length;
  header[7] = 0;
  let end = 0;
  parts.forEach((part, i) => {
    end += part.length;
    header.writeUInt16LE(end & 65535, 10 + (i + 1) * 2);
  });
  return Buffer.concat([header, ...parts]);
}
function encodeMipImageBlock(image, inside = 0 /* Normal */) {
  return mipBlock([inside === 0 /* Normal */ ? to2222(image) : mipBackground(image)], image.width, image.height);
}
function encodeMipFramesBlock(images) {
  if (!images.length) throw new Error("A frame list needs at least one image.");
  if (images.length > 255) throw new Error("A frame list holds at most 255 images.");
  return mipBlock(images.map(to2222), images[0].width, images[0].height);
}
function mipBlockOverflows(block) {
  return block.length - 10 - (block[6] + 1) * 2 > 65535;
}
export {
  CompressStyle,
  EXPORTER_FLAG,
  FORMAT_LUT,
  FORMAT_RGBA,
  InsideType,
  MIP_EXPORTER_FLAG,
  cbzCompress,
  countColors,
  encodeFrame,
  encodeFramesBlock,
  encodeImageBlock,
  encodeMipFramesBlock,
  encodeMipImageBlock,
  mipBackground,
  onMipLevels,
  mipBlock,
  mipBlockOverflows,
  to2222,
  toLut256,
  toQuantLut256,
  toRgba
};
