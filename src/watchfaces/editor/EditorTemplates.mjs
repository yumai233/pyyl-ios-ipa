/* ============================================================
   EditorTemplates —— FX-1207：新建表盘的模板库
   ------------------------------------------------------------
   Link 的「从模板开始」：空白 / 极简 / 训练 / 暖纸 / 随机。
   这里给的是**完整 800 母版设计**（manifest + design），全部过 validateDesignPackage；
   壳层再 `toEditorCoords()` 转成 466 的本地草稿。

   三条纪律：
     · 只用已登记的组件类型（time / date / number / heartRate / battery），不塞图片；
     · 每套组件 id 唯一、z 连续、stats 如实；
     · 「随机」= 从非空模板里随机 + 换一套自有配色（配色由壳层传进来，避免第二份色表）。
   ============================================================ */
import { DEFAULT_DATE_LANGUAGE } from './DateLanguageDefaults.mjs';
import { starterDesign } from "./DesignStarter.mjs";
import { DESIGN_TYPE_DEFAULTS } from "./DesignComponentDefaults.mjs";

export const TEMPLATE_CHOICES = [
  /* FX-1661：空白不再算模板 —— 「从零开始」是独立入口（editorStarter），不是模板包。 */
  { id: "minimal", label: "极简", hint: "时间 + 月份 + 几号" },
  { id: "training", label: "训练", hint: "时间 + 心率 / 步数 / 卡路里" },
  { id: "warm", label: "暖纸", hint: "时间 + 日期 + 电量" },
  { id: "random", label: "随机", hint: "随机模板 + 自有配色" },
];

/** 「随机」从这些非空模板里挑；空白不参与（随机出一张空表没有意义）。 */
export const TEMPLATE_RANDOM_POOL = ["minimal", "training", "warm"];

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function component(type, id, box, binding, style) {
  const defaults = DESIGN_TYPE_DEFAULTS[type] || { style: {}, binding: {}, box: {} };
  return {
    id,
    type,
    name: { time: "时间", date: "日期", number: "数字", heartRate: "心率", battery: "电量" }[type] || type,
    box: { ...(defaults.box || {}), ...box },
    binding: { ...(defaults.binding || {}), ...binding },
    style: { ...(defaults.style || {}), ...style },
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    z: 0,
  };
}

const TIME_BINDING = { part: "hourMinute", hour24: true, showSeconds: false };
const DATE_BINDING = { part: "monthDay", monthFormat: "digits", language: DEFAULT_DATE_LANGUAGE, showWeekday: false };

function minimalComponents() {
  return [
    component("time", "c_time_1", { x: 150, y: 300, w: 500, h: 180 }, TIME_BINDING,
      { fontSize: 170, fontWeight: 700, color: "#FFFFFF", align: "center" }),
    component("date", "c_date_month", { x: 230, y: 500, w: 150, h: 60 }, { ...DATE_BINDING, part: "month" },
      { fontSize: 42, fontWeight: 600, color: "#9AA6B8", align: "center" }),
    component("date", "c_date_day", { x: 390, y: 500, w: 150, h: 60 }, { ...DATE_BINDING, part: "day" },
      { fontSize: 42, fontWeight: 600, color: "#9AA6B8", align: "center" }),
  ];
}

function trainingComponents() {
  /* FX-1292：这一行三个读数在 466 里曾经「72 bpm」的单位直接压到隔壁的「8200」上
     （单位是画在盒子**右缘之外**的：`boxPx.x + boxPx.w + 4`）。
     现在改成「数字 + 下面一行小标签」：单位不再画在盒子外，三列也各留 9px 空隙。 */
  return [
    component("time", "c_time_1", { x: 150, y: 230, w: 500, h: 170 }, TIME_BINDING,
      { fontSize: 160, fontWeight: 700, color: "#FFFFFF", align: "center" }),
    component("heartRate", "c_hr_2", { x: 100, y: 470, w: 190, h: 72 },
      { showUnit: false, showIcon: true },
      { fontSize: 46, fontWeight: 700, color: "#FF6B6B", align: "center" }),
    component("number", "c_steps_3", { x: 305, y: 470, w: 190, h: 72 },
      { metric: "steps", showIcon: true, showUnit: false, sampleValue: 8200 },
      { fontSize: 46, fontWeight: 700, color: "#8AB4FF", align: "center" }),
    component("number", "c_cal_4", { x: 510, y: 470, w: 190, h: 72 },
      { metric: "calories", showIcon: true, showUnit: false, sampleValue: 620 },
      { fontSize: 46, fontWeight: 700, color: "#FFD166", align: "center" }),
    component("text", "c_lbl_hr", { x: 100, y: 552, w: 190, h: 40 },
      { content: "心率" },
      { fontSize: 28, fontWeight: 600, color: "#8A93A6", align: "center" }),
    component("text", "c_lbl_steps", { x: 305, y: 552, w: 190, h: 40 },
      { content: "步数" },
      { fontSize: 28, fontWeight: 600, color: "#8A93A6", align: "center" }),
    component("text", "c_lbl_cal", { x: 510, y: 552, w: 190, h: 40 },
      { content: "千卡" },
      { fontSize: 28, fontWeight: 600, color: "#8A93A6", align: "center" }),
  ];
}

function warmComponents() {
  return [
    component("time", "c_time_1", { x: 150, y: 280, w: 500, h: 190 }, TIME_BINDING,
      { fontSize: 170, fontWeight: 700, color: "#1A1A1A", align: "center" }),
    component("date", "c_date_2", { x: 250, y: 490, w: 300, h: 60 }, DATE_BINDING,
      { fontSize: 42, fontWeight: 600, color: "#6E675C", align: "center" }),
    component("battery", "c_bat_3", { x: 290, y: 570, w: 220, h: 64 },
      { showPercent: true, percent: 62 },
      { fontSize: 64, fontWeight: 700, color: "#C9491C", align: "center" }),
  ];
}

function applyPalette(design, palette) {
  if (!isObject(palette) || !palette.bg || !palette.fg) return design;
  design.background = { ...(design.background || {}), color: palette.bg };
  for (const component of design.components || []) {
    component.style = { ...(component.style || {}), color: palette.fg };
  }
  return design;
}

/**
 * 生成一套模板（800 母版 + manifest）。
 * @param {"blank"|"minimal"|"training"|"warm"|"random"} id
 * @param {{name?:string, seed?:number, now?:Date, palette?:{bg:string,fg:string}}} [options]
 * @returns {{id:string, label:string, manifest:object, design:object}}
 */
export function buildTemplate(id, options = {}) {
  const choice = TEMPLATE_CHOICES.find((item) => item.id === id);
  if (!choice) return null;
  const name = String(options.name || "我的表盘").slice(0, 60);
  const seed = Number.isFinite(Number(options.seed)) ? Number(options.seed) : 1207;
  const now = options.now instanceof Date ? options.now : new Date();

  if (id === "random") {
    const pick = TEMPLATE_RANDOM_POOL[Math.abs(Math.trunc(seed)) % TEMPLATE_RANDOM_POOL.length];
    const built = buildTemplate(pick, { name, seed, now });
    if (!built) return null;
    if (isObject(options.palette)) applyPalette(built.design, options.palette);
    return { ...built, id: "random", label: choice.label, base: pick };
  }

  const pkg = starterDesign({ name, seed, now, model: "pace-4" });
  let components = [];
  if (id === "minimal") components = minimalComponents();
  else if (id === "training") components = trainingComponents();
  else if (id === "warm") components = warmComponents();

  components.forEach((item, index) => { item.z = index; });
  pkg.design.components = components;
  pkg.design.background = {
    ...(pkg.design.background || {}),
    color: id === "warm" ? "#F6EFE2" : "#000000",
    imageId: null,
  };
  pkg.manifest.stats = {
    ...(pkg.manifest.stats || {}),
    componentCount: components.length,
    assetCount: 0,
  };
  return { id, label: choice.label, manifest: pkg.manifest, design: pkg.design };
}
