/* ============================================================
   ImportCorosPackage — 把 COROS 分享链接下载到的**表盘 ZIP**解析成编辑器设计稿
   ------------------------------------------------------------
   站长 2026-11-20 确认：链接解析出来就是 ZIP（不是 614A BIN），
   里面有 watchface_800x800/{config.txt, AODconfig.txt, background.png,
   recovered/group-NN/*.png} + info.json。

   这里只做**纯逻辑**（ZIP 条目 → design IR），不碰网络、不碰浏览器：
     · 位置/矩形/颜色/字体目录 → 组件
     · 字体目录里的 PNG 帧**原样保留**（位图字模，站长拍板：不转成系统字体）
     · 不认识的键记进 importMeta.unknownKeys，绝不静默丢
   ============================================================ */

import { DESIGN_FORMAT_VERSION } from "./DesignSchema.mjs";
import { DESIGN_TYPE_DEFAULTS } from "./DesignComponentDefaults.mjs";
import { PREVIEW_SAMPLES } from "./PreviewSamples.mjs";
/* FX-1502：从机型目录（如 390）读出来的几何量要缩放到 800 设计母版 —— 与 466↔800 同一条口径。 */
import { scaleDesignCoords } from "./EditorMaster.mjs";
/* FX-1520n：天气图标集的帧数与 id 规则（与编辑器本机存储同一份契约）。 */
import { WEATHER_FRAME_COUNT, importedWeatherId } from "./WeatherIconFrames.mjs";
import { getWeatherCapability } from "./WeatherCapability.mjs";
/* FX-1520q：判「原包字模是不是白色/灰色蒙版」要真解像素（颜色靠 config 的 `_font_color`）。 */
import { decodePng } from "../PngCodec.mjs";

const toPath = (s) => String(s || "").replace(/\\/g, "/").trim();
const baseName = (p) => toPath(p).split("/").pop();

function parseConfig(text) {
  const map = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = /^\s*\[([^\]]+)\]\s*=\s*(.*?)\s*$/.exec(line);
    if (m) map[m[1]] = m[2];
  }
  return map;
}
function num(v, fallback = null) {
  const n = Number(String(v == null ? "" : v).trim());
  return Number.isFinite(n) ? n : fallback;
}
function parsePair(v) {
  const m = /^\{\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\}$/.exec(String(v || "").trim());
  return m ? { x: Math.round(Number(m[1])), y: Math.round(Number(m[2])) } : null;
}
/** 源里那种 `{a,b,a,b}`（零尺寸、不可见）的矩形 —— 保留 0，别被 clamp 成 1px。 */
function isDegenerateRect(value) {
  const m = /^\{\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)/.exec(String(value || "").trim());
  return Boolean(m) && Number(m[1]) === Number(m[3]) && Number(m[2]) === Number(m[4]);
}
function parseRect(v) {
  /* 两种写法都见过：
       {x,y,w,h}                     —— 宽高
       {left,top,right,bottom,flags} —— 边（带第 5 段 flags 时按边算） */
  const m = /^\{\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)(\s*,[^}]*)?\}$/.exec(String(v || "").trim());
  if (!m) return null;
  const a = Number(m[1]), b = Number(m[2]), c = Number(m[3]), d = Number(m[4]);
  /* FX-1520n：第 5 段是锚点标记（`left|top` / `hcenter|vcenter` …），
     真实归档里 45% 的矩形是 `left|top` —— 必须留到设计稿里，编译时原样写回。 */
  const flags = String(m[5] || "").replace(/^\s*,\s*/, "").trim();
  if (m[5]) return { x: Math.round(a), y: Math.round(b), w: Math.max(1, Math.round(c - a)), h: Math.max(1, Math.round(d - b)), flags };
  return { x: Math.round(a), y: Math.round(b), w: Math.max(1, Math.round(c)), h: Math.max(1, Math.round(d)) };
}

/** `left|top` / `hcenter|vcenter` → `{ align, alignV }`（只回设计稿认识的两个词）。 */
function alignStyleOf(flags) {
  const parts = String(flags || "").split("|").map((s) => s.trim().toLowerCase());
  const align = parts.includes("left") ? "left" : parts.includes("right") ? "right" : "center";
  const alignV = parts.includes("top") ? "top" : parts.includes("bottom") ? "bottom" : "center";
  return { align, ...(alignV === "center" ? {} : { alignV }) };
}

/**
 * FX-1520q：这组字模是**灰/白蒙版**还是**已上色的像素**？
 * 为什么必须知道：COROS 的颜色靠 config 的 `*_font_color`（固件给蒙版上色）；
 * 如果字模本身是灰度蒙版，编辑器预览直接贴 PNG 就会「时间颜色丢失」（表上是彩的、画布是白的）。
 * 判据只看像素（前 3 帧抽样）：任一像素出现明显彩度 ⇒ 当作已上色，绝不覆盖它的颜色。
 */
function framesAreMask(frames) {
  let opaque = 0;
  let brightSum = 0;
  for (const frame of (Array.isArray(frames) ? frames : []).slice(0, 3)) {
    const base64 = String(frame?.dataUrl || "").split(",")[1] || "";
    if (!base64) continue;
    let img;
    try { img = decodePng(Buffer.from(base64, "base64")); } catch { continue; }
    if (!img || !img.data) continue;
    for (let i = 0; i < img.data.length; i += 4) {
      if (img.data[i + 3] < 40) continue;
      const r = img.data[i], g = img.data[i + 1], b = img.data[i + 2];
      if (Math.max(r, g, b) - Math.min(r, g, b) > 12) return false;
      brightSum += (r + g + b) / 3;
      opaque += 1;
      if (opaque >= 4000) break;
    }
  }
  if (!opaque) return false;
  /* 2026-12-15（站长：官方表盘导入编译后装表样式全丢/字像像素块）：
     只有**亮色/白色灰度蒙版**才是「原包没颜色、需要按 `_font_color` 上色」的蒙版。
     实测归档：半数字模是**黑色已上色像素**（浅色背景上的黑字，avg≈0）且 config 没有
     `_font_color`；以前只看「有没有彩度」把黑字模也当蒙版 ⇒ 编译按默认 #ffffff 洗成白字，
     装到浅色表盘上几乎看不见/像像素块，原官方表盘样式全丢。 */
  return brightSum / opaque >= 60;
}
function colorOf(v) {
  const m = /^0x([0-9a-f]{6})$/i.exec(String(v || "").trim());
  return m ? `#${m[1].toLowerCase()}` : null;
}

/** 把一个字体目录（config 里的 recovered/group-NN）变成帧列表（按文件名排序）。 */
function framesOfGroup(entries, masterDir, dirValue) {
  const raw = toPath(dirValue);
  if (!raw) return [];
  /* 字体值有两种：目录（recovered/group-27）或固件字体号（02）——
     后者在包里可能是 fonts/02、font/02、recovered/group-02…，逐个候选试。 */
  const candidates = /^\d+$/.test(raw)
    ? [`fonts/${raw}`, `font/${raw}`, `recovered/group-${raw.padStart(2, "0")}`, `recovered/group-${raw}`, raw]
    : [raw];
  for (const group of candidates) {
    const prefix = `${masterDir}/${group}/`;
    const files = entries
      .filter((e) => String(e.name || "").startsWith(prefix) && /\.png$/i.test(e.name))
      .sort((a, b) => baseName(a.name).localeCompare(baseName(b.name), "en", { numeric: true }));
    if (files.length) return files.map((e) => {
      const buf = Buffer.from(e.data);
      /* FX-1731：调用方没给宽高时**自己从 PNG 头读**。
         以前依赖 `e.width/e.height`，漏传就让 `style.fontSize` 落回默认值（时间 140），
         反复导入导出会把字模逐轮缩小（实测第二轮 140→68）。 */
      const dim = (Number(e.width) > 0 && Number(e.height) > 0)
        ? { width: Number(e.width), height: Number(e.height) }
        : (pngSize(buf) || { width: 0, height: 0 });
      return {
        name: baseName(e.name),
        dataUrl: `data:image/png;base64,${buf.toString("base64")}`,
        width: dim.width,
        height: dim.height,
      };
    });
  }
  return [];
}

function framesOfGroupOld(entries, masterDir, dirValue) {
  const group = toPath(dirValue);
  if (!group) return [];
  const prefix = `${masterDir}/${group}/`;
  const files = entries
    .filter((e) => String(e.name || "").startsWith(prefix) && /\.png$/i.test(e.name))
    .sort((a, b) => baseName(a.name).localeCompare(baseName(b.name), "en", { numeric: true }));
  return files.map((e) => ({
    name: baseName(e.name),
    dataUrl: `data:image/png;base64,${Buffer.from(e.data).toString("base64")}`,
    width: e.width || 0,
    height: e.height || 0,
  }));
}

function pngSize(buf) {
  try {
    if (buf.length < 24) return { width: 0, height: 0 };
    if (buf.readUInt32BE(0) !== 0x89504e47) return { width: 0, height: 0 };
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  } catch { return { width: 0, height: 0 }; }
}

const KINDS = {
  time: "digits", number: "digits", battery: "digits",
};

/**
 * @param {{entries:Array<{name:string,data:Buffer}>, watchfaceName?:string, firmwareType?:string, forceSourceScreen?:number}} input
 *   `forceSourceScreen`（FX-2325）：仅本地版迁移批次使用 —— 强制按指定设备分辨率目录（如 466 =
 *   PACE 4 Pro）做设计母版，**不使用 watchface_800x800 预览目录**；其他作品不传，逻辑不变。
 */
export function importCorosPackage({ entries, watchfaceName = "", firmwareType = "", forceSourceScreen = 0 } = {}) {
  const list = Array.isArray(entries) ? entries : [];
  const byName = new Map(list.map((e) => [String(e.name), e]));
  /* FX-1502（站长 2026-11-23；同日用**真实成品包**复核）：
     官方包里每个分辨率目录都是一套完整设计；`watchface_800x800` 是分享页 / 预览目录
     （`info.json.m_app` 也指向它），**有时只有几个占位文件**（旧 GTA6：800 只有 4 个）。
     ⇒ **一律不读 800**：只在真机分辨率目录里挑文件最多的那套；一个都没有就明确报错，
        绝不把预览目录当设计源（否则导入出来就是"背景像宣传图、字模全缺"）。
     实测 GTA6 成品包：`watchface_390x390` 331 个文件 / `watchface_800x800` 330 个，
     两套几何按分辨率缩放（390 的 step 在 {138,349}，800 在 {284,716}），不是同一套坐标。 */
  const dirsWithConfig = [...new Set(list
    .map((e) => String(e.name))
    .filter((name) => /^[^/]+\/config\.txt$/.test(name))
    .map((name) => name.split("/")[0]))];
  if (!dirsWithConfig.length) throw new Error("ZIP 里没有 <目录>/config.txt，认不出这份表盘。");
  const dirWeight = (dir) => list.filter((e) => String(e.name).startsWith(`${dir}/`)).length;
  const pngCount = (dir) => list.filter((e) => String(e.name).startsWith(`${dir}/`) && /\.png$/i.test(String(e.name))).length;
  const hasFile = (dir, name) => list.some((e) => String(e.name) === `${dir}/${name}`);
  const deviceFirst = dirsWithConfig
    .filter((dir) => !/^watchface_800x800$/i.test(dir))
    .sort((a, b) => dirWeight(b) - dirWeight(a));
  /* FX-1685（2026-11-29，站长问「导入/改编后编辑器很模糊」）：
     CorosLink 的编辑器预览**优先用 800 母版目录**（`pickEditorPreviewResolution`：
     `resolutions.find(r => r.width === 800) ?? pickWatchPreviewResolution`），
     再按 `canvas.width / resolution.width` 画到 520 —— 800 → 520 是**降采样**，所以清晰。
     我们以前**一律拒绝 800**（因为分享页的 800 可能只有 4 个占位文件），
     结果拿 390 的图/字模放大到 466 → 模糊。现在按「像不像一套完整设计」判定：
       · 有 config.txt + background.png；
       · PNG ≥ 30 张；
       · 文件数 ≥ 最大真机目录的一半（防止分享页占位）。
     满足就用 800 母版；不满足仍回到真机目录。 */
  const eightDir = dirsWithConfig.find((dir) => /^watchface_800x800$/i.test(dir)) || "";
  const eightUsable = Boolean(eightDir)
    && hasFile(eightDir, "config.txt")
    && hasFile(eightDir, "background.png")
    && pngCount(eightDir) >= 30
    && dirWeight(eightDir) >= Math.max(30, Math.max(0, ...deviceFirst.map(dirWeight)) * 0.5);
  /* 2026-12-14（站长：与 C-LINK 保持一致）：
     C-LINK 的编辑器把 **watchface_800x800 当作画布母版**（StudioEditor："" 就是 800 母版，
     所有编辑坐标都在 800 上；导出时再从 800 生成各机型布局）。
     我们以前额外要求「800 必须是真机布局的等比放大」，否则回真机目录 —— 那不是 Link 的行为，
     而且会让同一份包在 Link 与这里得到两套不同的编辑画布。
     现在的判据只保留**完整性**（config + background + PNG≥30 + 体量达到真机目录一半），
     防止把分享页那种只有几张占位图的 800 目录当母版；完整就直接用 800。
     ⚠ 已知个例：有些包的 800 与真机目录是两套排版（FX-1696 的「大迫杰」）。按站长 2026-12-14
       的口径，这种也跟随 Link 用 800 —— 保持两边同一套编辑几何。 */
  /* FX-2325（站长 2026-12-16，仅本地版迁移批次）：
     本地版迁移的作品必须按 466（PACE 4 Pro）真机目录缩放打包，**不许走 800 预览目录**；
     其他作品不传 forceSourceScreen ⇒ 下面行为与之前逐字一致。 */
  const forcedSide = Number(forceSourceScreen) > 0 ? Math.round(Number(forceSourceScreen)) : 0;
  const forcedDir = forcedSide > 0
    ? dirsWithConfig.find((dir) => new RegExp(`^watchface_${forcedSide}x${forcedSide}$`, "i").test(dir)) || ""
    : "";
  if (forcedSide > 0 && !forcedDir) {
    throw Object.assign(
      new Error(`ZIP 里没有 watchface_${forcedSide}x${forcedSide} 目录（本地版迁移批次必须按 ${forcedSide} 分辨率目录缩放打包，不用 800 预览目录）。`),
      { code: "PACKAGE_FORCED_RESOLUTION_MISSING" },
    );
  }
  /* FX-2626（对齐 CorosLink）：恢复包（recovery/source.bin / layout.json）的 800 目录只是
     我们为高清视图另存的等比放大副本，不是 CorosLink 的编辑母版。原包里本来就有真机
     分辨率布局（如 P4P 的 watchface_466x466）时，必须直接用它当源稿/编译底稿，不能再从
     800 副本缩回去（会引入取整/重采样差异）。官方模板（无 recovery 标记）仍按既有口径。 */
  /* FX-2627：编译/发布再导入的恢复稿可能已不带 recovery/ 目录（发布包只保留可用布局，
     但 info.json 仍保留 coroslinkRecovery.partial=true）——也按恢复稿识别，仍选原生目录。 */
  const recoveredFromInfo = (() => {
    const infoEntry = byName.get("info.json");
    if (!infoEntry) return false;
    try {
      const raw = Buffer.from(infoEntry.data).toString("utf8");
      return /"coroslinkRecovery"\s*:\s*\{[^}]*"partial"\s*:\s*true/.test(raw);
    } catch { return false; }
  })();
  const recoveredArchive = recoveredFromInfo
    || list.some((e) => /^recovery\/(?:source\.bin|layout\.json)$/i.test(String(e.name || "")));
  const preferRecoveredNative = recoveredArchive && deviceFirst.length > 0;
  const scaledPreview800 = !forcedDir && !preferRecoveredNative && eightUsable;
  if (!forcedDir && !deviceFirst.length && !eightUsable) {
    throw Object.assign(
      new Error("ZIP 里只有 watchface_800x800（分享页预览目录），而且它不像一套完整设计（缺 config/背景/素材）—— 这份包不能当设计源导入。"),
      { code: "PACKAGE_NO_DEVICE_DIR" },
    );
  }
  const masterDir = forcedDir || (preferRecoveredNative ? deviceFirst[0] : (scaledPreview800 ? eightDir : deviceFirst[0]));
  /* 目录名里的分辨率（如 watchface_390x390 → 390）；解析不出就按 800 处理。 */
  const dirScreen = Number((/^watchface_(\d+)x\d+$/i.exec(masterDir) || [])[1]) || 800;

  const cfgEntry = byName.get(`${masterDir}/config.txt`);
  const cfg = parseConfig(Buffer.from(cfgEntry.data).toString("utf8"));
  let aodCfg = {};
  const aodEntry = byName.get(`${masterDir}/AODconfig.txt`);
  if (aodEntry) aodCfg = parseConfig(Buffer.from(aodEntry.data).toString("utf8"));

  let info = {};
  try {
    /* FX-1646（2026-11-26，站长报「链接导入后发布提示缺底稿素材」）：
       COROS 的 `o_template_id` 是**官方模板 ID，会超过 Number.MAX_SAFE_INTEGER**
       （CorosLink 0.1.80 `corosWatchfaceService.ts:5279-5285` 原话：
       “Official template IDs exceed Number.MAX_SAFE_INTEGER…take the digits straight
       from the raw manifest text”）。直接 JSON.parse 会把末位改掉 ——
       实测 `SATISFY白底.zip` 原值 `480176335493366160` 被解析成 `…140`，
       `白底耐克.zip` `481072637991289132` → `…150`。
       解析前先把 16 位以上的 ID 字符串化（与 `CorosWatchfaceZipParser` 同一策略）。 */
    const rawInfo = Buffer.from(byName.get("info.json").data).toString("utf8");
    const safeInfo = rawInfo.replace(
      /("(?:watchFaceTemplateId|srcWatchFaceTemplateId|oTemplateId|o_template_id|templateId)"\s*:\s*)(\d{16,})(?=\s*[,}])/g,
      '$1"$2"',
    );
    info = JSON.parse(safeInfo);
  } catch { info = {}; }

  /* FX-1520q（站长 2026-11-24：「按一下手表就切换一个数据」的那种控件，在我们的编辑器里
     全堆到左上角）：COROS 的 **selectable 控件槽**用 `rect_control1_pos` 当原点，
     `control_*` 家族的 rect/pos 全是**相对这个原点**的偏移。
     证据：CorosLink `src/watchfaces/nativeData.ts:34-43`（写回时 `-origin.x/-origin.y`）
     与 `watchfaceMetricKinds.tsx:9`（“selectable: the wearer picks what fills the slot
     (rect_control1_pos)”）；真实归档 200 份里 197 份有这个键，32 份的 control rect
     明显是从 (0,0) 起算的偏移（例：origin {128,13} + control_hr_rect {60,2,100,41}）。
     ⇒ 导入时**加回原点**变成绝对坐标（我们的设计稿一律绝对），编译那边固定写
     `rect_control1_pos={0,0}`，两边一致。 */
  const controlOriginOf = (map) => {
    const key = Object.keys(map).find((k) => /^rect_control\d+_pos$/.test(k));
    if (!key) return null;
    const pos = parsePair(map[key]);
    return pos ? { x: pos.x, y: pos.y, key } : null;
  };
  const mainOrigin = controlOriginOf(cfg);
  const aodOrigin = controlOriginOf(aodCfg) || mainOrigin;
  /* FX-1520x：AODconfig 里写了 `[rect_control1_pos]=`（空值）= 息屏没有控件槽 ⇒ 编译照发空值。 */
  const aodOriginBlanked = aodCfg.rect_control1_pos !== undefined && String(aodCfg.rect_control1_pos).trim() === "";
  const originFor = (key, origin) => (origin && /^control_/.test(String(key || "")) ? origin : null);
  const shiftRect = (rect, origin) => (rect && origin ? { ...rect, x: rect.x + origin.x, y: rect.y + origin.y } : rect);
  const shiftPair = (pos, origin) => (pos && origin ? { x: pos.x + origin.x, y: pos.y + origin.y } : pos);

  const fonts = new Map(); // dir → {id, kind, name, frames}
  const used = [] , unknown = [];
  /* FX-1520n：导入侧的提醒（不建模的原因要说清楚，不许静默降级）。 */
  const importWarnings = [];
  /* V2-11：结构化资源诊断（缺图 / 只读透传 / 未启用 / 已建模分别计数，编辑器与取证共用）。 */
  const importDiagnostics = [];
  const diag = (code, resource, category, detail, extra = {}) => {
    importDiagnostics.push({ code, resource, category, detail, ...extra });
  };
  const components = [];
  let z = 1;
  const push = (type, extra) => {
    const base = DESIGN_TYPE_DEFAULTS[type] || {};
    components.push({
      id: `c_${type}_${z}`,
      type,
      name: extra.name || type,
      box: { ...(base.box || { x: 200, y: 200, w: 400, h: 120 }), ...(extra.box || {}) },
      binding: { ...(base.binding || {}), ...(extra.binding || {}) },
      style: { ...(base.style || {}), ...(extra.style || {}) },
      rotation: 0, opacity: 1, visible: true, locked: false, z,
    });
    z += 1;
    return components[components.length - 1];
  };
  /* FX-1520f：导入必须保留**原字模的字号**。
     以前 style.fontSize 留默认值（时间 140 / 数字 64），但 officialFont 归一化会按
     fontSize 重画帧 ⇒ 导入后字全变大/变小，和原表盘不一样。
     这里把 font 第一帧的高度（源机型 px）写进 style.fontSize，随后 scaleDesignCoords
     统一乘 800/源屏；编辑器 466 预览与发布就都按原字号走。 */
  const fontSizeOf = (f) => {
    const h = Number(f?.frames?.[0]?.height) || 0;
    return h > 0 ? Math.round(h) : null;
  };
  const fontFor = (dirValue, kind, label) => {
    let dir = toPath(dirValue);
    if (!dir) return null;
    /* 数字字体号（02）与目录（fonts/02）是同一份：统一成目录名做键，避免登记两次。 */
    if (/^\d+$/.test(dir) && list.some((e) => String(e.name || "").startsWith(`${masterDir}/fonts/${dir}/`))) dir = `fonts/${dir}`;
    const cacheKey = kind === "digits" ? dir : `${dir}::${kind}`;
    let f = fonts.get(cacheKey);
    if (!f) {
      const frames = framesOfGroup(list, masterDir, dir);
      if (!frames.length) return null;
      /* FX-1520q：记下这组字模是不是灰/白蒙版（颜色由 `_font_color` 决定）。 */
      f = { id: `zipfont_${fonts.size + 1}`, kind, name: label, frames, mask: framesAreMask(frames), sourceDir: dir };
      fonts.set(cacheKey, f);
    }
    return f;
  };

  /* 背景（FX-2638）：config 里没有 background_icon 时仍按 C-LINK 构建器同款默认名
     `${masterDir}/background.png` 取（build.ts 的 hasNativeBackground 就要求它存在）；
     以前只看 background_icon，空白/裁剪 config 的官方包会误报 BACKGROUND_MISSING。 */
  let background = null;
  const bgIcon = toPath(cfg.background_icon);
  const bgEntry = (bgIcon && byName.get(`${masterDir}/${bgIcon}`))
    || byName.get(`${masterDir}/background.png`);
  if (bgEntry) {
    background = { dataUrl: `data:image/png;base64,${Buffer.from(bgEntry.data).toString("base64")}`, ...pngSize(Buffer.from(bgEntry.data)) };
  }
  const bgColor = colorOf(cfg.bg_color) || "#000000";
  /* FX-1520u：背景偏移（源包 background_icon_pos，常见 {0,0}，也有 {-3,-3} 这类微调）。 */
  const bgOffset = parsePair(cfg.background_icon_pos) || { x: 0, y: 0 };

  /* 时间：小时 / 分钟 / 秒。
     FX-1520k（站长 2026-11-24「秒针巨大无比、样式丢失」）：官方键是
     `time_<part>_high|low_pos` + `time_<part>_high|low_font`；以前秒只读 `time_second_font`
     （官方包里没有这个键）⇒ 取不到字模 ⇒ fontSize 落到默认 140（800 母版）≈ 140px/466，
     秒就是一颗巨型白字。现在 high/low 都读，两个槽位都算进盒宽；字模缺了也不再套默认字号。 */
  const digitSlots = (part) => {
    const hiPos = parsePair(cfg[`time_${part}_high_pos`]);
    const loPos = parsePair(cfg[`time_${part}_low_pos`]);
    if (!hiPos && !loPos) return null;
    const pick = (suffix) => {
      const hi = `time_${part}_high_${suffix}`;
      const lo = `time_${part}_low_${suffix}`;
      if (cfg[hi] !== undefined) return hi;
      if (cfg[lo] !== undefined) return lo;
      return null;
    };
    /* FX-1967：官方 time_<part>_high_font 与 low_font 可以是两个目录
       （十位常见 0-2 三帧、个位 0-9 十帧）。两套都登记；主字模用个位那套完整 0-9。 */
    const lowFontKey = cfg[`time_${part}_low_font`] !== undefined ? `time_${part}_low_font` : null;
    const highFontKey = cfg[`time_${part}_high_font`] !== undefined ? `time_${part}_high_font` : null;
    return {
      hiPos, loPos,
      highFontKey,
      lowFontKey,
      fontKey: lowFontKey || highFontKey || (part === "second" ? (cfg.time_second_font !== undefined ? "time_second_font" : null) : null),
      colorKey: pick("font_color"),
    };
  };
  const timeFonts = [];
  /* FX-1967：这些字模目录要在发布包里原样带上（同分辨率时编译直接引用，不重烘）。
     先记下来，最后和「未建模键素材」一起收进 sourceFiles。 */
  const timeSourceDirs = new Set();
  for (const [part, label] of [["hour", "时钟·小时"], ["minute", "时钟·分钟"], ["second", "秒"]]) {
    const slots = digitSlots(part);
    if (!slots) {
      for (const key of [`time_${part}_high_pos`, `time_${part}_low_pos`, `time_${part}_high_font`, `time_${part}_low_font`]) {
        if (cfg[key] !== undefined) unknown.push(`${key}（没有成对的 pos/font，跳过）`);
      }
      continue;
    }
    const hiFont = slots.highFontKey ? fontFor(cfg[slots.highFontKey], "digits", `${label}（十位）`) : null;
    const loFont = slots.lowFontKey ? fontFor(cfg[slots.lowFontKey], "digits", `${label}（个位）`) : null;
    const f = loFont || hiFont || (slots.fontKey ? fontFor(cfg[slots.fontKey], "digits", `${label}字模`) : null);
    for (const item of [hiFont, loFont, f]) if (item && !timeFonts.includes(item)) timeFonts.push(item);
    /* 没有字模时借同一张表盘的其它时间字模（秒通常复用分钟字模）；一张都没有才跳过，
       绝不再用默认 140 号字假装导入成功。 */
    const fallbackFont = f || timeFonts[0] || null;
    if (!f && !fallbackFont) {
      unknown.push(`${slots.fontKey || `time_${part}_*_font`}（字模取不到，跳过这一层）`);
      continue;
    }
    const src = f || fallbackFont;
    const fw = src?.frames?.[0]?.width || 40;
    const fh = src?.frames?.[0]?.height || 56;
    const xs = [slots.hiPos?.x, slots.loPos?.x].filter((n) => Number.isFinite(n));
    const ys = [slots.hiPos?.y, slots.loPos?.y].filter((n) => Number.isFinite(n));
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    /* 两个槽位都在时盒宽 = 最右槽位 + 一个字宽 − 最左槽位；只有一个槽位时按两个字宽。 */
    const w = slots.hiPos && slots.loPos ? Math.max(...xs) + fw - x : fw * 2;
    const h = Math.max(...ys) + fh - y;
    /* FX-1967：十位 / 个位各自的原字库（同分辨率直接复用；不同分辨率才重烘）。 */
    const slotFonts = {};
    if (hiFont) slotFonts.high = { id: hiFont.id, kind: hiFont.kind, name: hiFont.name, sourceDir: hiFont.sourceDir, mask: hiFont.mask === true };
    if (loFont) slotFonts.low = { id: loFont.id, kind: loFont.kind, name: loFont.name, sourceDir: loFont.sourceDir, mask: loFont.mask === true };
    const slotDirs = {};
    for (const level of ["high", "low"]) {
      /* 用源 config 的**原字符串**（反斜杠）—— 发布时直接写回，逐字节一致。 */
      const key = level === "high" ? slots.highFontKey : slots.lowFontKey;
      const raw = key ? String(cfg[key] || "").trim() : "";
      const fontOk = level === "high" ? hiFont : loFont;
      if (raw && fontOk) { slotDirs[level] = raw; timeSourceDirs.add(toPath(raw)); }
    }
    const comp = push("time", {
      name: part === "second" ? "秒" : label,
      box: { x, y, w, h },
      /* FX-1965：导入的是**拆开的**时/分/秒三层 —— 和源包一样不需要固件冒号
         （源包 `colon_icon=` 是空值；我们以前会拿模板冒号补上，表上多一根冒号）。 */
      binding: { part: part === "hour" ? "hours" : part === "minute" ? "minutes" : "seconds", showSeconds: part === "second", hideColon: true },
      style: {
        color: colorOf(cfg[slots.colorKey]) || "#ffffff",
        ...(cfg[slots.colorKey] !== undefined && String(cfg[slots.colorKey]).trim() === "" ? { colorUnset: true } : {}),
        ...(fontSizeOf(src) ? { fontSize: fontSizeOf(src) } : {}),
        /* FX-1520q：把源包**每个槽位自己的坐标**带回来。固件是逐槽贴图的，
           我们按字模宽均分会差几像素（实测 2–13px，秒针最多 40px）⇒ 有原值就用原值。 */
        ...(slots.hiPos || slots.loPos ? {
          slotPos: {
            ...(slots.hiPos ? { high: { x: slots.hiPos.x, y: slots.hiPos.y } } : {}),
            ...(slots.loPos ? { low: { x: slots.loPos.x, y: slots.loPos.y } } : {}),
          },
        } : {}),
        /* FX-1967：两套字模的本地引用（画布按槽位各贴各的像素）与源目录（同分辨率导出直接复用）。 */
        ...(Object.keys(slotFonts).length ? { slotFonts } : {}),
        ...(Object.keys(slotDirs).length ? { slotFontDirs: slotDirs } : {}),
      },
    });
    comp.style = { ...comp.style, officialFont: { id: src.id, kind: src.kind, name: src.name, source: "zip-import", mask: src.mask === true, sourceDir: src.sourceDir }, fontSource: "custom", fontId: `f_${comp.id}` };
    used.push(comp.id);
  }

  /* 数据指标：rect + font + color。
     FX-1520k：官方同时存在 `control_step_*`（新）与 `step_*` / `kcal_*` / `elevation_*`（旧）两套键；
     以前只认 control_*，旧表盘的步数/卡路里/爬升整层丢。这里 control 优先、旧键兜底。 */
  const METRICS = [
    ["control_step", "step", "steps", "步数"],
    ["control_kcal", "kcal", "calories", "卡路里"],
    ["control_hr", "hr", "heartRate", "心率"],
    ["control_floor", "floor", "floors", "楼层"],
    ["control_elevation", "elevation", "elevation", "爬升"],
    ["control_temperature", "temperature", "temperature", "温度"],
    ["control_exercise", "exercise", "exercise", "运动时长"],
    ["control_sunrise", "sunrise", "sunrise", "日出"],
    ["control_sunset", "sunset", "sunset", "日落"],
    ["control_number_date_year", "number_date_year", "date_year", "年份"],
    /* FX-1520k：天气数值（编译侧 NUMBER_READOUT_KEYS 已有同名键，导入即 1:1 往返）。
       图标集（weather_icon_dir）暂未导入，先保证温度/湿度/风等数字层不丢。 */
    ["weather_temp", "weather_temp", "weather_temp", "天气温度"],
    ["weather_temp_min", "weather_temp_min", "weather_temp_min", "最低温"],
    ["weather_temp_max", "weather_temp_max", "weather_temp_max", "最高温"],
    ["weather_wind", "weather_wind", "weather_wind", "风速"],
    ["weather_rainfall", "weather_rainfall", "weather_rainfall", "降雨"],
    ["weather_humidity", "weather_humidity", "weather_humidity", "湿度"],
    ["weather_uv", "weather_uv", "weather_uv", "紫外线"],
    ["weather_aqi", "weather_aqi", "weather_aqi", "空气质量"],
    /* FX-1969：Link 直接建模的固定读数（真实 Vertix 包实测 stamina_rect/font 存在）。
       以前只透传 ⇒ 编辑器里「体能/压力/睡眠评分/训练负荷」整层看不到。 */
    ["stamina", "stamina", "stamina", "体能"],
    ["stress", "stress", "stress", "压力"],
    ["sleep_score", "sleep_score", "sleep_score", "睡眠评分"],
    ["week_tl", "week_tl", "week_tl", "训练负荷"],
  ];
  /* FX-1969：示例值必须像真表盘（Link 的「体能」显示 82%、「天气温度」显示 18°/36°）。
     FX-2185（站长 2026-12-11）：「点开是什么样，编辑就是什么样」⇒ 整张表改成
     与 CorosLink 画布同源（`PreviewSamples.mjs`），不再各存一份。 */
  const METRIC_SAMPLE = {
    ...PREVIEW_SAMPLES,
  };
  const METRIC_UNIT = { weather_temp: "°", weather_temp_min: "°", weather_temp_max: "°" };
  const firstKey = (candidates) => candidates.find((k) => cfg[k] !== undefined) || null;
  /* R3：官方 config 大量写 `[control_xxx]=` 空占位键；空字符串也是「键存在」，
     以前用 `!== undefined` 选键会拿到空 control 键从而遮蔽真实旧键（电量图标/百分比、下方步数）。
     需要「有值才算数」的场景统一走 nonEmptyKey。 */
  const nonEmptyKey = (object, candidates) => candidates.find((k) => object[k] !== undefined && String(object[k] ?? "").trim() !== "") || null;
  const definedKey = (object, candidates) => candidates.find((k) => object[k] !== undefined) || null;
  const pickValuedKey = (object, candidates) => nonEmptyKey(object, candidates) || definedKey(object, candidates);
  /** 单个前缀家族的矩形（control_* 与旧键各自独立判定，互不遮蔽）。 */
  const metricRectForPrefix = (p) => {
    /* FX-1520q：`control_*` 家族的量是相对 `rect_control1_pos` 的偏移 ⇒ 逐个加回原点。 */
    const key = `${p}_rect`;
    const single = shiftRect(parseRect(cfg[key]), originFor(key, mainOrigin));
    if (single) return single;
    /* 旧键的运动/日出日落把「时」与「分」拆成两个 rect —— 取它们的外接矩形。 */
    const hk = `${p}_hour_rect`, mk = `${p}_minute_rect`;
    const h = shiftRect(parseRect(cfg[hk]), originFor(hk, mainOrigin));
    const m = shiftRect(parseRect(cfg[mk]), originFor(mk, mainOrigin));
    if (h || m) {
      const a = h || m, b = m || h;
      const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
      return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
    }
    const posKey = `${p}_pos`;
    const pos = shiftPair(parsePair(cfg[posKey]), originFor(posKey, mainOrigin));
    if (pos) return { x: pos.x, y: pos.y, w: 160, h: 56 };
    return null;
  };
  const metricRect = (prefixes) => {
    for (const p of prefixes) {
      const rect = metricRectForPrefix(p);
      if (rect) return rect;
    }
    return null;
  };
  const metricRectKey = (prefixes) => {
    for (const p of prefixes) {
      if (parseRect(cfg[`${p}_rect`])) return `${p}_rect`;
      if (parseRect(cfg[`${p}_hour_rect`]) || parseRect(cfg[`${p}_minute_rect`])) return `${p}_hour_rect`;
      if (parsePair(cfg[`${p}_pos`])) return `${p}_pos`;
    }
    return null;
  };
  const metricFontKey = (prefixes) => nonEmptyKey(cfg, prefixes.map((p) => `${p}_font`)) || firstKey(prefixes.map((p) => `${p}_font`));
  const rectEquivalent = (a, b) => Boolean(a && b)
    && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
  /* FX-1520s：「按一下手表就切换一个数据」的那一格 = 一个 **控件槽组件**，
     不是一个指标一个层。CorosLink 里它是 `selectable`（`watchfaceMetricKinds.tsx:9`），
     我们编辑器也早就有这个组件（`metric: "complication"` + `binding.controlMetrics`），
     只是**导入从来不建它** ⇒ 图上堆成一堆独立层、也谈不上"管理控件槽"。
     这里把 control 家族的指标收进同一个槽：每个指标一份 rect / 字号（实测同一槽里
     字模是同一套：抽样 5 份包，3–7 个指标只用 1 个字体目录）。 */
  const CONTROL_SLOT_ID = {
    steps: "steps", calories: "calories", heartRate: "heartRate", floors: "floors",
    elevation: "elevation", exercise: "exercise", temperature: "temperature",
    sunrise: "sunrise", sunset: "sunset",
  };
  const controlSlotDefs = [];
  for (const [controlPrefix, plainPrefix, metric, label] of METRICS) {
    const controlRect = metricRectForPrefix(controlPrefix);
    const plainRect = metricRectForPrefix(plainPrefix);
    const rect = controlRect || plainRect;
    const rectKey = metricRectKey(controlRect ? [controlPrefix, plainPrefix] : [plainPrefix, controlPrefix]);
    if (!rect) { if (rectKey) unknown.push(`${rectKey}（解析不了）`); continue; }
    const prefixes = controlRect ? [controlPrefix, plainPrefix] : [plainPrefix, controlPrefix];
    const fontKey = metricFontKey(prefixes);
    const colorKey = nonEmptyKey(cfg, prefixes.map((p) => `${p}_font_color`)) || firstKey(prefixes.map((p) => `${p}_font_color`));
    /* FX-1520q：源包把「时/分」拆成两段 rect（日出/日落/运动）时，把两段都带回来 ——
       我们按盒宽等分会差 1–6px，而且源里常常是 left|top。 */
    const partRectOf = (p, suffix) => {
      const key = `${p}_${suffix}_rect`;
      if (cfg[key] === undefined) return null;
      const rect = shiftRect(parseRect(cfg[key]), originFor(key, mainOrigin));
      if (!rect) return null;
      return { ...rect, ...(rect.flags ? alignStyleOf(rect.flags) : {}) };
    };
    const partRects = {};
    for (const p of prefixes) {
      const hour = partRectOf(p, "hour");
      const minute = partRectOf(p, "minute");
      if (hour || minute) {
        if (hour) partRects.hour = hour;
        if (minute) partRects.minute = minute;
        break;
      }
    }
    const hasPartRects = Object.keys(partRects).length > 0;
    const f = fontFor(fontKey ? cfg[fontKey] : null, "digits", `${label}字模`);
    /* FX-1520q：这一层在源包里用的是 selectable 控件槽（`control_*` 家族）吗？
       记住 ⇒ 编译按同一家族写回（否则「按一下切换数据」的那一格在表上会消失）。
       R3：必须按「非空且可解析」的 control 家族 rect 判定，不能被空 control 占位键误标。 */
    const keyFamily = controlRect ? "control" : "";
    /* FX-1520s：control 家族 = 控件槽成员 ⇒ 收进槽（后面合成一个组件）。
       R3：同一份 config 里若同时存在独立的旧固定键（如 control_step_* 顶部槽 + step_* 下方步数），
       旧固定层必须继续单独建模，不能被控件槽吞掉。 */
    if (controlRect && CONTROL_SLOT_ID[metric]) {
      /* FX-1520z：每项自己的图标（源包原值）—— 有就照抄，别用我们生成的替代。 */
      const slotIcon = (() => {
        const posKey = nonEmptyKey(cfg, [`${controlPrefix}_icon_pos`, `${plainPrefix}_icon_pos`]) || definedKey(cfg, [`${controlPrefix}_icon_pos`, `${plainPrefix}_icon_pos`]);
        const fileKey = nonEmptyKey(cfg, [`${controlPrefix}_icon`, `${plainPrefix}_icon`]) || definedKey(cfg, [`${controlPrefix}_icon`, `${plainPrefix}_icon`]);
        const file = fileKey ? String(cfg[fileKey] || "").trim() : "";
        const pos = posKey ? shiftPair(parsePair(cfg[posKey]), originFor(posKey, mainOrigin)) : null;
        if (!file && !pos) return null;
        return { ...(pos ? { pos: { x: pos.x, y: pos.y } } : {}), ...(file ? { file } : {}) };
      })();
      /* FX-1520y：息屏的时/分两段（源包 AODconfig 另写一套 rect，位置与亮屏不同）。 */
      const aodPartRects = (() => {
        const out = {};
        for (const p2 of [controlPrefix, plainPrefix]) {
          for (const part of ["hour", "minute"]) {
            const key = `${p2}_${part}_rect`;
            if (aodCfg[key] === undefined || String(aodCfg[key]).trim() === "") continue;
            const rect2 = shiftRect(parseRect(aodCfg[key]), originFor(key, aodOrigin));
            if (!rect2) continue;
            out[part] = { x: rect2.x, y: rect2.y, w: rect2.w, h: rect2.h, ...(rect2.flags ? alignStyleOf(rect2.flags) : {}) };
          }
          if (Object.keys(out).length) break;
        }
        return Object.keys(out).length ? out : null;
      })();
      const aodRect = (() => {
        const aodRectKey = nonEmptyKey(aodCfg, [`${controlPrefix}_rect`, `${controlPrefix}_hour_rect`]);
        if (aodRectKey) return shiftRect(parseRect(aodCfg[aodRectKey]), originFor(aodRectKey, aodOrigin));
        const aodPosKey = nonEmptyKey(aodCfg, [`${controlPrefix}_pos`]);
        if (aodPosKey) {
          const pos = shiftPair(parsePair(aodCfg[aodPosKey]), originFor(aodPosKey, aodOrigin));
          if (pos) return { ...rect, x: pos.x, y: pos.y };
        }
        return null;
      })();
      const slotColorKey = nonEmptyKey(cfg, [`${controlPrefix}_font_color`, `${plainPrefix}_font_color`])
        || firstKey([`${controlPrefix}_font_color`, `${plainPrefix}_font_color`]);
      controlSlotDefs.push({
        id: CONTROL_SLOT_ID[metric],
        metric,
        label,
        /* 息屏颜色键（control 家族确实有 *_font_color：真实归档 182/300 份）。 */
        aodColorKey: nonEmptyKey(aodCfg, [`${controlPrefix}_font_color`, `${plainPrefix}_font_color`])
          || firstKey([`${controlPrefix}_font_color`, `${plainPrefix}_font_color`]),
        /* FX-1520x：每个指标自己的颜色（源包逐项写 control_<stem>_font_color）。 */
        color: colorOf(slotColorKey ? cfg[slotColorKey] : "") || "",
        /* 源包把这一项颜色写成空值 ⇒ 编译也别硬填白色。 */
        colorUnset: Boolean(slotColorKey) && String(cfg[slotColorKey] || "").trim() === "",
        rect,
        align: rect.flags ? alignStyleOf(rect.flags) : {},
        fontSize: fontSizeOf(f) || null,
        hasPartRects,
        partRects: hasPartRects ? JSON.parse(JSON.stringify(partRects)) : null,
        ...(aodRect ? { aodRect } : {}),
        ...(aodPartRects ? { aodPartRects } : {}),
        ...(slotIcon ? { icon: slotIcon } : {}),
        // 保留一份 font 引用（同一槽里共用一套字模）
        fontRef: f || null,
      });
      /* R3：控件槽之外若还有源包真实旧固定读数（矩形或字模与槽不同），单独建层。 */
      const sameRectAndFont = Boolean(plainRect)
        && rectEquivalent(plainRect, controlRect)
        && String(cfg[`${plainPrefix}_font`] ?? "").trim() === String(cfg[`${controlPrefix}_font`] ?? "").trim();
      if (!plainRect || sameRectAndFont) continue;
      const fixedFontKey = nonEmptyKey(cfg, [`${plainPrefix}_font`]) || firstKey([`${plainPrefix}_font`]);
      const fixedColorKey = nonEmptyKey(cfg, [`${plainPrefix}_font_color`]) || firstKey([`${plainPrefix}_font_color`]);
      const fixedFont = fontFor(fixedFontKey ? cfg[fixedFontKey] : null, "digits", `${label}字模`);
      const fixedPartRects = {};
      for (const suffix of ["hour", "minute"]) {
        const part = partRectOf(plainPrefix, suffix);
        if (part) fixedPartRects[suffix] = part;
      }
      const fixedHasParts = Object.keys(fixedPartRects).length > 0;
      const fixedComp = push("number", {
        name: label,
        box: plainRect,
        binding: {
          metric,
          showUnit: Boolean(METRIC_UNIT[metric]),
          ...(METRIC_UNIT[metric] ? { unit: METRIC_UNIT[metric] } : {}),
          showIcon: false,
          ...(Number.isFinite(Number(METRIC_SAMPLE[metric])) ? { sampleValue: Number(METRIC_SAMPLE[metric]) } : {}),
        },
        style: {
          color: colorOf(fixedColorKey ? cfg[fixedColorKey] : "") || "#ffffff",
          ...(fixedColorKey && String(cfg[fixedColorKey] || "").trim() === "" ? { colorUnset: true } : {}),
          ...(fontSizeOf(fixedFont) ? { fontSize: fontSizeOf(fixedFont) } : {}),
          ...(plainRect.flags ? alignStyleOf(plainRect.flags) : {}),
          ...(fixedHasParts ? { partRects: fixedPartRects } : {}),
        },
      });
      if (fixedFont) fixedComp.style = { ...fixedComp.style, officialFont: { id: fixedFont.id, kind: fixedFont.kind, name: fixedFont.name, source: "zip-import", mask: fixedFont.mask === true, sourceDir: fixedFont.sourceDir }, fontSource: "custom", fontId: `f_${fixedComp.id}` };
      used.push(fixedComp.id);
      continue;
    }
    /* FX-1520u：天气各指标的**图标位置**（weather_humidity_icon_pos 等）是独立键、而且
       通常浮在文字上方；以前编译把它按文字盒左上角写回 ⇒ 表上图标位置不对。 */
    const iconPosKey = `${metric}_icon_pos`;
    const iconPos = nonEmptyKey(cfg, [iconPosKey]) ? shiftPair(parsePair(cfg[iconPosKey]), originFor(iconPosKey, mainOrigin)) : null;
    const comp = push("number", {
      name: label,
      box: rect,
      binding: {
        metric,
        showUnit: Boolean(METRIC_UNIT[metric]),
        ...(METRIC_UNIT[metric] ? { unit: METRIC_UNIT[metric] } : {}),
        showIcon: false,
        ...(Number.isFinite(Number(METRIC_SAMPLE[metric])) ? { sampleValue: Number(METRIC_SAMPLE[metric]) } : {}),
        ...(keyFamily ? { keyFamily } : {}),
      },
      style: {
        color: colorOf(colorKey ? cfg[colorKey] : "") || "#ffffff",
        ...(colorKey && String(cfg[colorKey] || "").trim() === "" ? { colorUnset: true } : {}),
        ...(fontSizeOf(f) ? { fontSize: fontSizeOf(f) } : {}),
        /* FX-1520n：原包矩形里的锚点（`left|top` …）跟着带回来。 */
        ...(rect.flags ? alignStyleOf(rect.flags) : {}),
        ...(hasPartRects ? { partRects } : {}),
        ...(iconPos ? { gateAt: { x: iconPos.x, y: iconPos.y } } : {}),
      },
    });
    if (f) comp.style = { ...comp.style, officialFont: { id: f.id, kind: f.kind, name: f.name, source: "zip-import", mask: f.mask === true, sourceDir: f.sourceDir }, fontSource: "custom", fontId: `f_${comp.id}` };
    used.push(comp.id);
  }

  /* FX-1965：老包的心率键是**拼错的** `heartreate_level_font/rect`（官方历史写法，
     CorosLink 同款）。METRICS 只覆盖 `control_hr_*` / `hr_*`，所以这类表盘导入后
     数字层直接消失。这里补一条兼容路径（两种拼写都认），只建一层 heartRate。 */
  let legacyHeartPrefix = "";
  if (!components.some((c) => c && c.type === "heartRate")) {
    const prefix = ["heartreate_level", "heartrate_level"]
      .find((p) => nonEmptyKey(cfg, [`${p}_rect`]) || nonEmptyKey(cfg, [`${p}_font`])) || "";
    if (prefix) {
      const rect = metricRect([prefix]);
      if (rect) {
        const fontKey = nonEmptyKey(cfg, [`${prefix}_font`]) || firstKey([`${prefix}_font`]);
        const colorKey = nonEmptyKey(cfg, [`${prefix}_font_color`]) || firstKey([`${prefix}_font_color`]);
        const f = fontFor(fontKey ? cfg[fontKey] : null, "digits", "心率字模");
        const comp = push("heartRate", {
          name: "心率",
          box: rect,
          /* FX-1965：源包这一族**没有**读数图标键（`heartreate_level_icon` 在真实归档里不存在）；
             默认 showIcon 会让编译把 rect 让出 32px 图标槽 ⇒ 与源包 rect 不再逐字节相同。
             这里显式关掉，只按 rect 原样写回。 */
          binding: { showIcon: false },
          style: {
            color: colorOf(colorKey ? cfg[colorKey] : "") || "#ffffff",
            ...(fontSizeOf(f) ? { fontSize: fontSizeOf(f) } : {}),
            ...(rect.flags ? alignStyleOf(rect.flags) : {}),
          },
        });
        if (f) comp.style = { ...comp.style, officialFont: { id: f.id, kind: f.kind, name: f.name, source: "zip-import", mask: f.mask === true, sourceDir: f.sourceDir }, fontSource: "custom", fontId: `f_${comp.id}` };
        used.push(comp.id);
        legacyHeartPrefix = prefix;
        importWarnings.push("心率层用的是旧键 heartreate_level_*（官方历史拼写），已按心率导入。");
      }
    }
  }

  /* FX-1520s：把收集到的控件槽成员合成**一个** `complication` 组件（Link 的 selectable 那一格）。 */
  let complicationComponent = null;
  if (controlSlotDefs.length) {
    const first = controlSlotDefs[0];
    const sharedFont = controlSlotDefs.map((slot) => slot.fontRef).find(Boolean) || null;
    const distinctFonts = new Set(controlSlotDefs.map((slot) => slot.fontRef?.id || ""));
    const comp = push("number", {
      name: "控件槽（可切换）",
      box: { x: first.rect.x, y: first.rect.y, w: first.rect.w, h: first.rect.h },
      binding: {
        metric: "complication",
        controlMetrics: controlSlotDefs.map((slot) => slot.id),
        controlPreview: first.id,
        /* 每个指标自己的矩形（源包原值，绝对坐标）；编辑面板切换预览时会同步到组件盒。 */
        controlSlots: controlSlotDefs.map((slot) => ({
          id: slot.id,
          rect: { x: slot.rect.x, y: slot.rect.y, w: slot.rect.w, h: slot.rect.h },
          ...(slot.align && Object.keys(slot.align).length ? { align: slot.align } : {}),
          ...(slot.fontSize ? { fontSize: slot.fontSize } : {}),
          ...(slot.partRects ? { partRects: slot.partRects } : {}),
          ...(slot.aodRect ? { aodRect: { x: slot.aodRect.x, y: slot.aodRect.y, w: slot.aodRect.w, h: slot.aodRect.h } } : {}),
          ...(slot.aodPartRects ? { aodPartRects: JSON.parse(JSON.stringify(slot.aodPartRects)) } : {}),
          ...(slot.icon ? { icon: JSON.parse(JSON.stringify(slot.icon)) } : {}),
          ...(slot.fontRef ? {
            font: {
              id: slot.fontRef.id,
              kind: slot.fontRef.kind,
              name: slot.fontRef.name,
              source: "zip-import",
              mask: slot.fontRef.mask === true,
              sourceDir: slot.fontRef.sourceDir,
            },
          } : {}),
          ...(slot.color ? { color: slot.color } : {}),
          ...(slot.colorUnset ? { colorUnset: true } : {}),
        })),
      },
      style: {
        color: "#ffffff",
        ...(first.fontSize ? { fontSize: first.fontSize } : {}),
        ...(first.align || {}),
      },
    });
    if (sharedFont) {
      comp.style = { ...comp.style, officialFont: { id: sharedFont.id, kind: sharedFont.kind, name: sharedFont.name, source: "zip-import", mask: sharedFont.mask === true, sourceDir: sharedFont.sourceDir }, fontSource: "custom", fontId: `f_${comp.id}` };
    }
    if (distinctFonts.size > 1) {
      importWarnings.push(`控件槽里 ${controlSlotDefs.length} 个指标用了 ${distinctFonts.size} 套字模；当前只保留第一套（表上字号一致，字形可能略有差别）。`);
    }
    used.push(comp.id);
    complicationComponent = comp;
  }

  /* FX-1520n：天气图标集（日间 `weather_icon_dir` / 夜间 `weather_dark_icon_dir`，各 41 帧 00–40）。
     证据：真实归档 672 份里 61 份带天气图标目录，其中 59 份 day+night **各 41 帧**，
     另 2 份只有 7 帧（那是 CorosLink 的「部分集合覆盖」，见 docs/watchface-weather.md:
     "Partial sets replace only matching states. Other states retain SIMPLE defaults."）
     ⇒ 只有正好 41 帧才建模；部分集合保持透传（我们存不下「没给的那 34 个状态」）。
     几何：`weather_icon_pos` 是图标**左上角**，尺寸就是帧图自身的像素（CorosLink 导出时
     按目标分辨率等比缩放、不按文字盒推），所以这里存 `style.iconAt = {x,y,size}`；
     温度文字仍在 `weather_temp_rect`，两者的相对位置原样保留。 */
  const weatherIconArt = {};
  const weatherConsumed = [];
  {
    const pos = parsePair(cfg.weather_icon_pos);
    const tempPairState = (() => {
      const rect = cfg.weather_temp_rect !== undefined && String(cfg.weather_temp_rect).trim() !== "";
      const font = cfg.weather_temp_font !== undefined && String(cfg.weather_temp_font).trim() !== "";
      if (rect === font) return "paired";
      return rect ? "missing_font" : "missing_rect";
    })();
    if (tempPairState !== "paired") {
      importWarnings.push(`天气温度数字配对层不完整（缺 ${tempPairState === "missing_font" ? "weather_temp_font" : "weather_temp_rect"}）：缺件只给诊断，不生成占位层。`);
      diag("WEATHER_TEMP_PAIR_MISSING", "weather-temp", "missing-image",
        `缺 ${tempPairState === "missing_font" ? "weather_temp_font" : "weather_temp_rect"}`, { passthrough: true });
    }
    const readFrames = (dirValue) => {
      const dir = toPath(dirValue).replace(/^\/+|\/+$/g, "");
      if (!dir) return null;
      const prefix = `${masterDir}/${dir}/`;
      const files = list.filter((e) => String(e.name).startsWith(prefix) && /\.png$/i.test(String(e.name)));
      if (!files.length) return { count: 0, partial: 0, valid: 0, frames: null, missing: Array.from({ length: WEATHER_FRAME_COUNT }, (_, i) => i), empty: true };
      const byIndex = new Map();
      let invalid = 0;
      for (const f of files) {
        const m = /^(\d{2})\.png$/i.exec(baseName(f.name));
        if (!m) { invalid += 1; continue; }
        byIndex.set(m[1], f);
      }
      const frames = [];
      const missing = [];
      let width = 0;
      let height = 0;
      for (let i = 0; i < WEATHER_FRAME_COUNT; i += 1) {
        const name = `${String(i).padStart(2, "0")}.png`;
        const f = byIndex.get(String(i).padStart(2, "0"));
        if (!f) { missing.push(i); continue; }
        const b = Buffer.from(f.data);
        const size = pngSize(b);
        if (!size.width || !size.height) { invalid += 1; missing.push(i); continue; }
        if (!width) { width = size.width; height = size.height; }
        frames.push({ name, dataUrl: `data:image/png;base64,${b.toString("base64")}`, ...size });
      }
      if (frames.length !== WEATHER_FRAME_COUNT || missing.length) {
        return { count: files.length, partial: files.length, valid: frames.length, frames: null, missing, invalid };
      }
      return { count: 41, partial: 0, valid: 41, frames, width, height, missing: [] };
    };
    const hasWeatherKey = ["weather_icon_pos", "weather_icon_dir", "weather_dark_icon_dir"].some((k) => cfg[k] !== undefined);
    if (hasWeatherKey) {
      /* 完整度/能力诊断：Capability 口径来自 CorosLink `getWeatherCapability`（pos + dir），
         缺温度数字配对层不影响天气图标能力判定。 */
      const capability = getWeatherCapability({ width: dirScreen, config: cfg });
      if (cfg.weather_icon_dir !== undefined && !pos) {
        diag("WEATHER_CAPABILITY_PAIR_MISSING", "weather", "missing-image", "有 weather_icon_dir 但缺/解析不了 weather_icon_pos", { passthrough: true, capabilityActive: false });
      }
      if (pos) {
        const day = readFrames(cfg.weather_icon_dir);
        const night = readFrames(cfg.weather_dark_icon_dir);
        const dayConfigured = Boolean(toPath(cfg.weather_icon_dir));
        const nightConfigured = Boolean(toPath(cfg.weather_dark_icon_dir));
        const partial = Boolean(day?.partial || night?.partial);
        if (dayConfigured && day && !day.frames && !partial) {
          diag("WEATHER_FRAME_DIR_MISSING", "weather-day", "missing-image", `目录 ${toPath(cfg.weather_icon_dir)} 没有可用的 PNG 帧`, { passthrough: true });
        }
        if (nightConfigured && night && !night.frames && !partial) {
          diag("WEATHER_NIGHT_FRAME_DIR_MISSING", "weather-night", "missing-image", `目录 ${toPath(cfg.weather_dark_icon_dir)} 没有可用的 PNG 帧`, { passthrough: true });
        }
        if (partial) {
          diag("WEATHER_FRAME_COUNT_PARTIAL", "weather", "passthrough-readonly",
            `日间 ${day?.count || 0}/${WEATHER_FRAME_COUNT} 帧、夜间 ${night?.count || 0}/${WEATHER_FRAME_COUNT} 帧`, {
              dayCount: day?.count || 0, nightCount: night?.count || 0,
              dayValidFrames: day?.valid || 0, nightValidFrames: night?.valid || 0,
              dayMissing: day?.missing || [], nightMissing: night?.missing || [],
              passthrough: true, capabilityActive: Boolean(capability?.active),
            });
        }
        const host = components.find((c) => c.type === "number" && c.binding?.metric === "weather_temp")
          || components.find((c) => c.type === "number" && String(c.binding?.metric || "").startsWith("weather_"));
        if (partial) {
          importWarnings.push(`天气图标集不是 ${WEATHER_FRAME_COUNT} 帧（日间 ${day?.count || 0} / 夜间 ${night?.count || 0}）`
            + "：这是源包的部分覆盖，编辑器存不下没给的天气状态，这次按原样透传（画布不画）。");
        } else if (!day?.frames && !night?.frames) {
          /* 只有 pos + 空目录：不建模，交给透传（已记缺图诊断）。 */
        } else if (!host) {
          diag("WEATHER_PASSTHROUGH_NO_HOST", "weather", "config-only-passthrough",
            "有天气图标原图与位置，但缺少天气数字层（weather_temp_rect/font 配对）；仅保留源 config 透传", {
              passthrough: true, capabilityActive: Boolean(capability?.active),
              tempPairState, dayFrames: day?.frames?.length || 0, nightFrames: night?.frames?.length || 0,
            });
          importWarnings.push("天气图标集有原图，但这份表盘没有天气数字层 ⇒ 这次透传（编辑器画布不画）。");
        } else {
          const seed = Date.now();
          const iconSet = { kind: "weather" };
          if (day?.frames) {
            weatherIconArt.day = { id: importedWeatherId("day", seed), frames: day.frames, width: day.width, height: day.height };
            iconSet.day = { id: weatherIconArt.day.id };
            weatherConsumed.push("weather_icon_dir");
          }
          if (night?.frames) {
            weatherIconArt.night = { id: importedWeatherId("night", seed), frames: night.frames, width: night.width, height: night.height };
            iconSet.night = { id: weatherIconArt.night.id };
            weatherConsumed.push("weather_dark_icon_dir");
          }
          const size = Math.max(day?.height || 0, night?.height || 0) || 1;
          host.binding = { ...host.binding, showWeatherIcon: true };
          host.style = { ...host.style, iconSet, iconAt: { x: pos.x, y: pos.y, size } };
          weatherConsumed.push("weather_icon_pos");
          diag(day?.frames ? "WEATHER_MODELED" : "WEATHER_MODELED_NIGHT_ONLY", "weather", "modeled",
            `日间 ${day?.frames?.length || 0} 帧 / 夜间 ${night?.frames?.length || 0} 帧`, {
              capabilityActive: Boolean(capability?.active), tempPairState,
              dayFrames: day?.frames?.length || 0, nightFrames: night?.frames?.length || 0,
            });
          if (!day?.frames) importWarnings.push("只有夜间天气图标、没有日间帧：固件以日间目录为主，发布时只会输出天气数字。");
          else if (!night?.frames) importWarnings.push("只有日间天气图标、没有夜间帧：不补占位帧，夜间沿用日间或由固件处理。");
        }
      }
    }
  }

  /* 电量图标（FX-1520k）：官方键是 `battery_icon_pos` + `battery_icon_dir`（12 帧：
     00 充电 / 01 0% / 02…11 = 10%…100%）。以前只认 `battery_level_rect`（百分比数字），
     纯图标电量整层丢掉 ⇒「电池图标完全对不上」。帧按文件名排序后原样带回，编辑器入库。 */
  const batteryFrames = [];
  const batteryConsumed = [];
  let batteryIconComponent = null;
  /* FX-1967：电量百分比符号（`battery_level_percent_icon`，一个 PNG，无位置键）——
     固件把它贴在数字右侧；编辑器画布也要画同一张，否则「预览 72、表上 72%」。 */
  let batteryPercentArt = null;
  {
    /* FX-1520q：电量也有 selectable 控件槽家族（control_battery_icon_dir / _pos）。
       R3：源包同时留下空 control_* 占位键与有值的旧 battery_* 键；空值不算数。 */
    const batteryIconDirKey = pickValuedKey(cfg, ["control_battery_icon_dir", "battery_icon_dir"]);
    const batteryIconPosKey = pickValuedKey(cfg, ["control_battery_icon_pos", "battery_icon_pos"]);
    const dir = toPath(cfg[batteryIconDirKey]);
    const prefix = dir ? `${masterDir}/${dir}/` : "";
    const files = prefix
      ? list.filter((e) => String(e.name).startsWith(prefix) && /\.png$/i.test(String(e.name)))
        .sort((a, b) => baseName(a.name).localeCompare(baseName(b.name), "en", { numeric: true }))
      : [];
    const pos = shiftPair(parsePair(cfg[batteryIconPosKey]), originFor(batteryIconPosKey, mainOrigin));
    if (files.length && pos) {
      const first = pngSize(Buffer.from(files[0].data));
      if (first.width && first.height) {
        const comp = push("battery", {
          name: "电量",
          box: { x: pos.x, y: pos.y, w: first.width, h: first.height },
          binding: {
            showPercent: false, percent: 82, showIcon: true,
            states: Math.min(12, files.length),
            frameAssets: files.slice(0, 12).map((_, i) => `frame_${i}`),
            /* FX-1520q/s：源包的电量在控件槽家族里（control_battery_*) ⇒ 按同一家族写回。
               R3：只有实际选中的键属于 control_*（非空）才算 control 家族。 */
            ...(/^control_/.test(batteryIconDirKey || "") && /^control_/.test(batteryIconPosKey || "") ? { keyFamily: "control" } : {}),
          },
          /* 帧高写进 fontSize（**源机型 px**，随后由 scaleDesignCoords 统一换算到 800）：
             缩放只按它算（FX-1500 的 scale 口径），发布/预览同一套像素。 */
          style: {
            color: colorOf(cfg.battery_icon_color) || "#ffffff",
            fontSize: Math.round(first.height),
            /* FX-1520t：图标位置是**绝对**的（源包 battery_icon_pos），不再按盒子居中推。 */
            iconAt: { x: pos.x, y: pos.y, size: Math.round(first.height) },
          },
        });
        for (const f of files.slice(0, 12)) {
          const b = Buffer.from(f.data);
          batteryFrames.push({ name: baseName(f.name), dataUrl: `data:image/png;base64,${b.toString("base64")}`, ...pngSize(b) });
        }
        batteryIconComponent = comp;
        used.push(comp.id);
        /* V2-11：只有真的建成电量层才消费电量图标键；缺图/缺帧时保留透传。
           R3：若实际使用的是旧 battery_* 键（control_* 只是空占位），一并消费旧键。 */
        if (batteryIconDirKey) batteryConsumed.push(batteryIconDirKey);
        if (batteryIconPosKey) batteryConsumed.push(batteryIconPosKey);
        if (cfg.battery_icon_color !== undefined) batteryConsumed.push("battery_icon_color");
        if (files.length !== 12) {
          const missingFrames = Math.max(0, 12 - files.length);
          importWarnings.push(`电量图标帧数不是 12 帧（实际 ${files.length} 帧，缺 ${missingFrames} 帧）：只按现有帧建模，不补占位帧。`);
          diag("BATTERY_FRAME_COUNT_PARTIAL", "battery-icon", "modeled-partial",
            `${files.length}/12 帧`, { frameCount: files.length, missingFrames, passthrough: false });
        } else {
          diag("BATTERY_ICON_MODELED", "battery-icon", "modeled", "12/12 帧", { frameCount: 12, missingFrames: 0 });
        }
      }
    } else if (cfg[batteryIconDirKey] || cfg[batteryIconPosKey]) {
      if (!files.length) {
        unknown.push(`${batteryIconDirKey}（目录里没有 PNG 帧，跳过电量图标）`);
        diag("BATTERY_FRAMES_MISSING", "battery-icon", "missing-image", `目录 ${dir || "(空)"} 没有 PNG 帧`, { passthrough: true });
      } else {
        unknown.push(`${batteryIconPosKey}（解析不了，跳过电量图标）`);
        diag("BATTERY_POS_MISSING", "battery-icon", "missing-image", `${batteryIconPosKey} 解析不了`, { passthrough: true });
      }
    }
  }

  /* 电量百分比数字（只有没有图标帧时才单独成层；两者同时存在时图标优先，数字记为未导入） */
  {
    const batteryRectKey = pickValuedKey(cfg, ["control_battery_level_rect", "battery_level_rect"]);
    const rect = shiftRect(parseRect(cfg[batteryRectKey]), originFor(batteryRectKey, mainOrigin));
    /* FX-1520t：源包**同时**有图标和百分比时，两个都要 —— 以前只留图标，百分比整层丢。
       ⇒ 图标那层补上 showPercent + 百分比盒（图标位置已经记在 style.iconAt）。 */
    if (rect && batteryIconComponent) {
      /* 组件盒 = **百分比文字**的矩形；图标位置已经在 style.iconAt（绝对）里。 */
      batteryIconComponent.box = { x: rect.x, y: rect.y, w: rect.w, h: rect.h };
      batteryIconComponent.binding = {
        ...batteryIconComponent.binding,
        showPercent: true,
        ...(batteryIconComponent.style?.iconAt ? {} : {}),
      };
      const levelColorKey = nonEmptyKey(cfg, ["control_battery_level_font_color", "battery_level_font_color"])
        || definedKey(cfg, ["control_battery_level_font_color", "battery_level_font_color"]);
      const levelColorRaw = levelColorKey ? cfg[levelColorKey] : undefined;
      batteryIconComponent.style = {
        ...batteryIconComponent.style,
        ...(rect.flags ? alignStyleOf(rect.flags) : {}),
        ...(colorOf(levelColorRaw) ? { color: colorOf(levelColorRaw) } : {}),
        /* FX-1520y：源包把颜色写成空值 ⇒ 编译别补白色（图标+百分比这条路径以前漏了）。 */
        ...(levelColorKey !== null && String(levelColorRaw ?? "").trim() === "" ? { colorUnset: true } : {}),
      };
      const levelFontKey = pickValuedKey(cfg, ["control_battery_level_font", "battery_level_font"]);
      const levelFont = fontFor(cfg[levelFontKey], "digits", "电量字模");
      if (levelFont) {
        if (fontSizeOf(levelFont)) batteryIconComponent.style.fontSize = fontSizeOf(levelFont);
        /* FX-1969：图标 + 百分比同时存在时，百分比也必须挂上**源字模**。
           以前只抄了 fontSize、没挂 officialFont ⇒ 画布用默认 `df_03` 巨型字模，
           截图里就是一颗巨大的「62」。 */
        batteryIconComponent.style = {
          ...batteryIconComponent.style,
          officialFont: { id: levelFont.id, kind: levelFont.kind, name: levelFont.name, source: "zip-import", mask: levelFont.mask === true, sourceDir: levelFont.sourceDir },
          fontSource: "custom",
          fontId: `f_${batteryIconComponent.id}`,
        };
      }
      /* R3：已真正建模三组键（旧 rect/font/color）→ 标记消费，避免再被原样透传覆盖。 */
      batteryConsumed.push(...[batteryRectKey, levelFontKey, levelColorKey].filter(Boolean));
    }
    if (rect && !batteryIconComponent) {
      const batteryFontKey = pickValuedKey(cfg, ["control_battery_level_font", "battery_level_font"]);
      const f = fontFor(cfg[batteryFontKey], "digits", "电量字模");
      const levelColorKey = nonEmptyKey(cfg, ["control_battery_level_font_color", "battery_level_font_color"])
        || definedKey(cfg, ["control_battery_level_font_color", "battery_level_font_color"]);
      const levelColorRaw = levelColorKey ? cfg[levelColorKey] : undefined;
      const comp = push("battery", {
        name: "电量", box: rect,
        binding: { showPercent: true, percent: 82, showIcon: false, ...(/^control_/.test(batteryRectKey || "") ? { keyFamily: "control" } : {}) },
        style: {
          color: colorOf(levelColorRaw) || "#ffffff",
          ...(levelColorKey !== null && String(levelColorRaw ?? "").trim() === "" ? { colorUnset: true } : {}),
          ...(fontSizeOf(f) ? { fontSize: fontSizeOf(f) } : {}),
          ...(rect.flags ? alignStyleOf(rect.flags) : {}),
        },
      });
      if (f) comp.style = { ...comp.style, officialFont: { id: f.id, kind: f.kind, name: f.name, source: "zip-import", mask: f.mask === true, sourceDir: f.sourceDir }, fontSource: "custom", fontId: `f_${comp.id}` };
      used.push(comp.id);
      batteryConsumed.push(...[batteryRectKey, batteryFontKey, levelColorKey].filter(Boolean));
    } else if (rect && batteryIconComponent) {
      /* 图标 + 百分比已合在同一层（R3：不再是「未导入」，也不记成 unknown 占位）。 */
    } else if (batteryRectKey && String(cfg[batteryRectKey] ?? "").trim()) {
      unknown.push(`${batteryRectKey}（解析不了）`);
    }

    /* FX-1967：百分比符号原图（`battery_level_percent_icon` / control 家族同名键）。 */
    const pctKey = pickValuedKey(cfg, ["control_battery_level_percent_icon", "battery_level_percent_icon"]);
    const pctPath = toPath(cfg[pctKey]);
    if (pctPath) {
      const entry = byName.get(`${masterDir}/${pctPath}`);
      if (entry) {
        const bytes = Buffer.from(entry.data);
        const size = pngSize(bytes);
        if (size.width && size.height) {
          batteryPercentArt = { dataUrl: `data:image/png;base64,${bytes.toString("base64")}`, width: size.width, height: size.height };
        } else {
          unknown.push(`${pctKey}（不是有效 PNG）`);
        }
      } else {
        unknown.push(`${pctKey}（包里没有这张 PNG）`);
      }
    }
  }

  /* FX-1969：其它固定读数的百分号（真实 Vertix 包 `stamina_percent_icon`）——
     和电量百分比同一套画法，避免「体能 8200」这种明显不一致。 */
  const metricPercentArt = {};
  for (const [metric, key] of [["stamina", "stamina_percent_icon"], ["stress", "stress_percent_icon"], ["sleep_score", "sleep_score_percent_icon"]]) {
    const value = toPath(cfg[key]);
    if (!value) continue;
    const entry = byName.get(`${masterDir}/${value}`);
    if (!entry) continue;
    const bytes = Buffer.from(entry.data);
    const size = pngSize(bytes);
    if (!size.width || !size.height) continue;
    metricPercentArt[metric] = { dataUrl: `data:image/png;base64,${bytes.toString("base64")}`, width: size.width, height: size.height };
  }

  /* FX-1967（站长 2026-12-04「久坐这一层也要建模」）：
     官方久坐 = `sedentary_icon_dir`（7 帧）+ `sedentary_icon_pos`。
     以前只透传：表上对，编辑器里看不到/改不了。这里建一个 `status_sedentary` 层，
     帧同时存进 `stateFrameFills.sedentary`（画布与发布共用这条既有通道）。 */
  let sedentaryFillFrames = [];
  {
    const dirRaw = String(cfg.sedentary_icon_dir || "").trim();
    const dir = toPath(dirRaw);
    const pos = shiftPair(parsePair(cfg.sedentary_icon_pos), originFor("sedentary_icon_pos", mainOrigin));
    if (dir && pos) {
      const prefix = `${masterDir}/${dir}/`;
      const files = list
        .filter((e) => String(e.name).startsWith(prefix) && /\.png$/i.test(String(e.name)))
        .sort((a, b) => baseName(a.name).localeCompare(baseName(b.name), "en", { numeric: true }));
      const frames = [];
      let fw = 0;
      let fh = 0;
      for (const f of files) {
        const b = Buffer.from(f.data);
        const size = pngSize(b);
        if (!size.width || !size.height) continue;
        if (!fw) { fw = size.width; fh = size.height; }
        frames.push(`data:image/png;base64,${b.toString("base64")}`);
      }
      if (frames.length >= 7) {
        const comp = push("number", {
          name: "久坐",
          box: { x: pos.x, y: pos.y, w: fw, h: fh },
          binding: { metric: "status_sedentary", statusSample: 0, sourceSedentaryDir: dirRaw },
          style: { iconSet: { kind: "status_sedentary", states: { sedentary: { id: "wi_sedentary_import" } } } },
        });
        sedentaryFillFrames = frames.slice(0, 7);
        /* 目录里的 PNG 要随包带走（发布时直接引用源目录）。 */
        timeSourceDirs.add(dir);
        used.push(comp.id);
        importWarnings.push("久坐层按源包 7 帧导入；样式切换只影响画布，导出仍按源包目录。");
      } else if (files.length) {
        importWarnings.push(`${dir} 的久坐图标只有 ${frames.length} 帧（固件要 7 帧）⇒ 这层按原样透传，画布不画。`);
      }
    }
  }
  /* FX-1970（站长 2026-12-04「还是叠字」）：官方图表页 = 多页图标**共用同一块位置**，
     以前全部透传 ⇒ 十来个图标叠成一坨（SUNRISE 糊成一团）。
     这里把「太阳页」建成一个**仅画布**的图表层（previewOnly）：曲线 + SUNRISE 图标 +
     06:24；导出仍按源包 chart_* 透传（不重写固件语义）。 */
  let chartSunArt = null;
  {
    const chartRect = shiftRect(parseRect(cfg.chart_rect), originFor("chart_rect", mainOrigin));
    const hourRect = shiftRect(parseRect(cfg.chart_sunrise_hour_rect), originFor("chart_sunrise_hour_rect", mainOrigin));
    const minuteRect = shiftRect(parseRect(cfg.chart_sunrise_minute_rect), originFor("chart_sunrise_minute_rect", mainOrigin));
    const sunrisePos = shiftPair(parsePair(cfg.chart_sunrise_icon_pos), originFor("chart_sunrise_icon_pos", mainOrigin));
    const anglePos = shiftPair(parsePair(cfg.chart_sun_angle_icon_pos), originFor("chart_sun_angle_icon_pos", mainOrigin));
    const readArt = (key) => {
      const rel = toPath(cfg[key]);
      if (!rel) return null;
      const entry = byName.get(`${masterDir}/${rel}`);
      if (!entry) return null;
      const bytes = Buffer.from(entry.data);
      const size = pngSize(bytes);
      if (!size.width || !size.height) return null;
      return { dataUrl: `data:image/png;base64,${bytes.toString("base64")}`, width: size.width, height: size.height };
    };
    const sunriseArt = readArt("chart_sunrise_icon");
    const angleArt = readArt("chart_sun_angle_icon");
    const colonArt = readArt("chart_colon_icon");
    const pointArt = readArt("chart_point_icon");
    const font = cfg.chart_sunrise_font ? fontFor(cfg.chart_sunrise_font, "digits", "图表字模") : null;
    if (chartRect && hourRect && minuteRect && font && (sunriseArt || angleArt)) {
      const k = dirScreen && dirScreen !== 800 ? 800 / dirScreen : 1;
      const rect800 = (r) => ({ x: r.x * k, y: r.y * k, w: r.w * k, h: r.h * k });
      const pos800 = (p) => (p ? { x: p.x * k, y: p.y * k } : null);
      const icon = (art, pos) => (art && pos ? { ...pos800(pos), size: Math.max(1, Math.round(art.height * k)), width: Math.round(art.width * k), height: Math.round(art.height * k) } : null);
      /* 组件盒：曲线区 + 日出时间 + SUNRISE 图标（源 px，稍后由 scaleDesignCoords 统一缩放）。 */
      const xs = [chartRect.x, chartRect.x + chartRect.w, hourRect.x, minuteRect.x + minuteRect.w, sunrisePos?.x || chartRect.x];
      const ys = [chartRect.y, chartRect.y + chartRect.h, hourRect.y, minuteRect.y + minuteRect.h, sunrisePos?.y || chartRect.y];
      const box = {
        x: Math.min(...xs), y: Math.min(...ys),
        w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys),
      };
      const comp = push("number", {
        name: "图表（太阳）",
        box,
        binding: { metric: "chart_page", chartPage: "sun", previewOnly: true },
        style: {
          color: "#ffffff",
          ...(fontSizeOf(font) ? { fontSize: fontSizeOf(font) } : {}),
          sourceChart: {
            hourRect: rect800(hourRect),
            minuteRect: rect800(minuteRect),
            curveRect: rect800(chartRect),
            hourText: "06",
            minuteText: "24",
            upperColor: colorOf(cfg.chart_curves_upper_color) || "#ff5500",
            lowerColor: colorOf(cfg.chart_curves_lower_color) || "#555555",
            lineWidth: Math.max(1, Math.round((Number(cfg.chart_curves_width) || 9) * k)),
            sunriseIcon: icon(sunriseArt, sunrisePos),
            angleIcon: icon(angleArt, anglePos),
            colonIcon: colonArt
              ? {
                x: Math.round(((hourRect.x + hourRect.w + minuteRect.x) / 2 - colonArt.width / 2) * k),
                y: Math.round((hourRect.y + (hourRect.h - colonArt.height) / 2) * k),
                width: Math.round(colonArt.width * k),
                height: Math.round(colonArt.height * k),
              }
              : null,
            pointIcon: pointArt
              ? (() => {
                /* 曲线上的取样点（官方是一个白点，没有自己的 pos 键）：按二次曲线 20% 处落点。 */
                const t = 0.2;
                const x0 = chartRect.x;
                const x1 = chartRect.x + chartRect.w / 2;
                const x2 = chartRect.x + chartRect.w;
                const y0 = chartRect.y + chartRect.h * 0.88;
                const y1 = chartRect.y + chartRect.h * 0.02;
                const px = (1 - t) ** 2 * x0 + 2 * (1 - t) * t * x1 + t ** 2 * x2;
                const py = (1 - t) ** 2 * y0 + 2 * (1 - t) * t * y1 + t ** 2 * y0;
                return {
                  x: Math.round((px - pointArt.width / 2) * k),
                  y: Math.round((py - pointArt.height / 2) * k),
                  width: Math.round(pointArt.width * k),
                  height: Math.round(pointArt.height * k),
                };
              })()
              : null,
          },
        },
      });
      comp.style = { ...comp.style, officialFont: { id: font.id, kind: font.kind, name: font.name, source: "zip-import", mask: font.mask === true, sourceDir: font.sourceDir }, fontSource: "custom", fontId: `f_${comp.id}` };
      used.push(comp.id);
      chartSunArt = { sunrise: sunriseArt, angle: angleArt, colon: colonArt, point: pointArt };
      importWarnings.push("图表页按源包「太阳页」建模（画布显示 SUNRISE 06:24）；导出仍按 chart_* 原样透传。");
    }
  }

  /* 指针时钟（FX-1520k）：`time_hour_icon` / `time_minute_icon` / `time_second_icon`
     + `time_center_pos`（轴心，缺省屏心）。以前这四类键全在 unknownKeys 里 ⇒ 导入后根本没有指针，
     或者只剩一个默认 140 号字的“秒”。这里建成一个 analog 组件，并把**原包的手部 PNG**带回去
     （编辑器存本机素材，预览与发布都用原图，不拿默认 baton 冒充）。 */
  const handArt = {};
  for (const [role, key] of [["hour", "time_hour_icon"], ["minute", "time_minute_icon"], ["second", "time_second_icon"], ["center1", "time_center_polygon_icon1"], ["cap", "time_center_polygon_icon2"]]) {
    const p = toPath(cfg[key]);
    if (!p) continue;
    const e = byName.get(`${masterDir}/${p}`);
    if (!e) { unknown.push(`${key}（包里没有这张 PNG）`); continue; }
    const b = Buffer.from(e.data);
    const size = pngSize(b);
    if (!size.width || !size.height) { unknown.push(`${key}（不是有效 PNG）`); continue; }
    handArt[role] = { dataUrl: `data:image/png;base64,${b.toString("base64")}`, width: size.width, height: size.height, screen: dirScreen };
  }
  let analogComponent = null;
  /* FX-1520k：**任意一根**手部存在就建 analog 层；缺的针用 showHour/showMinute/showSecond 关掉。
     以前只有「时分都齐」才建，只有秒针的 26/400 份包会整层丢掉；也不能硬画三针（会多两根默认针）。 */
  if (handArt.hour || handArt.minute || handArt.second) {
    const center = parsePair(cfg.time_center_pos) || { x: Math.round(dirScreen / 2), y: Math.round(dirScreen / 2) };
    const boxSize = Math.round(dirScreen * 0.9);
    /* 默认 baton 的尺寸也尽量贴近原图：拿分钟针（没有就用时针）的半高当针长比例。 */
    const ref = handArt.minute || handArt.hour || handArt.second;
    const baseLen = ref === handArt.minute ? 0.39 : ref === handArt.hour ? 0.25 : 0.43;
    const handScale = Math.max(0.4, Math.min(2, Math.round(((ref.height / 2) / (baseLen * dirScreen)) * 100) / 100));
    analogComponent = push("analog", {
      name: "指针时钟",
      box: { x: center.x - boxSize / 2, y: center.y - boxSize / 2, w: boxSize, h: boxSize },
      binding: {
        showHour: !!handArt.hour, showMinute: !!handArt.minute, showSecond: !!handArt.second,
        handScale, handStyle: "baton",
      },
      style: {
        color: "#ffffff", secondColor: colorOf(cfg.time_second_icon_color) || "#51e0b5", capColor: "#ffffff",
        /* V2-12：源包没有 center1/center2 任何一层时不能默认补圆盖；有原图才保留。 */
        showCenter: Boolean(handArt.center1 || handArt.cap),
        /* 手部引用先写标记；编辑器把 dataUrl 存成本机素材后改写成 assetId。 */
        hands: Object.fromEntries(Object.entries(handArt).map(([role, art]) => [role, { importRole: role, screen: art.screen, width: art.width, height: art.height }])),
      },
    });
    used.push(analogComponent.id);
  }

  /* FX-1520m：状态图标（蓝牙 / 勿扰）。官方键 = `*_icon_pos` + `*_icon` / `*_off_icon`，
     两张 PNG 由固件按状态贴；我们存原图与位置（预览画当前状态那一帧）。 */
  const stateIconArt = {};
  const stateConsumed = [];
  for (const [kind, posKey, onKey, offKey, modeKey, label] of [
    ["bluetooth", "bluetooth_icon_pos", "bluetooth_icon", "bluetooth_off_icon", "airplane_icon", "蓝牙"],
    ["no_disturb", "no_disturb_icon_pos", "no_disturb_icon", "no_disturb_off_icon", "sleep_mode_icon", "勿扰"],
  ]) {
    const pos = shiftPair(parsePair(cfg[posKey]), originFor(posKey, mainOrigin));
    const modeSlot = kind === "bluetooth" ? "airplane" : "sleep";
    if (!pos) {
      if (cfg[onKey] || cfg[offKey] || cfg[modeKey] || cfg[`${kind}_on_icon`]) {
        diag("STATE_ICON_POS_MISSING", `state-${kind}`, "missing-image", `${posKey} 缺失/解析不了`, { passthrough: true });
      }
      continue;
    }
    const frames = {};
    const referenced = [["on", onKey], ["off", offKey], [modeSlot, modeKey]];
    for (const [slot, key] of referenced) {
      const value = toPath(cfg[key]) || (slot === "on" ? toPath(cfg[`${kind}_on_icon`]) : "");
      if (!value) continue;
      const e = byName.get(`${masterDir}/${value}`);
      if (!e) {
        diag("STATE_ICON_SOURCE_MISSING", `state-${kind}`, "missing-image", `${key}=${value} 在源包里找不到`, { passthrough: true });
        continue;
      }
      const b = Buffer.from(e.data);
      const size = pngSize(b);
      if (!size.width || !size.height) {
        diag("STATE_ICON_SOURCE_MISSING", `state-${kind}`, "missing-image", `${key}=${value} 不是有效 PNG`, { passthrough: true });
        continue;
      }
      frames[slot] = { dataUrl: `data:image/png;base64,${b.toString("base64")}`, width: size.width, height: size.height, screen: dirScreen, assetId: String(e.name) };
    }
    const hasPair = Boolean(frames.on || frames.off);
    if (!hasPair) {
      if (frames[modeSlot] || cfg[modeKey] || cfg[onKey] || cfg[offKey]) {
        diag("STATE_ICON_PAIR_MISSING", `state-${kind}`, "missing-image",
          `只有模式位/缺 on/off 配对（on=${frames.on ? 1 : 0} off=${frames.off ? 1 : 0} ${modeSlot}=${frames[modeSlot] ? 1 : 0}）；不建层、不写占位图，保留源键透传`,
          { passthrough: true, slots: Object.keys(frames) });
      }
      continue;
    }
    if (!frames.on || !frames.off) {
      diag("STATE_ICON_PARTIAL_PAIR", `state-${kind}`, "modeled-partial",
        `缺 ${frames.on ? "off" : "on"} 帧；只建模现有帧，不写占位图`, { missingSlots: frames.on ? ["off"] : ["on"] });
    }
    const w = Math.max(frames.on?.width || 0, frames.off?.width || 0, frames[modeSlot]?.width || 0) || 40;
    const h = Math.max(frames.on?.height || 0, frames.off?.height || 0, frames[modeSlot]?.height || 0) || 40;
    const comp = push("stateIcon", {
      name: label,
      box: { x: pos.x, y: pos.y, w, h },
      binding: { kind, state: 0, frames: Object.fromEntries(Object.entries(frames).map(([slot, art]) => [slot, { importRole: slot, screen: art.screen, width: art.width, height: art.height, assetId: art.assetId }])) },
      style: {},
    });
    stateIconArt[kind] = frames;
    used.push(comp.id);
    stateConsumed.push(posKey);
    if (frames.on) { stateConsumed.push(onKey); if (cfg[`${kind}_on_icon`] !== undefined) stateConsumed.push(`${kind}_on_icon`); }
    if (frames.off) stateConsumed.push(offKey);
    if (frames[modeSlot]) stateConsumed.push(modeKey);
    diag("STATE_ICON_MODELED", `state-${kind}`, "modeled",
      `槽位顺序 on/off${frames[modeSlot] ? `/${modeSlot}` : ""}：${Object.keys(frames).join(",")}`,
      { slots: Object.keys(frames), order: kind === "bluetooth" ? ["on", "off", "airplane"] : ["on", "off", "sleep"] });
  }

  /* 目标进度（FX-1520k）：官方两套写法 ——
     · `kcal_progress_arc` / `exercise_progress_arc`：`{cx,cy,rx,ry,起角,终角,描边,背景}`；
     · `kcal_progress_rect` / `exercise_progress_rect`：`{x0,y0,x1,y1,方向}`（条形）。
     颜色分别是 `_arc_color` / `_color`。我们的 progress 组件编译时写的就是同一组键，
     所以导入能原样往返。 */
  const progressSpecs = [
    ["kcal", "calories", "卡路里进度"],
    ["exercise", "exercise", "运动时长进度"],
  ];
  for (const [prefix, target, label] of progressSpecs) {
    const arc = String(cfg[`${prefix}_progress_arc`] || "").trim();
    const progressRectKey = `${prefix}_progress_rect`;
    const rect = shiftRect(parseRect(cfg[progressRectKey]), originFor(progressRectKey, mainOrigin));
    if (!arc && !rect) {
      if (cfg[`${prefix}_progress_rect`]) unknown.push(`${prefix}_progress_rect（解析不了）`);
      continue;
    }
    if (arc) {
      const nums = /^\{\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(\d+)\s*\}$/.exec(arc);
      if (!nums) { unknown.push(`${prefix}_progress_arc（解析不了）`); continue; }
      const [, cx, cy, rx, ry, startDeg, endDeg, thick, bg] = nums.map((n) => Number(n));
      const box = { x: cx - rx, y: cy - ry, w: Math.max(1, rx * 2), h: Math.max(1, ry * 2) };
      const comp = push("progress", {
        name: label, box,
        /* FX-1520y：源包的描边宽是**设备 px**（实测 390 屏写 5）——设计稿是 800 母版，
           这里换算成母版 px，编译按目标屏缩回去才与源逐字节相同。 */
        binding: { kind: "arc", target, startDeg, endDeg, thickness: Math.max(1, Math.round(thick * (800 / dirScreen))), drawRemaining: bg !== 0 },
        style: { color: colorOf(cfg[`${prefix}_progress_arc_color`]) || colorOf(cfg[`${prefix}_progress_color`]) || "#ff6a2b", trackColor: "#333333" },
      });
      used.push(comp.id);
      continue;
    }
    /* rect 的第 5 段是**填充方向**（不是文字对齐）：left|vcenter / right|vcenter / hcenter|top|bottom。 */
    const raw = String(cfg[`${prefix}_progress_rect`] || "");
    const flags = (/,[^{}]*$/.exec(raw) || [""])[0].toLowerCase();
    const fillDirection = /left/.test(flags) ? "leftToRight"
      : /right/.test(flags) ? "rightToLeft"
        : /top/.test(flags) ? "topDown" : "bottomUp";
    const comp = push("progress", {
      name: label, box: rect,
      binding: { kind: "bar", target, fillDirection },
      style: { color: colorOf(cfg[`${prefix}_progress_color`]) || "#ff6a2b", trackColor: "#333333" },
    });
    used.push(comp.id);
  }

  /* FX-1532：日期字模的用途按帧数判（见下方注释）。 */
  /* V2-09：先数帧再登记字体用途 —— 12 帧月份标签不能先登记成一份永不被引用的 digits（旧实现留下假 digits 字模）。 */
  const dateFontFor = (dirValue, part, label) => {
    if (part === "week") return fontFor(dirValue, "week", label);
    if (part !== "month") return fontFor(dirValue, "digits", label);
    let dir = toPath(dirValue);
    if (!dir) return null;
    if (/^\d+$/.test(dir) && list.some((e) => String(e.name || "").startsWith(`${masterDir}/fonts/${dir}/`))) dir = `fonts/${dir}`;
    const count = framesOfGroup(list, masterDir, dir).length;
    if (count === 12) return fontFor(dirValue, "month", label);
    if (count === 7) return fontFor(dirValue, "week", label);
    return fontFor(dirValue, "digits", label);
  };

  /* 日期：原包把「月 / 日 / 星期」拆成独立 rect；分别导入，不用 monthDay 假装成一层。
     语言块按 chinese → english → 其它已支持语言 的顺序取第一套有字段的。 */
  const dateParts = [];
  {
    /* FX-1968：CorosLink 会把「月份标签」的**实际显示矩形**写在 config 顶部注释里，
       而正式键 `english_date_month_rect` 常写成零尺寸（`{129,94,129,94,...}`）。
       以前只读正式键 ⇒ 月份层变成 1×1、画布上不跟着 DEC 的位置走。
       这里解析注释仅用于**画布显示盒**；导出仍按源键（零尺寸）写回。 */
    const monthLabelBoxes = {};
    try {
      const rawCfgText = Buffer.from(cfgEntry.data).toString("utf8");
      for (const line of rawCfgText.split(/\r?\n/)) {
        const head = /^\s*\/\/\s*CorosLink month labels:\s*(.+)$/.exec(line);
        if (!head) continue;
        for (const m of head[1].matchAll(/([a-z_]+)=\{\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)(?:\s*,\s*([^}]*))?\}/gi)) {
          monthLabelBoxes[m[1]] = {
            x: Number(m[2]), y: Number(m[3]),
            w: Math.max(1, Number(m[4]) - Number(m[2])), h: Math.max(1, Number(m[5]) - Number(m[3])),
            ...(String(m[6] || "").trim() ? { flags: String(m[6]).trim() } : {}),
          };
        }
      }
    } catch { /* 注释解析失败不影响正式键 */ }
    /* FX-1969：默认按**english**优先（CorosLink 的画布默认英文）；源包没有英文才退回其它语言。
       以前 chinese 排第一，同一块表盘在编辑器里显示「周五/十一月」，Link 显示 FRI/DEC。 */
    const languages = ["english", "chinese", "chinese_tw", "germany", "spanish", "french", "japanese", "thai", "polish", "portugal", "italian", "korean", "russian"];
    const keysFor = (base, part) => {
      const plain = `${base}_${part}`;
      const control = `control_${base}_${part}`;
      const has = (suffix) => cfg[`${plain}_${suffix}`] !== undefined || cfg[`${control}_${suffix}`] !== undefined;
      if (!has("rect")) return null;
      return {
        rectKey: cfg[`${plain}_rect`] !== undefined ? `${plain}_rect` : `${control}_rect`,
        fontKey: has("font") ? (cfg[`${plain}_font`] !== undefined ? `${plain}_font` : `${control}_font`) : null,
        colorKey: has("font_color") ? (cfg[`${plain}_font_color`] !== undefined ? `${plain}_font_color` : `${control}_font_color`) : null,
      };
    };
    /* FX-1520t：每种语言的星期/月份各有**自己的字模**（源包实测 english=group-11、chinese=group-12）。
       只登记第一种会让英文表上显示中文/模板字形 —— 这里按语言各记一份，编译/发布逐语言出字库。 */
    const langFonts = {};
    /* FX-1520u：每种语言的 rect / 颜色也可能不同（源包逐语言各写一份）—— 以前只留主语言那一份。 */
    const langRects = {};
    const langRectsControl = {};
    const langColors = {};
    const langColorUnset = {};
    const langRectBlank = {};
    const langRectRaw = {};
    const langColorsControl = {};
    const langColorUnsetControl = {};
    outer: for (const language of languages) {
      const base = `${language}_date`;
      const parts = [];
      for (const [part, label, bindingPart] of [["month", "月份", "month"], ["day", "日", "day"], ["week", "星期", "weekday"]]) {
        const k = keysFor(base, part);
        if (!k) continue;
        const rect = shiftRect(parseRect(cfg[k.rectKey]), originFor(k.rectKey, mainOrigin));
        if (!rect) continue;
        /* FX-1532：月份有两种写法 —— 数字（10 帧，和"日"同一套字模）/ 文字标签（12 帧）。
           用途要跟**帧数**走，不能一律当 "month"（否则数字月份会被判"用途不匹配"、样式丢失）。 */
        const f = dateFontFor(cfg[k.fontKey], part, `${label}字模`);
        if (f) {
          const roleKey = part === "week" ? "week" : part === "month" ? "month" : "day";
          langFonts[roleKey] = { ...(langFonts[roleKey] || {}), [language]: { id: f.id, kind: f.kind, name: f.name, source: "zip-import", mask: f.mask === true, sourceDir: f.sourceDir, fontSize: fontSizeOf(f) || null } };
        }
        {
          const roleKey = part === "week" ? "week" : part === "month" ? "month" : "day";
          const zeroMain = isDegenerateRect(cfg[k.rectKey]);
          const rectTarget = /^control_/.test(k.rectKey) ? langRectsControl : langRects;
          rectTarget[roleKey] = { ...(rectTarget[roleKey] || {}), [language]: { x: rect.x, y: rect.y, w: zeroMain ? 0 : rect.w, h: zeroMain ? 0 : rect.h, ...(zeroMain ? { zero: true } : {}), ...(rect.flags ? alignStyleOf(rect.flags) : {}) } };
          const cMain = colorOf(cfg[k.colorKey]);
          const colorTarget = /^control_/.test(k.colorKey || "") ? langColorsControl : langColors;
          if (cMain) colorTarget[roleKey] = { ...(colorTarget[roleKey] || {}), [language]: cMain };
        }
        const dateFamily = /^control_/.test(k.rectKey) ? "control" : "";
        /* FX-1968：月份零尺寸键 + 注释里的真实矩形 ⇒ 画布用注释矩形（编辑/预览对齐 Link）。 */
        const zeroMain = isDegenerateRect(cfg[k.rectKey]);
        const commentBox = part === "month" && zeroMain ? monthLabelBoxes[language] : null;
        const displayBox = commentBox
          ? { x: commentBox.x, y: commentBox.y, w: commentBox.w, h: commentBox.h, ...(commentBox.flags ? { flags: commentBox.flags } : {}) }
          : rect;
        const comp = push("date", {
          name: label, box: displayBox,
          binding: { part: bindingPart, language, ...(bindingPart === "month" ? { monthFormat: f && f.kind === "month" ? "labels" : "digits" } : {}), ...(dateFamily ? { keyFamily: dateFamily } : {}) },
          style: {
            color: colorOf(cfg[k.colorKey]) || "#ffffff",
            ...(k.colorKey && String(cfg[k.colorKey] || "").trim() === "" ? { colorUnset: true } : {}),
            ...(fontSizeOf(f) ? { fontSize: fontSizeOf(f) } : {}),
            ...(rect.flags ? alignStyleOf(rect.flags) : {}),
            ...(commentBox?.flags ? alignStyleOf(commentBox.flags) : {}),
          },
        });
        if (f) comp.style = { ...comp.style, officialFont: { id: f.id, kind: f.kind, name: f.name, source: "zip-import", mask: f.mask === true, sourceDir: f.sourceDir }, fontSource: "custom", fontId: `f_${comp.id}` };
        used.push(comp.id);
        parts.push({ comp, base, part });
      }
      if (parts.length) {
        /* FX-1520t：把**所有语言**的星期/月份字模都收进来（源包逐语言各一套：
           english=group-11、chinese=group-12…），主语言的 rect 仍作为组件盒。 */
        for (const language2 of languages) {
          const base2 = `${language2}_date`;
          for (const [part2, role2] of [["week", "week"], ["month", "month"], ["day", "day"]]) {
            const k2 = keysFor(base2, part2);
            if (!k2) continue;
            /* FX-1520y：源包个别矩形是坏的（实测 `{87,240,201,2930` 缺右括号）——
               解析出来的值一定和源不同 ⇒ 原样留一份，编译照抄（解析失败也照抄）。 */
            if (k2.rectKey && !/^\{[^{}]*\}$/.test(String(cfg[k2.rectKey]))) {
              langRectRaw[role2] = { ...(langRectRaw[role2] || {}), [language2]: String(cfg[k2.rectKey]) };
            }
            const rect2 = shiftRect(parseRect(cfg[k2.rectKey]), originFor(k2.rectKey, mainOrigin));
            if (rect2) {
              const zero2 = isDegenerateRect(cfg[k2.rectKey]);
              const scanTarget = /^control_/.test(k2.rectKey) ? langRectsControl : langRects;
              scanTarget[role2] = {
                ...(scanTarget[role2] || {}),
                [language2]: { x: rect2.x, y: rect2.y, w: zero2 ? 0 : rect2.w, h: zero2 ? 0 : rect2.h, ...(zero2 ? { zero: true } : {}), ...(rect2.flags ? alignStyleOf(rect2.flags) : {}) },
              };
            }
            if (k2.rectKey && cfg[k2.rectKey] !== undefined && String(cfg[k2.rectKey]).trim() === "") {
              langRectBlank[role2] = { ...(langRectBlank[role2] || {}), [language2]: true };
            }
            const color2 = colorOf(cfg[k2.colorKey]);
            const colorTarget2 = /^control_/.test(k2.colorKey || "") ? langColorsControl : langColors;
            if (color2) colorTarget2[role2] = { ...(colorTarget2[role2] || {}), [language2]: color2 };
            else if (k2.colorKey && String(cfg[k2.colorKey] || "").trim() === "") {
              langColorUnset[role2] = { ...(langColorUnset[role2] || {}), [language2]: true };
            }
            const fontKey2 = k2?.fontKey;
            if (!fontKey2) continue;
            const f2 = dateFontFor(cfg[fontKey2], part2, `${part2 === "week" ? "星期" : "月份"}字模`);
            if (!f2) continue;
            langFonts[role2] = {
              ...(langFonts[role2] || {}),
              [language2]: { id: f2.id, kind: f2.kind, name: f2.name, source: "zip-import", mask: f2.mask === true, sourceDir: f2.sourceDir, fontSize: fontSizeOf(f2) || null },
            };
          }
        }
        for (const item of parts) {
          const roleKey = item.part === "week" ? "week" : item.part === "month" ? "month" : "day";
          const roleFonts = langFonts[roleKey];
          const roleRects = langRects[roleKey];
          const roleColors = langColors[roleKey];
          const roleColorUnset = langColorUnset[roleKey];
          item.comp.style = {
            ...item.comp.style,
            /* 2026-12-15：统一写成 role 嵌套形态 `{week:{english,chinese…}}`（DesignFontExport /
               ImportSourceAssets / 网页 ensureOfficialFonts 都按这份契约读）；以前写成扁平
               `{english,chinese…}` ⇒ 多语言星期/月份字模找不到源帧，全语言都用了英文那套字模。 */
            ...(roleFonts && Object.keys(roleFonts).length ? { langFonts: { [roleKey]: roleFonts } } : {}),
            ...(roleRects && Object.keys(roleRects).length ? { langRects: roleRects } : {}),
            ...(langRectsControl[roleKey] && Object.keys(langRectsControl[roleKey]).length ? { langRectsControl: langRectsControl[roleKey] } : {}),
            ...(langColorsControl[roleKey] && Object.keys(langColorsControl[roleKey]).length ? { langColorsControl: langColorsControl[roleKey] } : {}),
            ...(roleColors && Object.keys(roleColors).length ? { langColors: roleColors } : {}),
            ...(roleColorUnset && Object.keys(roleColorUnset).length ? { langColorUnset: roleColorUnset } : {}),
            ...(langRectBlank[roleKey] && Object.keys(langRectBlank[roleKey]).length ? { langRectBlank: langRectBlank[roleKey] } : {}),
            ...(langRectRaw[roleKey] && Object.keys(langRectRaw[roleKey]).length
              ? {
                langRectRaw: langRectRaw[roleKey],
                /* FX-1520y：坏矩形"原样照抄"只在**这一层没被编辑过**时成立 ——
                   记下导入时的盒子，编译端比对；用户挪过这一层就按算出来的值写。 */
                langRawGuard: { x: item.comp.box.x, y: item.comp.box.y, w: item.comp.box.w, h: item.comp.box.h },
              }
              : {}),
          };
        }
        dateParts.push(...parts);
        break outer;
      }
    }
  }

  /* FX-1520f：息屏 AOD 独立布局（我们自己的「息屏独创」口径）。
     源包 AODconfig.txt 里有同一套位置/字体/颜色键；以前只数了 aodKeys 个数，
     编辑器的「息屏」模式完全空白 ⇒ 导入后 AOD 布局丢失。
     这里把差异写进 `modeOverrides.aod.components`（编辑器/发布同一条数据结构）。 */
  /* FX-1520y：AOD 的空值键 + AOD 自己的坐标键。 */
  const aodBlankKeys = Object.keys(aodCfg).filter((key) => aodCfg[key] !== undefined && String(aodCfg[key]).trim() === "");
  /* FX-1520y：某些转换工具用"键名里插「禁止显示」"来表示息屏隐藏该层
     （实测 `chinese_禁止显示date_day_rect`）——换算回真实键，按"空值=隐藏"处理。 */
  for (const key of Object.keys(aodCfg)) {
    if (!key.includes("禁止显示")) continue;
    const real = key.split("禁止显示").join("");
    if (real && !aodBlankKeys.includes(real)) aodBlankKeys.push(real);
  }
  const aodPos = {};
  for (const [key, value] of Object.entries(aodCfg)) {
    if (!/_pos$/.test(key) || /^(rect_control1_pos|background_icon_pos)$/.test(key)) continue;
    const pair = parsePair(value);
    if (pair && Number.isFinite(pair.x) && Number.isFinite(pair.y)) aodPos[key] = { x: pair.x, y: pair.y };
  }

  const aodComponents = [];
  const addAod = (component, { posKey = null, rectKey = null, colorKey = null, fontKey = null, label = "", slotKeys = null, slotFontKeys = null, splitPrefix = "" } = {}) => {
    if (!component) return;
    let changed = false;
    const override = { id: component.id, box: { ...component.box }, visible: true, opacity: 1 };
    /* FX-1520x：AODconfig 里**键存在但值为空**（`[time_second_high_pos]=`）= 这一层在息屏不显示。
       以前把"空值"当成"没覆盖" ⇒ 息屏反而多出源包藏起来的层（秒/控件槽…）。 */
    const blanked = (key) => key && aodCfg[key] !== undefined && String(aodCfg[key]).trim() === "";
    const blankedAllLanguages = (key) => {
      const m = /^(control_)?([a-z_]+?)_date_(month|day|week)_rect$/.exec(String(key || ""));
      if (!m) return false;
      const prefix = m[1] || "";
      const part = m[3];
      const langs = ["chinese", "english", "chinese_tw", "germany", "spanish", "french", "japanese", "thai", "polish", "portugal", "italian", "korean", "russian"];
      return langs.every((lang) => {
        const k = `${prefix}${lang}_date_${part}_rect`;
        return aodCfg[k] === undefined || String(aodCfg[k]).trim() === "";
      });
    };
    if ((blanked(rectKey) && (blankedAllLanguages(rectKey) || !/date_/.test(String(rectKey)))) || (blanked(posKey) && blanked(slotKeys?.high || posKey))) {
      aodComponents.push({ id: component.id, visible: false, opacity: 1, box: { ...component.box } });
      return;
    }
    const rect = rectKey ? shiftRect(parseRect(aodCfg[rectKey]), originFor(rectKey, aodOrigin)) : null;
    const pos = !rect && posKey ? shiftPair(parsePair(aodCfg[posKey]), originFor(posKey, aodOrigin)) : null;
    if (rect) { override.box = rect; changed = true; }
    else if (pos) { override.box = { ...override.box, x: pos.x, y: pos.y }; changed = true; }
    /* FX-1520r：AOD 用的是**自己那套字模**（通常是压暗副本，文件夹都不同）。
       只抄字号会让息屏用亮屏字模 ⇒ 息屏看起来"完全不一样"。 */
    const f = fontKey ? fontFor(aodCfg[fontKey], "digits", `${label || component.name}息屏字模`) : null;
    /* R2：AOD 的时/分也是十位、个位两套源字库（AODconfig 的 time_*_high/low_font）。
       以前只记 high 那套 aodFont，低位被复用成同一目录（NN RUNNING CLUB 实测 group-08 丢失、
       低位 3–9 缺帧）；这里把 AOD 自己的一对槽位字库按源目录记进 override.style，
       编译同分辨率时高/低槽各写回自己的目录；跨分辨率 / 重烘仍可用 AOD 的 slotFonts。 */
    const aodSlotDirs = {};
    const aodSlotFonts = {};
    if (slotFontKeys) {
      for (const level of ["high", "low"]) {
        const key = slotFontKeys[level];
        const raw = key ? String(aodCfg[key] || "").trim() : "";
        if (!raw) continue;
        const sf = fontFor(raw, "digits", `${label || component.name}息屏字模（${level === "high" ? "十位" : "个位"}）`);
        if (!sf) continue;
        aodSlotDirs[level] = raw;
        aodSlotFonts[level] = { id: sf.id, kind: sf.kind, name: sf.name, sourceDir: sf.sourceDir, mask: sf.mask === true };
      }
      if (Object.keys(aodSlotDirs).length) {
        override.style = {
          ...(override.style || {}),
          slotFontDirs: aodSlotDirs,
          slotFonts: aodSlotFonts,
        };
        changed = true;
      }
    }
    const fh = fontSizeOf(f);
    if (fh) { override.style = { ...(override.style || {}), fontSize: fh }; changed = true; }
    /* FX-1520w：息屏用的是源包**自己那套压暗字模**（实测同形、亮度 251→59）。
       以前管线只会"同套字 ×0.55"，亮度对不上；这里把 AOD 字模单独登记，按原样随包。 */
    if (f) {
      override.style = {
        ...(override.style || {}),
        aodFont: { id: f.id, kind: f.kind, name: f.name, mask: f.mask === true, sourceDir: f.sourceDir },
        aodFontId: `f_${component.id}__aodsrc`,
      };
      changed = true;
    }
    const color = colorKey ? colorOf(aodCfg[colorKey]) : null;
    if (color) { override.style = { ...(override.style || {}), color }; changed = true; }
    /* FX-1520r：息屏的**逐槽坐标**（高低位各一个）也照抄 —— 亮屏与息屏各差几像素。 */
    if (slotKeys) {
      const hi = aodCfg[slotKeys.high] !== undefined ? parsePair(aodCfg[slotKeys.high]) : null;
      const lo = aodCfg[slotKeys.low] !== undefined ? parsePair(aodCfg[slotKeys.low]) : null;
      if (hi || lo) {
        override.style = {
          ...(override.style || {}),
          slotPos: { ...(hi ? { high: { x: hi.x, y: hi.y } } : {}), ...(lo ? { low: { x: lo.x, y: lo.y } } : {}) },
        };
        changed = true;
      }
    }
    /* FX-1520x：息屏的「时/分」两段 rect（日出/日落/运动）也照抄 —— 否则我们按盒宽等分会差几像素。 */
    if (posKey || rectKey || splitPrefix) {
      const prefixes = splitPrefix ? [].concat(splitPrefix) : [];
      for (const candidate of [rectKey, posKey]) {
        const m = /^control_([a-z]+?)(?:_icon)?_(?:rect|pos)$/.exec(String(candidate || ""));
        if (m) prefixes.push(`control_${m[1]}`);
        const m2 = /^([a-z]+?)_hour_rect$/.exec(String(candidate || ""));
        if (m2) prefixes.push(m2[1]);
      }
      const partRects = {};
      for (const prefix of [...new Set(prefixes)]) {
        for (const part of ["hour", "minute"]) {
          const key = `${prefix}_${part}_rect`;
          if (aodCfg[key] === undefined) continue;
          const rect = shiftRect(parseRect(aodCfg[key]), originFor(key, aodOrigin));
          if (!rect) continue;
          partRects[part] = { x: rect.x, y: rect.y, w: rect.w, h: rect.h, ...(rect.flags ? alignStyleOf(rect.flags) : {}) };
        }
      }
      if (Object.keys(partRects).length) {
        override.style = { ...(override.style || {}), partRects };
        changed = true;
      }
    }
    if (changed) aodComponents.push(override);
  };
  addAod(components.find((c) => c.type === "time" && c.binding.part === "hours"), {
    posKey: "time_hour_high_pos", fontKey: "time_hour_high_font", colorKey: "time_hour_high_font_color", label: "小时",
    slotKeys: { high: "time_hour_high_pos", low: "time_hour_low_pos" },
    slotFontKeys: { high: "time_hour_high_font", low: "time_hour_low_font" },
  });
  addAod(components.find((c) => c.type === "time" && c.binding.part === "minutes"), {
    posKey: "time_minute_high_pos", fontKey: "time_minute_high_font", colorKey: "time_minute_high_font_color", label: "分钟",
    slotKeys: { high: "time_minute_high_pos", low: "time_minute_low_pos" },
    slotFontKeys: { high: "time_minute_high_font", low: "time_minute_low_font" },
  });
  addAod(components.find((c) => c.type === "time" && c.binding.part === "seconds"), {
    posKey: "time_second_high_pos", fontKey: firstKey(["time_second_high_font", "time_second_low_font", "time_second_font"]), colorKey: firstKey(["time_second_high_font_color", "time_second_low_font_color", "time_second_font_color"]), label: "秒",
    slotKeys: { high: "time_second_high_pos", low: "time_second_low_pos" },
    slotFontKeys: { high: "time_second_high_font", low: "time_second_low_font" },
  });
  for (const [controlPrefix, plainPrefix, metric, label] of METRICS) {
    const target = components.find((c) => c.type === "number" && c.binding.metric === metric);
    if (!target) continue;
    /* R3：同一个 metric 可能同时有「控件槽副本」与「固定旧层」；AOD 矩形必须按该组件
       自己的家族取（固定步数层不能拿 control_step_rect 的顶部坐标）。 */
    const useControlFirst = target.binding?.keyFamily === "control";
    const prefixes = useControlFirst ? [controlPrefix, plainPrefix] : [plainPrefix, controlPrefix];
    const pickAod = (suffix) => pickValuedKey(aodCfg, prefixes.map((p) => `${p}_${suffix}`))
      || definedKey(aodCfg, prefixes.map((p) => `${p}_${suffix}`))
      || `${prefixes[0]}_${suffix}`;
    addAod(target, {
      rectKey: pickAod("rect"),
      posKey: pickAod("pos"),
      fontKey: pickAod("font"),
      colorKey: pickAod("font_color"),
      label,
      /* FX-1520x：日出/日落/运动在 AOD 里也是"时/分两段 rect"，按 metric 所属前缀去取。 */
      splitPrefix: (metric === "sunrise" || metric === "sunset" || metric === "exercise")
        ? (aodCfg[`${prefixes[0]}_hour_rect`] !== undefined ? [prefixes[0]] : [prefixes[1]])
        : "",
    });
  }
  /* R3：旧拼写心率的 AOD 独立布局（AODconfig 的 heartreate_level_*）以前漏映射 ⇒
     息屏心率回退亮屏坐标/亮屏字模。 */
  if (legacyHeartPrefix) {
    const heartComp = components.find((c) => c.type === "heartRate");
    if (heartComp) {
      const hRect = pickValuedKey(aodCfg, [`${legacyHeartPrefix}_rect`]);
      const hFont = pickValuedKey(aodCfg, [`${legacyHeartPrefix}_font`]);
      const hColor = pickValuedKey(aodCfg, [`${legacyHeartPrefix}_font_color`]);
      if (hRect || hFont || hColor) {
        addAod(heartComp, {
          rectKey: hRect || `${legacyHeartPrefix}_rect`,
          fontKey: hFont || `${legacyHeartPrefix}_font`,
          colorKey: hColor || `${legacyHeartPrefix}_font_color`,
          label: "心率",
        });
      }
    }
  }
  addAod(components.find((c) => c.type === "battery"), {
    rectKey: pickValuedKey(aodCfg, ["battery_level_rect", "control_battery_level_rect"]) || "battery_level_rect",
    fontKey: pickValuedKey(aodCfg, ["battery_level_font", "control_battery_level_font"]) || "battery_level_font",
    colorKey: pickValuedKey(aodCfg, ["battery_level_font_color", "control_battery_level_font_color"]) || "battery_level_font_color",
    label: "电量",
  });
  for (const { comp, base, part } of dateParts) {
    const plain = `${base}_${part}`;
    const control = `control_${base}_${part}`;
    /* FX-1520y：先找**非空**的键（源包常把某种语言的 AOD rect 写空、或把键改名成
       `chinese_禁止显示date_week_rect` 表示息屏隐藏）——以前只判"键是否存在"，
       取到空值 ⇒ 整个覆盖层没建，息屏退回亮屏位置。 */
    const pick = (suffix) => {
      const candidates = [`${plain}_${suffix}`, `${control}_${suffix}`];
      const filled = candidates.find((k) => aodCfg[k] !== undefined && String(aodCfg[k]).trim() !== "");
      if (filled) return filled;
      const present = candidates.find((k) => aodCfg[k] !== undefined);
      return present || `${plain}_${suffix}`;
    };
    addAod(comp, { rectKey: pick("rect"), fontKey: pick("font"), colorKey: pick("font_color"), label: comp.name });
    /* FX-1520u：息屏也逐语言一份 rect / 颜色（源包 AODconfig 同样分语言）。 */
    const aodRects = {};
    const aodColors = {};
    for (const language of ["chinese", "english", "chinese_tw", "germany", "spanish", "french", "japanese", "thai", "polish", "portugal", "italian", "korean", "russian"]) {
      const plain2 = `${language}_date_${part}`;
      const control2 = `control_${plain2}`;
      const rectKey2 = aodCfg[`${plain2}_rect`] !== undefined ? `${plain2}_rect` : (aodCfg[`${control2}_rect`] !== undefined ? `${control2}_rect` : "");
      if (rectKey2) {
        const rect2 = shiftRect(parseRect(aodCfg[rectKey2]), originFor(rectKey2, aodOrigin));
        if (rect2) aodRects[language] = { x: rect2.x, y: rect2.y, w: rect2.w, h: rect2.h, ...(rect2.flags ? alignStyleOf(rect2.flags) : {}) };
      }
      const colorKey2 = aodCfg[`${plain2}_font_color`] !== undefined ? `${plain2}_font_color` : (aodCfg[`${control2}_font_color`] !== undefined ? `${control2}_font_color` : "");
      const color2 = colorKey2 ? colorOf(aodCfg[colorKey2]) : null;
      if (color2) aodColors[language] = color2;
    }
    /* FX-1520y：某种语言的 AOD rect 是空值（源包用它隐藏该语言）⇒ 编译照发空值。 */
    const blankLangs = {};
    for (const language of ["chinese", "english", "chinese_tw", "germany", "spanish", "french", "japanese", "thai", "polish", "portugal", "italian", "korean", "russian"]) {
      for (const key of [`${language}_date_${part}_rect`, `control_${language}_date_${part}_rect`]) {
        if (aodCfg[key] !== undefined && String(aodCfg[key]).trim() === "") blankLangs[language] = true;
      }
    }
    let target = aodComponents.find((item) => item.id === comp.id);
    /* FX-1520y：主语言的 AOD 键可能是空的，但"别的语言"的 AOD rect 有值 ——
       以前这种情况覆盖层根本没建 ⇒ 息屏退回亮屏位置（实测 7 份 convert-* 包）。
       有逐语言 rect 就补一个覆盖层。 */
    if (!target && Object.keys(aodRects).length) {
      const firstRect = Object.values(aodRects)[0];
      target = { id: comp.id, box: { x: firstRect.x, y: firstRect.y, w: firstRect.w, h: firstRect.h }, visible: true, opacity: 1 };
      aodComponents.push(target);
    }
    if (target && Object.keys(blankLangs).length) {
      target.style = { ...(target.style || {}), langBlankRects: blankLangs };
    }
    if (target && (Object.keys(aodRects).length || Object.keys(aodColors).length)) {
      target.style = {
        ...(target.style || {}),
        ...(Object.keys(aodRects).length ? { langRects: aodRects } : {}),
        ...(Object.keys(aodColors).length ? { langColors: aodColors } : {}),
      };
    }
  }
  /* FX-1520s：控件槽的息屏覆盖 —— 每项自己的 aodRect 已经在 slot 里（编译按它写），
     组件盒跟"当前预览那一项"的 aodRect 走；颜色取槽里第一项在 AOD 里的 font_color。 */
  if (complicationComponent) {
    const previewSlot = controlSlotDefs.find((slot) => slot.id === complicationComponent.binding.controlPreview) || controlSlotDefs[0];
    const previewAod = previewSlot?.aodRect || null;
    /* 颜色可能来自任一成员（同一槽里通常同一个色）—— 取第一个有值的。 */
    const color = controlSlotDefs
      .map((slot) => (slot.aodColorKey ? colorOf(aodCfg[slot.aodColorKey]) : null))
      .find(Boolean) || null;
    if (previewAod || color) {
      const override = {
        id: complicationComponent.id,
        box: previewAod ? { x: previewAod.x, y: previewAod.y, w: previewAod.w, h: previewAod.h } : { ...complicationComponent.box },
        visible: true,
        opacity: 1,
      };
      if (color) override.style = { ...(override.style || {}), color };
      aodComponents.push(override);
    }
  }

  /* 2026-12-15（站长：官方表盘导入后样式不对）：亮屏有、但 AODconfig 完全没提到的组件，
     在息屏一律隐藏（官方 AOD 只画自己那几层）。以前只给「有变化」的组件写覆盖，
     未提到的组件在息屏跟着亮屏一起被编译出来 ⇒ 息屏多出日期/步数/状态图标等几十个键。 */
  {
    const covered = new Set(aodComponents.map((item) => item && item.id).filter(Boolean));
    for (const comp of components) {
      if (!comp?.id || covered.has(comp.id)) continue;
      aodComponents.push({ id: comp.id, visible: false, opacity: 0, box: { ...(comp.box || {}) } });
    }
  }

  /* 息屏背景：优先 AOD 自己的 background_icon / AODbg.png；没有再退 arc_cut_icon（仅当它是整屏 PNG）。
     这就是我们编译链「AOD 背景走 arc_cut_icon」的同一条口径，导入时不丢。 */
  let aodBackground = null;
  const aodCandidates = [
    toPath(aodCfg.background_icon),
    "AODbg.png",
    toPath(aodCfg.arc_cut_icon),
  ].filter(Boolean);
  for (const candidate of aodCandidates) {
    const entry = byName.get(`${masterDir}/${candidate}`);
    if (!entry) continue;
    const size = pngSize(Buffer.from(entry.data));
    if (!size.width || !size.height) continue;
    /* arc_cut_icon 只有当它是整屏图（与源屏等宽高）才拿来当息屏背景，避免把挖空遮罩当背景。 */
    if (candidate === toPath(aodCfg.arc_cut_icon) && (size.width !== dirScreen || size.height !== dirScreen)) continue;
    aodBackground = { dataUrl: `data:image/png;base64,${Buffer.from(entry.data).toString("base64")}`, ...size };
    break;
  }
  const aodBgColor = colorOf(aodCfg.bg_color);

  /* 未识别的键：如实记下来（不含我们已消费的） */
  const consumed = new Set([
    "background_icon", "background_icon_pos", "bg_color",
    "time_hour_high_pos", "time_hour_high_font", "time_hour_high_font_color",
    "time_minute_high_pos", "time_minute_high_font", "time_minute_high_font_color",
    "time_second_high_pos", "time_second_font", "time_second_font_color",
    ...["hour", "minute", "second"].flatMap((p) => [
      `time_${p}_high_pos`, `time_${p}_low_pos`, `time_${p}_high_font`, `time_${p}_low_font`,
      `time_${p}_high_font_color`, `time_${p}_low_font_color`,
    ]),
    "time_hour_icon", "time_minute_icon", "time_second_icon", "time_second_icon_color",
    "time_center_pos", "time_center_polygon_icon1", "time_center_polygon_icon2",
    ...METRICS.flatMap(([controlPrefix, plainPrefix]) => [controlPrefix, plainPrefix].flatMap((p) => [
      `${p}_rect`, `${p}_pos`, `${p}_font`, `${p}_font_color`,
      `${p}_hour_rect`, `${p}_minute_rect`,
    ])),
    "battery_level_rect", "battery_level_font", "battery_level_font_color",
    ...batteryConsumed,
    /* V2-11：状态图标键只在真的建成层/用到帧时才算消费（缺配对/缺图仍走透传并单独计数）。 */
    ...stateConsumed,
    /* FX-1965：旧拼写心率建了层就算消费；否则同一组键会同时出现在组件与透传里。 */
    ...(legacyHeartPrefix ? [`${legacyHeartPrefix}_rect`, `${legacyHeartPrefix}_font`, `${legacyHeartPrefix}_font_color`] : []),
    /* FX-1967：久坐建了层才算消费；没建（帧数不够）仍走透传。 */
    ...(sedentaryFillFrames.length ? ["sedentary_icon_dir", "sedentary_icon_pos"] : []),
    "kcal_progress_arc", "kcal_progress_arc_color", "kcal_progress_rect", "kcal_progress_color",
    "exercise_progress_arc", "exercise_progress_arc_color", "exercise_progress_rect", "exercise_progress_color",
    "chinese_date_month_rect", "chinese_date_month_font", "chinese_date_month_font_color",
    "english_date_month_rect", "english_date_month_font", "english_date_month_font_color",
    /* FX-1520n：只有真把 41 帧天气图标建进设计稿的键才算消费掉（部分集合仍走透传）。 */
    ...weatherConsumed,
  ]);
  const knownDateKey = /^(?:control_)?[a-z_]+_date_(?:month|day|week)_(?:rect|font|font_color)$/;
  /* FX-1520l（P0 保真）：把「这次没建模的键」单独记一份 —— 发布时原样写回，
     这样 CorosLink 以后新增的图层（图表/天气图标/状态图标…）不会因为我们不认识就被抹掉。 */
  const unmodeledKeys = [];
  for (const k of Object.keys(cfg)) {
    if (consumed.has(k) || /^watchface_/.test(k) || k === "watchface_id" || knownDateKey.test(k)) continue;
    unknown.push(k);
    unmodeledKeys.push(k);
  }
  /* FX-1520r：**只在 AODconfig 里出现**的键（例如只在息屏显示的心率 `heartreate_level_*`、
     息屏挖空遮罩 `arc_cut_icon`、指针轴心 `time_center_pos`）以前完全丢掉 ——
     它们不在亮屏 config 里，就永远进不了未建模清单 ⇒ 息屏等于少了这些层。
     这里一并登记（亮屏那边自然找不到这些键，不会多写）。 */
  const aodOnlyKeys = [];
  for (const k of Object.keys(aodCfg)) {
    if (cfg[k] !== undefined || consumed.has(k) || /^watchface_/.test(k) || k === "watchface_id" || knownDateKey.test(k)) continue;
    if (unmodeledKeys.includes(k)) continue;
    aodOnlyKeys.push(k);
    unmodeledKeys.push(k);
    if (!unknown.includes(k)) unknown.push(k);
  }
  const rawConfigText = Buffer.from(cfgEntry.data).toString("utf8");
  const rawAodText = aodEntry ? Buffer.from(aodEntry.data).toString("utf8") : "";

  const design = {
    version: DESIGN_FORMAT_VERSION,
    background: {
      color: bgColor, opacity: 1, imageId: background ? "bg_import" : null, zoom: 1,
      ...(bgOffset.x || bgOffset.y ? { offsetX: bgOffset.x, offsetY: bgOffset.y } : {}),
    },
    components,
    /* FX-1605：`layerOrder` 的键必须是 `<类>:<id>`。这里以前写的是裸 id —— 发布时校验器
       逐条判红（`design/layerOrder[0]` …），而且 `withProjectedLayers` 永远查不到 rank，
       用户排好的层序在预览里其实没生效。 */
    layerOrder: components.slice().reverse().map((c) => `component:${c.id}`),
    /* FX-1967：久坐 7 帧（源包原图）—— 画布按状态帧贴，发布沿用源目录。 */
    ...(sedentaryFillFrames.length ? { stateFrameFills: { sedentary: sedentaryFillFrames } } : {}),
    modeOverrides: (aodComponents.length || aodBackground || aodBgColor)
      ? {
        aod: {
          ...(aodComponents.length ? { components: aodComponents } : {}),
          ...(aodBackground || aodBgColor
            ? { background: { color: aodBgColor || "#000000", imageId: aodBackground ? "aod_bg_import" : null, zoom: 1 } }
            : {}),
        },
      }
      : {},
    importMeta: {
      source: "coros-share-zip",
      firmwareType: String(firmwareType || info?.corosWebTool?.firmwareProfile?.firmwareType || ""),
      modelLabel: String(info?.corosWebTool?.firmwareProfile?.displayName || ""),
      templateId: String(info?.o_template_id || ""),
      unknownKeys: [...new Set(unknown)],
      aodKeys: Object.keys(aodCfg).length,
      importDiagnostics: [...importDiagnostics],
      /* FX-1502：这次读的是哪个目录（证据留档，不猜）。 */
      sourceDir: masterDir,
      sourceScreen: dirScreen,
      /* FX-1520l：源 config 原文 + 未建模键清单。发布时只把这些键原样写回
         （源机型 = 目标分辨率时连几何一起；不同分辨率只回颜色/目录等非几何键）。 */
      sourceConfig: {
        dir: masterDir,
        screen: dirScreen,
        text: rawConfigText,
        aodText: rawAodText,
        unmodeled: unmodeledKeys,
        /* FX-1520y：背景色原文（源包有些写成 5 位十六进制 `0x00000`；照抄才逐字节一致）。 */
        ...(cfg.bg_color !== undefined ? { bgColorRaw: String(cfg.bg_color).trim() } : {}),
        /* FX-1520y：息屏背景色原文（同样会写成 5 位十六进制）。 */
        ...(aodCfg.bg_color !== undefined ? { aodBgColorRaw: String(aodCfg.bg_color).trim() } : {}),
        /* FX-1520y：源包的主题色开关（实测 25/25 份都写 1）；照抄，别硬写 0。 */
        ...(cfg.watchface_theme_color_off !== undefined ? { themeColorOffRaw: String(cfg.watchface_theme_color_off).trim() } : {}),
        /* FX-1688（CorosLink 同口径）：源包的 `watchface_id` 是这张脸的固件 ID，
           Link 默认保留（只给开发者留覆盖口）。保留它，发布回去才不是一张“新脸”。 */
        ...(cfg.watchface_id !== undefined ? { watchfaceId: String(cfg.watchface_id).trim() } : {}),
        ...(aodCfg.watchface_id !== undefined ? { aodWatchfaceId: String(aodCfg.watchface_id).trim() } : {}),
        /* FX-1520y：AODconfig 里"键写了、值是空"的键 —— 源包用空值表示"息屏不显示这一层"。
           编译时这些键一律照发空值（否则我们会把亮屏的层又画到息屏上）。 */
        ...(aodBlankKeys.length ? { aodBlankKeys } : {}),
        /* FX-1520y：AOD 自己的坐标键（time_center_pos / *_icon_pos / arc_cut_icon_pos …）——
           息屏的指针轴心、状态图标位置常常与亮屏不同（源包实测 {195,195} vs {145,77}）。 */
        ...(Object.keys(aodPos).length ? { aodPos } : {}),
        /* FX-1520x：AODconfig 里写了空的原点 = 息屏没有控件槽 ⇒ 编译照发空值。 */
        ...(aodOriginBlanked ? { aodControlOriginBlank: true } : {}),
        /* FX-1520x：息屏自己的控件原点（AODconfig 里另写一份时用它；没有就沿用亮屏的）。 */
        ...(aodOrigin ? { aodControlOrigin: { x: aodOrigin.x, y: aodOrigin.y } } : {}),
        /* FX-1520q：控件槽原点（`rect_control1_pos`）。`control_*` 家族在源包里是
           相对它的偏移；导入已经加回原点变绝对，这里留底供"未建模键透传"同样换算。 */
        ...(mainOrigin ? { controlOrigin: { x: mainOrigin.x, y: mainOrigin.y } } : {}),
      },
    },
  };

  /* FX-1502：设计包母版是 800；从机型目录（如 390）读出来时，把几何量统一缩放到 800。
     `exact: true` 保留小数 —— 编译到目标屏时只取整一次（与 466 ↔ 800 同一条纪律）。 */
  const scaled = dirScreen && dirScreen !== 800
    ? scaleDesignCoords(design, 800 / dirScreen, { exact: true })
    : design;
  scaled.importMeta = design.importMeta;

  /* FX-1520l（P0）：未建模键引用到的**素材文件**也要带走，否则发布时那些键只能跳过。
     只收 PNG（图标/目录），单个文件与总量都有上限；名字必须留在源目录内。 */
  const sourceFiles = [];
  {
    const seen = new Set();
    let bytes = 0;
    const MAX_FILES = 700, MAX_BYTES = 16 * 1024 * 1024;
    const addFile = (rel) => {
      const p = toPath(rel).replace(/^\/+/, "");
      if (!p || seen.has(p) || p.includes("..")) return;
      const e = byName.get(`${masterDir}/${p}`);
      if (!e) return;
      if (!/\.png$/i.test(p)) return;
      const b = Buffer.from(e.data);
      if (!b.length || bytes + b.length > MAX_BYTES || sourceFiles.length >= MAX_FILES) return;
      seen.add(p);
      bytes += b.length;
      /* FX-1520o：文件像素尺寸一起记下来 —— 编辑器画布要把「没建模的图标」
         按原图大小画到原位置（没有尺寸就只能猜）。 */
      const size = pngSize(b);
      sourceFiles.push({ name: p, dataUrl: `data:image/png;base64,${b.toString("base64")}`, width: size.width || 0, height: size.height || 0 });
    };
    for (const key of unmodeledKeys) {
      /* FX-1520r：只在息屏出现的键（AOD-only）从 AODconfig 取值找素材。 */
      const value = toPath(cfg[key]) || toPath(aodCfg[key]);
      if (!value || value.startsWith("#")) continue;
      if (byName.has(`${masterDir}/${value}`)) { addFile(value); continue; }
      const prefix = `${masterDir}/${value}/`;
      for (const e of list) {
        const n = String(e.name);
        if (!n.startsWith(prefix) || !/\.png$/i.test(n)) continue;
        addFile(n.slice(masterDir.length + 1));
      }
    }
    /* FX-1967：时间十位 / 个位的源字库目录 —— 同分辨率导出时编译直接引用，
       它们必须真的在包里（以前这些键被当成“已消费”，目录文件不会跟出去）。 */
    for (const dir of timeSourceDirs) {
      const prefix = `${masterDir}/${toPath(dir)}/`;
      for (const e of list) {
        const n = String(e.name);
        if (!n.startsWith(prefix) || !/\.png$/i.test(n)) continue;
        addFile(n.slice(masterDir.length + 1));
      }
    }
    /* FX-2186：App 画布直接跑 CorosLink 的 Studio 渲染器，它按**源包路径**取图
       （背景 `background.png`、`_font` 字模目录、`_icon` / `_icon_dir`、电池帧…）。
       这里把 config / AODconfig 里出现的每一张 PNG 和每一个目录都带上，
       否则 App 打开同一个包会缺图，而 Link 不会 —— 那就是"跟 Link 对不上"。 */
    const referencedPaths = new Set();
    for (const source of [cfg, aodCfg]) {
      for (const rawValue of Object.values(source || {})) {
        const rel = toPath(rawValue).replace(/^\/+/, "");
        if (!rel || rel.startsWith("#") || rel.includes("..")) continue;
        if (/\.png$/i.test(rel)) {
          referencedPaths.add(rel);
          continue;
        }
        const prefix = `${masterDir}/${rel}/`;
        if (list.some((e) => String(e.name).startsWith(prefix) && /\.png$/i.test(String(e.name)))) {
          for (const e of list) {
            const n = String(e.name);
            if (!n.startsWith(prefix) || !/\.png$/i.test(n)) continue;
            addFile(n.slice(masterDir.length + 1));
          }
        }
      }
    }
    for (const rel of referencedPaths) addFile(rel);
  }

  return {
    design: scaled,
    background,
    aodBackground,
    fonts: [...fonts.values()],
    /* FX-1520k：原包的手部 PNG / 电量 12 帧 —— 编辑器存成本机素材，
       预览与发布都用原图（不再拿默认 baton / 默认电池图标冒充）。 */
    assets: {
      hands: handArt,
      batteryFrames,
      /* FX-1967：电量百分比符号（预览画在数字右侧）。 */
      batteryPercent: batteryPercentArt,
      /* FX-1969：体能等固定读数的百分号。 */
      metricPercent: metricPercentArt,
      /* FX-1970：太阳页图标（仅画布用；导出走 chart_* 透传）。 */
      chartSun: chartSunArt,
      /* FX-1520m：状态图标（蓝牙 / 勿扰）的 on/off 原图。 */
      icons: stateIconArt,
      /* FX-1520n：天气图标集（日/夜各 41 帧原图 + 它自己的 id）。 */
      weather: weatherIconArt,
    },
    /* FX-1520l：未建模键引用的图标/目录文件（编辑器入库，发布时随包带上）。 */
    sourceFiles,
    meta: scaled.importMeta,
    /* FX-1520n：导入侧自己也要能说明「为什么没建模」（部分天气图标集 / 没有天气数字层）。 */
    warnings: [
      ...importWarnings,
      ...(scaled.importMeta.unknownKeys.length
        ? [`有 ${scaled.importMeta.unknownKeys.length} 个键这次没有映射（列在 importMeta.unknownKeys）`]
        : []),
    ],
    diagnostics: importDiagnostics,
  };
}

export default { importCorosPackage };
