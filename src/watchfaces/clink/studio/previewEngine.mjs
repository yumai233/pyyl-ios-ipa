/* ============================================================
   studio/previewEngine — 预览/画布的 engine 入口（P30）
   ------------------------------------------------------------
   目标：预览与画布只认**一个**场景描述（engine document + 绘制序 + 缩放 + AOD），
   而不是各自去读设计对象。渲染像素仍由现有画笔完成（engine 侧画布尚未移植），
   所以这里做的是**接缝**：谁要画，先 `previewScene()`；谁要改，先 `applyEngineCommand()`。

   同时给出 `previewParity()`：把「拖拽 / 缩放 / 字体 / AOD / 控件槽 / 图表」
   逐项和 engine 的规则对齐；**没数据就说 NOT_PRESENT，不假装通过**。
   ============================================================ */
import { toEngineDocument, applyEngineCommand, compareDocuments, createHistory } from "./editorBridge.mjs";
import { AOD_DIM_FACTOR, dimHexColor } from "./renderMath.mjs";
import { glyphSourceFor, FontMissingError } from "./fonts.mjs";
import { slotKeys } from "./controlSlot.mjs";
import { CHART_PAGE_RULES, validateChartPages } from "./charts.mjs";
/* 控件槽的指标 → 键前缀，只认编辑器已有的那张表（不另开一份清单，协议 9）。 */
import { DESIGN_CONTROL_METRICS } from "../../editor/DesignComponentDefaults.mjs";

export const PREVIEW_ENGINE_VERSION = 1;
export const MASTER_SIZE = 800;
/** 谁画：`engine` = engine 场景 + 现有画笔；`legacy` = 旧路径（未接 engine）。 */
export const PREVIEW_ENGINE_MODES = Object.freeze(["engine", "legacy"]);
/* 切换开关：像素画笔尚未 engine 化（P22 只到纯数学），默认先走 legacy，
   翻转需要 `previewScene()` 的画布实现 —— 见 docs/CLINK-PREVIEW-P30.md「为什么没删」。 */
export const PREVIEW_ENGINE_DEFAULT_MODE = "legacy";

/** 绘制序：z 小的先画，同 z 按数组下标（与 DesignRender.orderComponentsForPaint 同规则）。 */
export function paintOrderOf(components = []) {
  return (Array.isArray(components) ? components : [])
    .map((component, index) => ({ id: String(component?.id ?? ""), z: Number.isFinite(component?.z) ? component.z : 0, index }))
    .sort((a, b) => (a.z - b.z) || (a.index - b.index))
    .map((item) => item.id)
    .filter((id) => id);
}

/**
 * 一次预览需要的全部信息。
 * @param {object} design 设计（`components[].box` 就是母版坐标）
 * @param {{screen?:number, mode?:string}} [options]
 */
export function previewScene(design, { screen = 390, mode = PREVIEW_ENGINE_DEFAULT_MODE } = {}) {
  if (!PREVIEW_ENGINE_MODES.includes(mode)) throw new Error(`未知预览模式 ${mode}`);
  const size = Number(screen);
  if (!Number.isFinite(size) || size <= 0) throw new Error("screen 必须是正数");
  const masterWidth = Number(design?.master?.width) || MASTER_SIZE;
  const masterHeight = Number(design?.master?.height) || MASTER_SIZE;
  const doc = toEngineDocument(design);
  const order = paintOrderOf(design?.components);
  const background = String(design?.background?.color || "#000000");
  return {
    version: PREVIEW_ENGINE_VERSION,
    mode,
    screen: size,
    master: { width: masterWidth, height: masterHeight },
    scale: size / masterWidth,
    doc,
    order,
    aod: {
      dimFactor: AOD_DIM_FACTOR,
      background,
      dimmedBackground: dimHexColor(background, AOD_DIM_FACTOR),
    },
  };
}

/* ---------- 字体：设计字段 → engine 描述 ---------- */

const ROLE_BY_TYPE = Object.freeze({
  time: "hours", date: "day", battery: "battery", number: "complication",
  heartRate: "complication", temperature: "temperature", weather: "temperature",
});

export function fontRoleForComponent(component) {
  const type = String(component?.type || "");
  const binding = component?.binding || {};
  if (type === "time" && String(binding.part || "").includes("second")) return "seconds";
  if (type === "time" && /^minute/i.test(String(binding.part || ""))) return "minutes";
  if (type === "date") {
    if (/week/i.test(String(binding.part || ""))) return "weekday";
    if (/month/i.test(String(binding.part || ""))) return "month";
    return "day";
  }
  return ROLE_BY_TYPE[type] || null;
}

/**
 * 组件 → engine 字体描述。
 *   · 显式 custom + family ⇒ `local`（随包字库在发布时栅格，预览用本机同名字体）；
 *   · 显式 custom + 官方字体 ⇒ `official`（按用途）；
 *   · template + 有模板字模目录 ⇒ `template`；
 *   · template 但没有字模目录 ⇒ **显式 fallback**（`fallback:true`），固件会退回内置字库。
 * 最后一种不是静默替换：调用方必须把它当告警展示（`FONT_TEMPLATE_FALLBACK`）。
 */
export function fontDescriptorForComponent(component, { templateFontFolder = null } = {}) {
  const style = component?.style || {};
  const official = style.officialFont && typeof style.officialFont === "object" ? style.officialFont : null;
  const family = String(style.fontFamily || "").trim();
  const custom = style.fontSource === "custom";
  const role = fontRoleForComponent(component);
  if (custom && official && role) return { descriptor: { source: "official", role }, fallback: false };
  if (custom && family) return { descriptor: { source: "local", family }, fallback: false };
  if (templateFontFolder) return { descriptor: { source: "template", folder: templateFontFolder }, fallback: false };
  if (role) return { descriptor: { source: "official", role }, fallback: true, code: "FONT_TEMPLATE_FALLBACK" };
  return { descriptor: null, fallback: true, code: "FONT_NO_ROLE" };
}

/** 解析每个文字组件的字形来源；缺字体给出明确 code，不换字体。 */
export function resolveDesignFonts(design, { templateFontFolder = null } = {}) {
  const out = [];
  for (const component of design?.components || []) {
    if (!["time", "date", "battery", "number", "heartRate", "temperature", "weather"].includes(String(component?.type || ""))) continue;
    const mapped = fontDescriptorForComponent(component, { templateFontFolder });
    const row = { id: String(component?.id ?? ""), type: String(component?.type || ""), fallback: mapped.fallback === true, code: mapped.code || null, resolved: null };
    if (!mapped.descriptor) { out.push({ ...row, status: "MISSING" }); continue; }
    try {
      row.resolved = glyphSourceFor(mapped.descriptor);
      row.status = "OK";
    } catch (error) {
      if (!(error instanceof FontMissingError)) throw error;
      row.status = "MISSING";
      row.code = error.code === "FONT_MISSING" ? (row.code || "FONT_MISSING") : error.code;
    }
    out.push(row);
  }
  return out;
}

/* ---------- 逐项对齐 ---------- */

const ok = (detail) => ({ status: "OK", detail });
const notPresent = (reason) => ({ status: "NOT_PRESENT", detail: reason });

/**
 * 预览 ↔ engine 一致性检查。返回每个功能一项；`NOT_PRESENT` 表示**没有数据可验**，
 * 不是通过。`mismatches` 只装真正对不上的。
 */
export function previewParity(design, {
  screen = 390, templateFontFolder = null, chartPages = null, config = null,
} = {}) {
  const scene = previewScene(design, { screen, mode: "engine" });
  const features = {};
  const mismatches = [];
  const unverified = [];
  const bad = (feature, code, detail) => { mismatches.push({ feature, code, detail }); };

  /* 1. 拖拽：engine 文档 = 设计盒子；移动往返必须回到原样 */
  const components = (design?.components || []).filter((c) => c && String(c.id || ""));
  if (!components.length) {
    features.drag = notPresent("设计里没有图层");
    unverified.push("drag");
  } else {
    const before = scene.doc;
    const ids = components.map((c) => String(c.id));
    const moved = applyEngineCommand(createHistory(), before, { type: "move", ids, dx: 7, dy: -3 });
    const back = applyEngineCommand(createHistory(), moved.doc, { type: "move", ids, dx: -7, dy: 3 });
    const roundTrip = compareDocuments(before, back.doc);
    const drift = compareDocuments(before, moved.doc);
    features.drag = roundTrip.ok && drift.moved.some((m) => m.dx === 7 && m.dy === -3)
      ? ok(`${ids.length} 层往返无漂移`)
      : (bad("drag", "DRAG_ROUNDTRIP", JSON.stringify({ roundTrip, drift })), { status: "MISMATCH", detail: "移动往返有漂移" });
  }

  /* 2. 缩放：画布缩放 = screen / 母版宽；母版坐标不许被二次缩放 */
  const wantedScale = Number(screen) / scene.master.width;
  const doubled = components.some((c) => {
    const layer = scene.doc.layers.find((l) => l.id === String(c.id));
    return !layer || Number(layer.w) !== Number(c?.box?.w) || Number(layer.x) !== Number(c?.box?.x);
  });
  features.scale = Math.abs(scene.scale - wantedScale) < 1e-9 && !doubled
    ? ok(`scale ${scene.scale.toFixed(4)} = ${screen}/${scene.master.width}`)
    : (bad("scale", doubled ? "SCALE_DOUBLE_APPLIED" : "SCALE_FACTOR", `scale=${scene.scale} wanted=${wantedScale}`), { status: "MISMATCH", detail: "缩放不一致" });

  /* 3. 字体：每个文字组件都要能解析；template 无字模 ⇒ 显式 fallback 告警 */
  const fonts = resolveDesignFonts(design, { templateFontFolder });
  if (!fonts.length) {
    features.font = notPresent("设计里没有文字组件");
    unverified.push("font");
  } else {
    const missing = fonts.filter((f) => f.status === "MISSING");
    const fallback = fonts.filter((f) => f.fallback);
    for (const f of missing) bad("font", f.code || "FONT_MISSING", `${f.id} (${f.type}) 解析不到字形`);
    features.font = missing.length
      ? { status: "MISMATCH", detail: `${missing.length} 个组件缺字体` }
      : ok(`${fonts.length} 个文字组件解析成功${fallback.length ? `，${fallback.length} 个走模板回退（告警）` : ""}`);
  }

  /* 4. AOD：压暗系数与背景压暗结果 */
  const dimValid = scene.aod.dimFactor > 0 && scene.aod.dimFactor < 1
    && /^#[0-9a-f]{6}$/i.test(scene.aod.dimmedBackground);
  features.aod = dimValid
    ? ok(`dim ${scene.aod.dimFactor}，背景 ${scene.aod.background} → ${scene.aod.dimmedBackground}`)
    : (bad("aod", "AOD_DIM_INVALID", JSON.stringify(scene.aod)), { status: "MISMATCH", detail: "AOD 压暗参数非法" });

  /* 5. 控件槽：`complication` 图层的指标必须在编辑器那张指标表里，键前缀能取到 key */
  const slots = components.filter((c) => String(c.type || "") === "complication");
  if (!slots.length) {
    features.controlSlot = notPresent("设计里没有控件槽图层");
    unverified.push("controlSlot");
  } else {
    const prefixOf = (metric) => DESIGN_CONTROL_METRICS.find((m) => m.id === String(metric || ""))?.prefix || null;
    const problems = [];
    for (const c of slots) {
      const prefix = prefixOf(c?.binding?.metric);
      if (!prefix) { problems.push({ code: "SLOT_METRIC_UNKNOWN", detail: `${c.id} metric=${c?.binding?.metric}` }); continue; }
      const keys = slotKeys(prefix);
      if (!keys || !keys.rect) { problems.push({ code: "SLOT_PREFIX_UNKNOWN", detail: `${c.id} prefix=${prefix}` }); continue; }
      if (config && !(keys.rect in config)) problems.push({ code: "SLOT_KEY_ABSENT", detail: `${c.id} 缺 ${keys.rect}` });
    }
    for (const p of problems) bad("controlSlot", p.code, p.detail);
    features.controlSlot = problems.length
      ? { status: "MISMATCH", detail: `${problems.length} 个槽不可用` }
      : ok(`${slots.length} 个槽可识别${config ? "，config 的 rect 键齐全" : "（未给 config，未验键）"}`);
  }

  /* 6. 图表：`chart_page` 图层的页 id 必须来自 engine 的六页表，且至少留一页 */
  const derivedPages = components.filter((c) => String(c.type || "") === "chart_page").map((c) => String(c?.binding?.page || ""));
  const pages = Array.isArray(chartPages) ? chartPages : (Array.isArray(design?.chartPages) ? design.chartPages : (derivedPages.length ? derivedPages : null));
  if (!pages) {
    features.chart = notPresent("设计没有 chartPages，无法验证");
    unverified.push("chart");
  } else {
    const known = new Set(CHART_PAGE_RULES.map((p) => p.id));
    const unknownPages = pages.filter((id) => !known.has(id));
    for (const id of unknownPages) bad("chart", "CHART_PAGE_UNKNOWN", id);
    const valid = validateChartPages(pages);
    if (!valid.ok) bad("chart", "CHART_PAGES_EMPTY", valid.errors.join("；"));
    features.chart = unknownPages.length || !valid.ok
      ? { status: "MISMATCH", detail: "图表页不合法" }
      : ok(`${pages.length} 页：${pages.join(", ")}`);
  }

  return { ok: mismatches.length === 0, features, mismatches, unverified };
}
