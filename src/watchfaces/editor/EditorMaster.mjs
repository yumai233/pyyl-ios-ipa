/* ============================================================
   FX-1154：用户端编辑器的 466 母版，与 COROS authoring 800 母版的换算
   ------------------------------------------------------------
   站长口径（2026-11-10）：「默认它的那个构建的分辨率，应该是基于 466×466 给用户
   设计编辑，然后导出的时候可以选择对应哪个版本机型，用我们当前有的转换格式转换。」

   为什么不改 `DesignSchema.DESIGN_MASTER`：
     那个 800 是**归档 / 校验器 / 渲染内核**的公共真源，`validateDesignPackage`
     里 `MASTER_NOT_800` 是铁律 3，渲染器、命中测试、图层描述、十几个测试都按它算。
     把它改成 466 等于把整个编译链一起掀了，而站长要的只是「用户看到和编辑的画布」。
     所以这里另立一份**编辑器专用母版**：
       · 编辑器画布 = 466×466，设计稿坐标全在 466 里；
       · 渲染器 `renderDesignToCanvas(..., { master })` 本来就收 master，传 466 即可；
       · 发布时把 466 坐标按 800/466 放大成 authoring 母版，再交给既有
         `WatchfaceConvert` / `TargetZipBuilder` 转目标机型 —— 一条规则都不新造。

   为什么 466 做母版是对的：
     它是当前机型里最大的物理分辨率（W337 / PACE 4 Pro，见 CorosDeviceRegistry），
     导出到 240/260/280/390/416 全是降采样，不会糊；只有 800 预览树要升采样。
     并且所有机型都是 1:1 正方形，等比缩放不需要裁切。

   ⚠ 只缩放**几何量**，不缩放**数据量**：`binding.percent` / `sampleValue` /
     `z` / `opacity` / `rotation` 是内容与层序，乘比例会当场把 62% 电量画成 106%。
   ============================================================ */
import { DESIGN_MASTER } from "./DesignSchema.mjs";
import { DESIGN_MODELS } from "./DesignSchema.mjs";
import { starterDesign } from "./DesignStarter.mjs";

export const EDITOR_MASTER = Object.freeze({ width: 466, height: 466 });
export const AUTHORING_MASTER = Object.freeze({ width: DESIGN_MASTER.width, height: DESIGN_MASTER.height });
export const EDITOR_TO_AUTHORING = AUTHORING_MASTER.width / EDITOR_MASTER.width;
export const AUTHORING_TO_EDITOR = EDITOR_MASTER.width / AUTHORING_MASTER.width;

/** FX-1228：发布时用户选的是**分辨率**，但设计包/编译链按 `manifest.model` 找目标。
    这里把分辨率映射回一个同尺寸的机型 id（同屏宽的机型布局相同）。
    没有匹配就返回 ""，由调用方保留原值 —— 不猜一个屏幕尺寸不同的机型。 */
export function editorModelForScreen(screen) {
  const px = Number(screen);
  if (!Number.isFinite(px) || px <= 0) return "";
  const hit = DESIGN_MODELS.find((m) => Number(m.previewSize) === px);
  return hit ? hit.model : "";
}

const BOX_KEYS = ["x", "y", "w", "h"];
/* FX-1191：描边/阴影/发光是**几何量**（母版 px），466 → 800 必须一起放大；
   以前漏了这三项，发布时效果被当成 800 母版的 px 用，实际只有 58% 大。
   FX-1520n：`iconOffsetX/Y` 与 `iconAt.{x,y,size}` 也是母版 px（图标槽位移 / 天气图标
   的左上角与原图尺寸）—— 不缩放就会「编辑器里对、表上小一圈偏一截」。 */
const STYLE_KEYS = ["fontSize", "letterSpacing", "strokeWidth", "shadowBlur", "glow", "iconOffsetX", "iconOffsetY"];

/** 按 k 缩放设计稿里的几何量。返回新对象，不改入参。
 *  FX-1389：`exact` = 不做整数取整（只在 466 → 800 的发布链用）。
 *  为什么：先在 466 取整、再按 screen/800 取整，会二次取整 → 表上最多偏 1px。
 *  保留小数后，编译在**目标屏**只取整一次，坐标与编辑器画布严格同源。 */
export function scaleDesignCoords(design, k, { exact = false } = {}) {
  const out = JSON.parse(JSON.stringify(design || {}));
  const f = Number(k);
  if (!Number.isFinite(f) || f <= 0) return out;
  const roundGeo = exact && f > 1 ? (v) => Math.round(v * 1000) / 1000 : (v) => Math.round(v);
  for (const c of (Array.isArray(out.components) ? out.components : [])) {
    if (!c || typeof c !== "object") continue;
    if (c.box && typeof c.box === "object") {
      for (const key of BOX_KEYS) {
        const v = Number(c.box[key]);
        if (Number.isFinite(v)) c.box[key] = roundGeo(v * f);
      }
    }
    /* FX-1520s：控件槽每个指标自己的矩形（binding.controlSlots）也是母版 px ——
       漏了它，槽里每一项都会被当成 800 坐标再缩一次（实测缩小一倍）。 */
    if (c.binding && Array.isArray(c.binding.controlSlots)) {
      for (const slot of c.binding.controlSlots) {
        if (!slot || typeof slot !== "object") continue;
        for (const key of ["rect", "aodRect", "iconPos"]) {
          const rect = slot[key];
          if (!rect || typeof rect !== "object") continue;
          for (const axis of BOX_KEYS) {
            const v = Number(rect[axis]);
            if (Number.isFinite(v)) rect[axis] = roundGeo(v * f);
          }
        }
        for (const partKey of ["partRects", "aodPartRects"]) {
        if (slot[partKey] && typeof slot[partKey] === "object") {
          for (const part of ["hour", "minute"]) {
            const rect = slot[partKey][part];
            if (!rect || typeof rect !== "object") continue;
            for (const axis of BOX_KEYS) {
              const v = Number(rect[axis]);
              if (Number.isFinite(v)) rect[axis] = roundGeo(v * f);
            }
          }
        }
        }
        /* FX-1520z：控件槽每项自己的图标位置（slot.icon.pos）也是母版 px。 */
        if (slot.icon && slot.icon.pos && typeof slot.icon.pos === "object") {
          for (const axis of ["x", "y"]) {
            const v = Number(slot.icon.pos[axis]);
            if (Number.isFinite(v)) slot.icon.pos[axis] = roundGeo(v * f);
          }
        }
      }
    }
    if (c.style && typeof c.style === "object") {
      for (const key of STYLE_KEYS) {
        const v = Number(c.style[key]);
        if (Number.isFinite(v)) c.style[key] = roundGeo(v * f);
      }
      /* FX-1520n：天气图标的绝对位置与尺寸（`iconAt`）= 母版 px，跟 box 同一条口径。 */
      if (c.style.iconAt && typeof c.style.iconAt === "object") {
        for (const key of ["x", "y", "size"]) {
          const v = Number(c.style.iconAt[key]);
          if (Number.isFinite(v)) c.style.iconAt[key] = roundGeo(v * f);
        }
      }
      /* FX-1520q：partRects（时/分两段 rect）也是母版 px。 */
      if (c.style.partRects && typeof c.style.partRects === "object") {
        for (const part of ["hour", "minute"]) {
          const rect = c.style.partRects[part];
          if (!rect || typeof rect !== "object") continue;
          for (const key of ["x", "y", "w", "h"]) {
            const v = Number(rect[key]);
            if (Number.isFinite(v)) rect[key] = roundGeo(v * f);
          }
        }
      }
      /* FX-1520u：指标图标的 gate 位置（style.gateAt）也是母版 px。 */
      if (c.style.gateAt && typeof c.style.gateAt === "object") {
        for (const key of ["x", "y"]) {
          const v = Number(c.style.gateAt[key]);
          if (Number.isFinite(v)) c.style.gateAt[key] = roundGeo(v * f);
        }
      }
      /* FX-1520u：日期逐语言的 rect 也是母版 px（{role→language→rect}）。 */
      for (const rectKey of ["langRects", "langRectsControl"]) {
        if (!c.style[rectKey] || typeof c.style[rectKey] !== "object") continue;
        for (const rect of Object.values(c.style[rectKey])) {
          if (!rect || typeof rect !== "object") continue;
          for (const axis of BOX_KEYS) {
            const v = Number(rect[axis]);
            if (Number.isFinite(v)) rect[axis] = roundGeo(v * f);
          }
        }
      }
      /* FX-1520y：坏矩形"原样照抄"的盒子快照（`style.langRawGuard`）也是母版 px。 */
      if (c.style.langRawGuard && typeof c.style.langRawGuard === "object") {
        for (const axis of BOX_KEYS) {
          const v = Number(c.style.langRawGuard[axis]);
          if (Number.isFinite(v)) c.style.langRawGuard[axis] = roundGeo(v * f);
        }
      }
      /* FX-1520q：时间槽位坐标（`slotPos.high/low`）同样是母版 px。 */
      if (c.style.slotPos && typeof c.style.slotPos === "object") {
        for (const level of ["high", "low"]) {
          const slot = c.style.slotPos[level];
          if (!slot || typeof slot !== "object") continue;
          for (const key of ["x", "y"]) {
            const v = Number(slot[key]);
            if (Number.isFinite(v)) slot[key] = roundGeo(v * f);
          }
        }
      }
    }
  }
  /* FX-1225：背景图平移也是几何量（466 ↔ 800 必须一起换算）；zoom 是倍数，不乘。 */
  if (out.background && typeof out.background === "object") {
    for (const key of ["offsetX", "offsetY"]) {
      const v = Number(out.background[key]);
      if (Number.isFinite(v)) out.background[key] = roundGeo(v * f);
    }
  }
  /* FX-1276：三类层与项目参考线也是几何量，必须一起换算（否则发布载荷里 466/800 混用）。 */
  for (const key of ["sprites", "backgroundElements", "nativeData"]) {
    if (!Array.isArray(out[key])) continue;
    for (const item of out[key]) {
      if (!item || typeof item !== "object") continue;
      if (item.box && typeof item.box === "object") {
        for (const axis of BOX_KEYS) {
          const v = Number(item.box[axis]);
          if (Number.isFinite(v)) item.box[axis] = roundGeo(v * f);
        }
      }
      if (item.style && typeof item.style === "object") {
        for (const styleKey of STYLE_KEYS) {
          const v = Number(item.style[styleKey]);
          if (Number.isFinite(v)) item.style[styleKey] = roundGeo(v * f);
        }
      }
    }
  }
  if (Array.isArray(out.editorGuides)) {
    for (const guide of out.editorGuides) {
      const v = Number(guide?.position);
      if (Number.isFinite(v)) guide.position = Math.round(v * f * 10) / 10;
    }
  }
  /* FX-1496 B2：原生动画的位置与**声明帧尺寸**都是几何量（设计稿里存的 466 坐标/像素）——
     漏了这一条，发布会把 466 坐标当 800 用，动画整体偏到左上并且只有 58% 大。
     帧图片字节不在这里动（纯函数不解析 PNG）：编译时按声明尺寸 × screen/800 缩放。 */
  if (out.animation && typeof out.animation === "object") {
    for (const key of ["x", "y", "width", "height"]) {
      const v = Number(out.animation[key]);
      if (Number.isFinite(v)) out.animation[key] = roundGeo(v * f);
    }
  }
  /* FX-1281：运动分隔也是几何量（x/y/size 都是母版 px；scale 是倍数，不乘）。 */
  if (out.exerciseSeparator && typeof out.exerciseSeparator === "object") {
    for (const key of ["x", "y", "size"]) {
      const v = Number(out.exerciseSeparator[key]);
      if (Number.isFinite(v)) out.exerciseSeparator[key] = roundGeo(v * f);
    }
  }
  /* FX-1343：配置图标替换的宽高是**母版 px**（负号 14×6 等），466 ↔ 800 必须一起换算；
     否则发布时替换图会比预览小 466/800（面板看着对、表上偏小）。 */
  if (out.configAssetOverrides && typeof out.configAssetOverrides === "object" && !Array.isArray(out.configAssetOverrides)) {
    for (const item of Object.values(out.configAssetOverrides)) {
      const replacement = item && typeof item === "object" ? item.replacement : null;
      if (!replacement || typeof replacement !== "object") continue;
      for (const key of ["width", "height"]) {
        const v = Number(replacement[key]);
        if (Number.isFinite(v)) replacement[key] = Math.max(1, roundGeo(v * f));
      }
    }
  }
  /* FX-1292：AOD 覆盖里也有几何量（内核 `copyFrom:"current"` 会把**整块 box** 抄进覆盖；
     覆盖还能单独写 style/背景平移）。以前只换组件本体 ⇒ 息屏位置留在原来的坐标系里，
     「亮屏对齐、息屏偏移」。这里与组件同一套键、同一套规则（opacity / rotation / zoom 是数据，不乘）。 */
  const overrides = out.modeOverrides;
  if (overrides && typeof overrides === "object" && !Array.isArray(overrides)) {
    for (const mode of Object.keys(overrides)) {
      const block = overrides[mode];
      if (!block || typeof block !== "object" || Array.isArray(block)) continue;
      for (const item of (Array.isArray(block.components) ? block.components : [])) {
        if (!item || typeof item !== "object") continue;
        if (item.box && typeof item.box === "object") {
          for (const key of BOX_KEYS) {
            const v = Number(item.box[key]);
            if (Number.isFinite(v)) item.box[key] = roundGeo(v * f);
          }
        }
        if (item.style && typeof item.style === "object") {
          for (const key of STYLE_KEYS) {
            const v = Number(item.style[key]);
            if (Number.isFinite(v)) item.style[key] = roundGeo(v * f);
          }
          /* FX-1520n：息屏覆盖里的天气图标位置/尺寸也是母版 px。 */
          if (item.style.iconAt && typeof item.style.iconAt === "object") {
            for (const key of ["x", "y", "size"]) {
              const v = Number(item.style.iconAt[key]);
              if (Number.isFinite(v)) item.style.iconAt[key] = roundGeo(v * f);
            }
          }
          /* FX-1520r：息屏覆盖里的逐槽坐标 / 时分两段 rect 同样是母版 px ——
             漏了它们，息屏时间就会按「源机型 px」当 800 用（实测差一半）。 */
          if (item.style.slotPos && typeof item.style.slotPos === "object") {
            for (const level of ["high", "low"]) {
              const slot = item.style.slotPos[level];
              if (!slot || typeof slot !== "object") continue;
              for (const key of ["x", "y"]) {
                const v = Number(slot[key]);
                if (Number.isFinite(v)) slot[key] = roundGeo(v * f);
              }
            }
          }
          if (item.style.partRects && typeof item.style.partRects === "object") {
            for (const part of ["hour", "minute"]) {
              const rect = item.style.partRects[part];
              if (!rect || typeof rect !== "object") continue;
              for (const key of ["x", "y", "w", "h"]) {
                const v = Number(rect[key]);
                if (Number.isFinite(v)) rect[key] = roundGeo(v * f);
              }
            }
          }
          /* FX-1520u：息屏里逐语言的日期 rect 同样是母版 px。 */
          if (item.style.langRects && typeof item.style.langRects === "object") {
            for (const rect of Object.values(item.style.langRects)) {
              if (!rect || typeof rect !== "object") continue;
              for (const axis of BOX_KEYS) {
                const v = Number(rect[axis]);
                if (Number.isFinite(v)) rect[axis] = roundGeo(v * f);
              }
            }
          }
        }
      }
      if (block.background && typeof block.background === "object") {
        for (const key of ["offsetX", "offsetY"]) {
          const v = Number(block.background[key]);
          if (Number.isFinite(v)) block.background[key] = roundGeo(v * f);
        }
      }
    }
  }
  return out;
}

/**
 * FX-2007（站长 2026-12-05）：「所有元素，不管未来怎么添加，最后都不要超过画布外；
 * 永远最后都会被裁剪成一个圆形。」
 *
 * 把**固件画的**组件盒夹回圆盘内（烘焙层已经被 PNG 圆裁切处理，不依赖这一条）：
 *   · 只处理**中心已经出圆**的元素（整块落在圆外 / 大半在圆外）；
 *   · 中心仍在圆内的元素**原样返回**（幂等，不移动正常排版）；
 *   · 需要移动时只平移圆心到允许半径上（尺寸不变），不缩放、不改字号。
 * 这是发布前的最后一道保险：新组件类型只要用 `box`，就自动受约束。
 * 压边的部分（中心仍在圆内）由烘焙 PNG 的圆裁切 / 圆屏硬件裁切负责。
 */
export function clampBoxToDial(box, { master = 466, margin = 4 } = {}) {
  if (!box || typeof box !== "object") return box;
  const b = {
    x: Number(box.x) || 0,
    y: Number(box.y) || 0,
    w: Math.max(1, Number(box.w) || 1),
    h: Math.max(1, Number(box.h) || 1),
  };
  const size = Math.max(8, Number(master) || 466);
  const c = size / 2;
  const r = Math.max(0, c - Math.max(0, Number(margin) || 0));
  const dx = b.x + b.w / 2 - c;
  const dy = b.y + b.h / 2 - c;
  const dist = Math.hypot(dx, dy);
  /* 中心还在圆内 ⇒ 不动（避免把正常的大字/时间块整体挪走）。 */
  if (dist <= r + 1e-6) return { ...box };
  const halfDiag = Math.hypot(b.w, b.h) / 2;
  const allow = Math.max(0, r - halfDiag);
  const k = dist > 0 ? allow / dist : 0;
  return {
    ...box,
    x: Math.round(c + dx * k - b.w / 2),
    y: Math.round(c + dy * k - b.h / 2),
  };
}

/** 整份设计（含息屏覆盖）的所有组件盒都夹回圆盘内；没有 `box` 的层原样保留。 */
export function clampDesignToDial(design, opts = {}) {
  if (!design || typeof design !== "object") return design;
  const out = { ...design };
  if (Array.isArray(out.components)) {
    out.components = out.components.map((component) => (
      component && component.box ? { ...component, box: clampBoxToDial(component.box, opts) } : component
    ));
  }
  const aod = out.modeOverrides && out.modeOverrides.aod;
  if (aod && Array.isArray(aod.components)) {
    out.modeOverrides = {
      ...out.modeOverrides,
      aod: {
        ...aod,
        components: aod.components.map((component) => (
          component && component.box ? { ...component, box: clampBoxToDial(component.box, opts) } : component
        )),
      },
    };
  }
  return out;
}

/** authoring 800 → 编辑器 466（起步模板进编辑器时用）。 */
export function toEditorCoords(design) { return scaleDesignCoords(design, AUTHORING_TO_EDITOR); }
/** 编辑器 466 → authoring 800（发布进转换链时用）。
 *  FX-1389：`exact:true` 时保留小数几何，编译在目标屏只取整一次；发布链必须用它。 */
export function toAuthoringCoords(design, opts = {}) { return scaleDesignCoords(design, EDITOR_TO_AUTHORING, opts); }

/** 起步模板唯一入口：复用 DesignStarter 的那一份，不抄第二遍。 */
export function editorStarter(options = {}) {
  const pkg = starterDesign(options);
  return { manifest: pkg.manifest, design: toEditorCoords(pkg.design) };
}
