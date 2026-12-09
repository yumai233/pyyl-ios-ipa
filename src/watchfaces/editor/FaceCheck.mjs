/* ============================================================
   FaceCheck —— FX-1227：表盘体检（纯判定，不碰 DOM / 不改设计）
   ------------------------------------------------------------
   六类检查，阈值就写在这里（测试也从这里取，避免"文档一个数、代码另一个数"）：
   ⚠ 坐标是**编辑器坐标 466×466**（壳层里的设计稿就是这一套；发布前才 `toAuthoringCoords`
   放大到 800）。所以 master 必须是 466，不能拿 800 去判。

     ① out_of_bounds   越界：box 任一边超出 0..466；或包围盒**中心**落在表盘圆外
                        （圆 = 中心 (233,233)、半径 233 的安全区）。
     ② overlap         重叠：两层相交面积 > **较小者面积的 40%**。
     ③ too_many_data   数据过多：`type === "number"` 超过 **10** 个（对齐 FX-1205 上限）。
     ④ low_contrast    对比度低：文字颜色与背景的 WCAG 对比度 **< 3:1**。
     ⑤ missing_asset   资源缺失：background/binding 的 imageId、自定义字体 fontId
                        在本机存储里找不到（调用方传 hasImage / hasFont）。
     ⑥ aod_orphan      息屏孤儿覆盖：modeOverrides 指向已不存在的组件
                        —— 复用 DesignModes.pruneStaleModeOverrides，口径与 FX-1204 完全一致。

   安全修复（只做这三种，其余一律只定位）：
     · 越界 → `update_component` 把 box 收回画布内；
     · 数据过多 → UI 定位到数据清单（不改设计，返回 { kind: "locate_data" }）；
     · 息屏孤儿 → 用修剪后的 modeOverrides 覆盖（复用同一个 prune 结果）。
   ============================================================ */
import { pruneStaleModeOverrides } from "./DesignModes.mjs";
import { withProjectedLayers } from "./DesignLayerModel.mjs";
/* CLINK-G22：常亮最多 4 个实时值（唯一判据模块）。 */
import { AOD_LIVE_VALUE_LIMIT, aodLiveValueIssue } from "./AodLimits.mjs";
/* FX-1361：重复时间层（同组固件键只能有一个写入者）。 */
import { duplicateTimeLayerIds } from "./EditorClock.mjs";

export const CHECK_LIMITS = Object.freeze({
  master: 466,
  overlapRatio: 0.4,   // 相交面积 / 较小者面积 > 40% 才算重叠
  maxDataSlots: 10,    // 与 FX-1205 的「实时数据最多 10 项」一致
  aodLiveValues: 4,    // 常亮最多 4 个实时值（REF:152-153）
  minContrast: 3,      // WCAG AA 大字下限
});

export const CHECK_KINDS = Object.freeze([
  "out_of_bounds", "overlap", "too_many_data", "aod_too_many_values", "low_contrast", "missing_asset", "aod_orphan",
]);

export const CHECK_KIND_LABELS = Object.freeze({
  out_of_bounds: "越界",
  overlap: "重叠",
  too_many_data: "数据过多",
  aod_too_many_values: "常亮实时值过多",
  low_contrast: "对比度低",
  missing_asset: "资源缺失",
  aod_orphan: "息屏孤儿覆盖",
});

const TEXT_TYPES = new Set(["time", "date", "number", "text", "heartRate", "battery", "progress"]);
const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

const isObj = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const finite = (n) => typeof n === "number" && Number.isFinite(n);

/* ---------------- 颜色 / 对比度 ---------------- */

function hexToRgb(hex) {
  const text = String(hex || "").trim();
  if (!HEX_RE.test(text)) return null;
  const body = text.slice(1);
  const full = body.length === 3 ? body.split("").map((ch) => ch + ch).join("") : body;
  return {
    r: parseInt(full.slice(0, 2), 16),
    g: parseInt(full.slice(2, 4), 16),
    b: parseInt(full.slice(4, 6), 16),
  };
}

function channelLuminance(value) {
  const v = value / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

/** WCAG 相对亮度；非法颜色返回 null。 */
export function relativeLuminance(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return null;
  return 0.2126 * channelLuminance(rgb.r) + 0.7152 * channelLuminance(rgb.g) + 0.0722 * channelLuminance(rgb.b);
}

/** WCAG 对比度（1..21）；任一颜色非法返回 null。 */
export function contrastRatio(a, b) {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  if (la === null || lb === null) return null;
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}

/* ---------------- 几何 ---------------- */

function boxOf(component) {
  const box = isObj(component?.box) ? component.box : null;
  if (!box) return null;
  const { x, y, w, h } = box;
  if (!finite(x) || !finite(y) || !finite(w) || !finite(h)) return null;
  return { x, y, w, h };
}

/** 两框相交面积（没有交集 = 0）。 */
export function overlapArea(a, b) {
  if (!a || !b) return 0;
  const width = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}

/** 越界判定 + 安全修复的 box（收回画布内；比画布还大就同时收窄）。 */
export function clampBox(box, master = CHECK_LIMITS.master) {
  if (!box) return null;
  const x = Math.min(Math.max(0, box.x), Math.max(0, master));
  const y = Math.min(Math.max(0, box.y), Math.max(0, master));
  const w = Math.max(1, Math.min(box.w, master - x));
  const h = Math.max(1, Math.min(box.h, master - y));
  return { x, y, w, h };
}

function outOfCanvas(box, master) {
  /* 2026-12-01：浮点/缩放误差允许 1px 容差。
     实测移动端「明明没超出 466」却被拦：box 是 466.00000000000006 或 466.4 这类
     亚像素值，视觉上完全在画布内。真正超出 1px 以上的仍然拦。 */
  const EPS = 1;
  return box.x < -EPS || box.y < -EPS || box.x + box.w > master + EPS || box.y + box.h > master + EPS;
}

/** 包围盒中心是否落在表盘圆外（圆 = 母版内切圆）。 */
function centerOutsideCircle(box, master) {
  const c = master / 2;
  const dx = box.x + box.w / 2 - c;
  const dy = box.y + box.h / 2 - c;
  return Math.hypot(dx, dy) > c;
}

/* ---------------- 资源 ---------------- */

function imageRefs(design) {
  const refs = [];
  const bg = isObj(design?.background) ? design.background : null;
  if (bg && typeof bg.imageId === "string" && bg.imageId) refs.push({ id: bg.imageId, where: "design/background/imageId", componentId: "" });
  for (const component of Array.isArray(design?.components) ? design.components : []) {
    const id = isObj(component) && typeof component.binding?.imageId === "string" ? component.binding.imageId : "";
    if (id) refs.push({ id, where: `component/${component.id}/binding/imageId`, componentId: String(component.id || "") });
  }
  const modes = isObj(design?.modeOverrides) ? design.modeOverrides : null;
  if (modes && isObj(modes.aod) && isObj(modes.aod.background)) {
    const id = typeof modes.aod.background.imageId === "string" ? modes.aod.background.imageId : "";
    if (id) refs.push({ id, where: "design/modeOverrides/aod/background/imageId", componentId: "" });
  }
  /* FX-1533：亮屏前景图（icon2 通道）。 */
  if (isObj(design?.foreground)) {
    const id = typeof design.foreground.imageId === "string" ? design.foreground.imageId : "";
    if (id) refs.push({ id, where: "design/foreground/imageId", componentId: "" });
  }
  /* FX-1370：息屏前景层也是会随包的图（缺了编译会拒），体检要一起看。 */
  if (modes && isObj(modes.aod) && isObj(modes.aod.foreground)) {
    const id = typeof modes.aod.foreground.imageId === "string" ? modes.aod.foreground.imageId : "";
    if (id) refs.push({ id, where: "design/modeOverrides/aod/foreground/imageId", componentId: "" });
  }
  return refs;
}

/* ---------------- 主入口 ---------------- */

/**
 * @param {object} design  design.json（只读；函数内不修改）
 * @param {{
 *   hasImage?: (id:string)=>boolean,
 *   hasFont?: (fontId:string, component:object)=>boolean,
 *   limits?: typeof CHECK_LIMITS,
 * }} [options]
 * @returns {{ issues:Array, summary:{total:number, errors:number, warnings:number, fixable:number}, limits:object }}
 */
export function runFaceCheck(design, options = {}) {
  /* FX-1275：三类层也参与体检（与渲染/编译同一份投影）。 */
  design = withProjectedLayers(design);
  const limits = { ...CHECK_LIMITS, ...(isObj(options.limits) ? options.limits : {}) };
  const hasImage = typeof options.hasImage === "function" ? options.hasImage : () => true;
  const hasFont = typeof options.hasFont === "function" ? options.hasFont : () => true;
  const components = (Array.isArray(design?.components) ? design.components : [])
    .filter((component) => isObj(component) && typeof component.id === "string" && component.id);
  const issues = [];

  /* ① 越界（画布 + 圆形安全区） */
  for (const component of components) {
    /* 2026-12-01：隐藏层不参与越界判定 —— 用户看不到、发布也不会画它，
       却会因为它在画布外把整单发布拦住（移动端实测「明明没超出 466」）。 */
    if (component.visible === false) continue;
    const box = boxOf(component);
    if (!box) continue;
    if (outOfCanvas(box, limits.master)) {
      const clamped = clampBox(box, limits.master);
      issues.push({
        key: `out_of_bounds:${component.id}`,
        kind: "out_of_bounds",
        level: "error",
        title: `${component.name || component.id} 超出画布`,
        detail: `box ${Math.round(box.x)}, ${Math.round(box.y)} · ${Math.round(box.w)}×${Math.round(box.h)} 超出 0..${limits.master}`,
        componentIds: [component.id],
        evidence: { area: "canvas", box, master: limits.master },
        fixable: true,
        fix: {
          kind: "clamp_box",
          command: { op: "update_component", id: component.id, patch: { box: clamped } },
        },
      });
    } else if (centerOutsideCircle(box, limits.master)) {
      issues.push({
        key: `out_of_bounds_circle:${component.id}`,
        kind: "out_of_bounds",
        level: "warn",
        title: `${component.name || component.id} 在圆形安全区外`,
        detail: `包围盒中心 (${Math.round(box.x + box.w / 2)}, ${Math.round(box.y + box.h / 2)}) 落在半径 ${limits.master / 2} 的表盘圆外`,
        componentIds: [component.id],
        evidence: { area: "circle", box, master: limits.master },
        fixable: false,
        fix: null,
      });
    }
  }

  /* ② 重叠（只看可见层；相交面积 > 较小者 40%） */
  const visible = components.filter((component) => component.visible !== false);
  for (let i = 0; i < visible.length; i += 1) {
    for (let j = i + 1; j < visible.length; j += 1) {
      const a = visible[i];
      const b = visible[j];
      const boxA = boxOf(a);
      const boxB = boxOf(b);
      if (!boxA || !boxB) continue;
      const areaA = boxA.w * boxA.h;
      const areaB = boxB.w * boxB.h;
      const smaller = Math.min(areaA, areaB);
      if (smaller <= 0) continue;
      const inter = overlapArea(boxA, boxB);
      const ratio = inter / smaller;
      if (ratio <= limits.overlapRatio) continue;
      issues.push({
        key: `overlap:${a.id}+${b.id}`,
        kind: "overlap",
        level: "warn",
        title: `${a.name || a.id} 与 ${b.name || b.id} 重叠`,
        detail: `相交面积占较小者的 ${Math.round(ratio * 100)}%（阈值 ${Math.round(limits.overlapRatio * 100)}%）`,
        componentIds: [a.id, b.id],
        evidence: { ratio: Math.round(ratio * 1000) / 1000, area: inter, smaller },
        fixable: false,
        fix: null,
      });
    }
  }

  /* ③ 数据过多 */
  const dataComponents = components.filter((component) => component.type === "number");
  if (dataComponents.length > limits.maxDataSlots) {
    issues.push({
      key: "too_many_data",
      kind: "too_many_data",
      level: "error",
      title: `实时数据 ${dataComponents.length} 项，超过 ${limits.maxDataSlots} 项`,
      detail: `固件侧只接受 ${limits.maxDataSlots} 个数据槽位；多出来的发布时排不进清单`,
      componentIds: dataComponents.map((component) => component.id),
      evidence: { count: dataComponents.length, limit: limits.maxDataSlots },
      fixable: true,
      fix: { kind: "locate_data" },
    });
  }

  /* ③c 常亮实时值（CLINK-G22）：最多 4 个；蓝牙/勿扰图标与数字秒不占名额。 */
  const aodValues = aodLiveValueIssue(design);
  if (aodValues) {
    issues.push({
      key: "aod_too_many_values",
      kind: "aod_too_many_values",
      level: "error",
      title: `常亮实时值 ${aodValues.count} 个，超过 ${AOD_LIVE_VALUE_LIMIT} 个`,
      detail: aodValues.message,
      componentIds: aodValues.componentIds,
      evidence: { count: aodValues.count, limit: AOD_LIVE_VALUE_LIMIT },
      fixable: false,
      fix: null,
    });
  }

  /* ③b 重复时间层（FX-1361）：同组固件键只能有一个写入者，多出来那层在表上根本不出现。 */
  const duplicateTimeIds = duplicateTimeLayerIds(design);
  if (duplicateTimeIds.length) {
    const names = duplicateTimeIds
      .map((id) => components.find((component) => component.id === id)?.name || id)
      .slice(0, 3);
    issues.push({
      key: "duplicate_time",
      kind: "duplicate_time",
      level: "error",
      title: "时间层重复：设备上只显示一个",
      detail: `${names.join("、")}${duplicateTimeIds.length > 3 ? " …" : ""} 和别的时间层抢同一组位置键（time_hour/time_minute）；固件先写先得，多出来的不会出现在表上。`,
      componentIds: duplicateTimeIds,
      evidence: { ids: duplicateTimeIds, kind: "same_firmware_slots" },
      fixable: true,
      fix: {
        kind: "remove_duplicate_time",
        commands: duplicateTimeIds.map((id) => ({ op: "remove_component", id })),
      },
    });
  }

  /* ④ 对比度低（文字颜色 vs 背景） */
  const background = isObj(design?.background) ? design.background : {};
  const canJudgeContrast = !background.imageId;
  if (canJudgeContrast) {
    const gradient = isObj(background.gradient) ? background.gradient : null;
    const bgColors = gradient && gradient.enabled === true
      ? [gradient.from, gradient.to].filter((color) => HEX_RE.test(String(color || "")))
      : [];
    if (!bgColors.length) bgColors.push(String(background.color || "#000000"));
    for (const component of components) {
      if (!TEXT_TYPES.has(component.type)) continue;
      const color = isObj(component.style) ? component.style.color : null;
      if (!HEX_RE.test(String(color || ""))) continue;
      const ratios = bgColors.map((bg) => contrastRatio(color, bg)).filter((value) => value !== null);
      if (!ratios.length) continue;
      const worst = Math.min(...ratios);
      if (worst >= limits.minContrast) continue;
      issues.push({
        key: `low_contrast:${component.id}`,
        kind: "low_contrast",
        level: "warn",
        title: `${component.name || component.id} 对比度偏低`,
        detail: `文字 ${String(color).toUpperCase()} 对背景 ${bgColors.map((c) => String(c).toUpperCase()).join(" / ")} 只有 ${worst}:1（阈值 ${limits.minContrast}:1）`,
        componentIds: [component.id],
        evidence: { color: String(color).toUpperCase(), backgrounds: bgColors.map((c) => String(c).toUpperCase()), ratio: worst, min: limits.minContrast },
        fixable: false,
        fix: null,
      });
    }
  }

  /* ⑤ 资源缺失 */
  for (const ref of imageRefs(design)) {
    if (hasImage(ref.id)) continue;
    issues.push({
      key: `missing_image:${ref.where}`,
      kind: "missing_asset",
      level: "error",
      title: `图片 ${ref.id} 在本机找不到`,
      detail: `${ref.where} 引用了这张图，但本机素材库没有它（换设备 / 清过浏览器数据都会这样）`,
      componentIds: ref.componentId ? [ref.componentId] : [],
      evidence: { type: "image", id: ref.id, where: ref.where },
      fixable: false,
      fix: null,
    });
  }
  for (const component of components) {
    const style = isObj(component.style) ? component.style : {};
    /* 只判定「本机自定义字体」：官方字体是云端字库按需取的，不在本机 ≠ 缺失。
       （自定义字体 family 形如 fe_xxx，落盘键 fe.font.<id>，见壳层 registerCustomFont。） */
    if (style.fontSource !== "custom" || !String(style.fontFamily || "").startsWith("fe_")) continue;
    if (!style.fontId) continue;
    if (hasFont(String(style.fontId), component)) continue;
    issues.push({
      key: `missing_font:${component.id}`,
      kind: "missing_asset",
      level: "error",
      title: `${component.name || component.id} 的自定义字体在本机找不到`,
      detail: `fontId ${style.fontId}（family ${style.fontFamily}）没有存在这台设备上`,
      componentIds: [component.id],
      evidence: { type: "font", id: String(style.fontId), family: String(style.fontFamily) },
      fixable: false,
      fix: null,
    });
  }

  /* ⑥ 息屏孤儿覆盖（与 FX-1204 同一个 prune） */
  const pruned = pruneStaleModeOverrides(design);
  if (pruned.removed > 0) {
    const known = new Set(components.map((component) => component.id));
    const orphans = [];
    for (const [mode, block] of Object.entries(isObj(design?.modeOverrides) ? design.modeOverrides : {})) {
      if (!isObj(block) || !Array.isArray(block.components)) continue;
      for (const item of block.components) {
        const id = isObj(item) && typeof item.id === "string" ? item.id : "";
        if (!id || !known.has(id)) orphans.push({ mode, id });
      }
    }
    const cleanedOverrides = {};
    for (const [mode, block] of Object.entries(pruned.design.modeOverrides || {})) {
      if (isObj(block) && Array.isArray(block.components) && block.components.length === 0
        && Object.keys(block).every((key) => key === "components")) continue;
      cleanedOverrides[mode] = block;
    }
    const commands = Object.keys(cleanedOverrides).length
      ? [{ op: "set", path: "/design/modeOverrides", value: cleanedOverrides }]
      : [{ op: "unset", path: "/design/modeOverrides" }];
    issues.push({
      key: "aod_orphan",
      kind: "aod_orphan",
      level: "error",
      title: `息屏覆盖里有 ${pruned.removed} 条指向已删组件`,
      detail: "发布会被校验器整单拒收（MODE_COMPONENT_UNKNOWN_ID）；清掉不影响任何现有元素",
      componentIds: orphans.map((item) => item.id).filter((id) => known.has(id)),
      evidence: { removed: pruned.removed, orphans },
      fixable: true,
      fix: { kind: "clear_aod_orphan", commands },
    });
  }

  const order = new Map(CHECK_KINDS.map((kind, index) => [kind, index]));
  issues.sort((a, b) => (order.get(a.kind) - order.get(b.kind)) || a.key.localeCompare(b.key));
  const summary = {
    total: issues.length,
    errors: issues.filter((issue) => issue.level === "error").length,
    warnings: issues.filter((issue) => issue.level === "warn").length,
    fixable: issues.filter((issue) => issue.fixable && issue.fix).length,
    /* 只算真能一条命令修掉的（「数据过多」是定位，不产生设计命令）。 */
    commandFixable: issues.filter((issue) => issue.fixable && issue.fix
      && (Array.isArray(issue.fix.commands) || issue.fix.command)).length,
  };
  return { issues, summary, limits };
}

/* ============================================================
   FX-1295：**新建模板体检**（比 runFaceCheck 更严，只用在「新建草稿」那一刻）
   ------------------------------------------------------------
   为什么单独一套阈值：runFaceCheck 是给用户设计稿用的（重叠 40% 才算），
   而模板是「第一眼看到的东西」——线挤在一起、字比盒子大、贴着圆边，都算缺陷。
   阈值全部写在这里，测试从这里取，不在别处再写一份数。

   六项（都能用一句话说清）：
     ① safe_area    组件中心必须在半径 94% 的圆内（留出圆边，别贴着表壳）；
     ② font_cap     字号 ≤ max(盒宽, 盒高) × 1.5（字比盒子大 ⇒ 一定压到邻居）；
     ③ spacing      同一排/同一列的相邻盒子间隙 ≥ 6px；
     ④ suffix_room  带单位/百分号的元素，右边缘往外 24px 内不许有别的盒子
                    （单位是画在盒子**外面**的，批次 2 就是这里压字）；
     ⑤ contrast     文字色与背景（渐变取最差一端）的 WCAG 对比度 ≥ 3:1；
     ⑥ time_date    时间与日期的重叠面积 > 15%。
   ============================================================ */

export const TEMPLATE_LIMITS = Object.freeze({
  master: 466,
  safeRadiusRatio: 0.94,
  maxFontToBox: 1.5,
  minGap: 6,
  suffixRoom: 24,
  minContrast: 3,
  timeDateOverlap: 0.15,
});

const TEMPLATE_TEXT_TYPES = new Set(["time", "date", "number", "text", "heartRate", "battery", "progress"]);
const TEMPLATE_METRIC_TYPES = new Set(["number", "heartRate", "progress"]);

/** 背景「最差的那个颜色」：纯色 / 渐变（from,to）/ 辉光（center,edge）。 */
function backgroundColors(design) {
  const bg = isObj(design?.background) ? design.background : {};
  const gradient = isObj(bg.gradient) ? bg.gradient : null;
  if (gradient && gradient.enabled === true) {
    const colors = [gradient.from, gradient.to, gradient.center, gradient.edge]
      .filter((c) => typeof c === "string" && HEX_RE.test(c));
    if (colors.length) return { colors, kind: "gradient" };
  }
  return { colors: [typeof bg.color === "string" && HEX_RE.test(bg.color) ? bg.color : "#000000"], kind: "solid" };
}

/** 两个盒子在另一轴上的重叠比例（用来判断是不是「同一排 / 同一列」）。 */
function crossOverlapRatio(a, b, axis) {
  if (axis === "x") {
    const top = Math.max(a.y, b.y);
    const bottom = Math.min(a.y + a.h, b.y + b.h);
    const smaller = Math.min(a.h, b.h);
    return smaller > 0 ? Math.max(0, bottom - top) / smaller : 0;
  }
  const left = Math.max(a.x, b.x);
  const right = Math.min(a.x + a.w, b.x + b.w);
  const smaller = Math.min(a.w, b.w);
  return smaller > 0 ? Math.max(0, right - left) / smaller : 0;
}

/**
 * 新建模板体检（纯函数，只读 design）。
 * @returns {{ok:boolean, issues:Array<{code:string, detail:string, componentIds:string[]}>, summary:{total:number}, limits:object}}
 */
export function templateAudit(design) {
  const limits = TEMPLATE_LIMITS;
  const components = (Array.isArray(design?.components) ? design.components : [])
    .filter((c) => isObj(c) && typeof c.id === "string" && c.id && c.visible !== false && boxOf(c));
  const issues = [];
  const push = (code, detail, componentIds = []) => issues.push({ code, detail, componentIds });
  const c0 = limits.master / 2;
  const safeR = c0 * limits.safeRadiusRatio;

  for (const component of components) {
    const box = boxOf(component);
    const id = String(component.id);
    /* ① 安全区 */
    const dx = box.x + box.w / 2 - c0;
    const dy = box.y + box.h / 2 - c0;
    const dist = Math.hypot(dx, dy);
    if (dist > safeR) push("safe_area", `${id} 中心离圆心 ${Math.round(dist)}px > 安全半径 ${Math.round(safeR)}px`, [id]);
    /* ② 字号 */
    const font = Number(component.style?.fontSize);
    const room = Math.max(box.w, box.h);
    if (Number.isFinite(font) && room > 0 && font > room * limits.maxFontToBox) {
      push("font_cap", `${id} 字号 ${Math.round(font)} > 盒子的 ${limits.maxFontToBox} 倍（${Math.round(room)}）`, [id]);
    }
  }

  /* ③ 间距（只看不相交的盒子；同排比左右、同列比上下） */
  for (let i = 0; i < components.length; i += 1) {
    for (let j = i + 1; j < components.length; j += 1) {
      const a = components[i], b = components[j];
      const boxA = boxOf(a), boxB = boxOf(b);
      if (overlapArea(boxA, boxB) > 0) continue;
      if (crossOverlapRatio(boxA, boxB, "x") > 0.5) {
        const gap = Math.max(boxB.x - (boxA.x + boxA.w), boxA.x - (boxB.x + boxB.w));
        if (gap >= 0 && gap < limits.minGap) push("spacing", `${a.id} 与 ${b.id} 左右只隔 ${Math.round(gap)}px < ${limits.minGap}px`, [a.id, b.id]);
      }
      if (crossOverlapRatio(boxA, boxB, "y") > 0.5) {
        const gap = Math.max(boxB.y - (boxA.y + boxA.h), boxA.y - (boxB.y + boxB.h));
        if (gap >= 0 && gap < limits.minGap) push("spacing", `${a.id} 与 ${b.id} 上下只隔 ${Math.round(gap)}px < ${limits.minGap}px`, [a.id, b.id]);
      }
    }
  }

  /* ④ 单位 / 百分号画在盒外 ⇒ 右侧要留够 24px */
  for (const component of components) {
    if (!TEMPLATE_METRIC_TYPES.has(component.type)) continue;
    const binding = isObj(component.binding) ? component.binding : {};
    if (!(binding.showUnit === true || binding.showPercent === true)) continue;
    const box = boxOf(component);
    const right = box.x + box.w;
    for (const other of components) {
      if (other === component) continue;
      const b = boxOf(other);
      if (crossOverlapRatio(box, b, "x") <= 0.3) continue;
      const gap = b.x - right;
      if (gap >= 0 && gap < limits.suffixRoom) {
        push("suffix_room", `${component.id} 的单位画在盒外，右侧只有 ${Math.round(gap)}px（要 ≥ ${limits.suffixRoom}）会撞上 ${other.id}`, [component.id, other.id]);
      }
    }
  }

  /* ⑤ 对比度（有背景图时无法判断 ⇒ 跳过） */
  const bgHasImage = Boolean(isObj(design?.background) && design.background.imageId);
  if (!bgHasImage) {
    const bgInfo = backgroundColors(design);
    for (const component of components) {
      if (!TEMPLATE_TEXT_TYPES.has(component.type)) continue;
      const color = typeof component.style?.color === "string" && HEX_RE.test(component.style.color) ? component.style.color : "#FFFFFF";
      const ratios = bgInfo.colors.map((bg) => contrastRatio(color, bg)).filter((r) => typeof r === "number");
      if (!ratios.length) continue;
      const worst = Math.min(...ratios);
      if (worst < limits.minContrast) {
        push("contrast", `${component.id} 文字 ${color} 与背景对比度 ${worst}:1 < ${limits.minContrast}:1`, [String(component.id)]);
      }
    }
  }

  /* ⑥ 时间 / 日期不叠 */
  const time = components.find((c) => c.type === "time");
  const date = components.find((c) => c.type === "date");
  if (time && date) {
    const a = boxOf(time), b = boxOf(date);
    const smaller = Math.min(a.w * a.h, b.w * b.h);
    const ratio = smaller > 0 ? overlapArea(a, b) / smaller : 0;
    if (ratio > limits.timeDateOverlap) {
      push("time_date", `时间与日期重叠 ${Math.round(ratio * 100)}% > ${Math.round(limits.timeDateOverlap * 100)}%`, [String(time.id), String(date.id)]);
    }
  }

  return { ok: issues.length === 0, issues, summary: { total: issues.length }, limits };
}

/** 新建时能安全自愈的只有「画布外」一种：把 box 收回 0..466（纯函数，不改入参）。 */
export function autoClampTemplate(design) {
  const out = JSON.parse(JSON.stringify(design || {}));
  const fixed = [];
  for (const component of Array.isArray(out.components) ? out.components : []) {
    const box = boxOf(component);
    if (!box) continue;
    if (!outOfCanvas(box, TEMPLATE_LIMITS.master)) continue;
    component.box = clampBox(box, TEMPLATE_LIMITS.master);
    fixed.push(String(component.id));
  }
  return { design: out, fixed };
}

/* ============================================================
   FX-1296：发布前置检查（纯判定；文案与「下一步做什么」都在这里）
   ------------------------------------------------------------
   站长批次 6：「用户点发布时，前置条件说清楚，不让用户点到发布才知道」。
   这里只回答「**设计稿本身**能不能发」四件事；登录态 / 目标机型 / 底稿模板
   由发布弹层那边补（它们要么来自会话、要么来自服务端探测）。
     · 坐标：越界是 error（发出去会缺一块），拦；
     · 素材：图片 id 在包里找不到，拦（表上会黑一块）；
     · 数据项：>10 项固件放不下，拦；
     · 息屏覆盖：指向已删组件会被校验器整单拒收，拦；
     · 对比度 / 字号：只提示，不拦（用户可能故意让字溢出做装饰）。
   ============================================================ */
export function publishReadiness(design, options = {}) {
  const face = runFaceCheck(design, options);
  const of = (kind) => face.issues.filter((i) => i.kind === kind);
  const blocking = face.issues.filter((i) => i.level === "error");
  const mk = (key, label, kind, hint) => {
    const hit = of(kind);
    return {
      key, label, ok: hit.length === 0, blocking: hit.some((i) => i.level === "error"),
      hint: hit.length ? (hint || hit[0].title) : "",
      detail: hit.slice(0, 3).map((i) => `${i.title}：${i.detail}`),
    };
  };
  const items = [
    mk("geometry", "坐标在画布内", "out_of_bounds", "有元素超出 466 画布：在「位置与大小」里改回来，或用体检里的自动修复"),
    mk("assets", "素材齐全", "missing_asset", "有元素引用了不存在的图片/字体：重新上传，或删掉那个元素"),
    mk("data", "数据项不超上限", "too_many_data", "实时数据最多 10 项：先删几项再加"),
    mk("time", "时间只放一个", "duplicate_time", "一个表盘只能有一套时间：时/分可以拆成两层，但别再整个放一个（或用体检的「一键修复」删掉多余的）"),
    mk("aod", "息屏覆盖有效", "aod_orphan", "息屏还引用着已删除的元素：打开草稿时会被自动清理，刷新一次再发布"),
  ];
  const warnings = face.issues.filter((i) => i.level !== "error");
  return { ok: blocking.length === 0, blocking, warnings, items };
}

/** 把可安全修的项合成一批命令（一次撤销）。没有可修项时返回 []。 */
export function buildFixAllCommands(issues) {
  const commands = [];
  for (const issue of Array.isArray(issues) ? issues : []) {
    if (!issue || !issue.fix || issue.fixable !== true) continue;
    if (Array.isArray(issue.fix.commands)) commands.push(...issue.fix.commands);
    else if (issue.fix.command) commands.push(issue.fix.command);
  }
  return commands;
}

/* ============================================================
   P49：像素检查（边缘 / 重叠 / 缺失 / 未加载）+ Current/AOD 对比
   ------------------------------------------------------------
   与「体检」互补：体检看设计是否合法，这里看**画出来会怎样**。
   纯函数（不读 DOM）：调用方把「哪些图片真的解码成功」传进来。
   ============================================================ */
export const PIXEL_CHECK_KINDS = Object.freeze(["edge", "overlap", "missing", "unloaded", "aod_diff"]);

export const PIXEL_CHECK_LABELS = Object.freeze({
  edge: "贴边 / 出界",
  overlap: "重叠",
  missing: "资源缺失",
  unloaded: "未加载",
  aod_diff: "Current / AOD 不一致",
});

export function runPixelCheck(design, options = {}) {
  design = withProjectedLayers(design);
  const master = Number(options.master) || CHECK_LIMITS.master;
  const edgePx = Number.isFinite(Number(options.edgePx)) ? Math.max(0, Number(options.edgePx)) : 1;
  const overlapMin = Number.isFinite(Number(options.overlapMin)) ? Math.max(0, Number(options.overlapMin)) : 24;
  const isLoaded = typeof options.isLoaded === "function" ? options.isLoaded : null;
  const assets = Array.isArray(design?.assets) ? design.assets : [];
  const assetById = new Map(assets.filter((a) => a && a.id).map((a) => [String(a.id), a]));
  const issues = [];
  const components = (Array.isArray(design?.components) ? design.components : [])
    .filter((c) => isObj(c) && typeof c.id === "string" && c.id && c.visible !== false);
  const boxes = [];

  for (const component of components) {
    const box = boxOf(component);
    if (!box) continue;
    boxes.push({ component, box });
    /* 边缘：贴边（<= edgePx）或出界。出界同时会被体检抓；这里只是「贴得很死」的提示。 */
    const touch = box.x <= edgePx || box.y <= edgePx
      || box.x + box.w >= master - edgePx || box.y + box.h >= master - edgePx;
    const outside = box.x < 0 || box.y < 0 || box.x + box.w > master || box.y + box.h > master;
    if (outside || touch) {
      issues.push({
        kind: "edge", componentId: component.id, name: component.name || component.id,
        severity: outside ? "error" : "info",
        message: outside ? "有像素在画布外（表上会被裁掉）" : "贴着画布边缘（圆形屏边会切到）",
      });
    }
    /* 缺失 / 未加载：图片层引用的素材不在 assets 里，或素材没有 dataUrl。 */
    const imageId = String(component?.binding?.imageId || "");
    if (imageId) {
      const asset = assetById.get(imageId);
      if (!asset) {
        issues.push({ kind: "missing", componentId: component.id, name: component.name || component.id, severity: "error", message: `图片 ${imageId} 不在本稿素材里` });
      } else if (!asset.dataUrl) {
        issues.push({ kind: "unloaded", componentId: component.id, name: component.name || component.id, severity: "error", message: `图片 ${imageId} 没有像素数据（没加载）` });
      } else if (isLoaded && !isLoaded(asset)) {
        issues.push({ kind: "unloaded", componentId: component.id, name: component.name || component.id, severity: "warning", message: `图片 ${imageId} 解码失败（预览会空白）` });
      }
    }
  }

  /* 重叠：两两求交，面积超过阈值且都可见时提示。 */
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const area = overlapArea(boxes[i].box, boxes[j].box);
      if (area >= overlapMin) {
        issues.push({
          kind: "overlap", componentId: boxes[i].component.id, otherId: boxes[j].component.id,
          severity: "info", message: `「${boxes[i].component.name || boxes[i].component.id}」与「${boxes[j].component.name || boxes[j].component.id}」重叠 ${Math.round(area)}px²`,
        });
      }
    }
  }

  /* Current / AOD 对比：AOD 覆盖里改了位置 / 样式 / 显隐的层逐条列出（不是错误，是「两态不同」）。 */
  const overrides = Array.isArray(design?.modeOverrides?.aod?.components) ? design.modeOverrides.aod.components : [];
  for (const override of overrides) {
    if (!override || !override.id) continue;
    const component = components.find((c) => c.id === override.id);
    if (!component) continue;
    const changed = [];
    if (override.box && JSON.stringify(override.box) !== JSON.stringify(boxOf(component))) changed.push("位置");
    if (override.style && Object.keys(override.style).length) changed.push("样式");
    if (override.visible === false) changed.push("隐藏");
    if (override.opacity !== undefined) changed.push("透明度");
    if (changed.length) {
      issues.push({
        kind: "aod_diff", componentId: override.id, name: component.name || override.id,
        severity: "info", message: `息屏与亮屏不同：${changed.join(" / ")}`,
      });
    }
  }

  const count = (kind) => issues.filter((i) => i.kind === kind).length;
  return {
    ok: issues.every((i) => i.severity !== "error"),
    issues,
    summary: {
      total: issues.length,
      errors: issues.filter((i) => i.severity === "error").length,
      warnings: issues.filter((i) => i.severity === "warning").length,
      byKind: Object.fromEntries(PIXEL_CHECK_KINDS.map((kind) => [kind, count(kind)])),
    },
  };
}
