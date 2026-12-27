/* ============================================================
   R03 · 渲染主入口：读 design.json → 画到 800×800 母版画布
   ------------------------------------------------------------
   ★方向（R03 §1 顶部的澄清）：这里**不是**移植上游的 `drawStudioPreview`。
     那一套的输入是「模板 config.txt + 模板精灵文件夹」，我们没有模板；
     这里的输入是**我们自己的 design.json**。抄的是它的**绘制知识**，不是它的**读取**。

   绘制顺序（R03 §1 + R01 §4.6 的对账结果，见 docs/R03-STATUS.md 决策 ③）：
       clearRect → 背景（色 → 图）→ 组件（按 z 升序、数组下标破平）
     上游把进度弧画在背景之后、所有内容之前（`watchfaceStudio.ts:9597-9598`），
     那是「模板没有 z 序」的产物；我们的 IR 有 z（R01 契约、fx749 判据钉住），
     所以**只认 z 一条序**——若再按 renderMode 分两层画，z 就成了半个谎。

   内核纯度（宪法铁律 5）：本文件不引用 document / window / navigator。
     `ctx` 由外壳给；素材解码由外壳注入的 asset store 给；字体可用性由外壳注入的谓词给。
     ⇒ 同一份代码：浏览器里画真画面，Node 尺子里挂假 ctx 断言算绪与顺序。

   ★本轮必须留给 R04 的东西（R03 §6.2）：返回值里的 `paintRects` ——
     每个组件「请求的 box」与「实际画到的矩形」并列，**都在 800 母版坐标**。
   ============================================================ */

import { DESIGN_MASTER } from "./DesignSchema.mjs";
import { DESIGN_TYPE_DEFAULTS } from "./DesignComponentDefaults.mjs";
import { supportsRotation } from "./DesignComponents.mjs";
import { withBackgroundDefaults } from "./DesignDefaults.mjs";
/* FX-1209：背景渐变/辉光的唯一像素算法（预览 putImageData，发布 encodePngRgba）。 */
import { backgroundPixels, canvasGradient, gradientOf, isGradientActive, backgroundCropShape, clipCirclePath, backgroundCoverRect } from "./DesignBackground.mjs";
import { resolveComponentValue, sampleContextOf } from "./DesignSample.mjs";
import { COMPONENT_BY_TYPE } from "./DesignComponents.mjs";
import { getContext2d, isHexColor } from "./DesignRenderColor.mjs";
import { painterFor } from "./DesignRenderPainters.mjs";
import { applyThemeToDesign } from "./DesignTheme.mjs";
import { normalizeOrigin } from "./SpriteTransform.mjs";
import { withProjectedLayers } from "./DesignLayerModel.mjs";
/* FX-1347：组隐藏 = 有效不可见（预览与画布都不画；不改成员 visible）。 */
import { componentHiddenByGroup } from "./EditorGroups.mjs";
/* FX-1280：内阴影（上游 watchfaceEditorEffects 的反相遮罩算法；画布工厂由外壳注入）。 */
import { applyInnerShadows, innerShadowPadding, innerShadowStack } from "./DesignRenderInnerShadow.mjs";
import { effectPadding } from "./DesignRenderEffects.mjs";
/* FX-1281：运动分隔（烘焙进背景的 ":"；不是固件键）。 */
import { paintExerciseSeparator } from "./DesignExerciseSeparator.mjs";

/** 渲染器可能发出的**全部**警告码（判据拿它和代码里的实际发出点对；R03 不做错误码之外的第二套语言）。 */
export const RENDER_WARNING_CODES = [
  "NO_PAINTER_FOR_TYPE",
  "NO_CANVAS_CONTEXT",
  "CANVAS_NOT_SQUARE",
  "COMPONENT_BOX_INVALID",
  "BAKED_ABOVE_FIRMWARE",
  "BG_COLOR_INVALID",
  "BG_GRADIENT_FAILED",
  "BG_ASSET_UNAVAILABLE",
  "STATE_ICON_FRAME_MISSING",
  "FONT_UNAVAILABLE",
  "RASTER_FONT_NOT_SUPPORTED",
  "OFFICIAL_FONT_UNAVAILABLE",
  "FONT_SIZE_INVALID",
  "TRACKING_CLAMPED",
  "TEXT_ALIGN_UNKNOWN",
  "STYLE_COLOR_INVALID",
  "IMAGE_ID_MISSING",
  "IMAGE_FIT_UNSUPPORTED",
  "IMAGE_ASSET_UNAVAILABLE",
  "INNER_SHADOW_UNAVAILABLE",
  "INNER_SHADOW_FIRMWARE_UNSUPPORTED",
  "SHAPE_KIND_UNKNOWN",
  "SHAPE_LINE_ASSUMED",
  "SHAPE_RADIUS_CLAMPED",
  "SHAPE_ELLIPSE_UNSUPPORTED",
  "ANALOG_TIME_MISSING",
  "PROGRESS_KIND_UNKNOWN",
  "PROGRESS_DIRECTION_UNSUPPORTED",
  "TINT_UNAVAILABLE",
];

/** 画布与母版的比例：R03 §2.1 原话 `scale = canvas.width / 800`。拿不到宽度时按 1（不许算出 NaN）。 */
export function masterScale(canvasWidth, master = DESIGN_MASTER) {
  const width = Number(canvasWidth);
  const base = Number(master?.width) || DESIGN_MASTER.width;
  return (Number.isFinite(width) && width > 0 ? width : base) / base;
}

/**
 * 绘制顺序：**z 小的先画**，同 z 按数组下标（R01 决策 ③ / FORMAT §4.6）。
 * 缺 `z` 按 **0** 算 —— 那是 R01 `DEFAULT_COMPONENT.z` 的值，渲染器不许另定一套默认。
 * 这是唯一一份排序实现 —— R04 图层面板要显示"谁在上"必须调它，不许再排一遍。
 * @param {Array} components
 * @returns {Array<{component:object, index:number, z:number}>}
 */
/** 后景图（image + binding.layer="background"）永远在普通组件之下。
    App 简易编辑器的「后景图」/ 导入稿的背景图片都是这个形状；它即使被加得最晚
    （z 最大）也不能盖住时间/日期/指针，否则预览里会“跑到最前面”，还会挡住点击。
    FX-2304：这是绘制/命中的同一份排序，不是预览再补一层。 */
export function isBackgroundImageComponent(component) {
  return Boolean(component
    && component.type === "image"
    && String(component?.binding?.layer || "") === "background");
}

export function orderComponentsForPaint(components = []) {
  return (Array.isArray(components) ? components : [])
    .map((component, index) => ({
      component,
      index,
      z: Number.isFinite(component?.z) ? component.z : 0,
    }))
    .sort((a, b) => {
      const rank = (item) => (isBackgroundImageComponent(item.component) ? -1 : 0);
      return (rank(a) - rank(b)) || (a.z - b.z) || (a.index - b.index);
    });
}

/**
 * 「烘焙组件压在固件组件**上面**」= 设计包能表达、但**真机复现不了**的叠放。
 * 依据：R02 §2.2 —— 烘的东西最后被合成进 `background.png`，而 doc :549 原文
 * "The photo sits behind the time and data" ⇒ 那一张背景在表上永远在所有固件内容**之下**。
 * ordered 是**绘制序**（先画的在下），所以坏情形是：烘焙排在后面，而它前面有固件。
 * 反向（烘的在下、固件在上）是正常情形，不报。
 * @returns {Array<{bakedId:string, overFirmwareIds:string[]}>} 每个烘焙组件最多一条（否则 n 个组件刷出 n² 条）
 */
export function findBakedAboveFirmware(components = []) {
  const ordered = orderComponentsForPaint(components);
  const hits = [];
  ordered.forEach((item, i) => {
    if (modeOf(item.component) !== "baked") return;
    /* FX-1936：前景图本来就该压在固件文字上（发布合成 Fg.png），不当作“烘错位置”。 */
    if (item.component?.type === "image"
      && (String(item.component?.binding?.layer || "") === "foreground" || item.component?.style?.foreground === true)) return;
    const below = ordered.slice(0, i).filter((other) => modeOf(other.component) === "firmware");
    if (!below.length) return;
    hits.push({ bakedId: String(item.component?.id ?? ""), overFirmwareIds: below.map((other) => String(other.component?.id ?? "")) });
  });
  return hits;
}

/** 谁画：照 R02 注册表的 `renderMode` 分，不自己判断（R03 §1 明确要求）。 */
function modeOf(component) {
  const def = COMPONENT_BY_TYPE[component?.type];
  return def?.renderMode || null;
}

const finiteNumber = (v) => Number.isFinite(v);

/** 把（可能带旋转的）绘制矩形换算成画布上的**轴对齐**外接矩形。 */
function axisBounds(rect, rotationDeg, center) {
  if (!rotationDeg) return { ...rect };
  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const corners = [
    [rect.x, rect.y], [rect.x + rect.w, rect.y],
    [rect.x, rect.y + rect.h], [rect.x + rect.w, rect.y + rect.h],
  ].map(([x, y]) => ({
    x: center.x + (x - center.x) * cos - (y - center.y) * sin,
    y: center.y + (x - center.x) * sin + (y - center.y) * cos,
  }));
  const xs = corners.map((c) => c.x), ys = corners.map((c) => c.y);
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

/**
 * 主入口。
 * @param {any} ctx 外壳给的 2D 上下文（`getContext2d(surface,{colorSpace})` 可以拿到）
 * @param {{background?:object, components?:Array}} design design.json 的**设计态**（母版坐标）
 * @param {{master?:{width:number,height:number}, assets?:{get:(id:string)=>Promise<any>},
 *          scenarioId?:string, at?:Date, values?:object,
 *          fontAvailable?:(family:string)=>boolean, colorSpace?:string, now?:()=>Date}} [options]
 * @returns {Promise<{ok:boolean, scale:number, paintRects:Array, warnings:string[], stats:object}>}
 */
export async function renderDesignToCanvas(ctx, design, options = {}) {
  /* FX-1273：三类层（精灵 / 背景元素 / 原生数据）在**内存里**投影成组件后再画；
     没有三类层时 `withProjectedLayers` 原样返回，行为零变化。 */
  design = applyThemeToDesign(withProjectedLayers(design));
  const warnings = [];
  const paintRects = [];
  const master = options.master || DESIGN_MASTER;
  const started = nowMs();

  if (!ctx || typeof ctx.fillRect !== "function" || typeof ctx.clearRect !== "function") {
    warnings.push("NO_CANVAS_CONTEXT: 没拿到 2D 上下文 ⇒ 这一帧什么都没画（外壳要先 getContext2d）");
    return { ok: false, scale: 1, paintRects, warnings, stats: { ms: round(nowMs() - started), painted: 0, requested: 0, skipped: 0, hidden: 0 } };
  }
  const canvasWidth = ctx.canvas?.width ?? master.width;
  const canvasHeight = ctx.canvas?.height ?? master.height;
  const scale = masterScale(canvasWidth, master);
  if (canvasHeight !== canvasWidth) {
    warnings.push(`CANVAS_NOT_SQUARE: 画布 ${canvasWidth}×${canvasHeight} 不是正方形，而母版是 ${master.width}×${master.height} ⇒ 横竖比例会不一致（R03 §2.1 的 scale 只看宽）`);
  }

  /* ① 素材先全部解析完：把 await 挡在计时区外面，stats.ms 才是"画一次"的耗时。 */
  const components = Array.isArray(design?.components) ? design.components : [];
  const assets = new Map();
  const wantedIds = new Set();
  const background = withBackgroundDefaults(design?.background);
  if (background.imageId) wantedIds.add(background.imageId);
  for (const c of components) {
    if (c?.type === "image" && c?.binding?.imageId) wantedIds.add(c.binding.imageId);
    /* FX-1520k：导入稿的指针原图与电量帧也走本机素材；不列进来就取不到（只剩默认 baton）。 */
    for (const key of ["hands", "aodHands"]) {
      const hands = c?.style && c.style[key];
      if (!hands || typeof hands !== "object") continue;
      for (const role of Object.keys(hands)) {
        const id = String(hands[role]?.assetId || "").trim();
        if (id) wantedIds.add(id);
      }
    }
    if (c?.type === "battery" && Array.isArray(c?.binding?.frameAssets)) {
      for (const id of c.binding.frameAssets) if (id) wantedIds.add(String(id));
    }
    /* FX-1967 / FX-1969：电量 / 体能等固定读数的百分号也是一张本机素材。 */
    {
      const pctId = String(c?.style?.percentIconAssetId || "").trim();
      if (pctId) wantedIds.add(pctId);
    }
    /* FX-2632：不再加载源包 colon_icon 冒号图（预览绝不自造 Link/手表没有的冒号）。 */
    /* FX-1983：控件槽的自定义图片（任意尺寸，按图标格 cover）。 */
    {
      const slotImageId = String(c?.style?.slotImage?.imageId || "").trim();
      if (slotImageId) wantedIds.add(slotImageId);
    }
    /* FX-1970：太阳页图标的原图。 */
    for (const role of ["sunriseIcon", "angleIcon", "colonIcon", "pointIcon"]) {
      const chartId = String(c?.style?.sourceChart?.[role]?.assetId || "").trim();
      if (chartId) wantedIds.add(chartId);
    }
    /* FX-1520m：状态图标的 on/off 原图（本机素材）。 */
    if (c?.type === "stateIcon" && c?.binding?.frames && typeof c.binding.frames === "object") {
      for (const slot of ["on", "off"]) {
        const id = String(c.binding.frames[slot]?.assetId || "").trim();
        if (id) wantedIds.add(id);
      }
    }
  }
  if (typeof options.assets?.get === "function") {
    for (const id of wantedIds) {
      const entry = await options.assets.get(id);
      if (entry) assets.set(id, entry);
    }
  }

  ctx.setTransform?.(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvasWidth, canvasHeight);

  /* ② 背景：先色后图（R03 §1 的 "背景（色 → 图，按 zoom 居中）"）。 */
  const paintFrame = { x: 0, y: 0, w: canvasWidth, h: canvasHeight };
  if (background.color) {
    if (isHexColor(background.color)) {
      ctx.save();
      ctx.globalAlpha *= clamp01(background.opacity);
      ctx.fillStyle = background.color;
      ctx.fillRect(0, 0, canvasWidth, canvasHeight);
      ctx.restore();
    } else {
      warnings.push(`BG_COLOR_INVALID: background.color="${background.color}" 不是 #RRGGBB ⇒ 背景色不画（校验器也会拦，这里是不走校验器的草稿路径）`);
    }
  }
  /* FX-1209：渐变/辉光盖在纯色上；像素由 backgroundPixels 统一生成，
     与发布时 background.png 完全同源（不是 canvas 与 Node 各算一套）。 */
  if (isGradientActive(background)) {
    try {
      if (typeof ImageData === "function" && typeof ctx.putImageData === "function") {
        const pixels = backgroundPixels(background, canvasWidth, canvasHeight);
        ctx.putImageData(new ImageData(pixels, canvasWidth, canvasHeight), 0, 0);
      } else {
        ctx.save();
        ctx.globalAlpha *= clamp01(background.opacity);
        ctx.fillStyle = canvasGradient(ctx, gradientOf(background), canvasWidth, canvasHeight);
        ctx.fillRect(0, 0, canvasWidth, canvasHeight);
        ctx.restore();
      }
    } catch (e) {
      warnings.push(`BG_GRADIENT_FAILED: 渐变背景没画出来（${e && e.message ? e.message : e}）⇒ 现在显示的是底色；发布前请检查 from/to 是否是 #RRGGBB`);
    }
  }
  if (background.imageId) {
    const asset = assets.get(background.imageId);
    if (!asset) {
      warnings.push(`BG_ASSET_UNAVAILABLE: background.imageId="${background.imageId}" 取不到素材 ⇒ 只画背景色`);
    } else {
      const zoom = finiteNumber(background.zoom) && background.zoom > 0 ? background.zoom : 1;
      const rect = coverRect(asset.width, asset.height, paintFrame, zoom,
        (finiteNumber(background.offsetX) ? background.offsetX : 0) * scale,
        (finiteNumber(background.offsetY) ? background.offsetY : 0) * scale);
      ctx.save();
      ctx.globalAlpha *= clamp01(background.opacity);
      ctx.drawImage(asset.image, rect.x, rect.y, rect.w, rect.h);
      ctx.restore();
    }
  }

  /* FX-1680（站长 2026-11-27）：「上传背景图之后，要把它重新裁剪成圆形表盘；方形上传
     也裁成圆形，不让表盘四周露出来。」形状的唯一判据在 `backgroundCropShape`，
     圆的几何在 `clipCirclePath`（与发布侧 `circleMaskPng` 同一套圆心/半径）。
     `background.cropShape === "square"` 才保留方角；纯色/渐变背景不裁（没有照片可裁）。 */
  if (backgroundCropShape(background) === "circle") {
    ctx.save();
    ctx.globalCompositeOperation = "destination-in";
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#000000";
    clipCirclePath(ctx, canvasWidth, canvasHeight);
    ctx.fill();
    ctx.restore();
  }

  /* ③ 运动分隔（FX-1281）：上游把它画进背景（watchfaceBackground.ts:376-384），
     所以这里画在组件**之前** —— 与发布烘焙的顺序一致（预览/表上不会反过来）。 */
  if (paintExerciseSeparator(ctx, design?.exerciseSeparator, { scale })) {
    /* 画到了；没有任何额外键要写（纯烘焙件）。 */
  }

  /* ④ 叠放不变量：烘焙压在固件上，预览看得到、真机复现不了 ⇒ 明说。 */
  for (const hit of findBakedAboveFirmware(components)) {
    warnings.push(`BAKED_ABOVE_FIRMWARE: 烘焙组件 ${hit.bakedId} 的 z 在固件组件 ${hit.overFirmwareIds.join("、")} 之上，预览按 z 把它画在上面；但 R12 把烘的内容合成进 background.png，而背景那一张永远在时间/数据之下（doc :549）⇒ 到表上叠放关系会反过来。要让表上和预览一致，就把固件组件的 z 调到更高。`);
  }

  /* ⑤ 组件：只按 z 一条序画（见文件头）。 */
  const sample = sampleContextOf({
    ...(options.scenarioId ? { scenarioId: options.scenarioId } : {}),
    ...(options.at ? { at: options.at } : {}),
    ...(options.values ? { values: options.values } : {}),
    ...(!options.scenarioId && !options.at ? { at: options.now ? options.now() : new Date() } : {}),
  });
  const ordered = orderComponentsForPaint(components);
  let painted = 0, skipped = 0, hidden = 0;

  for (const { component, z } of ordered) {
    const id = String(component?.id ?? "");
    const type = component?.type;
    const boxMaster = normalizeBox(component?.box);
    const record = {
      componentId: id,
      type: String(type ?? ""),
      renderMode: modeOf(component),
      z,
      box: boxMaster ? { ...boxMaster } : null,
      paint: null,
      /** 文本族组件才有：整族量测定出的基线（母版 y）。与字符串内容无关 ⇒ R04 判"数字跑位"就靠它。 */
      baseline: null,
      /** 同上：数字族的 cap 高（母版 px）。 */
      capHeight: null,
      skipped: null,
    };
    paintRects.push(record);

    /* FX-1347：组隐藏 ⇒ 这一层不画（不是改成员 visible；图层仍可列出/取消隐藏）。 */
    if (componentHiddenByGroup(design, id)) { hidden += 1; record.skipped = "组已隐藏"; continue; }
    if (component?.visible === false) { hidden += 1; record.skipped = "visible=false"; continue; }
    if (!boxMaster) {
      skipped += 1; record.skipped = "box 不合法";
      warnings.push(`COMPONENT_BOX_INVALID: ${id} 的 box=${JSON.stringify(component?.box)} 不是四个有限数字 ⇒ 不画`);
      continue;
    }
    const painter = painterFor(type);
    if (!painter) {
      skipped += 1; record.skipped = "没有绘制函数";
      warnings.push(`NO_PAINTER_FOR_TYPE: type="${type}" 在分派表里没有绘制函数 ⇒ 加组件必须同时改 DesignRenderPainters.mjs（docs/adding-a-component.md 第 ③ 步）`);
      continue;
    }

    /* G41（GAP-17）：预览与编译同一套出界口径。
       编译 `rectValueFlags` 对手绘稿把 x0/x1、y0/y1 各自夹到 [0, screen]；
       预览以前照画负坐标（元素露出屏外），于是「编辑器里能看见、表上被推回屏内」。
       导入稿仍**照抄源包**（源包真的会写负坐标），只有手绘的固件层按边夹。
       夹的是**两条边**而不是只夹 x：只夹 x 会改变盒宽，字在盒内的居中点也会跟着偏。 */
    const importSrc = design?.importMeta?.sourceConfig || null;
    const clampEdge = importSrc ? (value) => value : (value) => Math.max(0, Math.min(master.width, value));
    const firmwareLayer = modeOf(component) === "firmware";
    /* FX-2783：独立图标层（控件槽/步数/心率/卡路里的 iconOnly）的盒子就是图标尺寸本身
       （drawMetricIcon fillBox=true 取 min(w,h)）。以前贴边时按屏边夹盒子高宽 ⇒
       图标被压扁/缩小（拖到底部只剩一条细缝、鞋图标变得极小），而编译链按未夹的盒子出 PNG，
       预览与真机又是两套。图标层不夹盒子，越界部分交给画布自然裁掉（与编译一致）。 */
    const iconOnlyBox = component?.binding?.iconOnly === true;
    const edgeX0 = clampEdge(boxMaster.x * scale);
    const edgeY0 = clampEdge(boxMaster.y * scale);
    const edgeX1 = clampEdge((boxMaster.x + boxMaster.w) * scale);
    const edgeY1 = clampEdge((boxMaster.y + boxMaster.h) * scale);
    const boxPx = firmwareLayer && !iconOnlyBox
      ? { x: edgeX0, y: edgeY0, w: Math.max(0, edgeX1 - edgeX0), h: Math.max(0, edgeY1 - edgeY0) }
      : { x: boxMaster.x * scale, y: boxMaster.y * scale, w: boxMaster.w * scale, h: boxMaster.h * scale };
    const defaults = DESIGN_TYPE_DEFAULTS[type] || { binding: {}, style: {} };
    const info = {
      component,
      type,
      boxPx,
      boxMaster,
      scale,
      master,
      /* FX-1346：目标机型分辨率（native/height 模式把设备 px 换到母版 px）。 */
      screen: Number(options.screen) > 0 ? Number(options.screen) : (Number(master.width) || 800),
      /* FX-2784：设备真实分辨率（预览画布可以放大到 800+，固件取整仍按目标屏 px）。 */
      targetScreen: Number(options.targetScreen) > 0 ? Number(options.targetScreen) : 0,
      /* FX-2784：编译端 ParityScene@目标屏 的每层整数盒（键=组件 id，Map 或普通对象）。 */
      deviceBox: (() => {
        const table = options.deviceBoxes || component?.deviceBox;
        if (!table) return null;
        const box = typeof table.get === "function" ? table.get(String(component?.id || "")) : table[String(component?.id || "")];
        return box && ["x", "y", "w", "h"].every((axis) => Number.isFinite(Number(box[axis]))) ? box : null;
      })(),
      /* FX-1933：当前预览是亮屏还是息屏 —— 控件槽 AOD 两段矩形要用 aodPartRects。 */
      ...(options.mode ? { mode: String(options.mode) } : {}),
      binding: { ...(defaults.binding || {}), ...(component?.binding || {}) },
      style: { ...(defaults.style || {}), ...(component?.style || {}) },
      value: resolveComponentValue(component, sample),
      assets,
      iconAssets: options.iconAssets || null,
      /* FX-1350：预览日/夜切换（天气图标画哪一套）；只影响这一帧，不写设计值。 */
      ...(options.weatherNight ? { weatherNight: true } : {}),
      /* FX-1351：太阳页预览时段（日出 / 日落）；只影响这一帧，不写设计值。 */
      ...(options.sunPhase === "sunset" ? { sunPhase: "sunset" } : {}),
      /* FX-1353：图表「无数据」预览（画 nodata 遮罩）；只影响这一帧。 */
      ...(options.chartNoData ? { chartNoData: true } : {}),
      /* FX-1354：UV / AQI 预览等级；只影响这一帧，不写设计值。 */
      ...(options.stateSamples && typeof options.stateSamples === "object" ? { stateSamples: options.stateSamples } : {}),
      warnings,
      fontAvailable: typeof options.fontAvailable === "function" ? options.fontAvailable : null,
      ...(options.templateFonts ? { templateFonts: options.templateFonts } : {}),
      ...(options.officialFonts ? { officialFonts: options.officialFonts } : {}),
      ...(options.batteryFrames instanceof Map ? { batteryFrames: options.batteryFrames.get(String(component?.id || "")) || null } : {}),
      /* FX-1520k：导入稿把 12 帧电量图存在本机素材里；这里按 `binding.frameAssets` 取出来，
         与「内置 12 帧」走同一条画家路径（尺寸仍由 BatteryIconSizing 的 scale 口径决定）。 */
      ...(component?.type === "battery" && Array.isArray(component?.binding?.frameAssets)
        ? {
          batteryFrames: component.binding.frameAssets
            .map((assetId) => assets.get(String(assetId))?.image)
            .filter(Boolean),
        }
        : {}),
      ...(options.customAmpm instanceof Map ? { customAmpm: options.customAmpm.get(String(component?.id || "")) || null } : {}),
      ...(typeof options.createCanvas === "function" ? { createCanvas: options.createCanvas } : {}),
      /* G34F/G34G：预览侧按目标分辨率生成的固件帧（字模 / 电量 12 帧）。 */
      ...(options.firmwareFonts instanceof Map ? { firmwareFonts: options.firmwareFonts } : {}),
      ...(options.firmwareBatteryFrames instanceof Map ? { firmwareBatteryFrames: options.firmwareBatteryFrames } : {}),
      ...(options.metricsCache ? { cache: options.metricsCache } : {}),
    };
    for (const w of info.value.warnings || []) warnings.push(w);

    /* FX-1227 / FX-1234：只有烘焙进背景的文字/图片/形状能整块旋转；固件组件没有旋转字段。
       这一条与注册表 `capabilities.rotate` 同源（supportsRotation），不另写类型清单。 */
    const rotation = supportsRotation(component?.type) && finiteNumber(component?.rotation)
      ? component.rotation
      : 0;
    const center = { x: boxPx.x + boxPx.w / 2, y: boxPx.y + boxPx.h / 2 };
    /* FX-1269：旋转原点可设（九锚点）；默认中心，与旧设计完全一致。 */
    const origin = normalizeOrigin(component?.style?.transformOrigin);
    const pivot = { x: boxPx.x + boxPx.w * origin.x, y: boxPx.y + boxPx.h * origin.y };
    /* FX-1240：固件组件正常模式没有 opacity 键 ⇒ 预览也不许单独变淡，否则“预览对、表上不对”。
       AOD 是例外（AOD 覆盖的 opacity 编译链会压暗颜色/字模）；调用方传 firmwareOpacity:true。
       烘焙类（text/image/shape）本来就会把 opacity 烘进背景，保持原行为。 */
    const baked = COMPONENT_BY_TYPE[String(component?.type)]?.renderMode === "baked";
    const allowOpacity = baked || options.firmwareOpacity === true;
    /* FX-1280 / G34H：内阴影只能在图层自己的像素上做 ⇒ 先到离屏画布。
       **固件元素（time/date/number/…）没有内阴影通道**：预览也不许画，否则又是「预览有、表上没有」。
       没有画布工厂同样退化并留警告。 */
    const innerEffects = baked ? innerShadowStack(info.style) : [];
    if (!baked && innerShadowStack(info.style).length) {
      warnings.push(`INNER_SHADOW_FIRMWARE_UNSUPPORTED: ${id} 是固件元素，编译链没有内阴影通道 ⇒ 预览也不画（BLOCKED）`);
    }
    if (innerEffects.length && typeof options.createCanvas !== "function") {
      warnings.push(`INNER_SHADOW_UNAVAILABLE: ${id} 有内阴影，但当前渲染环境没有画布工厂 ⇒ 未绘制（预览/发布请走浏览器渲染）`);
    }
    ctx.save();
    if (allowOpacity) ctx.globalAlpha *= clamp01(component?.opacity === undefined ? 1 : component.opacity);
    if (rotation) {
      ctx.translate(pivot.x, pivot.y);
      ctx.rotate((rotation * Math.PI) / 180);
      ctx.translate(-pivot.x, -pivot.y);
    }
    let painterCtx = ctx;
    let innerLayer = null;
    if (innerEffects.length && typeof options.createCanvas === "function") {
      const padPx = (effectPadding(info.style) + innerShadowPadding(innerEffects) + 2) * scale;
      const rect = { x: boxPx.x - padPx, y: boxPx.y - padPx, w: boxPx.w + padPx * 2, h: boxPx.h + padPx * 2 };
      const cv = options.createCanvas(Math.max(1, Math.ceil(rect.w)), Math.max(1, Math.ceil(rect.h)));
      const layerCtx = cv && typeof cv.getContext === "function" ? cv.getContext("2d") : null;
      if (layerCtx) {
        layerCtx.translate(-rect.x, -rect.y);
        innerLayer = { canvas: cv, rect };
        painterCtx = layerCtx;
      }
    }
    const result = painter(painterCtx, info) || {};
    if (innerLayer) {
      applyInnerShadows(innerLayer.canvas, innerEffects, { scale, createCanvas: options.createCanvas });
      ctx.drawImage(innerLayer.canvas, innerLayer.rect.x, innerLayer.rect.y, innerLayer.rect.w, innerLayer.rect.h);
    }
    ctx.restore();

    if (result.paint) {
      const bounds = axisBounds(result.paint, rotation, pivot);
      record.paint = toMaster(bounds, scale);
      if (Number.isFinite(result.baseline)) record.baseline = round(result.baseline / scale, 3);
      if (Number.isFinite(result.capHeight)) record.capHeight = round(result.capHeight / scale, 3);
      painted += 1;
    } else {
      record.skipped = result.skipped || "绘制函数没返回矩形";
      skipped += 1;
    }
    if (result.skipped) record.skipped = result.skipped;
  }

  const ms = round(nowMs() - started);
  return {
    ok: !warnings.some((w) => w.startsWith("NO_CANVAS_CONTEXT")),
    scale,
    master: { width: master.width, height: master.height },
    paintRects,
    warnings,
    stats: { ms, requested: components.length, painted, skipped, hidden, assets: options.assets?.stats ? options.assets.stats() : null },
  };
}

/** 背景图的 1× 语义 = **铺满**母版（doc :546-549 的 photo + zoom 从 1× 起），再乘 zoom，中心对齐中心。
 *  FX-1225：`offsetX/offsetY` 是画布 px 的平移（调用方已按母版比例换算），右/下为正。
 *  FX-1824：几何搬进 `backgroundCoverRect`（与发布侧 `backgroundCropOrigin` 同一份），这里只转发。 */
function coverRect(iw, ih, frame, zoom, offsetX = 0, offsetY = 0) {
  return backgroundCoverRect({ iw, ih, frame, zoom, offsetX, offsetY });
}

function normalizeBox(box) {
  if (!box || typeof box !== "object") return null;
  const { x, y, w, h } = box;
  if (![x, y, w, h].every(finiteNumber)) return null;
  return { x, y, w, h };
}

const clamp01 = (v) => (finiteNumber(v) ? Math.max(0, Math.min(1, v)) : 1);
const toMaster = (rect, scale) => ({ x: round(rect.x / scale, 3), y: round(rect.y / scale, 3), w: round(rect.w / scale, 3), h: round(rect.h / scale, 3) });
const round = (v, digits = 2) => { const f = 10 ** digits; return Math.round(Number(v) * f) / f; };
const nowMs = () => (globalThis.performance?.now ? globalThis.performance.now() : Date.now());

/** 外壳拿上下文的标准入口（转发一下，免得外壳各自写 getContext 再各踩一次 colorSpace 的坑）。 */
export function createRenderSurface(surface, { colorSpace = null } = {}) {
  const result = getContext2d(surface, { colorSpace });
  return result;
}
