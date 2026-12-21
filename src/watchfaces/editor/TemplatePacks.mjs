/* ============================================================
   FX-1363 · 模板包（Template Packs）
   ------------------------------------------------------------
   站长 2026-11-18：「完全去除本地归档机制，我只用模板包。」
   以前编辑器里的「官方模板」是**扫这台机器上的 ZIP 归档**：名字来自文件名，
   数量随本机文件变化，界面上写的也是「本机归档」。那不是模板包。

   这里改成真正的模板包：每套包是一份**完整的 800 母版设计 + manifest**，
   随应用一起发布（不是下载、不是扫描、不是解包），列出来就能直接用。

   三条纪律：
     · **不冒充 CorosLink 的包**：CorosLink 的 SIMPLE / BOLD / PAPER CLIP 等
       私有模板包不在本仓库，也不从它的服务器拉；这里的每一套都是本项目自己画的。
     · 只用已登记的组件类型；每套 id 唯一、z 连续、manifest.stats 是真值。
     · 纯数据 + 纯函数：不碰文件系统、不碰 DOM（服务端与测试都能直接跑）。
   ============================================================ */
import { DEFAULT_DATE_LANGUAGE } from './DateLanguageDefaults.mjs';
import { starterDesign } from "./DesignStarter.mjs";
import { DESIGN_TYPE_DEFAULTS } from "./DesignComponentDefaults.mjs";

export const TEMPLATE_PACK_FORMAT = "coros-watchface-template-pack";
export const TEMPLATE_PACK_VERSION = 1;
export const TEMPLATE_PACK_PAGE_MAX = 60;

/* 固定的时间戳/种子：同一份代码每次生成的包逐字一致（测试可以比对）。 */
const PACK_STAMP = "2026-11-18T00:00:00.000Z";
const PACK_SEED = 1363;

function comp(type, id, box, binding = {}, style = {}) {
  const defaults = DESIGN_TYPE_DEFAULTS[type] || { style: {}, binding: {}, box: {} };
  /* FX-1654（站长：「模板库字体离谱诡异」）：模板包以前不带字体族 ⇒ 预览落到浏览器默认
     （安卓上常是衬线/怪字形），发布还会被当成"模板字模"退回内置点阵。
     统一用随应用发行的开源字体（Inter，离线文件）——预览与安装同一套字形。 */
  const texty = ["time", "date", "number", "text", "heartRate", "battery", "progress"].includes(type);
  const family = texty && !style.fontFamily ? { fontFamily: "Inter" } : {};
  return {
    id,
    type,
    name: {
      time: "时间", date: "日期", number: "数字", heartRate: "心率",
      battery: "电量", text: "文字", shape: "形状", progress: "进度", analog: "指针",
      stateIcon: "状态图标",
    }[type] || type,
    box: { ...(defaults.box || {}), ...box },
    binding: { ...(defaults.binding || {}), ...binding },
    style: { ...(defaults.style || {}), ...family, ...style },
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    z: 0,
  };
}

const TIME = { part: "hourMinute", hour24: true, showSeconds: false };
const DATE = { part: "monthDay", monthFormat: "digits", language: DEFAULT_DATE_LANGUAGE, showWeekday: false };

const time = (box, size, color = "#FFFFFF", extra = {}) => comp("time", "c_time_1", box, TIME,
  { fontSize: size, fontWeight: 700, color, align: "center", ...extra });
const date = (box, size, color, extra = {}) => comp("date", "c_date_2", box, DATE,
  { fontSize: size, fontWeight: 600, color, align: "center", ...extra });
/* FX-1661：模板不再放一个「日期」整块，统一拆成月份 + 几号两层（Link 的日期就是分开的）。 */
const datePart = (id, box, part, size, color, extra = {}) => comp("date", id, box, { ...DATE, part },
  { fontSize: size, fontWeight: 600, color, align: "center", ...extra });
const metric = (id, box, kind, size, color, extra = {}, binding = {}, style = {}) => comp("number", id, box,
  { metric: kind, showUnit: false, sampleValue: extra.sampleValue, ...binding },
  { fontSize: size, fontWeight: 700, color, align: "center", ...style });

/**
 * 每套包 = 一段布局函数 + 一份说明。
 * 布局里**只用**已登记的组件类型；`box` / `fontSize` 都是 800 母版单位。
 */
const PACK_DEFS = [
  {
    id: "minimal",
    name: "极简",
    hint: "时间 + 日期，留白最多",
    tags: ["极简", "深色"],
    bg: "#000000",
    build: () => [
      time({ x: 150, y: 300, w: 500, h: 180 }, 170),
      datePart("c_date_month", { x: 230, y: 500, w: 150, h: 60 }, "month", 42, "#9AA6B8"),
      datePart("c_date_day", { x: 390, y: 500, w: 150, h: 60 }, "day", 42, "#9AA6B8"),
    ],
  },
  {
    id: "training",
    name: "训练",
    hint: "时间 + 心率 / 步数 / 千卡",
    tags: ["训练", "三读数"],
    bg: "#000000",
    build: () => [
      time({ x: 150, y: 230, w: 500, h: 170 }, 160),
      comp("heartRate", "c_hr_2", { x: 90, y: 470, w: 190, h: 72 },
        { showUnit: false, showIcon: true },
        { fontSize: 46, fontWeight: 700, color: "#FF6B6B", align: "center" }),
      comp("number", "c_steps_3", { x: 305, y: 470, w: 190, h: 72 },
        { metric: "steps", showIcon: true, showUnit: false, sampleValue: 8200 },
        { fontSize: 46, fontWeight: 700, color: "#8AB4FF", align: "center" }),
      comp("number", "c_cal_4", { x: 520, y: 470, w: 190, h: 72 },
        { metric: "calories", showIcon: true, showUnit: false, sampleValue: 620 },
        { fontSize: 46, fontWeight: 700, color: "#FFD166", align: "center" }),
      comp("text", "c_lbl_hr", { x: 90, y: 552, w: 190, h: 40 }, { content: "心率" },
        { fontSize: 28, fontWeight: 600, color: "#8A93A6", align: "center" }),
      comp("text", "c_lbl_steps", { x: 305, y: 552, w: 190, h: 40 }, { content: "步数" },
        { fontSize: 28, fontWeight: 600, color: "#8A93A6", align: "center" }),
      comp("text", "c_lbl_cal", { x: 520, y: 552, w: 190, h: 40 }, { content: "千卡" },
        { fontSize: 28, fontWeight: 600, color: "#8A93A6", align: "center" }),
    ],
  },
  {
    id: "warm",
    name: "暖纸",
    hint: "浅色纸感 + 电量",
    tags: ["浅色", "纸感"],
    bg: "#F6EFE2",
    build: () => [
      time({ x: 150, y: 280, w: 500, h: 190 }, 170, "#1A1A1A"),
      date({ x: 250, y: 490, w: 300, h: 60 }, 42, "#6E675C"),
      comp("battery", "c_bat_3", { x: 290, y: 570, w: 220, h: 64 },
        { showPercent: true, percent: 62 },
        { fontSize: 40, fontWeight: 700, color: "#C9491C", align: "center" }),
    ],
  },
  {
    id: "split",
    name: "分栏",
    hint: "左边时间，右边三条数据",
    tags: ["分栏", "数据"],
    bg: "#0B0F14",
    build: () => [
      time({ x: 60, y: 180, w: 380, h: 200 }, 150, "#FFFFFF", { align: "left" }),
      date({ x: 60, y: 390, w: 380, h: 56 }, 38, "#9AA6B8", { align: "left" }),
      comp("heartRate", "c_hr_3", { x: 470, y: 220, w: 270, h: 80 },
        { showUnit: false, showIcon: true },
        { fontSize: 48, fontWeight: 700, color: "#FF6B6B", align: "right" }),
      metric("c_steps_4", { x: 470, y: 330, w: 270, h: 80 }, "steps", 48, "#8AB4FF", { sampleValue: 8200 }, { showIcon: true }, { align: "right" }),
      comp("battery", "c_bat_5", { x: 470, y: 440, w: 270, h: 72 },
        { showPercent: true, percent: 62, showIcon: true },
        { fontSize: 44, fontWeight: 700, color: "#7FD1A8", align: "right" }),
      comp("text", "c_lbl_6", { x: 60, y: 660, w: 380, h: 40 }, { content: "今天" },
        { fontSize: 28, fontWeight: 600, color: "#58657A", align: "left" }),
    ],
  },
  {
    id: "dashboard",
    name: "数据墙",
    hint: "时间居中 + 2×2 指标（都带图标）",
    tags: ["数据", "图标"],
    bg: "#05070A",
    build: () => [
      date({ x: 300, y: 80, w: 200, h: 48 }, 34, "#8A93A6"),
      time({ x: 100, y: 150, w: 600, h: 200 }, 180),
      comp("heartRate", "c_hr_3", { x: 70, y: 420, w: 310, h: 100 },
        { showUnit: false, showIcon: true },
        { fontSize: 56, fontWeight: 700, color: "#FF6B6B", align: "center" }),
      metric("c_steps_4", { x: 420, y: 420, w: 310, h: 100 }, "steps", 56, "#8AB4FF", { sampleValue: 8200 }, { showIcon: true }),
      metric("c_cal_5", { x: 70, y: 560, w: 310, h: 100 }, "calories", 56, "#FFD166", { sampleValue: 620 }, { showIcon: true }),
      metric("c_floors_6", { x: 420, y: 560, w: 310, h: 100 }, "floors", 56, "#7FD1A8", { sampleValue: 12 }, { showIcon: true }),
      comp("text", "c_lbl_7", { x: 300, y: 700, w: 200, h: 36 }, { content: "今日" },
        { fontSize: 26, fontWeight: 600, color: "#58657A", align: "center" }),
    ],
  },
  {
    id: "dawn",
    name: "晨光",
    hint: "米白晨光 + 步数",
    tags: ["浅色", "晨间"],
    bg: "#F7F2E8",
    build: () => [
      time({ x: 130, y: 240, w: 540, h: 200 }, 170, "#1F2A37"),
      date({ x: 250, y: 470, w: 300, h: 52 }, 36, "#7B6A54"),
      comp("number", "c_steps_3", { x: 290, y: 560, w: 220, h: 80 },
        { metric: "steps", showIcon: true, showUnit: false, sampleValue: 8200 },
        { fontSize: 42, fontWeight: 700, color: "#C9491C", align: "center" }),
      comp("text", "c_lbl_4", { x: 200, y: 690, w: 400, h: 40 }, { content: "今天也要动起来" },
        { fontSize: 26, fontWeight: 600, color: "#7B6A54", align: "center" }),
    ],
  },
  {
    id: "compact",
    name: "紧凑",
    hint: "时间 + 四个小指标（两列）",
    tags: ["紧凑", "数据"],
    bg: "#000814",
    build: () => [
      time({ x: 160, y: 140, w: 480, h: 170 }, 150),
      date({ x: 300, y: 330, w: 200, h: 44 }, 32, "#7C8BA1"),
      comp("heartRate", "c_hr_3", { x: 70, y: 470, w: 320, h: 80 },
        { showUnit: false, showIcon: true },
        { fontSize: 44, fontWeight: 700, color: "#FF6B6B", align: "left" }),
      metric("c_steps_4", { x: 410, y: 470, w: 320, h: 80 }, "steps", 44, "#8AB4FF", { sampleValue: 8200 }, { showIcon: true }, { align: "left" }),
      metric("c_cal_5", { x: 70, y: 590, w: 320, h: 80 }, "calories", 44, "#FFD166", { sampleValue: 620 }, { showIcon: true }, { align: "left" }),
      comp("battery", "c_bat_6", { x: 410, y: 590, w: 320, h: 80 },
        { showPercent: true, percent: 62, showIcon: true },
        { fontSize: 44, fontWeight: 700, color: "#7FD1A8", align: "left" }),
    ],
  },
  {
    id: "paper",
    name: "纸页",
    hint: "左上日期、左下时间、纸感排版",
    tags: ["浅色", "排版"],
    bg: "#F4EFE4",
    build: () => [
      date({ x: 80, y: 120, w: 300, h: 50 }, 34, "#6E675C", { align: "left" }),
      time({ x: 80, y: 220, w: 520, h: 220 }, 190, "#1A1A1A", { align: "left" }),
      comp("heartRate", "c_hr_3", { x: 80, y: 520, w: 300, h: 80 },
        { showUnit: false, showIcon: true },
        { fontSize: 46, fontWeight: 700, color: "#C9491C", align: "left" }),
      metric("c_steps_4", { x: 430, y: 520, w: 290, h: 80 }, "steps", 46, "#315C4A", { sampleValue: 8200 }, { showIcon: true }, { align: "left" }),
      comp("battery", "c_bat_5", { x: 80, y: 640, w: 240, h: 64 },
        { showPercent: true, percent: 62, showIcon: true },
        { fontSize: 38, fontWeight: 700, color: "#6E675C", align: "left" }),
    ],
  },
];

function buildPack(def) {
  const design = starterDesign({ name: def.name, seed: PACK_SEED, now: new Date(PACK_STAMP), model: "pace-4" });
  const components = def.build();
  /* 烘焙类（文字）必须排在固件类之下：背景图永远在固件读数下面（R12），
     否则预览里标签压在数字上、表上却反过来（BAKED_ABOVE_FIRMWARE）。
     它们本来就不重叠，改 z 只为让两边叠放关系一致。 */
  components.sort((a, b) => (a.type === "text" ? 0 : 1) - (b.type === "text" ? 0 : 1));
  components.forEach((item, index) => { item.z = index; });
  design.design.components = components;
  design.design.background = {
    ...(design.design.background || {}),
    color: def.bg,
    imageId: null,
  };
  design.manifest = {
    ...design.manifest,
    name: def.name,
    updatedAt: PACK_STAMP,
    stats: { componentCount: components.length, assetCount: 0 },
  };
  return {
    format: TEMPLATE_PACK_FORMAT,
    formatVersion: TEMPLATE_PACK_VERSION,
    id: def.id,
    name: def.name,
    hint: def.hint,
    tags: [...def.tags],
    /* 800 母版：客户端转 466 或用两端共用的渲染器画预览。 */
    master: { width: 800, height: 800 },
    manifest: design.manifest,
    design: design.design,
  };
}

/** 只读：随应用发布的模板包（顺序固定）。 */
export const TEMPLATE_PACKS = PACK_DEFS.map(buildPack);

const packExists = (id) => TEMPLATE_PACKS.some((pack) => pack.id === id);

/**
 * 列模板包（分页）。每一项都带完整 design —— 客户端拿它画预览、
 * 选中后直接用，省掉第二条「取一个」请求（也就没有第二个要鉴权的口）。
 * @param {{offset?:number, limit?:number, q?:string}} input
 */
export function listTemplatePacks({ offset = 0, limit = TEMPLATE_PACK_PAGE_MAX, q = "" } = {}) {
  const query = String(q || "").trim().toLowerCase();
  const matched = query
    ? TEMPLATE_PACKS.filter((pack) => [pack.id, pack.name, pack.hint, ...(pack.tags || [])]
      .join(" ").toLowerCase().includes(query))
    : TEMPLATE_PACKS;
  const start = Math.max(0, Math.floor(Number(offset) || 0));
  const size = Math.max(1, Math.min(TEMPLATE_PACK_PAGE_MAX, Math.floor(Number(limit) || TEMPLATE_PACK_PAGE_MAX)));
  const items = matched.slice(start, start + size).map((pack) => ({
    id: pack.id,
    name: pack.name,
    hint: pack.hint,
    tags: pack.tags,
    master: pack.master,
    components: pack.design.components.length,
    design: pack.design,
    manifest: pack.manifest,
  }));
  return { ok: true, total: matched.length, offset: start, limit: size, items };
}

/** 取一个模板包（id 精确匹配；找不到明确返回 code，不返回半份设计）。 */
export function readTemplatePack(id) {
  const safe = String(id || "").trim();
  if (!safe) return { ok: false, code: "TEMPLATE_PACK_ID_REQUIRED", message: "缺少模板包 id。", available: TEMPLATE_PACKS.map((p) => p.id) };
  const pack = TEMPLATE_PACKS.find((item) => item.id === safe);
  if (!pack) return { ok: false, code: "TEMPLATE_PACK_NOT_FOUND", message: `没有模板包「${safe}」。`, available: TEMPLATE_PACKS.map((p) => p.id) };
  return { ok: true, pack };
}

/** 测试 / 运维：这套 id 在不在。 */
export function hasTemplatePack(id) {
  return packExists(String(id || ""));
}
