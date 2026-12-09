/* ============================================================
   FX-1229：老草稿的两个“表上口径”迁移
   ------------------------------------------------------------
   A. AOD 迁移：
      新草稿默认 `modeOverrides.aod.onlySelected = true`，息屏只画时间/日期；
      老草稿没有这个字段，息屏仍是“全部层 + 0.55 压暗”。
      这里给出**纯函数**的迁移结果，界面先展示差异、确认后一次 run 写入，
      可撤销、幂等、不静默改。

   B. rotation 清理：
      固件组件（time/number/heartRate/date/battery/progress）在表上没有整块旋转；
      老设计可能还带着 rotation。这里只报告“需要清理”的层，不主动改；
      界面给「清除旧旋转」按钮（text/image/shape 不动）。
   ============================================================ */

import { supportsRotation } from "./DesignComponents.mjs";
import { toEditorCoords, AUTHORING_TO_EDITOR } from "./EditorMaster.mjs";
/* FX-1361：同一组时间键只能有一个写入者；老草稿可能已经放了两个，这里报出来并给一键修复。 */
import { duplicateTimeLayerIds } from "./EditorClock.mjs";

const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const componentsOf = (design) => (Array.isArray(design?.components) ? design.components : []);

const MASTER_466 = 466;
/** 一个组件在 466 母版里“最远伸到哪”（x+w / y+h 取大者）。 */
function farExtentOf(component) {
  const box = component?.box;
  if (!isObj(box)) return 0;
  const x = Number(box.x) || 0;
  const y = Number(box.y) || 0;
  const w = Number(box.w) || 0;
  const h = Number(box.h) || 0;
  return Math.max(x + w, y + h);
}

/**
 * FX-1290：老草稿可能存的是 **800 authoring 坐标**（模板建立时漏了换算的旧版本）。
 * 这种稿在 466 画布上会“数字巨大、全叠在一起、被裁掉”——正是站长 2026-11-14 报的现象。
 *
 * 判据（两条同时成立才修，避免把“用户故意拖出画布”的稿改坏）：
 *   ① **每一个**组件的远边界都 > 480（466 画布外还有富余）；
 *   ② 至少一个组件的远边界 > 560（明显是 800 空间）。
 * 空白/无组件不触发。
 */
export function looksAuthoring800(design) {
  const list = componentsOf(design);
  if (!list.length) return false;
  const extents = list.map(farExtentOf);
  return extents.every((value) => value > 480) && extents.some((value) => value > 560);
}

/**
 * 把 800 空间的旧草稿修回 466（纯函数，幂等）。
 * 返回 `{ design, migrated }`；不需要修时**原样返回同一对象**。
 */
export function repairLegacyAuthoringSpace(design) {
  if (!looksAuthoring800(design)) return { design, migrated: false };
  return { design: toEditorCoords(design), migrated: true };
}

/* ---------------- FX-1292：首页批量体检（进入编辑器之前就把旧稿一次修完） ---------------- */

/** 两个盒子在 466 里的重叠面积占较小者面积的比例（0 = 不叠）。 */
export function boxOverlapRatio(a, b) {
  if (!isObj(a) || !isObj(b)) return 0;
  const ax1 = Number(a.x) || 0, ay1 = Number(a.y) || 0;
  const ax2 = ax1 + (Number(a.w) || 0), ay2 = ay1 + (Number(a.h) || 0);
  const bx1 = Number(b.x) || 0, by1 = Number(b.y) || 0;
  const bx2 = bx1 + (Number(b.w) || 0), by2 = by1 + (Number(b.h) || 0);
  const w = Math.max(0, Math.min(ax2, bx2) - Math.max(ax1, bx1));
  const h = Math.max(0, Math.min(ay2, by2) - Math.max(ay1, by1));
  const inter = w * h;
  const areaA = Math.max(0, ax2 - ax1) * Math.max(0, ay2 - ay1);
  const areaB = Math.max(0, bx2 - bx1) * Math.max(0, by2 - by1);
  const smaller = Math.min(areaA, areaB);
  return smaller > 0 ? Math.min(1, inter / smaller) : 0;
}

/**
 * 修完之后**用同一套口径自检**（纯函数）：给出问题清单，空数组 = 合格。
 * 判据（都按 466 母版）：
 *   ① 盒子远边界不许超出画布（留 2px 抗锯齿余量）—— `OUT_OF_BOARD`
 *   ② 字号必须在 (0, 466] 内 —— `FONT_OUT_OF_RANGE`
 *   ③ 时间与日期不许叠在一起（重叠 > 15% 才算，边缘相切不算）—— `TIME_DATE_OVERLAP`
 *   ④ AOD 覆盖里若写了 box，也必须落在画布内 —— `AOD_OUT_OF_BOARD`
 * 「亮屏对、息屏偏」正是需求 2 说的「AOD 覆盖仍对齐」。
 */
export function legacyRepairIssues(design) {
  const issues = [];
  const slack = 2;
  for (const component of componentsOf(design)) {
    const id = typeof component?.id === "string" ? component.id : "(no-id)";
    if (farExtentOf(component) > MASTER_466 + slack) issues.push({ code: "OUT_OF_BOARD", id, extent: farExtentOf(component) });
    const font = Number(component?.style?.fontSize);
    if (Number.isFinite(font) && (font <= 0 || font > MASTER_466)) issues.push({ code: "FONT_OUT_OF_RANGE", id, fontSize: font });
    /* 字号大过盒子 1.5 倍 ⇒ 一定画到盒子外面去（模板实测：466 里 time 99 / 盒高 105 是安全的）。
       只是启发式：修完只写 console，不拦人（用户的稿可能故意让字溢出成装饰）。 */
    const box = component?.box;
    if (Number.isFinite(font) && isObj(box)) {
      const room = Math.max(Number(box.w) || 0, Number(box.h) || 0);
      if (room > 0 && font > room * 1.5) issues.push({ code: "FONT_LARGER_THAN_BOX", id, fontSize: font, room });
    }
  }
  const time = componentsOf(design).find((c) => c?.type === "time");
  const date = componentsOf(design).find((c) => c?.type === "date");
  if (time && date) {
    const ratio = boxOverlapRatio(time.box, date.box);
    if (ratio > 0.15) issues.push({ code: "TIME_DATE_OVERLAP", ratio: Math.round(ratio * 100) / 100 });
  }
  const overrides = design?.modeOverrides?.aod?.components;
  for (const item of (Array.isArray(overrides) ? overrides : [])) {
    const id = typeof item?.id === "string" ? item.id : "(no-id)";
    if (farExtentOf(item) > MASTER_466 + slack) issues.push({ code: "AOD_OUT_OF_BOARD", id, extent: farExtentOf(item) });
  }
  return issues;
}

/**
 * FX-1305：旧的 800 稿**不止「整份都是 800」这一种**。
 * 站长真机上报的现象（「各种数字叠在一起、特别大」）来自**混合稿**：
 * 模板是 800 的，但其中某个元素被当前编辑器在 466 里改过/加过 ——
 * `looksAuthoring800` 要求**每个**组件都 > 480，于是这种稿判不出来、原样画在 466 上：
 * 一个字号 149 的时间层 + 一个 y=541 的电量层，就成了「巨大的数字叠在一起、跑到圆外」。
 *
 * 这里逐组件判断**该缩哪一部分**（纯函数，不改入参）：
 *   · 盒子远边界 > 466 + 余量 ⇒ 盒子 + 字距/描边/阴影一起缩（整块都是 800 口径）；
 *   · 盒子在画布内，但字号 > 130 且 > 盒高 × 1.25 ⇒ **只有字号**是 800 口径（FX-1191 那类漏缩放）。
 */
const SPACE_SLACK = 14;
const SPACE_STYLE_KEYS = ["fontSize", "letterSpacing", "strokeWidth", "shadowBlur", "glow"];

export function editorSpaceScan(design) {
  const list = componentsOf(design);
  const scaled = [];
  const fonts = [];
  if (!list.length) return { pure800: false, scaled, fonts, needs: false };
  for (const component of list) {
    const id = String(component?.id || "");
    const far = farExtentOf(component);
    const fs = Number(component?.style?.fontSize);
    const boxH = Number(component?.box?.h) || 0;
    if (far > MASTER_466 + SPACE_SLACK) scaled.push(id);
    else if (Number.isFinite(fs) && fs > 130 && fs > Math.max(1, boxH) * 1.25) fonts.push(id);
  }
  return { pure800: looksAuthoring800(design), scaled, fonts, needs: scaled.length > 0 || fonts.length > 0 };
}

/** 把**一个组件**的几何量按 466/800 缩回去；`withBox=false` 时只缩样式（字号那一类）。 */
function scaleComponentSpace(component, withBox) {
  const k = AUTHORING_TO_EDITOR;
  if (withBox && isObj(component.box)) {
    for (const key of ["x", "y", "w", "h"]) {
      const v = Number(component.box[key]);
      if (Number.isFinite(v)) component.box[key] = Math.round(v * k);
    }
  }
  if (isObj(component.style)) {
    for (const key of SPACE_STYLE_KEYS) {
      const v = Number(component.style[key]);
      if (Number.isFinite(v) && v > 0) component.style[key] = Math.round(v * k);
    }
  }
}

/**
 * 修一份旧稿（幂等）。返回 `{ design, migrated, changed, kind }`；
 * 不需要修时**原样返回同一对象**。
 */
export function repairEditorSpace(design) {
  const scan = editorSpaceScan(design);
  if (!scan.needs) return { design, migrated: false, changed: [], kind: "" };
  const out = JSON.parse(JSON.stringify(design || {}));
  const scaled = new Set(scan.scaled);
  const fonts = new Set(scan.fonts);
  /* FX-1305：只要有**一处**字号是 800 口径，这份稿的字体就都是同一套代码路径产出的 ——
     整份的字号一起缩（否则会出现"时间正常了、日期还是大一号"）。 */
  const fontSpace = scan.fonts.length > 0;
  for (const component of componentsOf(out)) {
    if (!isObj(component)) continue;
    const id = String(component.id || "");
    if (scaled.has(id)) scaleComponentSpace(component, true);
    else if (fonts.has(id) || fontSpace) scaleComponentSpace(component, false);
  }
  const kind = scan.pure800 ? "pure800" : (scan.scaled.length ? "mixed" : "font");
  return { design: out, migrated: true, changed: [...scaled, ...fonts], kind };
}

/** 这一份草稿的 design 需不需要 800→466：返回 null 表示不用。 */
export function legacyDraftNeed(draft) {
  /* FX-1305：打过「466」标记的草稿一律不再体检（这是"别再猜"的开关）。 */
  if (String(draft?.space || "") === "466") return null;
  return editorSpaceScan(draft?.design).needs ? { id: String(draft.id || ""), name: String(draft.name || "") } : null;
}

/** 草稿库里**哪些**需要换算（只读，供首页提示「有 N 份旧稿需要换算」）。 */
export function legacyAuthoringDraftIds(state) {
  const list = Array.isArray(state?.list) ? state.list : [];
  return list.map(legacyDraftNeed).filter(Boolean);
}

/**
 * 一次性把库里所有 800 旧稿修回 466（纯函数，不改入参、幂等）。
 * 返回 `{ state, repaired }`：`repaired` 是**这次真的改了**的草稿清单；
 * 没东西可修时 `state` 原样返回（引用相等），调用方可以据此跳过写盘。
 */
export function repairLegacyAuthoringDrafts(state) {
  const list = Array.isArray(state?.list) ? state.list : [];
  const repaired = [];
  const nextList = list.map((draft) => {
    const fixed = repairEditorSpace(draft?.design);
    if (!fixed.migrated) return draft;
    repaired.push({ id: String(draft.id || ""), name: String(draft.name || "") });
    return { ...draft, design: fixed.design, space: "466", updatedAt: new Date().toISOString() };
  });
  if (!repaired.length) return { state, repaired };
  return { state: { ...state, list: nextList }, repaired };
}

/** 这份设计是否还需要 AOD 迁移：没有 onlySelected（缺字段或 false）。 */
export function aodMigrationState(design) {
  const aod = design?.modeOverrides?.aod;
  const onlySelected = aod?.onlySelected === true;
  return {
    required: !onlySelected,
    hasAod: isObj(aod),
    onlySelected,
    hasBackground: Boolean(isObj(aod?.background) && (aod.background.imageId || aod.background.color)),
    overrideCount: Array.isArray(aod?.components) ? aod.components.length : 0,
  };
}

/**
 * 计算迁移后的 AOD 覆盖（不改入参）。
 * - 只保留时间/日期作为默认 AOD 层（已有覆盖的 visible/opacity 等原样保留）；
 * - 已有 AOD 背景不覆盖；没有才用纯黑；
 * - 保留其余已有覆盖（例如用户早先手动隐藏的层），只补 onlySelected。
 */
export function buildAodMigration(design) {
  const state = aodMigrationState(design);
  const aod = isObj(design?.modeOverrides?.aod) ? design.modeOverrides.aod : {};
  const existing = (Array.isArray(aod.components) ? aod.components : [])
    .filter((item) => isObj(item) && typeof item.id === "string");
  const byId = new Map(existing.map((item) => [item.id, { ...item }]));
  const keep = componentsOf(design).filter((c) => c && (c.type === "time" || c.type === "date"));
  let added = 0;
  for (const c of keep) {
    if (!c.id || byId.has(c.id)) continue;
    byId.set(c.id, { id: c.id, visible: true, opacity: 1 });
    added += 1;
  }
  const background = isObj(aod.background) && (aod.background.imageId || aod.background.color)
    ? aod.background
    : { color: "#000000" };
  const overrides = {
    ...aod,
    onlySelected: true,
    components: [...byId.values()],
    background,
  };
  const total = componentsOf(design).length;
  return {
    required: state.required,
    overrides,
    summary: {
      total,
      kept: keep.length,
      added,
      others: Math.max(0, total - keep.length),
      overrideCount: overrides.components.length,
      background: background.imageId ? "已有专属背景（保留）" : (background.color || "#000000"),
    },
  };
}

/**
 * 需要清理 rotation 的固件组件。
 * 同时检查亮屏 rotation 与 AOD 覆盖里的 rotation。
 * @returns {Array<{id:string,type:string,name:string,rotation:number,inAod:boolean}>}
 */
export function legacyRotationLayers(design) {
  const aod = isObj(design?.modeOverrides?.aod) ? design.modeOverrides.aod : null;
  const overrides = new Map(
    (Array.isArray(aod?.components) ? aod.components : [])
      .filter((item) => isObj(item) && typeof item.id === "string" && Number(item.rotation))
      .map((item) => [item.id, Number(item.rotation)]),
  );
  const out = [];
  for (const c of componentsOf(design)) {
    if (!c || supportsRotation(c.type)) continue;
    const bright = Number(c.rotation) || 0;
    const aodRot = overrides.get(String(c.id)) || 0;
    const rotation = bright || aodRot;
    if (!rotation) continue;
    out.push({
      id: String(c.id),
      type: String(c.type),
      name: String(c.name || c.type),
      rotation: Math.round(rotation),
      inAod: Boolean(aodRot),
    });
  }
  return out;
}

/* ============================================================
   FX-1308：排版"看起来坏了"的诊断与一键修复
   ------------------------------------------------------------
   站长 2026-11-14 的真机截图：「默认模板的数字完全叠在一块儿，根本没办法使用」。
   这类坏稿有三种来源（都在这里一次处理）：
     · 800 坐标 / 800 字号（见 repairEditorSpace）
     · 元素超出 466 画布（旧模板 / 手滑拖出去）
     · 两三个元素压在同一个位置（>55% 重叠）——看起来就是"数字叠在一起"
   修复只改**几何量**，一条命令 = 一条撤销；纯函数、幂等。
   ============================================================ */

const OVERLAP_BAD = 0.55;

const areaOf = (b) => Math.max(0, Number(b?.w) || 0) * Math.max(0, Number(b?.h) || 0);
function overlapRatio(a, b) {
  if (!isObj(a) || !isObj(b)) return 0;
  const x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = x * y;
  const smaller = Math.min(areaOf(a), areaOf(b));
  return smaller > 0 ? Math.min(1, inter / smaller) : 0;
}

/** 诊断：`{ space, outOfBoard, overlaps, broken }`；broken=false = 看起来正常。 */
export function layoutIssues(design) {
  const list = componentsOf(design).filter((c) => isObj(c) && c.visible !== false);
  const scan = editorSpaceScan(design);
  const outOfBoard = [];
  for (const c of list) {
    if (farExtentOf(c) > MASTER_466 + SPACE_SLACK) outOfBoard.push(String(c.id || ""));
  }
  const overlaps = [];
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      const ratio = overlapRatio(list[i].box, list[j].box);
      if (ratio > OVERLAP_BAD) overlaps.push({ a: String(list[i].id || ""), b: String(list[j].id || ""), ratio });
    }
  }
  const duplicateTime = duplicateTimeLayerIds(design);
  return { space: scan.needs, outOfBoard, overlaps, duplicateTime, broken: scan.needs || outOfBoard.length > 0 || overlaps.length > 0 || duplicateTime.length > 0 };
}

/**
 * 修复命令（可直接交给 kernel.applyCommands）：
 *   ① 800 空间 → 缩回 466（含字号）
 *   ② 越界 → 收回画布
 *   ③ 叠在一起 → 把**后一个**挪开（最小位移，仍夹在画布内）
 * 已经正常的设计返回空数组。
 */
export function repairLayoutCommands(design) {
  const fixed = repairEditorSpace(design);
  const work = JSON.parse(JSON.stringify(fixed.design || design || {}));
  const list = componentsOf(work).filter((c) => isObj(c));
  const touched = new Set();

  const clampInto = (c) => {
    const b = c.box;
    if (!isObj(b)) return false;
    const nx = Math.round(Math.max(0, Math.min(MASTER_466 - (Number(b.w) || 0), Number(b.x) || 0)));
    const ny = Math.round(Math.max(0, Math.min(MASTER_466 - (Number(b.h) || 0), Number(b.y) || 0)));
    if (nx === Number(b.x) && ny === Number(b.y)) return false;
    b.x = nx; b.y = ny;
    return true;
  };

  for (const c of list) {
    if (clampInto(c)) touched.add(String(c.id || ""));
  }

  /* 叠在一起：按层序（先出现的保持不动）把后面的挪到"不压任何前序元素"的位置。
     只往下挪（视觉上像一行行排开），挪不下再夹到画布底部；最多试 40 步。 */
  for (let j = 1; j < list.length; j += 1) {
    const b = list[j].box;
    if (!isObj(b)) continue;
    const prev = list.slice(0, j).map((c) => c.box).filter(isObj);
    const hit = () => prev.find((pb) => overlapRatio(pb, b) > OVERLAP_BAD);
    if (!hit()) continue;
    const startY = b.y;
    const startX = b.x;
    let placed = false;
    for (let step = 0; step < 40; step += 1) {
      const blocker = hit();
      if (!blocker) { placed = true; break; }
      b.y = Math.round(blocker.y + blocker.h + 8);
      if (b.y + b.h > MASTER_466) { b.y = startY; b.x = Math.round(blocker.x + blocker.w + 8); }
      b.x = Math.round(Math.max(0, Math.min(MASTER_466 - b.w, b.x)));
      b.y = Math.round(Math.max(0, Math.min(MASTER_466 - b.h, b.y)));
      if (b.x === startX && b.y === startY) break;
    }
    if (!placed) {
      b.x = Math.round(Math.max(0, Math.min(MASTER_466 - b.w, startX)));
      b.y = Math.round(Math.max(0, Math.min(MASTER_466 - b.h, startY)));
    }
    touched.add(String(list[j].id || ""));
  }

  /* 落盘命令：**按"改前 vs 改后"逐组件比对**（不是只看 touched）——
     否则 800 稿里第 0 个元素的缩放会被漏掉，应用后仍然越界。 */
  const before = componentsOf(design);
  const cmds = [];
  for (const after of list) {
    if (!isObj(after)) continue;
    const id = String(after.id || "");
    const prev = before.find((c) => String(c?.id || "") === id);
    if (!prev) continue;
    const prevBox = isObj(prev.box) ? prev.box : null;
    const nextBox = isObj(after.box) ? after.box : null;
    const boxChanged = prevBox && nextBox && ["x", "y", "w", "h"].some((k) => Math.abs((Number(prevBox[k]) || 0) - (Number(nextBox[k]) || 0)) >= 1);
    const prevFs = Number(prev.style?.fontSize) || 0;
    const nextFs = Number(after.style?.fontSize) || 0;
    const fontChanged = prevFs && nextFs && Math.abs(prevFs - nextFs) >= 1;
    if (!boxChanged && !fontChanged) continue;
    if (boxChanged) cmds.push({ op: "update_component", id, patch: { box: { ...nextBox } } });
    if (fontChanged) cmds.push({ op: "update_component", id, patch: { style: { ...(after.style || {}) } } });
  }
  /* FX-1361：重复时间层（同槽多人写）——保留数组里第一个（与编译「先写先得」同序），删掉后面的。
     与"排版修复"同一条撤销，不静默：用户在提示条上点一下才会执行。 */
  for (const id of duplicateTimeLayerIds(design)) {
    cmds.push({ op: "remove_component", id });
  }
  return cmds;
}
