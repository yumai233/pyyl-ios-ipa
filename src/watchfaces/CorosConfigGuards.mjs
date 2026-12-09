/* ============================================================
   FX-332（P0 出表正确性 · 第 1 段）— 装机 config 收口四件套
   ------------------------------------------------------------
   逐字移植自 CorosLink-0.1.51 `electron/corosWatchfaceService.ts`
   （2615-2820 行：stripBlank / finalizeBarometer / synthesizeScaledAod /
   repairStandaloneBattery），MIT License, Copyright (c) 2026 AtoZ。
   语义**不改**，只有两处必要适配，都在注释里标了「⚠ 适配」：
     · 错误对象带上 `.code`，让发布链路能给用户可判读的中文提示
       （上游抛的是纯文本 Error，我们服务端有 CorosAuthError 的 code 约定）；
     · 不依赖 Buffer / DOM —— 本文件浏览器与 Node 都能 import。
   为什么值得单独成模块：这四条直接对应"装得上但显示不对"和"根本装不上"，
   而且每条都有**固件侧的理由**（不是洁癖）：
     ① 固件把"声明过的键"当作该特性存在 —— 空值 `[control_barometer_*]=` 会让手表
        在选择器里列出气压、却渲染一个空槽 ⇒ 必须整行删掉（与 COROS_CONFIG_DELETE_VALUE 同机制）。
     ② 气压的 Static / Directional 两条解析分支混用会当场崩（上游注释：早期归档在机上崩过）
        ⇒ 只允许完整的一条。
     ③ 缺 AODconfig 的分辨率可以按另一分辨率**缩放合成**，但引用必须落到该分辨率**真的带着**的素材上，
        解析不到的键**整条丢掉**而不是留一个悬空引用（官方 800 模板的 AOD 直接复用主面素材）。
     ④ 独立电池素材目录已生成、config 里却只有 `battery_icon_pos` 没有 `battery_icon_dir`
        ⇒ 补上目录引用，否则合出来的那套电池图永远不生效。
   ============================================================ */

/* ---------------- 小工具（与 EditorPack.parseConfigLines 同语义，但零依赖） ---------------- */

const KEY_LINE = /^\s*\[([^\]]+)\]\s*=\s*(.*)$/;

/**
 * config 文本 → 首个值（后出现的重复键不覆盖，与固件"读第一个"一致）。
 * 只读，不改文本 —— 改写一律走"按行过滤/替换"，保证注释、围栏、换行风格逐字节保住。
 */
export function corosConfigKeyMap(text) {
  const values = new Map();
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const m = KEY_LINE.exec(raw);
    if (!m) continue;
    if (!values.has(m[1])) values.set(m[1], m[2]);
  }
  return values;
}

function newlineOf(text) {
  return String(text ?? "").includes("\r\n") ? "\r\n" : "\n";
}

function throwWith(code, message) {
  const err = new Error(message);
  err.code = code;
  throw err;
}

/* ---------------- ① 空值键整行删除 ---------------- */

/**
 * 删掉所有 `[键]=`（值为空）的声明行。
 * 上游原话：固件把声明过的键当作特性存在，空值不等于关闭 ——
 * 官方模板里带一组空的 `control_barometer_*`，装上后手表选择器**照样列出气压**、
 * 画面上是一个空槽。删行才是关掉（与 COROS_CONFIG_DELETE_VALUE 同一机制）。
 */
export function stripBlankCorosWatchfaceConfigKeys(text) {
  const newline = newlineOf(text);
  return String(text ?? "")
    .split(/\r?\n/)
    .filter((line) => !/^\s*\[[^\]]+\]\s*=\s*$/.test(line))
    .join(newline);
}

/* ---------------- ② 气压配置收口（唯一完整分支） ---------------- */

export const BAROMETER_DIRECTIONAL_REQUIRED_KEYS = [
  "control_barometer_icon_pos",
  "control_barometer_down_icon",
  "control_barometer_flat_icon",
  "control_barometer_up_icon",
  "control_barometer_integer_rect",
  "control_barometer_decimal_rect",
  "control_barometer_font",
  "control_barometer_font_color",
  "control_point_icon",
];
export const BAROMETER_STATIC_REQUIRED_KEYS = [
  "control_barometer_icon_pos",
  "control_barometer_icon",
  "control_barometer_rect",
  "control_barometer_font",
  "control_barometer_font_color",
  "control_point_icon",
];
export const BAROMETER_DIRECTIONAL_BRANCH_KEYS = [
  "control_barometer_down_icon",
  "control_barometer_flat_icon",
  "control_barometer_up_icon",
  "control_barometer_integer_rect",
  "control_barometer_decimal_rect",
];

/**
 * 只允许**一条完整**的气压解析分支。Static 仍是 v4 的实验路径 ——
 * 上游记录早期归档走这条直接在机上崩，所以缺键就报错而不是"发出去看看"。
 * 通过校验后，再把空的气压/`control_point_icon` 声明行删掉
 * （`control_barometer_font_color` 例外：空值也是合法声明，固件要读它）。
 */
export function finalizeCorosWatchfaceBarometerConfig(text) {
  const config = corosConfigKeyMap(text);
  const hasValue = (key) => Boolean(String(config.get(key) ?? "").trim());
  const hasDeclaration = (key) => config.has(key);
  const hasStaticBranch = hasValue("control_barometer_icon") || hasValue("control_barometer_rect");
  const hasDirectionalBranch = BAROMETER_DIRECTIONAL_BRANCH_KEYS.some(hasValue);
  if (hasStaticBranch && hasDirectionalBranch) {
    throwWith("COROS_BAROMETER_BRANCH_MIXED",
      "气压配置同时写了 Static 与 Directional 两条解析分支，只能选一种格式。");
  }

  const hasBarometer = [...config.keys()].some(
    (key) => key.startsWith("control_barometer_") && hasValue(key)
  );
  if (hasBarometer) {
    const requiredKeys = hasStaticBranch ? BAROMETER_STATIC_REQUIRED_KEYS : BAROMETER_DIRECTIONAL_REQUIRED_KEYS;
    const missing = requiredKeys.filter((key) =>
      key === "control_barometer_font_color" ? !hasDeclaration(key) : !hasValue(key)
    );
    if (!hasStaticBranch && !hasDirectionalBranch) {
      missing.push("a Static or Directional barometer branch");
    }
    const hasControlSlot = [...config.entries()].some(([key, value]) =>
      /^rect_control\d+_pos$/.test(key) && /^\{\s*-?\d+\s*,\s*-?\d+\s*\}$/.test(String(value).trim())
    );
    if (!hasControlSlot) missing.push("rect_controlN_pos");
    if (missing.length > 0) {
      throwWith("COROS_BAROMETER_INCOMPLETE",
        `${hasStaticBranch ? "Static" : "Directional"} 气压配置不完整，缺少：${missing.join(", ")}。`);
    }
  }

  const newline = newlineOf(text);
  return String(text ?? "")
    .split(/\r?\n/)
    .filter((line) => {
      const match = line.match(/^\s*\[([^\]]+)\]\s*=\s*$/);
      return !match || (
        match[1] === "control_barometer_font_color"
        || (!match[1].startsWith("control_barometer_") && match[1] !== "control_point_icon")
      );
    })
    .join(newline);
}

/* ---------------- ③ 缺 AODconfig 时按缩放合成 ---------------- */

/**
 * 给"没有 AODconfig.txt 的分辨率"用另一分辨率的 AOD 文本**缩放合成**一份。
 * `{...}` 里的坐标按 scale 缩放；WFArc 的角度与开关位**不缩**
 * （`*_progress_arc` 只有 index<4 与 index===6 是坐标 —— 上游实测，不是猜的）；
 * 字体目录与 PNG 引用要重新解析到目标分辨率**真的带着**的素材：
 * 先按字面名，再去掉 `aod_` / `a\` 前缀试一次；都解析不到就整条丢弃，
 * 绝不留下一个指向空气的引用。
 */
export function synthesizeScaledCorosAodConfig(sourceText, scale, archivePaths, targetDirectory) {
  const normalize = (value) => String(value).replace(/\\/g, "/").replace(/^\.\//, "");
  const paths = archivePaths instanceof Set ? archivePaths : new Set(archivePaths || []);
  const directory = String(targetDirectory ?? "");
  const hasFile = (relative) => paths.has(`${directory}/${normalize(relative)}`);
  const folders = new Set();
  for (const archivePath of paths) {
    const prefix = `${directory}/`;
    if (!archivePath.startsWith(prefix)) continue;
    const segments = archivePath.slice(prefix.length).split("/");
    for (let depth = 1; depth < segments.length; depth += 1) {
      folders.add(segments.slice(0, depth).join("/"));
    }
  }
  const resolveFolder = (value) => [
    value,
    value.replace(/^aod_/i, ""),
    value.replace(/^a[\\/]/i, ""),
  ].find((candidate) => candidate && folders.has(normalize(candidate)));
  const resolveFile = (value) => [
    value,
    value.replace(/(^|[\\/])aod_([^\\/]+\.png)$/i, "$1$2"),
    value.replace(/^a[\\/]/i, ""),
  ].find((candidate) => hasFile(candidate));

  const newline = newlineOf(sourceText);
  const lines = [];
  for (const line of String(sourceText ?? "").split(/\r?\n/)) {
    const match = line.match(/^(\s*)\[([^\]]+)\]\s*=(.*)$/);
    if (!match) {
      lines.push(line);
      continue;
    }
    const [, indent = "", configKey = "", rawValue = ""] = match;
    const value = String(rawValue).trim();
    if (!value) {
      lines.push(`${indent}[${configKey}]=`);
      continue;
    }
    const scaled = value.replace(/\{([^}]*)\}/g, (_group, inner) => `{${String(inner)
      .split(",")
      .map((part, index) => {
        const token = part.trim();
        const isCoordinateSlot = !/_progress_arc$/i.test(configKey) || index < 4 || index === 6;
        return /^-?\d+$/.test(token) && isCoordinateSlot
          ? String(Math.round(Number(token) * scale))
          : token;
      })
      .join(",")}}`);
    if (/\.png$/i.test(normalize(scaled))) {
      const resolved = resolveFile(scaled);
      if (resolved !== undefined) lines.push(`${indent}[${configKey}]=${resolved}`);
      continue;                                  // 解析不到 → 整条丢弃（不留悬空引用）
    }
    if (/_font$/i.test(configKey) || /_icon_dir$/i.test(configKey)) {
      const resolved = resolveFolder(scaled);
      if (resolved !== undefined) lines.push(`${indent}[${configKey}]=${resolved}`);
      continue;
    }
    lines.push(`${indent}[${configKey}]=${scaled}`);
  }
  return lines.join(newline);
}

/* ---------------- ④ 独立电池素材目录补引用 ---------------- */

export const STUDIO_BATTERY_FOLDER = "cl_battery_icon";

/**
 * 合成了独立电池素材目录（`cl_battery_icon`）但 config 只有 `battery_icon_pos`
 * 没有 `battery_icon_dir` 时，把目录引用补上 —— 否则那套电池图一张都不会被读到。
 */
export function repairStandaloneBatteryConfigOverrides(text, overrides, hasStudioBatteryFolder) {
  if (!hasStudioBatteryFolder) return overrides;
  const config = corosConfigKeyMap(text);
  const position = overrides?.battery_icon_pos ?? config.get("battery_icon_pos") ?? "";
  const folder = overrides?.battery_icon_dir ?? config.get("battery_icon_dir") ?? "";
  return String(position).trim() && !String(folder).trim()
    ? { ...overrides, battery_icon_dir: STUDIO_BATTERY_FOLDER }
    : overrides;
}
