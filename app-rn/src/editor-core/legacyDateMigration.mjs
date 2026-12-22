/* ============================================================
 * FX-2721 — 旧日期写法（完整编辑器/简易编辑器共用）确定性迁移 + 原稿备份/可回退
 *
 * 依据：
 *   · CorosLink `watchfaceStudio.ts:4119` 月份格式只有 `"digits" | "labels"`；
 *     `DesignComponentDefaults.mjs:31-37` 明确日永远是数字。
 *   · 官方/Link 的日期字模判据唯一真源是 `DesignFontExport.officialKindFor`。
 *
 * 规则（全部确定性、幂等；不改非日期组件；备份只存被改过的日期组件）：
 *   1. `binding.part === 'week'` → `'weekday'`（旧短名）。
 *   2. `binding.monthFormat === 'words'` → `'labels'`（旧 UI 写错的值，渲染只认 labels）。
 *   3. 旧「12月18日」锁定「日」层：移除锁定文字「日」；同 scope 的 month 改 digits、
 *      清掉不匹配的月份官方字模，补一个 `/` 文字层；日期层解锁（不用再遇到“只能改颜色”）。
 *   4. 旧官方字模引用：按 `officialKindFor` 校验，不匹配的引用清掉；去掉旧稿里
 *      内联的 `frames`/`dataUrls`（完整编辑器帧只从 entries/sourceDir 读）。
 *   5. 首次迁移把被改动的日期组件原样放进 `design.legacyDateBackup`；
 *      `restoreLegacyProDateDesign` 可还原；再次调用不改写备份/不重复动已迁移稿。
 * ============================================================ */
import { officialKindFor } from "../../../src/watchfaces/editor/DesignFontExport.mjs";
import { createComponent } from "../../../src/watchfaces/editor/DesignComponents.mjs";

const BACKUP_VERSION = 1;

function clone(value) {
  try { return JSON.parse(JSON.stringify(value)); } catch { return value; }
}

function textContent(component) {
  if (!component || component.type !== "text") return "";
  const raw = component.binding && component.binding.content !== undefined
    ? component.binding.content
    : component.content !== undefined ? component.content : component.text;
  return String(raw == null ? "" : raw).trim();
}

function isLockedTextSuffix(component) {
  return textContent(component) === "日" && (
    component.locked === true
    || component.textLocked === true
    || component.binding?.textLocked === true
  );
}

function isDateLike(component) {
  return Boolean(component) && (component.type === "date" || component.type === "weekday");
}

function isMonthDayComponent(component) {
  if (!component || component.type !== "date") return false;
  const part = component.binding?.part;
  return part === "month" || part === "day";
}

/** 旧日期层统一解锁；只改日期/星期相关层，其它层的 locked 原样保留。 */
function normalizeDateBinding(component) {
  if (!component || component.type !== "date") return component;
  const binding = component.binding && typeof component.binding === "object" ? component.binding : {};
  const patch = {};
  if (binding.part === "week") patch.part = "weekday";
  if (binding.monthFormat === "words") patch.monthFormat = "labels";
  if (!Object.keys(patch).length) return component;
  return {...component, binding: {...binding, ...patch}};
}

function sanitizeOfficialFont(component) {
  if (!component || !component.style || typeof component.style !== "object") return component;
  const style = component.style;
  const official = style.officialFont;
  if (!official || typeof official !== "object") return component;
  const expected = officialKindFor(component);
  let nextOfficial = official;
  let changed = false;
  const hasInlineFrames = official.frames !== undefined || official.dataUrls !== undefined;
  if (hasInlineFrames) {
    nextOfficial = {...nextOfficial};
    delete nextOfficial.frames;
    delete nextOfficial.dataUrls;
    changed = true;
  }
  if (!expected || String(official.kind || "") !== expected) {
    const nextStyle = {...style};
    delete nextStyle.officialFont;
    if (expected && nextStyle.fontSource === "custom") nextStyle.fontId = null;
    return {...component, style: nextStyle};
  }
  if (!changed) return component;
  return {...component, style: {...style, officialFont: nextOfficial}};
}

function rewriteList(list, {scope}) {
  if (!Array.isArray(list)) return {list, changed: false, backup: null};
  const suffixIds = new Set(list.filter(isLockedTextSuffix).map((c) => String(c.id)));
  const hasLegacySuffix = suffixIds.size > 0;
  const addedIds = [];
  const changedDateIds = new Set();
  const touched = [];
  const out = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") { out.push(raw); continue; }
    const id = String(raw.id || "");
    if (isLockedTextSuffix(raw)) {
      touched.push(clone(raw));
      continue;
    }
    let next = raw;
    if (isDateLike(next) || isMonthDayComponent(next)) {
      const before = next;
      next = normalizeDateBinding(next);
      // 旧「12月18日」：同 scope 有锁定「日」或本层被锁的日期层一律解锁
      // （锁定的日期/「日」在完整编辑器只能改颜色，没法应用官方字模）
      if (isDateLike(next) && next.locked === true) {
        next = {...next, locked: false};
      }
      if (hasLegacySuffix && next.type === "date" && next.binding?.part === "month") {
        const binding = {...(next.binding || {}), monthFormat: "digits"};
        const style = {...(next.style || {})};
        if (String(style.officialFont?.kind || "") === "month") {
          delete style.officialFont;
          if (style.fontId === String(next.style?.officialFont?.id || "")) delete style.fontId;
        }
        next = {...next, binding, ...(Object.keys(style).length ? {style} : {})};
      }
      next = sanitizeOfficialFont(next);
      if (JSON.stringify(before) !== JSON.stringify(next)) {
        changedDateIds.add(id);
        touched.push(clone(before));
      }
    }
    out.push(next);
  }

  /* 旧稿有锁定的「日」但缺斜杠：补一个文字 `/` 层（保持月/日中间位置）。 */
  if (hasLegacySuffix) {
    const month = out.find((c) => c && c.type === "date" && c.binding?.part === "month");
    const day = out.find((c) => c && c.type === "date" && c.binding?.part === "day");
    const hasSlash = out.some((c) => c && c.type === "text" && textContent(c) === "/");
    if (month && day && !hasSlash) {
      const created = createComponent({type: "text", existing: out});
      if (created) {
        const mb = month.box || {x: 0, y: 0, w: 1, h: 1};
        const db = day.box || mb;
        const gapLeft = mb.x + mb.w;
        const gapRight = db.x > gapLeft ? db.x : gapLeft + Math.max(8, Number(mb.h) || 20) * 0.4;
        const w = Math.max(8, Math.round(Math.min(Math.max(8, gapRight - gapLeft), Math.max(8, (Number(month.style?.fontSize) || 24) * 0.4))));
        const h = Math.max(8, Math.round(Number(mb.h) || 24));
        const slash = {
          ...created,
          id: `${String(month.id || "date")}-slash`,
          name: "斜杠",
          box: {x: Math.round((gapLeft + gapRight) / 2 - w / 2), y: Math.round(mb.y + (mb.h - h) / 2), w, h},
          binding: {...(created.binding || {}), content: "/"},
          style: {
            ...(created.style || {}),
            color: month.style?.color || created.style?.color || "#FFFFFF",
            fontSize: Number(month.style?.fontSize) || created.style?.fontSize || 24,
            align: "center",
          },
        };
        out.push(slash);
        addedIds.push(String(slash.id));
      }
    }
  }

  const changed = touched.length > 0 || out.length !== list.length || out.some((item, i) => item !== list[i]);
  if (!changed) return {list, changed: false, backup: null};
  return {
    list: out,
    changed: true,
    backup: {
      scope,
      original: touched,
      hadSuffix: hasLegacySuffix,
      removedIds: [...suffixIds],
      addedIds,
      order: list.map((c) => String(c?.id ?? "")),
    },
  };
}

/**
 * 完整编辑器（EditorDesign）旧日期确定性迁移。
 * 返回原对象（没有需要迁移的内容）或新对象（附带 legacyDateBackup）。
 */
export function migrateLegacyProDateDesign(design) {
  if (!design || typeof design !== "object") return design;
  const bright = rewriteList(design.components, {scope: "bright"});
  const aodList = design.modeOverrides?.aod?.components;
  const aod = rewriteList(aodList, {scope: "aod"});
  if (!bright.changed && !aod.changed) return design;
  const existing = design.legacyDateBackup && design.legacyDateBackup.version === BACKUP_VERSION
    ? clone(design.legacyDateBackup)
    : {version: BACKUP_VERSION, bright: null, aod: null};
  const backup = {...existing};
  if (bright.changed) backup.bright = bright.backup;
  if (aod.changed) backup.aod = aod.backup;
  const next = {
    ...design,
    ...(bright.changed ? {components: bright.list} : null),
    ...(aod.changed
      ? {modeOverrides: {...(design.modeOverrides || {}), aod: {...(design.modeOverrides?.aod || {}), components: aod.list}}}
      : null),
    legacyDateBackup: backup,
  };
  return next;
}

/** 还原迁移前的日期组件（保留其它新编辑；没有备份时原样返回）。 */
export function restoreLegacyProDateDesign(design) {
  if (!design || typeof design !== "object") return design;
  const backup = design.legacyDateBackup;
  if (!backup || backup.version !== BACKUP_VERSION) return design;
  const restoreList = (list, info) => {
    if (!Array.isArray(list) || !info) return list;
    const added = new Set(Array.isArray(info.addedIds) ? info.addedIds : []);
    const originals = Array.isArray(info.original) ? info.original : [];
    const originalById = new Map(originals.map((c) => [String(c?.id || ""), clone(c)]));
    const currentById = new Map(list.map((c) => [String(c?.id || ""), c]));
    const out = [];
    const used = new Set();
    const order = Array.isArray(info.order) ? info.order : [];
    for (const rawId of order) {
      const id = String(rawId || "");
      if (!id || used.has(id) || added.has(id)) continue;
      if (originalById.has(id)) { out.push(originalById.get(id)); used.add(id); }
      else if (currentById.has(id)) { out.push(currentById.get(id)); used.add(id); }
    }
    /* 迁移后新增的图层保留（迁移补的斜杠除外） */
    for (const c of list) {
      const id = String(c?.id || "");
      if (!id || used.has(id) || added.has(id)) continue;
      out.push(c); used.add(id);
    }
    /* 原稿里被迁移移除、但不在 order 里的层也补回，旧数据不丢 */
    for (const orig of originals) {
      const id = String(orig?.id || "");
      if (!id || used.has(id) || added.has(id)) continue;
      out.push(clone(orig)); used.add(id);
    }
    return out;
  };
  const next = {...design};
  if (backup.bright) next.components = restoreList(design.components, backup.bright);
  if (backup.aod) {
    next.modeOverrides = {
      ...(design.modeOverrides || {}),
      aod: {...(design.modeOverrides?.aod || {}), components: restoreList(design.modeOverrides?.aod?.components, backup.aod)},
    };
  }
  delete next.legacyDateBackup;
  return next;
}

/** 当前稿件是否需要旧日期提示（只读，不修改）。 */
export function hasLegacyProDateIssues(design) {
  if (!design || typeof design !== "object") return false;
  return migrateLegacyProDateDesign(design) !== design;
}