import { decodePng } from "./png.mjs";
/* FX-1496 B6：面内图片去重 —— 同一份字节只落一次（上游 0.1.79 实测 573KB→438KB）。 */
import crypto from "node:crypto";import { encodeFramesBlock, encodeImageBlock, encodeMipFramesBlock, encodeMipImageBlock, InsideType, mipBlock, mipBlockOverflows, to2222 } from "./bitmap.mjs";
import { configPath, parseConfig, parseNumber, parsePos, parseRect, rgb222 } from "./config.mjs";
import { ALIASES, COLORS, FIELDS, VERSIONS, WRITE_ORDER } from "./fields.mjs";
import { scaleImage } from "./scale.mjs";
import { getWatchfaceTarget, watchfaceBinTarget } from "./watchfaceTargets.mjs";
/* FX-1496：原生精灵动画（BIN 头 0x312）—— 模型与 MIP 适配都放在编辑器同源的纯模块里，
   保证「预览按机型显示什么」与「编译出来是什么」用的是同一份规则。 */
import { ANIMATION_KEYS, MAX_ANIMATION_FRAMES, MIN_ANIMATION_DELAY, MAX_ANIMATION_DELAY, DEFAULT_ANIMATION_DELAY, parseAnimationDelays, watchPlaysAnimation } from "../editor/AnimationModel.mjs";
import { planMipAnimation } from "../editor/AnimationFit.mjs";
const PACE_PRO_BIN = watchfaceBinTarget(getWatchfaceTarget("pace-pro"));
const HEADER = 4610;
class WatchfaceCompileError extends Error {
}
class BlockStream {
  constructor(start, files, warnings, target) {
    this.files = files;
    this.warnings = warnings;
    this.target = target;
    this.offset = start;
  }
  parts = [];
  positions = /* @__PURE__ */ new Map();
  decoded = /* @__PURE__ */ new Map();
  /* FX-1496 B6：已落过的字节块（内容键 → 起始偏移），实现面内图片去重。 */
  appended = /* @__PURE__ */ new Map();
  offset;
  get layout() {
    return this.target.layout;
  }
  append(bytes) {
    /* FX-1496 B6：**面内图片去重**。同一个字节块（同一张图被抄进两个目录：
       文字数字 / 周几 / AOD 各一份）只落一次，两个指针指向同一段数据。
       上游 0.1.79 的 Changed 就是这条（573KB→438KB）。
       为什么按内容哈希而不是按路径：路径不同的重复图才是要省的那部分；
       为什么用 sha1 而不是「长度 + 首尾字节」：后者理论上会撞，撞了就是把
       另一张图画到表上 —— 宁可多花几毫秒。 */
    let key = "";
    if (bytes && bytes.length) {
      key = `${bytes.length}:${crypto.createHash("sha1").update(bytes).digest("hex")}`;
      const hit = this.appended.get(key);
      if (hit !== void 0) return hit;
    }
    const at = this.offset;
    this.parts.push(bytes);
    this.offset += bytes.length;
    if (key) this.appended.set(key, at);
    return at;
  }
  image(path) {
    if (!this.decoded.has(path)) {
      const data = this.files.get(path);
      let image = null;
      try {
        image = data ? decodePng(data) : null;
      } catch {
        image = null;
      }
      this.decoded.set(path, image);
    }
    return this.decoded.get(path);
  }
  /** Why a referenced image could not be used; the paths are case-sensitive, as on the phone. */
  missing(path) {
    if (!path) return;
    const name = path.slice(this.layout.length + 1);
    if (this.files.has(path)) {
      this.warnings.add(`${name} is not a readable PNG.`);
      return;
    }
    const lower = path.toLowerCase(), near = [...this.files.keys()].find((file) => file.toLowerCase() === lower);
    this.warnings.add(near ? `${name} is missing; the archive has ${near.slice(this.layout.length + 1)} (paths are case-sensitive).` : `${name} is missing.`);
  }
  /** Memory-in-pixel blocks index their data with u16 offsets; COROS wraps them past 64 KB. */
  checked(block, path) {
    if (this.target.display === "mip" && mipBlockOverflows(block)) {
      this.warnings.add(`${path.slice(this.layout.length + 1)} is too detailed for ${this.target.label} (over 64 KB in one element) and may show garbled on the watch.`);
    }
    return block;
  }
  /** A single image, deduplicated by path. Missing or unreadable images point at 0, as in COROS. */
  single(path, inside = InsideType.Normal, transform) {
    const cached = this.positions.get(path);
    if (cached !== void 0) return cached;
    const image = this.image(path);
    if (!image) this.missing(path);
    const encode = this.target.display === "mip" ? encodeMipImageBlock : encodeImageBlock;
    const at = image ? this.append(this.checked(encode(transform ? transform(image) : image, inside), path)) : 0;
    this.positions.set(path, at);
    return at;
  }
  /**
   * A directory's PNGs (sorted bytewise) as one block, deduplicated by its
   * first frame's path. `repeat` duplicates the list, as COROS does for the
   * battery level font.
   */
  frames(directory, repeat = 1) {
    const prefix = directory.replace(/\/+$/, "") + "/";
    const names = [...this.files.keys()].filter((name) => name.startsWith(prefix) && !name.slice(prefix.length).includes("/") && name.endsWith(".png") && name.length - prefix.length > 4).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    if (!names.length) {
      this.missing(prefix.slice(0, -1));
      return 0;
    }
    const cached = this.positions.get(names[0]);
    if (cached !== void 0) return cached;
    if (names.length * repeat > 255) throw new WatchfaceCompileError(`${directory.slice(this.layout.length + 1)} has too many images for one element (COROS allows 255).`);
    const images = Array.from({ length: repeat }, () => names.map((name) => this.image(name))).flat();
    if (!images[0]) {
      this.missing(names[0]);
      this.positions.set(names[0], 0);
      return 0;
    }
    const encode = this.target.display === "mip" ? encodeMipFramesBlock : encodeFramesBlock;
    const at = this.append(this.checked(encode(images.map((image) => image ?? { width: 0, height: 0, data: new Uint8Array() })), directory));
    this.positions.set(names[0], at);
    return at;
  }
  /** 帧目录里的 PNG 名字，按**字节序**排（= 编译器的堆叠顺序 = 播放顺序）。 */
  frameNames(directory) {
    const prefix = String(directory).replace(/\/+$/, "") + "/";
    return [...this.files.keys()]
      .filter((name) => name.startsWith(prefix) && !name.slice(prefix.length).includes("/") && /\.png$/i.test(name))
      .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  }
  bytes() {
    return this.parts;
  }
}
function writeRect(header, offset, value) {
  const rect = parseRect(value);
  header.writeInt16LE(rect.x0, offset);
  header.writeInt16LE(rect.y0, offset + 2);
  header.writeInt16LE(rect.x1, offset + 4);
  header.writeInt16LE(rect.y1, offset + 6);
  header[offset + 8] = rect.align;
}
const ALIAS_OF = new Map(Object.entries(ALIASES).map(([alias, key]) => [key, alias]));
function source(config, key) {
  if (config.has(key)) return key;
  const alias = ALIAS_OF.get(key);
  return alias && config.has(alias) ? alias : void 0;
}
function gated(config, key) {
  const gates = FIELDS[key]?.[2];
  return !gates?.length || gates.some((gate) => source(config, gate) !== void 0);
}
function written(config, key) {
  const canonical = ALIASES[key];
  if (canonical && config.has(canonical)) return false;
  if (key.startsWith("control_") && !config.has("rect_control1_pos")) return false;
  return config.has(key) && gated(config, key);
}
function isDirectory(files, path) {
  const prefix = path.replace(/\/+$/, "") + "/";
  for (const name of files.keys()) if (name.startsWith(prefix)) return true;
  return false;
}
function buildLayout(config, mode, stream, info, options, files, warnings) {
  const header = Buffer.alloc(HEADER), target = stream.target;
  const path = (value) => {
    if (value.includes("/")) {
      warnings.add(`${value} uses "/"; write it as ${value.replace(/\//g, "\\")}.`);
      return "";
    }
    return `${target.layout}/${configPath(value)}`;
  };
  const position = (key) => {
    const value = config.get(key), [x, y] = parsePos(value);
    if (value.includes("-")) warnings.add(`${key} is ${value}, but COROS drops minus signs, so it lands at {${x},${y}}.`);
    return [x, y];
  };
  let version = typeof info.o_wf_ver === "number" ? info.o_wf_ver : 0;
  header.write(target.magic, 0, "latin1");
  header.writeUInt32LE(mode === "normal" ? options.faceId >>> 0 : 4294967295, 4);
  const flag = (key) => config.has(key) ? parseNumber(config.get(key)) : 0;
  header[16] = (flag("watchface_theme_color_off") & 1 | (flag("watchface_point_layer") & 1) << 1 | (flag("watchface_time_format") & 3) << 2 | flag("watchface_default_theme_color") << 4) & 255;
  if (mode === "normal" && config.has("bg_color")) header[34] = rgb222(parseNumber(config.get("bg_color")));
  header.writeUInt16LE(HEADER, 312);
  header[315] = typeof info.o_diy_version === "number" ? info.o_diy_version & 255 : 0;
  if (mode === "normal") {
    if (written(config, "background_icon_pos")) {
      const [x, y] = position("background_icon_pos");
      header.writeInt32LE(x, 18);
      header.writeInt32LE(y, 22);
      if (config.has("background_icon")) {
        header.writeUInt32LE(stream.single(
          path(config.get("background_icon")),
          InsideType.Background,
          (image) => scaleImage(image, target.screen, target.screen)
        ), 26);
      }
    }
    const thumbnail = config.get("watchface_thmb_icon");
    const candidates = [typeof info.m_preview === "string" ? info.m_preview : "", thumbnail ? path(thumbnail) : ""];
    const thumbnailPath = candidates.find((candidate) => candidate && stream.image(candidate));
    if (thumbnailPath) {
      header.writeUInt32LE(stream.single(thumbnailPath, InsideType.Thumbnail, (image) => scaleImage(image, target.thumbnail, target.thumbnail)), 30);
    }
  }
  for (const [key, [kind, offset]] of Object.entries(FIELDS)) {
    if (!written(config, key)) continue;
    version = Math.max(version, VERSIONS[key] ?? 0);
    const value = config.get(key);
    if (kind === "pos") {
      const [x, y] = position(key);
      header.writeInt32LE(x, offset);
      header.writeInt32LE(y, offset + 4);
    } else if (kind === "rect") writeRect(header, offset, value);
  }
  for (const key of WRITE_ORDER) {
    if (key === "#heartrate") {
      writeHeartRate(config, header, stream, path);
      continue;
    }
    if (key === "#autoalign") {
      writeAutoAlign(config, header, stream, path);
      continue;
    }
    const supplied = source(config, key);
    if (!supplied || !written(config, supplied)) continue;
    const [kind] = FIELDS[supplied], offset = FIELDS[key][1], value = path(config.get(supplied));
    const frames = kind === "frames" || isDirectory(files, value);
    header.writeUInt32LE(frames ? stream.frames(value, key === "battery_level_font" ? 2 : 1) : stream.single(value), offset);
  }
  for (const [key, [offset, owner]] of Object.entries(COLORS).sort(([a], [b]) => Number(a.endsWith("_font_color")) - Number(b.endsWith("_font_color")))) {
    const value = config.get(key), ownerKey = source(config, owner);
    if (value !== void 0 && ownerKey && written(config, ownerKey)) header[offset] = rgb222(parseNumber(value));
  }
  writeSpecials(config, header);
  /* FX-1496：动画记录只在**亮屏**布局写（固件永不给息屏播动画）。 */
  if (mode === "normal") writeAnimation(config, header, stream, path);
  header[314] = version & 255;
  return header;
}

/* ---------------- FX-1496：原生精灵动画（BIN 头 0x312） ----------------
   记录 0x94 字节：+0 i32 x、+4 i32 y、+0x28 u32 帧列表指针、+0x3c 起 u16 每帧时长。
   固件把帧按 `counter % frameCount` 叠在背景上，(delay[0] = 0 表示关闭)。
   播放范围：所有 AMOLED + MIP 里 `MIP_ANIMATION_MODELS` 那几款；
   其余机型**不写记录**并给一条警告（与上游逐字一致）。 */
const ANIMATION_RECORD = 0x94, ANIMATION_DELAYS = 0x3c, ANIMATION_POINTERS = 0x28;
/* FX-1496 B2：机型矩阵搬进 `editor/AnimationModel.mjs`（浏览器也读这一份，页面不许另抄）。 */
export { watchPlaysAnimation };

function writeAnimation(config, header, stream, path) {
  const directory = config.get(ANIMATION_KEYS.directory);
  if (!directory) return;
  if (!watchPlaysAnimation(stream.target)) {
    stream.warnings.add(`${stream.target.label} 目前还不支持动画；这个面已按「不带动画」编译。`);
    return;
  }
  const folder = path(directory);
  if (!folder) return;
  const names = stream.frameNames(folder);
  if (!names.length) throw new WatchfaceCompileError(`动画目录 ${directory.slice(stream.layout.length + 1)} 里没有 PNG 帧。`);
  if (names.length > MAX_ANIMATION_FRAMES) throw new WatchfaceCompileError(`动画有 ${names.length} 帧；手表最多只能计 ${MAX_ANIMATION_FRAMES} 帧。`);
  const images = names.map((name) => stream.image(name));
  const unreadable = names.find((_, i) => !images[i]);
  if (unreadable) throw new WatchfaceCompileError(`动画帧 ${unreadable.slice(stream.layout.length + 1)} 不是可读的 PNG。`);
  const { width, height } = images[0];
  if (images.some((image) => image.width !== width || image.height !== height)) {
    throw new WatchfaceCompileError(`每一帧都必须是 ${width} × ${height}（和第一帧一样）。`);
  }
  let delays = parseAnimationDelays(config.get(ANIMATION_KEYS.delays) ?? String(DEFAULT_ANIMATION_DELAY));
  if (!delays) throw new WatchfaceCompileError(`${ANIMATION_KEYS.delays} 必须是整毫秒列表，例如 100,100,100。`);
  if (delays.length === 1) delays = Array.from({ length: names.length }, () => delays[0]);
  if (delays.length !== names.length) throw new WatchfaceCompileError(`动画有 ${names.length} 帧，却有 ${delays.length} 个时长；每帧要一个。`);
  if (delays.some((d) => d < MIN_ANIMATION_DELAY || d > MAX_ANIMATION_DELAY)) {
    throw new WatchfaceCompileError(`每帧时长必须是 ${MIN_ANIMATION_DELAY}–${MAX_ANIMATION_DELAY} 毫秒。`);
  }
  /* 位置是**有符号** i32（和 COROS 自己的键不同，负号要保留）。 */
  let [x = 0, y = 0] = (config.get(ANIMATION_KEYS.position)?.match(/-?\d+/g) ?? []).map((v) => Number(v) | 0);

  /* MIP：一个帧列表最多 64KB ⇒ 先裁空白边，再等间隔丢帧（循环时长不变）。 */
  let fitted = null;
  if (stream.target.display === "mip") {
    const plan = planMipAnimation(images.map(to2222), width, height, delays);
    if (!plan) {
      stream.warnings.add(`动画对 ${stream.target.label} 来说太大（单帧就超 64KB），这个面已按「不带动画」编译。`);
      return;
    }
    if (plan.delays.length === 1 && names.length > 1) {
      stream.warnings.add(`动画对 ${stream.target.label} 来说太大，只显示第一帧。`);
    } else if (plan.delays.length < names.length) {
      stream.warnings.add(`动画对 ${stream.target.label} 来说太大（共 ${names.length} 帧），只播其中 ${plan.delays.length} 帧。`);
    }
    fitted = plan;
    delays = plan.delays;
    x = (x + plan.x) | 0;
    y = (y + plan.y) | 0;
  }

  const record = Buffer.alloc(ANIMATION_RECORD);
  record.writeInt32LE(x, 0);
  record.writeInt32LE(y, 4);
  delays.forEach((delay, i) => record.writeUInt16LE(delay, ANIMATION_DELAYS + i * 2));
  const at = stream.append(record);
  record.writeUInt32LE(fitted ? stream.append(mipBlock(fitted.frames, fitted.width, fitted.height)) : stream.frames(folder), ANIMATION_POINTERS);
  header.writeUInt32LE(at, 0x312);
}

function writeHeartRate(config, header, stream, path) {
  const rect = config.get("heartreate_level_rect"), font = config.get("heartreate_level_font");
  if (!rect || !font) return;
  const record = Buffer.alloc(34);
  writeRect(record, 0, rect);
  const color = config.get("heartreate_level_font_color");
  if (color) record[14] = rgb222(parseNumber(color));
  const at = stream.append(record);
  record.writeUInt32LE(stream.frames(path(font)), 10);
  header.writeUInt32LE(at, 790);
}
function writeAutoAlign(config, header, stream, path) {
  const rect = config.get("autoalign_time_rect"), font = config.get("autoalign_time_font");
  if (!rect || !font) return;
  const record = Buffer.alloc(40);
  writeRect(record, 0, rect);
  record.writeUInt16LE(parseNumber(config.get("autoalign_time_digit_one_real_xsize") ?? "0") & 65535, 10);
  const color = config.get("autoalign_time_font_color");
  if (color) record[20] = rgb222(parseNumber(color));
  const at = stream.append(record);
  record.writeUInt32LE(stream.frames(path(font)), 16);
  const colon = config.get("autoalign_time_colon_icon");
  if (colon) record.writeUInt32LE(stream.single(path(colon)), 12);
  header.writeUInt32LE(at, 798);
}
function writeSpecials(config, header) {
  for (const [key, offset, colorKey] of [["kcal_progress_arc", 238, "kcal_progress_arc_color"], ["exercise_progress_arc", 280, "exercise_progress_arc_color"]]) {
    const value = config.get(key);
    if (!value) continue;
    const numbers = (value.match(/-?\d+/g) ?? []).map(Number);
    for (let i = 0; i < 6; i++) header.writeInt16LE((numbers[i] ?? 0) << 16 >> 16, offset + i * 2);
    header[offset + 12] = numbers[6] ?? 0;
    header[offset + 13] = numbers[7] ?? 0;
    const color = config.get(colorKey);
    if (color) header.writeUInt16LE(rgb222(parseNumber(color)), offset + 14);
  }
  const chartNumber = (key, offset, size) => {
    const value = config.get(key);
    if (value === void 0) return;
    if (size === 2) header.writeUInt16LE(parseNumber(value) & 65535, offset);
    else header[offset] = parseNumber(value) & 255;
  };
  chartNumber("chart_bar_width", 3546, 2);
  chartNumber("chart_bar_interval", 3548, 2);
  chartNumber("chart_curves_width", 3686, 1);
  for (const [key, offset] of [["chart_selected_bar_color", 3550], ["chart_unselected_bar_color", 3554], ["chart_curves_upper_color", 3678], ["chart_curves_lower_color", 3682]]) {
    const value = config.get(key);
    if (value !== void 0) header.writeUInt32LE(parseNumber(value) & 16777215, offset);
  }
}
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let crc = n << 8;
  for (let bit = 0; bit < 8; bit++) crc = crc & 32768 ? (crc << 1 ^ 4129) & 65535 : crc << 1 & 65535;
  return crc;
});
function crc16(bytes) {
  let crc = 65535;
  for (const byte of bytes) crc = (crc << 8 ^ crcTable[(crc >> 8 ^ byte) & 255]) & 65535;
  return crc;
}
function compileWatchface(files, options) {
  const target = options.target ?? PACE_PRO_BIN;
  const text = (name) => {
    const data = files.get(name);
    return data ? Buffer.from(data).toString("latin1") : void 0;
  };
  const info = JSON.parse(text("info.json") ?? "{}");
  const configText = text(`${target.layout}/config.txt`);
  if (configText === void 0) throw new WatchfaceCompileError(`This archive has no ${target.screen} \xD7 ${target.screen} ${target.label} layout.`);
  const aodText = text(`${target.layout}/AODconfig.txt`);
  const warnings = /* @__PURE__ */ new Set();
  const stream = new BlockStream(aodText !== void 0 ? HEADER * 2 : HEADER, files, warnings, target);
  const normal = buildLayout(parseConfig(configText), "normal", stream, info, options, files, warnings);
  const aod = aodText !== void 0 ? buildLayout(parseConfig(aodText), "aod", stream, info, options, files, warnings) : null;
  if (aod) normal.writeUInt32LE(HEADER, 802);
  const bin = Buffer.concat([normal, ...aod ? [aod] : [], ...stream.bytes()]);
  bin.writeUInt32LE(bin.length - 18, 8);
  bin.writeUInt16LE(crc16(bin.subarray(18)), 12);
  return { bin, warnings: [...warnings] };
}
export {
  PACE_PRO_BIN,
  WatchfaceCompileError,
  compileWatchface
};
