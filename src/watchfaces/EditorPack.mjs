/* ============================================================
   FX-83：表盘编辑器（移植 CorosLink Watchface Editor 的读取层）
   ------------------------------------------------------------
   目标（用户铁律）：**CorosLink 能吃的文件，我们必须也能吃，且语义逐字对齐**。
   语义来源（CorosLink-0.1.34 实源 + 本机真实模板包实测）：
   · 归档 = ZIP：`info.json` + `watchface_{W}x{H}/config.txt|AODconfig.txt` + PNG 素材。
   · config 行格式 `[键]=值`，`//` 与 `#---` 注释、空行、垃圾行（如 Markdown 围栏 ```）**原样保留**。
   · `[键]_pos={x,y}`  = **图片/精灵的左上角坐标**（CorosLink 源码注释："Top-left corner
     in preview-resolution coordinates"）—— 这是上次「错位」的根因。
   · `[键]_rect={x0,y0,x1,y1[,hcenter|vcenter|...]}` = 文本/数字绘制矩形（右/下是**边界**非宽高）。
   · `[键]_font` = 数字精灵目录（`studio\current_cl_hh_xxx` / `chinese_week`）或固件内置字号（"02"/"03"）。
   · `[键]_font_color` = 0xRRGGBB。
   · 键顺序 = 绘制顺序（FX-80 结论），图层列表/预览都按 config 顺序自下而上。
   · config 编码：CorosLink 模板是 UTF-8，官方老包是 GBK → 自动探测，写回用原编码。
   ============================================================ */
import { imageSizeOf } from "../shared/ImageSize.mjs";
/* FX-324：CorosLink 0.1.51 的日期版式收口（月份标签盒子 ⇄ 点、legacy PACE3 互换撤销） */
import { restoreWatchfaceDateLayout } from "./CorosMonthLabels.mjs";
/* FX-332：隐藏图标写的是 1×1 隐形素材（nativeData.ts 同款），
   模型侧必须把它认成"该层处于隐藏态"，否则重开工程后眼睛显示亮着、图上却什么都没有。 */
import { isHiddenIconValue } from "./editor/HiddenIconCompanion.mjs";

/* ---------------- 编码（UTF-8 优先，GBK 兜底，latin1 保底） ---------------- */

/** 解码 config 字节 → {text, codec}。绝不让注释变乱码后写回。 */
export function decodeConfigText(bytes) {
  const buf = Buffer.from(bytes);
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
    return { text, codec: "utf8" };
  } catch { /* 不是合法 UTF-8 → 试 GBK */ }
  try {
    const text = new TextDecoder("gb18030", { fatal: true }).decode(buf);
    return { text, codec: "gb18030" };
  } catch { /* 本机 ICU 缺 GBK 时兜底 */ }
  return { text: buf.toString("latin1"), codec: "latin1" };
}

export function encodeConfigText(text, codec = "utf8") {
  if (codec === "gb18030") {
    try { return Buffer.from(new TextEncoder().encode(text)); } catch { /* 无此编码 → 退回 utf8 */ }
  }
  return Buffer.from(text, codec === "latin1" ? "latin1" : "utf8");
}

/* ---------------- 行级解析（容忍垃圾行，注释原样保留） ---------------- */

const KEY_LINE = /^\s*\[([^\]]+)\]=(.*)$/;

/** 逐行解析 → {lines:[{raw,key,value}], values:Map}。非键行 key=null。 */
export function parseConfigLines(text) {
  const lines = String(text).split(/\r?\n/).map((raw) => {
    const m = KEY_LINE.exec(raw);
    return m ? { raw, key: m[1], value: m[2] } : { raw, key: null, value: null };
  });
  const values = new Map();
  for (const l of lines) if (l.key && !values.has(l.key)) values.set(l.key, l.value);
  return { lines, values };
}

/**
 * 值替换：只改 `[键]=` 后面的内容，**其余逐字节不动**（注释/空行/顺序/换行符全保留）。
 * @returns {{text:string, changed:string[], missing:string[]}}
 */
export function updateConfigValues(text, updates = {}) {
  const keys = new Set(Object.keys(updates || {}));
  const changed = [];
  const lines = String(text).split(/\r?\n/).map((raw) => {
    const m = KEY_LINE.exec(raw);
    if (!m || !keys.has(m[1])) return raw;
    const next = String(updates[m[1]] ?? "");
    if (next === m[2]) return raw;
    changed.push(m[1]);
    return `[${m[1]}]=${next}`;
  });
  /* 键不存在的新增值 → 追加到末尾（有 \r\n 就沿用，否则 \n） */
  const eol = String(text).includes("\r\n") ? "\r\n" : "\n";
  const missing = [...keys].filter((k) => !changed.includes(k));
  let out = lines.join(eol.includes("\r") ? "\r\n" : "\n");
  if (missing.length) out += (out.endsWith("\n") ? "" : eol) + missing.map((k) => `[${k}]=${updates[k]}`).join(eol) + eol;
  return { text: out, changed, missing };
}

/* ---------------- 值语义（与 CorosLink parseConfigPos/parseConfigRect 对齐） ----------------
   FX-195：实现已抽到 `editor/ConfigValues.mjs`（**前后端共用**，见该文件头注释里的两次事故），
   这里 re-export 保持既有 import 路径不变。 */
export { parseConfigPos, parseConfigRect, parseConfigArc } from "./editor/ConfigValues.mjs";
import { parseConfigPos, parseConfigRect, parseConfigArc } from "./editor/ConfigValues.mjs";

const looksLikePath = (v) => typeof v === "string" && /[.](png|jpg|webp)$/i.test(v.trim()) && !/^0x/i.test(v.trim());
/** 内置固件字号（"02"/"03"…）：没有精灵图，预览用画布字体近似 */
export const isBuiltinFontRef = (v) => /^[0-9]{1,2}$/.test(String(v ?? "").trim());
export const normalizeFolder = (v) => String(v ?? "").trim().replace(/\\/g, "/").replace(/^\.?\//, "");

/* ---------------- 元素目录（中文标签；CorosLink 是英文 → 这本身就是我们更好的点） ---------------- */

export const ELEMENT_CATALOG = [
  { suffix: "background", label: "背景" },
  { suffix: "thmb", label: "缩略图" },
  { match: /^time_hour_high/, label: "时·高位" },
  { match: /^time_hour_low/, label: "时·低位" },
  { match: /^time_minute_high/, label: "分·高位" },
  { match: /^time_minute_low/, label: "分·低位" },
  { match: /^time_second_high/, label: "秒·高位" },
  { match: /^time_second_low/, label: "秒·低位" },
  { match: /^time_(hour|minute|second)_icon$/, label: "指针" },
  { match: /^time_center/, label: "指针中心" },
  { match: /_battery_icon$/, label: "电量图标" },
  { match: /battery_level/, label: "电量数字" },
  { match: /^control_bluetooth|^bluetooth/, label: "蓝牙图标" },
  { match: /^control_no_disturb|^no_disturb/, label: "免打扰图标" },
  { match: /^control_touch_lock|^touch_lock/, label: "锁表图标" },
  { match: /^control_step/, label: "步数" },
  { match: /^control_kcal/, label: "卡路里" },
  { match: /^control_floor/, label: "楼层" },
  { match: /^control_elevation/, label: "海拔" },
  { match: /^control_temperature/, label: "温度" },
  { match: /^control_sunrise/, label: "日出" },
  { match: /^control_sunset/, label: "日落" },
  { match: /^control_humid/, label: "湿度" },
  { match: /^control_uv/, label: "紫外线" },
  { match: /^control_wind/, label: "风力" },
  { match: /^control_pressure|^control_barometer/, label: "气压" },
  { match: /heartreate|^control_heart|^hr_/, label: "心率" },
  { match: /(^|_)step(_|$)/, label: "步数" },
  { match: /(^|_)kcal(_|$)/, label: "卡路里" },
  { match: /exercise/, label: "运动" },
  { match: /_week/, label: "星期" },
  { match: /_month/, label: "月份" },
  { match: /_day/, label: "日期" },
  { match: /am_pm|^am_icon|^pm_icon/, label: "上/下午" },
  { match: /colon/, label: "冒号" },
  { match: /slash/, label: "斜杠" },
];
const LANGS = [
  { prefix: "chinese_tw", label: "繁体中文" },
  { prefix: "chinese", label: "中文" },
  { prefix: "english", label: "英文" },
  { prefix: "germany", label: "德语" },
  { prefix: "spanish", label: "西班牙语" },
  { prefix: "french", label: "法语" },
  { prefix: "japanese", label: "日语" },
  { prefix: "thai", label: "泰语" },
  { prefix: "polish", label: "波兰语" },
  { prefix: "portugal", label: "葡萄牙语" },
  { prefix: "italian", label: "意大利语" },
  { prefix: "korean", label: "韩语" },      /* FX-324f：与 FaceScene / ZhRefs 同一份 13 语言表 */
  { prefix: "russian", label: "俄语" },
];
export function labelFor(key) {
  const lang = LANGS.find((l) => key.startsWith(l.prefix));
  const rest = lang ? key.slice(lang.prefix.length) : key;
  const hit = ELEMENT_CATALOG.find((c) => c.match?.test(rest)) || ELEMENT_CATALOG.find((c) => rest.includes(c.suffix));
  /* ⚠ 去掉 _rect/_pos 等后缀后 "_date_week" 结尾没有下划线 —— 正则不能带尾下划线 */
  const part = /_month/.test(rest) ? "月份" : /_week/.test(rest) ? "星期" : /_day/.test(rest) ? "日期" : "";
  if (lang) return `${lang.label}·${hit?.label || part || "本地化"}`;
  return hit?.label || key;
}

/* ---------------- 编辑器模型（纯函数：归档条目 → 可编辑元素清单） ---------------- */

const RES_DIR = /^watchface_(\d+)x(\d+)$/;
const CONFIG_FILES = new Set(["config.txt", "AODconfig.txt"]);

/**
 * 从归档条目构建编辑器模型。
 * @param {Array<{name:string, size?:number}>} entries ZIP 条目名清单
 * @param {(name:string)=>Buffer|null} readEntry 按条目名取字节
 * @returns {{resolutions:Array, assets:Array, info:object|null}}
 */
export function buildEditorModel(entries, readEntry) {
  const normalized = entries.map((e) => (typeof e === "string" ? { name: e } : e));
  const files = normalized.filter((e) => typeof e?.name === "string" && !e.name.endsWith("/") && !e.name.startsWith("__MACOSX/"));
  /* info.json：读 o_default_language / o_template_id（发布默认语言要显示给用户） */
  let info = null;
  const infoEntry = files.find((e) => e.name === "info.json" || e.name.endsWith("/info.json"));
  if (infoEntry) {
    try { info = JSON.parse(readEntry(infoEntry.name).toString("utf8")); } catch { info = null; }
  }
  const dirs = [...new Set(files.map((e) => (RES_DIR.exec(e.name.split("/")[0]) || [])[0]).filter(Boolean))];
  const assets = [];
  const resolutions = dirs.map((dir) => {
    const dims = RES_DIR.exec(dir);
    const width = Number(dims[1]);
    const height = Number(dims[2]);
    const configs = {};
    for (const fileName of ["config.txt", "AODconfig.txt"]) {
      const raw = readEntry(`${dir}/${fileName}`);
      if (!raw) { configs[fileName] = null; continue; }
      /* FX-2722（R-05）：对齐官方 C-LINK template.ts:216 —— config 条目存在但内容为空即不可读拒绝，
         不再以产品旧版宽容继续打开。 */
      if (Buffer.from(raw).length === 0) throw new Error(`The template config at ${dir}/${fileName} is unreadable.`);
      const { text: rawText, codec } = decodeConfigText(raw);
      /* FX-324（逐字移植 CorosLink 0.1.51 watchfaceDeviceLayout.ts）：
         我们自己的导出会把 12 帧月份标签的编辑盒压成「点」并把原盒子记在注释行里
         （固件只有点是整条标签，盒子会被拼成数字）。编辑侧必须先还原成盒子并去掉标记，
         否则编辑器里月份标签会被当成一个点，位置与所见不一致，注释行也会随保存扩散。 */
      const text = restoreWatchfaceDateLayout(rawText);
      const { lines, values } = parseConfigLines(text);
      configs[fileName] = { text, codec, values: Object.fromEntries(values), order: lines.filter((l) => l.key).map((l) => l.key) };
    }
    /* 素材清单：该分辨率目录下全部 PNG（含尺寸，供替换时校验） */
    const dirAssets = files
      .filter((e) => e.name.startsWith(`${dir}/`) && /\.png$/i.test(e.name))
      .map((e) => {
        let w = 0, h = 0;
        try { const s = imageSizeOf(readEntry(e.name)); w = s?.width ?? 0; h = s?.height ?? 0; } catch { /* 坏图标 0 */ }
        return { path: e.name, name: e.name.slice(dir.length + 1), width: w, height: h };
      });
    assets.push(...dirAssets.map((a) => ({ ...a, dir })));
    const elements = [
      ...buildElementsFromConfig(dir, "config.txt", configs["config.txt"], dirAssets),
      ...buildElementsFromConfig(dir, "AODconfig.txt", configs["AODconfig.txt"], dirAssets),
    ];
    return { dir, width, height, configs, elements, assets: dirAssets };
  });
  return { resolutions, assets, info };
}

/** 读取一个元素引用的精灵目录里的 PNG（相对该分辨率目录） */
export function fontFolderFiles(fontValue, dirAssets) {
  const folder = normalizeFolder(fontValue);
  if (!folder || isBuiltinFontRef(folder)) return null;
  const prefix = folder.replace(/\/$/, "") + "/";
  const files = dirAssets.filter((a) => a.name === folder || a.name.startsWith(prefix))
    .map((a) => ({ path: a.path, file: a.name.slice(folder.length + 1), width: a.width, height: a.height }))
    .filter((f) => /^\d{2}\.png$/i.test(f.file))
    .sort((x, y) => x.file.localeCompare(y.file));
  return files.length ? files : null;
}

/**
 * 从一份 config 的键值枚举可编辑元素（自下而上 = 键顺序）。
 * 识别规则与 CorosLink 一致：_icon+_icon_pos / _pos+_font / _rect+_font / 指针 / 弧线。
 */
export function buildElementsFromConfig(dir, configFile, cfg, dirAssets) {
  if (!cfg) return [];
  const out = [];
  const values = cfg.values;
  const order = cfg.order;
  const has = (k) => Object.prototype.hasOwnProperty.call(values, k);
  for (let i = 0; i < order.length; i += 1) {
    const key = order[i];
    const value = values[key];
    let el = null;
    /* ① 图片 + 位置：`xxx_icon_pos` + `xxx_icon`（FX-237 亦支持状态表目录键 `xxx_icon_dir`） */
    if (key.endsWith("_icon_pos") && parseConfigPos(value)) {
      const iconKey = key.replace(/_icon_pos$/, "_icon");
      const iconDirKey = key.replace(/_icon_pos$/, "_icon_dir");
      const iconKey2 = has(iconKey) ? iconKey : (has(iconDirKey) ? iconDirKey : null);
      const iconValue = iconKey2 ? values[iconKey2] : undefined;
      const isBg = iconKey2 === "background_icon";
      const iconPathy = (v) => typeof v === "string" && /^\S+\/\S+$/.test(v.trim());
      if (iconKey2 && iconValue !== undefined && (looksLikePath(iconValue) || iconValue === "" || iconKey2 === iconDirKey || iconPathy(iconValue))) {
        el = {
          id: `${configFile}:${key}`,
          configFile, dir,
          kind: isBg ? "background" : "image",
          label: labelFor(iconKey) || iconKey,
          /* FX-332：fileKey 必须是**真实存在的那个键**（`X_icon` 或 `X_icon_dir`）。
             过去这里硬编码 `iconKey`，于是 `X_icon_dir` 型图层（天气日夜、电量、紫外线）
             隐藏时把空串写进一个不存在的 `X_icon` 键 —— updateConfigValues 对缺失键是
             **追加到文件末尾**（EditorPack:75-77），结果是：什么都没隐藏、
             还多了一行空键并把绘制顺序挤到最上层。 */
          posKey: key, fileKey: iconKey2,
          pos: parseConfigPos(value),
          file: looksLikePath(iconValue) ? normalizeFolder(iconValue) : "",
          rawValue: iconValue,
          visible: String(iconValue).trim() !== "" && !isHiddenIconValue(iconValue),
        };
      }
    }
    /* ②a FX-237：原生状态图标 `X_pos` + `X_icon`/`X_icon_dir`（如 stamina_level_pos + stamina_level_icon、sleep_hrv_level_pos） */
    if (!el && key.endsWith("_pos") && !key.endsWith("_icon_pos") && parseConfigPos(value)) {
      const sBase = key.replace(/_pos$/, "");
      const sIcon = has(`${sBase}_icon`) ? `${sBase}_icon` : (has(`${sBase}_icon_dir`) ? `${sBase}_icon_dir` : null);
      const sIconVal = values[sIcon];
      const sPathy = typeof sIconVal === "string" && /^\S+\/\S+$/.test(sIconVal.trim());
      if (sIcon && (looksLikePath(sIconVal) || sIconVal === "" || sIcon.endsWith("_icon_dir") || sPathy)) {
        el = {
          id: `${configFile}:${key}`,
          configFile, dir,
          kind: "image",
          label: labelFor(sBase) || sBase,
          posKey: key, fileKey: sIcon,
          pos: parseConfigPos(value),
          file: looksLikePath(values[sIcon]) ? normalizeFolder(values[sIcon]) : "",
          rawValue: values[sIcon],
          visible: String(values[sIcon]).trim() !== "" && !isHiddenIconValue(values[sIcon]),
        };
      }
    }
    /* ② 每个数字位一个锚点：`time_hour_high_pos` + `_font` */
    if (!el && key.endsWith("_pos") && !key.endsWith("_icon_pos") && parseConfigPos(value)) {
      const base = key.replace(/_pos$/, "");
      const fontKey = `${base}_font`;
      if (has(fontKey) && String(values[fontKey]).trim() !== "") {
        el = {
          id: `${configFile}:${key}`,
          configFile, dir,
          kind: "digits",
          label: labelFor(base) || base,
          posKey: key, fileKey: fontKey,
          colorKey: has(`${base}_font_color`) ? `${base}_font_color` : null,
          pos: parseConfigPos(value),
          font: normalizeFolder(values[fontKey]),
          rawValue: values[fontKey],
          builtin: isBuiltinFontRef(values[fontKey]),
          color: values[`${base}_font_color`] || "",
          visible: true,
        };
      }
    }
    /* ③ 矩形数字/文本：`xxx_rect` + `_font` */
    if (!el && key.endsWith("_rect") && parseConfigRect(value)) {
      const base = key.replace(/_rect$/, "");
      /* FX-237：CorosLink solar 语义 —— sunriseset_hour_rect/minute_rect 共享 sunriseset_font */
      const fontKey = has(`${base}_font`) ? `${base}_font`
        : has(`${base.replace(/_(hour|minute)$/, "")}_font`) ? `${base.replace(/_(hour|minute)$/, "")}_font` : null;
      if (fontKey) {
        const rect = parseConfigRect(value);
        el = {
          id: `${configFile}:${key}`,
          configFile, dir,
          kind: "rect",
          label: labelFor(base) || base,
          rectKey: key, fileKey: fontKey,
          colorKey: has(`${base}_font_color`) ? `${base}_font_color` : null,
          rect,
          font: normalizeFolder(values[fontKey]),
          rawValue: values[fontKey],
          builtin: isBuiltinFontRef(values[fontKey]),
          color: values[`${base}_font_color`] || "",
          sample: sampleFor(base),
          visible: String(values[fontKey]).trim() !== "",
        };
      }
    }
    /* ④ 指针（模拟表针）：`time_hour_icon` 等非空 + `time_center_pos` */
    if (!el && /^time_(hour|minute|second)_icon$/.test(key) && looksLikePath(value)) {
      el = {
        id: `${configFile}:${key}`,
        configFile, dir,
        kind: "hand",
        label: { time_hour_icon: "时针", time_minute_icon: "分针", time_second_icon: "秒针" }[key],
        fileKey: key, centerKey: has("time_center_pos") ? "time_center_pos" : null,
        file: normalizeFolder(value),
        rawValue: value,
        center: parseConfigPos(values.time_center_pos || ""),
        visible: true,
      };
    }
    /* ⑤ 弧线进度：`*_progress_arc` */
    if (!el && /_progress_arc$/.test(key) && parseConfigArc(value)) {
      el = {
        id: `${configFile}:${key}`,
        configFile, dir,
        kind: "arc",
        label: labelFor(key.replace(/_progress_arc$/, "")) || key,
        arcKey: key, arc: parseConfigArc(value),
        visible: parseConfigArc(value).enabled === 1,
      };
    }
    if (el) out.push(el);
  }
  return out;
}

/* 预览样例值（与 CorosLink 的静态预览思路一致：固定一组好看的时间） */
export const SAMPLE = { hour: 10, minute: 8, second: 56, day: 21, month: 9, weekday: 1, battery: 80, steps: 12345, kcal: 350, hr: 96, floors: 12, temperature: 26, distance: 3200, exerciseHour: 1, exerciseMinute: 25,
  /* FX-237：原生数据目录组件样例 */
  year: 2026, wind: 14, rainfall: 35, humidity: 62, uv: 4, baro: 1013,
  weekTl: 420, todayRun: 12, todayBike: 12, todaySwim: 12, todayElev: 240,
  weekRun: 45, weekBike: 45, weekSwim: 45, weekElev: 1200,
  stamina: 82, stress: 28, sleepScore: 86, sunAngle: 36, moonPercent: 72 };
export function sampleFor(base) {
  /* FX-237：原生数据目录组件样例（须在通用正则之前，避免误命中 week/day 等） */
  if (/date_year/.test(base)) return SAMPLE.year;
  if (/chart_stress/.test(base)) return SAMPLE.stress;
  if (/chart_stamina/.test(base)) return SAMPLE.stamina;
  if (/chart_step/.test(base)) return SAMPLE.steps;
  if (/chart_kcal/.test(base)) return SAMPLE.kcal;
  if (/chart_elevation/.test(base)) return 350;
  if (/chart_baro/.test(base)) return SAMPLE.baro;
  if (/chart_moon_percent/.test(base)) return SAMPLE.moonPercent;
  if (/chart_moon/.test(base)) return 7;
  if (/chart_tide/.test(base)) return 21;
  if (/chart_sun_angle/.test(base)) return SAMPLE.sunAngle;
  if (/chart_sunrise/.test(base)) return 612;
  if (/chart_moonrise/.test(base)) return 1824;
  if (/sunriseset_hour/.test(base)) return 6;
  if (/sunriseset_minute/.test(base)) return 24;
  if (/weather_wind/.test(base)) return SAMPLE.wind;
  if (/weather_rainfall/.test(base)) return SAMPLE.rainfall;
  if (/weather_humidity/.test(base)) return SAMPLE.humidity;
  if (/weather_uv/.test(base)) return SAMPLE.uv;
  if (/baro/.test(base)) return SAMPLE.baro;
  if (/week_tl/.test(base)) return SAMPLE.weekTl;
  if (/today_run/.test(base)) return SAMPLE.todayRun;
  if (/today_bike/.test(base)) return SAMPLE.todayBike;
  if (/today_swim/.test(base)) return SAMPLE.todaySwim;
  if (/today_elev/.test(base)) return SAMPLE.todayElev;
  if (/week_run/.test(base)) return SAMPLE.weekRun;
  if (/week_bike/.test(base)) return SAMPLE.weekBike;
  if (/week_swim/.test(base)) return SAMPLE.weekSwim;
  if (/week_elev/.test(base)) return SAMPLE.weekElev;
  if (/stamina/.test(base)) return SAMPLE.stamina;
  if (/stress/.test(base)) return SAMPLE.stress;
  if (/sleep_score/.test(base)) return SAMPLE.sleepScore;
  if (/hour/.test(base)) return SAMPLE.hour;
  if (/minute/.test(base)) return SAMPLE.minute;
  if (/second/.test(base)) return SAMPLE.second;
  if (/_week/.test(base)) return SAMPLE.weekday;
  if (/_day/.test(base)) return SAMPLE.day;
  if (/_month/.test(base)) return SAMPLE.month;
  if (/battery/.test(base)) return SAMPLE.battery;
  if (/step/.test(base)) return SAMPLE.steps;
  if (/kcal/.test(base)) return SAMPLE.kcal;
  if (/heart/.test(base)) return SAMPLE.hr;
  if (/floor/.test(base)) return SAMPLE.floors;
  if (/elevation/.test(base)) return 350;
  if (/temperature/.test(base)) return SAMPLE.temperature;
  if (/distance/.test(base)) return SAMPLE.distance;
  if (/sunrise/.test(base)) return 612;
  if (/sunset/.test(base)) return 1824;
  return 88;
}
