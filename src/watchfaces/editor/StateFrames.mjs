/* ============================================================
   FX-1354 · 真实状态帧：UV / AQI / 久坐
   ------------------------------------------------------------
   工单原写 FX-1353，但 FX-1353 已被上一单（图表柱/线）占用；按协议顺延为 FX-1354。

   证据（本机 51 个模板实测，由 `official-17b1507311f51e81 / 331f9504e66b4809 /
   3550339c22e21cdc / 8be8e052562ec543` 复核）：
     weather_uv_level_icon  = 目录，**6 帧**（等级 0–5）  + weather_uv_level_pos / weather_uv_rect / weather_uv_font
     weather_aqi_level_icon = 目录，**7 帧**（等级 0–6）  + weather_aqi_level_pos / weather_aqi_rect / weather_aqi_font
     sedentary_icon_dir     = 目录，**7 帧**             + sedentary_icon_pos
   帧序按目录里的文件名 00…（官方包就是 00/01/…），**不重排、不猜语义**；
   UV/AQI 的等级含义（哪一帧是「高」）本机没有文档证据 ⇒ 界面只标「等级 N」，不造颜色名。

   与 FX-1349（天气 set）共用同一条「模板目录 → 预览/发布」通道：帧从源模板包里取，
   预览按目录帧缓存，发布写同一个目录路径（随源模板资产一起进包）。
   ============================================================ */

export const STATE_FRAME_SETS = Object.freeze([
  {
    kind: "uv", metric: "weather_uv", label: "紫外线",
    frames: 6, framesLabel: "6 帧（等级 0–5）",
    dirKey: "weather_uv_level_icon", posKey: "weather_uv_level_pos",
    rectKey: "weather_uv_rect", fontKey: "weather_uv_font",
    icon: "uvLevel",
  },
  {
    kind: "aqi", metric: "weather_aqi", label: "空气质量",
    frames: 7, framesLabel: "7 帧（等级 0–6）",
    dirKey: "weather_aqi_level_icon", posKey: "weather_aqi_level_pos",
    rectKey: "weather_aqi_rect", fontKey: "weather_aqi_font",
    icon: "aqiLevel",
  },
  {
    kind: "sedentary", metric: "status_sedentary", label: "久坐",
    frames: 7, framesLabel: "7 帧（状态 0–6）",
    dirKey: "sedentary_icon_dir", posKey: "sedentary_icon_pos",
    rectKey: "", fontKey: "",
    icon: "sedentary",
  },
]);

export function stateFrameSetOf(kind) {
  return STATE_FRAME_SETS.find((item) => item.kind === String(kind || "")) || null;
}

export function stateFrameSetOfMetric(metric) {
  return STATE_FRAME_SETS.find((item) => item.metric === String(metric || "")) || null;
}

/** 状态数（帧数）。没有证据的 kind 返回 0。 */
export function stateFrameCount(kind) {
  return stateFrameSetOf(kind)?.frames || 0;
}

/** 样例索引 → 帧索引：夹在 0..frames-1，非法值回到 0（不猜语义）。 */
export function stateFrameIndex(kind, sample) {
  const count = stateFrameCount(kind);
  if (!count) return 0;
  const n = Math.round(Number(sample));
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(count - 1, n));
}

/** 模板目录是否可用（frames 可以是数字或数组）。 */
export function stateFramesReady(source) {
  if (Array.isArray(source)) return source.length > 1;
  if (source && Array.isArray(source.frames)) return source.frames.length > 1;
  return false;
}

/** 预览用的等级选项（只标「等级 N」——不造 UV/AQI 语义）。 */
export function stateFrameOptions(kind) {
  const set = stateFrameSetOf(kind);
  if (!set) return [];
  return Array.from({ length: set.frames }, (_, index) => ({ value: index, label: `等级 ${index}` }));
}
