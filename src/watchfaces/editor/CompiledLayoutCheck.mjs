/* ============================================================
   FX-2013 · 编译后布局自检（发布前自动对账）
   ------------------------------------------------------------
   站长 2026-12-06：「错位的问题为什么老是要出现？能不能写个程序自动检查表盘有没有错位？
   安装之后永远跟编辑器上的位置不一样，为什么不能完全跟 Link 对账？」

   这个模块做的不是「再画一遍」，而是：
     设计稿（800 母版） → 编译成真实 COROS 包 → **用我们自己的导入器把包里的
     config.txt 再读回来** → 对比每个组件的矩形 / 字号 / 重叠。
   ⇒ 读回来的就是**表上固件实际拿到的 rect**；和编辑器盒子不同就是安装后会错位。

   只检查固件组件（时间 / 日期 / 数字 / 心率 / 电量 / 控件槽…）：
   文字 / 图片 / 形状会被烘进 background.png，位置已经烧进像素，不在这里比。
   ============================================================ */
import { readZipEntries } from "../../backup/ZipReader.mjs";
import { importCorosPackage } from "./ImportCorosPackage.mjs";
import { metricIconSlot, textBoxAfterIcon } from "./IconSlot.mjs";
import { metricIconReservesText } from "./DesignRenderIcons.mjs";

const MASTER = 800;
const SKIP_TYPES = new Set(["text", "image", "shape", "sprite", "backgroundElement"]);
/* 只比会写文字 rect 的固件组件；状态图标 / 进度条 / 指针的盒子口径不同，
   放进来只会制造噪音，不是站长说的「字体错位」。 */
const FIRMWARE_TYPES = new Set(["time", "date", "number", "heartRate", "battery", "analog"]);

const round = (n, digits = 1) => {
  const k = 10 ** digits;
  return Math.round((Number(n) || 0) * k) / k;
};
const metricOf = (c) => String(c?.binding?.metric || c?.binding?.part || c?.binding?.kind || "");
/* 比较用的组件已经拍平成 `{type, metric, box}`；这里优先读拍平后的 metric。 */
const keyOf = (c) => `${String(c?.type || "")}:${c?.metric !== undefined ? String(c.metric) : metricOf(c)}`;

function overlapArea(a, b) {
  if (!a || !b) return 0;
  const x = Math.max(0, Math.min(Number(a.x) + Number(a.w), Number(b.x) + Number(b.w)) - Math.max(Number(a.x), Number(b.x)));
  const y = Math.max(0, Math.min(Number(a.y) + Number(a.h), Number(b.y) + Number(b.h)) - Math.max(Number(a.y), Number(b.y)));
  return x * y;
}

function unionBox(boxes) {
  const list = (boxes || []).filter((b) => b && Number.isFinite(Number(b.x)) && Number.isFinite(Number(b.y))
    && Number(b.w) > 0 && Number(b.h) > 0);
  if (!list.length) return null;
  const x = Math.min(...list.map((b) => Number(b.x)));
  const y = Math.min(...list.map((b) => Number(b.y)));
  const r = Math.max(...list.map((b) => Number(b.x) + Number(b.w)));
  const btm = Math.max(...list.map((b) => Number(b.y) + Number(b.h)));
  return { x, y, w: r - x, h: btm - y };
}

/** 设计里真正会写进 config 的固件组件（跳过烘焙类 / 隐藏层）。 */
function firmwareComponents(design) {
  return (Array.isArray(design?.components) ? design.components : [])
    .filter((c) => c && c.visible !== false && FIRMWARE_TYPES.has(String(c.type || "")))
    .filter((c) => !SKIP_TYPES.has(String(c.type || "")))
    .map((c) => ({
      raw: c,
      id: String(c.id || ""),
      type: String(c.type || ""),
      name: String(c.name || c.id || ""),
      metric: metricOf(c),
      box: c.box && Number.isFinite(Number(c.box.x)) ? {
        x: Number(c.box.x), y: Number(c.box.y), w: Number(c.box.w), h: Number(c.box.h),
      } : null,
      fontSize: Number(c.style?.fontSize) || 0,
    }))
    .filter((c) => c.box);
}

/**
 * 设计盒 → 固件真正拿到的文字盒。
 *
 * FX-2026h（站长 2026-12-08：「错位为什么老是出现」）：
 * 以前拿**设计盒**直接和编译包里的 rect 比。可勾了「显示图标」的组件，
 * 编译器写进 config 的 rect 是「图标右边那一块」（`textBoxAfterMetricIcon`，
 * 与预览/烘焙同一份 IconSlot 几何）—— 宽度天然小一个图标槽、左边天然右移。
 * 那不是错位，是同一个东西的两种盒子；旧实现每发布一次就报一片「错位」，
 * 反而把真正的位置差淹掉了。
 *
 * 所以先按**编译器的同一公式**把设计盒换算成"应该写进 config 的盒子"，再比。
 */
function expectedTextBox(component) {
  if (!component || !component.box) return null;
  const raw = component.raw || {};
  try {
    const binding = { ...(raw.binding || {}) };
    if (!metricIconReservesText({ component: raw, binding, style: raw.style || {}, metric: component.metric })) {
      return component.box;
    }
    const slot = metricIconSlot(component.box, { iconScale: raw.style?.iconScale });
    return textBoxAfterIcon(component.box, slot);
  } catch {
    return component.box;
  }
}

/**
 * 纯比较：编辑器设计 vs 从编译包读回来的设计。
 * @param {object} original 800 母版设计
 * @param {object} compiled 从编译包重新导入的 800 母版设计
 * @param {{tolerance?:number, overlapRatio?:number, master?:number}} [options]
 */
export function compareLayouts(original, compiled, { tolerance = 2, overlapRatio = 0.4, master = MASTER } = {}) {
  const a = firmwareComponents(original);
  const b = firmwareComponents(compiled);
  const shifts = [];
  const fontChanges = [];
  const missing = [];
  const usedB = new Set();

  /* 时间 hourMinute / 日期 monthDay 会被编译拆成两层：先按“组合”比并集，避免误报。 */
  /* 编辑稿是「时分合一 / 月日合一」单层时，编译包会拆成多段 —— 仍然只比并集；
     编辑稿本身就是时、分各自一层（大多数导入稿）时，就必须逐段对账。 */
  const combinedTime = a.some((c) => c.type === "time" && (!c.metric || c.metric === "hourMinute"));
  const combinedDate = a.some((c) => c.type === "date" && (!c.metric || c.metric === "monthDay" || c.metric === "date"));
  const groupOf = (c) => {
    if (c.type === "time") return combinedTime ? "time:all" : `time:${c.metric || "all"}`;
    if (c.type === "date") return combinedDate ? "date:all" : `date:${c.metric || "all"}`;
    return keyOf(c);
  };

  const groupsA = new Map();
  const groupsB = new Map();
  for (const c of a) { const k = groupOf(c); if (!groupsA.has(k)) groupsA.set(k, []); groupsA.get(k).push(c); }
  for (const c of b) { const k = groupOf(c); if (!groupsB.has(k)) groupsB.set(k, []); groupsB.get(k).push(c); }

  for (const [key, listA] of groupsA) {
    const listB = groupsB.get(key) || [];
    if (!listB.length) {
      for (const c of listA) missing.push({ id: c.id, name: c.name, key });
      continue;
    }
    /* 时间 / 日期会被编译拆成时/分/秒、月/日：固件 rect 是**每段**字的墨迹盒，
       并集天然比编辑器的整块设计盒窄。这里比中心点，比宽高只会制造假告警。 */
    const combined = key.startsWith("time:") || key.startsWith("date:");
    const boxA = combined
      ? unionBox(listA.map((c) => c.box))
      : (listA.length === 1 ? expectedTextBox(listA[0]) : unionBox(listA.map((c) => c.box)));
    const boxB = unionBox(listB.map((c) => c.box));
    for (const c of listB) usedB.add(c.id);
    if (!boxA || !boxB) continue;
    const centerOf = (box) => ({ x: Number(box.x) + Number(box.w) / 2, y: Number(box.y) + Number(box.h) / 2 });
    /* 电量：图标宽度来自 12 帧字模（自检读不到那套帧），所以左边和宽度必然随图标变；
       真正对账的是「右边贴住盒子右缘」+ 垂直方向。 */
    const iconAtLeft = listA.length === 1 && listA[0].type === "battery"
      && listA[0].raw?.binding?.showIcon !== false;
    const dx = combined ? round(centerOf(boxB).x - centerOf(boxA).x)
      : iconAtLeft ? round((Number(boxB.x) + Number(boxB.w)) - (Number(boxA.x) + Number(boxA.w)))
        : round(boxB.x - boxA.x);
    const dy = combined ? round(centerOf(boxB).y - centerOf(boxA).y) : round(boxB.y - boxA.y);
    const dw = combined || iconAtLeft ? null : round(boxB.w - boxA.w);
    const dh = combined || iconAtLeft ? null : round(boxB.h - boxA.h);
    if ([dx, dy, dw, dh].some((v) => Number.isFinite(v) && Math.abs(v) > tolerance)) {
      shifts.push({
        key, id: listA[0].id, name: listA[0].name, type: listA[0].type,
        original: boxA, compiled: boxB, dx, dy, dw, dh, centerOnly: combined || iconAtLeft,
      });
    }
    const sizeA = Math.max(...listA.map((c) => c.fontSize).filter((n) => n > 0), 0);
    const sizeB = Math.max(...listB.map((c) => c.fontSize).filter((n) => n > 0), 0);
    if (sizeA && sizeB && Math.abs(sizeA - sizeB) > 1) {
      fontChanges.push({ key, id: listA[0].id, name: listA[0].name, original: sizeA, compiled: sizeB });
    }
  }
  for (const c of b) if (!usedB.has(c.id)) missing.push({ id: c.id, name: c.name, key: keyOf(c), extra: true });

  const overlaps = [];
  for (let i = 0; i < b.length; i += 1) {
    for (let j = i + 1; j < b.length; j += 1) {
      if (b[i].type === "stateIcon" && b[j].type === "stateIcon") continue;
      const area = overlapArea(b[i].box, b[j].box);
      if (area <= 0) continue;
      const smaller = Math.min(Number(b[i].box.w) * Number(b[i].box.h), Number(b[j].box.w) * Number(b[j].box.h));
      const ratio = smaller > 0 ? area / smaller : 0;
      if (ratio > overlapRatio) {
        overlaps.push({ a: b[i].id, b: b[j].id, aName: b[i].name, bName: b[j].name, ratio: round(ratio, 2) });
      }
    }
  }
  const outOfDial = b.filter((c) => Math.max(Number(c.box.x) + Number(c.box.w), Number(c.box.y) + Number(c.box.h)) > master + 2)
    .map((c) => ({ id: c.id, name: c.name, box: c.box }));

  /* FX-2026h：字号**不算错位判据**。
     编译包里没有「字号」这个字段，导入器只能拿字模第一帧的高度反推（`ImportCorosPackage`），
     那是字模格高，不是设计的 em 字号（同一份稿实测：步数 40 → 57.4、日期 44.6 → 43.1、
     时间 149 → 100.5）⇒ 拿它判红只会制造假告警。数字保留在 `fontNotes` 里供排查。 */
  const fontNotes = fontChanges.slice();
  const ok = shifts.length === 0 && missing.length === 0
    && overlaps.length === 0 && outOfDial.length === 0;
  return {
    ok,
    master,
    checked: a.length,
    compared: b.length,
    shifts,
    fontChanges: fontNotes,
    missing,
    overlaps,
    outOfDial,
  };
}

/**
 * 从编译产物 ZIP → 重新导入 → 和原设计比较。
 * @param {{compiledBytes:Buffer|Uint8Array, authoringDesign:object, screen?:number}} input
 */
export function layoutReportForCompiled({ compiledBytes, authoringDesign, screen = 0 } = {}) {
  if (!compiledBytes || !authoringDesign) return { ok: false, error: "缺少编译产物或设计稿" };
  try {
    const entries = readZipEntries(Buffer.from(compiledBytes)).map((entry) => ({ ...entry, width: 0, height: 0 }));
    const parsed = importCorosPackage({ entries, watchfaceName: "layout-selfcheck" });
    /* FX-2026f（站长 2026-12-08）：**这里不再二次缩放**。
       `importCorosPackage` 已经把真机目录（390/416…）按 `800/源屏` 换算成 800 母版坐标，
       但 `importMeta.sourceScreen` 仍记的是源目录（390）。旧代码看到"不是 800"又乘了一次
       800/390 ⇒ 每个矩形都变成 ~2.05 倍，自检把所有正常包都报成"错位"。
       实测：390 包里 `chinese_date_month_rect={251,...}` 已是 800 坐标 515 的正确缩放，
       再乘一次就成了 1056（正是旧报告里的假位移）。 */
    const compiledAuthoring = parsed.design;
    const report = compareLayouts(authoringDesign, compiledAuthoring);
    return {
      ...report,
      screen: Number(screen) || Number(parsed.design?.importMeta?.sourceScreen) || 0,
      warnings: Array.isArray(parsed.warnings) ? parsed.warnings.slice(0, 20) : [],
    };
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 240) };
  }
}
