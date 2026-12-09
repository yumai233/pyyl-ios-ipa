/* ============================================================
   R01 · 设计包字段默认值（唯一一份）
   ------------------------------------------------------------
   为什么单独一个模块而不是写在 R02 各组件里：R01 §2.3 明说"缺字段用 R02 的默认值"，
   而"缺字段补什么"是**格式**的一部分（R10 导出、R12 读取都要按同一份补），
   写在每个组件文件里迟早会长出第二份默认值表 —— 那是本仓库出事最多的一类。
   R02 的新增内容往 `DESIGN_TYPE_DEFAULTS` 里加键，**不许另开表**。
   ============================================================ */

/** 画布背景默认值。 */
export const DEFAULT_BACKGROUND = {
  color: "#000000",   // 表盘默认黑底（00.md §四：用户视角"从零开始"= 空白画布）
  opacity: 1,
  imageId: null,      // 资源用 id 引用，永不内联（铁律 1：不炸内存）
  zoom: 1,
  /* FX-1225：背景图在画布上的手动平移（authoring 800 母版 px，右/下为正）。
     Link 的背景照片是「铺满 + zoom」，它没有独立平移；站长要的是手机上手指直接拖动对照组件，
     所以这里补两个几何量 —— 预览、background.png、AODbg.png 都读同一份。 */
  offsetX: 0,
  offsetY: 0,
};

/* FX-1209：背景渐变 / 辉光。三个模式共用这一份结构：
   · 纯色 = enabled:false；
   · 渐变 = enabled:true, glow:false（linear/radial/mirror）；
   · 辉光 = enabled:true, glow:true（强制 radial：中心色 → 边缘色）。 */
export const DEFAULT_GRADIENT = {
  enabled: false,
  type: "linear",
  from: "#1A1A1A",
  to: "#000000",
  angle: 90,
  glow: false,
};

export function withGradientDefaults(gradient) {
  return { ...DEFAULT_GRADIENT, ...(gradient && typeof gradient === "object" ? gradient : {}) };
}

/**
 * FX-1942：文字 / 图标 / 形状共用同一套渐变合并口径。
 * 完整编辑器与简易模式都走这里，不再各自写一遍 `{ from, to, angle, ...current, ...patch }`。
 * @param {object} current 当前渐变
 * @param {object} patch 本次改动
 * @param {{from?:string,to?:string,angle?:number}} [defaults] 该对象自己的起点默认值
 */
export function withGradient(current, patch = {}, defaults = {}) {
  return {
    from: "#FFFFFF", to: "#000000", angle: 0,
    ...(defaults && typeof defaults === "object" ? defaults : {}),
    ...(current && typeof current === "object" ? current : {}),
    ...(patch && typeof patch === "object" ? patch : {}),
  };
}

/** 渐变是否开启（没有 `enabled` 字段的旧数据按开启处理；形状渐变就是“有对象即开启”）。 */
export function gradientEnabled(gradient) {
  return Boolean(gradient && typeof gradient === "object" && gradient.enabled !== false);
}

/* FX-1214：编辑器分组（只影响编辑器，不影响渲染 / 发布）。
   旧设计没有这个字段 = 空数组，行为完全不变。 */
export const DEFAULT_EDITOR_GROUPS = [];

/** 组件公共字段默认值（与 id / type / box 之外的可选字段一一对应）。 */
export const DEFAULT_COMPONENT = {
  name: "",
  rotation: 0,
  opacity: 1,
  visible: true,
  locked: false,
  z: 0,
  binding: {},
  style: {},
};

/** 文本类样式默认值（R02 定义字体族时改这里，不要改组件文件）。 */
export const DEFAULT_TEXT_STYLE = {
  fontFamily: "",     // "" = 用母版默认字体；自定义点阵字库走 fontId
  fontId: null,       // 指向 assets/fonts/<fontId>/（存在性由校验器查 entries）
  fontSize: 48,
  fontWeight: 400,
  color: "#FFFFFF",
  letterSpacing: 0,
  align: "center",
  /* FX-1190：描边/阴影/发光（母版 px；固件没有对应键，必须烘进位图）。 */
  strokeWidth: 0,
  strokeColor: "#000000",
  shadowBlur: 0,
  shadowColor: "#000000",
  shadowAlpha: 0,
  glow: 0,
  glowColor: "#FFFFFF",
  glowAlpha: 0,
};

/**
 * 各组件类型的 binding / style / box 默认值。
 * ★R01 时这里是本文件手写的一份空壳；R02 落地后**唯一来源搬到** `DesignComponentDefaults.mjs`
 * （那里每个字段都带 CorosLink-0.1.68 的 file:line 出处）。本文件只做 re-export，
 * 保持 `import { DESIGN_TYPE_DEFAULTS } from "./DesignDefaults.mjs"` 这条既有路径不变 ——
 * 否则 R01/R02 两侧各引一份，就是"一个概念两份默认值表"。
 */
export { DESIGN_TYPE_DEFAULTS } from "./DesignComponentDefaults.mjs";

/** 背景补齐（缺键补默认，不改传入对象）。 */
export function withBackgroundDefaults(background) {
  const src = background && typeof background === "object" ? background : {};
  const out = { ...DEFAULT_BACKGROUND, ...src };
  /* 只有用户/模板真的写了 gradient 才补默认值 —— 老设计不会被塞进一个新字段。 */
  if (src.gradient !== undefined) out.gradient = withGradientDefaults(src.gradient);
  return out;
}

/** 组件补齐公共字段（只补公共字段；binding/style 的补齐留给 R02，避免半补）。 */
export function withComponentDefaults(component) {
  const src = component && typeof component === "object" ? component : {};
  return { ...DEFAULT_COMPONENT, ...src };
}

/* ============================================================
   FX-1335（对应 CorosLink Studio 的 face colors / 整表换色）
   ------------------------------------------------------------
   上游 `watchfaceFaceColors.ts` 的口径：把所有**用户显式设置的颜色**收成一份调色板，
   改一个色值 = 所有用到它的地方一起换。我们这里同样只认真正写进设计稿的 #RRGGBB：
   背景、组件 style、渐变、描边/阴影/发光、形状填充；模板 PNG 自带的颜色不在内。
   ============================================================ */
const FACE_COLOR_HEX = /^#[0-9a-f]{6}$/i;
const FACE_COLOR_KEYS = new Set(["color", "fillColor", "strokeColor", "shadowColor", "glowColor", "from", "to"]);

function faceColorHex(value) {
  return typeof value === "string" && FACE_COLOR_HEX.test(value) ? value.toUpperCase() : "";
}

function walkFaceColorFields(node, visit, depth = 0) {
  if (!node || typeof node !== "object" || depth > 12) return;
  if (Array.isArray(node)) {
    for (const item of node) walkFaceColorFields(item, visit, depth + 1);
    return;
  }
  for (const [key, value] of Object.entries(node)) {
    if (FACE_COLOR_KEYS.has(key)) {
      const hex = faceColorHex(value);
      if (hex) visit(node, key, hex);
      continue;
    }
    if (value && typeof value === "object") walkFaceColorFields(value, visit, depth + 1);
  }
}

/** 这份设计稿里显式用到的颜色（按使用次数从多到少；同次数按色值排序）。 */
export function collectFaceColors(design) {
  const counts = new Map();
  walkFaceColorFields(design, (_owner, _key, hex) => {
    counts.set(hex, (counts.get(hex) || 0) + 1);
  });
  return [...counts]
    .map(([color, uses]) => ({ color, uses }))
    .sort((a, b) => b.uses - a.uses || a.color.localeCompare(b.color));
}

/** 把所有显式等于 fromColor 的地方换成 toColor；其它颜色一个字节不动。 */
export function recolorFace(design, fromColor, toColor) {
  const from = faceColorHex(fromColor);
  const to = faceColorHex(toColor);
  if (!from || !to || from === to || !design || typeof design !== "object") return design;
  const next = typeof structuredClone === "function" ? structuredClone(design) : JSON.parse(JSON.stringify(design));
  walkFaceColorFields(next, (owner, key, hex) => {
    if (hex === from) owner[key] = to;
  });
  return next;
}
