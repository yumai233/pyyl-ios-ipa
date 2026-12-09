/* ============================================================
   FX-1520o：透传图层的**画布还原**（只画，不改包）
   ------------------------------------------------------------
   站长 2026-11-24：「继续完成剩余任务」后的真实缺口：
   导入时没建模的键会**原样进包**（FX-1520l），所以手表上是正确的；
   但编辑器画布不画它们 ⇒「编辑器里看到的」和「表上出来的」不是同一张脸。

   本模块只回答一件事：**这些透传键里，哪些能在画布上按原位置原尺寸画出来？**
   判据全部来自官方字段表（`electron/watchfaceCompiler/fields.ts`）：
     · 单图图标键 = `<stem>_icon`（类型 `icon`），它的位置键是 `<stem>_icon_pos`（类型 `pos`）；
     · 没有 `_pos` 的图标键（冒号 / 负号 / 度号 / 百分号 …）位置由固件决定 ⇒ **不画、不猜**；
     · 目录型图标键是 `<stem>_icon_dir`（类型 `frames`），画哪一帧要状态采样 ⇒ 不画；
     · `am_icon` / `pm_icon` 共用 `am_pm_icon_pos`（fields.ts `time.am` / `time.pm`）⇒
       按预览时刻只画其中一张（上午画 AM、下午画 PM），绝不两张叠在一起。

   ⚠ 边界：只输出「图纸」（数据），不碰 DOM / canvas / IndexedDB；
     真正取图与绘制在 `face-editor.js` 的 `drawPassthroughIconPreview()` 里。
   ============================================================ */

/* FX-1609：控件槽是**一组互斥的槽位**（手表同一时刻只显示一个），前缀↔指标的唯一映射在这里。 */
import { DESIGN_CONTROL_METRICS } from "./DesignComponentDefaults.mjs";

const toPath = (value) => String(value || "").replace(/\\/g, "/").replace(/^\.?\//, "").trim();

/** 不参与画布的键（背景/缩略图/自定义件都不是“叠加图标”）。 */
export const PASSTHROUGH_ICON_EXCLUDE = Object.freeze([
  "background_icon", "watchface_thmb_icon", "watchface_customize",
  /* FX-1520p：图表“无数据遮罩”是一整屏掩膜，画上去就把整页盖住 ⇒ 只画底图，不画遮罩。 */
  "chart_bar_nodata_mask", "chart_bar_mask",
]);

/* FX-1617（S03，真实包取证）：转换工具用「键名里插 `禁止显示`」表示**该层隐藏**
   （FX-1395 官方素材库 / FX-1520y 导入侧同一约定）。实测站长包：阿迪达斯、大迫杰的
   AODconfig 里控件槽整族都写成 `[control_禁止显示step_icon]=…` —— 它们在表上是隐藏槽位。
   以前这里只按 `_icon` + `_pos` 认键 ⇒ 息屏画布把 7 张隐藏图标全画到 (0,0)，叠成一坨，
   而真机上根本不会出现。判据只认「键名里带禁止显示」，不按包名/指标名特判。 */
export const HIDDEN_SLOT_KEY_RE = /禁止显示|no_?show|forbidden/i;

/** 隐藏槽位变体（`control_禁止显示step_icon`）不是可画图标。 */
export function isHiddenSlotKey(key) {
  return HIDDEN_SLOT_KEY_RE.test(String(key || ""));
}

/**
 * FX-1520p：**页面级**底图 —— 值类型是 `icon`，位置键不是 `<stem>_icon_pos`，而是页面原点。
 * 证据：`fields.ts` 里 `chart_bg: ["icon", 0xdcc]`、`chart_pos: ["pos", 0xdc4]`；
 * 真实归档（official-0e1f…）`chart_bg` 是 390×390 整页 PNG、`chart_pos={0,0}`。
 */
export const PASSTHROUGH_PAGE_IMAGES = Object.freeze([
  { key: "chart_bg", posKey: "chart_pos" },
]);

/** `{x,y}`（允许小数/负数）→ `{x,y}`。 */
export function parseIconPos(value) {
  const m = /^\{\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\}$/.exec(String(value || "").trim());
  return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
}

/** config.txt 文本 → Map（第一次出现的键生效，与固件解析一致）。 */
function configMap(text) {
  const map = new Map();
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = /^\s*\[([^\]]+)\]\s*=\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    const key = m[1].trim();
    if (key && !map.has(key)) map.set(key, m[2]);
  }
  return map;
}

/** `<stem>_icon` → 位置键；AM/PM 是共用 `am_pm_icon_pos` 的特例（fields.ts）。 */
export function iconPosKeyOf(iconKey) {
  const key = String(iconKey || "");
  if (key === "am_icon" || key === "pm_icon") return "am_pm_icon_pos";
  if (!key.endsWith("_icon")) return "";
  return `${key.slice(0, -"_icon".length)}_icon_pos`;
}

/**
 * 透传图标的画布计划（坐标单位 = 调用方给的母版 px）。
 * @param {{design:object, masterSize?:number, at?:Date|null, includeHidden?:boolean}} input
 * @returns {Array<{configKey:string, posKey:string, assetId:string, file:string,
 *                  x:number, y:number, width:number, height:number}>}
 */
export function passthroughIconPlans({ design, masterSize = 466, at = null, mode = "bright" } = {}) {
  const src = design?.importMeta?.sourceConfig;
  if (!src || !Array.isArray(src.files) || !src.files.length) return [];
  const sourceScreen = Number(src.screen) || 0;
  if (!(sourceScreen > 0)) return [];
  /* FX-1605（站长 2026-11-25）：「息屏预览里会冒出控件槽，装到手表上却不显示」。
     真因：这里一直只读**亮屏** config.txt，所以息屏预览画的是亮屏那一套图标。
     息屏的图标只能来自源包自己的 AODconfig：
       · 源包没写 AOD（没有 aodText）⇒ 手表那页根本没有这批图标 ⇒ 一个都不画；
       · 源包把控件槽原点写成空（rect_control1_pos 空值）⇒ 整族在息屏是关的 ⇒ 也不画。
     编译链（DesignCorosCompile）对 AOD 就是这么取键的，预览必须同一口径。 */
  const aod = mode === "aod";
  if (aod) {
    if (!String(src.aodText || "").trim()) return [];
    if (src.aodControlOriginBlank === true) return [];
  }
  const unmodeled = new Set(Array.isArray(src.unmodeled) ? src.unmodeled.map(String) : []);
  if (!unmodeled.size) return [];
  /* FX-1613（站长 2026-11-26）：控件槽的图标能在属性卡里换。
     用户选了图标（iconGlyph / iconAssetId）之后，画布与发布都用**那一张**；
     源包里 `control_*_icon` 的旧图必须让位，否则会和新图标叠在一起。 */
  const slotIconChosen = (Array.isArray(design?.components) ? design.components : []).some((c) => (
    c && String(c?.binding?.metric || "") === "complication"
    && (String(c.style?.iconGlyph || "").trim() || String(c.style?.iconAssetId || "").trim())
  ));
  const value = configMap(aod ? src.aodText : src.text);
  const files = new Map();
  for (const file of src.files) {
    const name = toPath(file?.name);
    const assetId = String(file?.assetId || "");
    if (!name || !assetId) continue;
    /* FX-1520p：尺寸允许为 0（本次之前导入的旧草稿没记尺寸）——
       调用方用 `masterScale` × 解码后的真实像素补上，绝不猜一个默认大小。 */
    files.set(name, { assetId, width: Number(file.width) || 0, height: Number(file.height) || 0 });
  }
  if (!files.size) return [];
  /* 母版 → 源机型的换算：源包坐标乘以 masterSize / sourceScreen。 */
  const k = Number(masterSize) > 0 ? Number(masterSize) / sourceScreen : 1;
  /* FX-1520v：`control_*` 家族的位置是**相对 `rect_control1_pos`**（编译也照抄那个原点），
     画布上要加回去 —— 否则控件槽那几张图会全叠在左上角。 */
  /* 息屏用 AODconfig 自己那份原点（源包常常另写一份）；没有就沿用亮屏的。 */
  const originSource = (aod ? (src.aodControlOrigin || src.controlOrigin) : src.controlOrigin) || null;
  const controlOrigin = originSource && typeof originSource === "object" ? originSource : null;
  const originFor = (key) => (controlOrigin && /^control_/.test(String(key || "")) ? controlOrigin : null);
  /* FX-1604：`at` 在手稿里是「UTC 字段 = 本机墙上时间」那张 Date（见 `wallClockNow`），
     所以 AM/PM 也要按 UTC 读 —— 这里若用 `getHours()`，东八区会整整差 8 小时。 */
  const hour = at instanceof Date ? at.getUTCHours() : null;
  /* FX-1609（站长 2026-11-25，拿三份真实包核过）：「控件槽的图标 / 图片全堆叠在一块儿」。
     真因不是坐标算错 —— 源包**每个指标各一个槽，位置是同一个**
     （阿迪达斯：7 个 control_*_icon 全是 {0,0}、rect 也全一样；龙雀大迫杰：全是 {139,347}）。
     手表只按设置显示其中一个；我们把整族都画了，自然叠成一坨。
     ⇒ 只画「当前预览的那个指标」，与组件预览 / 固件同一口径。 */
  let slotMetric = controlPreviewMetricOf(design);
  const plans = [];
  const seen = new Set();
  const push = (configKey, posKey, raw) => {
    if (isHiddenSlotKey(configKey) || isHiddenSlotKey(posKey)) return false;
    const file = toPath(raw);
    if (!file || file.startsWith("#") || !/\.png$/i.test(file)) return false;
    const hit = files.get(file);
    if (!hit) return false;                        /* 素材没随包带过来 ⇒ 画不出来，也不编 */
    const rawPos = parseIconPos(value.get(posKey));
    if (!rawPos) return false;                     /* 没有位置键：位置由固件决定，绝不猜 */
    const shift = originFor(configKey) || originFor(posKey);
    const pos = shift ? { x: rawPos.x + shift.x, y: rawPos.y + shift.y } : rawPos;
    const stamp = `${hit.assetId}@${pos.x},${pos.y}`;
    if (seen.has(stamp)) return false;
    seen.add(stamp);
    plans.push({
      configKey,
      posKey,
      assetId: hit.assetId,
      file,
      x: pos.x * k,
      y: pos.y * k,
      width: hit.width * k,
      height: hit.height * k,
      /* FX-1520p：旧草稿的 0 尺寸靠这个换算补（调用方 × 解码后的原图像素）。 */
      masterScale: k,
    });
    return true;
  };
  for (const [key, raw] of value) {
    if (!unmodeled.has(key)) continue;            /* 建模过的不画：组件自己会画，画两遍就是叠影 */
    /* FX-1617：`禁止显示…` = 该层在息屏是隐藏的（真实包里控件槽整族都这么写）⇒ 不画。 */
    if (isHiddenSlotKey(key)) continue;
    /* 控件槽：用户选了图标 ⇒ 源包那一族图标整族让位（FX-1613）。 */
    if (slotIconChosen && /^control_/.test(String(key))) continue;
    /* 控件槽：只留当前预览的那个指标（见上方 FX-1609）。 */
    const prefix = (/^control_([a-z_]+)_icon$/.exec(String(key)) || [])[1] || "";
    const metric = prefix ? (CONTROL_PREFIX_METRIC.get(prefix) || "") : "";
    /* 已经知道画哪个指标了 ⇒ 别的槽直接跳过；还不知道（没有 complication 组件）就先试，
       真正画出第一个之后才锁定 —— 否则前面一个坏值会把后面能画的也挡掉。 */
    if (metric && slotMetric && metric !== slotMetric) continue;
    if (PASSTHROUGH_ICON_EXCLUDE.includes(key)) continue;
    const page = PASSTHROUGH_PAGE_IMAGES.find((item) => item.key === key);
    if (page) { push(key, page.posKey, raw); continue; }
    const posKey = iconPosKeyOf(key);
    if (!posKey) continue;                        /* 目录型 / 非图标键 */
    /* AM/PM：按预览时刻只留一张（没有时刻就画 AM，与模板预览口径一致）。 */
    if (key === "am_icon" && hour !== null && hour >= 12) continue;
    if (key === "pm_icon" && hour !== null && hour < 12) continue;
    const pushed = push(key, posKey, raw);
    if (metric && !slotMetric && pushed) slotMetric = metric;
  }

  /* FX-1974：目录型图标（`*_icon_dir` / `*_icon` 指向目录）。
     以前完全不画 ⇒ 农历月/日、HRV 等级、训练负荷等级这些层在画布上消失。
     这里取目录里的**中间一帧**（状态样例），按源包的 `_pos` 或 `_rect` 贴上去；
     导出仍走源包透传，不改变固件语义。 */
  const rectOf = (key) => {
    const raw = String(value.get(key) || "").trim();
    const m = /^\{\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)/.exec(raw);
    if (!m) return null;
    return { x: Number(m[1]), y: Number(m[2]), w: Math.max(1, Number(m[3]) - Number(m[1])), h: Math.max(1, Number(m[4]) - Number(m[2])) };
  };
  const dirPlans = [];
  for (const [key, raw] of value) {
    if (!unmodeled.has(key) || isHiddenSlotKey(key)) continue;
    if (PASSTHROUGH_ICON_EXCLUDE.includes(key)) continue;
    if (slotIconChosen && /^control_/.test(String(key))) continue;
    const stemMatch = /^(.+?)_icon_dir$/.exec(String(key)) || /^(.+?)_icon$/.exec(String(key));
    if (!stemMatch) continue;
    const dir = toPath(raw);
    if (!dir || /\.png$/i.test(dir)) continue;    /* 单图已由上面的 push 处理 */
    if (/^(arc_cut|background|chart_bg|watchface|thmb)/i.test(dir)) continue;
    const stem = stemMatch[1];
    const prefix = `${dir}/`;
    const candidates = [...files.entries()]
      .filter(([name]) => name.startsWith(prefix) && /\.png$/i.test(name))
      .sort((a, b) => a[0].localeCompare(b[0], "en", { numeric: true }));
    if (!candidates.length) continue;
    const hit = candidates[Math.floor((candidates.length - 1) / 2)][1];
    if (!hit) continue;
    const rect = rectOf(`${stem}_rect`);
    const pos = parseIconPos(value.get(`${stem}_icon_pos`)) || parseIconPos(value.get(`${stem}_pos`));
    if (!rect && !pos) continue;
    const at = rect
      ? { x: rect.x, y: rect.y, w: rect.w, h: rect.h }
      : { x: pos.x, y: pos.y, w: hit.width, h: hit.height };
    const stamp = `${hit.assetId}@${at.x},${at.y},${at.w},${at.h}`;
    if (seen.has(stamp)) continue;
    seen.add(stamp);
    dirPlans.push({
      configKey: key,
      posKey: rect ? `${stem}_rect` : `${stem}_icon_pos`,
      assetId: hit.assetId,
      file: dir,
      x: at.x * k,
      y: at.y * k,
      width: Math.max(1, at.w * k),
      height: Math.max(1, at.h * k),
      masterScale: k,
    });
  }
  plans.push(...dirPlans);
  return plans;
}

/* FX-1609：控件槽前缀 ⇄ 指标 id（唯一映射）。 */
const CONTROL_PREFIX_METRIC = new Map(DESIGN_CONTROL_METRICS.map((m) => [String(m.prefix || m.id), String(m.id)]));

/** 设计稿里控件槽当前预览哪一项（与 DesignSample 的 controlPreview 同一判据）。 */
function controlPreviewMetricOf(design) {
  const ids = new Set(DESIGN_CONTROL_METRICS.map((m) => String(m.id)));
  for (const c of (Array.isArray(design?.components) ? design.components : [])) {
    if (!c || String(c?.binding?.metric || "") !== "complication") continue;
    const pool = (Array.isArray(c.binding?.controlMetrics) ? c.binding.controlMetrics : []).map(String).filter((id) => ids.has(id));
    const sel = String(c.binding?.controlPreview || "");
    if (sel && ids.has(sel) && (!pool.length || pool.includes(sel))) return sel;
    return pool[0] || "heartRate";
  }
  return "";
}

export default { passthroughIconPlans, iconPosKeyOf, parseIconPos, PASSTHROUGH_ICON_EXCLUDE, PASSTHROUGH_PAGE_IMAGES, HIDDEN_SLOT_KEY_RE, isHiddenSlotKey };
