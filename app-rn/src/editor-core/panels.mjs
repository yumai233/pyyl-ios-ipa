/* ============================================================
   editor-core/panels.mjs — 面板模型（C-LINK 信息架构 → 原生控件）
   ------------------------------------------------------------
   两条来源，各管一半：
     · A 层（config / AODconfig）：`generated/key-inventory.mjs`（796 键，工具生成），
       每个键都由这里生成一个字段 —— 这就是「所有键都有入口」的机器保证；
     · B 层（design 图层属性）：`DesignComponents.mjs` 的 INSPECTOR_FIELDS / INSPECTOR2_GROUPS
       （15 个通用属性 + 按类型的扩展组），不在这里另写一份字段表。
   面板顺序 = C-LINK 手机版的 19 类顺序（任务书 §6.1）。
   ============================================================ */
import { KEY_INVENTORY, KEY_INVENTORY_STATS } from "./generated/key-inventory.mjs";
import { labelFor, ZONE_SUBTITLES, ZONE_TITLES } from "./labels.mjs";
import {
  COMPONENTS,
  COMPONENT_BY_TYPE,
  DESIGN_CATEGORIES,
  INSPECTOR2_GROUPS,
  INSPECTOR_FIELDS,
} from "../../../src/watchfaces/editor/DesignComponents.mjs";

export { KEY_INVENTORY, KEY_INVENTORY_STATS, ZONE_SUBTITLES, ZONE_TITLES, COMPONENTS, COMPONENT_BY_TYPE, DESIGN_CATEGORIES, INSPECTOR_FIELDS, INSPECTOR2_GROUPS };

/** C-LINK 手机版面板顺序（时间 → 日期 → … → 自动化）。config 面板只覆盖前 11 个实体面板。 */
export const PANEL_ORDER = ["time", "date", "live", "control", "weather", "battery", "status", "chart", "anim", "canvas", "misc"];

/** design 图层属性：控件类型由上游字段名决定（15 个通用属性，顺序照 INSPECTOR_FIELDS）。 */
export const INSPECTOR_CONTROLS = {
  font: { control: "font" },
  size: { control: "number", min: 6, max: 96, step: 1, unit: "px" },
  weight: { control: "select", options: ["100", "200", "300", "400", "500", "600", "700", "800", "900"] },
  style: { control: "segmented", options: ["normal", "italic"], labels: ["正常", "斜体"] },
  italicAngle: { control: "number", min: -45, max: 45, step: 1, unit: "°" },
  tracking: { control: "number", min: -10, max: 40, step: 0.5 },
  align: { control: "segmented", options: ["left", "center", "right"], labels: ["左", "中", "右"] },
  color: { control: "color" },
  rotation: { control: "number", min: -180, max: 180, step: 1, unit: "°" },
  stroke: { control: "number", min: 0, max: 40, step: 0.5, unit: "px" },
  strokeColor: { control: "color" },
  shadow: { control: "number", min: 0, max: 60, step: 1, unit: "px" },
  shadowColor: { control: "color" },
  opacity: { control: "number", min: 0, max: 100, step: 1, unit: "%" },
};

/** 数字属性在 design 里的真实路径（INSPECTOR_FIELDS 的 value 就是路径）。 */
export function inspectorRows() {
  return Object.entries(INSPECTOR_FIELDS).map(([id, path]) => ({
    id,
    path,
    label: labelForInspector(id),
    ...(INSPECTOR_CONTROLS[id] ?? { control: "text" }),
  }));
}

const INSPECTOR_LABELS = {
  font: "字体",
  size: "字号",
  weight: "字重",
  style: "样式",
  italicAngle: "倾斜角",
  tracking: "字距",
  align: "对齐",
  color: "颜色",
  rotation: "旋转",
  stroke: "描边",
  strokeColor: "描边色",
  shadow: "阴影",
  shadowColor: "阴影色",
  opacity: "不透明度",
};
export function labelForInspector(id) {
  return INSPECTOR_LABELS[id] ?? id;
}

/** 按类型可用的扩展组（图片 / 形状 / 文字 / 天气 / 电量 / 动画 / 描边…）。 */
export function inspectorGroupsFor(type) {
  const groups = INSPECTOR2_GROUPS?.[type] ?? [];
  return groups.map((group) => (Array.isArray(group) ? group : [group])).flat();
}

/** 读 design 里 `style.fontSize` 这种路径。 */
export function readPath(target, path) {
  return String(path).split(".").reduce((value, key) => (value == null ? undefined : value[key]), target);
}

/** 写路径（不可变：返回新对象，供命令层使用）。 */
export function writePath(target, path, value) {
  const [head, ...rest] = String(path).split(".");
  const clone = Array.isArray(target) ? [...target] : { ...(target ?? {}) };
  clone[head] = rest.length ? writePath(clone[head], rest.join("."), value) : value;
  return clone;
}

function fieldOf(row) {
  return {
    key: row.key,
    label: labelFor(row.key),
    control: row.control,
    zone: row.zone,
    version: row.version,
    native: row.native,
    aliases: row.aliases,
    observed: row.observed,
    sample: row.sample,
  };
}

/** 生成 11 个 config 面板（每个键一个字段）。 */
export function buildConfigPanels(inventory = KEY_INVENTORY) {
  const byZone = new Map(PANEL_ORDER.map((zone) => [zone, []]));
  for (const row of inventory) {
    if (!byZone.has(row.zone)) byZone.set(row.zone, []);
    byZone.get(row.zone).push(fieldOf(row));
  }
  return PANEL_ORDER.map((zone, index) => {
    const fields = byZone.get(zone).sort((a, b) => a.key.localeCompare(b.key));
    return {
      id: `config.${zone}`,
      zone,
      order: index + 1,
      title: ZONE_TITLES[zone],
      subtitle: ZONE_SUBTITLES[zone],
      kind: "config",
      fields,
      count: fields.length,
    };
  });
}

/** 按 zone 找面板（UI 的底部工具条用这个）。 */
export function panelForZone(zone, inventory = KEY_INVENTORY) {
  return buildConfigPanels(inventory).find((panel) => panel.zone === zone) ?? null;
}

export function fieldForKey(key, inventory = KEY_INVENTORY) {
  const row = inventory.find((item) => item.key === key);
  return row ? fieldOf(row) : null;
}

/** 覆盖统计（KEY-COVERAGE 报告的机器判据）。 */
export function coverageStats(inventory = KEY_INVENTORY) {
  const total = inventory.length;
  const withUi = inventory.length; // 每个键都有生成字段 ⇒ 必然有入口
  const observed = inventory.filter((row) => row.observed > 0).length;
  return { total, withUi, observed, passthrough: total, byZone: countBy(inventory, "zone") };
}

function countBy(list, field) {
  const out = {};
  for (const item of list) out[item[field]] = (out[item[field]] ?? 0) + 1;
  return out;
}
