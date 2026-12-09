/* ============================================================
   FX-1268 · PNG 字库文件夹分类（纯函数）
   ------------------------------------------------------------
   上游 `watchfaceRasterFolder.ts` 的规则（我们只取能落地的部分）：
     · 数字：00.png…09.png（10 帧）
     · 星期：MON.png…SUN.png，或 00–06 + 目录名 week/weekday
     · 月份：JAN.png…DEC.png，或 00–11 + 目录名 month
   混合、重复、帧数不对、尺寸坏 → 明确报错，**不猜**。

   AM-PM（2 帧）与电量（12 帧）在上游走的是**专用通道**（`__ampm` / `__battery`），
   不是这套官方字库通道；这里只做分类识别，由调用方决定接不接。
   ============================================================ */

export const RASTER_WEEK = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"];
export const RASTER_MONTH = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

const baseName = (name) => String(name || "").split(/[\\/]/).pop().toLowerCase();
const stem = (name) => baseName(name).replace(/\.png$/i, "");

/** `00.png` → 0；不是数字名返回 null。 */
export function rasterIndex(name) {
  const m = /^(\d{1,2})$/.exec(stem(name));
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isInteger(n) && n >= 0 && n <= 99 ? n : null;
}

/**
 * @param {Array<{name:string,width:number,height:number}>} files 文件名（可带目录）+ 像素尺寸
 * @returns {{kind:"digits"|"week"|"month"|"ampm"|"battery"|"", frames:Array, error:string}}
 */
export function classifyRasterFrames(files) {
  const list = (Array.isArray(files) ? files : [])
    .filter((f) => f && /\.png$/i.test(String(f.name || "")))
    /* FX-1346：保留调用方的附带字段（浏览器导入的 dataUrl 就在这里）；
       以前只留 name/width/height ⇒ applyImportedBatteryFrames / AMPM 拿不到字节。 */
    .map((f) => ({ ...f, name: String(f.name), width: Number(f.width) || 0, height: Number(f.height) || 0 }));
  if (!list.length) return { kind: "", frames: [], error: "没有 PNG 文件" };
  const bad = list.find((f) => !(f.width > 0) || !(f.height > 0));
  if (bad) return { kind: "", frames: [], error: `${bad.name} 尺寸读不出来` };

  const upper = list.map((f) => stem(f.name).toUpperCase());
  const week = upper.filter((name) => RASTER_WEEK.includes(name));
  const month = upper.filter((name) => RASTER_MONTH.includes(name));
  const numeric = list.map((f) => rasterIndex(f.name)).filter((n) => n !== null);
  const lowerPath = list.map((f) => f.name.toLowerCase()).join("\n");
  const pathWeek = /(^|[\\/])weekdays?([\\/]|$)/.test(lowerPath);
  const pathMonth = /(^|[\\/])months?([\\/]|$)/.test(lowerPath);

  const duplicates = (arr) => arr.length !== new Set(arr).size;
  if (duplicates(upper) || duplicates(numeric)) {
    return { kind: "", frames: [], error: "同一帧出现了两次（文件名重复）" };
  }
  if (week.length || month.length) {
    if (week.length && month.length) return { kind: "", frames: [], error: "星期与月份帧不能混在一个文件夹里" };
    if (numeric.length) return { kind: "", frames: [], error: "数字帧与文字标签不能混在一个文件夹里" };
    if (week.length) {
      if (week.length !== 7) return { kind: "", frames: [], error: `星期字库要 7 帧，实际 ${week.length} 帧` };
      return { kind: "week", frames: sortBy(list, upper, RASTER_WEEK), error: "" };
    }
    if (month.length !== 12) return { kind: "", frames: [], error: `月份字库要 12 帧，实际 ${month.length} 帧` };
    return { kind: "month", frames: sortBy(list, upper, RASTER_MONTH), error: "" };
  }
  if (numeric.length !== list.length) {
    return { kind: "", frames: [], error: "只支持 00.png… 命名，或 MON…/JAN… 标签" };
  }
  const max = Math.max(...numeric);
  if (list.length === 10 && max === 9) return { kind: "digits", frames: sortByIndex(list), error: "" };
  if (list.length === 7 && max === 6 && pathWeek) return { kind: "week", frames: sortByIndex(list), error: "" };
  if (list.length === 12 && max === 11 && pathMonth) return { kind: "month", frames: sortByIndex(list), error: "" };
  if (list.length === 2 && max === 1) return { kind: "ampm", frames: sortByIndex(list), error: "", dedicated: true };
  if (list.length === 12 && max === 11) return { kind: "battery", frames: sortByIndex(list), error: "", dedicated: true };
  return { kind: "", frames: [], error: `帧数不对：数字要 10 帧，星期 7，月份 12；实际 ${list.length} 帧` };
}

function sortBy(list, keys, order) {
  return [...list].sort((a, b) => order.indexOf(stem(a.name).toUpperCase()) - order.indexOf(stem(b.name).toUpperCase()));
}
function sortByIndex(list) {
  return [...list].sort((a, b) => (rasterIndex(a.name) ?? 0) - (rasterIndex(b.name) ?? 0));
}
