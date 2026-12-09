/* ============================================================
   FX-1350 · 天气图标帧（日间 / 夜间 41 态）的校验与本机存储形状
   ------------------------------------------------------------
   固件侧只有两个目录键：`weather_icon_dir`（日）与 `weather_dark_icon_dir`（夜），
   各 41 帧、帧序 = 天气状态码 00–40。**不许改名、不许插占位图**。

   本模块只做纯逻辑（不碰 DOM / localStorage / canvas）：
     · 41 帧校验（多一张少一张都明确拒绝）；
     · 本机存储记录的形状与读取（`{frames,w,h,frameCount,part}`）；
     · 日/夜可用性判断（本机导入优先，其次模板；都没有 = 不可用）。

   存储仍是**同一条**天气集合通道（`fe.weatherset.<id>`），夜间只是多带 `part:"night"`；
   老记录（只有 `frames`）照旧能读，w/h 缺省 1。
   ============================================================ */

export const WEATHER_FRAME_COUNT = 41;
export const WEATHER_SET_PREFIX = "fe.weatherset.";
export const WEATHER_PARTS = Object.freeze(["day", "night"]);

const text = (value) => String(value || "").trim();
const positive = (value, fallback = 1) => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export function weatherPartOf(part) {
  return part === "night" ? "night" : "day";
}

/** 41 帧校验：`{ ok, error }`；错误里写清“要几帧 / 实际几帧”。 */
export function validateWeatherFrames(count) {
  const n = Number(count);
  const actual = Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;
  if (actual === WEATHER_FRAME_COUNT) return { ok: true, error: "" };
  return { ok: false, error: `天气图标要 ${WEATHER_FRAME_COUNT} 帧，实际 ${actual} 帧` };
}

/** 导入用的集合 id：日 `wi_import_<seed>`，夜 `wi_import_night_<seed>`（编译期只认 [A-Za-z0-9_-]）。 */
export function importedWeatherId(part, seed = Date.now()) {
  const tail = `${Number(seed) || Date.now()}`.replace(/\D/g, "").slice(-10) || "0";
  const salt = Math.random().toString(36).slice(2, 7);
  return weatherPartOf(part) === "night" ? `wi_import_night_${tail}${salt}` : `wi_import_${tail}${salt}`;
}

/**
 * 生成一条本机天气集合记录（写 localStorage 之前调用）。
 * @returns {{ok:boolean, error?:string, record?:{frames:string[],w:number,h:number,frameCount:number,part:"day"|"night"}}}
 */
export function weatherSetRecord({ frames = [], width = 1, height = 1, part = "day" } = {}) {
  const list = Array.isArray(frames) ? frames.map((item) => String(item || "")) : [];
  const check = validateWeatherFrames(list.length);
  if (!check.ok) return { ok: false, error: check.error };
  if (list.some((url) => !url.startsWith("data:image/"))) {
    return { ok: false, error: "天气图标帧必须是图片数据（PNG）" };
  }
  return {
    ok: true,
    record: {
      frames: list,
      w: positive(width, 1),
      h: positive(height, 1),
      frameCount: list.length,
      part: weatherPartOf(part),
    },
  };
}

/**
 * 读回本机存储：坏数据 / 帧数不对 / 非图片一律 `ok:false`（调用方跳过，不 throw）。
 * 老记录只有 `frames` 也能读；`w`/`h` 缺省 1。
 */
export function normalizeStoredWeatherSet(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "天气图标数据不完整" };
  }
  const list = Array.isArray(raw.frames) ? raw.frames.map((item) => String(item || "")) : [];
  const check = validateWeatherFrames(list.length);
  if (!check.ok) return { ok: false, error: check.error };
  if (list.some((url) => !url.startsWith("data:image/"))) {
    return { ok: false, error: "天气图标帧必须是图片数据（PNG）" };
  }
  return {
    ok: true,
    set: {
      frames: list,
      w: positive(raw.w, 1),
      h: positive(raw.h, 1),
      frameCount: list.length,
      part: weatherPartOf(raw.part),
    },
  };
}

/**
 * 日/夜可用性（本机导入 > 模板 > 不可用）。
 * @param {{localNight?:object|null, templateNight?:{frames?:Array}|null, localDay?:object|null, templateDay?:{frames?:Array}|null}} input
 */
export function weatherAvailability({ localDay = null, templateDay = null, localNight = null, templateNight = null } = {}) {
  const describe = (local, template) => {
    if (local && Array.isArray(local.frames) && local.frames.length) {
      return { available: true, source: "local", frames: local.frames.length, w: positive(local.w, 1), h: positive(local.h, 1) };
    }
    if (template && Array.isArray(template.frames) && template.frames.length) {
      return { available: true, source: "template", frames: template.frames.length, w: 0, h: 0 };
    }
    return { available: false, source: "none", frames: 0, w: 0, h: 0 };
  };
  return { day: describe(localDay, templateDay), night: describe(localNight, templateNight) };
}

/** UI 一句话：`本机 41 帧（24×24）` / `模板 41 帧` / `无（不可用）`。 */
export function weatherSourceLabel(state, { unavailable = "无（不可用）" } = {}) {
  const item = state || {};
  if (!item.available) return unavailable;
  if (item.source === "local") return `本机 ${item.frames} 帧（${item.w}×${item.h}）`;
  return `模板 ${item.frames} 帧`;
}
