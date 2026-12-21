/**
 * coros-bin-recover —— 把 COROS 已编译表盘 .bin 恢复成可编辑的 DIY 工程 ZIP。
 *
 * 忠实移植 CorosLink `electron/corosCompiledWatchface.ts`（v0.1.43）。
 * 流程：
 *   1. parseCorosFaceMagic 校验魔数
 *   2. readLayoutHeaders 切出 normal/aod 头部
 *   3. findCorosBitmapBlocks 扫描所有位图块
 *   4. decodeCorosLayout 解出元素树
 *   5. decodeCorosBitmapFrame → RGBA → PNG，逐帧落到 watchface_WxW/recovered/group-NN/NN.png
 *   6. 写 background.png、config.txt / AODconfig.txt、info.json、watchface_customize.png、
 *      recovery/source.bin、recovery/layout.json
 *   7. writeZipDeflate 打成与官方同构的 ZIP
 *
 * 恢复出来的工程 info.json 带 coroslinkRecovery.partial=true，与 CorosLink 行为一致。
 */
import { deflateSync } from "node:zlib";
import { createHash } from "node:crypto";
import {
  chartConfigValues, progressArcConfigValues, decodeCorosLayout,
  findCorosBitmapBlocks, decodeCorosBitmapFrame,
  formatConfigPos, formatConfigRect, parseCorosFaceMagic, readLayoutHeaders, expandRgb222,
} from "./coros-bin-layout.mjs";
import { writeZipDeflate } from "../backup/ZipReader.mjs";
import { currentParseRules, ruleLanguages, aodCenterPos } from "../watchfaces/parse-rules.mjs";
import { crc16CcittFalse } from "../watchfaces/BinParse.mjs";
/* CLINK-G28：月份标签 / pace-3 日期 rect 的唯一实现（恢复层复用，不写第二套正则）。 */
import { restoreWatchfaceDateLayout } from "../watchfaces/CorosMonthLabels.mjs";

/* FX-226：恢复包**不再自动植入** watchface_800x800 载体（用户 2026-09-30 明确：
   "我说打才打"）。需要加密 800 时，走发布弹窗里的「是否要打 800 文件夹？」显式确认，
   由 AntiTheftCarrier（用户上传或内置 recover-assets）在发布时注入。
   m_app 相应指向真实设备分辨率目录，不再硬指 800。 */

/** 直写 RGBA（8位/通道、非预乘），不经过平台位图。 */
export function encodeCorosRgbaPng(width, height, rgba) {
  if (rgba.length !== width * height * 4) throw new Error("Invalid RGBA dimensions.");
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    let crc = 0xffffffff;
    for (const byte of body) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
    const result = Buffer.alloc(data.length + 12);
    result.writeUInt32BE(data.length); body.copy(result, 4);
    result.writeUInt32BE((crc ^ 0xffffffff) >>> 0, result.length - 4);
    return result;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) rgba.copy(rows, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

/**
 * CLINK-G26：同组帧尺寸归一。
 * frames: { group, frame, width, height, rgba }[]
 * 同一 group 的所有帧补透明边到组内 max(width/max(height)，居中（左上取 floor）；
 * 单帧组原样返回，帧号/目录不变。
 * 纯函数，便于在 Node 里直接验证。
 */
export function normalizeFrameSizes(frames) {
  const list = Array.isArray(frames) ? frames : [];
  const groups = new Map();
  for (const item of list) {
    const key = String(item?.group ?? "");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  const maxOf = new Map();
  for (const [key, items] of groups) {
    maxOf.set(key, {
      width: Math.max(...items.map((item) => Math.max(1, Number(item.width) || 0))),
      height: Math.max(...items.map((item) => Math.max(1, Number(item.height) || 0))),
    });
  }
  return list.map((item) => {
    const key = String(item?.group ?? "");
    const group = groups.get(key) || [item];
    const max = maxOf.get(key) || { width: item.width, height: item.height };
    /* 单帧组 / 已经是组内最大：原尺寸，不做补边。 */
    if (group.length <= 1 || (item.width === max.width && item.height === max.height)) return item;
    const width = Math.max(1, Number(item.width) || 0);
    const height = Math.max(1, Number(item.height) || 0);
    if (!Buffer.isBuffer(item.rgba) || item.rgba.length !== width * height * 4) {
      throw new Error("Invalid RGBA dimensions.");
    }
    const dx = Math.floor((max.width - width) / 2);
    const dy = Math.floor((max.height - height) / 2);
    const rgba = Buffer.alloc(max.width * max.height * 4);
    for (let y = 0; y < height; y++) {
      item.rgba.copy(rgba, ((y + dy) * max.width + dx) * 4, y * width * 4, (y + 1) * width * 4);
    }
    return { ...item, width: max.width, height: max.height, rgba };
  });
}

/**
 * CLINK-G27：按 C-LINK `vi()` 的位数表决定 rect 至少要几帧宽。
 * date day/month = 2；step/kcal/elevation = 5；其余 = 1。
 * 只认 rect key，不猜组件类型。
 */
export function rectDigitCount(rectKey) {
  const key = String(rectKey || "").toLowerCase();
  if (/(?:^|_)(?:day|month)_rect$/.test(key)) return 2;
  if (/(?:^|_)(?:step|kcal|elevation|elev)_rect$/.test(key)) return 5;
  return 1;
}

/**
 * CLINK-G27：rect 宽 < 帧宽 × 位数时才扩；高度取 max(rectH, frameH)；
 * 按 hcenter/right、vcenter/bottom 保住原锚点。宽够则原样返回。
 */
export function expandRectForDigits(rect, frameWidth, frameHeight, digits) {
  if (!rect || typeof rect !== "object") return rect;
  const width = Math.max(1, Number(rect.x1) - Number(rect.x0));
  const height = Math.max(1, Number(rect.y1) - Number(rect.y0));
  const frameW = Math.max(1, Math.round(Number(frameWidth) || 1));
  const frameH = Math.max(1, Math.round(Number(frameHeight) || 1));
  const count = Math.max(1, Math.round(Number(digits) || 1));
  const minWidth = frameW * count;
  if (!(width < minWidth)) return rect;
  const nextW = minWidth;
  const nextH = Math.max(height, frameH);
  const cx = (Number(rect.x0) + Number(rect.x1)) / 2;
  const cy = (Number(rect.y0) + Number(rect.y1)) / 2;
  let x0 = Number(rect.x0);
  if (rect.horizontal === "center") x0 = Math.round(cx - nextW / 2);
  else if (rect.horizontal === "right") x0 = Number(rect.x1) - nextW;
  const x1 = x0 + nextW;
  let y0 = Number(rect.y0);
  if (rect.vertical === "center") y0 = Math.round(cy - nextH / 2);
  else if (rect.vertical === "bottom") y0 = Number(rect.y1) - nextH;
  const y1 = y0 + nextH;
  return { ...rect, x0, y0, x1, y1 };
}

/** 仅当矩形内背景色均匀时才回填纯色；装饰/渐变背景不动。 */
function uniformBacking(rgba, width, height, rect, borderOnly = false) {  const { x0, y0, x1, y1 } = rect;
  if (x0 < 0 || y0 < 0 || x1 > width || y1 > height || x1 <= x0 || y1 <= y0) return null;
  const color = rgba.subarray((y0 * width + x0) * 4, (y0 * width + x0) * 4 + 4);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    if (borderOnly && x !== x0 && x !== x1 - 1 && y !== y0 && y !== y1 - 1) continue;
    const p = (y * width + x) * 4;
    if ([0, 1, 2, 3].some((channel) => Math.abs(rgba[p + channel] - color[channel]) > 4)) return null;
  }
  return Buffer.from(color);
}

/* ---------------- FX-226：恢复包自带 800×800「高清视图」目录 ----------------
   用户要求（2026-09-30）：编辑时必须能切到 800 视图高清查看布局；只有发布时
   显式确认「打 800」才被防盗载体整目录覆盖。故恢复包默认生成 watchface_800x800：
   素材最近邻等比放大 + config 全部 {x,y}/{x0,y0,x1,y1,anchor} 坐标等比缩放。
   发布不勾「打 800」时它就是分享页真预览（比固定水印壳更正确）。 */
function scaleRgba(rgba, w, h, s) {
  const nw = Math.max(1, Math.round(w * s)), nh = Math.max(1, Math.round(h * s));
  const out = Buffer.alloc(nw * nh * 4);
  for (let y = 0; y < nh; y++) {
    const sy = Math.min(h - 1, Math.floor(y / s));
    for (let x = 0; x < nw; x++) {
      const sx = Math.min(w - 1, Math.floor(x / s));
      rgba.copy(out, (y * nw + x) * 4, (sy * w + sx) * 4, (sy * w + sx) * 4 + 4);
    }
  }
  return { data: out, width: nw, height: nh };
}
/** {x,y} / {x0,y0,x1,y1,anchor} 内的数字坐标等比缩放；锚点等非数字尾段原样保留。
 *  FX-248：**锚点感知缩放** —— anchor 是分辨率缩放锚点而非坐标原点：
 *    · left|top   坐标值 = 距左/上边距离，直接 ×s
 *    · hcenter    坐标值 = 距屏幕中心偏移（当前分辨率下恰好等于绝对坐标），
 *                 缩放后新绝对坐标 = w'/2 + (旧值 − w/2)×s
 *    · right      坐标值 = 距右边距离 → 新值 = w' − (w − 旧值)×s
 *    · vcenter / bottom 同理（垂直）
 *  不按锚点换算，hcenter 组件在 800 高清视图会整体偏到一边（用户实测"明明 p4p 表盘
 *  却没办法转到 390/800"的同类问题）。 */
function scaleCoordValue(v, s, w, h, w2, h2) {
  if (s === 1) return v;
  /* 花括号内：{x0,y0,x1,y1[,anchor]}（rect）或 {x,y}（pos）；anchor 在右花括号之前。 */
  const m = /^\{(-?\d+),(-?\d+),(-?\d+),(-?\d+)(?:,([^}]*))?\}$/.exec(String(v));
  const m2 = /^\{(-?\d+),(-?\d+)\}$/.exec(String(v));
  if (!m && !m2) return v;
  const anchor = m ? (m[5] || "") : "";
  const nums = m ? [m[1], m[2], m[3], m[4]].map(Number) : [m2[1], m2[2]].map(Number);
  const ha = /hcenter|right|left/.exec(anchor)?.[0] || "left";
  const va = /vcenter|bottom|top/.exec(anchor)?.[0] || "top";
  const hw = (w || 0) / 2, hh = (h || 0) / 2, hw2 = (w2 || 0) / 2, hh2 = (h2 || 0) / 2;
  const sx = (x) => (ha === "hcenter" ? hw2 + (x - hw) * s : ha === "right" ? w2 - (w - x) * s : x * s);
  const sy = (y) => (va === "vcenter" ? hh2 + (y - hh) * s : va === "bottom" ? h2 - (h - y) * s : y * s);
  if (m) {
    const [x0, y0, x1, y1] = nums;
    return `{${Math.round(sx(x0))},${Math.round(sy(y0))},${Math.round(sx(x1))},${Math.round(sy(y1))}${anchor ? "," + anchor : ""}}`;
  }
  return `{${Math.round(sx(nums[0]))},${Math.round(sy(nums[1]))}}`;
}

const recoveredFolder = (block) => `recovered\\group-${String(block.index).padStart(2, "0")}`;
const recoveredAsset = (block) => block.frameCount > 1 ? recoveredFolder(block) : `${recoveredFolder(block)}\\00.png`;

/* ---------------- FX-248：黑底装饰图抠图 ----------------
   用户规则："解析时默认将 [background_icon]=recovered\group-XX\00.png 引入的
   这张 00.PNG 抠掉黑色背景成透明底，放到主目录（与 background.png 同层）。"
   原理：黑底图 = 纯黑背景 + 主体图案。抠图只把**底色**变透明，主体保留；
   黑色边缘做抗锯齿过渡（按亮度线性渐变 alpha），避免硬边。 */
export function isBlackBacked(rgba, width, height, threshold) {
  /* 采样四边中点 + 四角：全部近黑才判定为黑底图（背景渐变/位图不抠）。 */
  const probes = [
    [0, 0], [Math.floor(width / 2), 0], [width - 1, 0],
    [0, Math.floor(height / 2)], [width - 1, Math.floor(height / 2)],
    [0, height - 1], [Math.floor(width / 2), height - 1], [width - 1, height - 1],
  ];
  let black = 0;
  for (const [x, y] of probes) {
    const p = (y * width + x) * 4;
    if (rgba[p] < threshold && rgba[p + 1] < threshold && rgba[p + 2] < threshold) black++;
  }
  /* FX-647（站长 2026-10-22：「很多表盘的背景图莫名其妙被抠掉了」）：
     旧判据 = 8 个探针点里 6 点接近纯黑就算"黑底装饰图" ⇒ 深色背景的正常表盘
     （四角/四边中点本来就是暗的）会被整张误判，暗部被 chromaKeyBlack 抠成透明。
     收紧成两条**同时**满足才动手：
       ① 探针 ≥ 7 / 8（只放过四角+边都黑的）；
       ② 整图黑色占比 ≥ 45%（抽样统计，不是只看边缘）。
     保守优先：宁可少抠一张，也不再把用户背景吃掉。 */
  if (black < 7) return false;
  let dark = 0, total = 0;
  const step = Math.max(1, Math.floor((width * height) / 20000));
  for (let i = 0; i < width * height; i += step) {
    const p = i * 4;
    total++;
    if (rgba[p] < threshold && rgba[p + 1] < threshold && rgba[p + 2] < threshold) dark++;
  }
  return total > 0 && dark / total >= 0.45;   // 8 个探针里至少 6 个近黑
}
/** 返回新 RGBA（黑底 → alpha=0，主体保留；边缘按亮度渐变过渡）。 */
export function chromaKeyBlack(rgba, width, height, threshold = 24, feather = 1) {
  const out = Buffer.alloc(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    const darkest = Math.min(r, g, b);
    if (darkest < threshold) {            // 底色：全透明
      out[i] = r; out[i + 1] = g; out[i + 2] = b; out[i + 3] = 0;
    } else {                              // 主体：alpha 按亮度过渡（feather=1 → 线性）
      let a = 255;
      if (darkest < threshold + 64) {
        a = Math.round(255 * Math.min(1, Math.max(0, (darkest - threshold) / (64 * Math.max(0.05, feather)))));
      }
      out[i] = r; out[i + 1] = g; out[i + 2] = b; out[i + 3] = a;
    }
  }
  return out;
}

/**
 * CLINK-G28：恢复后的 config 文本先过 CorosMonthLabels 的唯一实现。
 * - `// CorosLink month labels:` → 月份 rect 还原成盒子；
 * - `pace-3-date-rects-v1` → 英文 date month/day rect 互换/修正；
 * - 无 marker 时逐字节不变。
 * 英文日期 rect 的来源同步仍走 recoveredConfig 里既有的 combinedDate 一段
 * （同一份布局数据，不另写正则/第二套判据）。
 */
export function restoreRecoveredDateLayout(text) {
  return restoreWatchfaceDateLayout(String(text || ""));
}

/**
 * CLINK-G29：恢复提示的唯一文案。
 * imageSets：未解码的图集数；animationLayers：动画层数（只有第一层可编辑）。
 */
export function recoveryMessage({ imageSets = 0, animationLayers = 0 } = {}) {
  const base = "Opened an editable copy. Some elements and behavior may differ from the official face.";
  const images = Math.max(0, Math.round(Number(imageSets) || 0));
  const animations = Math.max(0, Math.round(Number(animationLayers) || 0));
  let message = base;
  if (images) {
    message += ` ${images} image set${images === 1 ? "" : "s"} could not be decoded, so the elements that use ${images === 1 ? "it" : "them"} were left out.`;
  }
  if (animations) {
    message += ` Only the first of ${animations} animation layers is editable; the others were left out.`;
  }
  return message;
}

/** 动画层计数：解析器目前不产出；有 `animationLayers` / animation 元素时按唯一 id 计数。 */
export function animationLayerCount(layout) {
  const ids = new Set();
  const add = (list, tag) => {
    if (!Array.isArray(list)) return;
    list.forEach((item, index) => ids.add(String(item?.id || `${tag}:${index}`)));
  };
  add(layout?.animationLayers, "face");
  for (const mode of Array.isArray(layout?.modes) ? layout.modes : []) {
    add(mode?.animationLayers, `${mode?.mode || "mode"}`);
    for (const element of Array.isArray(mode?.elements) ? mode.elements : []) {
      if (!element || element.active === false) continue;
      if (element.kind === "animation" || /(^|[._-])animation/i.test(String(element.id || ""))) {
        ids.add(String(element.id || `${mode?.mode || "mode"}:animation`));
      }
    }
  }
  return ids.size;
}

function recoveredConfig(mode, blocks, bytes, scale = 1, screen = null, hasCutIcon = false) {
  const rules = currentParseRules();
  const values = new Map([
    ["watchface_id", String(mode.id)], ["watchface_theme_color_off", String(Number(mode.themeColorOff))],
    ["watchface_default_theme_color", String(mode.defaultTheme)],
    ["watchface_point_layer", String(mode.pointLayer)], ["watchface_time_format", String(mode.timeFormat)],
    ["bg_color", `0x${expandRgb222(mode.backgroundColorPacked ?? 0).toString(16).padStart(6, "0")}`]
  ]);
  /* FX-248：恢复时收集 week 元素（date.<lang>.week），供全语言同步兜底。 */
  const weekElem = mode.elements.find((element) => element.active && /^date\.[a-z_]+\.week$/.test(element.id));
  for (const element of mode.elements) {
    if (!element.active || !element.config || element.asset?.group == null) continue;
    const block = blocks[element.asset.group];
    values.set(element.config.asset, recoveredAsset(block));
    /* 我们的编辑器渲染器不做 control 原点叠加（CorosLink 是渲染时加），
       所以这里直接把 control 元素的相对偏移换成绝对坐标，并把原点清零。 */
    const ctrl = element.control ? (mode.controlOrigin || { x: 0, y: 0 }) : { x: 0, y: 0 };
    if (element.config.position && element.position) {
      values.set(element.config.position, formatConfigPos({ x: element.position.x + ctrl.x, y: element.position.y + ctrl.y }));
    }
    if (element.config.rect && element.rect) {
      const rect = {
        ...element.rect,
        x0: element.rect.x0 + ctrl.x, y0: element.rect.y0 + ctrl.y,
        x1: element.rect.x1 + ctrl.x, y1: element.rect.y1 + ctrl.y,
      };
      /* CLINK-G27：有帧组证据的 rect，才按帧宽×位数扩；宽够不动，锚点不变。 */
      const fixed = expandRectForDigits(rect, block.width, block.height, rectDigitCount(element.config.rect));
      values.set(element.config.rect, formatConfigRect(fixed));
    }
    if (element.control) values.set("rect_control1_pos", "{0,0}");
  }
  /* FX-248：星期/日期 **全语言同步** —— 手表端按系统语言选键。
     ① 若 layout 只有英文 week（date.english.week），也要为中文/法文/日文…补同名键，
        否则中文用户手表上星期不显示（用户实测根因）。
     ② combinedDate（月/日）兜底同样全语言写，与 SUGAR 正常包的写法一致。 */
  if (weekElem && rules.dateWeek.syncAllLanguages && weekElem.config?.rect && weekElem.asset?.group != null) {
    const ref = recoveredAsset(blocks[weekElem.asset.group]);
    const rectVal = formatConfigRect({
      x0: weekElem.rect.x0, y0: weekElem.rect.y0,
      x1: weekElem.rect.x1, y1: weekElem.rect.y1,
    });
    for (const lang of ruleLanguages()) {
      if (!values.has(`${lang}_date_week_rect`)) values.set(`${lang}_date_week_rect`, rectVal);
      if (!values.has(`${lang}_date_week_font`)) values.set(`${lang}_date_week_font`, ref);
    }
  }
  if (mode.elements.some((element) => element.active && element.config?.asset?.startsWith("chart_"))) {
    for (const [key, value] of chartConfigValues(mode.chart)) values.set(key, value);
  }
  for (const [key, value] of progressArcConfigValues(mode.kcalProgressArc)) values.set(key, value);
  /* 上游 recoverBin.ts:62-70：原生精灵动画只开放主屏首槽，AOD 不写动画键。 */
  const animation = mode.mode === "normal" ? mode.animation?.slots[0] : undefined;
  if (animation && mode.animation && animation.asset.group != null) {
    values.set("cl_animation_pos", formatConfigPos(animation.position));
    values.set("cl_animation_dir", recoveredFolder(blocks[animation.asset.group]));
    values.set("cl_animation_delays_ms", mode.animation.delays.slice(0, animation.frameCount).join(","));
  }
  if (mode.pointerCenter) values.set("time_center_pos", formatConfigPos(mode.pointerCenter));
  if (mode.autoAlignDigitOneWidth) values.set("autoalign_time_digit_one_real_xsize", String(mode.autoAlignDigitOneWidth));
  const date = mode.elements.find((element) => element.kind === "combinedDate" && element.active);
  if (date?.rect && date.assets?.every((asset) => asset?.group != null) &&
      !values.has("english_date_month_rect") && !values.has("english_date_day_rect")) {
    const [month, day, separator] = date.assets.map((asset) => blocks[asset.group]);
    if (month?.frameCount === 10 && day?.frameCount === 10 && separator?.frameCount === 1 &&
        date.rect.x1 > date.rect.x0 && date.rect.y1 > date.rect.y0) {
      const totalWidth = month.width * 2 + separator.width + day.width * 2;
      const start = Math.round((date.rect.x0 + date.rect.x1 - totalWidth) / 2);
      for (const [part, block, x] of [["month", month, start], ["day", day, start + month.width * 2 + separator.width]]) {
        const y = Math.round((date.rect.y0 + date.rect.y1 - block.height) / 2);
        const rect = `{${x},${y},${x + block.width * 2},${y + block.height},left|vcenter}`;
        const font = recoveredFolder(block);
        /* FX-248：全语言同步写月/日（原来只写 chinese_*；预览层 FaceScene 按语言选择
           只画一种语言，不会叠加）。 */
        for (const lang of ruleLanguages()) {
          values.set(`${lang}_date_${part}_rect`, rect);
          values.set(`${lang}_date_${part}_font`, font);
        }
      }
      const x = start + month.width * 2, y = Math.round((date.rect.y0 + date.rect.y1 - separator.height) / 2);
      /* 月/日之间的斜杠 "/" —— 无条件写入（官方表 7/30 里就有）。 */
      values.set("arc_cut_icon_pos", `{${x},${y}}`);
      values.set("arc_cut_icon", `${recoveredFolder(separator)}\\00.png`);
    }
  }
  if (mode.mode === "normal" && mode.elements.some((e) => e.id === "background" && e.active)) values.set("background_icon", "background.png");
  /* FX-248：删除旧的 KEEP_LANG 一刀切（会把 english_date_week_font 等全部删光 → 星期丢失）。
     保留全部语言键（预览由 FaceScene 按语言选择只画一种，不存在叠加问题）。 */
  const keepForeign = rules.dateWeek.keepForeignKeys !== false;
  if (!keepForeign) {
    for (const key of [...values.keys()]) {
      if (/_(date|week)_(rect|font|icon|pos)$/.test(key) && !key.startsWith("chinese_")) values.delete(key);
    }
  }
  /* 800 高清视图：全部坐标值锚点感知等比缩放（素材引用名不变 —— 800 目录里是同名放大素材）。 */
  if (scale !== 1 && screen) for (const [k, v] of values) values.set(k, scaleCoordValue(v, scale, screen.width, screen.height, screen.width * scale, screen.height * scale));
  /* FX-248：AOD 末尾注入指针中心三行（time_center_polygon_icon1/2 + time_center_pos）。
     00.png = 解析时抠掉黑底的装饰图（见 recoverCompiledCorosWatchface）。 */
  let body = [...values].map(([key, value]) => `[${key}]=${value}`).join("\n") + "\n";
  const aodOn = mode.mode === "aod" && rules.aodInject.enabled && hasCutIcon;
  if (aodOn) {
    const keys = rules.aodInject.keys || ["time_center_polygon_icon1", "time_center_polygon_icon2"];
    const ref = rules.aodInject.refFile || "00.png";
    /* FX-248：中心坐标必须按**目标分辨率**一半（390→195,195；800→400,400），不能复用 390 值。 */
    const tw = Math.round((screen?.width || 390) * (scale || 1));
    const th = Math.round((screen?.height || 390) * (scale || 1));
    const center = aodCenterPos(tw, th);
    if (!values.has(rules.aodInject.centerPosKey)) {
      body += keys.map((k) => `[${k}]=${ref}`).join("\n") + `\n[${rules.aodInject.centerPosKey}]={${center.x},${center.y}}\n`;
    }
  }
  return restoreRecoveredDateLayout("// Recovered official face. Some original layout behavior may be unavailable.\n" + body);
}

function stripDanglingCenterIcons(entries) {
  const names = new Map(entries.map((entry) => [String(entry.name || ""), Buffer.from(entry.data)]));
  /* 根目录 `00.png` 是提取出的独立背景/AOD 装饰；旧混淆核心不认“布局根下裸 00.png”这种引用，
     复制一份到独立的 recovered/bg-matte/ 路径并改写引用。绝不指向 recovered/group-00/00.png
    （那可能是动画/首帧图组，已有同名不同内容时会把提取图错指成首帧）。重名别名先按字节校验：
     相同内容复用，不同内容另取 _1/_2… 后缀，绝不静默复用。 */
  const aliases = new Map();
  const contentKey = (data) => createHash("sha256").update(data).digest("hex");
  for (const entry of entries) {
    const name = String(entry.name || "");
    const match = /^([^/]+)\/00\.png$/.exec(name);
    if (!match) continue;
    const dir = match[1];
    const data = Buffer.from(entry.data);
    const digest = contentKey(data);
    let serial = 0;
    let alias;
    for (;;) {
      alias = `${dir}/recovered/bg-matte/00${serial ? `_${serial}` : ""}.png`;
      const existing = names.get(alias);
      if (existing === undefined) {
        entries.push({ name: alias, data: Buffer.from(data) });
        names.set(alias, Buffer.from(data));
        break;
      }
      if (contentKey(existing) === digest) break; // 同内容别名复用
      serial += 1;
    }
    aliases.set(name, { dir, relative: alias.slice(dir.length + 1).replace(/\//g, "\\") });
  }
  for (const entry of entries) {
    const name = String(entry.name || "");
    if (!/(^|\/)(?:AODconfig|config)\.txt$/i.test(name)) continue;
    const dir = name.replace(/\/[^/]+$/, "");
    const text = Buffer.from(entry.data).toString("utf8");
    const kept = [];
    let changed = false;
    for (const line of text.split(/\r?\n/)) {
      const match = /^\s*\[(time_center_polygon_icon[12])\]\s*=(.*)$/.exec(line);
      if (match) {
        const ref = String(match[2] || "").trim().replace(/\\/g, "/");
        const target = ref.startsWith("/") ? ref.slice(1) : `${dir}/${ref}`;
        const alias = aliases.get(target);
        if (alias) { kept.push(`[${match[1]}]=${alias.relative}`); changed = true; continue; }
        if (ref && !names.has(target)) { changed = true; continue; }
      }
      kept.push(line);
    }
    if (changed) entry.data = Buffer.from(kept.join("\n"), "utf8");
  }
}

/** 构建一个普通可编辑工程；原始二进制作为数据保留。 */
export function recoverCompiledCorosWatchface(input, name, templateId) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (!parseCorosFaceMagic(bytes.length >= 4 ? bytes.toString("latin1", 0, 4) : "")) {
    throw new Error("This official face's format cannot be opened in the editor yet. You can still download it.");
  }
  /* BIN-SPEC：18 字节信封的声明长度 @8-11（file length − 18）与 payload CRC16/CCITT-FALSE @12-13
     必须可信；损坏长度/CRC 直接拒绝，禁止越界或伪造恢复成功。参考 recoverBin 不做这层检查，属安全增强差异。 */
  if (bytes.length < 18 || bytes.readUInt32LE(8) !== bytes.length - 18) {
    throw new Error(`BIN length mismatch: header declares ${bytes.length >= 18 ? bytes.readUInt32LE(8) : "truncated"}, file carries ${Math.max(0, bytes.length - 18)} payload bytes.`);
  }
  const declaredCrc = bytes.readUInt16LE(12);
  const actualCrc = crc16CcittFalse(bytes.subarray(18));
  if (declaredCrc !== actualCrc) {
    throw new Error(`BIN payload CRC mismatch: header 0x${declaredCrc.toString(16).padStart(4, "0")}, computed 0x${actualCrc.toString(16).padStart(4, "0")}.`);
  }
  let headers;
  try { headers = readLayoutHeaders(bytes); }
  catch { throw new Error("This official face's layout cannot be opened in the editor yet. You can still download it."); }
  const blocks = findCorosBitmapBlocks(bytes, Math.max(...headers.map((h) => h.offset + h.length)));
  if (!blocks.length) throw new Error("No editable images could be recovered from this official face.");
  const layout = decodeCorosLayout(bytes, blocks);
  if (!layout.modes.some((m) => m.elements.some((e) => e.active && ["icon", "number"].includes(e.kind)))) {
    throw new Error("No editable layout could be recovered from this official face.");
  }
  const entries = [];
  const { width, height } = layout.screen;
  const directory = `watchface_${width}x${height}`;
  const thumbnail = layout.modes[0].elements.find((e) => e.id === "thumbnail")?.asset?.group;
  const pointMonthGroups = new Set(layout.modes.flatMap((mode) => mode.elements
    .filter((e) => e.active && e.evidence === "inferred-from-official-month-labels")
    .map((e) => e.asset.group)));
  let preview;
  /* FX-226：800 高清视图目录（设备分辨率即 800 时不重复生成）。 */
  const HD = 800;
  const hdScale = width === HD ? 1 : HD / width;
  const hdDir = `watchface_${HD}x${HD}`;
  /* CLINK-G26：先按 group.index 收集所有帧，再按组内 max(width/height) 居中补透明边；
     PNG 目录/帧号不变，背景与预览缩略图仍用原始尺寸。 */
  const frames = [];
  for (const block of blocks) {
    for (let frame = 0; frame < block.frameCount; frame++) {
      /* 官方 12 月标签帧序 JAN-first（frame = month-1），与上游 recoverBin.ts:61 一致；不再 +11 轮转。 */
      const rgba = decodeCorosBitmapFrame(bytes, block, frame);
      if (frame === 0 && (block.index === thumbnail || !preview)) {
        preview = encodeCorosRgbaPng(block.width, block.height, rgba);
      }
      frames.push({ group: block.index, frame, width: block.width, height: block.height, rgba });
    }
  }
  for (const item of normalizeFrameSizes(frames)) {
    const dir = `${directory}/recovered/group-${String(item.group).padStart(2, "0")}/${String(item.frame).padStart(2, "0")}.png`;
    entries.push({ name: dir, data: encodeCorosRgbaPng(item.width, item.height, item.rgba) });
    if (hdScale !== 1) {
      const sc = scaleRgba(item.rgba, item.width, item.height, hdScale);
      entries.push({ name: `${hdDir}/recovered/group-${String(item.group).padStart(2, "0")}/${String(item.frame).padStart(2, "0")}.png`, data: encodeCorosRgbaPng(sc.width, sc.height, sc.data) });
    }
  }
  const background = layout.modes[0].elements.find((e) => e.id === "background" && e.active)?.asset?.group;
  if (background != null) {
    const block = blocks[background];
    const rgba = decodeCorosBitmapFrame(bytes, block, 0);
    const position = layout.modes[0].elements.find((e) => e.id === "background")?.position ?? { x: 0, y: 0 };
    for (const element of layout.modes[0].elements) {
      if (!element.active || !element.rect || !/^(today|week)_elev_rect$/.test(element.config?.rect ?? "")) continue;
      const r = element.rect;
      const slot = { x0: r.x0 - position.x - 2, y0: r.y0 - position.y - 2, x1: r.x1 - position.x + 2, y1: r.y1 - position.y + 2 };
      const color = uniformBacking(rgba, block.width, block.height, slot, true);
      if (!color) continue;
      for (let y = slot.y0; y < slot.y1; y++) for (let x = slot.x0; x < slot.x1; x++) color.copy(rgba, (y * block.width + x) * 4);
    }
    entries.push({ name: `${directory}/background.png`, data: encodeCorosRgbaPng(block.width, block.height, rgba) });
  } else {
    entries.push({ name: `${directory}/background.png`, data: encodeCorosRgbaPng(width, height, Buffer.alloc(width * height * 4)) });
  }
  /* FX-248：黑底装饰图 → 透明底 → 主目录 00.png → AOD 指针中心引用。
     抠图源优先取 **AOD 模式的 background**（官方表里它常是黑底的指针中心装饰图，
     如 SUGAR 的 group-21）；AOD 没有则回退 normal background。 */
  const rules = currentParseRules();
  const rulesBgi = rules.backgroundIcon || {};
  let hasCutIcon = false;
  if (rulesBgi.enabled !== false) {
    const aodMode = layout.modes.find((m) => m.mode === "aod");
    const cutGroup = aodMode?.elements.find((e) => e.id === "background" && e.active)?.asset?.group
      ?? (rulesBgi.useNormalFallback !== false ? background : null);
    if (cutGroup != null && blocks[cutGroup]) {
      const cb = blocks[cutGroup];
      const rawRgba = decodeCorosBitmapFrame(bytes, cb, 0);
      const thr = Number(rulesBgi.blackThreshold ?? 24);
      if (isBlackBacked(rawRgba, cb.width, cb.height, thr)) {
        const cut = chromaKeyBlack(rawRgba, cb.width, cb.height, thr, Number(rulesBgi.edgeFeather ?? 1));
        const outFile = String(rulesBgi.outFile || "00.png");
        entries.push({ name: `${directory}/${outFile}`, data: encodeCorosRgbaPng(cb.width, cb.height, cut) });
        if (hdScale !== 1) {
          const sc = scaleRgba(cut, cb.width, cb.height, hdScale);
          entries.push({ name: `${hdDir}/${outFile}`, data: encodeCorosRgbaPng(sc.width, sc.height, sc.data) });
        }
        hasCutIcon = true;
      }
    }
  }
  /* 800 高清视图背景：有背景的重新解码一份原始帧做放大（槽位回填为设备目录专属微调，800 版可省）。 */
  if (hdScale !== 1) {
    const bgSrc = background != null
      ? { data: decodeCorosBitmapFrame(bytes, blocks[background], 0), width: blocks[background].width, height: blocks[background].height }
      : { data: Buffer.alloc(width * height * 4), width, height };
    const bg = scaleRgba(bgSrc.data, bgSrc.width, bgSrc.height, hdScale);
    entries.push({ name: `${hdDir}/background.png`, data: encodeCorosRgbaPng(bg.width, bg.height, bg.data) });
  }
  const unmapped = layout.modes.reduce((sum, mode) => sum + mode.unmappedBitmapReferences.length, 0);
  const layoutEnd = Math.max(...headers.map((h) => h.offset + h.length));
  const unresolved = new Set(layout.modes.flatMap((mode) => mode.elements
    .filter((e) => e.asset && e.asset.group === null && e.asset.pointer >= layoutEnd).map((e) => e.asset.pointer)));
  /* 动画槽：上游 recoverBin.ts:168 只计主屏 animation 槽；没有结构化槽时保留旧元素计数兼容。 */
  const normalAnimationSlots = layout.modes?.[0]?.animation?.slots?.length ?? 0;
  const animationLayers = normalAnimationSlots || animationLayerCount(layout);
  const extraSlots = Math.max(0, normalAnimationSlots - 1);
  const recovery = {
    partial: true,
    unmappedBitmapReferences: unmapped,
    unresolvedBitmapPointers: unresolved.size,
    animationLayers,
    extraAnimationSlots: extraSlots,
    message: recoveryMessage({ imageSets: unresolved.size, animationLayers: extraSlots ? normalAnimationSlots : 0 }),
  };
  const id = templateId && /^[1-9]\d{0,19}$/.test(templateId) ? templateId : String(layout.modes[0].id || 1);
  /* 分辨率 → 可上传固件代表码（取自 CorosDeviceRegistry，均为 current/uploadable）：
     390→W336(PACE4) 416→W332(PACE Pro) 260→W541(APEX4 46mm) 240→W331(PACE3) 280→B19(VERTIX2)。
     写入 info.json，让恢复包发布时带正确设备型号（否则高驰按未知设备拒收/1031）。 */
  const RES_FW = { 390: "W336", 416: "W332", 260: "W541", 240: "W331", 280: "B19" };
  const firmwareType = RES_FW[width] || "";
  /* 根 info.json：m_app 指向**真实设备分辨率目录**（FX-226：不再硬指 800 ——
     恢复包默认不含 800 目录，是否打加密 800 由用户在发布弹窗显式确认）。 */
  entries.push({ name: "info.json", data: Buffer.from(JSON.stringify({
    m_name: "STANDARD", m_app: directory, m_preview: "watchface_customize.png",
    m_style: { m_color: "" }, o_default_language: "en",
    o_template_id: Number(id) || 0, o_diy_version: 1, o_wf_ver: Math.max(...headers.map((h) => h.version)),
    watchFaceTemplateName: name,
    coroslinkRecovery: recovery,
  })) });
  entries.push({ name: "watchface_customize.png", data: preview });
  for (const mode of layout.modes) {
    const cfgName = mode.mode === "aod" ? "AODconfig.txt" : "config.txt";
    entries.push({ name: `${directory}/${cfgName}`, data: Buffer.from(recoveredConfig(mode, blocks, bytes, 1, layout.screen, hasCutIcon)) });
    if (hdScale !== 1) entries.push({ name: `${hdDir}/${cfgName}`, data: Buffer.from(recoveredConfig(mode, blocks, bytes, hdScale, layout.screen, hasCutIcon)) });
  }
  entries.push({ name: "recovery/source.bin", data: bytes });
  entries.push({ name: "recovery/layout.json", data: Buffer.from(JSON.stringify({ ...layout,
    sourceSha256: createHash("sha256").update(bytes).digest("hex") }, null, 2)) });
  /* FX-1731 收口：AOD 中心装饰只引用**真的落进包里的**文件。
     某些官方 BIN 的 AOD 背景不是黑底装饰图（或 00.png 没被写出），
     以前仍会写 `time_center_polygon_icon1/2=00.png`，产物就是断链。 */
  stripDanglingCenterIcons(entries);
  return { zip: writeZipDeflate(entries), recovery, layout, bitmapFrames: blocks.reduce((sum, b) => sum + b.frameCount, 0) };
}
