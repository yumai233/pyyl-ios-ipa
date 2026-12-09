/* ============================================================
   WeatherStyles — CLINK-G20：天气三风格（color / line / outlined）
   ------------------------------------------------------------
   证据（docs/LINK-KEY-EVIDENCE.md §8）：
     · `weather_icon_dir` / `weather_dark_icon_dir` 确证，日/夜各 41 帧；
     · color / line / outlined 是三套**素材**（键不变），每套 41 帧；
     · `plain` 语义 UNKNOWN，本轮不提供；
     · accent 重染发生在导出（41 帧统一染色），不是配置键；默认关，用户明确开才染。
   ⇒ 三风格 = 三套本机 41 帧；没有该风格素材时回退现有导入/模板帧；
      帧序保持 00–40，不改名。
   ============================================================ */

export const WEATHER_STYLE_FRAME_COUNT = 41;

export const WEATHER_STYLES = Object.freeze([
  { id: "color", label: "Color", labelZh: "彩色", frames: WEATHER_STYLE_FRAME_COUNT },
  { id: "line", label: "Line", labelZh: "线稿", frames: WEATHER_STYLE_FRAME_COUNT },
  { id: "outlined", label: "Outlined", labelZh: "描边", frames: WEATHER_STYLE_FRAME_COUNT },
]);

/** `Plain icons take the accent color.` 只存在于文案，素材目录没有 plain。 */
export const WEATHER_PLAIN_STATUS = "UNKNOWN";
export const WEATHER_PLAIN_REASON = "G02 §8 只有 color/line/outlined 三套素材；plain 对应哪一套没有证据，不提供。";

const STYLE_IDS = WEATHER_STYLES.map((style) => style.id);

export function weatherStyleDef(id) {
  return WEATHER_STYLES.find((style) => style.id === String(id || "")) || null;
}

/** 空串 = 现有导入 / 模板原样（旧稿行为不变）。 */
export function weatherStyleOf(component) {
  const id = String(component?.binding?.weatherStyle || "");
  return STYLE_IDS.includes(id) ? id : "";
}

/** 一组 41 帧必须是图片 dataURL；多一张少一张都拒绝（跟导入同口径）。 */
export function normalizeWeatherStyleFrames(frames) {
  const list = Array.isArray(frames) ? frames.map((item) => String(item || "")) : [];
  if (list.length !== WEATHER_STYLE_FRAME_COUNT) {
    return { ok: false, code: "WEATHER_STYLE_FRAME_COUNT", error: `天气图标要 ${WEATHER_STYLE_FRAME_COUNT} 帧，实际 ${list.length} 帧` };
  }
  if (list.some((url) => !url.startsWith("data:image/"))) {
    return { ok: false, code: "WEATHER_STYLE_FRAME_INVALID", error: "天气图标帧必须是图片数据（PNG）" };
  }
  return { ok: true, frames: list };
}

/** iconSet.styles[style] = { day?, night? }；没有返回 null。 */
export function weatherStylePair(iconSet, style) {
  const id = String(style || "");
  if (!STYLE_IDS.includes(id)) return null;
  const pair = iconSet?.styles && typeof iconSet.styles === "object" ? iconSet.styles[id] : null;
  return pair && typeof pair === "object" ? pair : null;
}

/**
 * 导出/预览计划：
 *   · 有该风格素材 ⇒ source "style"；
 *   · 没有 ⇒ source "fallback"（现有 day/night）；
 *   · tint 只在用户明确打开且选了风格时生效（41 帧统一染色）。
 *   · 哪一套风格接受 accent 没有逐套证据 ⇒ `accentStyle` 保持 UNKNOWN，默认不染色。
 */
export const WEATHER_ACCENT_STYLE_STATUS = "UNKNOWN";
export const WEATHER_ACCENT_STYLE_REASON = "G02 §8 只确证「重染发生在导出、41 帧统一」，没有逐套素材的 accent 证据；默认保留原色。";

export function weatherStyleExportPlan(component, iconSet) {
  const style = weatherStyleOf(component);
  const pair = style ? weatherStylePair(iconSet, style) : null;
  const tint = component?.binding?.weatherTint === true && Boolean(style);
  return {
    ok: true,
    style,
    source: pair ? "style" : "fallback",
    tint,
    plain: WEATHER_PLAIN_STATUS,
    accentStyle: WEATHER_ACCENT_STYLE_STATUS,
    day: pair?.day || null,
    night: pair?.night || null,
  };
}
