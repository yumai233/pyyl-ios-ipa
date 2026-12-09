/* ============================================================
   studio/fonts — 字体体系（P25，我们自己的实现）
   ------------------------------------------------------------
   四类来源 + 快照：
     · template  模板自带的 PNG 字模（`<layout>/<folder>/00.png…`）
     · local     用户本机字体（CSS 名，由前端加载）
     · official  官方 PNG 字库（按用途：hours/minutes/battery/…）
     · google    Google Fonts（前端 FontFace；离线用快照）
     · snapshot  字体快照（跨机一致：字形图集 + 度量）
   规则：
     · **预览与发布读同一份**：`glyphSourceFor()` 不看 `forPreview`，两边拿到同一个描述；
     · **缺字体必须明确报错**（FONT_MISSING），不许静默换成别的字体。
   ============================================================ */

export const FONT_SOURCES = Object.freeze(["template", "local", "official", "google", "snapshot"]);

/** 官方字库的用途（与官方素材索引的分类一致）。 */
export const OFFICIAL_FONT_ROLES = Object.freeze([
  "hours", "minutes", "seconds", "battery", "complication", "weekday", "month", "day", "temperature",
]);

const OFFICIAL_ROLE_KEYS = Object.freeze({
  hours: /^time_hour_(high|low)_font$/,
  minutes: /^time_minute_(high|low)_font$/,
  seconds: /^time_second_(high|low)_font$/,
  battery: /^battery_level_font$/,
  complication: /^control_\w+_font$/,
  weekday: /^[a-z_]+_date_week_font$/,
  month: /^[a-z_]+_date_month_font$/,
  day: /^[a-z_]+_date_day_font$/,
  temperature: /^weather_temp_font$/,
});

/** 某个 config 键属于哪种官方字库用途（认不出返回 null）。 */
export function officialFontRoleForKey(key) {
  for (const [role, pattern] of Object.entries(OFFICIAL_ROLE_KEYS)) if (pattern.test(String(key || ""))) return role;
  return null;
}

export class FontMissingError extends Error {
  constructor(detail) {
    super(`FONT_MISSING: ${detail}`);
    this.name = "FontMissingError";
    this.code = "FONT_MISSING";
  }
}

/** 快照校验（字段来自 C-LINK 的 CorosWatchfaceFontSnapshot）。 */
export function validateFontSnapshot(snapshot) {
  const errors = [];
  const s = snapshot || {};
  if (!s.family) errors.push("family 缺失");
  if (!Number.isFinite(Number(s.size)) || Number(s.size) <= 0) errors.push("size 非法");
  if (typeof s.dataUrl !== "string" || !s.dataUrl.startsWith("data:image/png;base64,")) errors.push("dataUrl 必须是 PNG data URL");
  if (!s.glyphs || typeof s.glyphs !== "object") errors.push("glyphs 缺失");
  else {
    for (const [ch, glyph] of Object.entries(s.glyphs)) {
      for (const field of ["advance", "left", "right", "ascent", "descent", "x", "y", "width", "height"]) {
        if (!Number.isFinite(Number(glyph?.[field]))) { errors.push(`glyphs["${ch}"].${field} 非法`); break; }
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

/** 精确匹配快照（family+weight+style）。找不到就抛 FONT_MISSING，不静默替换。 */
export function snapshotFor(snapshots, wanted) {
  const want = { weight: 400, style: "normal", ...(wanted || {}) };
  const hit = (snapshots || []).find((s) => s.family === want.family
    && Number(s.weight ?? 400) === Number(want.weight)
    && String(s.style ?? "normal") === String(want.style ?? "normal"));
  if (!hit) throw new FontMissingError(`没有 ${want.family} ${want.weight} ${want.style} 的快照`);
  return hit;
}

/** 模板里的字模目录（同目录下 ≥2 个 `NN.png`）。 */
export function templateFontFolders(entries, layout) {
  const prefix = layout ? `${layout}/` : "";
  const map = new Map();
  for (const entry of entries || []) {
    const name = String(entry.name || "");
    if (!name.startsWith(prefix)) continue;
    const m = name.match(/^(.+)\/(\d{2})\.png$/);
    if (!m) continue;
    if (!map.has(m[1])) map.set(m[1], []);
    map.get(m[1]).push(m[2]);
  }
  return [...map.entries()]
    .filter(([, frames]) => frames.length >= 2)
    .map(([dir, frames]) => ({ dir, frames: frames.sort() }))
    .sort((a, b) => a.dir.localeCompare(b.dir));
}

/**
 * 统一描述「这次画字用哪份字形」。
 * `forPreview` 只是调用方的上下文，**不参与选择** —— 预览与发布必须同源。
 */
export function glyphSourceFor(descriptor, { forPreview = false } = {}) {
  void forPreview;
  const d = descriptor || {};
  if (!FONT_SOURCES.includes(d.source)) throw new FontMissingError(`未知字体来源 ${d.source}`);
  if (d.source === "snapshot") {
    if (!validateFontSnapshot(d.snapshot).ok) throw new FontMissingError("快照不完整");
    return { kind: "snapshot", family: d.snapshot.family, snapshot: d.snapshot };
  }
  if (d.source === "template") {
    if (!d.folder) throw new FontMissingError("模板字模缺少目录");
    return { kind: "template", folder: d.folder };
  }
  if (d.source === "official") {
    if (!OFFICIAL_FONT_ROLES.includes(d.role)) throw new FontMissingError(`官方字库用途未知 ${d.role}`);
    return { kind: "official", role: d.role };
  }
  if (d.source === "google") {
    if (!d.family) throw new FontMissingError("Google 字体缺少 family");
    return { kind: "google", family: d.family, weight: Number(d.weight || 400) };
  }
  if (!d.family) throw new FontMissingError("本机字体缺少 family");
  return { kind: "local", family: d.family };
}
