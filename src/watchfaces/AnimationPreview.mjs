/* ============================================================
   AnimationPreview.mjs —— 发布时给**网站副本**做一张小动图（APNG）
   ------------------------------------------------------------
   为什么要有这一层（站长拍板：「发布到网站的副本也要动」）：
     · 表上播的是固件的 0x312 精灵动画；网页上没有固件，只有一张静态封面。
     · 于是网站用一张 **APNG** 盖在封面上播：1 个请求、逐帧解码、支持透明
       （实测结论见 AnimationPng.mjs 的文件头）。
     · 尺寸按**卡片渲染像素**（96–160），不是 800 母版 —— 卡片最大也就 160 上下，
       拿 800 的母版只会把首屏流量放大 25 倍。

   ⚠ 这个文件是**服务端专用**（Buffer + zlib），不许放进 `src/watchfaces/editor/`
     （那个目录的每个文件都会 200 发给浏览器，用不了 Buffer）。
   ⚠ 与设计稿/编译链同一个判据：帧数、每帧时长、尺寸一致都由
     `editor/AnimationModel.mjs` 判，这里不写第二套数字。
   ============================================================ */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { decodePng } from "./bincompiler/png.mjs";
import { scaleImage } from "./bincompiler/scale.mjs";
import { encodePngRgba } from "./ThumbnailPng.mjs";
import { animationApngBytes } from "./AnimationPng.mjs";
import { animationProblem, normalizeAnimationDelays } from "./editor/AnimationModel.mjs";

/** 卡片上播的边长上限（CSS px）。96–160 是站长给的区间，取上限保住高分屏。 */
export const CARD_ANIMATION_SIZE = 160;
/** 超过这个字节数就不做网站动图（导出/安装包一个字都不受影响）。上游同值 16MB。 */
export const MAX_CARD_ANIMATION_BYTES = 16 * 1024 * 1024;
/** 站上那张动图在 site-media 里的命名：`editor-anim-<APNG sha>.png`。
 *  ⚠ **文件名里不许再带一个点**：`/api/site/media` 的命名白名单是
 *  `^[A-Za-z0-9_-]+\.(png|jpe?g|webp|gif)$` —— `xxx.anim.png` 会被判非法（400），
 *  与 morphicons 那次「运行文件名不许带点」是同一个坑。 */
export const CARD_ANIMATION_PREFIX = "editor-anim-";

/** `data:image/png;base64,…` → Buffer；不是 PNG dataURL 返回 null（不猜）。 */
export function animationFrameBytes(dataUrl) {
  const text = String(dataUrl || "");
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/i.exec(text);
  if (!m) return null;
  try {
    const bytes = Buffer.from(m[1].replace(/\s+/g, ""), "base64");
    return bytes.length >= 8 && bytes.subarray(1, 4).toString("latin1") === "PNG" ? bytes : null;
  } catch { return null; }
}

/**
 * 把设计稿的帧排成「卡片尺寸」的一组 RGBA 帧。
 * 只缩不放：比 160 小的精灵原样保留（放大只会糊，还白涨流量）。
 * @returns {{ok:true, frames:Array<{width:number,height:number,data:Uint8Array}>, width:number, height:number, delays:number[]}
 *          | {ok:false, code:string, message:string}}
 */
export function planCardAnimation(animation, { size = CARD_ANIMATION_SIZE } = {}) {
  const problem = animationProblem(animation);
  if (problem) return { ok: false, code: "ANIMATION_INVALID", message: problem };
  const urls = Array.isArray(animation?.frames) ? animation.frames : [];
  if (!urls.length) return { ok: false, code: "ANIMATION_EMPTY", message: "动画没有帧。" };
  const decoded = [];
  for (const url of urls) {
    const bytes = animationFrameBytes(url);
    if (!bytes) return { ok: false, code: "ANIMATION_FRAME_INVALID", message: "动画帧里有解不开的 PNG。" };
    let image = null;
    try { image = decodePng(bytes); } catch { image = null; }
    if (!image) return { ok: false, code: "ANIMATION_FRAME_INVALID", message: "动画帧里有解不开的 PNG。" };
    decoded.push(image);
  }
  const [first] = decoded;
  if (decoded.some((img) => img.width !== first.width || img.height !== first.height)) {
    return { ok: false, code: "ANIMATION_SIZE_MISMATCH", message: "每一帧尺寸必须一致。" };
  }
  const edge = Math.max(1, Math.round(Number(size) || CARD_ANIMATION_SIZE));
  const k = Math.min(1, edge / Math.max(first.width, first.height));
  const width = Math.max(1, Math.round(first.width * k));
  const height = Math.max(1, Math.round(first.height * k));
  const frames = decoded.map((image) => (image.width === width && image.height === height
    ? { width, height, data: image.data }
    : scaleImage(image, width, height)));
  return { ok: true, frames, width, height, delays: normalizeAnimationDelays(animation.delays, frames.length), scaled: k < 1 };
}

/**
 * 卡片动图的 APNG 字节（确定性：同输入同字节，可以按 sha 命名）。
 * @returns {{ok:true, apng:Buffer, sha:string, width:number, height:number, frames:number, delays:number[]}
 *          | {ok:false, code:string, message:string}}
 */
export function cardAnimationApng(animation, { size = CARD_ANIMATION_SIZE, maxBytes = MAX_CARD_ANIMATION_BYTES } = {}) {
  const plan = planCardAnimation(animation, { size });
  if (!plan.ok) return plan;
  let apng = null;
  try { apng = animationApngBytes(plan.frames, plan.delays, { plays: 0 }); }
  catch (e) { return { ok: false, code: "ANIMATION_PREVIEW_FAILED", message: String(e?.message || e) }; }
  if (!apng?.length) return { ok: false, code: "ANIMATION_PREVIEW_FAILED", message: "动图没编出来。" };
  const limit = Math.max(1, Number(maxBytes) || MAX_CARD_ANIMATION_BYTES);
  if (apng.length > limit) {
    return { ok: false, code: "ANIMATION_PREVIEW_TOO_LARGE", message: `动图 ${Math.round(apng.length / 1024 / 1024)}MB，超过网站上播的上限（${Math.round(limit / 1024 / 1024)}MB）。` };
  }
  const sha = crypto.createHash("sha256").update(apng).digest("hex");
  return { ok: true, apng, sha, width: plan.width, height: plan.height, frames: plan.frames.length, delays: plan.delays };
}

/** 动图文件名（与封面同一套 sha 命名习惯）。 */
export function cardAnimationFileName(sha) {
  return `${CARD_ANIMATION_PREFIX}${String(sha || "").slice(0, 16)}.png`;
}

/* ---------------- 兜底：APNG 编不出来时只留首帧 ----------------
   S22 验收要求「APNG 编码失败 ⇒ 只生成首帧 PNG，记录」。
   首帧与动图同一套卡片尺寸规则（只缩不放）；文件名前缀 `editor-still-`，
   **不带第二个点**（/api/site/media 的白名单只认一个后缀）。 */
export const CARD_STILL_PREFIX = "editor-still-";

/** 首帧 PNG 字节（确定性：同帧同 sha）。 */
export function cardStillPng(animation, { size = CARD_ANIMATION_SIZE } = {}) {
  const plan = planCardAnimation(animation, { size });
  if (!plan.ok) return plan;
  const first = plan.frames[0];
  try {
    const png = encodePngRgba(Buffer.from(first.data), first.width, first.height);
    if (!png?.length) return { ok: false, code: "ANIMATION_STILL_FAILED", message: "首帧没编出来。" };
    const sha = crypto.createHash("sha256").update(png).digest("hex");
    return { ok: true, png, sha, width: first.width, height: first.height };
  } catch (e) {
    return { ok: false, code: "ANIMATION_STILL_FAILED", message: String(e?.message || e) };
  }
}

export function cardStillFileName(sha) {
  return `${CARD_STILL_PREFIX}${String(sha || "").slice(0, 16)}.png`;
}

/* ---------------- 侧车：封面文件 → 动图文件（S22） ----------------
   为什么不加 `designs.animation_url` 列：发布口（`POST /api/editor/publish`）里
   **没有作品 key** —— 它只拿到账号、设计稿与编译产物，所以那一行没有稳定主键可写。
   而作品卡接口手里唯一稳定的身份就是**封面文件**，于是侧车按封面文件名记一条映射：
     { "editor-cover-<sha>.png": { animation: "editor-anim-<sha>.png", ... } }
   ⚠ 侧车**放在 site-media/ 里**：整份数据同步会排除 site-media，只有图片窄推
     （`only:["site-media"]`）会把它带上云，所以映射必须跟图片一起走；
     `/api/site/media` 的读取白名单只认图片后缀，这个 .json 读不出来，也不会出现在媒体库里。
   老数据没有这条映射 ⇒ 仍按 FX-1496 B3b 的同名约定回退；再没有就是空串（老作品无动画）。 */
export const ANIMATION_INDEX_FILE = "design-animations.json";
const MAX_INDEX_ENTRIES = 5000;

function animationIndexPath(dataDir) {
  return path.join(String(dataDir || ""), "site-media", ANIMATION_INDEX_FILE);
}

/** 内存缓存：同一 dataDir + 同一 mtime 只读一次盘（列表投影每次都会问）。 */
const animationIndexCache = new Map();

export function readCardAnimationIndex(dataDir) {
  const full = animationIndexPath(dataDir);
  if (!dataDir) return {};
  let stat = null;
  try { stat = fs.statSync(full); } catch { stat = null; }
  if (!stat) { animationIndexCache.delete(full); return {}; }
  const cached = animationIndexCache.get(full);
  if (cached && cached.mtimeMs === stat.mtimeMs) return cached.map;
  let map = {};
  try {
    const raw = JSON.parse(fs.readFileSync(full, "utf8"));
    if (raw && typeof raw === "object" && !Array.isArray(raw)) map = raw;
  } catch { map = {}; }
  animationIndexCache.set(full, { mtimeMs: stat.mtimeMs, map });
  return map;
}

/** 从封面 URL 里取 `?file=` 的文件名（侧车的键）；认不出就空串。 */
export function coverFileKey(coverUrl) {
  const m = /[?&]file=([^&#]+)/.exec(String(coverUrl || ""));
  if (!m) return "";
  try {
    const name = decodeURIComponent(m[1]);
    return /^[A-Za-z0-9_.-]{1,160}$/.test(name) ? name : "";
  } catch { return ""; }
}

/** 记一条映射；失败只返回 false（侧车是可选能力，绝不影响发布）。 */
export function recordCardAnimation(dataDir, coverUrl, entry) {
  const key = coverFileKey(coverUrl);
  if (!key || !dataDir || !entry) return false;
  try {
    const full = animationIndexPath(dataDir);
    const map = { ...readCardAnimationIndex(dataDir), [key]: { ...entry, at: new Date().toISOString() } };
    const keys = Object.keys(map);
    if (keys.length > MAX_INDEX_ENTRIES) {
      keys.sort((a, b) => String(map[a]?.at || "").localeCompare(String(map[b]?.at || "")));
      for (const k of keys.slice(0, keys.length - MAX_INDEX_ENTRIES)) delete map[k];
    }
    fs.mkdirSync(path.dirname(full), { recursive: true });
    const tmp = `${full}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(map));
    fs.renameSync(tmp, full);
    animationIndexCache.delete(full);
    return true;
  } catch { return false; }
}

/**
 * 生成 + 落盘到 `site-media`，返回可直接放进卡片的 URL。
 * 失败**不抛**：网站副本是可选能力，绝不因此让发布失败（协议 7）。
 * APNG 编不出来 ⇒ 退回首帧 PNG（并记进侧车），仍返回 ok:false + `still`。
 * @returns {{ok:true, url:string, file:string, bytes:number, width:number, height:number, frames:number, delays:number[]}
 *          | {ok:false, code:string, message:string, still?:{url:string,file:string,bytes:number,width:number,height:number}}}
 */
export function writeCardAnimation(dataDir, animation, { size = CARD_ANIMATION_SIZE, maxBytes = MAX_CARD_ANIMATION_BYTES, coverUrl = "" } = {}) {
  if (!animation?.enabled || !Array.isArray(animation.frames) || !animation.frames.length) {
    return { ok: false, code: "ANIMATION_EMPTY", message: "没有动画。" };
  }
  const built = cardAnimationApng(animation, { size, maxBytes });
  const dir = path.join(dataDir, "site-media");
  if (!built.ok) {
    /* 兜底：只生成首帧 PNG。首帧也坏 ⇒ 老老实实返回原错误。 */
    const still = cardStillPng(animation, { size });
    if (!still.ok) return { ...built, stillError: still.message };
    try {
      fs.mkdirSync(dir, { recursive: true });
      const file = cardStillFileName(still.sha);
      const full = path.join(dir, file);
      if (!fs.existsSync(full)) {
        const tmp = `${full}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, still.png);
        fs.renameSync(tmp, full);
      }
      const stillInfo = {
        file, bytes: still.png.length, width: still.width, height: still.height,
        url: `/api/site/media?file=${encodeURIComponent(file)}`,
      };
      recordCardAnimation(dataDir, coverUrl, {
        still: file, code: built.code, message: built.message,
        width: still.width, height: still.height, bytes: still.png.length,
      });
      return { ...built, still: stillInfo };
    } catch (e) {
      return { ...built, stillError: String(e?.message || e) };
    }
  }
  try {
    const file = cardAnimationFileName(built.sha);
    fs.mkdirSync(dir, { recursive: true });
    const full = path.join(dir, file);
    if (!fs.existsSync(full)) {
      const tmp = `${full}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, built.apng);
      fs.renameSync(tmp, full);
    }
    recordCardAnimation(dataDir, coverUrl, {
      animation: file, width: built.width, height: built.height,
      frames: built.frames, bytes: built.apng.length,
    });
    return {
      ok: true, file, bytes: built.apng.length, width: built.width, height: built.height,
      frames: built.frames, delays: built.delays,
      url: `/api/site/media?file=${encodeURIComponent(file)}`,
    };
  } catch (e) {
    return { ok: false, code: "ANIMATION_PREVIEW_WRITE_FAILED", message: String(e?.message || e) };
  }
}

/* ---------------- 卡片怎么知道「这张封面有动图」 ----------------
   首选查侧车（S22：封面文件 → 动图文件），查到了就只认它：
     · 记了 `animation` 而文件在 ⇒ 给 URL；
     · 记了 `still`（兜底首帧）⇒ 给空串（那不是动图，卡片继续用封面）；
   没有侧车记录 ⇒ 回退 FX-1496 B3b 的「封面 sha = 动图 sha」老约定；
   再没有就空串（**绝不返回猜出来的地址**）。 */

const COVER_NAME_RE = /editor-cover-([a-f0-9]{16})\.png/i;

/** 从封面 URL 里取 sha。<img src> 里的 URL 一定是站点自己的（不做跨域推断）。 */
export function coverAnimationSha(coverUrl) {
  const text = String(coverUrl || "");
  const m = COVER_NAME_RE.exec(text);
  return m ? m[1].toLowerCase() : "";
}

/** 封面 URL → 动图 URL；没有动图就返回空串。 */
export function animationUrlForCover(coverUrl, dataDir) {
  const key = coverFileKey(coverUrl);
  if (key) {
    const entry = readCardAnimationIndex(dataDir)[key];
    if (entry) {
      if (!entry.animation) return "";
      try {
        if (!fs.existsSync(path.join(dataDir, "site-media", entry.animation))) return "";
      } catch { return ""; }
      return `/api/site/media?file=${encodeURIComponent(entry.animation)}`;
    }
  }
  const sha = coverAnimationSha(coverUrl);
  if (!sha) return "";
  const file = cardAnimationFileName(sha);
  try {
    const full = path.join(dataDir, "site-media", file);
    if (!fs.existsSync(full)) return "";
    return `/api/site/media?file=${encodeURIComponent(file)}`;
  } catch { return ""; }
}
