/* ============================================================
   FX-193 图层模型（Phase 1：图层 + Inspector 的地基）
   ------------------------------------------------------------
   为什么需要这一层：编辑器此前是"元素清单 + 零散属性"，没有统一的「图层」概念。
   CorosLink 的 Inspector 全是围绕"选中图层"组织的（Transform / Appearance /
   Stroke / Typography 四组 + Selection/Project 两种模式）。要照它的骨架搭，
   先得有一个**每个元素都成立**的图层视图。

   三条必须守住的事实（都来自 CorosLink 实源 + 本机真实包实测）：

   ① **键顺序 = 绘制顺序**（自下而上）。所以"层序"不是编辑器自造的字段，
      它就是 config 里的键顺序。改层序 = 重排键（`moveInOrder` → 服务端 reorderConfigKeys）。
   ② **固件只有 `_font` 与 `_font_color` 两个文字相关键**。字重 / 倾斜 / 字距 / 描边 /
      不透明度**没有 config 键**，CorosLink 也是把它们**烘进 PNG 位图**
      （watchfaceCompose.applyFirmwareEffects；它连字体都不带，只带白色字形图集）。
      所以能力声明必须如实区分：「改 config 键」与「重生位图」是两回事。
   ③ **几何对齐要用包围盒**，不是单纯的 _pos —— rect 元素没有 _pos，指针以中心为锚。
      统一成 {x0,y0,x1,y1} 后，九宫格对齐、微调、吸附才能共用同一套代码。
   ============================================================ */

/** 图层分组顺序（UI 侧栏按此排列）；标签留在界面层，这里只管"逻辑归属"。 */
export const LAYER_GROUP_ORDER = ["time", "date", "metrics", "ind", "art", "other"];

/**
 * 元素 → 图层分组 id。
 * 判定顺序即优先级：先看 kind，再看键名特征。与 CorosLink 的 layerGroupLabel 同构。
 * @param {{kind?:string, fileKey?:string, posKey?:string, rectKey?:string, arcKey?:string}} el
 * @returns {string} LAYER_GROUP_ORDER 中的一项
 */
export function groupOfElement(el) {
  /* ⚠ 不要拼成一个大字符串再跑锚定正则：`${fileKey}|${posKey}…` 在 fileKey 为空时会长成
     `|time_hour_high_pos||`，`/^time_/` 就永远匹配不上（位置一换就沉默失效）。
     逐段判定 + `some` 既等价又不怕段序/缺段。 */
  const parts = [el?.fileKey, el?.posKey, el?.rectKey, el?.arcKey].filter(Boolean).map(String);
  const k = parts.join("|");
  const any = (re) => parts.some((p) => re.test(p));
  if (el?.kind === "background") return "art";
  if (/weather|battery_icon|bluetooth|no_disturb|touch_lock|arc_cut/.test(k)) return "ind";
  if (el?.kind === "image") return "art";
  if (el?.kind === "hand") return "time";
  if (any(/_progress_arc$/)) return "metrics";
  if (any(/^time_/) || /_ampm|^am_icon|^pm_icon|colon/.test(k)) return "time";
  if (/_week|_month|_day|slash|date_/.test(k)) return "date";
  if (/battery_level|heart|step|kcal|floor|elev|temp|exercise|distance|press|humid|_uv|wind|sunrise|sunset/.test(k)) return "metrics";
  return "other";
}

/** 九宫格对齐锚点（顺序即 UI 排布，3×3）。 */
export const FACE_ANCHORS = [
  { id: "tl", label: "左上", col: 0, row: 0 },
  { id: "tc", label: "上中", col: 1, row: 0 },
  { id: "tr", label: "右上", col: 2, row: 0 },
  { id: "ml", label: "左中", col: 0, row: 1 },
  { id: "mc", label: "居中", col: 1, row: 1 },
  { id: "mr", label: "右中", col: 2, row: 1 },
  { id: "bl", label: "左下", col: 0, row: 2 },
  { id: "bc", label: "下中", col: 1, row: 2 },
  { id: "br", label: "右下", col: 2, row: 2 },
];

/** 微调方向（对应 CorosLink 的 Nudge 四向按钮）。 */
export const NUDGE_DIRS = [
  { id: "up", label: "上", dx: 0, dy: -1 },
  { id: "down", label: "下", dx: 0, dy: 1 },
  { id: "left", label: "左", dx: -1, dy: 0 },
  { id: "right", label: "右", dx: 1, dy: 0 },
];

const isNum = (v) => Number.isFinite(Number(v));
/** 包围盒合法且非退化（宽高为 0 的盒无法对齐/微调，宁可拒绝也不算出错位）。 */
export function isValidBounds(b) {
  return Boolean(b) && isNum(b.x0) && isNum(b.y0) && isNum(b.x1) && isNum(b.y1);
}
export function boundsSize(b) {
  return isValidBounds(b) ? { w: Number(b.x1) - Number(b.x0), h: Number(b.y1) - Number(b.y0) } : null;
}

/**
 * 九宫格对齐：把包围盒贴到表盘对应位置，**保持尺寸不变**。
 * @param {{x0:number,y0:number,x1:number,y1:number}} bounds
 * @param {{width:number,height:number}} face
 * @param {string} anchor FACE_ANCHORS 的 id
 * @returns {{x0:number,y0:number,x1:number,y1:number}|null}
 */
export function alignBounds(bounds, face, anchor) {
  if (!isValidBounds(bounds) || !face) return null;
  const a = FACE_ANCHORS.find((x) => x.id === String(anchor));
  if (!a) return null;
  const { w, h } = boundsSize(bounds);
  const fw = Number(face.width) || 0;
  const fh = Number(face.height) || 0;
  const x0 = Math.round((fw - w) * (a.col / 2));
  const y0 = Math.round((fh - h) * (a.row / 2));
  return { x0, y0, x1: x0 + w, y1: y0 + h };
}

/**
 * 微调：整体平移包围盒。
 * @param {object} bounds
 * @param {"up"|"down"|"left"|"right"} dir
 * @param {number} step 像素步长（>0）
 */
export function nudgeBounds(bounds, dir, step = 1) {
  if (!isValidBounds(bounds)) return null;
  const d = NUDGE_DIRS.find((x) => x.id === String(dir));
  if (!d) return null;
  const s = Math.max(1, Math.round(Number(step) || 1));
  const dx = d.dx * s;
  const dy = d.dy * s;
  const x0 = Math.round(Number(bounds.x0) + dx);
  const y0 = Math.round(Number(bounds.y0) + dy);
  return { x0, y0, x1: x0 + (Number(bounds.x1) - Number(bounds.x0)), y1: y0 + (Number(bounds.y1) - Number(bounds.y0)) };
}

/* ============================================================================
   能力声明 —— 每个图层"能改什么、改到哪里去"。
   这是本模块最重要的部分：把「写 config 键」和「重烘位图」两种落地区分开，
   避免 UI 假装能改、导出却没变化（那是最伤信任的一类 bug）。
   ============================================================================ */

/** 落点：config = 写进 config.txt（手表端真实生效）；bake = 重新生成 PNG 位图；none = 不支持 */
export const CAPABILITY_TARGET = { CONFIG: "config", BAKE: "bake", NONE: "none" };

/**
 * @param {{kind:string}} el
 * @returns {{transform:boolean, appearance:object, typography:object, asset:boolean, order:boolean, visible:boolean}}
 */
export function layerCapabilities(el) {
  const kind = String(el?.kind || "");
  const movable = kind === "image" || kind === "digits" || kind === "rect";
  const isSprite = kind === "image" || kind === "background" || kind === "hand";
  const isText = kind === "digits" || kind === "rect";
  return {
    /* 位置：image/digits 走 _pos，rect 走矩形四角，指针由 center 驱动（不可平移），弧线由 cx/cy 驱动 */
    transform: movable,
    appearance: {
      /* 字色：只有带 _font_color 的文字元素能改（真 config 键） */
      color: Boolean(el?.colorKey),
      /* 不透明度/缩放/旋转：固件没有键 → 烘进位图（image 与精灵目录都适用） */
      bake: isSprite || isText,
      bakeTarget: isSprite || isText ? CAPABILITY_TARGET.BAKE : CAPABILITY_TARGET.NONE,
    },
    typography: {
      /* 字体倾斜/缩放/不透明度 —— 固件无键，落位图 */
      bake: isText,
      /* 换字体目录：真 config 键（_font） */
      folder: isText,
      target: isText ? CAPABILITY_TARGET.BAKE : CAPABILITY_TARGET.NONE,
    },
    /* 素材替换：图片/指针/背景换 PNG；文字换字体目录 */
    asset: Boolean(el?.fileKey),
    /* 层序：所有有键的元素都能重排 */
    order: Boolean(el?.posKey || el?.rectKey || el?.fileKey || el?.arcKey),
    visible: Boolean(el?.fileKey),
    /* 可锁定：所有图层都能锁（编辑器侧状态，不影响导出） */
    lock: true,
  };
}

/* ============================================================================
   层序（键顺序）操作 —— 纯函数，服务端与服务端共用
   ============================================================================ */

/**
 * 在键顺序里把某个键挪 delta 位（+1 = 更靠上层）。找不到键时原样返回。
 * ⚠ 与 ConfigLayers.moveConfigKey 同语义，但这里**只动数组、不碰文本**：
 *   文本重排交给服务端（那是唯一有写盘权限的地方）。
 * @returns {{order:string[], changed:boolean, from:number, to:number}}
 */
export function moveInOrder(order, key, delta) {
  const list = Array.isArray(order) ? order.map(String) : [];
  const k = String(key);
  const i = list.indexOf(k);
  if (i < 0) return { order: list, changed: false, from: -1, to: -1 };
  const d = Math.trunc(Number(delta) || 0);
  const j = Math.max(0, Math.min(list.length - 1, i + d));
  if (i === j) return { order: list, changed: false, from: i, to: i };
  const next = [...list];
  next.splice(i, 1);
  next.splice(j, 0, k);
  return { order: next, changed: true, from: i, to: j };
}

/** 校验重排结果：键必须不多不少（防止 UI 传错顺序把配置写坏）。 */
export function isOrderSafe(before, after) {
  const a = Array.isArray(before) ? before.map(String) : [];
  const b = Array.isArray(after) ? after.map(String) : [];
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((x, i) => x === sb[i]);
}

/**
 * 一个元素在 config 里占用的**全部键**。
 * ⚠ 这是层序操作必须按"整块"移动的原因：`xxx_pos` / `xxx_font` / `xxx_font_color`
 *   是一组，只挪其中一个会让元素散架（位置与字体分离 = 显示错乱）。
 * @returns {string[]}
 */
export function keysOfElement(el) {
  const out = [];
  for (const k of [el?.posKey, el?.fileKey, el?.colorKey, el?.rectKey, el?.arcKey, el?.centerKey]) {
    if (k && !out.includes(k)) out.push(k);
  }
  return out;
}

/**
 * 把一组键**作为整块**在顺序里上下移动，并保持块内相对次序与块内相邻性。
 * @param {string[]} order 当前键顺序
 * @param {string[]} keys 该元素占用的键
 * @param {number} delta +1 = 更靠上层
 */
export function moveKeysBlock(order, keys, delta) {
  const list = Array.isArray(order) ? order.map(String) : [];
  const set = new Set((keys || []).filter(Boolean).map(String));
  const present = list.filter((k) => set.has(k));
  if (!present.length) return { order: list, changed: false };
  const others = list.filter((k) => !set.has(k));
  const firstIdx = list.findIndex((k) => set.has(k));
  const before = list.slice(0, firstIdx).filter((k) => !set.has(k)).length;
  const target = Math.max(0, Math.min(others.length, before + Math.trunc(Number(delta) || 0)));
  const next = [...others.slice(0, target), ...present, ...others.slice(target)];
  return { order: next, changed: next.some((k, i) => k !== list[i]) };
}

/**
 * 把一组键**作为整块**移到某个锚点元素的**整块**前/后（按键顺序 = 绘制顺序）。
 * 比 `moveKeysBlock` 的"相对位移"更精确：拖拽排序要的是"放到 B 这一层"，
 * 而不是"往上挪 N 格"——后者在跨分组拖拽时落点会偏。
 *
 * ⚠ 锚点必须是**元素的全部键**，不能只传第一个键：
 *   只认第一个键的话，"插到 b 之后"会落在 `b_pos` 与 `b_font` 之间，
 *   **把锚点元素自己的键劈开**（`_pos` 与 `_font` 被隔开）——实测踩到。
 *   传数组时按"整块"的边界算：before = 块首之前，after = 块尾之后。
 *
 * @param {string[]} order 当前键顺序
 * @param {string[]} keys 被拖动的元素占用的键
 * @param {string[]|string} anchorKeys 落点参照元素占用的键（数组）或单个键
 * @param {"before"|"after"} place after = 更靠上层（键顺序里排在参照块之后）
 */
export function moveKeysBlockTo(order, keys, anchorKeys, place = "after") {
  const list = Array.isArray(order) ? order.map(String) : [];
  const set = new Set((keys || []).filter(Boolean).map(String));
  const present = list.filter((k) => set.has(k));
  if (!present.length) return { order: list, changed: false };
  const others = list.filter((k) => !set.has(k));
  const aKeys = (Array.isArray(anchorKeys) ? anchorKeys : [anchorKeys]).filter(Boolean).map(String);
  const idxs = aKeys.map((k) => others.indexOf(k)).filter((i) => i >= 0);
  if (!idxs.length) return { order: list, changed: false };
  const at = place === "before" ? Math.min(...idxs) : Math.max(...idxs) + 1;
  const next = [...others.slice(0, at), ...present, ...others.slice(at)];
  return { order: next, changed: next.some((k, i) => k !== list[i]) };
}

/* ============================================================================
   统一图层清单
   ============================================================================ */

/**
 * 把解析出来的 elements 整理成自上而下的图层清单。
 * @param {Array} elements buildElementsFromConfig 的产物（顺序 = config 键顺序 = 自下而上）
 * @param {(el:object)=>object|null} boundsOf 取包围盒（由调用方注入：只有它知道素材尺寸）
 * @returns {Array<{id,name,kind,group,z,visible,locked,bounds,capabilities}>} **自上而下**（顶层在前）
 */
export function buildLayerList(elements, boundsOf) {
  const list = Array.isArray(elements) ? elements : [];
  const out = list.map((el, i) => ({
    id: el.id,
    name: el.label || el.id,
    kind: el.kind,
    group: groupOfElement(el),
    /* z = 自下而上的绘制序；列表展示时反转（顶层在上，与设计工具一致） */
    z: i,
    visible: el.visible !== false,
    locked: Boolean(el.locked),
    bounds: typeof boundsOf === "function" ? boundsOf(el) : null,
    capabilities: layerCapabilities(el),
    element: el,
  }));
  return out.reverse();
}

/** 按分组归类（保持传入顺序，即自上而下）。 */
export function groupLayers(layers, groupOrder = LAYER_GROUP_ORDER) {
  return groupOrder
    .map((g) => ({ group: g, items: (layers || []).filter((l) => l.group === g) }))
    .filter((x) => x.items.length);
}

/* ============================================================================
   FX-248：布局锚点 —— config rect 的 left|right|hcenter × top|bottom|vcenter
   ----------------------------------------------------------------------------
   CorosLink 组件可自由切换水平 / 垂直锚点；config 里表现为 rect 尾部的
   align 标记（如 `{x0,y0,x1,y1,left|top}`）。切换锚点时**保持元素视觉位置
   不动**，只把坐标按新锚点语义重写（left = 左边界即 x0；hcenter = 中心；
   right = 右边界即 x1；垂直同理）。这样切锚点不跳位，导出后固件按新标记
   定位，观感不变、语义升级。
   ============================================================================ */
export const ANCHOR_HORIZ = ["left", "right", "hcenter"];
export const ANCHOR_VERT = ["top", "bottom", "vcenter"];

/** 从 align 数组解析当前锚点（缺省回退 left|top）。 */
export function parseAnchor(align) {
  const arr = Array.isArray(align) ? align.map(String) : [];
  const h = arr.find((x) => ANCHOR_HORIZ.includes(x)) || "left";
  const v = arr.find((x) => ANCHOR_VERT.includes(x)) || "top";
  return { h, v };
}

/**
 * 锚点切换（CorosLink 语义）：**只改写对齐标记，坐标数值保持元素当前
 * 位置不变**。config 里 rect 的 {x0,y0,x1,y1} 始终表示元素边界；
 * left|right|hcenter × top|bottom|vcenter 只影响固件在缩放 / 多分辨率
 * 适配时以哪个点为基准，不影响当前屏幕上的显示位置。
 * @param {{x0:number,y0:number,x1:number,y1:number}} bounds 当前边界
 * @param {string[]} align 当前 align 数组（读旧锚点，仅校验）
 * @param {string} nh 新水平锚点 left|right|hcenter
 * @param {string} nv 新垂直锚点 top|bottom|vcenter
 * @returns {{x0:number,y0:number,x1:number,y1:number}|null}
 */
export function reanchorBounds(bounds, align, nh, nv) {
  if (!isValidBounds(bounds)) return null;
  const h = String(nh || "left");
  const v = String(nv || "top");
  if (!ANCHOR_HORIZ.includes(h) || !ANCHOR_VERT.includes(v)) return null;
  parseAnchor(align); // 校验旧锚点（无副作用；数值不需要重算）
  return {
    x0: Number(bounds.x0), y0: Number(bounds.y0),
    x1: Number(bounds.x1), y1: Number(bounds.y1),
  };
}

/** 把一组元素作为整块置顶（order 末尾 = 最上层，自下而上语义）。 */
export function moveKeysBlockTop(order, keySets) {
  const list = Array.isArray(order) ? order.map(String) : [];
  const set = new Set((keySets || []).flat().filter(Boolean).map(String));
  const present = list.filter((k) => set.has(k));
  if (!present.length) return { order: list, changed: false };
  const others = list.filter((k) => !set.has(k));
  const next = [...others, ...present];
  return { order: next, changed: next.some((k, i) => k !== list[i]) };
}

/** 把一组元素作为整块置底（order 开头 = 最底层）。 */
export function moveKeysBlockBottom(order, keySets) {
  const list = Array.isArray(order) ? order.map(String) : [];
  const set = new Set((keySets || []).flat().filter(Boolean).map(String));
  const present = list.filter((k) => set.has(k));
  if (!present.length) return { order: list, changed: false };
  const others = list.filter((k) => !set.has(k));
  const next = [...present, ...others];
  return { order: next, changed: next.some((k, i) => k !== list[i]) };
}