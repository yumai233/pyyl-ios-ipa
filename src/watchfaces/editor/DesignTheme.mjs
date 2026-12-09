/* ============================================================
   DesignTheme —— Link 的 ColorTheme（设计时主题，和固件 14 行主题色是两件事）
   ------------------------------------------------------------
   唯一模型：design.theme = {
     rows: string[][],                 // 主题色表（每行一组颜色；UI 用）
     groupColors: { groupId: color },  // 每个组一色
     roleColors: { role: color },      // 颜色角色（19 个，名字照 Link 保留）
   }
   解析优先级（只有这一份真源）：
     1. 单件明确覆盖（style.colorOverride === true）→ 自己的 style.color
     2. roleColors[role]
     3. groupColors[groupId]
     4. 自己的 style.color（未设置的部件仍用自身 color）
   只改设计时颜色；固件 14 行（WatchTheme.mjs）不在此文件、也不被这里改。
   ============================================================ */
import { groupOfComponent } from "./EditorGroups.mjs";

/** Link 的颜色角色（名字照抄；没有证据的映射只保留名字，不猜语义）。 */
export const THEME_ROLES = [
  "Accent", "Background", "Face", "Clock", "Date", "Dial", "Hands",
  "Hour hand", "Minute hand", "Hours", "Minutes", "Number", "Live data",
  "Icon", "Edge", "Middle", "Bottom", "Group", "Piece",
];

export const THEME_ROLE_LABELS = {
  "Accent": "强调色",
  "Background": "背景",
  "Face": "表盘面",
  "Clock": "时钟",
  "Date": "日期",
  "Dial": "表盘刻度",
  "Hands": "指针",
  "Hour hand": "时针",
  "Minute hand": "分针",
  "Hours": "小时",
  "Minutes": "分钟",
  "Number": "数字",
  "Live data": "实时数据",
  "Icon": "图标",
  "Edge": "外圈",
  "Middle": "中圈",
  "Bottom": "底圈",
  "Group": "组",
  "Piece": "部件",
};

const HEX = /^#[0-9a-f]{6}$/i;
const HEX_SHORT = /^#[0-9a-f]{3}$/i;
const ROLE_SET = new Set(THEME_ROLES);

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** 主题色只认 #RRGGBB（#RGB 会被展开成 #RRGGBB）。 */
export function isThemeColor(value) {
  const text = String(value || "");
  return HEX.test(text) || HEX_SHORT.test(text);
}

/** 统一成大写 #RRGGBB；非法值返回空串。 */
export function themeColorHex(value) {
  const text = String(value || "");
  if (HEX.test(text)) return text.toUpperCase();
  if (HEX_SHORT.test(text)) return `#${text.slice(1).split("").map((ch) => ch + ch).join("")}`.toUpperCase();
  return "";
}

/** 只保留合法的行 / 组色 / 角色色；非法值直接丢弃（命令层会先严格校验）。 */
export function normalizeTheme(theme) {
  const src = isObject(theme) ? theme : {};
  const rows = Array.isArray(src.rows)
    ? src.rows.filter((row) => Array.isArray(row))
      .map((row) => row.filter(isThemeColor).map((color) => themeColorHex(color)).filter(Boolean))
      .filter((row) => row.length > 0)
    : [];
  const groupColors = {};
  if (isObject(src.groupColors)) {
    for (const [id, color] of Object.entries(src.groupColors)) {
      const value = themeColorHex(color);
      if (id && value) groupColors[String(id)] = value;
    }
  }
  const roleColors = {};
  if (isObject(src.roleColors)) {
    for (const [role, color] of Object.entries(src.roleColors)) {
      const value = themeColorHex(color);
      if (ROLE_SET.has(role) && value) roleColors[role] = value;
    }
  }
  return { rows, groupColors, roleColors };
}

export function themeOf(design) {
  return normalizeTheme(design?.theme);
}

/** 组件 → 颜色角色。没有证据的角色（Hour hand / Minute hand 等）不硬映射，保留名字。 */
export function roleOfComponent(component) {
  const type = String(component?.type || "");
  if (type === "analog") return "Hands";
  if (type === "time") {
    const part = String(component?.binding?.part || "hourMinute");
    if (part === "hours") return "Hours";
    if (part === "minutes") return "Minutes";
    return "Clock";
  }
  if (type === "date") return "Date";
  if (type === "number") return "Number";
  if (["heartRate", "battery", "progress", "stateIcon", "chart"].includes(type)) return "Live data";
  if (["image", "shape", "text"].includes(type)) return "Piece";
  return "";
}

/** 单个部件的有效颜色：单件覆盖 > 角色 > 组 > 自身。 */
export function resolveComponentColor(design, component) {
  const theme = themeOf(design);
  const own = themeColorHex(component?.style?.color);
  if (component?.style?.colorOverride === true && own) return own;
  const role = roleOfComponent(component);
  if (role && theme.roleColors[role]) return theme.roleColors[role];
  const group = groupOfComponent(design, component?.id);
  if (group && theme.groupColors[group.id]) return theme.groupColors[group.id];
  return own;
}

/** 背景色也走同一份主题：Background 角色优先。 */
export function resolveBackgroundColor(design, ownColor) {
  const theme = themeOf(design);
  const own = themeColorHex(ownColor);
  return theme.roleColors.Background || own;
}

/**
 * 只复制**会被主题改写**的两处（背景色 + 组件 style），不深拷贝整份设计：
 * 素材 dataURL / 精灵帧都在别的键里，逐帧深拷贝会拖慢拖动预览。
 */
function cloneForTheme(design) {
  const next = { ...design };
  if (design?.background && typeof design.background === "object") {
    next.background = { ...design.background };
  }
  if (Array.isArray(design?.components)) {
    next.components = design.components.map((component) => (
      component && typeof component === "object"
        ? { ...component, style: { ...(component.style || {}) } }
        : component
    ));
  }
  return next;
}

/**
 * 渲染 / 编译前把主题解析成**有效颜色**（只读设计主题，返回克隆；没有组色/角色色时原样返回）。
 * 这样 canvas 预览与发布编译读的是同一份主题，不会各写一套。
 */
export function applyThemeToDesign(design) {
  const theme = themeOf(design);
  if (!Object.keys(theme.roleColors).length && !Object.keys(theme.groupColors).length) return design;
  const next = cloneForTheme(design);
  if (next.background) {
    const bg = resolveBackgroundColor(next, next.background.color);
    if (bg) next.background.color = bg;
  }
  for (const component of Array.isArray(next.components) ? next.components : []) {
    if (!component || typeof component !== "object") continue;
    const color = resolveComponentColor(next, component);
    if (!color) continue;
    component.style = { ...(component.style || {}), color };
  }
  return next;
}
