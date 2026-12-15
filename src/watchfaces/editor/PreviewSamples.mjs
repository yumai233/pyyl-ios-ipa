/* ============================================================
   PreviewSamples.mjs — 预览示例数值的**唯一真源**（FX-2185）
   ------------------------------------------------------------------
   为什么要单列：站长 2026-12-11 的口径是「表盘点开是什么样，编辑就是什么样，
   跟 Link 完全保持一致」。CorosLink 的编辑器画布用一组固定示例值
   （`watchfaceStudio.ts:3950-4028` 的 `WATCHFACE_FIXED_METRICS` /
   `WATCHFACE_COMPLICATIONS`），我们以前在三个地方各写了一份
   （DesignSample 的 fallback、DesignComponentDefaults 的控件槽表、
   ImportCorosPackage 的 METRIC_SAMPLE），数值互不相同 ⇒
   同一个设计在 App、网页、Link 上显示的电量/步数/温度都不一样。

   这里只放「数据」，不碰画布（画归 DesignRender）。三条使用方：
     · 编辑器画布：sampleContextOf() / resolveComponentValue()
     · 控件槽默认值：DESIGN_CONTROL_METRICS
     · 导入官方包：ImportCorosPackage 的 METRIC_SAMPLE
   ============================================================ */

/* 2026-12-15（对账）：发布用的预览图（封面来源）固定一个时刻，网页与 App
   各自在几秒内跑完时才不会因为「当前秒数不同」把时间/秒针画成两张图。
   只影响发布预览 PNG，不改编辑器画布（画布仍按 previewAt() 走实时时间）。 */
export const PUBLISH_PREVIEW_AT = "2026-01-01T12:34:00.000Z";

/** CorosLink 编辑器画布用的样例读数（逐条对照上游表，不猜）。 */
export const PREVIEW_SAMPLES = Object.freeze({
  battery: 82,        // watchfaceStudio.ts:3958
  heartRate: 96,      // :3969
  steps: 8420,        // :3979
  calories: 534,      // :3989
  exercise: 84,       // :4003 "1:24"（分钟数）
  elevation: 1284,    // :4013
  floors: 12,         // :4124
  temperature: 18,    // :4024（传感器温度）
  /* :4140 / :4150 / :4160 —— 日出日落按「当天分钟数」存 */
  sunrise: 390,       // 6:30
  sunset: 1185,       // 19:45
  /* 天气温度：Link 画布上显示 18°（与传感器温度同一组示例天气） */
  weather_temp: 18,
  weather_temp_min: 12,
  weather_temp_max: 24,
  weather_wind: 14,
  weather_rainfall: 35,
  weather_humidity: 62,
  weather_uv: 4,
  weather_aqi: 32,
  barometer: 1013,
  stamina: 82,
  stress: 28,
  sleep_score: 86,
  week_tl: 420,
  date_year: 2026,
  today_run: 12,
  today_bike: 34,
  today_swim: 2,
  today_elev: 240,
  week_run: 84,
  week_bike: 120,
  week_swim: 6,
  week_elev: 1800,
});

/**
 * 渲染用的 `values`（DesignRender 的 `options.values` → `sampleContextOf().overrides`）。
 * 只返回覆盖项；没有列到的指标仍走各自 binding 的 sampleValue。
 */
export function previewValues(extra = null) {
  const out = { ...PREVIEW_SAMPLES };
  if (extra && typeof extra === "object") {
    for (const [key, value] of Object.entries(extra)) {
      if (Number.isFinite(Number(value))) out[key] = Number(value);
    }
  }
  return out;
}
