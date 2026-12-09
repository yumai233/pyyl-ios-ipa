/* ============================================================
   FX-1343 · 配置资产覆盖层（configAssetOverrides）
   ------------------------------------------------------------
   为什么单独一个模块：负号不是组件、不是可拖动图层，而是**模板 config 里的图标键**
   （`negative_sign_icon` / `control_negative_sign_icon`）。预览、面板、编译三处
   必须读同一份口径，否则又会出现「面板说换了、表上没换」。

   证据（上游 CorosLink-0.1.76 `WatchfaceEditor.tsx`）：
     · `NEGATIVE_SIGN_ASSET_ID = "config:negative_sign_icon"`（:860）
     · `addNegativeSign()` 生成 14×6 色块并按 `configAssetOverrides` 保存（:8795-8817）
     · `renderSelectableSlotSharedAssets()` 把 `control_negative_sign_icon`
       作为「Shared slot artwork · Negative sign」列出（:15037-15055）
     · 上游说明：全局负号「Sleep Score / Stress 不可用时显示 --」，
       槽负号「只在数值为负时显示」（:13442-13445）
   本机 451 个官方归档实测：`negative_sign_icon` 582 处、`control_negative_sign_icon`
   818 处，**两者都没有任何 `_pos` 位置键** —— 所以这里绝不新增 `negative_sign_pos`，
   预览位置按数值组件左侧推导（与 `FaceScene.deriveIconAnchor` 同一条证据线）。

   ⚠ 本模块是**同构**的（Node 与浏览器都 import）：
     · 不出现 document / window / Buffer / fs / node:*
     · 只做数据规范化与位置计算；真正画像素由外壳（face-editor / 编译器）做。
   ============================================================ */
import { resolveComponentValue, sampleContextOf } from "./DesignSample.mjs";
import { DESIGN_CONTROL_METRICS } from "./DesignComponentDefaults.mjs";
import { normalizeRemovedLayers } from "./RemovedLayers.mjs";
export { normalizeRemovedLayers };

/** 上游生成负号小条的母版尺寸（800 画布）：14×6。 */
export const NEGATIVE_SIGN_BAR_SIZE = Object.freeze({ width: 14, height: 6 });

/* FX-1496 B6：**负海拔**的负号必须做成「整格」，不能是一条 14×6 的小横条。
   证据（上游 `watchfaceStudio.ts:1261-1274`，原文）：
     "The watch puts negative_sign_icon in front of the elevation digits **without centring it**,
      so COROS's own minus images are a full digit tall with the bar in the middle
      (7x26 beside 13x26 digits, bar at rows 11-15). A bare bar sat at the top of the number
      on the watch ('-7', 2026-11-18)."
   ⇒ 官方负号 = 与数字**同高**的一格（7 宽 × 26 高），横杠在正中间（11–15 行，5 行高）。
   比例就按这张真图反推：宽 = 高 × 7/26、杠高 = 高 × 5/26、上下居中。 */
export const NEGATIVE_SIGN_CELL = Object.freeze({
  /** 官方实测 7 宽 / 26 高。 */
  widthRatio: 7 / 26,
  /** 官方实测横杠 5 行 / 26 高。 */
  barRatio: 5 / 26,
});

/** 按数字高度算「整格负号」的几何（宽/高/杠高/杠顶）。高度取整到像素。 */
export function negativeSignCellSize(digitHeight) {
  const height = Math.max(2, Math.round(Number(digitHeight) || 0));
  const width = Math.max(1, Math.round(height * NEGATIVE_SIGN_CELL.widthRatio));
  const barHeight = Math.max(1, Math.round(height * NEGATIVE_SIGN_CELL.barRatio));
  const barTop = Math.max(0, Math.round((height - barHeight) / 2));
  return { width, height, barHeight, barTop };
}

/** 这个锚点是不是「负海拔」（只有海拔需要整格；温度有自己的负号键）。 */
export function negativeSignNeedsCell(component) {
  return String(component?.binding?.metric || "") === "elevation";
}

/**
 * 本单允许的配置资产键（**唯一真源**）。
 * 新增键前先回来看：上游是否有这个键、fields.mjs 是否认识、有没有位置语义。
 */
export const CONFIG_ASSET_DEFS = Object.freeze([
  {
    key: "negative_sign_icon",
    id: "config:negative_sign_icon",
    layerId: "configAsset:config:negative_sign_icon",
    label: "负号（全局）",
    templateIcon: "negativeSign",
    negativeOnly: true,
    slot: false,
    hint: "模板用它显示「--」（睡眠分数 / 压力不可用时）。不是可拖动元素。",
  },
  {
    key: "control_negative_sign_icon",
    id: "config:control_negative_sign_icon",
    layerId: "configAsset:config:control_negative_sign_icon",
    label: "负号（控件槽）",
    templateIcon: "controlNegativeSign",
    negativeOnly: true,
    slot: true,
    hint: "只在控件槽的数值为负时出现；模板里没有位置键，固件按数值排版。",
  },
  {
    /* 上游 `renderSelectableSlotSharedAssets`：Value colon 属于控件槽**共享图标**，
       只有双值类型（运动时长 1:24 / 日出 6:30 等）才用；**没有独立位置键**。
       时间冒号是另一条线（FX-1339 独立层），这里只认 control_colon_icon。 */
    key: "control_colon_icon",
    id: "config:control_colon_icon",
    layerId: "configAsset:config:control_colon_icon",
    label: "值冒号（控件槽）",
    templateIcon: "controlColon",
    negativeOnly: false,
    slot: true,
    kind: "control-colon",
    positionKey: "",
    hint: "只给双值类型用（如运动时长 1:24）；单值类型不需要。模板没有位置键，固件按数值排版。",
  },
  {
    /* 天气最低/最高温之间的分隔符。与 control_colon 不同：它有真实位置键
       `weather_temp_separator_icon_pos`（本机官方归档实测 16 处，位置=最低温盒右缘/上缘）。 */
    key: "weather_temp_separator_icon",
    id: "config:weather_temp_separator_icon",
    layerId: "configAsset:config:weather_temp_separator_icon",
    label: "天气双值分隔",
    templateIcon: "weatherTempSeparator",
    negativeOnly: false,
    slot: false,
    kind: "weather-separator",
    positionKey: "weather_temp_separator_icon_pos",
    hint: "最低温 / 最高温之间的分隔符；位置用模板现有的 weather_temp_separator_icon_pos。",
  },
]);

export const CONFIG_ASSET_BY_KEY = Object.freeze(Object.fromEntries(
  CONFIG_ASSET_DEFS.map((item) => [item.key, item]),
));
export const CONFIG_ASSET_BY_ID = Object.freeze(Object.fromEntries(
  CONFIG_ASSET_DEFS.map((item) => [item.id, item]),
));
export const CONFIG_ASSET_LAYER_IDS = Object.freeze(new Set(
  CONFIG_ASSET_DEFS.map((item) => item.layerId),
));

/** 预览时用「负值样例」覆盖的指标（这些字段真的可能小于 0）。 */
const NEGATIVE_CAPABLE_METRICS = Object.freeze(new Set([
  "temperature", "elevation", "weather_temp", "weather_temp_min", "weather_temp_max",
]));

const PNG_DATA_URL_RE = /^data:image\/png;base64,[A-Za-z0-9+/=\s]+$/i;
const isObj = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const finite = (value) => typeof value === "number" && Number.isFinite(value);

/** 与上游 `configAssetFolder()` 同算法：id → 稳定的目录名（编译与面板共用）。 */
export function configAssetFolder(id) {
  const safe = String(id || "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  let hash = 2166136261;
  for (const character of String(id || "")) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return `${safe.slice(0, 52)}-${(hash >>> 0).toString(36)}`.slice(0, 64);
}

/** 替换文件在归档里的相对路径（目标布局 / 800 布局都一样）。 */
export function configAssetRelativePath(id) {
  return `studio/${configAssetFolder(id)}/00.png`;
}

/** config.txt 里的写法（反斜杠，与模板/上游一致）。 */
export function configAssetConfigValue(id) {
  return configAssetRelativePath(id).replace(/\//g, "\\");
}

const SPLIT_CONTROL_IDS = new Set(DESIGN_CONTROL_METRICS.filter((item) => item.split === true).map((item) => item.id));
const WEATHER_MIN_METRIC = "weather_temp_min";
const WEATHER_MAX_METRIC = "weather_temp_max";
const WEATHER_TEMP_METRICS = new Set([WEATHER_MIN_METRIC, WEATHER_MAX_METRIC]);

function visibleComponents(design) {
  return (Array.isArray(design?.components) ? design.components : [])
    .filter((component) => component && component.visible !== false);
}

function numberMetric(component) {
  return component && component.type === "number" ? String(component.binding?.metric || "") : "";
}

/** 控件槽当前是否至少选中了一个**双值**指标（如运动时长）。 */
export function controlMetricsAreSplit(component) {
  const list = Array.isArray(component?.binding?.controlMetrics) ? component.binding.controlMetrics : [];
  return list.some((id) => SPLIT_CONTROL_IDS.has(String(id)));
}

/**
 * 值冒号（control_colon_icon）的上下文。
 * 上游只给「双值类型」用；单值类型必须能说清为什么灰掉。
 * @returns {{enabled:boolean, component:object|null, reason:string}}
 */
export function valueColonContext(design, selected = null, { templateFonts = null } = {}) {
  const reasonSingle = "这个数据只有一个值，不需要值冒号";
  const reasonSunriseset = "这个模板的日出/日落用 sunriseset_colon_icon，值冒号不适用";
  if (selected) {
    if (selected.type !== "number") return { enabled: false, component: null, reason: "先选中一个数值层" };
    const metric = numberMetric(selected);
    if (metric === "complication") {
      return controlMetricsAreSplit(selected)
        ? { enabled: true, component: selected, reason: "" }
        : { enabled: false, component: selected, reason: reasonSingle };
    }
    /* 日出/日落是 hour + minute 两段（上游 valueParts）。模板若已改用
       sunriseset_colon_icon，则 control_colon_icon 不是它的键 —— 明确说清。 */
    if (metric === "sunrise" || metric === "sunset") {
      return templateFonts?.sunriseFamily === "sunriseset"
        ? { enabled: false, component: selected, reason: reasonSunriseset }
        : { enabled: true, component: selected, reason: "" };
    }
    return { enabled: false, component: selected, reason: reasonSingle };
  }
  for (const component of visibleComponents(design)) {
    if (numberMetric(component) === "complication" && controlMetricsAreSplit(component)) {
      return { enabled: true, component, reason: "" };
    }
    if (["sunrise", "sunset"].includes(numberMetric(component))) {
      if (templateFonts?.sunriseFamily === "sunriseset") continue;
      return { enabled: true, component, reason: "" };
    }
  }
  return { enabled: false, component: null, reason: reasonSingle };
}

/**
 * 天气双值：最低温 + 最高温**两个层都在**才算双值。
 * 只有 weather_temp（当前温度）是单值，不能用分隔符。
 * @returns {{min:object|null, max:object|null, complete:boolean}}
 */
export function weatherDoublePair(design) {
  const components = visibleComponents(design);
  const min = components.find((component) => numberMetric(component) === WEATHER_MIN_METRIC) || null;
  const max = components.find((component) => numberMetric(component) === WEATHER_MAX_METRIC) || null;
  return { min, max, complete: Boolean(min && max) };
}

/** 天气双值分隔（weather_temp_separator_icon）的上下文。 */
export function weatherSeparatorContext(design, selected = null) {
  const reasonIncomplete = "天气双值需要同时有最低温和最高温两个数值层";
  const reasonNotWeather = "这个数据不是天气双值，不需要分隔符";
  const reasonSingleTemp = "当前温度只有一个值；最低/最高温才用分隔符";
  const pair = weatherDoublePair(design);
  if (selected) {
    if (selected.type !== "number") return { enabled: false, component: null, reason: "先选中一个数值层" };
    const metric = numberMetric(selected);
    if (WEATHER_TEMP_METRICS.has(metric)) {
      return pair.complete
        ? { enabled: true, component: selected, reason: "" }
        : { enabled: false, component: selected, reason: reasonIncomplete };
    }
    if (metric === "weather_temp") return { enabled: false, component: selected, reason: reasonSingleTemp };
    return { enabled: false, component: selected, reason: reasonNotWeather };
  }
  return pair.complete
    ? { enabled: true, component: pair.min || pair.max, reason: "" }
    : { enabled: false, component: pair.min || pair.max, reason: reasonIncomplete };
}

/** 配置图标在“当前设计/当前选中层”下是否可用。负号两键保持既有行为（恒可用）。 */
export function configAssetContext(design, key, selected = null, { templateFonts = null } = {}) {
  if (key === "control_colon_icon") return valueColonContext(design, selected, { templateFonts });
  if (key === "weather_temp_separator_icon") return weatherSeparatorContext(design, selected);
  return { enabled: true, component: null, reason: "" };
}

export function configAssetApplies(design, key) {
  return configAssetContext(design, key).enabled;
}

function parseConfigPos(text) {
  const match = /^\{\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\}$/.exec(String(text || "").trim());
  if (!match) return null;
  return { x: Number(match[1]), y: Number(match[2]) };
}

/**
 * 天气分隔符的 config 位置：
 *   · 模板有 `weather_temp_separator_icon_pos` ⇒ 原样使用（上游/官方归档的既有语义）；
 *   · 没有模板位置 ⇒ 按最低温盒子的右缘/上缘推算（本机官方归档实测位置正是这里）。
 * @returns {string} `{x,y}` 或 ""
 */
export function weatherSeparatorPosition(design, { screen = 800, templateFonts = null } = {}) {
  const pair = weatherDoublePair(design);
  if (!pair.complete) return "";
  const fromTemplate = parseConfigPos(
    templateFonts?.weatherTempSeparatorPos
    || templateFonts?.weatherTempSeparator?.pos
    || templateFonts?.icons?.weatherTempSeparator?.pos,
  );
  if (fromTemplate) return `{${Math.round(fromTemplate.x)},${Math.round(fromTemplate.y)}}`;
  const box = pair.min?.box;
  if (!box) return "";
  const k = Number(screen) > 0 ? Number(screen) / 800 : 1;
  return `{${Math.round((Number(box.x) + Number(box.w)) * k)},${Math.round(Number(box.y) * k)}}`;
}

/** 编辑器预览用的天气分隔符位置（母版 466 / 目标分辨率模板包）。 */
export function weatherSeparatorPreviewPosition(design, { masterSize = 800, templateScreen = 800, templateFonts = null } = {}) {
  const pair = weatherDoublePair(design);
  if (!pair.complete) return null;
  const fromTemplate = parseConfigPos(
    templateFonts?.weatherTempSeparatorPos
    || templateFonts?.weatherTempSeparator?.pos
    || templateFonts?.icons?.weatherTempSeparator?.pos,
  );
  if (fromTemplate) {
    const k = Number(templateScreen) > 0 ? Number(masterSize) / Number(templateScreen) : 1;
    return { x: fromTemplate.x * k, y: fromTemplate.y * k };
  }
  const box = pair.min?.box;
  if (!box) return null;
  return { x: Number(box.x) + Number(box.w), y: Number(box.y) };
}

/**
 * 规范化单个 replacement。**不猜**：不是 PNG dataUrl / 宽高非法 ⇒ 丢掉。
 * @returns {{dataUrl:string,width:number,height:number}|null}
 */
export function normalizeConfigAssetReplacement(raw) {
  if (!isObj(raw)) return null;
  const dataUrl = String(raw.dataUrl || "");
  if (!PNG_DATA_URL_RE.test(dataUrl)) return null;
  const width = Math.round(Number(raw.width));
  const height = Math.round(Number(raw.height));
  if (!finite(width) || !finite(height) || width <= 0 || height <= 0) return null;
  if (width > 4096 || height > 4096) return null;
  return { dataUrl, width, height };
}

/** 规范化 `design.configAssetOverrides`（旧稿缺省 = {}）。 */
export function normalizeConfigAssetOverrides(raw) {
  const out = {};
  if (!isObj(raw)) return out;
  for (const def of CONFIG_ASSET_DEFS) {
    const item = raw[def.id] ?? raw[def.key];
    if (!isObj(item)) continue;
    const next = {};
    if (typeof item.enabled === "boolean") next.enabled = item.enabled;
    const replacement = normalizeConfigAssetReplacement(item.replacement);
    if (replacement) next.replacement = replacement;
    if (item.nativeSize === true) next.nativeSize = true;
    if (finite(Number(item.scale)) && Number(item.scale) > 0 && Number(item.scale) <= 8) {
      next.scale = Number(item.scale);
    }
    if (Object.keys(next).length) out[def.id] = next;
  }
  return out;
}

/** 规范化 `design.removedLayers`：见 RemovedLayers.mjs（字符串 + 组件快照混合）。 */

/**
 * 旧稿迁移：补齐两个顶层字段，并清掉不认识的键/值。
 * 返回新对象（不改入参），`changed` 表示是否需要写回草稿。
 */
export function normalizeConfigAssetDesign(design) {
  if (!isObj(design)) return { design, changed: false };
  const before = JSON.stringify(design);
  const next = { ...design };
  const overrides = normalizeConfigAssetOverrides(design.configAssetOverrides);
  next.configAssetOverrides = overrides;
  next.removedLayers = normalizeRemovedLayers(design.removedLayers);
  return { design: next, changed: JSON.stringify(next) !== before };
}

export function configAssetOverrideOf(design, key) {
  const def = CONFIG_ASSET_BY_KEY[key];
  if (!def || !isObj(design?.configAssetOverrides)) return null;
  const item = design.configAssetOverrides[def.id];
  return isObj(item) ? item : null;
}

export function configAssetIsRemoved(design, key) {
  const def = CONFIG_ASSET_BY_KEY[key];
  if (!def) return false;
  const list = Array.isArray(design?.removedLayers) ? design.removedLayers : [];
  return list.includes(def.layerId);
}

/** 当前生效的替换（停用或没有替换都返回 null）。 */
export function configAssetActiveReplacement(design, key) {
  const override = configAssetOverrideOf(design, key);
  if (!override || override.enabled === false) return null;
  return normalizeConfigAssetReplacement(override.replacement);
}

/**
 * 面板状态：
 *   removed   已删除（removedLayers 里；等 FX-1345 的恢复路径）
 *   custom    我的替换生效
 *   disabled  我的替换停用（编译仍保留模板值）
 *   template  用模板原图
 *   missing   模板与本机都没有这张图
 */
export function configAssetStatus(design, key, { templateAvailable = false } = {}) {
  if (configAssetIsRemoved(design, key)) return "removed";
  const override = configAssetOverrideOf(design, key);
  if (override?.enabled === false) return "disabled";
  if (override?.replacement) return "custom";
  return templateAvailable ? "template" : "missing";
}

/** 替换在某个分辨率下的像素尺寸（母版 800 口径 → 设备像素）。 */
export function configAssetReplacementSize(replacement, { screen = 800, scale = 1, nativeSize = false } = {}) {
  if (!isObj(replacement)) return { width: 0, height: 0 };
  const ratio = nativeSize ? 1 : (Number(screen) > 0 ? Number(screen) / 800 : 1);
  const k = ratio * (finite(Number(scale)) && Number(scale) > 0 ? Number(scale) : 1);
  return {
    width: Math.max(1, Math.round(Number(replacement.width) * k)),
    height: Math.max(1, Math.round(Number(replacement.height) * k)),
  };
}

/**
 * 编译计划：每个键一行。**没有 replacement 或停用 = preserve**（保留模板值），
 * 只有 removedLayers 才是 delete（本单留下的恢复接口）。
 * `control_colon_icon` / `weather_temp_separator_icon` 还要求**当前设计确有双值类型**，
 * 否则 `skipped`（不在单值表盘上凭空写分隔符）。
 */
export function configAssetPlan(design, { screen = 800, templateFonts = null, selected = null, fallbackColon = null } = {}) {
  const items = [];
  for (const def of CONFIG_ASSET_DEFS) {
    const positionKey = String(def.positionKey || "");
    if (configAssetIsRemoved(design, def.key)) {
      items.push({ key: def.key, id: def.id, action: "delete", ...(positionKey ? { positionKey } : {}) });
      continue;
    }
    const context = configAssetContext(design, def.key, selected, { templateFonts });
    if (!context.enabled) {
      items.push({
        key: def.key,
        id: def.id,
        action: "skipped",
        reason: context.reason,
        ...(positionKey ? { positionKey } : {}),
      });
      continue;
    }
    const override = configAssetOverrideOf(design, def.key);
    let replacement = configAssetActiveReplacement(design, def.key);
    /* FX-1927：控件槽的双值时间（运动时长 / 日出 / 日落）需要值冒号。
       模板没有自带 colon、用户也没有替换时，用编译侧生成的两个圆点（与内核 renderControlColonIcon 同形），
       否则表上 H:MM 中间是空的。生成物已经按目标分辨率画好，直接按原生尺寸落包。 */
    const nativeFallback = !replacement && def.key === "control_colon_icon" && override?.enabled !== false && fallbackColon?.dataUrl ? fallbackColon : null;
    if (nativeFallback) replacement = nativeFallback;
    const positionValue = def.kind === "weather-separator"
      ? weatherSeparatorPosition(design, { screen, templateFonts })
      : "";
    const positionSource = def.kind === "weather-separator"
      ? (templateFonts?.weatherTempSeparatorPos
        || templateFonts?.weatherTempSeparator?.pos
        || templateFonts?.icons?.weatherTempSeparator?.pos ? "template" : "derived")
      : "";
    if (!replacement) {
      items.push({
        key: def.key,
        id: def.id,
        action: "preserve",
        reason: override?.enabled === false ? "disabled" : "no-replacement",
        ...(positionKey ? { positionKey, positionValue, positionSource } : {}),
      });
      continue;
    }
    const size = nativeFallback
      ? { width: Math.max(1, Math.round(Number(nativeFallback.width) || 1)), height: Math.max(1, Math.round(Number(nativeFallback.height) || 1)) }
      : configAssetReplacementSize(replacement, {
        screen,
        scale: Number(override?.scale) || 1,
        nativeSize: override?.nativeSize === true,
      });
    items.push({
      key: def.key,
      id: def.id,
      action: "replace",
      value: configAssetConfigValue(def.id),
      relativePath: configAssetRelativePath(def.id),
      width: size.width,
      height: size.height,
      replacement,
      ...(positionKey ? { positionKey, positionValue, positionSource } : {}),
    });
  }
  return { items };
}

export function configAssetPreserveKeys(design, options = {}) {
  const keys = [];
  for (const item of configAssetPlan(design, options).items) {
    if (item.action !== "preserve") continue;
    keys.push(item.key);
    if (item.positionKey) keys.push(item.positionKey);
  }
  return keys;
}

export function configAssetDeleteKeys(design) {
  const keys = [];
  for (const item of configAssetPlan(design).items) {
    if (item.action !== "delete") continue;
    keys.push(item.key);
    if (item.positionKey) keys.push(item.positionKey);
  }
  return keys;
}

/**
 * 单张配置资产在预览里的落点。
 * 位置**不是**新键：按数值字段左侧推导（模板只给图、不给坐标）。
 * @returns {{show:boolean, reason?:string, x?:number, y?:number, width?:number, height?:number, dataUrl?:string, source?:string}}
 */
export function negativeSignPreviewPlan({
  key,
  override = null,
  templateIcon = null,
  templateScreen = 800,
  masterSize = 800,
  sampleValue = null,
  anchorBox = null,
  removed = false,
  scale = 1,
  gap = 2,
} = {}) {
  if (removed) return { show: false, reason: "removed" };
  if (!anchorBox || !finite(Number(anchorBox.x)) || !finite(Number(anchorBox.y))) {
    return { show: false, reason: "no-anchor" };
  }
  /* 负号只在**数值真的为负**时出现 —— 不允许“永远显示”的假预览。 */
  if (!finite(Number(sampleValue)) || Number(sampleValue) >= 0) {
    return { show: false, reason: "sample-not-negative" };
  }
  const k = finite(Number(scale)) && Number(scale) > 0 ? Number(scale) : 1;
  const replacement = normalizeConfigAssetReplacement(override?.replacement);
  let width = 0, height = 0, dataUrl = "", source = "";
  if (replacement && override?.enabled !== false) {
    width = replacement.width * k;
    height = replacement.height * k;
    dataUrl = replacement.dataUrl;
    source = "replacement";
  } else if (templateIcon?.frames?.[0]) {
    /* 模板包是按目标分辨率抽的；换到当前设计母版（默认 800）要乘 masterSize/screen。 */
    const tpl = Number(templateScreen) > 0 ? Number(masterSize) / Number(templateScreen) : 1;
    width = Number(templateIcon.w || 0) * tpl * k;
    height = Number(templateIcon.h || 0) * tpl * k;
    dataUrl = templateIcon.frames[0];
    source = "template";
  }
  if (!(width > 0) || !(height > 0) || !dataUrl) return { show: false, reason: "no-image" };
  const box = {
    x: Number(anchorBox.x) * k,
    y: Number(anchorBox.y) * k,
    w: Number(anchorBox.w) * k,
    h: Number(anchorBox.h) * k,
  };
  return {
    show: true,
    configKey: key,
    source,
    dataUrl,
    width,
    height,
    x: Math.max(0, box.x - width - gap * k),
    y: box.y + (box.h - height) / 2,
  };
}

/**
 * 把设计稿里能挂负号的数值层找出来：
 *   · 控件槽负号 → `metric === "complication"` 的层（数值在槽里）
 *   · 全局负号   → 温度 / 海拔 / 天气温度这类**真的会为负**的字段
 * 找不到就不画（不拿中心/占位图假装）。
 */
function negativeAnchorFor(design, def) {
  const components = Array.isArray(design?.components) ? design.components : [];
  for (const component of components) {
    if (!component || component.visible === false) continue;
    if (component.type !== "number") continue;
    const metric = String(component.binding?.metric || "");
    if (def.slot) {
      if (metric === "complication") return component;
      continue;
    }
    if (NEGATIVE_CAPABLE_METRICS.has(metric)) return component;
  }
  return null;
}

/**
 * 通用配置图标预览（值冒号 / 天气分隔符）：位置由调用方给，图来自替换或模板。
 */
function configAssetImagePlan({ key, override, templateIcon, templateScreen, masterSize, x, y, scale, removed }) {
  if (removed) return { configKey: key, show: false, reason: "removed" };
  const k = finite(Number(scale)) && Number(scale) > 0 ? Number(scale) : 1;
  const replacement = normalizeConfigAssetReplacement(override?.replacement);
  let width = 0, height = 0, dataUrl = "", source = "";
  if (replacement && override?.enabled !== false) {
    width = replacement.width * k;
    height = replacement.height * k;
    dataUrl = replacement.dataUrl;
    source = "replacement";
  } else if (templateIcon?.frames?.[0]) {
    const tpl = Number(templateScreen) > 0 ? Number(masterSize) / Number(templateScreen) : 1;
    width = Number(templateIcon.w || 0) * tpl * k;
    height = Number(templateIcon.h || 0) * tpl * k;
    dataUrl = templateIcon.frames[0];
    source = "template";
  }
  if (!(width > 0) || !(height > 0) || !dataUrl) return { configKey: key, show: false, reason: "no-image" };
  return {
    configKey: key,
    show: true,
    source,
    dataUrl,
    width,
    height,
    x: Math.max(0, Number(x) || 0),
    y: Math.max(0, Number(y) || 0),
  };
}

/**
 * 生成预览计划（face-editor 的逐帧绘制直接消费）。
 * @param {{design:object, templateIcons?:object, templateScreen?:number, masterSize?:number,
 *          at?:Date, values?:object, forceNegative?:boolean, scale?:number, selected?:object}} input
 */
export function configAssetPreviewPlans({
  design,
  templateIcons = null,
  templateFonts = null,
  templateScreen = 800,
  masterSize = 800,
  at = null,
  values = {},
  forceNegative = false,
  scale = 1,
  selected = null,
} = {}) {
  const ctx = sampleContextOf({
    ...(at instanceof Date ? { at } : {}),
    ...(isObj(values) ? { values } : {}),
  });
  const plans = [];
  for (const def of CONFIG_ASSET_DEFS) {
    const override = configAssetOverrideOf(design, def.key);
    const removed = configAssetIsRemoved(design, def.key);
    if (def.kind === "control-colon") {
      const context = valueColonContext(design, selected, { templateFonts });
      if (!context.enabled || !context.component?.box) {
        plans.push({ configKey: def.key, show: false, reason: context.reason || "single-value" });
        continue;
      }
      const k = finite(Number(scale)) && Number(scale) > 0 ? Number(scale) : 1;
      const box = context.component.box;
      const templateIcon = templateIcons?.[def.templateIcon] || null;
      const replacement = configAssetActiveReplacement(design, def.key);
      const tpl = Number(templateScreen) > 0 ? Number(masterSize) / Number(templateScreen) : 1;
      const w = replacement ? replacement.width * k : Number(templateIcon?.w || 0) * tpl * k;
      const h = replacement ? replacement.height * k : Number(templateIcon?.h || 0) * tpl * k;
      plans.push(configAssetImagePlan({
        key: def.key, override, templateIcon, templateScreen, masterSize,
        x: Number(box.x) * k + (Number(box.w) * k - w) / 2,
        y: Number(box.y) * k + (Number(box.h) * k - h) / 2,
        scale, removed,
      }));
      continue;
    }
    if (def.kind === "weather-separator") {
      const pair = weatherDoublePair(design);
      if (!pair.complete) {
        plans.push({ configKey: def.key, show: false, reason: "no-double-value" });
        continue;
      }
      const pos = weatherSeparatorPreviewPosition(design, {
        masterSize, templateScreen,
        templateFonts: templateFonts || templateIcons,
      });
      if (!pos) {
        plans.push({ configKey: def.key, show: false, reason: "no-anchor" });
        continue;
      }
      const k = finite(Number(scale)) && Number(scale) > 0 ? Number(scale) : 1;
      plans.push(configAssetImagePlan({
        key: def.key, override, templateIcon: templateIcons?.[def.templateIcon] || null,
        templateScreen, masterSize, x: pos.x * k, y: pos.y * k, scale, removed,
      }));
      continue;
    }
    /* 负号两键：沿用 FX-1343 的负值样例口径。 */
    const anchor = negativeAnchorFor(design, def);
    if (!anchor) {
      plans.push({ configKey: def.key, show: false, reason: "no-anchor" });
      continue;
    }
    let sampleValue = null;
    try {
      const resolved = resolveComponentValue(anchor, ctx);
      sampleValue = resolved?.value;
    } catch { sampleValue = null; }
    if (forceNegative) sampleValue = -3;
    plans.push(negativeSignPreviewPlan({
      key: def.key,
      override,
      templateIcon: templateIcons?.[def.templateIcon] || null,
      templateScreen,
      masterSize,
      sampleValue,
      anchorBox: anchor.box,
      removed,
      scale,
    }));
  }
  return plans;
}

/**
 * 配置资产在面板里该显示的缩略图（替换优先，否则模板）。
 * 没图返回 ""（面板显示占位，不拿假图）。
 */
export function configAssetThumbnail(design, key, templateIcons = null) {
  const def = CONFIG_ASSET_BY_KEY[key];
  if (!def) return "";
  const replacement = configAssetActiveReplacement(design, key);
  if (replacement) return replacement.dataUrl;
  const icon = templateIcons?.[def.templateIcon];
  return icon?.frames?.[0] || "";
}

/* ============================================================
   P48：空白键清理（configOverrides 里值为空/纯空白的条目）
   ------------------------------------------------------------
   空值写进 config 等于「把这个键设成空」—— 固件会把它当缺键，
   预览却可能按默认值画，形成「预览对、表上不对」。所以给一个明确入口清掉。
   ============================================================ */
export function blankConfigEntryKeys(configOverrides) {
  const map = configOverrides && typeof configOverrides === "object" ? configOverrides : {};
  return Object.keys(map).filter((key) => {
    const value = map[key];
    return value === null || value === undefined || (typeof value === "string" && value.trim() === "");
  }).sort();
}

export function stripBlankConfigEntries(configOverrides) {
  const map = configOverrides && typeof configOverrides === "object" ? configOverrides : {};
  const blanks = new Set(blankConfigEntryKeys(map));
  return Object.fromEntries(Object.entries(map).filter(([key]) => !blanks.has(key)));
}
