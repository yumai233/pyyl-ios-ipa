/* ============================================================
   R02 · 预览采样值（数据层，**不是渲染**）
   ------------------------------------------------------------
   为什么单列一个模块：编辑器在没有真手表数据时也要能预览（R02 §2.3），
   而"取什么值"与"怎么画"是两件事 —— 画归 R03，取值归这里。
   分开的实际好处：R03 的尺子可以断言"数字变了"而不用管字体；R08 检查器的
   "Preview data" 下拉可以直接遍历 PREVIEW_SCENARIOS，不必各自再实现一遍。

   ⚠ 采样值只服务预览：`binding.sampleValue` / 场景都会进 design.json（合法字段），
     但**服务端编译不许读它**（R12 读的是 metric 绑定）—— 这条写在 FORMAT §4.3 附录。
   ============================================================ */
import { DESIGN_STATE_RANGES, DESIGN_CONTROL_METRICS } from "./DesignComponentDefaults.mjs";
import { PREVIEW_SAMPLES } from "./PreviewSamples.mjs";
import { controlDateLanguageOf, controlDatePartsAt, controlPreviewOf } from "./ControlDate.mjs";
import { controlTimeText, isControlTimeMetric } from "./ControlValue.mjs";
import { watchfaceDateLabels } from "./WatchfaceLanguages.mjs";
import { DEFAULT_DATE_LANGUAGE } from "./DateLanguageDefaults.mjs";
/* FX-1274：场景/预置只有一份（`EditorSimulation.SIMULATION_PRESETS`），这里不再抄第二张表。 */
import { PREVIEW_SCENARIOS } from "./EditorSimulation.mjs";

export { PREVIEW_SCENARIOS };

export function previewScenario(id) {
  return PREVIEW_SCENARIOS.find((s) => s.id === id) || null;
}

/** 把场景翻成一份"当前数据"（没有场景时 = 现在）。 */
export function sampleContextOf({ scenarioId, at, values } = {}) {
  const scene = previewScenario(scenarioId);
  const clock = scene?.clock ? new Date(`${scene.clock}Z`) : (at ? new Date(at) : new Date());
  /* FX-1189：模拟面板可以直接改电量/步数（以前只能走场景预设）。
     FX-2185：默认值统一取 `PREVIEW_SAMPLES`（与 Link 画布的 82% / 8420 同源）。 */
  const battery = Number.isFinite(Number(values?.battery)) ? Number(values.battery)
    : (Number.isFinite(scene?.battery) ? scene.battery : PREVIEW_SAMPLES.battery);
  const steps = Number.isFinite(Number(values?.steps)) ? Number(values.steps)
    : (Number.isFinite(scene?.steps) ? scene.steps : PREVIEW_SAMPLES.steps);
  return {
    at: Number.isNaN(clock.getTime()) ? new Date() : clock,
    battery,
    steps,
    overrides: values || {},
    scenarioId: scene ? scene.id : "live",
  };
}

/** 星期名：Monday=0（`watchfaceSpritePreview.ts:16-17` 逐字："COROS weekday sprites are indexed Monday=0"）。 */
export const WEEKDAY_LABELS = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"];
/** 月份精灵 00 = JAN（同文件 :4512-4518）。 */
export const MONTH_LABELS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/** JS 的 getDay()（周日=0）→ COROS 的星期索引（周一=0）。上游同一算法：`watchfaceStudio.ts:4530-4532` `(jsDay+6)%7`。 */
export function corosWeekdayIndex(date) { return (date.getUTCDay() + 6) % 7; }

/**
 * 电量 → 12 帧索引（`watchfaceDefaultIndicators.ts:98` 的反向：`level = state <= 1 ? 0 : (state-1)/10`）。
 * 00 充电 / 01 空 / 02–11 = 10%–100%。≤20% 上游填红（注释 :77-79），那是**素材**侧的事，这里只给索引。
 */
export function batteryStateOf(percent, charging = false) {
  if (charging) return 0;
  const p = Number.isFinite(percent) ? percent : 0;
  if (p <= 0) return 1;
  return Math.min(11, 1 + Math.ceil(p / 10));
}

/**
 * 连续读数 → 状态帧索引（`nativeData.ts:692-698` 逐条照抄；注释 :686-691 自证帧数与档名）。
 * 没列进来的 metric ⇒ 走上游默认 `Math.trunc(reading)`。
 */
export function stateIndexOf(metric, value) {
  const reading = Number(value);
  /* V2 10：缺测/负值规则按 nativeData.ts:822-828 的绘制前判据补齐
     （参考在 invalid/negative 时落到 0=无数据；有效值同样夹到最后一帧）。 */
  switch (metric) {
    case "stamina": {
      const state = Math.floor(reading / 10);
      return Number.isNaN(state) ? 0 : Math.max(0, Math.min(10, state));
    }
    case "weather_uv": return !Number.isFinite(reading) || reading < 0 ? 0 : reading < 3 ? 1 : reading < 6 ? 2 : reading < 8 ? 3 : reading < 11 ? 4 : 5;
    case "stress": return !Number.isFinite(reading) || reading < 0 ? 0 : reading <= 25 ? 1 : reading <= 50 ? 2 : reading <= 75 ? 3 : 4;
    case "weather_aqi": return !Number.isFinite(reading) || reading < 0 ? 0 : reading <= 50 ? 1 : reading <= 100 ? 2 : reading <= 150 ? 3 : reading <= 200 ? 4 : reading <= 300 ? 5 : 6;
    case "week_tl": return !Number.isFinite(reading) || reading < 1 ? 0 : Math.min(6, 1 + Math.floor(reading / 150));
    default: return Number.isFinite(reading) ? Math.trunc(reading) : 0;
  }
}

const pad2 = (n) => String(Math.trunc(n)).padStart(2, "0");

/** 数字单位的默认文本（与 DesignRenderIcons 的烘焙单位同源，避免预览/表上两套）。 */
const METRIC_UNIT_TEXT = {
  calories: "kcal", heartRate: "bpm", elevation: "m", temperature: "°", floors: "fl", stamina: "%",
  barometer: "hPa",
  today_run: "km", today_bike: "km", today_swim: "km", today_elev: "m",
  week_run: "km", week_bike: "km", week_swim: "km", week_elev: "m",
  weather_temp: "°", weather_temp_min: "°", weather_temp_max: "°",
  weather_rainfall: "%", weather_humidity: "%",
};

/** FX-1232：nativeDataCatalog 的样例值（只用于预览；表上是手表实时数据）。
 *  FX-2185：整张表与 Link 编辑器画布同一来源（`PreviewSamples.mjs`）。 */
export const METRIC_SAMPLE_FALLBACK = {
  ...PREVIEW_SAMPLES,
};

/**
 * 组件的预览值。**只算数据，不碰 canvas**：R03 拿 `text` / `stateIndex` 去画。
 * @returns {{text:string|null, value:number|null, stateIndex:number|null, warnings:string[]}}
 */
export function resolveComponentValue(component, context = {}) {
  const warnings = [];
  const ctx = context?.at instanceof Date ? context : sampleContextOf(context || {});
  const b = component?.binding || {};
  const type = component?.type;

  if (type === "time") {
    const h = ctx.at.getUTCHours(), m = ctx.at.getUTCMinutes(), s = ctx.at.getUTCSeconds();
    const part = b.part === "hours" || b.part === "minutes" || b.part === "seconds" ? b.part : "hourMinute";
    /* FX-2695：简易编辑器可选 24 / 12 小时显示。12 小时只改变预览/排版阅读（小时按 12 小时制取模），
       手表固件侧的 12/24 仍由手表系统设置决定；这里同时把 AM/PM 作为文字后缀展示。 */
    const want12Hour = b.timeFormat === "12" && (part === "hours" || part === "hourMinute");
    const hourValue = want12Hour ? (h % 12 || 12) : h;
    const hh = pad2(hourValue), mm = pad2(m), ss = pad2(s);
    let text;
    if (part === "hours") text = hh;
    else if (part === "minutes") text = mm;
    else if (part === "seconds") text = ss;
    else text = b.showSeconds ? `${hh}:${mm}:${ss}` : `${hh}:${mm}`;
    /* 12/24 是手表设置，不是层属性（doc :407-408 只有 AM/PM 精灵）⇒ 固件只认 AM/PM 图标；
       预览里选了 12 小时也显示 AM/PM，才能看出 24 / 12 的区别。 */
    const showAmPm = b.showAmPmIcon === true || (b.timeFormat === "12" && (part === "hours" || part === "hourMinute"));
    const ampm = showAmPm && (part === "hours" || part === "minutes" || part === "seconds" || part === "hourMinute")
      ? (h < 12 ? "AM" : "PM")
      : null;
    return { text: ampm ? `${text} ${ampm}` : text, value: null, stateIndex: null, warnings };
  }

  if (type === "analog") {
    /* FX-1288：指针时钟只提供“现在几点”给绘制函数；没有文本、没有状态。 */
    return {
      text: "",
      value: null,
      stateIndex: null,
      at: ctx.at,
      warnings,
    };
  }

  if (type === "date") {
    const part = b.part === "weekday" || b.showWeekday ? "weekday" : b.part;
    /* FX-1176：预览用**和字库帧同一份**本地化标签（CorosLink watchfaceDateLabels）。
       以前这里永远读英文 MON/JAN ⇒ 选了德语/法语的设计，预览是英文、表上是德/法。
       FX-1270：大小写形式（upper / title / full）与上游 `dateTypography.labelStyle` 同一口径。 */
    const language = String(b.language || DEFAULT_DATE_LANGUAGE);
    const labelStyle = String(component?.style?.labelStyle || "upper");
    if (part === "weekday") {
      const i = corosWeekdayIndex(ctx.at);
      return { text: watchfaceDateLabels("week", labelStyle, language)[i], value: i, stateIndex: i, warnings };
    }
    if (part === "month") {
      const i = ctx.at.getUTCMonth();
      return {
        text: b.monthFormat === "labels" ? watchfaceDateLabels("month", labelStyle, language)[i] : pad2(i + 1),
        value: i + 1, stateIndex: i, warnings,
      };
    }
    if (part === "day") {
      /* 上游明说"日永远是数字"（doc :423-425）⇒ monthFormat 对它无效。 */
      if (b.monthFormat === "labels") warnings.push("DATE_DAY_LABELS_IGNORED: 上游日永远是数字（doc :423-425）");
      return { text: pad2(ctx.at.getUTCDate()), value: ctx.at.getUTCDate(), stateIndex: null, warnings };
    }
    return { text: `${pad2(ctx.at.getUTCMonth() + 1)}/${pad2(ctx.at.getUTCDate())}`, value: null, stateIndex: null, warnings };
  }

  if (type === "heartRate") {
    const value = Number.isFinite(ctx.overrides.heartRate) ? ctx.overrides.heartRate : Number(b.sampleValue);
    return { text: Number.isFinite(value) ? String(value) : "", value: Number.isFinite(value) ? value : null, stateIndex: null, warnings };
  }

  if (type === "battery") {
    const percent = Number.isFinite(ctx.battery) ? ctx.battery : Number(b.percent);
    return { text: b.showPercent ? `${Math.trunc(percent)}%` : null, value: percent, stateIndex: batteryStateOf(percent, b.charging === true), warnings };
  }

  if (type === "progress") {
    const raw = Number.isFinite(ctx.overrides.progress) ? ctx.overrides.progress : Number(b.percent);
    const percent = Math.max(0, Math.min(100, Number.isFinite(raw) ? raw : 0));
    return { text: `${percent}%`, value: percent, stateIndex: null, warnings };
  }

  if (type === "number") {
    const metric = b.metric || "steps";
    /* FX-1247：状态图标没有数字；预览只画选中的样例状态。 */
    if (metric.startsWith("status_")) return { text: null, value: null, stateIndex: null, warnings };
    /* FX-1250：控件槽预览显示“当前选中的那个指标”的样例值。 */
    if (metric === "complication") {
      const preview = controlPreviewOf(b);
      /* FX-1638：控件槽日期按“当前语言”给样例（真实时刻的星期/月/日，不写死）。 */
      if (preview === "date") {
        const lang = controlDateLanguageOf(b);
        const parts = controlDatePartsAt(ctx.at, lang, component?.style?.labelStyle);
        return { text: parts.text, controlDate: parts, value: null, stateIndex: null, warnings };
      }
      const def = DESIGN_CONTROL_METRICS.find((item) => item.id === preview);
      const sample = Number.isFinite(ctx.overrides[preview]) ? ctx.overrides[preview] : (def?.sample ?? 0);
      /* FX-1927（站长 2026-12-04）：运动时长 / 日出 / 日落是「时:分」双值，
         和内核一样按 H:MM 显示（1:24 / 6:30）；冒号由 painter 画在两段之间。 */
      if (isControlTimeMetric(preview)) {
        return { text: controlTimeText(preview, sample), value: sample, controlTime: true, stateIndex: null, warnings };
      }
      return { text: String(Math.trunc(sample)), value: sample, stateIndex: null, warnings };
    }
    /* FX-1251：图表页由 painter 分开画多个读数；这里不返回单个数字。 */
    if (metric === "chart_page") return { text: null, value: null, stateIndex: null, warnings };
    let raw = Number.isFinite(ctx.overrides[metric]) ? ctx.overrides[metric] : Number(b.sampleValue);
    if (metric === "battery") raw = ctx.battery;
    if (metric === "steps" && Number.isFinite(ctx.steps) && !Number.isFinite(ctx.overrides.steps)) raw = ctx.steps;
    /* FX-1246：日出/日落是当天分钟数；默认 sampleValue=8200 是数字组件的通用值，
       不能拿来当时间（否则预览会显示 136:40）。 */
    if ((metric === "sunrise" || metric === "sunset") && (!Number.isFinite(raw) || raw < 0 || raw > 1439)) {
      raw = METRIC_SAMPLE_FALLBACK[metric];
    }
    if (!Number.isFinite(raw) && Number.isFinite(METRIC_SAMPLE_FALLBACK[metric])) raw = METRIC_SAMPLE_FALLBACK[metric];
    if (!Number.isFinite(raw)) { warnings.push(`NUMBER_SAMPLE_MISSING: ${metric} 没有采样值，预览留空`); raw = null; }
    const value = raw;
    /* FX-1246：日出/日落是「当天分钟数」；预览必须和固件的 hour/minute 一样显示 HH:MM。 */
    if (metric === "sunrise" || metric === "sunset") {
      const mins = Number.isFinite(value) ? ((Math.trunc(value) % 1440) + 1440) % 1440 : null;
      const text = mins === null ? "" : `${pad2(Math.floor(mins / 60))}:${pad2(mins % 60)}`;
      return { text, value: mins, stateIndex: null, warnings };
    }
    const unit = b.unit || METRIC_UNIT_TEXT[metric] || "";
    const text = value === null ? "" : `${Math.trunc(value)}${b.showUnit && unit ? unit : ""}`;
    const known = Object.prototype.hasOwnProperty.call(DESIGN_STATE_RANGES, metric) || metric === "stamina" || metric === "stress";
    return { text, value, stateIndex: known && value !== null ? stateIndexOf(metric, value) : null, warnings };
  }

  if (type === "text") return { text: typeof b.content === "string" ? b.content : "", value: null, stateIndex: null, warnings };
  /* image / shape 是烘进素材的，没有"值"可言。 */
  return { text: null, value: null, stateIndex: null, warnings };
}
