/* ============================================================
   FX-1351 · 图表页「太阳页」（设计驱动）——纯逻辑
   ------------------------------------------------------------
   工单原写 FX-1350，但 FX-1350 已被上一单（天气夜间导入）占用；按协议顺延为 FX-1351。

   背景：太阳页长期 BLOCKED（清单第 12/16 项）。FX-1337 做了「源模板直通」实验：
   有源模板就原样带 chart_* 键。但它只在「从归档打开的稿」里成立，新稿没有源模板
   ⇒ 太阳页仍然不可用；而且浏览器端 templateFonts 根本没有 chartKeys，
   面板上的实验按钮是死的。

   本模块把太阳页变成**设计驱动**：用户从本机选 4 张真实 PNG（太阳 / 角度 / 日出 / 日落），
   几何按官方恢复包实测比例映射到「图表页图层框」，编译时写真实键：
     chart_rect / chart_sun_angle_rect / chart_sunrise_hour_rect / chart_sunrise_minute_rect
     chart_sun_icon(+_pos) / chart_sun_angle_icon(+_pos) / chart_sunrise_icon(+_pos) / chart_sunset_icon
     chart_sunrise_font / chart_sun_angle_font / chart_curves_upper_color / chart_curves_lower_color / chart_curves_width

   证据（本机官方归档，未重新下载）：
     official-0e1fe2e040a0b60a · watchface_390x390/config.txt
       chart_rect={126,257,264,316,hcenter|vcenter}
       chart_sun_angle_rect={145,114,182,141,left|top}   chart_sun_angle_icon_pos={122,114}
       chart_sunrise_hour_rect={177,317,205,343,left|top} chart_sunrise_minute_rect={212,317,238,343,left|top}
       chart_sunrise_icon_pos={148,317}  chart_sunset_icon（无 pos，共用日出位置）
       chart_sun_icon=…/group-33/00.png（57×57）chart_sun_angle_icon=…/group-34/00.png（27×27）
       chart_sunrise_icon / chart_sunset_icon=…/group-31|32/00.png（34×27）
     几何就是把上面这一页的**外框**（390: 122,114 → 264,343）映射到图层框，
     子矩形按实测比例切分。**不是新语义**，只是同一份真实布局的比例化。

   ⚠ 同构模块：不出现 document / window / Buffer / fs / node:*。
   ============================================================ */
/* FX-1352：图标/图层框/三态/坐标/颜色判据与气压·潮汐页共用（ChartPageShared.mjs）。 */
import { colorValue, normalizePageIcon, pageBox, pageIconRelativePath, pageState, pixelPoint, pixelRect } from "./ChartPageShared.mjs";

/** 太阳页 4 个图标角色（键名 = 官方 config 真实键；日落**没有**独立 pos 键）。 */
export const SUN_PAGE_ICONS = Object.freeze([
  { role: "sun", key: "chart_sun_icon", posKey: "chart_sun_icon_pos", label: "太阳" },
  { role: "angle", key: "chart_sun_angle_icon", posKey: "chart_sun_angle_icon_pos", label: "角度" },
  { role: "sunrise", key: "chart_sunrise_icon", posKey: "chart_sunrise_icon_pos", label: "日出" },
  { role: "sunset", key: "chart_sunset_icon", posKey: "", label: "日落" },
]);

export const SUN_PAGE_ICON_MISSING = "太阳页在这台设备上不可用：需要 4 张真实 PNG（太阳、角度、日出、日落），缺一张就不启用。";

/**
 * 官方恢复包的实测比例（800 母版口径）。
 * bounds = 这一页的外框（390 的 122,114 → 264,343）；子矩形都是 bounds 的比例。
 */
export const SUN_PAGE_REFERENCE = Object.freeze({
  source: "official-0e1fe2e040a0b60a · watchface_390x390",
  /* 外框 = 太阳大图标顶（68）→ 日出/日落读数底（343），x 122→264（390 口径）。 */
  bounds: Object.freeze({ w: 291, h: 564 }),
  chartRect: Object.freeze({ rx: 0.0282, ry: 0.6873, rw: 0.9718, rh: 0.2145 }),
  angleRect: Object.freeze({ rx: 0.1620, ry: 0.1673, rw: 0.2606, rh: 0.0982 }),
  hourRect: Object.freeze({ rx: 0.3873, ry: 0.9055, rw: 0.1972, rh: 0.0945 }),
  minuteRect: Object.freeze({ rx: 0.6338, ry: 0.9055, rw: 0.1831, rh: 0.0945 }),
  sunIconPos: Object.freeze({ rx: 0.0282, ry: 0 }),
  angleIconPos: Object.freeze({ rx: 0, ry: 0.1673 }),
  /* 官方包里 `chart_sunset_icon` **没有** _pos 键 ⇒ 与日出共用这一个位置。 */
  sunriseIconPos: Object.freeze({ rx: 0.1831, ry: 0.9055 }),
  colors: Object.freeze({ upper: "#FF0000", lower: "#FFFFFF" }),
  curvesWidth: 3,
});

export const SUN_PAGE_WARNING = "太阳页几何按官方恢复包比例映射到图层框（真机翻页/观感未确认）；图标是本机素材。";

/* FX-1352：图标/图层框/三态判据与气压·潮汐页共用同一份实现（ChartPageShared）。 */
const isObj = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const clampInt = (value, min, max) => Math.max(min, Math.min(max, Math.round(Number(value) || 0)));

/** 单张图标：`{dataUrl,width,height}`；不是 PNG / 尺寸非法 ⇒ null（不猜、不占位）。 */
export const normalizeSunPageIcon = normalizePageIcon;

/** `style.sunPage.icons` → 只保留合法角色；返回 `{icons, missing}`。 */
export function sunPageIcons(style) {
  const raw = isObj(style?.sunPage?.icons) ? style.sunPage.icons : {};
  const icons = {};
  const missing = [];
  for (const def of SUN_PAGE_ICONS) {
    const icon = normalizePageIcon(raw[def.role]);
    if (icon) icons[def.role] = icon;
    else missing.push(def.role);
  }
  return { icons, missing };
}

/** 图层框：与气压/潮汐页同一判据。 */
export const sunPageBox = pageBox;

/**
 * 母版坐标下的太阳页布局（= 图层框 + 恢复包比例）。
 * @returns {{box:object, chart:object, angle:object, hour:object, minute:object,
 *            sunIcon:{x:number,y:number}, angleIcon:{x:number,y:number}, sunriseIcon:{x:number,y:number}}}
 */
export function sunPageLayout(box) {
  const b = box || { x: 0, y: 0, w: SUN_PAGE_REFERENCE.bounds.w, h: SUN_PAGE_REFERENCE.bounds.h };
  const rectOf = (ratio) => ({
    x: b.x + b.w * ratio.rx,
    y: b.y + b.h * ratio.ry,
    w: b.w * ratio.rw,
    h: b.h * ratio.rh,
  });
  const pointOf = (ratio) => ({ x: b.x + b.w * ratio.rx, y: b.y + b.h * ratio.ry });
  return {
    box: { ...b },
    chart: rectOf(SUN_PAGE_REFERENCE.chartRect),
    angle: rectOf(SUN_PAGE_REFERENCE.angleRect),
    hour: rectOf(SUN_PAGE_REFERENCE.hourRect),
    minute: rectOf(SUN_PAGE_REFERENCE.minuteRect),
    sunIcon: pointOf(SUN_PAGE_REFERENCE.sunIconPos),
    angleIcon: pointOf(SUN_PAGE_REFERENCE.angleIconPos),
    sunriseIcon: pointOf(SUN_PAGE_REFERENCE.sunriseIconPos),
  };
}

/** 设计驱动是否可用：4 张图标 + 合法图层框。 */
export function sunPageReadiness(component) {
  const { icons, missing } = sunPageIcons(component?.style);
  const box = sunPageBox(component);
  const reason = !box ? "图表页图层框不合法" : missing.length ? SUN_PAGE_ICON_MISSING : "";
  return { ready: Boolean(box) && missing.length === 0, icons, missing, box, reason };
}

/** 源模板直通是否可用（FX-1337；服务端编译计划里才有 chartSunReady/chartKeys）。 */
export function templateSunPageAvailable(templateFonts) {
  return Boolean(templateFonts?.chartSunReady && templateFonts?.chartKeys);
}

/**
 * 太阳页当前状态：`design`（本机设计驱动）/ `template`（源模板直通）/ `blocked`。
 * 两条路**互不覆盖**：设计驱动优先，它不完整时才看源模板。
 */
export function sunPageState(component, templateFonts = null) {
  const readiness = sunPageReadiness(component);
  return {
    ...pageState({
      ready: readiness.ready,
      templateReady: templateSunPageAvailable(templateFonts),
      missingReason: readiness.reason || SUN_PAGE_ICON_MISSING,
      templateReason: "跟随源模板（实验）：几何/图标来自源模板",
    }),
    readiness,
  };
}

/** 真实 config 值的写法：`studio\<folder>\00.png`（与 FX-1343 配置图标同一通道）。 */
export function sunPageRelativePath(role) {
  return pageIconRelativePath("sunpage", role);
}

/* 坐标/颜色写法与气压·潮汐页共用（ChartPageShared）。 */
const rectText = pixelRect;
const posText = pixelPoint;
const colorText = colorValue;

/**
 * 设计驱动的编译计划。
 * @param {{component:object, screen?:number, fontDir?:string}} input
 * @returns {{ok:boolean, reason?:string, entries:Array<[string,string]>, icons:Array<object>, warnings:string[]}}
 */
export function sunPageConfigPlan({ component, screen = 800, fontDir = "" } = {}) {
  const readiness = sunPageReadiness(component);
  if (!readiness.ready) {
    return { ok: false, reason: readiness.reason || SUN_PAGE_ICON_MISSING, entries: [], icons: [], warnings: [] };
  }
  const layout = sunPageLayout(readiness.box);
  const k = Number(screen) > 0 ? Number(screen) / 800 : 1;
  const entries = [];
  const icons = [];
  for (const def of SUN_PAGE_ICONS) {
    const icon = readiness.icons[def.role];
    if (!icon) continue;
    const relativePath = sunPageRelativePath(def.role);
    const value = relativePath.replace(/\//g, "\\");
    entries.push([def.key, value]);
    icons.push({
      role: def.role,
      key: def.key,
      relativePath,
      value,
      dataUrl: icon.dataUrl,
      width: Math.max(1, Math.round(icon.width * k)),
      height: Math.max(1, Math.round(icon.height * k)),
    });
    if (def.posKey) {
      const point = def.role === "sun" ? layout.sunIcon
        : def.role === "angle" ? layout.angleIcon
          : layout.sunriseIcon;
      entries.push([def.posKey, posText(point, screen)]);
    }
  }
  entries.push(["chart_rect", rectText(readiness.box, screen, "hcenter|vcenter")]);
  entries.push(["chart_sun_angle_rect", rectText(layout.angle, screen, "left|top")]);
  entries.push(["chart_sunrise_hour_rect", rectText(layout.hour, screen, "left|top")]);
  entries.push(["chart_sunrise_minute_rect", rectText(layout.minute, screen, "left|top")]);
  if (fontDir) {
    entries.push(["chart_sunrise_font", fontDir]);
    entries.push(["chart_sun_angle_font", fontDir]);
  }
  const curves = isObj(component?.style?.sunPage?.colors) ? component.style.sunPage.colors : {};
  entries.push(["chart_curves_upper_color", colorText(curves.upper, SUN_PAGE_REFERENCE.colors.upper)]);
  entries.push(["chart_curves_lower_color", colorText(curves.lower, SUN_PAGE_REFERENCE.colors.lower)]);
  const width = clampInt(component?.style?.sunPage?.curvesWidth ?? SUN_PAGE_REFERENCE.curvesWidth, 1, 12);
  entries.push(["chart_curves_width", String(width)]);
  const warnings = [
    `${component?.id || "chart"}: 太阳页按本机设计写入 ${SUN_PAGE_ICONS.length} 个图标 + 3 个 rect；${SUN_PAGE_WARNING}`,
  ];
  if (!fontDir) warnings.push(`${component?.id || "chart"}: 太阳页缺数字字库（chart_sunrise_font），固件可能不显示日出时间。`);
  return { ok: true, entries, icons, warnings };
}

/** 包内图标文件（目标布局 + 800 布局各一份；按目标分辨率缩放）。 */
export function sunPageIconFiles(design, { screen = 800 } = {}) {
  const files = [];
  const seen = new Set();
  for (const component of Array.isArray(design?.components) ? design.components : []) {
    if (!component || component.visible === false) continue;
    if (String(component?.binding?.chartPage || "") !== "sun") continue;
    const readiness = sunPageReadiness(component);
    if (!readiness.ready) continue;
    const k = Number(screen) > 0 ? Number(screen) / 800 : 1;
    for (const def of SUN_PAGE_ICONS) {
      const icon = readiness.icons[def.role];
      if (!icon || seen.has(def.key)) continue;
      seen.add(def.key);
      files.push({
        key: def.key,
        relativePath: sunPageRelativePath(def.role),
        dataUrl: icon.dataUrl,
        width: Math.max(1, Math.round(icon.width * k)),
        height: Math.max(1, Math.round(icon.height * k)),
      });
    }
  }
  return files;
}

/**
 * 预览计划：日出 `06:12` / 日落 `19:48` / 角度 `36°` 三个样例。
 * 没有素材 ⇒ `{show:false}`（面板写明不可用，画布不画占位）。
 */
export function sunPagePreviewPlan({ component, scale = 1 } = {}) {
  const readiness = sunPageReadiness(component);
  if (!readiness.ready) return { show: false, reason: readiness.reason || SUN_PAGE_ICON_MISSING };
  const layout = sunPageLayout(readiness.box);
  const k = Number(scale) > 0 ? Number(scale) : 1;
  const box = (rect) => ({ x: rect.x * k, y: rect.y * k, w: rect.w * k, h: rect.h * k });
  return {
    show: true,
    componentId: String(component?.id || ""),
    scale: k,
    icons: SUN_PAGE_ICONS.map((def) => ({
      role: def.role,
      key: def.key,
      image: `sunpage:${String(component?.id || "")}:${def.role}`,
      point: def.role === "sun" ? layout.sunIcon
        : def.role === "angle" ? layout.angleIcon
          : layout.sunriseIcon,
      width: (readiness.icons[def.role]?.width || 0) * k,
      height: (readiness.icons[def.role]?.height || 0) * k,
      scale: k,
    })),
    hour: box(layout.hour),
    minute: box(layout.minute),
    angle: box(layout.angle),
    chart: box(layout.chart),
    samples: { sunriseHour: "06", sunriseMinute: "12", sunsetHour: "19", sunsetMinute: "48", angle: "36" },
  };
}
