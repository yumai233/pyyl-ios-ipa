/* ============================================================
   R03 · 文本与数字的绘制纪律（本轮最值钱的一块知识）
   ------------------------------------------------------------
   抄的是 CorosLink-0.1.68 的三件事，每件都有原文：

   ① **整族量测**（`watchfaceStudio.ts:3386 / :3412-3415 / :3423-3424`）：
      数字要一次量 `0..9` 十个，取**全族最大**的 ascent / descent / 墨迹宽，
      基线与格高由这份「族」决定，**不由当前字符串决定**。
      不这么做，`11:11` 与 `08:08` 的数字会高低不齐（R03 验收 ②）。

   ② **字距只加透明边衬，绝不缩放字形**
      （`watchfaceGlyphLayout.ts:191-192` 原文：
       "Firmware advances rect-based numbers by PNG width.
        Tracking changes that width using transparent bearings,
        never by resizing the painted glyph."）
      ⇒ 我们的实现是「逐字手排 + 推进量 = 字宽 + 字距」，字形一个像素都不动。
      上游对非数字走 `ctx.letterSpacing`（`watchfaceStudio.ts:3468-3471`，注释自己承认
      "older runtimes ignore it safely"）—— 我们**不用它**：手排在任何引擎结果一致，
      而且和固件「按 PNG 宽度推进」是同构的（代价与差异写进 docs/R03-STATUS.md）。

   ③ **墨迹中心，不是推进中心**（`watchfaceStudio.ts:3428` 的 `(width - ink.width)/2 + ink.left`，
      加上 :3434-3437 那段原文注释：canvas 的 width 是光标推进量，不是画出来的边界）。
      ⇒ 对齐按**看得见的墨**算，否则斜体/装饰字体会被切掉一边。

   标点（`:` `.` `-`）在数字串里**保持自己的高度**、垂直居中在数字的 cap 区内
   （`watchfaceGlyphLayout.ts:166-178` 原文 + :178 的 `baseline - (capHeight + drawHeight)/2`）。

   内核纯度：本文件所有函数都**收一个 ctx**，不引用 document / window。
   在 Node 里传一个假 ctx（有 measureText）就能断言算绪，在浏览器里传真 ctx 就能验画面。
   ============================================================ */

import { createMetricsCache, metricsKey } from "./DesignRenderCache.mjs";
import { fillTextWithEffects, hasEffects } from "./DesignRenderEffects.mjs";
import { withFontFallback } from "./FontFallback.mjs";

/** 数字族：整族量测就按这十个走（上游 `watchfaceStudio.ts:3386` 的 `[..."0123456789"]`）。 */
export const DIGIT_GLYPHS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];

/**
 * 字距比例的范围。两处上游都是同一对数字：
 * `watchfaceStudio.ts:3384` `Math.max(-0.35, Math.min(0.25, letterSpacing))`
 * 与 `watchfaceGlyphLayout.ts:200` `Math.max(-0.35, Math.min(0.25, tracking))`。
 */
export const TRACKING_RANGE = { min: -0.35, max: 0.25 };

/**
 * 字距的基准。**上游两处基准不同**，必须表态：
 * `spaceWatchfaceGlyph` 用字形**高**（`:200` `naturalHeight * tracking`），
 * `renderDigitSprite` 给 `ctx.letterSpacing` 用**字号**（`:3397` `fontSize * letterSpacing`）。
 * 我们取字号那一档：预览走的是同一族字号下的手排，字号是用户直接调的量。
 * 记在 docs/R03-STATUS.md，R08 检查器的滑杆刻度要按这个来。
 */
export const TRACKING_BASE = "fontSize";

/** 上游判定精灵格子装不装得下时用的安全比（`watchfaceStudio.ts:3416` 的 `* 0.96`）。 */
export const INK_FIT_RATIO = 0.96;

/** 数字串里允许出现的标点（`watchfaceGlyphLayout.ts:168` 的 `/^[:.\-]$/`）。 */
const NUMERIC_PUNCTUATION = /^[.:\/\-]$/;

/** 权重取整到百位并夹在 100–900（上游 `watchfaceStudio.ts:3462-3466` 逐字照抄）。 */
export function normalizeFontWeight(weight) {
  const rounded = Math.round((Number(weight) || 400) / 100) * 100;
  return Math.max(100, Math.min(900, rounded));
}

/** 含非 `[a-zA-Z0-9-]` 的**单族名**要加引号；已经是一组字体栈（含逗号）则原样保留。 */
export function quoteFontFamily(fontFamily) {
  const value = String(fontFamily || "").trim();
  if (!value) return value;
  if (value.includes(",")) return value;
  return /[^a-zA-Z0-9-]/.test(value) ? `"${value}"` : value;
}

/* FX-1671（站长 2026-11-27）：「斜体只有一种角度，我很不满意 —— 必须能用滑杆调」。
   这里定义**唯一一份**倾斜角口径：预览、字模导出、背景冒号/单位共用。
   角度单位 = 度，正值 = 顶部向右倾（右斜），负值 = 左斜；0 = 正体。 */
export const ITALIC_ANGLE_RANGE = Object.freeze({ min: -45, max: 45 });

/** 把任意输入夹到 -45…45，保留 0.1°（滑杆是整数，但导入的稿可能有小数）。 */
export function normalizeItalicAngle(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(ITALIC_ANGLE_RANGE.min, Math.min(ITALIC_ANGLE_RANGE.max, Math.round(n * 10) / 10));
}

/** canvas 的 y 轴向下：`x' = x + k*y`。正值角度 ⇒ k 为负 ⇒ 字顶向右。 */
export function italicSkew(angle) {
  const deg = normalizeItalicAngle(angle);
  return deg === 0 ? 0 : -Math.tan((deg * Math.PI) / 180);
}

/** 斜切后墨迹在水平方向外扩多少（左/右各一份，单位 px）。 */
export function shearOffsets(angle, ascent, descent) {
  const k = italicSkew(angle);
  if (!k) return { left: 0, right: 0, skew: 0 };
  const a = k * -Math.max(0, Number(ascent) || 0);
  const b = k * Math.max(0, Number(descent) || 0);
  return { left: -Math.min(a, b), right: Math.max(a, b), skew: k };
}

/* FX-2003（站长 2026-12-05）：「默认添加步数 / 心率 / 控件槽，字发虚、有噪点」。
   根因：没选字体时默认族是 **浏览器所在的系统字**（`system-ui, sans-serif`）——
   每台机器字形不同，小字号（21px）导出成 PNG 后大半像素是抗锯齿灰边，
   固件把它当遮罩贴上就是一圈毛边；AOD 更是按二值渲染。
   ⇒ 默认改成**随包发布的开源字体 Archivo**（OFL，`/assets/fonts/open/archivo.woff2`，
   100–900 可变字重），任何机器栅格出来的字节都一样；
   小字号再走 `hardenSmallGlyphAlpha()` 把灰边收成硬边。 */
export const DEFAULT_FONT_FAMILY = "Archivo";

/** 从 style 抽出渲染要的字体面（缺省按 R01/R02 的 DEFAULT_TEXT_STYLE）。 */
export function faceFromStyle(style = {}) {
  /* FX-1671：显式角度优先。`fontStyle:"italic"` 是字体自带斜体（老稿）；
     一旦写了 `italicAngle`，就按仿斜切画，并把自带斜体关掉，避免叠成两倍。 */
  const italicAngle = normalizeItalicAngle(style.italicAngle);
  const fontStyle = italicAngle !== 0
    ? "normal"
    : (style.fontStyle === "italic" ? "italic" : "normal");
  const fontWeight = normalizeFontWeight(style.fontWeight);
  const requestedFamily = typeof style.fontFamily === "string" && style.fontFamily.trim() ? style.fontFamily.trim() : "";
  return {
    /* FX-1173：没有显式字体时，预览与「发布时栅格化的字模」必须用同一个默认族；
       否则预览是浏览器 sans-serif、表上是源模板字体/兜底点阵，永远对不上。
       CLINK-G29：有显式字体时追加 HelveticaNeue / Tahoma / Verdana 回退（加载失败静默）。 */
    fontFamily: requestedFamily ? withFontFallback(requestedFamily, fontWeight) : DEFAULT_FONT_FAMILY,
    fontFamilyRequested: requestedFamily || null,
    fontStyle,
    italicAngle,
    fontWeight,
    fontSize: Number.isFinite(style.fontSize) && style.fontSize > 0 ? style.fontSize : 0,
    fontId: typeof style.fontId === "string" && style.fontId ? style.fontId : null,
  };
}

/** CSS `font` 简写。`fontFamily` 为空 ⇒ 不写族名，交给浏览器默认（用户视角"没选字体"）。 */
export function fontString(face) {
  const family = face.fontFamily ? ` ${quoteFontFamily(face.fontFamily)}` : "";
  return `${face.fontStyle} ${face.fontWeight} ${face.fontSize}px${family || " sans-serif"}`;
}

/** 设字体。单独一个函数是因为**每个**测量点都必须先设字体，漏一处就量到上一次的。 */
export function setFont(ctx, face) {
  ctx.font = fontString(face);
  return face;
}

/**
 * 单字形量测：把 `TextMetrics` 归一成我们自己的字段。
 * 兜底方式照上游 `watchfaceFontSnapshots.ts:1080-1102`（缺字段就取 0 / width，不抛）。
 * @returns {{ch:string, advance:number, inkLeft:number, inkRight:number, inkWidth:number, ascent:number, descent:number, inkHeight:number}}
 */
export function measureGlyph(ctx, ch) {
  const m = ctx.measureText(ch);
  const advance = numberOr(m.width, 0);
  const inkLeft = numberOr(m.actualBoundingBoxLeft, 0);
  const inkRight = numberOr(m.actualBoundingBoxRight, advance);
  const ascent = numberOr(m.actualBoundingBoxAscent, 0);
  const descent = numberOr(m.actualBoundingBoxDescent, 0);
  return {
    ch,
    advance,
    inkLeft,
    inkRight,
    inkWidth: Math.max(0, inkLeft + inkRight),
    ascent,
    descent,
    inkHeight: Math.max(0, ascent + descent),
  };
}

const numberOr = (v, fallback) => (Number.isFinite(v) ? v : fallback);

/**
 * **整族量测**：把 `0..9` 十个字形各量一遍，返回全族最大值。
 * 出处：`watchfaceStudio.ts:3386`（族 = 十个数字）+ `:3414-3415`（宽与高各取全族最大）
 * + `:3423-3424`（ascent / descent 各取全族最大）。
 *
 * 结果按 `(family,weight,style,size)` 进缓存 —— R03 §2.7 要求「不要每次重画」。
 *
 * @param ctx 任何有 measureText/font 的对象
 * @param {ReturnType<faceFromStyle>} face
 * @param {{cache?:ReturnType<typeof createMetricsCache>}} [options]
 */
export function measureDigitFamily(ctx, face, { cache = designMetricsCache } = {}) {
  const key = metricsKey(face);
  const held = cache.get(key);
  if (held) return held;
  setFont(ctx, face);
  const glyphs = {};
  let ascentMax = 0, descentMax = 0, inkWidthMax = 0, advanceMax = 0;
  for (const ch of DIGIT_GLYPHS) {
    const g = measureGlyph(ctx, ch);
    glyphs[ch] = g;
    ascentMax = Math.max(ascentMax, g.ascent);
    descentMax = Math.max(descentMax, g.descent);
    inkWidthMax = Math.max(inkWidthMax, g.inkWidth);
    advanceMax = Math.max(advanceMax, g.advance);
  }
  const family = {
    key,
    face: { ...face },
    glyphs,
    ascentMax,
    descentMax,
    capHeight: ascentMax,          // 我们的 cap 高 = 全族最大 ascent（上游 :160 的 capHeight 同义）
    cellHeight: ascentMax + descentMax,
    inkWidthMax,
    advanceMax,
  };
  return cache.set(key, family);
}

/** 全局默认的量测缓存（一个实例；R16 要调容量就调这里，别再开第二个）。 */
export const designMetricsCache = createMetricsCache();

/**
 * 「这串文本算不算数字串」⇒ 决定它要不要走整族基线。
 * 规则：全部字符都是数字，或数字夹上面那几个标点（`12:34`、`-5`、`1.2`）。
 * 字母（`MON`、`JAN`、`72 bpm`）都不算 —— 它们各自量各自的。
 */
export function isNumericText(text) {
  const chars = Array.from(String(text ?? ""));
  if (!chars.length) return false;
  return chars.every((ch) => DIGIT_GLYPHS.includes(ch) || NUMERIC_PUNCTUATION.test(ch));
}

/** 夹字距比例到上游承认的范围，返回 `{value, clamped}` 好让调用方报警。 */
export function clampTracking(value) {
  const raw = Number.isFinite(value) ? value : 0;
  const value2 = Math.max(TRACKING_RANGE.min, Math.min(TRACKING_RANGE.max, raw));
  return { value: value2, clamped: value2 !== raw };
}

/**
 * 逐字排版。**这就是验收 ②③ 的实现处**：
 *  - `baseline` 只由（盒 + 族量测）决定，与字符串内容无关 ⇒ 改 `11:11`→`08:08` 基线不动；
 *  - 每个字形的推进量 = `advance + trackingPx`，字形本身不缩放 ⇒ 改字距只变间距。
 *
 * @param ctx 有 measureText/font 的对象
 * @param {string} text
 * @param {{face:ReturnType<faceFromStyle>, tracking?:number, align?:string, box:{x:number,y:number,w:number,h:number}, cache?:any, warnings?:string[]}} options
 * @returns {{glyphs:Array, baseline:number, ink:{x:number,y:number,w:number,h:number}, advance:number, trackingPx:number}}
 */
export const TEXT_ALIGNS = ["left", "center", "right"];

export function layoutText(ctx, text, { face, tracking = 0, align = "center", box, cache = designMetricsCache, warnings = null } = {}) {
  const set = Array.from(String(text ?? ""));
  if (warnings && !TEXT_ALIGNS.includes(align)) {
    warnings.push(`TEXT_ALIGN_UNKNOWN: align="${align}" 不认识，按 center 处理（FORMAT 只承认 ${TEXT_ALIGNS.join("/")}）`);
  }
  if (!set.length) {
    // 空串必须有穷尽的返回值：下面用 Math.min(...glyphs) 求墨界，空数组会算出 Infinity。
    return { glyphs: [], baseline: box.y + box.h / 2, numeric: false, capHeight: 0, ascentRef: 0, descentRef: 0, trackingPx: 0, advance: 0, ink: { x: box.x, y: box.y, w: 0, h: 0 } };
  }
  const numeric = isNumericText(set.join(""));
  const family = numeric ? measureDigitFamily(ctx, face, { cache }) : null;
  setFont(ctx, face);

  const track = clampTracking(tracking);
  if (track.clamped && warnings) {
    warnings.push(`TRACKING_CLAMPED: letterSpacing ${tracking} 超出 ${TRACKING_RANGE.min}…${TRACKING_RANGE.max}，按边界取（上游同规则 watchfaceStudio.ts:3384）`);
  }
  const trackingPx = face.fontSize * track.value;

  // 垂直：基线 = 盒内居中后的 (ascentMax + descentMax) 格子的下沿。族为空（非数字串）就用本串最大。
  const probes = set.map((ch) => measureGlyph(ctx, ch));
  const ascentRef = family ? family.ascentMax : Math.max(0, ...probes.map((g) => g.ascent));
  const descentRef = family ? family.descentMax : Math.max(0, ...probes.map((g) => g.descent));
  const baselineLocal = (box.h - ascentRef - descentRef) / 2 + ascentRef;   // 上游 :3429-3430
  const baseline = box.y + baselineLocal;

  // 水平：先按推进量排出来，再整体平移到「墨迹」对齐。
  let pen = 0;
  const glyphs = set.map((ch, i) => {
    const g = probes[i];
    const isDigit = family && DIGIT_GLYPHS.includes(ch);
    // 标点在同一条数字串里：自己的高度、居中在 cap 区内（上游 :166-178）。
    let glyphBaseline = baseline;
    if (family && !isDigit) {
      glyphBaseline = baseline - (family.capHeight - g.inkHeight) / 2 - g.descent;
    }
    const placed = {
      ch,
      pen,
      baseline: glyphBaseline,
      ascent: g.ascent,
      descent: g.descent,
      advance: g.advance,
      inkLeft: g.inkLeft,
      inkRight: g.inkRight,
      digit: Boolean(isDigit),
    };
    pen += g.advance + trackingPx;
    return placed;
  });
  const advanceTotal = Math.max(0, pen - (set.length ? trackingPx : 0));   // 最后一字后面不加边衬

  const inkLeftEdgePlain = glyphs.length ? glyphs[0].pen - glyphs[0].inkLeft : 0;
  const lastGlyph = glyphs[glyphs.length - 1];
  const inkRightEdgePlain = lastGlyph ? lastGlyph.pen + lastGlyph.inkRight : inkLeftEdgePlain;
  /* FX-1671：斜切会把字顶往右推（正角度），墨迹左右都要重新算，
     否则居中对齐会按「正体」的框算 —— 一倾斜，整串数字看起来就偏了。 */
  let inkLeftEdge = inkLeftEdgePlain;
  let inkRightEdge = inkRightEdgePlain;
  const skew = italicSkew(face.italicAngle);
  if (skew) {
    inkLeftEdge = Infinity;
    inkRightEdge = -Infinity;
    for (const g of glyphs) {
      const shear = shearOffsets(face.italicAngle, g.ascent, g.descent);
      inkLeftEdge = Math.min(inkLeftEdge, g.pen - g.inkLeft - shear.left);
      inkRightEdge = Math.max(inkRightEdge, g.pen + g.inkRight + shear.right);
    }
  }
  const inkWidth = Math.max(0, inkRightEdge - inkLeftEdge);

  // 墨迹对齐（③）：left / center / right 都按**看得见的墨**贴，不按推进量。
  let shift = 0;
  if (align === "left") shift = box.x - inkLeftEdge;
  else if (align === "right") shift = box.x + box.w - inkRightEdge;
  else shift = box.x + (box.w - inkWidth) / 2 - inkLeftEdge;
  for (const g of glyphs) g.pen += shift;

  const inkTop = Math.min(...glyphs.map((g) => g.baseline - g.ascent));
  const inkBottom = Math.max(...glyphs.map((g) => g.baseline + g.descent));

  return {
    glyphs,
    baseline,
    numeric: Boolean(numeric),
    capHeight: family ? family.capHeight : ascentRef,
    ascentRef,
    descentRef,
    trackingPx,
    advance: advanceTotal,
    italicAngle: normalizeItalicAngle(face.italicAngle),
    ink: { x: inkLeftEdge + shift, y: inkTop, w: inkWidth, h: Math.max(0, inkBottom - inkTop) },
  };
}

const HEX6_RE = /^#[0-9a-f]{6}$/i;

/**
 * FX-1719：把 `style.gradient`（{from,to,angle}）变成一段横跨整段文字墨迹的线性渐变。
 * 只用于烘焙文字；FX-1938 起可以和描边 / 阴影 / 发光同时生效（渐变作为填充色）。
 * @returns {CanvasGradient|null}
 */
export function linearGradientFill(ctx, ink, gradient) {
  if (!gradient || typeof gradient !== "object" || gradient.enabled === false) return null;
  if (!ink || !(Number(ink.w) > 0) || !(Number(ink.h) > 0)) return null;
  if (typeof ctx?.createLinearGradient !== "function") return null;
  const from = HEX6_RE.test(String(gradient.from || "")) ? String(gradient.from) : "#FFFFFF";
  const to = HEX6_RE.test(String(gradient.to || "")) ? String(gradient.to) : "#000000";
  const angle = (Number(gradient.angle) || 0) * Math.PI / 180;
  const cx = Number(ink.x) + Number(ink.w) / 2;
  const cy = Number(ink.y) + Number(ink.h) / 2;
  const len = Math.max(1, (Math.abs(Math.cos(angle)) * Number(ink.w) + Math.abs(Math.sin(angle)) * Number(ink.h)) / 2);
  const dx = Math.cos(angle) * len;
  const dy = Math.sin(angle) * len;
  const fill = ctx.createLinearGradient(cx - dx, cy - dy, cx + dx, cy + dy);
  fill.addColorStop(0, from);
  fill.addColorStop(1, to);
  return fill;
}

/**
 * 把排好的字**画**出来。逐字 `fillText` —— 与固件「每字一张 PNG、按宽度推进」同构。
 * FX-1671：`italicAngle` 用仿斜切（围绕每个字的基线原点），预览与导出的 PNG 帧
 * 走同一份算法；效果层（描边/阴影/发光）也跟着变换一起画。
 * @returns 传入的 layout（方便调用方拿 ink 当绘制矩形）
 */
export function drawLayout(ctx, layout, color, effects = null, scale = 1) {
  const angle = effects && Number.isFinite(Number(effects.italicAngle))
    ? effects.italicAngle
    : layout?.italicAngle;
  const skew = italicSkew(angle);
  /* FX-1719（站长 2026-11-30）：「颜色可以自己改，甚至改渐变色」——
     文字渐变只在**烘焙文字**（type=text）上生效：整段文字烤进一张图，预览与随包背景逐像素一致。
     固件字模（时间/数字）是每字一张 PNG、由固件按顺序贴，无法跨字渐变 ⇒ 那边不提供（面板会写明）。
     FX-1938：渐变与描边/阴影/发光可以同时用 —— 把渐变直接交给 fillTextWithEffects 当填充色。 */
  const gradientFill = linearGradientFill(ctx, layout?.ink, effects?.gradient);
  if (hasEffects(effects)) {
    /* FX-1270：渐变描边要横跨整段文字，不是每个字各自一段。 */
    const box = layout.ink || null;
    const paint = gradientFill || color;
    for (const g of layout.glyphs) {
      if (!skew) {
        fillTextWithEffects(ctx, g.ch, g.pen, g.baseline, { color: paint, style: effects, scale, paintBox: box });
        continue;
      }
      ctx.save();
      ctx.translate(g.pen, g.baseline);
      ctx.transform(1, 0, skew, 1, 0, 0);
      const localBox = box ? { ...box, x: box.x - g.pen, y: box.y - g.baseline } : null;
      fillTextWithEffects(ctx, g.ch, 0, 0, { color: paint, style: effects, scale, paintBox: localBox });
      ctx.restore();
    }
    return layout;
  }
  if (!skew) {
    ctx.fillStyle = gradientFill || color;
    for (const g of layout.glyphs) ctx.fillText(g.ch, g.pen, g.baseline);
    return layout;
  }
  ctx.fillStyle = gradientFill || color;
  for (const g of layout.glyphs) {
    ctx.save();
    ctx.translate(g.pen, g.baseline);
    ctx.transform(1, 0, skew, 1, 0, 0);
    ctx.fillText(g.ch, 0, 0);
    ctx.restore();
  }
  return layout;
}
