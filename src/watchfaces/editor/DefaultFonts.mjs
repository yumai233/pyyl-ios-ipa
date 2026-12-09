/* ============================================================
   FX-1171 · 内置兜底字库（服务端生成，不依赖 Canvas / 系统字体）
   ------------------------------------------------------------
   为什么需要：
     · 用户可能从**空白**新建，没有源模板；
     · 源模板可能是转换/恢复包，只有 `recovered\group-*` 字体，没有 `01/02/03`；
     · 以前这两种情况都会回 `FONT_ASSETS_MISSING`，发布直接失败。
   这里用 5×7 点阵字模生成一套最小可用数字/星期/月份/电量帧：
     · `studio/df_01` `df_02` `df_03`：数字 0–9，三档大小；
     · `studio/df_week`：MON–SUN（7 帧）；
     · `studio/df_month`：JAN–DEC（12 帧）；
     · `studio/df_battery`：00 充电 / 01 空 / 02–11 = 10%–100%。
   字模是白色蒙版，固件用 `_font_color` 上色；AOD 也靠 `_font_color` 压暗。
   ============================================================ */
import { encodePngRgba } from "../ThumbnailPng.mjs";

const GLYPHS = {
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01111", "10000", "10000", "10000", "10000", "10000", "01111"],
  D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01111", "10000", "10000", "10111", "10001", "10001", "01111"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
  J: ["00111", "00010", "00010", "00010", "00010", "10010", "01100"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  Q: ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  W: ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
  X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  Z: ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
  "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
  ".": ["00000", "00000", "00000", "00000", "00000", "00110", "00110"],
  "°": ["01100", "10010", "01100", "00000", "00000", "00000", "00000"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
};

const WEEK = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"];
const MONTH = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/** 点阵文本 → {width,height,data}；白色不透明像素，其余透明。 */
function pixelText(text, height) {
  const scale = Math.max(1, Math.floor(Number(height) / 7));
  const chars = [...String(text).toUpperCase()];
  const cell = 5 * scale;
  const gap = scale;
  const width = Math.max(1, chars.length * cell + Math.max(0, chars.length - 1) * gap);
  const h = 7 * scale;
  const rgba = Buffer.alloc(width * h * 4);
  chars.forEach((ch, index) => {
    const glyph = GLYPHS[ch] || GLYPHS[" "];
    const ox = index * (cell + gap);
    for (let row = 0; row < 7; row += 1) {
      for (let col = 0; col < 5; col += 1) {
        if (glyph[row]?.[col] !== "1") continue;
        for (let sy = 0; sy < scale; sy += 1) {
          for (let sx = 0; sx < scale; sx += 1) {
            const at = ((row * scale + sy) * width + ox + col * scale + sx) * 4;
            if (at + 3 >= rgba.length) continue;
            rgba[at] = 255; rgba[at + 1] = 255; rgba[at + 2] = 255; rgba[at + 3] = 255;
          }
        }
      }
    }
  });
  return { width, height: h, data: rgba };
}

function insideRoundRect(px, py, x, y, w, h, r) {
  if (px < x || py < y || px >= x + w || py >= y + h) return false;
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  if (rr <= 0) return true;
  const cx = px < x + rr ? x + rr : px >= x + w - rr ? x + w - rr : px;
  const cy = py < y + rr ? y + rr : py >= y + h - rr ? y + h - rr : py;
  return (px - cx) ** 2 + (py - cy) ** 2 <= rr * rr;
}

function batteryFrame(index, width, height) {
  const rgba = Buffer.alloc(width * height * 4);
  const set = (x, y, r = 255, g = 255, b = 255) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const at = (y * width + x) * 4;
    rgba[at] = r; rgba[at + 1] = g; rgba[at + 2] = b; rgba[at + 3] = 255;
  };
  /* FX-1661：与 CorosLink 默认电池帧同形 —— 2:1、圆角、14% 描边、8% 正极。 */
  const stroke = Math.max(2, Math.round(height * 0.14));
  const tip = Math.max(2, Math.round(width * 0.08));
  const bodyW = Math.max(4, width - tip);
  const radius = Math.max(1, Math.round(height * 0.18));
  const level = index <= 1 ? 0 : (index - 1) / 10;
  const outlineRed = index === 1;
  const fillRed = level > 0 && level <= 0.2;
  const outline = outlineRed ? [255, 0, 0] : [255, 255, 255];
  const fill = fillRed ? [255, 0, 0] : [255, 255, 255];
  /* 外壳：外圆角矩形 - 内圆角矩形 = 描边 */
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < bodyW; x += 1) {
      const outer = insideRoundRect(x, y, stroke / 2, stroke / 2, bodyW - stroke, height - stroke, radius);
      const inner = insideRoundRect(x, y, stroke * 1.5, stroke * 1.5, bodyW - stroke * 3, height - stroke * 3, Math.max(0, radius - stroke));
      if (outer && !inner) set(x, y, ...outline);
    }
  }
  /* 正极 */
  const tipH = Math.max(2, Math.round(height * 0.42));
  for (let y = Math.round((height - tipH) / 2); y < Math.round((height + tipH) / 2); y += 1) {
    for (let x = bodyW; x < width; x += 1) set(x, y, ...outline);
  }
  if (index === 0) {
    /* 充电闪电 */
    const cx = bodyW / 2;
    const top = stroke * 1.2;
    const bottom = height - stroke * 1.2;
    const half = Math.max(2, (bodyW - stroke * 4) * 0.16);
    for (let y = Math.round(top); y < Math.round(bottom); y += 1) {
      const t = (y - top) / Math.max(1, bottom - top);
      const x = t < 0.5
        ? cx + half * (0.4 - 1.4 * t)
        : cx - half * (1.4 * (t - 0.5) - 0.4);
      set(Math.round(x), y); set(Math.round(x) + 1, y);
    }
    return encodePngRgba(rgba, width, height);
  }
  const inset = stroke * 2;
  const innerW = Math.max(0, bodyW - inset * 2);
  const innerH = Math.max(0, height - inset * 2);
  const fillW = Math.round(innerW * level);
  for (let y = inset; y < inset + innerH; y += 1) {
    for (let x = inset; x < inset + fillW; x += 1) set(x, y, ...fill);
  }
  return encodePngRgba(rgba, width, height);
}

/**
 * 生成一个布局的兜底字库条目。
 * @param {string} layout e.g. watchface_390x390
 * @param {number} screen 屏宽
 * @returns {{name:string,data:Buffer}[]}
 */
export function defaultFontEntries(layout, screen) {
  const size = Number(screen) > 0 ? Number(screen) : 390;
  const entries = [];
  const add = (folder, name, image) => entries.push({
    name: `${layout}/studio/${folder}/${name}`,
    data: encodePngRgba(image.data, image.width, image.height),
  });
  const heights = { "01": Math.max(10, Math.round(size * 0.14)), "02": Math.max(8, Math.round(size * 0.08)), "03": Math.max(6, Math.round(size * 0.055)) };
  for (const [code, height] of Object.entries(heights)) {
    for (let digit = 0; digit < 10; digit += 1) {
      add(`df_${code}`, `${String(digit).padStart(2, "0")}.png`, pixelText(String(digit), height));
    }
  }
  const labelHeight = Math.max(6, Math.round(size * 0.045));
  WEEK.forEach((label, index) => add("df_week", `${String(index).padStart(2, "0")}.png`, pixelText(label, labelHeight)));
  MONTH.forEach((label, index) => add("df_month", `${String(index).padStart(2, "0")}.png`, pixelText(label, labelHeight)));
  /* FX-1661：与 CorosLink 默认电池帧同尺寸 —— 宽 7.5% 屏，高 = 宽 × 50%。 */
  const batteryW = Math.max(12, Math.round(size * 0.075));
  const batteryH = Math.max(6, Math.round(batteryW * 0.5));
  for (let index = 0; index < 12; index += 1) {
    entries.push({
      name: `${layout}/studio/df_battery/${String(index).padStart(2, "0")}.png`,
      data: batteryFrame(index, batteryW, batteryH),
    });
  }
  return entries;
}
