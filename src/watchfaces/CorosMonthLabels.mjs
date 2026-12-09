/* ============================================================
   FX-307 / FX-324：CorosLink 月份标签与日期版式（**逐字移植**）
   ------------------------------------------------------------
   来源：CorosLink 0.1.51 `electron/watchfaceDeviceLayout.ts`（MIT，Copyright (c) 2026 AtoZ）。
   本地留档：study/coroslink-src/CorosLink-0.1.51/electron/watchfaceDeviceLayout.ts
   移植原则：算法、正则、判定顺序与上游**一致**，只做 ESM/JS 语法与本地注释适配；
   不新增上游没有的判断（避免「看起来更聪明但行为不同」）。

   上游注释原文（0.1.51）翻译：
     固件把 12 帧的月份表**当成一整条标签**绘制，条件是它的 rect 是一个点
     （x0==x1 且 y0==y1）并且落在标签左上角 —— 官方表盘就是这么存的。
     只要 rect 是个盒子，固件就会**用数字拼月份**（十月 = 第 1 帧 + 第 0 帧），
     于是出现「10 月显示成 JAN DEC 两个叠在一起」这个 0.1.51 修掉的 bug。
     Studio 编辑时用的是盒子，所以**导出时把盒子压成点**，并把原盒子记在注释里，
     重新打开时再还原回盒子。

   我们为什么需要它：编辑器（FX-236 系列）用盒子编辑 `*_date_month_rect`，
   而发布链以前**从不压点** → 我们发出去的 12 帧月份表盘在手表上会拼成数字/叠字。
   ============================================================ */
import { readZipEntries, writeZipDeflate } from "../backup/ZipReader.mjs";

/** 与上游一致：条目形状 { name, data }。 */

/* ---------------- 1）legacy PACE 3 月/日盒子互换（只用于撤销我们自己的历史导出） ---------------- */
const MARKER_LINE = /^(?:\uFEFF)?\/\/ CorosLink device layout: pace-3-date-rects-v1\r?\n/;
const DATE_RECT = /^([\t ]*\[english_date_(month|day)_rect\][\t ]*=)([^\r\n]*)/gm;
const RECT_VALUE = /^\s*\{\s*-?\d+\s*,\s*-?\d+\s*,\s*-?\d+\s*,\s*-?\d+(?:,[^{}\r\n]+)?\}\s*$/;

function exchangeDateRects(text) {
  const matches = [...text.matchAll(DATE_RECT)];
  const months = matches.filter((match) => match[2] === "month");
  const days = matches.filter((match) => match[2] === "day");
  /* 不凭空造缺失的日期字段，也不去启用一个空白/关闭的字段（上游同注释） */
  if (months.length !== 1 || days.length !== 1 ||
      !RECT_VALUE.test(months[0][3]) || !RECT_VALUE.test(days[0][3])) return text;
  return text.replace(DATE_RECT, (_line, prefix, part) =>
    prefix + (part === "month" ? days[0][3] : months[0][3]));
}

/* ---------------- 2）月份标签：盒子 ⇄ 点 ---------------- */
const MONTH_LABEL_MARKER = /^(\uFEFF?)\/\/ CorosLink month labels: ([^\r\n]*)\r?\n/;
const MONTH_RECT = /^([\t ]*\[([a-z_]+)_date_month_rect\][\t ]*=)([^\r\n]*)/gm;
const MONTH_FONT = /^[\t ]*\[([a-z_]+)_date_month_font\][\t ]*=([^\r\n]*)/gm;
const RECT_PARTS = /^\s*\{\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*((?:,[^{}\r\n]+)?)\}\s*$/;

/** 预览 / 编辑 / 转换我们自己的导出时，还原成编辑坐标（上游 restoreWatchfaceDateLayout）。 */
export function restoreWatchfaceDateLayout(text) {
  text = restoreCorosMonthLabelRects(text);
  if (!MARKER_LINE.test(text)) return text;
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const canonical = text.replace(MARKER_LINE, "");
  return bom + exchangeDateRects(canonical);
}

/**
 * 把导出时压成点的月份 rect 还原回 Studio 编辑的盒子。
 * 上游签名只有 (text)；这里多收两个参数与 finalize 对称（还原只依赖注释里的盒子，
 * 不重新数帧 —— 保持与上游完全一致的行为）。
 */
export function restoreCorosMonthLabelRects(text /* , entries, directory */) {
  const marker = text.match(MONTH_LABEL_MARKER);
  if (!marker) return text;
  /* 条目格式 `language=box@x,y`：box 是编辑器里的盒子，x,y 是导出时的点 */
  const boxes = new Map(marker[2].split(";")
    .map((pair) => pair.match(/^([a-z_]+)=(\{[^{}]*\})@(-?\d+),(-?\d+)$/))
    .filter((match) => match && RECT_PARTS.test(match[2]))
    .map((match) => [match[1], { box: match[2], x: match[3], y: match[4] }]));
  return text.replace(MONTH_LABEL_MARKER, "$1").replace(MONTH_RECT, (line, prefix, language, value) => {
    const point = value.match(RECT_PARTS);
    const saved = boxes.get(language);
    /* 只撤销我们自己的压缩；手改过的 rect 原样保留（上游同注释） */
    return saved && point && point[1] === saved.x && point[3] === saved.x &&
      point[2] === saved.y && point[4] === saved.y ? prefix + saved.box : line;
  });
}

/** 取某分辨率目录下某个素材文件夹里的 PNG（按名数值排序），与上游 pngFrames 一致。 */
function pngFrames(entries, directory, folder) {
  const relative = String(folder || "").trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  if (!relative) return [];
  const prefix = `${directory}/${relative}/`.toLowerCase();
  return entries.filter((entry) => {
    const name = String(entry.name).toLowerCase();
    return name.startsWith(prefix) && name.endsWith(".png") && !name.slice(prefix.length).includes("/");
  }).sort((left, right) => left.name.localeCompare(right.name, "en", { numeric: true }));
}

function collapseMonthLabelRects(text, entries, directory) {
  const fonts = new Map([...text.matchAll(MONTH_FONT)].map((match) => [match[1], match[2].trim()]));
  const boxes = [];
  const collapsed = text.replace(MONTH_RECT, (line, prefix, language, value) => {
    const rect = value.match(RECT_PARTS);
    const frames = pngFrames(entries, directory, fonts.get(language) || "");
    const first = frames[0] && frames[0].data;
    if (!rect || frames.length !== 12 || !first || first.length < 24 ||
        first.subarray(12, 16).toString("ascii") !== "IHDR") return line;
    const [x0, y0, x1, y1] = rect.slice(1, 5).map(Number);
    const width = first.readUInt32BE(16), height = first.readUInt32BE(20);
    /* 两个字符宽的盒子是数字月份（切换格式后残留的 12 帧文件夹）→ 保持盒子（上游同注释） */
    if (x1 <= x0 || y1 <= y0 || x1 - x0 >= 2 * width) return line;
    /* 标签留在编辑器画它的位置：盒子居中 */
    const x = Math.max(0, Math.round((x0 + x1 - width) / 2));
    const y = Math.max(0, Math.round((y0 + y1 - height) / 2));
    boxes.push(`${language}=${value.trim()}@${x},${y}`);
    return `${prefix}{${x},${y},${x},${y}${rect[5]}}`;
  });
  if (!boxes.length) return text;
  const bom = collapsed.startsWith("\uFEFF") ? "\uFEFF" : "";
  const newline = collapsed.includes("\r\n") ? "\r\n" : "\n";
  return `${bom}// CorosLink month labels: ${boxes.join(";")}${newline}${collapsed.slice(bom.length)}`;
}

/**
 * 上游 finalizeWatchfaceDeviceLayout(entries)：对每个分辨率目录的
 * `config.txt` / `AODconfig.txt` 先撤销历史互换，再做月份压点。
 * 未变化的条目**返回原对象**（上游同语义，便于调用方判等）。
 */
export function finalizeWatchfaceDeviceLayout(entries) {
  return entries.map((entry) => {
    const match = entry.name.match(/^(watchface_\d+x\d+)\/(?:AOD)?config\.txt$/i);
    if (!match) return entry;
    const original = entry.data.toString("utf8");
    const text = collapseMonthLabelRects(restoreWatchfaceDateLayout(original), entries, match[1]);
    return text === original ? entry : { ...entry, data: Buffer.from(text, "utf8") };
  });
}

/** 与 finalizeWatchfaceDeviceLayout 同一实现，名字对齐专项测试（FX-307）。 */
export const finalizeCorosMonthLabelRects = finalizeWatchfaceDeviceLayout;

/**
 * 归档字节版收口：发布链（preparePublishBytes）唯一的调用点。
 * 读条目 → 收口 → 只在真有变化时重打包（deflate，与 FX-104 的包结构要求一致）。
 */
export function finalizeWatchfaceDeviceLayoutBytes(bytes) {
  let entries;
  try { entries = readZipEntries(bytes); } catch { return Buffer.from(bytes); }
  const list = entries.map(({ name, data }) => ({ name, data: Buffer.from(data) }));
  const finalized = finalizeWatchfaceDeviceLayout(list);
  if (finalized.every((entry, i) => entry === list[i])) return Buffer.from(bytes);
  return writeZipDeflate(finalized.map(({ name, data }) => ({ name, data })));
}

/** 编辑侧读取 config 文本时的还原（供 /api/editor/open 等调用点使用）。 */
export function restoreWatchfaceDateLayoutText(text) {
  return restoreWatchfaceDateLayout(String(text || ""));
}
