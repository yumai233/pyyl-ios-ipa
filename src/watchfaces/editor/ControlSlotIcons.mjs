/* ============================================================
   ControlSlotIcons.mjs — 控件槽图标决策的唯一真源（严格移植 V2 · 第 10 轮）
   ------------------------------------------------------------------
   一个槽的图标只有五种来源/结果，优先级固定：
     1. explicit-off    明确关闭：binding.showIcon === false，或 slot.icon.hidden，
                        或 slot.icon.file 被显式清空（含重命名后清掉源路径但没选新图）。
     2. replacement-*   用户显式替换：style.controlIcons[metric].iconGlyph（矢量字）或
                        iconAssetId（自选图片；源包派生的 iconAssetId 不算替换）。
     3. source-original 源包原件：slot.icon.file 原样透传，**绝不生成默认图标**。
     4. default         自建默认：仅手绘槽（没有 controlSlots 源槽数组）且 showIcon === true。
     5. source-none/none 源模板本来就没有图标 / 手绘槽未开图标：什么都不写、不补图。
   同 metric 以「页（light/aod）+ 槽组件 id + 指标 id」区分；同一 ctl_<prefix> 目录
   只能放一张图：同签名共享，不同签名记冲突（不静默覆盖/不整组丢弃）。
   ============================================================ */
import { DESIGN_CONTROL_METRICS } from "./DesignComponentDefaults.mjs";
import { metricIconSlot } from "./IconSlot.mjs";
import { controlPreviewOf } from "./ControlDate.mjs";

export const CONTROL_ICON_ISSUE_CODES = Object.freeze({
  ASSET_MISSING: "CONTROL_ICON_ASSET_MISSING",
  GLYPH_MISSING: "CONTROL_ICON_GLYPH_MISSING",
  SOURCE_MISSING: "CONTROL_ICON_SOURCE_MISSING",
  RENDER_FAILED: "CONTROL_ICON_RENDER_FAILED",
  PREFIX_CONFLICT: "CONTROL_ICON_PREFIX_CONFLICT",
  SLOT_CONFLICT: "CONTROL_ICON_SLOT_CONFLICT",
  DEFAULT_UNRESOLVED: "CONTROL_ICON_DEFAULT_UNRESOLVED",
});

export function normControlIconPath(value) {
  return String(value == null ? "" : value).replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+/g, "/").trim().toLowerCase();
}

function controlDef(metric) {
  return DESIGN_CONTROL_METRICS.find((item) => String(item.id) === String(metric)) || null;
}

/** 源包 fig 的 iconAssetId（ImportSourceAssets 塞进来的源路径）不能算用户替换。 */
function isSourceDerivedAsset(assetId, sourceFile) {
  const a = normControlIconPath(assetId);
  const f = normControlIconPath(sourceFile);
  if (!a || !f) return false;
  if (a === f) return true;
  if (f.endsWith(`/${a}`)) return true;
  const aFile = a.replace(/(^|\/)00\.png$/, "");
  const fFile = f.replace(/(^|\/)00\.png$/, "");
  return Boolean(aFile && (fFile === aFile || fFile.endsWith(`/${aFile}`)));
}

function chosenForMetric(binding, style, metric) {
  const per = style?.controlIcons && typeof style.controlIcons === "object"
    ? style.controlIcons[metric] : null;
  if (per && typeof per === "object") return per;
  /* 旧简化组件（FX-1652/1705）把图标设置直接放在 style 根上；当前预览指标
     （controlPreviewOf 缺省 steps）视为它选中的那一项，与 controlIcons[metric] 同等对待。 */
  const preview = controlPreviewOf(binding);
  /* 仅手绘槽沿用旧简化组件把图标设置放 style 根上的格式（FX-1652/1705）。
     源包槽（有 controlSlots）的旧 style.iconGlyph 不能被当成逐指标替换，
     否则 FX-1613/FX-1710 的「源包图标键原样保留」会被清空；V2 源槽替换只认 controlIcons[metric]。 */
  if (!Array.isArray(binding?.controlSlots) && metric === preview && style && typeof style === "object"
      && (style.iconGlyph || style.iconAssetId || style.hidden === true)) return style;
  return {};
}

/**
 * 单槽单指标的图标决策（纯函数，预览/编译/发布共用）。
 * @param {object} component 设计组件（type=number, binding.metric=complication）
 * @param {string} metric    DESIGN_CONTROL_METRICS 里的指标 id
 * @param {{defaultGlyphOf?: (metric:string)=>string}} [options]
 */
export function controlSlotIconDecision(component, metric, options = {}) {
  const binding = component?.binding && typeof component.binding === "object" ? component.binding : {};
  const style = component?.style && typeof component.style === "object" ? component.style : {};
  const def = controlDef(metric);
  const base = {
    page: String(options.page || "light"),
    componentId: String(component?.id || ""),
    metric: String(metric || ""),
    label: String(def?.label || metric || ""),
    iconKeyPrefix: "",
    fontId: "",
    sourceFile: "",
    sourcePos: null,
    sourceBacked: false,
    chosen: {},
    reason: "",
  };
  if (!def) {
    return { ...base, decision: "unknown-metric", reason: `未登记的控件槽指标 ${metric}` };
  }
  if (def.date || def.id === "sunrise" || def.id === "sunset") {
    return { ...base, decision: "special-branch", reason: "日期/日出/日落走各自的配置键分支，不使用 ctl_ 目录" };
  }
  const prefix = String(def.iconPrefix || def.prefix || "");
  const fontId = `ctl_${prefix}`;
  const iconKeyPrefix = def.id === "battery" ? "battery_level" : prefix;
  const slots = Array.isArray(binding.controlSlots) ? binding.controlSlots : null;
  const slot = slots ? slots.find((item) => item && String(item.id || "") === String(metric)) : null;
  const rawIcon = slot && slot.icon && typeof slot.icon === "object" ? slot.icon : null;
  const sourceFile = String(rawIcon?.file || "").trim();
  const sourcePos = rawIcon?.pos && typeof rawIcon.pos === "object" ? rawIcon.pos : null;
  const sourceBacked = Array.isArray(slots);
  const chosen = chosenForMetric(binding, style, metric);
  const explicitGlyph = String(chosen?.iconGlyph || "").trim();
  const rawAsset = String(chosen?.iconAssetId || "").trim();
  const rawSourceAssetId = String(rawIcon?.assetId || "").trim();
  const explicitImage = rawAsset && !isSourceDerivedAsset(rawAsset, sourceFile) && !isSourceDerivedAsset(rawAsset, rawSourceAssetId)
    ? rawAsset : "";
  const sourceDerivedAsset = rawAsset && !explicitImage ? rawAsset : "";
  const out = {
    ...base,
    iconKeyPrefix,
    fontId,
    sourceFile,
    sourcePos,
    sourceBacked,
    sourceDerivedAsset,
    chosen: {
      iconGlyph: explicitGlyph,
      iconAssetId: explicitImage,
      color: String(chosen?.color || ""),
      hidden: chosen?.hidden === true,
    },
    slotHadFileProperty: Boolean(rawIcon && Object.prototype.hasOwnProperty.call(rawIcon, "file")),
  };
  const hidden = binding.showIcon === false || binding.slotShowIcon === false
    || rawIcon?.hidden === true || chosen?.hidden === true;
  if (hidden) {
    return { ...out, decision: "explicit-off", reason: binding.showIcon === false || binding.slotShowIcon === false ? "showIcon=false（明确关闭）" : "图标 hidden=true（明确关闭）" };
  }
  if (explicitGlyph) {
    return { ...out, decision: "replacement-glyph", reason: "用户显式选择矢量图标（替换源图/默认）" };
  }
  if (explicitImage) {
    return { ...out, decision: "replacement-image", reason: "用户显式选择图片图标（替换源图/默认）" };
  }
  /* 源文件被显式清空（例如重命名后清掉旧路径，slot.icon.file === ""）且没有选新图：明确关闭，绝不补默认图。 */
  if (rawIcon && out.slotHadFileProperty && !sourceFile) {
    return { ...out, decision: "explicit-off", reason: "slot.icon.file 被显式清空" };
  }
  if (sourceFile) {
    return { ...out, decision: "source-original", reason: "源包 slot.icon.file 原样透传（不改源图，不生成默认）" };
  }
  /* 源包派生 assetId 但没有 file（被清掉 file 只留下派生资源）：当明确关闭/不补图处理。 */
  if (sourceDerivedAsset) {
    return { ...out, decision: "explicit-off", reason: "源图路径缺失，仅剩派生资源（不补默认）" };
  }
  if (sourceBacked) {
    return { ...out, decision: "source-none", reason: "源模板此槽本来没有图标（不补默认）" };
  }
  if (binding.showIcon === true) {
    const glyph = String((options.defaultGlyphOf || (() => ""))(metric) || "").trim();
    if (glyph) return { ...out, decision: "default", glyph, reason: "手绘槽 showIcon=true 的默认图标" };
    return { ...out, decision: "default-unresolved", reason: "手绘槽 showIcon=true 但默认图标表无此项" };
  }
  return { ...out, decision: "none", reason: "手绘槽未显式开启图标（showIcon 缺省/false），不写图标" };
}

export function controlSlotIconRequests(component, metric, decision, screen) {
  const binding = component?.binding || {};
  const style = component?.style || {};
  if (!decision || !decision.fontId) return null;
  const generative = decision.decision === "replacement-glyph" || decision.decision === "replacement-image" || decision.decision === "default";
  if (!generative) return null;
  /* FX-2672：独立图标层的盒子本身就是图标盒（不再套左侧图标槽）。 */
  const size800 = component?.binding?.iconOnly === true
    ? Math.max(4, Math.min(Number(component.box?.w) || 0, Number(component.box?.h) || 0))
    : metricIconSlot(component.box || {}, { iconScale: style.iconScale }).size;
  const size = Math.max(4, Math.round(size800 * screen / 800));
  const color = String(decision.chosen?.color || style.iconColor || style.color || "#FFFFFF");
  return {
    page: decision.page,
    componentId: decision.componentId,
    metric: decision.metric,
    label: decision.label,
    iconKeyPrefix: decision.iconKeyPrefix,
    fontId: decision.fontId,
    decision: decision.decision,
    glyph: decision.decision === "default" ? decision.glyph : (decision.decision === "replacement-glyph" ? decision.chosen.iconGlyph : ""),
    imageAssetId: decision.decision === "replacement-image" ? decision.chosen.iconAssetId : "",
    color,
    size,
    sourceFile: decision.sourceFile,
  };
}

export function formatControlIconIssue(issue) {
  const where = [issue.page || "light", issue.componentId || "-", issue.metric || "-"].join("/");
  const first = issue.first ? `；先占：${issue.first.page}/${issue.first.componentId}/${issue.first.metric}` : "";
  return `控件槽图标 ${issue.code} [${where}]${first}: ${issue.message || ""}`;
}

/**
 * 纯规划：按页枚举槽组件，输出去重后的字模请求（供 WebView/Node 栅格化）与逐项错误。
 * 不抛异常；同一 ctl_<prefix> 不同图/不同颜色/不同尺寸 → 记 PREFIX_CONFLICT，
 * 第一份保留，后者不覆盖（由逐项错误说明失败槽，不整组丢空）。
 */
export function planControlSlotIcons({ pages = [], screen = 466, imageOf = () => undefined, defaultGlyphOf = () => "" } = {}) {
  const issues = [];
  const fonts = new Map();
  const claims = new Map();
  const decisions = [];
  const live = new Map();
  for (const pageEntry of pages) {
    const page = String(pageEntry?.page || "light");
    for (const component of pageEntry?.components || []) {
      const binding = component?.binding && typeof component.binding === "object" ? component.binding : {};
      if (String(binding.metric || "") !== "complication" && String(component?.type || "") !== "complication") continue;
      const selected = (Array.isArray(binding.controlMetrics) ? binding.controlMetrics : []).map(String).filter(Boolean);
      const seen = new Set();
      for (const metric of selected) {
        if (seen.has(metric)) continue;
        seen.add(metric);
        const decision = controlSlotIconDecision(component, metric, { page, defaultGlyphOf });
        const row = { ...decision, generated: false, pixels: "" };
        decisions.push(row);
        if (!decision.fontId) continue;
        const key = `${page}:${decision.iconKeyPrefix}`;
        if (decision.decision === "explicit-off") {
          live.delete(key);
          continue;
        }
        if (decision.decision === "source-original") {
          const sig = `source:${normControlIconPath(decision.sourceFile)}`;
          const existing = claims.get(key);
          if (existing && existing.signature !== sig) {
            issues.push({
              code: CONTROL_ICON_ISSUE_CODES.SLOT_CONFLICT, page, componentId: decision.componentId, metric,
              first: existing, message: `同页同一指标出现不同源图（${existing.signature} vs ${sig}）；配置只有一个 control_${decision.iconKeyPrefix}_icon，保留先出现的槽`,
            });
          } else if (!existing) claims.set(key, { signature: sig, page, componentId: decision.componentId, metric });
          const assetId = decision.sourceDerivedAsset || decision.sourceFile;
          if (pageEntry?.hasAsset && assetId && !pageEntry.hasAsset(assetId)) {
            issues.push({
              code: CONTROL_ICON_ISSUE_CODES.SOURCE_MISSING, page, componentId: decision.componentId, metric,
              message: `源图 ${decision.sourceFile} 缺图片文件；保持源路径透传，不生成默认图标`,
            });
          }
          continue;
        }
        if (decision.decision === "source-none" || decision.decision === "none" || decision.decision === "special-branch" || decision.decision === "unknown-metric") continue;
        const request = controlSlotIconRequests(component, metric, decision, screen);
        if (!request) {
          if (decision.decision === "default-unresolved") {
            issues.push({ code: CONTROL_ICON_ISSUE_CODES.DEFAULT_UNRESOLVED, page, componentId: decision.componentId, metric, message: decision.reason });
          }
          continue;
        }
        if (request.decision === "replacement-image") {
          const imageDataUrl = String(imageOf(request.imageAssetId) || "");
          if (!imageDataUrl) {
            issues.push({
              code: CONTROL_ICON_ISSUE_CODES.ASSET_MISSING, page, componentId: decision.componentId, metric,
              message: `替换图片资源 ${request.imageAssetId} 未加载（断网/文件缺失）；不生成默认图标、不回退源图`,
            });
            row.generated = "blocked-missing-asset";
            continue;
          }
          request.imageDataUrl = imageDataUrl;
        }
        const signature = request.decision === "replacement-image"
          ? `image:${request.imageDataUrl}:${request.size}`
          : `glyph:${request.glyph}:${request.color}:${request.size}`;
        request.signature = signature;
        const existing = fonts.get(request.fontId);
        if (existing) {
          if (existing.signature === signature) {
            existing.slots.push({ page, componentId: request.componentId, metric });
            row.generated = "shared";
          } else {
            issues.push({
              code: CONTROL_ICON_ISSUE_CODES.PREFIX_CONFLICT, page, componentId: decision.componentId, metric,
              first: { page: existing.page, componentId: existing.componentId, metric: existing.metric },
              message: `${request.fontId} 已被其他槽占用且图像/颜色/尺寸不同（${existing.signature.slice(0, 48)}… vs ${signature.slice(0, 48)}…）；保留第一份，本槽不覆盖`,
            });
            row.generated = "blocked-conflict";
          }
          continue;
        }
        const claim = claims.get(key);
        if (claim && claim.signature !== `ctl:${request.fontId}:${signature}`) {
          issues.push({
            code: CONTROL_ICON_ISSUE_CODES.SLOT_CONFLICT, page, componentId: decision.componentId, metric,
            first: claim, message: `同页 control_${decision.iconKeyPrefix}_icon 已由其他槽写为 ${claim.signature}；本槽 ${request.decision} 不覆盖`,
          });
          row.generated = "blocked-conflict";
          continue;
        }
        claims.set(key, { signature: `ctl:${request.fontId}:${signature}`, page, componentId: decision.componentId, metric });
        fonts.set(request.fontId, { ...request, signature, slots: [{ page, componentId: request.componentId, metric }], page, componentId: request.componentId, metric });
        row.generated = "requested";
      }
    }
  }
  return { decisions, fonts: [...fonts.values()], issues };
}
/**
 * 异步收集：规划 → 逐槽渲染（每项独立 try/catch，失败只记本槽，不整组清空）。
 * renderIconPng / resolveGlyphPaint 由调用方注入（App=WebView/图标库，Node 证明=同接口替身）。
 */
export async function collectControlSlotIconFonts({
  pages = [],
  screen = 466,
  imageOf = () => undefined,
  renderIconPng,
  resolveGlyphPaint,
  defaultGlyphOf = () => "",
} = {}) {
  if (typeof renderIconPng !== "function") throw new Error("renderIconPng is required");
  const plan = planControlSlotIcons({ pages, screen, imageOf, defaultGlyphOf });
  const out = new Map();
  const issues = [...plan.issues];
  for (const req of plan.fonts) {
    try {
      let bytes = null;
      if (req.decision === "replacement-image") {
        bytes = await renderIconPng({ imageDataUrl: req.imageDataUrl, size: req.size });
      } else {
        let paint = req.glyph && typeof resolveGlyphPaint === "function" ? await resolveGlyphPaint(req.glyph) : null;
        if (!paint) {
          issues.push({
            code: req.decision === "default" ? CONTROL_ICON_ISSUE_CODES.DEFAULT_UNRESOLVED : CONTROL_ICON_ISSUE_CODES.GLYPH_MISSING,
            page: req.page, componentId: req.componentId, metric: req.metric, fontId: req.fontId,
            message: `矢量图标 ${req.glyph} 没有可绘制路径（离线/图标库不可用）；不生成字模、不回退默认`,
          });
          continue;
        }
        bytes = await renderIconPng({ paint, color: req.color, size: req.size });
      }
      if (!bytes?.length) throw new Error("renderIconPng 返回空");
      out.set(req.fontId, { id: req.fontId, frames: [{ name: "00.png", bytes }], request: req });
    } catch (err) {
      issues.push({
        code: CONTROL_ICON_ISSUE_CODES.RENDER_FAILED,
        page: req.page, componentId: req.componentId, metric: req.metric, fontId: req.fontId,
        message: `${req.fontId} 渲染失败：${String(err?.message || err)}（其余槽继续）`,
      });
    }
  }
  return { fonts: [...out.values()].map(({ id, frames }) => ({ id, frames })), issues, decisions: plan.decisions, requests: plan.fonts };
}
