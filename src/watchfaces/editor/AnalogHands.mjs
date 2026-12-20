/* ============================================================
   FX-324b：默认模拟表针绘制 —— 1:1 移植 CorosLink watchfaceAnalogHands.ts
   ------------------------------------------------------------
   原文件：CorosLink-0.1.51/src/watchfaces/watchfaceAnalogHands.ts（MIT，Copyright (c) 2026 AtoZ）
   与 CorosMonthLabels.mjs 同一移植约定：算法与常量原样保留，只把 TypeScript 类型去掉。

   为什么必须是这一套比例：固件把每根指针都**绕图片几何中心**旋转，
   所以 PNG 必须关于中心对称（针尖长度 length + 反向配重 tail），
   并且轮廓用 tip 宽度描边（lineWidth = tip、lineJoin = round）——
   两端因此是圆的，多边形本身要各内缩 inset = tip/2，针尖才真的是一个点。
   旧实现直接在方块上画三角 + 铺一层半透明底，装到表上就是一块深色矩形。
   ============================================================ */

/** Studio 能生成的默认指针素材，键 = config 项名。 */
export const WATCHFACE_DEFAULT_ANALOG_KEYS = [
  "time_hour_icon",
  "time_minute_icon",
  "time_second_icon",
  "time_center_polygon_icon2",
];

/** AOD 常亮每分钟才刷新一次：给它时/分针和中心盖片，不给一根停在原地的秒针。 */
export const WATCHFACE_AOD_ANALOG_KEYS = [
  "time_hour_icon",
  "time_minute_icon",
  "time_center_polygon_icon2",
];

export const HAND_SHAPES = {
  time_hour_icon: { length: 0.25, tail: 0.045, base: 0.042, tip: 0.03 },
  time_minute_icon: { length: 0.39, tail: 0.045, base: 0.032, tip: 0.02 },
  time_second_icon: { length: 0.43, tail: 0.11, base: 0.009, tip: 0.009 },
};

/** 上游的默认设计色：数字白、强调色薄荷绿（CorosLink makeDefaultDesign）。 */
export const DEFAULT_HAND_COLOR = "#ffffff";
export const DEFAULT_HAND_ACCENT = "#51e0b5";

/* ============================================================
   CLINK-G24：表冠方向（Dial direction）
   ------------------------------------------------------------
   证据（docs/LINK-KEY-EVIDENCE.md §3）：
     · `dial_direction` / `dial direction` 在 0.1.80 里 **0 命中**；
     · `crown` 只出现在 `electron/corosWatchSettings.ts:17`（手表设置，不是表盘）；
     · `fields.mjs` / `corosBinLayout.ts` 没有 dial/crown 的 PositionedField；
     · REF:368 只有 `Dial direction` 这个 UI 短键，无值域、无键名。
   ⇒ 没有键：**BLOCKED**，不新增假配置、不做方向切换 UI。
   ============================================================ */
export const DIAL_DIRECTION = Object.freeze({
  status: "BLOCKED",
  options: Object.freeze(["clockwise", "counterclockwise"]),
  missingKeys: Object.freeze([
    "dial_direction（或等价的表冠 / 刻度方向键）及其取值（顺 / 逆时针）",
  ]),
  reason: "G02 §3：0.1.80 里 dial_direction / dial direction 0 命中；crown 只出现在手表设置；固件字段表没有 dial/crown 项。没有键就不写配置、不做方向切换。",
});

/**
 * 纯几何部分：给出每根针的画布尺寸与轮廓点（坐标与 renderHand 完全一致）。
 * 单独导出是为了能在没有 DOM 的环境里回归验证比例（Node 测试）。
 */
export function analogHandGeometry(faceWidth, shape) {
  const length = shape.length * faceWidth;
  const tail = shape.tail * faceWidth;
  const base = Math.max(2, shape.base * faceWidth);
  const tip = Math.max(2, shape.tip * faceWidth);
  const padding = 2;
  const width = Math.ceil(base + padding * 2);
  const height = Math.ceil(Math.max(length, tail) + padding) * 2;
  const cx = width / 2;
  const cy = height / 2;
  const inset = tip / 2;
  return {
    width,
    height,
    length,
    tail,
    base,
    tip,
    inset,
    points: [
      [cx - (base - tip) / 2, cy + tail - inset],
      [cx, cy - length + inset],
      [cx + (base - tip) / 2, cy + tail - inset],
    ],
  };
}

/** 中心盖片的纯几何（半径 = max(3, 2.8% 表盘宽)，内圈强调色 45%）。 */
export function analogCapGeometry(faceWidth) {
  const radius = Math.max(3, 0.028 * faceWidth);
  const size = Math.ceil(radius * 2 + 4);
  return { radius, size, inner: radius * 0.45 };
}

function artworkCanvas(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("当前窗口无法绘制模拟表针。");
  return { canvas, context };
}

/**
 * 指向 12 点的锥形 baton 指针。图片关于枢轴对称 —— 因为固件绕图片中心旋转每根针。
 */
function renderHand(faceWidth, shape, color) {
  const g = analogHandGeometry(faceWidth, shape);
  const { canvas, context } = artworkCanvas(g.width, g.height);
  const [a, b, c] = g.points;
  context.beginPath();
  context.moveTo(a[0], a[1]);
  context.lineTo(b[0], b[1]);
  context.lineTo(c[0], c[1]);
  context.closePath();
  context.fillStyle = color;
  context.strokeStyle = color;
  context.lineJoin = "round";
  context.lineWidth = g.tip;
  context.fill();
  context.stroke();
  return { dataUrl: canvas.toDataURL("image/png"), width: g.width, height: g.height };
}

/** 固定盖片：遮住两根针交汇的地方。 */
function renderCap(faceWidth, color, accent) {
  const { radius, size, inner } = analogCapGeometry(faceWidth);
  const { canvas, context } = artworkCanvas(size, size);
  const center = size / 2;
  context.fillStyle = color;
  context.beginPath();
  context.arc(center, center, radius, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = accent;
  context.beginPath();
  context.arc(center, center, inner, 0, Math.PI * 2);
  context.fill();
  return { dataUrl: canvas.toDataURL("image/png"), width: size, height: size };
}

/**
 * 按模板主分辨率画出的默认指针素材；导出时其余分辨率树由打包侧等比重画。
 */
export function renderDefaultAnalogHands(faceWidth, handColor = DEFAULT_HAND_COLOR, accentColor = DEFAULT_HAND_ACCENT) {
  return {
    time_hour_icon: renderHand(faceWidth, HAND_SHAPES.time_hour_icon, handColor),
    time_minute_icon: renderHand(faceWidth, HAND_SHAPES.time_minute_icon, handColor),
    time_second_icon: renderHand(faceWidth, HAND_SHAPES.time_second_icon, accentColor),
    time_center_polygon_icon2: renderCap(faceWidth, handColor, accentColor),
  };
}

/* ============================================================
   FX-1299：手部文件的**唯一命名与来源计划**（编译与发布共用，名字不会各算一套）
   ------------------------------------------------------------
   三种来源，按优先级：
     ① 用户从本机官方素材库挑的（`style.hands` / `style.aodHands`，存的是资产 id 引用）；
     ② 没有挑 → 用默认 baton（浏览器按目标分辨率现画）；
     ③ 中心盖片：`style.showCenter !== false` 才写（关掉就不发这个键、也不发这张图）。
   AOD 单独手部：只有时/分针（上游契约：息屏每分钟才刷一次，不给秒针）。
   ⚠ 文件名规则与 `DesignCorosCompile.addAnalog` / 服务端 `hands/*.png` 白名单必须一致。
   ============================================================ */
export function analogHandPlan(component, mode = "normal") {
  const safeId = String(component?.id || "analog").replace(/[^A-Za-z0-9_-]/g, "");
  const style = component?.style && typeof component.style === "object" ? component.style : {};
  const binding = component?.binding && typeof component.binding === "object" ? component.binding : {};
  const isAod = mode === "aod";
  const official = style.hands && typeof style.hands === "object" ? style.hands : null;
  const aodOfficial = style.aodHands && typeof style.aodHands === "object" ? style.aodHands : null;
  const showHour = binding.showHour !== false;
  const showMinute = binding.showMinute !== false;
  const showSecond = !isAod && binding.showSecond !== false;
  const showCenter = style.showCenter !== false;
  const handOf = (role) => {
    /* 只有**这一根**真的挑了 AOD 专用手部时才换文件名（否则沿用亮屏那份，免得同一张图存两遍）。 */
    const aodSource = isAod && aodOfficial && aodOfficial[role] ? aodOfficial[role] : null;
    const source = aodSource || (official && official[role]) || null;
    const file = `hands/${safeId}-${role}${aodSource ? "-aod" : ""}.png`;
    return { role, file, source, fallback: !source };
  };
  const center1Source = !isAod && official && official.center1 ? official.center1 : null;
  const capSource = (official && official.cap) || null;
  return {
    id: safeId,
    mode: isAod ? "aod" : "normal",
    showSecond,
    showCenter,
    hour: showHour ? handOf("hour") : null,
    minute: showMinute ? handOf("minute") : null,
    second: showSecond ? handOf("second") : null,
    /* V2-12：固件叠放顺序 hour → minute → center1 → second → center2。
       center1 只在源稿真的带原图时保留，绝不生成占位图；亮屏处理，息屏 icon1 另有前景语义。 */
    center1: center1Source && showCenter
      ? { role: "center1", file: `hands/${safeId}-center1.png`, source: center1Source, fallback: false }
      : null,
    /* 中心盖片：源稿有 center1 但没有 center2 时不再凭空补默认圆盖；两者都没有才用默认盖片。 */
    cap: showCenter && !(center1Source && !capSource)
      ? { role: "cap", file: `hands/${safeId}-cap.png`, source: (official && official.cap) || null, fallback: !capSource }
      : null,
  };
}

/** dataURL -> 纯 base64（我们的 replacements 表存 base64 PNG）。 */
export function artworkBase64(artwork) {
  const url = String(artwork?.dataUrl || "");
  const comma = url.indexOf(",");
  return comma >= 0 ? url.slice(comma + 1) : "";
}
