/* ============================================================
   FX-332（P0 出表正确性 · 第 2 段）— 息屏（AOD）素材的二值 alpha 与压暗
   ------------------------------------------------------------
   逐字移植自 CorosLink-0.1.51 `src/watchfaces/watchfaceStudio.ts`
   （155-246 常量与 sanitizeWatchfaceAodAlpha、3505-3523 renderWatchfaceAodSafeSprite）
   与 `src/watchfaces/watchfaceCompose.ts:110-123`（buildAodSafeSpriteReplacements），
   MIT License, Copyright (c) 2026 AtoZ。

   固件事实（上游注释 + 装机实测口径）：**AOD 通道的 alpha 按二值渲染**。
   我们编辑器烘出来的息屏素材带着抗锯齿的半透明边缘，装上表就是一圈毛刺，
   并且和编辑器预览不一致（预览是平滑的，手表是毛的）。
   上游的处理是两步：
     ① 阈值 `AOD_SAFE_ALPHA_CUTOFF=250` 以上算"实心"，其余先清 0；
     ② 只允许**紧贴实心核心的那一圈**边缘像素用 4×4 ordered-dither 复活
        （alpha ≥ 8 才参与，阈值 = (dither[i]+0.5)*16）
        —— 曲线因此不被"复活成一片填充"，边缘又不至于锯成阶梯。
   `AOD_DIM_FACTOR=0.55` 是另一件事：息屏文字颜色要压暗（OLED 防烧屏 + 省电）。

   ⚠ 适配（两处，语义不变）：
     · 上游在浏览器 canvas 上做（`renderWatchfaceAodSafeSprite(dataUrl)`），
       我们在**字节**上做（发布链路是 Node，没有 canvas）：decodePng → sanitize → encodePngRgba。
     · 上游只对它**自己合成的 AOD 精灵**下手，并且明确排除铺平的 AOD 背景图
       （`/studio/aod_background`）。我们这里是改**已有归档**，所以先把范围收紧成
       "只被 AODconfig.txt 引用、config.txt 不引用的素材" —— 官方 800 模板的 AOD
       常直接复用主面素材，碰共享图会把主面烘坏。范围判定见 aodOnlySpritePaths。
   ============================================================ */
import { decodePng, encodePngRgba } from "./ThumbnailPng.mjs";

/** Always-on-display sprites are dimmed to limit OLED burn-in and drain. */
export const AOD_DIM_FACTOR = 0.55;
/** Minimum authored alpha retained by the AOD-safe sprite cleanup. */
export const AOD_SAFE_ALPHA_CUTOFF = 250;
/** Lowest edge coverage eligible for one-pixel AOD smoothing. */
export const AOD_SAFE_EDGE_ALPHA_FLOOR = 8;
/** 「去黑边」阈值：RGB 三通道都低于它 ⇒ 视为黑底/黑边，alpha 直接归 0。
    2026-10-28 实测：带毛刺的息屏素材里 100% 的半透明像素 RGB 最大值都 < 24
    （它们半透明 + 纯黑，预览看不见、息屏却被点亮成毛点）。
    站长口径（朋友那张无毛刺的素材就是这么做的）：把黑色像素变成透明通道 ——
    **硬边、不做羽化**，中间不产生 1~254 的过渡。 */
export const AOD_BLACK_KEY_THRESHOLD = 24;

/** 把 RGB 三通道都 < threshold 的像素 alpha 归 0（就地修改）。返回改动的像素数。
 *  ⚠ 只用于**息屏专用**素材：AOD 是暗底，黑色内容本来就看不见，所以去掉它不会丢信息；
 *  主面/共享图一律不碰（黑色可能是主体）。 */
export function keyOutBlack(rgba, threshold = AOD_BLACK_KEY_THRESHOLD) {
  const t = Math.max(1, Math.min(254, Math.round(threshold)));
  let changed = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] === 0) continue;                       // 已经透明
    if (Math.max(rgba[i], rgba[i + 1], rgba[i + 2]) < t) { rgba[i + 3] = 0; changed += 1; }
  }
  return changed;
}

/**
 * FX-2782：息屏背景图（AOD 背景）生成后统一「黑底归零」。
 *
 * 固件 AOD 通道会把「非纯黑」的像素都当作点亮：正常息屏里 RGB≈6 的暗底几乎看不见，
 * 但睡眠模式把点亮像素统一染成黄色后，整张近黑暗底会变成「整屏发黄」（站长实测：
 * 同一个表盘只换了带 `#060606` 暗底的息屏背景图，睡眠模式整个圆都变黄）。
 * 官方 AOD 背景（556 份归档实测）都是透明或纯 `(0,0,0)` 底，只有图案本身非黑。
 *
 * 处理规则：RGB 三通道都 < threshold 的像素 ⇒ RGBA 全归 0（硬边、不做羽化）；
 * 已经 alpha=0 的像素也把 RGB 归 0，避免固件按 RGB 判断点亮。
 * 只用于 AOD 背景，不要拿去处理亮屏背景或普通素材。
 * @param {Buffer|Uint8Array} raw PNG 字节
 * @param {number} [threshold]
 * @returns {Buffer|Uint8Array} 处理后的 PNG 字节（解不开时原样返回）
 */
export function keyAodBackgroundPng(raw, threshold = AOD_BLACK_KEY_THRESHOLD) {
  const decoded = decodePng(Buffer.from(raw || []));
  if (!decoded) return raw;
  const { width, height, rgba } = decoded;
  if (!rgba?.length) return raw;
  const t = Math.max(1, Math.min(254, Math.round(threshold)));
  let changed = false;
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] === 0) {
      if (rgba[i] || rgba[i + 1] || rgba[i + 2]) {
        rgba[i] = 0; rgba[i + 1] = 0; rgba[i + 2] = 0;
        changed = true;
      }
      continue;
    }
    if (Math.max(rgba[i], rgba[i + 1], rgba[i + 2]) < t) {
      rgba[i] = 0; rgba[i + 1] = 0; rgba[i + 2] = 0; rgba[i + 3] = 0;
      changed = true;
    }
  }
  return changed ? encodePngRgba(rgba, width, height) : raw;
}

const AOD_EDGE_DITHER_4X4 = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
];

/** 铺平的 AOD 背景画布不是固件染色的字形遮罩 —— 上游明确不处理，我们照做。 */
const AOD_BACKGROUND_REF = /\/studio\/aod_background(?:[\/_])/i;

/**
 * 就地把 RGBA 像素的 alpha 收成固件认的二值（保留一圈 dither 抗锯齿）。
 * 与上游逐行同构：先建"实心核心"掩码，再只看**非核心且 alpha≥8 且 8 邻域碰到核心**的像素，
 * 按 4×4 Bayer 阈值决定要不要点亮。
 * @param {Uint8ClampedArray|Buffer} pixels RGBA，长度必须是 4×width×height
 */
export function sanitizeWatchfaceAodAlpha(pixels, width = 0, height = 0, cutoff = AOD_SAFE_ALPHA_CUTOFF) {
  const normalizedCutoff = Math.max(1, Math.min(255, Math.round(cutoff)));
  const pixelCount = Math.floor(pixels.length / 4);
  const sourceAlpha = new Uint8Array(pixelCount);
  const core = new Uint8Array(pixelCount);
  for (let index = 0; index < pixelCount; index += 1) {
    const alpha = pixels[index * 4 + 3];
    sourceAlpha[index] = alpha;
    core[index] = alpha >= normalizedCutoff ? 1 : 0;
    pixels[index * 4 + 3] = core[index] ? 255 : 0;
  }
  if (width <= 0 || height <= 0 || width * height !== pixelCount) return pixels;
  const touchesCore = (x, y) => {
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        if (dx === 0 && dy === 0) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (nx >= 0 && nx < width && ny >= 0 && ny < height && core[ny * width + nx]) return true;
      }
    }
    return false;
  };
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const alpha = sourceAlpha[index];
      if (core[index] || alpha < AOD_SAFE_EDGE_ALPHA_FLOOR || !touchesCore(x, y)) continue;
      const threshold = (AOD_EDGE_DITHER_4X4[(y % 4) * 4 + (x % 4)] + 0.5) * 16;
      if (alpha >= threshold) pixels[index * 4 + 3] = 255;
    }
  }
  return pixels;
}

/** 上游 dimHexColor：按 factor 压暗一个 #RRGGBB（息屏文字色）。 */
export function dimHexColor(hex, factor) {
  const normalized = String(hex ?? "").replace("#", "");
  const channel = (offset) => Math.round(Number.parseInt(normalized.slice(offset, offset + 2), 16) * factor)
    .toString(16)
    .padStart(2, "0");
  if (normalized.length < 6) return String(hex ?? "");
  return `#${channel(0)}${channel(2)}${channel(4)}`;
}

/** 一张 PNG 的 alpha 是否已经是纯二值（决定要不要重编码，避免无谓改动）。 */
function alphaIsBinary(rgba) {
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 0 && rgba[i] !== 255) return false;
  return true;
}

/**
 * PNG 字节 → 二值 alpha 版 PNG 字节。
 * @returns {{data: Buffer|null, status: "rewritten"|"already-binary"|"undecodable"|"no-alpha"}}
 */
export function sanitizeAodPngBytes(raw, opts = {}) {
  const decoded = decodePng(Buffer.from(raw));
  if (!decoded) return { data: null, status: "undecodable" };
  const { width, height, rgba } = decoded;
  /* 2026-10-28：先去黑边（黑 → 全透明，硬边无羽化），再走二值 alpha。
     顺序不能反：先二值化会把「半透明 + 纯黑」的幽灵边 dither 复活成亮点，
     而它们本来就不该亮。 */
  const keyed = opts.blackKey === true
    ? keyOutBlack(rgba, opts.blackThreshold ?? AOD_BLACK_KEY_THRESHOLD)
    : 0;
  /* 灰度/RGB 源没有 alpha 通道：decodePng 会补 255，二值化后逐字节等价 → 不折腾别人的图。 */
  if (alphaIsBinary(rgba)) {
    if (!keyed) return { data: null, status: "already-binary" };
    return { data: encodePngRgba(rgba, width, height), status: "black-keyed" };
  }
  const before = Buffer.from(rgba).toString("hex");
  sanitizeWatchfaceAodAlpha(rgba, width, height);
  if (Buffer.from(rgba).toString("hex") === before) return { data: null, status: "already-binary" };
  return { data: encodePngRgba(rgba, width, height), status: "rewritten" };
}

/* ---------------- 范围判定：哪些素材是"息屏专用" ---------------- */

const IMAGE_EXT = /\.(png|jpe?g)$/i;
const CONFIG_VALUE_IS_REF = (key, value) => {
  if (!value) return false;
  if (value.startsWith("{") || /^0x/i.test(value) || /^\d+$/.test(value)) return false;   // 坐标 / 颜色 / 内置字号
  if (IMAGE_EXT.test(value.replace(/\\/g, "/"))) return true;
  return /(_font|_icon_dir|_dir|_icon|_image|_bg|_mask)$/i.test(key);                     // 目录或单图引用
};

/** 引用值 → 归档里真实存在的条目路径（文件命中文件；目录展开全部帧）。 */
function expandRef(dir, value, entryPaths) {
  const variants = [value, value.replace(/^aod_/i, ""), value.replace(/^a[\\/]/i, "")];
  for (const variant of variants) {
    const normalized = String(variant).replace(/\\/g, "/").replace(/^\.\//, "");
    if (!normalized) continue;
    if (IMAGE_EXT.test(normalized)) {
      const asPath = `${dir}/${normalized}`;
      if (entryPaths.has(asPath)) return [asPath];
      continue;
    }
    const prefix = `${dir}/${normalized}/`;
    const frames = [...entryPaths].filter((p) => p.startsWith(prefix));
    if (frames.length) return frames;
  }
  return [];
}

/** 一份 config 文本引用到的全部素材条目路径。 */
export function configAssetPaths(configText, dir, entryPaths) {
  const paths = entryPaths instanceof Set ? entryPaths : new Set(entryPaths || []);
  const out = new Set();
  for (const line of String(configText ?? "").split(/\r?\n/)) {
    const m = line.match(/^\s*\[([^\]]+)\]\s*=\s*(.*)$/);
    if (!m) continue;
    const value = String(m[2]).trim();
    if (!CONFIG_VALUE_IS_REF(m[1], value)) continue;
    for (const p of expandRef(dir, value, paths)) {
      if (AOD_BACKGROUND_REF.test(p)) continue;
      out.add(p);
    }
  }
  return out;
}

/**
 * 「只被 AODconfig 引用、config.txt 不引用」的素材 —— 只有这批能被安全二值化。
 * 官方模板里 AOD 经常直接复用主面字体目录，那属于共享资源，一律不碰。
 */
/** 息屏**背景图**：AODconfig 里 [background_icon] 指向的那一张（只有它该做「黑→透明」）。
 *  为什么只认它：其余 AOD 素材（数字字牌 / arc_cut 之类）是"图案在透明画布上"，
 *  它们的深色像素**可能就是图案本身** —— 一律去黑会把图案抹掉。
 *  实测（站长的包）：arc_cut 那张 47,374 个实心里有 42,482 个近黑，
 *  但图本身是"透明画布 + 深色图案"，不是"黑底" ⇒ 不该抠。
 *  而 AODconfig 的 background_icon 才是真正的"息屏那张底图"。 */
export function aodBackgroundPath({ aodText, dir, entryPaths }) {
  const m = String(aodText ?? "").match(/^\s*\[background_icon\]\s*=\s*(.*)$/m);
  if (!m) return null;
  const paths = configAssetPaths(`[background_icon]=${m[1].trim()}\n`, dir, entryPaths);
  return [...paths][0] || null;
}

export function aodOnlySpritePaths({ configText, aodText, dir, entryPaths }) {
  const paths = entryPaths instanceof Set ? entryPaths : new Set(entryPaths || []);
  const mainRefs = configAssetPaths(configText, dir, paths);
  const aodRefs = configAssetPaths(aodText, dir, paths);
  return [...aodRefs].filter((p) => !mainRefs.has(p)).sort();
}

/** config 字节 → 文本：UTF-8 优先，失败退回 latin1（只为取 ASCII 引用，注释乱码无所谓）。 */
function configTextOf(data) {
  const buf = Buffer.from(data);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return buf.toString("latin1");
  }
}

/**
 * 对整个归档做 AOD 二值化（发布链路调用；**幂等**：已经二值的图不会被改写）。
 * 不修改传入数组 —— 被改写的条目以新对象返回，调用方拿到的是可安全丢弃/替换的副本。
 * @param {Array<{name:string,data:Buffer}>} files repack 之后的条目
 * @param {{enabled?: boolean}} [opts] FX-664：`enabled === false` 时整步跳过（返回原文件）。
 *        纯函数默认 enabled=true 保持既有语义（fx332b 契约不变）；发布链层由
 *        `aodAlphaBinary` 显式开关控制默认不执行 —— 「用户不勾 = 素材原样发布」。
 * @returns {{files: Array<{name:string,data:Buffer}>, changed: string[], skipped: Array<{path:string,status:string}>}}
 */
export function buildAodSafeSpriteFiles(files, opts = {}) {
  if (opts.enabled === false) return { files, changed: [], skipped: [] };
  /* 2026-10-28：默认开启「去黑边」——只对 AOD 专用素材生效，黑底/黑边在息屏上本来就看不见。 */
  const spriteOpts = {
    blackKey: opts.blackKey !== false,
    blackThreshold: opts.blackThreshold ?? AOD_BLACK_KEY_THRESHOLD,
  };
  const byDir = new Map();
  for (const f of files) {
    const m = String(f.name).match(/^(watchface_\d+x\d+)\/(?:AOD)?config\.txt$/i);
    if (!m) continue;
    const dir = m[1];
    const bucket = byDir.get(dir) || {};
    bucket[/AODconfig/i.test(f.name) ? "aod" : "main"] = configTextOf(f.data);
    byDir.set(dir, bucket);
  }
  const entryPaths = new Set(files.map((f) => f.name));
  const dataByName = new Map(files.map((f) => [f.name, f.data]));
  const replacements = new Map();
  const changed = [];
  const skipped = [];
  for (const [dir, bucket] of byDir) {
    if (!bucket.aod) continue;                       // 没有息屏配置 → 没有"息屏专用素材"
    for (const path of aodOnlySpritePaths({ configText: bucket.main || "", aodText: bucket.aod, dir, entryPaths })) {
      const result = sanitizeAodPngBytes(dataByName.get(path), {
        ...spriteOpts,
        /* 只对「息屏背景图」去黑边；其余 AOD 素材只做二值化（保图案）。 */
        blackKey: spriteOpts.blackKey === true && path === aodBackgroundPath({ aodText: bucket.aod, dir, entryPaths }),
      });
      if (result.data) {
        replacements.set(path, result.data);
        changed.push(path);
      } else if (result.status !== "already-binary") {
        skipped.push({ path, status: result.status });
      }
    }
  }
  const out = files.map((f) => (replacements.has(f.name) ? { name: f.name, data: replacements.get(f.name) } : f));
  return { files: out, changed, skipped };
}
