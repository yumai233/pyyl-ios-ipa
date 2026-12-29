/* ============================================================
   R12-b / FX-1149：设计包 → COROS 可装包（服务端纯 JS 编译）
   ------------------------------------------------------------
   输入：R01 设计包 zip（manifest.json + design.json + preview.png + assets/images/*）
   输出：COROS 发布链能吃的 zip（info.json + watchface_customize.png +
         watchface_<W>x<H>/ + watchface_800x800/）

   为什么服务端能不用 Canvas：
     · 动态元素（time / number / heartRate / date / battery / progress）不烤成像素，
       写 config.txt 让固件用内置字体码 01/02/03 自己画 —— 载体
       `src/lib/recover-assets/watchface_800x800/config.txt` 就是这么工作的；
     · 烘焙元素（text / image / shape）服务端没有字体光栅器，R12-b 明确拒绝
       “烘焙 + 动态混排”，只允许纯烘焙设计走 preview.png 静态包；
     · 背景图用项目既有 `ServerImageScale.resizePngBytes` / `scaleImage`。

   确定性：
     · `writeZipDeflate` 的时间戳固定 1980-01-01、条目顺序 = 入参顺序；
     · info.json / config.txt 不写任何当前时间；
     · 同一设计包字节两次编译必须逐字节一致（fx1149 钉住）。
   ============================================================ */
import { DEFAULT_DATE_LANGUAGE } from './DateLanguageDefaults.mjs';
import crypto from "node:crypto";
import { readZipEntries, writeZipDeflate, crc32of } from "../../backup/ZipReader.mjs";
import { validateDesignPackage } from "./DesignValidate.mjs";
import { diffProjection, findMissingExternalFont, isBuiltinFontRef } from "./SourceResourceState.mjs";
/* FX-1496：原生精灵动画（0.1.79）—— 键名/帧目录/时长归一与编译器共用同一份纯模型。 */
import { animationConfigValues, animationFolder, animationFramePath, animationProblem } from "./AnimationModel.mjs";
import { themeIndex } from "./WatchTheme.mjs";
import { applyThemeToDesign } from "./DesignTheme.mjs";
/* G34E：编译只认 ParityScene —— 盒 / 显隐 / 层序从场景取，不再自己按设计稿重算目标坐标。 */
import { buildParityScene } from "./ParityScene.mjs";
import { toEditorCoords } from "./EditorMaster.mjs";
/* CLINK-G20：天气三风格的选择与日/夜引用（编译与预览共用同一份真源）。 */
import { weatherStyleOf, weatherStylePair } from "./WeatherStyles.mjs";
/* FX-1638（S24）：控件槽日期（语言证据 / 6 键 / 三段几何 / 预览样例的唯一真源）。 */
import { controlDateBoxes, controlDateLanguageInfo } from "./ControlDate.mjs";
import { controlValueSplit, isControlTimeMetric } from "./ControlValue.mjs";
/* FX-1644（S30）：AOD 压暗因子的唯一真源（编译 / 主预览 / 导出预览共用）。 */
import { AOD_DIM_FACTOR } from "./AodTone.mjs";
/* G34H：AOD 压暗/颜色量化的唯一算式（预览黑层与编译 color 同源）。 */
import { firmwareColor } from "./FirmwareTone.mjs";
import { DESIGN_TYPE_DEFAULTS, DESIGN_CONTROL_METRICS, DESIGN_CHART_PAGES, DESIGN_CHART_SOURCES } from "./DesignComponentDefaults.mjs";
import { supportsRotation } from "./DesignComponents.mjs";
/* FX-1351：太阳页（设计驱动）——4 张真实 PNG + 恢复包比例几何；纯模块，与预览共用。 */
import { sunPageConfigPlan, sunPageIconFiles } from "./SunPage.mjs";
/* FX-1352：气压 / 潮汐页（设计驱动 + 源模板回退），与太阳页共用 ChartPageShared。 */
import { baroTideConfigPlan, baroTideIconFiles, templateBaroTideKeys, templateBaroTideReady } from "./BaroTidePage.mjs";
/* FX-1353：图表柱/线（plot 键 + 不可见读数 + 结构素材）；与上面的页面模块共用 ChartPageShared。 */
import { CHART_BLANK_DIGITS_FOLDER, CHART_BLANK_DIGITS_FRAMES, CHART_BLANK_ICON_FOLDER, chartReadoutEntries } from "./ChartPlot.mjs";
/* FX-1354：UV / AQI / 久坐的真实状态帧（数量与键名只在这里定义一份）。 */
import { stateFrameSetOfMetric } from "./StateFrames.mjs";
/* FX-1299：手部文件名/来源的唯一计划（编译与浏览器发布共用）。 */
import { analogHandPlan } from "./AnalogHands.mjs";
import { STATE_ICON_DEFS, stateIconPlan } from "./StateIcons.mjs";
import { statusSpotExportPlan } from "./StatusSpots.mjs";
import { getWatchfaceTarget, watchfaceBinTarget, watchfaceTargetHardware } from "../watchfaceTargets.mjs";
import { decodePng, imageFormatAdvice } from "../PngCodec.mjs";
import { COLORS, FIELDS } from "../clink/fields.mjs";
import { scaleImage, shrinkImage } from "../clink/scale.mjs";
import { assertFirmwareResolutionCompatibility, buildWatchfaceArchive } from "../clink/archiveBuild.mjs";
/* CLINK-G26：根预览/设计稿重导出的缩放与编码复用 C-LINK 已入库实现（build.ts artworkAt 同一份 shrinkImage+encodePng）。 */
import { decodePng as decodeClinkPng, encodePng as encodeClinkPng } from "../clink/png.mjs";
import { resizePngBytes } from "../ServerImageScale.mjs";
import { encodePngRgba } from "../ThumbnailPng.mjs";
/* FX-1209：渐变/辉光背景与预览共用同一份像素算法。 */
import { backgroundPixels, isGradientActive, backgroundCropShape, circleMaskAlpha, backgroundCropOrigin, backgroundCoverRect } from "./DesignBackground.mjs";
import { extractMetadata } from "../CorosPublishArchive.mjs";
import { auditDeviceArchive } from "../DeviceArchive.mjs";
import { defaultFontEntries } from "./DefaultFonts.mjs";
import { hasEffects } from "./DesignRenderEffects.mjs";
import { WATCH_LANGUAGE_NAMES } from "./WatchfaceLanguages.mjs";
/* FX-1197：AOD 可以有自己的位置/字体/颜色 —— 编译 AOD 时必须走同一个合并口径。 */
import { applyModeOverrides } from "./DesignModes.mjs";
/* FX-2782：息屏背景图必须把近黑暗底归零（否则睡眠模式会整屏发黄）。 */
import { keyAodBackgroundPng } from "../CorosAodPixels.mjs";
/* FX-1273：三类层在编译前投影成组件（纯函数、幂等）。 */
import { withProjectedLayers } from "./DesignLayerModel.mjs";
/* FX-1343：配置图标覆盖层（负号）——编译与预览共用同一份计划。 */
import { configAssetDeleteKeys, configAssetPlan, configAssetPreserveKeys } from "./ConfigAssets.mjs";
/* FX-1363：勾了「显示图标」时，固件 rect 要让出图标那一段（与预览/烘焙同一份几何）。 */
import { metricIconReservesText, complicationIconChosen, defaultControlIconGlyph } from "./DesignRenderIcons.mjs";
import { controlSlotIconDecision } from "./ControlSlotIcons.mjs";
import { metricIconSlot, textBoxAfterIcon, clampIconScale } from "./IconSlot.mjs";

/* FX-2668：息屏壁纸对齐 Link（`watchfaceCompose.ts#buildAodBackgroundComposition`）——
   用户调整 AOD 壁纸 / 生成息屏背景时，铺平后的背景写入每个布局的
   `studio/aod_background/00.png`，`AODconfig.txt` 只改两行：
     [background_icon_pos]={0,0}
     [background_icon]=studio\aod_background\00.png
   未改过息屏背景的源模板仍沿用源包自己的 `background_icon` 与素材。 */
export const AOD_BACKGROUND_LINK_PATH = "studio/aod_background/00.png";
export const AOD_BACKGROUND_LINK_CONFIG_VALUE = "studio\\aod_background\\00.png";

function normalizeAodBgRef(value) {
  return String(value || "").trim().replace(/\\/g, "/").replace(/^\.?\//, "").replace(/^\/+/, "");
}

/**
 * 源模板里未改动的息屏背景引用（Link：`backgroundEdited` 为 false 时原样保留模板的
 * `background_icon` / 素材）。返回 `""` = 用户改过息屏背景（或源包没有/文件缺失），
 * 此时代码走 Link 的 `studio\aod_background\00.png` 引用。
 */
function sourceAodBackgroundIcon({ design, screen, sourceAodText, availableNames }) {
  const meta = design?.modeOverrides?.aod?.background;
  if (meta && typeof meta === "object") {
    if (meta.dataUri) return "";
    const imageId = String(meta.imageId || "").trim();
    if (imageId !== "aod_bg_import") return "";
  }
  const hit = /^[ \t]*\[background_icon\][ \t]*=[ \t]*([^\r\n]*)/m.exec(String(sourceAodText || ""));
  const value = hit ? hit[1].trim() : "";
  if (!value) return "";
  const rel = normalizeAodBgRef(value);
  if (!rel) return "";
  const dir = `watchface_${Number(screen) || 390}x${Number(screen) || 390}`;
  if (availableNames instanceof Set) {
    const full = `${dir}/${rel}`;
    if (!availableNames.has(full) && ![...availableNames].some((name) => name.startsWith(`${full}/`))) return "";
  }
  return value;
}

function importAodBackgroundIcon({ design, screen, importSrc, templateFonts }) {
  if (!importSrc) return "";
  const srcScreen = Number(importSrc.screen) || 0;
  if (!srcScreen || srcScreen !== Number(screen)) return "";
  return sourceAodBackgroundIcon({
    design,
    screen,
    sourceAodText: importSrc.aodText,
    availableNames: templateFonts?.available instanceof Set ? templateFonts.available : null,
  });
}

const FIRMWARE_TYPES = new Set(["time", "analog", "number", "heartRate", "date", "battery", "progress", "stateIcon"]);
const BAKED_TYPES = new Set(["text", "image", "shape"]);

/* ============================================================
   FX-1361：**设计拥有、但不在 fields.mjs 里**的固件键
   ------------------------------------------------------------
   站长 2026-11-18 现场：「我们没加圆环，手表上还有活力/热量圆环」「时间放两个只显示一个」。
   根因之一是 `mergeTemplateConfig` 判定「模板元素键」只看 `FIELDS/COLORS`：
   下面这些键在官方包里真实存在、我们也真的会写，但字段表里没有 ⇒ 被当成"骨架"保留下来
   ⇒ 设计里没有的圆环 / 心率 / 图表页会从源模板漏到表上。
   处理口径与 FIELDS 里的元素键**完全一致**：模板里有、这次设计没生成 ⇒ 删掉。
   ============================================================ */
export const DESIGN_OWNED_INDIRECT_KEYS = Object.freeze([
  /* 心率读数（CorosLink 同写；不在字段表：compiler.ts:263 的 34 字节间接记录） */
  "heartreate_level_rect", "heartreate_level_font", "heartreate_level_font_color",
  /* 进度圆环 / 进度条弧（`buildKcalProgressOverrides` / `buildExerciseProgressOverrides`） */
  "kcal_progress_arc", "kcal_progress_arc_color",
  "exercise_progress_arc", "exercise_progress_arc_color",
  /* 图表页 plot 键（只有设计里真的有图表页时才写） */
  "chart_bar_width", "chart_bar_interval",
  "chart_selected_bar_color", "chart_unselected_bar_color",
  "chart_curves_upper_color", "chart_curves_lower_color", "chart_curves_width",
]);


/* ============================================================
   FX-1360：数字读数的「指标 → 固件键」表 + gate 表搬到模块级并导出
   ------------------------------------------------------------
   为什么搬：官方模板导入器（OfficialTemplateImport.mjs）要把 config.txt 反向解析成
   我们的 design IR，必须知道「哪个 *_rect 属于哪个 number.metric」。
   这张表原来长在 `addNumber()` 里，导入器只能抄第二份 —— 抄第二份就是下一轮漂移的起点。
   搬动只改位置，不改任何键/任何写入口径（编译行为逐字节不变）。
   `[rectKey, fontKey, colorKey?]` 与搬动前 `table[metric]` 完全一致。
   ============================================================ */
/* FX-1520q：「按一下手表就切换一个数据」的那一格 = COROS 的 **selectable 控件槽**。
   它读的是 `control_*` 家族（`control_hr_rect/_font`…），而固定的读数读的是另一套
   （`heartreate_level_rect`…）。以前导入把 control 家族反向映射成固定家族，
   发布出去就等于把"可切换控件"变成一个写死的数字 —— 表上表现和原包不同。
   这张表让设计稿记住来源家族（`binding.keyFamily = "control"`），编译按同一家族写回。
   证据：`fields.ts` 0x3c4-0x4bc（control_hr/floor/elevation/sunrise/sunset/step/kcal/exercise）。
   注意：control 家族**没有** `_font_color` 字段 —— 颜色只由随包字模像素决定。 */
export const CONTROL_READOUT_KEYS = {
  steps: ["control_step_rect", "control_step_font"],
  calories: ["control_kcal_rect", "control_kcal_font"],
  heartRate: ["control_hr_rect", "control_hr_font"],
  floors: ["control_floor_rect", "control_floor_font"],
  elevation: ["control_elevation_rect", "control_elevation_font"],
  temperature: ["control_temperature_rect", "control_temperature_font"],
  battery: ["control_battery_level_rect", "control_battery_level_font"],
  /* 运动时长在 control 家族里是「时/分」两段 rect（fields.ts 0x4a8/0x4b2）。 */
  exercise: ["control_exercise_rect", "control_exercise_font"],
};

export const NUMBER_READOUT_KEYS = {  steps: ["step_rect", "step_font", "step_font_color"],
  calories: ["kcal_rect", "kcal_font", "kcal_font_color"],
  heartRate: ["heartreate_level_rect", "heartreate_level_font", "heartreate_level_font_color"],
  battery: ["battery_level_rect", "battery_level_font", "battery_level_font_color"],
  /* FX-1176：海拔是**固定指标**，COROS 的固定键是 elevation_rect/font（0xa2/0xac）；
     control_elevation_* 是控件槽（complication）那一套，两者都存在于字段表，
     但控件槽同一时刻只显示一个 ⇒ 用错键会让「海拔」和别的控件互相顶掉。 */
  elevation: ["elevation_rect", "elevation_font", "elevation_font_color"],
  temperature: ["temperature_rect", "temperature_font", "temperature_font_color"],
  floors: ["control_floor_rect", "control_floor_font", "control_floor_font_color"],
  date_year: ["control_number_date_year_rect", "control_number_date_year_font", "control_number_date_year_font_color"],
  /* FX-1242：气压与训练汇总的 rect/font；rect 被 *_icon_pos gate 住（见 NUMBER_GATE_KEYS）。 */
  barometer: ["baro_rect", "baro_font"],
  today_run: ["today_run_rect", "today_run_font"],
  today_bike: ["today_bike_rect", "today_bike_font"],
  today_swim: ["today_swim_rect", "today_swim_font"],
  today_elev: ["today_elev_rect", "today_elev_font"],
  week_run: ["week_run_rect", "week_run_font"],
  week_bike: ["week_bike_rect", "week_bike_font"],
  week_swim: ["week_swim_rect", "week_swim_font"],
  week_elev: ["week_elev_rect", "week_elev_font"],
  /* FX-1243：天气数值；direction 没有数字 rect，不在这里。 */
  weather_temp: ["weather_temp_rect", "weather_temp_font"],
  weather_temp_min: ["weather_temp_min_rect", "weather_temp_min_font"],
  weather_temp_max: ["weather_temp_max_rect", "weather_temp_max_font"],
  weather_wind: ["weather_wind_rect", "weather_wind_font"],
  weather_rainfall: ["weather_rainfall_rect", "weather_rainfall_font"],
  weather_humidity: ["weather_humidity_rect", "weather_humidity_font"],
  weather_uv: ["weather_uv_rect", "weather_uv_font"],
  weather_aqi: ["weather_aqi_rect", "weather_aqi_font"],
  /* FX-1232：Link nativeDataCatalog 的固件键；这几项没有 *_font_color 字段，颜色只由烘进字模的像素决定。 */
  stress: ["stress_rect", "stress_font"],
  stamina: ["stamina_rect", "stamina_font"],
  sleep_score: ["sleep_score_rect", "sleep_score_font"],
  week_tl: ["week_tl_rect", "week_tl_font"],
};

/* FX-1242：这些 rect 在字段表里被 `*_icon_pos` gate 住；不写 gate，BIN 编译会整块跳过。
   位置取组件盒左上角（没有图标时不影响画面）。 */
export const NUMBER_GATE_KEYS = {
  barometer: "baro_icon_pos",
  stress: "stress_icon_pos",
  stamina: "stamina_icon_pos",
  week_tl: "week_tl_icon_pos",
  today_run: "today_run_icon_pos",
  today_bike: "today_bike_icon_pos",
  today_swim: "today_swim_icon_pos",
  today_elev: "today_elev_icon_pos",
  week_run: "week_run_icon_pos",
  week_bike: "week_bike_icon_pos",
  week_swim: "week_swim_icon_pos",
  week_elev: "week_elev_icon_pos",
  weather_wind: "weather_wind_icon_pos",
  weather_rainfall: "weather_rainfall_icon_pos",
  weather_humidity: "weather_humidity_icon_pos",
  weather_uv: "weather_uv_icon_pos",
  weather_aqi: "weather_aqi_icon_pos",
};
const DATE_LANGS = ["english", ...Object.keys(WATCH_LANGUAGE_NAMES)];
const ASSET_RE = /^assets\/images\/([A-Za-z0-9_-]{1,64})\.(png|jpe?g|webp|gif)$/i;

const fail = (code, message, extra = {}) => ({ ok: false, code, message, ...extra });

function parseJsonText(text, code, label) {
  try { return { ok: true, value: JSON.parse(text) }; }
  catch (e) { return fail(code, `${label} 不是合法 JSON：${e?.message || e}`); }
}

function readDesignPackage(zipBytes) {
  const buf = Buffer.isBuffer(zipBytes) ? zipBytes : Buffer.from(zipBytes || []);
  if (!buf.length) return fail("DESIGN_ZIP_EMPTY", "设计包为空。");
  let entries;
  try { entries = readZipEntries(buf); }
  catch (e) { return fail("DESIGN_ZIP_INVALID", `设计包不是可读 ZIP：${e?.message || e}`); }
  const names = entries.map((e) => String(e.name || ""));
  const seen = new Set();
  for (const name of names) {
    if (!name || name.endsWith("/")) continue;
    if (seen.has(name)) return fail("DESIGN_ZIP_DUPLICATE_ENTRY", `设计包里有重复条目：${name}`);
    seen.add(name);
  }
  const byName = new Map(entries.map((e) => [String(e.name || ""), e.data]));
  const textOf = (name) => {
    const data = byName.get(name);
    return data == null ? null : Buffer.from(data).toString("utf8");
  };
  const manifestText = textOf("manifest.json");
  if (manifestText == null) return fail("DESIGN_MANIFEST_MISSING", "设计包缺 manifest.json。");
  const designText = textOf("design.json");
  if (designText == null) return fail("DESIGN_JSON_MISSING", "设计包缺 design.json。");
  const manifestParsed = parseJsonText(manifestText, "DESIGN_MANIFEST_INVALID", "manifest.json");
  if (!manifestParsed.ok) return manifestParsed;
  const designParsed = parseJsonText(designText, "DESIGN_JSON_INVALID", "design.json");
  if (!designParsed.ok) return designParsed;
  const previewPng = byName.get("preview.png");
  if (!previewPng || !previewPng.length) return fail("DESIGN_PREVIEW_MISSING", "设计包缺 preview.png。");

  const assets = new Map();
  for (const e of entries) {
    const m = ASSET_RE.exec(String(e.name || ""));
    if (!m) continue;
    const id = m[1];
    const prev = assets.get(id);
    if (prev && prev.name !== e.name) {
      return fail("DESIGN_ASSET_DUPLICATE", `素材 ${id} 在包里出现了两种扩展名：${prev.name} / ${e.name}`);
    }
    assets.set(id, { id, name: e.name, bytes: Buffer.from(e.data) });
  }
  /* FX-1169：位图字库目录。浏览器在 800 母版上渲染的 0–9 / 星期 / 月份帧，
     路径 `assets/fonts/<fontId>/<frame>.png`。字形帧缺失由用到它的组件点名。 */
  const fonts = new Map();
  for (const e of entries) {
    const name = String(e.name || "");
    const m = /^assets\/fonts\/([A-Za-z0-9_-]{1,64})\/([A-Za-z0-9._-]{1,40}\.png)$/i.exec(name);
    if (!m) continue;
    const id = m[1];
    if (!fonts.has(id)) fonts.set(id, new Map());
    fonts.get(id).set(m[2], Buffer.from(e.data));
  }

  /* 2026-12-16 · FX-2622：设计包根目录随包的源素材（recovered/ 图标/字库、hands/、weather/ 等）。
     它们不是 assets/images 里建模过的素材，但 importMeta.sourceConfig 与导入组件仍引用它们；
     以前 compiler 只认 assets/*，导致预览有、App 装表后缺图标/缺字库/回退默认冒号。 */
  const extraEntries = new Map();
  for (const e of entries) {
    const name = String(e.name || "").replace(/\\/g, "/");
    if (!/\.png$/i.test(name) || name.startsWith("assets/") || name === "preview.png" || name === "background.png") continue;
    if (!name.includes("/") || name.startsWith("/") || name.split("/").includes("..")) continue;
    extraEntries.set(name, Buffer.from(e.data));
  }
  const extraDirs = new Set();
  for (const name of extraEntries.keys()) {
    const parts = name.split("/");
    for (let i = 1; i < parts.length; i += 1) extraDirs.add(parts.slice(0, i).join("/"));
  }

  const report = validateDesignPackage({
    manifest: manifestParsed.value,
    design: designParsed.value,
    entries: names,
  });
  if (!report.ok) {    const missing = report.errors.filter((x) => /IMAGE_ASSET_MISSING|FONT_ASSET_MISSING/.test(x));
    const code = missing.length ? "DESIGN_ASSET_MISSING" : "DESIGN_INVALID";
    const message = missing.length
      ? `设计包缺素材：${missing.slice(0, 6).join("；")}${missing.length > 6 ? ` … 共 ${missing.length} 处` : ""}`
      : `设计包没通过校验：${report.errors.slice(0, 4).join("；")}${report.errors.length > 4 ? ` … 共 ${report.errors.length} 处` : ""}`;
    return fail(code, message, { errors: report.errors, codes: report.codes, warnings: report.warnings, items: report.items });
  }
  /* FX-1227 / FX-1234：不再把 rotation 烘焙进字模 —— Link 的逐帧旋转在表上会变成“每个字单独歪”，
     与编辑器整块旋转不一致；我们只允许烘焙类（text/image/shape）整块旋转。
     老设计里如果还留着固件组件的 rotation，这里明确告警并**删除该字段**（按 0 处理）。
     类型判定只认注册表 capabilities.rotate（supportsRotation），不另写清单。 */
  const components = Array.isArray(designParsed.value?.components) ? designParsed.value.components : [];
  const staleRotations = [];
  for (const c of components) {
    if (!c || !Number(c.rotation) || supportsRotation(c.type)) continue;
    staleRotations.push(c.id);
    delete c.rotation;
  }
  const byId = new Map(components.map((c) => [c?.id, c]));
  for (const override of designParsed.value?.modeOverrides?.aod?.components || []) {
    /* FX-1661：AOD 专属组件不在亮屏表里，用它自己的 type 判旋转能力。 */
    const c = override && (byId.get(override.id) || (typeof override.type === "string" ? override : null));
    if (!c || !Number(override.rotation) || supportsRotation(c.type)) continue;
    staleRotations.push(`${override.id}(AOD)`);
    delete override.rotation;
  }
  if (staleRotations.length) {
    report.warnings.push(`${staleRotations.length} 个固件组件带了 rotation（${staleRotations.slice(0, 3).join("、")}）；固件没有整块旋转，已按 0° 处理（rotation 字段已删除，界面不提供旋转控件）。文字/图片/形状的旋转不受影响。`);
  }
  return {
    ok: true,
    manifest: manifestParsed.value,
    design: designParsed.value,
    previewPng: Buffer.from(previewPng),
    assets,
    fonts,
    extraEntries,
    extraDirs,
    entries: names,
    warnings: report.warnings,
  };
}

/* ---------------- 颜色 / 坐标 / 内置字体 ---------------- */

const hex6 = (value) => (/^#[0-9a-fA-F]{6}$/.test(String(value || "")) ? `0x${String(value).slice(1).toUpperCase()}` : "");
/* FX-1520y：颜色归一化（`0x00000` / `#000000` / `0xFF6A2B` → "000000"/"FF6A2B"），
   用来判断"源包的写法虽然不规范，但就是我们这个颜色"。 */
const normColorHex = (value) => {
  const text = String(value || "").trim();
  const hit = /^0x([0-9a-fA-F]{1,8})$/.exec(text) || /^#?([0-9a-fA-F]{6})$/.exec(text);
  if (!hit) return "";
  return hit[1].toUpperCase().padStart(6, "0").slice(-6);
};
const clampScreen = (value, screen) => Math.max(0, Math.min(screen, Math.round(Number(value) || 0)));

function alignOf(style) {
  const a = String(style?.align || "center").toLowerCase();
  return a === "left" ? "left" : a === "right" ? "right" : "hcenter";
}

/* FX-1520n：矩形里第 5 段是**锚点标记**（`left|top` / `hcenter|vcenter` …）。
   真实归档 672 份实测：`hcenter|vcenter` 13345 处、`left|top` 10929 处、
   `left|vcenter` 600 处、`right|vcenter` 161 处 —— 近一半是 `top`，
   所以纵向锚点必须跟着导入值走，不能一律写 vcenter（否则字在框里整体偏移）。 */
function alignVOf(style) {
  const a = String(style?.alignV || "center").toLowerCase();
  return a === "top" ? "top" : a === "bottom" ? "bottom" : "vcenter";
}

function rectValueFlags(box, screen, flags = "hcenter|vcenter", pad = null, opts = null) {
  const x = Number(box?.x) || 0;
  const y = Number(box?.y) || 0;
  const w = Math.max(0, Number(box?.w) || 0);
  const h = Math.max(0, Number(box?.h) || 0);
  const s = screen / 800;
  /* FX-1191：效果扩边按**设备 px** 补在锚定侧（左对齐补左、右对齐补右）；
     垂直方向是 vcenter，对称扩边后文字中心不动，不用补。 */
  const left = Math.max(0, Math.round(Number(pad?.left) || 0));
  const right = Math.max(0, Math.round(Number(pad?.right) || 0));
  const top = Math.max(0, Math.round(Number(pad?.top) || 0));
  const bottom = Math.max(0, Math.round(Number(pad?.bottom) || 0));
  /* FX-1520y：导入稿的矩形是**源包原值**（Link 就是这么写给固件的，哪怕越界或负值）。
     以前一律夹到 [0,screen] ⇒ 源包里的历史值被我们改掉了，字节对不上。
     现在只有导入稿才**完全不夹**（手绘稿仍夹，避免用户画出屏外的框）。 */
  const clamp = opts && opts.verbatim
    ? (value) => Math.round(Number(value) || 0)
    : (value) => clampScreen(value, screen);
  const x0 = clamp(x * s - left);
  const y0 = clamp(y * s - top);
  const x1 = clamp((x + w) * s + right);
  const y1 = clamp((y + h) * s + bottom);
  return `{${x0},${y0},${x1},${y1},${flags}}`;
}

function rectValue(box, screen, align = "center", pad = 0, alignV = "center", opts = null) {
  const a = align === "left" ? "left" : align === "right" ? "right" : "hcenter";
  const v = alignV === "top" ? "top" : alignV === "bottom" ? "bottom" : "vcenter";
  const p = Math.max(0, Math.round(Number(pad) || 0));
  const grow = p > 0 ? (a === "left" ? { left: p } : a === "right" ? { right: p } : null) : null;
  return rectValueFlags(box, screen, `${a}|${v}`, grow, opts);
}

/* FX-2681（站长：控件槽/步数/心率数字装到手表上缩小非常多）：
   实测 500 份官方/转换归档：所有动态读数 `*_rect` 的高度都**等于字模帧高**、宽度 = 最多位数 × 帧宽
   （例：SUGAR ELITE 390 `control_step_rect` 105×30、字模帧 22×30；`step_rect` 78×29、帧 16×29）。
   我们手绘稿的 rect 以前直接拿编辑器盒子（高≈1.3×字号，比帧高多出 50%+、宽又不够最大位数），
   固件按 rect 排版/缩放时字就被压小。这里把「随包生成字库」的读数 rect 收成与官方同一套
   帧格：高 = 帧高、宽 = 最大位数 × 帧宽；锚点（left/right/hcenter、top/vcenter/bottom）沿用原盒子，
   所以预览里文字的落点不变。源包/模板透传的 rect（importSrc、非 studio 字库）一个字节不动。 */
const NUMERIC_MAX_DIGITS = {
  steps: 5, calories: 5, heartRate: 3, battery: 3, floors: 2, elevation: 5,
  temperature: 3, exercise: 4, complication: 5,
};
export function fitStudioNumericRectBox(box, font, fontMetrics, screen, align = "center", alignV = "center", metric = "") {
  if (!box || !font || !font.folderId || !(fontMetrics instanceof Map)) return box;
  if (!Object.prototype.hasOwnProperty.call(NUMERIC_MAX_DIGITS, String(metric || ""))) return box;
  const value = String(font.value || "");
  if (!value.startsWith("studio\\")) return box;
  const meter = fontMetrics.get(value) || fontMetrics.get(`studio\\${String(font.folderId || "")}`);
  const frameW = Number(meter?.w) || 0;
  const frameH = Number(meter?.h) || 0;
  if (!(frameW > 0) || !(frameH > 0)) return box;
  const px = Number(screen) > 0 ? Number(screen) / 800 : 1;
  if (!(px > 0)) return box;
  const fw = frameW / px;
  const fh = frameH / px;
  const digits = Math.max(1, Number(NUMERIC_MAX_DIGITS[metric]) || 1);
  const w = fw * digits;
  const h = fh;
  const x = Number(box.x) || 0;
  const y = Number(box.y) || 0;
  const bw = Math.max(0, Number(box.w) || 0);
  const bh = Math.max(0, Number(box.h) || 0);
  const a = align === "left" ? "left" : align === "right" ? "right" : "hcenter";
  const v = alignV === "top" ? "top" : alignV === "bottom" ? "bottom" : "vcenter";
  const nx = a === "left" ? x : a === "right" ? x + bw - w : x + (bw - w) / 2;
  const ny = v === "top" ? y : v === "bottom" ? y + bh - h : y + (bh - h) / 2;
  return { ...box, x: nx, y: ny, w, h };
}

/* 2026-12-27：随包字库的 rect 必须与固件实际贴图尺寸一致，不能「只按编辑器盒子」直接写。
   实测（最新草稿 未命名表盘.zip，390）：中文星期字模帧 123×40，编辑器盒子 86×52，
   预览按自然尺寸居中画 115×40（允许溢出盒子）；固件拿到 86×52 的 rect 会把整张标签帧
   等比压进 86 宽 ⇒ 星期只剩 0.70×，字变矮、上下边内缩，正是「表上比浏览器字小、位置差一点」。
   日期数字/电量同理：电量 3 位需要 3×帧宽（17×3=51），编辑器盒子 44 宽不够就会压小。
   规则：只处理随包生成的 studio\\ 字库；rect 收成与 `fitStudioNumericRectBox` 同一套帧格
   —— 宽 = 帧宽 × 位数、高 = 帧高，锚点（left/right/hcenter、top/vcenter/bottom）沿用原盒子。
   这样固件 1:1 贴帧，预览里「整组标签中心在盒心」的落点不变。 */
export function fitStudioFontRectBox(box, fontValue, fontMetrics, screen, align = "center", alignV = "center", digits = 1) {
  if (!box || !(fontMetrics instanceof Map)) return box;
  const value = String(fontValue || "");
  /* 只处理随包生成的 studio\f_* 字库；内置官方字库 studio\df_* 的 rect 继续走原盒子口径，
     否则包侧按 config rect 渲染会和预览逐像素对不上（G43）。 */
  if (!value.startsWith("studio\\f_")) return box;
  const meter = fontMetrics.get(value);
  const frameW = Number(meter?.w) || 0;
  const frameH = Number(meter?.h) || 0;
  if (!(frameW > 0) || !(frameH > 0)) return box;
  const px = Number(screen) > 0 ? Number(screen) / 800 : 1;
  if (!(px > 0)) return box;
  const n = Math.max(1, Number(digits) || 1);
  const w = (frameW / px) * n;
  const h = frameH / px;
  const x = Number(box.x) || 0;
  const y = Number(box.y) || 0;
  const bw = Math.max(0, Number(box.w) || 0);
  const bh = Math.max(0, Number(box.h) || 0);
  const a = align === "left" ? "left" : align === "right" ? "right" : "hcenter";
  const v = alignV === "top" ? "top" : alignV === "bottom" ? "bottom" : "vcenter";
  const nx = a === "left" ? x : a === "right" ? x + bw - w : x + (bw - w) / 2;
  const ny = v === "top" ? y : v === "bottom" ? y + bh - h : y + (bh - h) / 2;
  return { ...box, x: nx, y: ny, w, h };
}

/* FX-1337（方案 A）：太阳页跟随源模板直通时，只带这些 chart_* 键；
   几何值按「目标屏 / 源模板屏」缩放，图标/颜色/字体目录原样保留。 */
const SUN_CHART_KEYS = [
  "chart_bg", "chart_pos", "chart_bar_mask", "chart_bar_mask_pos",
  "chart_bar_nodata_mask", "chart_bar_nodata_mask_pos",
  "chart_item3_bg", "chart_item3_bg_pos", "chart_item3_mask", "chart_item3_mask_pos",
  "chart_point_icon", "chart_colon_icon", "chart_dgree_icon", "chart_negasign_icon", "chart_percent_icon",
  "chart_bar_width", "chart_bar_interval",
  "chart_selected_bar_color", "chart_unselected_bar_color",
  "chart_curves_upper_color", "chart_curves_lower_color", "chart_curves_width",
  "chart_rect",
  "chart_sun_icon", "chart_sun_icon_pos",
  "chart_sun_angle_icon", "chart_sun_angle_icon_pos", "chart_sun_angle_rect", "chart_sun_angle_font",
  "chart_sunrise_icon", "chart_sunrise_icon_pos", "chart_sunset_icon", "chart_sunset_icon_pos",
  "chart_sunrise_font", "chart_sunrise_hour_rect", "chart_sunrise_minute_rect",
];

/* FX-1365：月亮页源模板直通要带的键（本机 official-0e1fe2e040a0b60a.zip 实测）。
   只写源模板里真的存在且非空的键；不造月相/曲线/遮罩素材。 */
const MOON_CHART_KEYS = [
  "chart_bg", "chart_pos", "chart_bar_mask", "chart_bar_mask_pos",
  "chart_bar_nodata_mask", "chart_bar_nodata_mask_pos",
  "chart_point_icon", "chart_colon_icon", "chart_dgree_icon", "chart_negasign_icon", "chart_percent_icon",
  "chart_bar_width", "chart_bar_interval",
  "chart_selected_bar_color", "chart_unselected_bar_color",
  "chart_curves_upper_color", "chart_curves_lower_color", "chart_curves_width",
  "chart_rect",
  "chart_moon_icon", "chart_moon_icon_pos",
  "chart_moonrise_icon", "chart_moonrise_icon_pos", "chart_moonset_icon", "chart_moonset_icon_pos",
  "chart_moonrise_font", "chart_moonrise_hour_rect", "chart_moonrise_minute_rect",
  "chart_moon_percent_icon", "chart_moon_percent_icon_pos", "chart_moon_percent_rect", "chart_moon_percent_font",
];

function scaleChartGeometry(key, value, k) {
  const text = String(value || "").trim();
  if (!text.startsWith("{")) return value;
  if (/_rect$/.test(key)) {
    const m = /^\{(-?\d+),(-?\d+),(-?\d+),(-?\d+)(?:,([^}]+))?\}$/.exec(text);
    if (!m) return value;
    const nums = [m[1], m[2], m[3], m[4]].map((n) => Math.round(Number(n) * k));
    return `{${nums.join(",")}${m[5] ? `,${m[5]}` : ""}}`;
  }
  if (/_pos$/.test(key)) {
    const m = /^\{(-?\d+),(-?\d+)\}$/.exec(text);
    if (!m) return value;
    return `{${Math.round(Number(m[1]) * k)},${Math.round(Number(m[2]) * k)}}`;
  }
  return value;
}

function scaleChartScalar(key, value, k) {
  if (!["chart_bar_width", "chart_bar_interval", "chart_curves_width"].includes(key)) return value;
  return String(Math.max(1, Math.round(Number(value) * k)));
}


/** 内置字号：01 大 / 02 中 / 03 小（载体 config 就是这么用的）。 */
function builtinFont(type, style, screen) {
  const px = (Number(style?.fontSize) || 0) * (screen / 800);
  const ratio = screen > 0 ? px / screen : 0;
  if (ratio >= 0.10) return "01";
  if (ratio >= 0.06) return "02";
  if (type === "date" || type === "battery") return "03";
  return ratio >= 0.045 ? "02" : "03";
}

function defaultsFor(type) {
  return DESIGN_TYPE_DEFAULTS[type] || { binding: {}, style: {}, box: { x: 200, y: 200, w: 400, h: 120 } };
}

function componentBox(component, type) {
  const b = component?.box;
  if (b && [b.x, b.y, b.w, b.h].every((v) => Number.isFinite(Number(v)))) return b;
  return defaultsFor(type).box;
}

/**
 * G34K：把 ParityScene 换回 800 的整数盒再乘 `px` 会带 1e-7 级浮点误差
 * （416：88.99999992 / 280：201.499999997）。在半像素边界上 Math.round 会少 1，
 * 预览（直接用整数目标盒）就与包内差 1px。这里只吸附“本来就在整数上”的值，
 * 不做新的取整 —— 非整数的盒（历史数据）保持原样。
 */
function snapScenePx(value) {
  const near = Math.round(value);
  return Math.abs(value - near) <= 1e-6 ? near : value;
}

function boxPxOf(box, px) {
  return {
    x: snapScenePx((Number(box?.x) || 0) * px), y: snapScenePx((Number(box?.y) || 0) * px),
    w: snapScenePx((Number(box?.w) || 0) * px), h: snapScenePx((Number(box?.h) || 0) * px),
  };
}

/**
 * FX-1363：勾了「显示图标」时，固件 rect 用**图标右边**的文字盒（与预览/烘焙同一份几何）。
 * 设备 px 里算（图标的 +2px 与间距都是设备像素），再换回 800 母版交给 `rectValue`。
 */
function textBoxAfterMetricIcon(box, style, screen) {
  const px = Number(screen) > 0 ? Number(screen) / 800 : 1;
  const boxPx = boxPxOf(box, px);
  /* FX-1383：固件 rect 的让位宽度也固定为默认图标槽 —— 图标缩放/移动不改变数字的 rect，
     与预览同一口径（图标默认大小仍在槽内，不会压住数字）。 */
  const slot = metricIconSlot(boxPx);
  const text = textBoxAfterIcon(boxPx, slot, { scale: px });
  return { x: text.x / px, y: text.y / px, w: text.w / px, h: text.h / px };
}

/* ---------------- 组件字体：自定义字库 > 内置 01/02/03 ---------------- */

/** `__aod` 是**编译期压暗副本**的后缀（源包 AODconfig 的目录名也是这个形状）。 */
const AOD_FONT_SUFFIX = "__aod";
const stripAodSuffix = (value) => String(value || "").replace(/__aod$/, "");

/**
 * FX-1169：组件用哪个字体目录。
 * `style.fontId` 指向设计包 `assets/fonts/<fontId>/`；星期/月份标签用
 * `<fontId>__week` / `<fontId>__month`。没有字库时退回载体模板的 01/02/03。
 * 返回 `{ value, folderId }`：`value` 直接写进 config（反斜杠路径）。
 *
 * FX-1680：**亮屏只用非 `__aod` 字模。** `__aod` 是我们要给息屏用的压暗副本；
 * 源包的亮屏 config 一旦指向 `studio\x__aod`，导入后 fontId 就可能带着这个后缀，
 * 再原样发给亮屏 = 亮屏用的是息屏那套（而且 AOD 分支还会拼成 `__aod__aod`）。
 * 所以亮屏先按去掉后缀的基础字模找，找到了就用它；AOD 分支才允许 `__aod`。
 */
/* FX-1727：导入稿的源字库目录（`recovered/group-05`）。同分辨率发布时优先照写，
   让 config 的 `*_font` 与源包逐字节一致（非「原件直出」的编辑稿也尽量保留）。 */
const SOURCE_FONT_DIRS = new Map();
/* FX-1728：当前编译的源包分辨率（同分辨率时 AOD 也可直接引用源字库目录）。 */
let CURRENT_SOURCE_SCREEN = 0;
/* 2026-12-16 · FX-2622：本次设计包根目录随包的源素材（仅 compileDesignPackageToCoros 一次同步执行期间有效）。 */
let CURRENT_PACKAGE_EXTRA_DIRS = new Set();
let CURRENT_PACKAGE_EXTRA_FILES = new Set();
function packageHasSourceDir(dir) {
  const rel = String(dir || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  return Boolean(rel && CURRENT_PACKAGE_EXTRA_DIRS.has(rel));
}
function packageHasSourceFile(rel) {
  const name = String(rel || "").replace(/\\/g, "/").replace(/^\.?\//, "").replace(/^\/+/, "");
  return Boolean(name && CURRENT_PACKAGE_EXTRA_FILES.has(name));
}

function resolveComponentFont(component, role, fallbackType, style, screen, fonts, fontsUsed, aod = false, language = "", options = {}) {
  /* FX-1520w：导入稿的息屏有**自己那套字模**（源包 AODconfig 的目录），
     直接用它、不追加 __aod（也就不会被二次压暗）。 */
  if (aod && role === "digits") {
    /* FX-2622：导入稿 AOD 自己的字模目录（例如大迫杰完美版的镂空字 recovered/group-27）
       在设计包根目录随包带来时，同分辨率直接写源目录；以前只查 assets/fonts 的压暗副本，
       结果息屏从镂空字变成了亮屏实心字的暗色副本。 */
    const aodSrcDir = String(style?.aodFont?.sourceDir || "").trim();
    if (aodSrcDir && Number(CURRENT_SOURCE_SCREEN) === Number(screen) && packageHasSourceDir(aodSrcDir)) {
      return { value: aodSrcDir.replace(/\//g, "\\").replace(/\\+$/, ""), folderId: "" };
    }
    const aodId = stripAodSuffix(String(style?.aodFontId || "").trim());
    if (/^[A-Za-z0-9_-]{1,64}$/.test(aodId)) {
      const aodFrames = fonts && fonts.get(aodId);
      if (aodFrames && aodFrames.size) {
        fontsUsed.add(aodId);
        return { value: `studio\\${aodId}`, folderId: aodId };
      }
    }
  }
  const id = String(component?.style?.fontId || "").trim();
  const baseId = stripAodSuffix(id);
  /* 亮屏：基础字模优先（`f_x__aod` → `f_x`）；AOD：原样（下面的 folderId 再补一次后缀时也不会叠）。 */
  const fontIds = !aod && baseId !== id ? [baseId, id] : [id];
  for (const rawId of fontIds) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(rawId)) continue;
    const candidates = role === "week"
      ? [language ? `${rawId}__week_${language}` : "", `${rawId}__week`]
      : role === "month"
        ? [language ? `${rawId}__month_${language}` : "", `${rawId}__month`]
        : role === "battery"
          ? [`${rawId}__battery`]
          : [rawId];
    for (const candidate of candidates) {
      if (!candidate) continue;
      const frames = fonts && fonts.get(candidate);
      if (!frames || !frames.size) continue;
      /* AOD 用同字形的压暗副本：固件对 `_font_color` 的处理在带色字模上不可靠，
         直接给一张 0.55 暗度的字库，息屏亮度和亮屏一致可控。 */
      const candidateBase = aod ? stripAodSuffix(candidate) : candidate;
      const folderId = aod ? `${candidateBase}${AOD_FONT_SUFFIX}` : candidate;
      fontsUsed.add(folderId);
      const srcDir = String(component?.style?.officialFont?.sourceDir || "").trim();
      if (srcDir && !aod) SOURCE_FONT_DIRS.set(folderId, srcDir);
      return { value: `studio\\${folderId}`, folderId };
    }
  }
  /* 没有自定义字库：优先用**源模板自己的字体目录**（转换/恢复包常见
     `recovered\group-*`，它们根本没有 01/02/03）。 */
  if (options.sourceBuiltinValue && isBuiltinFontRef(options.sourceBuiltinValue)) {
    return { value: String(options.sourceBuiltinValue).trim(), folderId: "" };
  }
  if (options.fallback && options.baseLayoutPresent !== false) {
    const fallback = String(options.fallback);
    /* FX-1726：模板的星期/月份字库可能只存在于**另一个布局**（如 800 有、390 没有）。
       目标布局里找不到这个目录、浏览器也没发帧 ⇒ 不引用它，退到内置 `df_week/df_month`；
       否则产物会指向悬空目录，表上整块缺字。 */
    const rel = fallback.replace(/\\/g, "/").replace(/^studio\//, "");
    const dirs = options.baseAssetDirs;
    let missing = false;
    if (dirs instanceof Set) {
      const inBase = dirs.has(rel) || dirs.has(`studio/${rel}`) || dirs.has(`recovered/${rel}`)
        || [...dirs].some((d) => d.endsWith(`/${rel}`));
      const inFonts = fonts instanceof Map && fonts.get(rel);
      missing = !inBase && !inFonts;
    }
    if (!missing) return { value: aod ? fallback : stripAodSuffix(fallback), folderId: "" };
  }
  const builtin = builtinFont(fallbackType, style, screen);
  const allowed = options.allowBuiltin !== false
    && (!(options.builtinCodes instanceof Set) || options.builtinCodes.has(builtin));
  if (allowed) return { value: builtin, folderId: "" };
  const defaultFolder = options.defaultFolder === "auto" ? `df_${builtin}` : String(options.defaultFolder || "");
  if (defaultFolder) return { value: `studio\\${defaultFolder}`, folderId: "" };
  return { value: builtin, folderId: "" };
}

/**
 * FX-1191：这个字体目录的画布比可见墨迹多扩了多少边（设备 px）。
 * 键是字号 id（浏览器导出时写在 `fonts[].pad`），AOD 副本沿用同一份。
 */
function padForFontValue(value, fontPad) {
  if (!(fontPad instanceof Map)) return 0;
  const raw = String(value || "");
  if (!raw.startsWith("studio\\")) return 0;
  const id = raw.slice("studio\\".length).replace(/__aod$/, "");
  const pad = Number(fontPad.get(id));
  return Number.isFinite(pad) && pad > 0 ? Math.round(pad) : 0;
}

/** 把「设备 px」的扩边表换算到另一档分辨率（800 预览树用）。 */
function scalePadMap(fontPad, factor) {
  if (!(fontPad instanceof Map)) return fontPad;
  const f = Number(factor);
  if (!Number.isFinite(f) || f <= 0 || f === 1) return fontPad;
  const out = new Map();
  for (const [id, pad] of fontPad) out.set(id, Math.max(0, Math.round((Number(pad) || 0) * f)));
  return out;
}

/** 发布请求里的 `fontPad`（字库 id → 扩边量，设备 px）→ Map；坏值一律丢弃。 */
function normalizeFontPad(raw) {
  const map = new Map();
  if (!raw || typeof raw !== "object") return map;
  const entries = raw instanceof Map ? raw.entries() : Object.entries(raw);
  for (const [id, pad] of entries) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(id))) continue;
    const n = Number(pad);
    if (!Number.isFinite(n) || n <= 0) continue;
    map.set(String(id), Math.min(64, Math.round(n)));
  }
  return map;
}

/** `#RRGGBB` → `0xRRGGBB`，按 factor 变暗（AOD）。 */
function colorValue(style, factor = 1) {
  const hex = hex6(style?.color);
  if (!hex) return "";
  if (factor >= 1) return hex;
  /* G34H：与预览 AOD 黑层同一份逐通道取整（FirmwareTone.scaleHex）。 */
  return firmwareColor(`#${hex.slice(2)}`, factor);
}

/* ---------------- config.txt 生成 ---------------- */

/**
 * 设计稿 → config.txt 文本。
 * @param {{design:object, screen:number, staticMode?:boolean, mode?:"normal"|"aod",
 *          fonts?:Map<string, Map<string, Buffer>>, aodOpacity?:Map<string, number>}} input
 * @returns {{text:string, warnings:string[], fontsUsed:Set<string>}}
 */
export function buildCorosConfig({
  design, screen, staticMode = false, mode = "normal", fonts = null, aodOpacity = null, fontMetrics = null, templateFonts = null, fontPad = null, baseStudioDirs = null,
  baseLayoutPresent = true, baseAssetDirs = null, verbatimConfig = false, preservedAodBgIconValue = undefined,
  baseTargetConfigText = "",
} = {}) {
  /* FX-1273：三类层投影成组件后再编（幂等；没有三类层时原样返回）。
     CLINK-G13：设计时主题也在这一层解析，预览与发布读的是同一份。 */
  design = applyThemeToDesign(withProjectedLayers(design));
  const s = Number(screen) > 0 ? Number(screen) : 390;
  const warnings = [];
  const fontsUsed = new Set();
  const aod = mode === "aod";
  /* FX-1520r：息屏覆盖层里**显式给了颜色**的组件不再走 0.55 压暗 ——
     原包 AODconfig 的颜色本身就是压过一次的结果，再乘一次就比原包暗。 */
  const aodExplicitColor = new Set((aod && Array.isArray(design?.modeOverrides?.aod?.components) ? design.modeOverrides.aod.components : [])
    .filter((item) => item && typeof item.id === "string" && item.style && /^#[0-9a-f]{6}$/i.test(String(item.style.color || "")))
    .map((item) => item.id));
  const bg = design?.background || {};
  /* FX-1520u：控件槽原点 —— 源包把 control_* 存成"相对 rect_control1_pos 的偏移"。
     我们保留同一个原点、control_* 也保持相对 ⇒ 这一类键可以跟源包**逐字节相同**
     （语义也一致；以前写 {0,0}+绝对，能跑但字节不同）。 */
  const importSrc = design?.importMeta?.sourceConfig || null;
  /* 2026-12-28（错位修复）：编辑稿（verbatim=false）编译到某机型时，若底稿里本来就有该机型
     的目录，未改动过的固件组件应沿用**目标机型源 config 的原值**，不要拿 800 母版重新取整。
     800 与 390 原本就常常差 1px（宝宝.zip：hour y 800=175、390=86；175×390/800→85）；
     以前任何一次编辑都会把全表重算，安装后整表悄悄位移/字模缩水。 */
  const parseKeyMap = (text) => {
    const map = new Map();
    for (const line of String(text || "").split(/\r?\n/)) {
      const m = /^\s*\[([^\]]+)\]\s*=(.*)$/.exec(line);
      if (m && !map.has(m[1])) map.set(m[1], String(m[2]).trim());
    }
    return map;
  };
  const baseTargetValues = parseKeyMap(baseTargetConfigText);
  const pairFromMap = (map, key) => {
    const raw = map.get(key);
    if (raw === undefined) return null;
    const m = /^\{\s*(-?\d+)\s*,\s*(-?\d+)\s*\}$/.exec(raw);
    return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
  };
  const source800Values = Number(importSrc?.screen) === 800
    ? parseKeyMap(aod ? importSrc?.aodText : importSrc?.text) : null;
  /* FX-1727：每次编译重新收集「生成字库 id → 源包目录」；同分辨率时把 `*_font` 换回源目录。 */
  SOURCE_FONT_DIRS.clear();
  CURRENT_SOURCE_SCREEN = Number(importSrc?.screen) || 0;
  const applySourceFontDirs = (text) => {
    if (!importSrc || !SOURCE_FONT_DIRS.size) return text;
    if (Number(importSrc.screen) !== Number(screen)) return text;
    const swapped = new Set();
    const out = String(text || "").split(/\r?\n/).map((line) => {
      const m = /^\s*(\[[^\]]+_font\])\s*=\s*studio\\([A-Za-z0-9._-]+)\s*$/.exec(line);
      if (!m) return line;
      /* FX-1727：时间层的时/分/秒**高位与低位可能是两套不同源字库**，我们的一个组件
         只有一个字模槽，写回其中之一会让另一段缺帧 ⇒ 时间层不换，保持我们生成的 10 帧。 */
      if (/^\[time_/.test(m[1])) return line;
      const dir = SOURCE_FONT_DIRS.get(m[2]);
      if (!dir) return line;
      swapped.add(m[2]);
      const value = String(dir).replace(/\//g, "\\");
      return `${m[1]}=${value}`;
    });
    /* 换回源目录后，这一档不再引用我们生成的副本 ⇒ 别把它写进包（否则就是“多余素材”）。 */
    for (const id of swapped) fontsUsed.delete(id);
    return out.join("\n");
  };
  /* FX-1720（站长 2026-11-30）：「导进去什么样，导出来什么样」——
     源包**真的写过**的键，清理循环绝不发空；只有源包没有的键才允许被清掉。
     这样「没勾某个指标」仍然只清模板残留，不会把原包自己的键吞掉。 */
  const escapedKey = (key) => String(key).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const sourceHasKey = (key) => {
    const text = String(aod ? (importSrc?.aodText || "") : (importSrc?.text || ""));
    /* 没有源 config 原文（老稿/测试夹具）：无从判断，按「允许」处理（不改变原有行为）。 */
    if (!text) return true;
    return new RegExp(`\\[${escapedKey(key)}\\]`, "m").test(text);
  };
  /* FX-1725：颜色键只在源包本来就有（或手绘稿）时写 —— 不给导入稿凭空补颜色。 */
  const colorKeyAllowed = (key) => !importSrc || sourceHasKey(key);
  /* FX-1688：源包的 `watchface_id` 保留（与 CorosLink 同口径）；没有/形状不对才回默认。 */
  const sourceWatchfaceId = String((aod && importSrc?.aodWatchfaceId) || importSrc?.watchfaceId || "").trim();
  const watchfaceIdValue = /^(?:0x[0-9a-f]+|\d+)$/i.test(sourceWatchfaceId) ? sourceWatchfaceId : "0x00000029";
  /* G44：自定义位图字库的帧**已经带颜色**（浏览器导出时就是按 style.color 画的像素）。
     再写同一个 `_font_color` 会让固件第二次上色 ⇒ 预览亮、表上暗（彩色字模矩阵实测）。
     手绘稿给白色（恒等）；导入稿保留源包键值（字节对等优先）。 */
  const fontTintColor = (color, fontValue, source) => {
    if (!color) return "";
    if (source) return color;
    const raw = String(fontValue || "");
    if (!raw.startsWith("studio\\")) return color;
    const id = raw.slice("studio\\".length);
    if (!(fonts instanceof Map)) return color;
    return (fonts.get(id) || fonts.get(stripAodSuffix(id))) ? "0xFFFFFF" : color;
  };
  /* FX-1520y：坐标类键（`*_pos` / 图标位置）在**导入稿**里照抄源值 ——
     源包真的会写负坐标（实测 {-13,21}、{-1,-1}），固件也认，以前被我们夹成 0 ⇒ 字节对不上。
     手绘稿仍夹 0（避免用户把层拖出屏外后坐标变负）。 */
  const posFloor = importSrc ? (value) => value : (value) => Math.max(0, value);
  /* FX-1520y：AOD 自己写的坐标键（源包 px）→ 目标屏 px。 */
  const aodPosSrc = (importSrc && importSrc.aodPos) || null;
  const aodPosPx = (key) => {
    if (!aod || !aodPosSrc) return null;
    const point = aodPosSrc[key];
    if (!point || !Number.isFinite(Number(point.x)) || !Number.isFinite(Number(point.y))) return null;
    const k = srcScreen > 0 ? s / srcScreen : 1;
    return { x: Math.round(Number(point.x) * k), y: Math.round(Number(point.y) * k) };
  };
  const srcScreen = Number(importSrc?.screen) || 0;
  const srcOrigin = aod
    ? (importSrc?.aodControlOrigin || importSrc?.controlOrigin || null)
    : (importSrc?.controlOrigin || null);
  const originScale800 = srcScreen > 0 ? 800 / srcScreen : 0;
  const originTargetScale = srcScreen > 0 ? s / srcScreen : 0;
  const origin800 = srcOrigin && originScale800
    ? { x: Math.round(Number(srcOrigin.x) * originScale800), y: Math.round(Number(srcOrigin.y) * originScale800) }
    : { x: 0, y: 0 };
  const originTarget = srcOrigin && originTargetScale
    ? { x: Math.round(Number(srcOrigin.x) * originTargetScale), y: Math.round(Number(srcOrigin.y) * originTargetScale) }
    : { x: 0, y: 0 };
  /* FX-2627：源 config 原文值读取（同一屏编辑态保留源键名/源值时复用）。 */
  const sourceTextValue = (key) => {
    if (!importSrc) return null;
    const text = String(aod ? (importSrc.aodText || "") : (importSrc.text || ""));
    if (!text) return null;
    const escaped = String(key).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const hit = new RegExp(`^[ \\t]*\\[${escaped}\\][ \\t]*=[ \\t]*([^\\r\\n]*)`, "m").exec(text);
    return hit ? hit[1].trim() : null;
  };
  const sourceExistingFileValue = (key) => {
    if (!importSrc) return "";
    const value = sourceTextValue(key);
    if (!value) return "";
    const rel = value.replace(/\\/g, "/").replace(/^\.?\//, "");
    if (!rel) return "";
    if (srcScreen === s) {
      if (templateFonts?.available instanceof Set) {
        const full = `watchface_${s}x${s}/${rel}`;
        if (!templateFonts.available.has(full) && ![...templateFonts.available].some((name) => name.startsWith(`${full}/`))) {
          /* 设计源包根目录随包的源素材（recovered/group-*）会被 compile 复制/缩放到目标布局，
             同屏同样可用；不再因为底包模板没列它就把源冒号/源字库判丢。 */
          if (!packageHasSourceFile(rel) && !packageHasSourceDir(rel)
            && ![...CURRENT_PACKAGE_EXTRA_FILES].some((name) => name.startsWith(`${rel}/`))) return "";
        }
      }
      return value;
    }
    /* R2：跨分辨率也保留源素材（240→390 冒号/图标/语言字库）——
       只要设计包根目录带着这份文件/目录，copy 循环会按目标比例重采样并放进目标布局。 */
    if (packageHasSourceFile(rel) || packageHasSourceDir(rel)
      || [...CURRENT_PACKAGE_EXTRA_FILES].some((name) => name.startsWith(`${rel}/`))) return value;
    if (templateFonts?.available instanceof Set) {
      const full = `watchface_${s}x${s}/${rel}`;
      if (templateFonts.available.has(full) || [...templateFonts.available].some((name) => name.startsWith(`${full}/`))) return value;
      /* 底包是源分辨率归档（240→390）时，源布局里的元素会被 copy 阶段按比例搬到目标布局。 */
      const sourceFull = srcScreen > 0 ? `watchface_${srcScreen}x${srcScreen}/${rel}` : "";
      if (sourceFull && (templateFonts.available.has(sourceFull)
        || [...templateFonts.available].some((name) => name.startsWith(`${sourceFull}/`)))) return value;
    }
    return "";
  };
  /** 把母版坐标的盒子换成"相对控件原点"的（没有原点就是原样）。 */
  const controlBox = (box) => (!origin800.x && !origin800.y
    ? box
    : { ...box, x: (Number(box?.x) || 0) - origin800.x, y: (Number(box?.y) || 0) - origin800.y });
  /* FX-1520y：导入稿照抄源包的写法（有些官方包写 5 位 `0x00000`），手绘稿用标准 6 位。 */
  const bgColor = (() => {
    const own = hex6(bg.color) || "0x000000";
    const raw = importSrc && importSrc.bgColorRaw ? String(importSrc.bgColorRaw) : "";
    if (raw && normColorHex(raw) === normColorHex(own)) return raw;
    return own;
  })();
  /* FX-1199：AOD 可以有自己的底色；没配专属底色仍强制黑底（OLED 省电的既有口径）。 */
  const aodBgColor = aod ? (() => {
    const own = hex6(design?.modeOverrides?.aod?.background?.color) || "0x000000";
    /* FX-1520y：息屏背景色也照抄源包写法（5 位十六进制的那些）。 */
    const raw = importSrc && importSrc.aodBgColorRaw ? String(importSrc.aodBgColorRaw) : "";
    if (raw && normColorHex(raw) === normColorHex(own)) return raw;
    return own;
  })() : null;
  /* 2026-12-01：背景 PNG 已经由 `coverPng()` 按 zoom/offset **裁切烘焙**成 screen×screen，
     这里再写一次 offset 会把同一段位移应用第二次 —— 预览（只烘焙一次）与实际表盘不一致：
     背景被整体挪走、露出底色，鸭子/数字错位（站长实拍 390 包：pos {-47,-64}）。
     所以生成配置一律写 {0,0}；只有 verbatim 源包配置才保留它自己的 background_icon_pos。 */
  const bgOffset = "{0,0}";
  /* FX-1968：官方包的表盘元键（12/24 小时、指针层、默认主题色）决定固件行为，
     重编译不能丢。以前 `/^watchface_/` 一律不进「未建模」清单 ⇒ 导出直接消失。 */
  const sourceMetaValue = (key) => {
    const text = String((aod ? importSrc?.aodText : importSrc?.text) || "");
    if (!text) return null;
    const hit = new RegExp(`^\\[${String(key).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]=([^\\r\\n]*)`, "m").exec(text);
    return hit ? hit[1].trim() : null;
  };
  const metaLines = [];
  if (!aod) {
    for (const key of ["watchface_time_format", "watchface_point_layer"]) {
      const value = sourceMetaValue(key);
      if (value !== null && value !== "") metaLines.push(`[${key}]=${value}`);
    }
  }
  const sourceThemeColor = aod ? null : sourceMetaValue("watchface_default_theme_color");
  /* FX-2627/FX-2668：编辑态源包息屏背景（原始 AODconfig 的 background_icon，如 recovered\group-26\00.png
     或 AODbg.png）在用户没改息屏背景时原样沿用；改过息屏壁纸（aod_bg_photo / dataUri / 非 aod_bg_import）
     才按 Link 的口径写 `studio\aod_background\00.png`。 */
  const preservedAodBgIcon = (() => {
    if (!aod) return "";
    if (preservedAodBgIconValue !== undefined) return String(preservedAodBgIconValue || "");
    return importAodBackgroundIcon({ design, screen: s, importSrc, templateFonts });
  })();
  const lines = [
    `// ${aod ? "AOD" : "R12-b"} generated from design.json`,
    `[background_icon_pos]=${bgOffset}`,
    `[background_icon]=${aod ? (preservedAodBgIcon || AOD_BACKGROUND_LINK_CONFIG_VALUE) : "background.png"}`,
    `[bg_color]=${aod ? aodBgColor : bgColor}`,
    `[watchface_id]=${watchfaceIdValue}`,
    /* FX-1520y：主题色开关照抄源包（实测官方包一律写 1；我们以前硬写 0；空值也照发）。 */
    `[watchface_theme_color_off]=${importSrc && importSrc.themeColorOffRaw !== undefined ? importSrc.themeColorOffRaw : (aod ? 1 : 0)}`,
    ...(aod ? [] : ["[watchface_thmb_icon]=thmb.png"]),
    ...metaLines,
    /* FX-1496：MIP 机型的主题色（0–13）—— 写进 config 后由编译器放进 header flags 高 4 位。
       FX-1968：源包真的写过这个键时照抄（0 也要保留）；手绘稿才按设计里选的主题色写。 */
    ...(aod ? []
      : sourceThemeColor !== null && sourceThemeColor !== ""
        ? [`[watchface_default_theme_color]=${sourceThemeColor}`]
        : design.watchThemeColor === undefined || design.watchThemeColor === null || design.watchThemeColor === ""
          ? []
          : [`[watchface_default_theme_color]=${themeIndex(design.watchThemeColor)}`]),
    /* FX-106b / bincompiler：control_* 键被 rect_control1_pos gate 住，漏了等于没写。 */
    /* FX-1520u：控件槽原点照抄源包（control_* 家族的值保持"相对它"的形式）。 */
    /* FX-1520x：AODconfig 里写了空的原点 = 息屏没有控件槽，照发空值。
       FX-2627：同一屏编辑态且源 config 本来没有 rect_control1_pos 时不凭空补一行
       （CorosLink 只在源 config 上改被编辑的键；空白模板不该多出这个键）。 */
    ...(importSrc && srcScreen === s && sourceTextValue("rect_control1_pos") === null
      ? []
      : [aod && importSrc && importSrc.aodControlOriginBlank
        ? "[rect_control1_pos]="
        : `[rect_control1_pos]={${originTarget.x},${originTarget.y}}`]),
  ];
  /* FX-1706（站长 2026-11-29 真机验证）：息屏背景**不再占用 `arc_cut_icon`**。
     旧做法（FX-1368/1369）把 AODbg.png 塞进这个「挖空图」键：普通息屏能显示，
     但**睡眠模式**把这张不透明整屏图当顶层遮罩 ⇒ 所有元素被盖住
     （站长实测：同一个包息屏正常、睡眠模式只剩背景）。
     对照包（同一份包只删掉 arc_cut 两行）装上后：睡眠模式的元素全部回来、息屏也正常。
     ⇒ AOD 背景只写 `background_icon`（官方 W336 包同款写法），模板自带的挖空图原样保留。
     官方归档里 119 份用到 arc_cut_icon 的包，引用的都是 69–94% 透明的挖空图，
     没有一份拿整屏照片占这个键 —— 这也印证了它本来就不是「背景图」通道。 */
  /* FX-1496：原生精灵动画的三个键（**只在亮屏**；固件永不给息屏播）。
     坐标是 800 母版坐标 ⇒ 按屏幕分辨率缩放，与其它组件同一套口径。
     ⚠ 只能写一次：纯烘焙（staticMode）与常规两条返回路径都会调用它。 */
  let animationEmitted = false;
  const emitAnimationKeys = () => {
    if (animationEmitted || aod) return;
    animationEmitted = true;
    const anim = design?.animation;
    if (!anim?.enabled || !Array.isArray(anim.frames) || !anim.frames.length) return;
    const problem = animationProblem(anim);
    if (problem) { warnings.push(`动画：${problem}（这个包不会带动画）`); return; }
    const values = animationConfigValues(anim, s / 800);
    for (const [key, value] of Object.entries(values)) lines.push(`[${key}]=${value}`);
  };
  emitAnimationKeys();
  if (staticMode) return { text: applySourceFontDirs(`${lines.join("\n")}\n`), warnings, fontsUsed };

  /* G34E：编译只认 ParityScene。设计包是 800，场景按**编辑器 466 口径**算 ——
     与预览用同一个 master，目标盒只在 scene 里取整一次（同一个 design 的预览/编译逐项相等）。
     换回 800 只供下游既有的字库/样式缩放；盒子不再单独做第二套换算。 */
  /* FX-1685：源包本身就是 800 母版（`importMeta.sourceConfig.screen === 800`）时，
     不要再走 `toEditorCoords` 的 466 取整再放回 800 —— 那一趟会丢 1px，
     而且与「导入 800 完整设计」的清晰度目标相反。直接以 800 为 scene master。 */
  const authoringNative = Boolean(importSrc && Number(importSrc.screen) === 800);
  const sceneDesign = authoringNative ? design : toEditorCoords(design);
  const scene = buildParityScene(sceneDesign, {
    target: s,
    mode: aod ? "aod" : "bright",
    ...(authoringNative ? { master: { width: 800, height: 800 } } : {}),
  });
  const designById = new Map((Array.isArray(design?.components) ? design.components : [])
    .map((component) => [String(component?.id || ""), component]));
  const boxBackToAuthoring = 800 / s;
  /* 目标盒是整数；换回 800 时保留 6 位小数，避免 X*800/s*s 的浮点误差把 .5 边界推到另一侧
     （否则 rect/pos 会在半像素处少 1，且与 scene 不一致）。 */
  const roundBack = (value) => Math.round(value * 1e6) / 1e6;
  const components = [];
  for (const layer of scene.layers) {
    /* 显隐与层序以 scene 为唯一口径（含隐藏组 / remix 替换 / AOD 覆盖）。 */
    if (!layer.visible) continue;
    const component = designById.get(layer.id);
    if (!component) continue;
    components.push({
      ...component,
      box: {
        x: roundBack(layer.box.x * boxBackToAuthoring),
        y: roundBack(layer.box.y * boxBackToAuthoring),
        w: roundBack(layer.box.w * boxBackToAuthoring),
        h: roundBack(layer.box.h * boxBackToAuthoring),
      },
    });
  }
  const used = new Set();
  /* FX-1176：COROS 的固件键是**全局唯一**的（时间一套、日期每部件一套、指标每类一套）。
     两个组件抢同一组键时，后一个会被 COROS「第一次出现生效」的规则整组吞掉 ——
     以前是静默的，预览却两个都画。这里按组件 id 记账，最后一次性点名。 */
  const keyOwner = new Map();
  const collisions = new Map();
  let activeId = "";
  /* FX-1366：多图表页共用的「页面框/背景/柱遮罩/曲线」键。
     不同 chart_page 各写一次是**预期**（固件只有一个 chart_rect），不能当成键冲突刷警告；
     值仍以第一次写入为准。 */
  const chartSharedKeys = new Set([
    "chart_pos", "chart_rect", "chart_bg", "chart_bg_pos",
    "chart_bar_mask", "chart_bar_mask_pos", "chart_bar_nodata_mask", "chart_bar_nodata_mask_pos",
    "chart_bar_width", "chart_bar_interval", "chart_selected_bar_color", "chart_unselected_bar_color",
    "chart_curves_upper_color", "chart_curves_lower_color", "chart_curves_width",
    "chart_point_icon", "chart_colon_icon", "chart_dgree_icon", "chart_negasign_icon", "chart_percent_icon",
    "chart_item3_bg", "chart_item3_bg_pos", "chart_item3_mask", "chart_item3_mask_pos",
  ]);
  /* FX-1176：control_* 是**互斥控件槽**（CorosLink 的 complication）——
     同一时刻只显示一个。设计里同时放多个，表上只会出现其中一个，
     以前这里是静默的，预览却把每个都画出来 ⇒ 必须点名。 */
  const controlMetrics = [];
  /* FX-1638（S24）：本次编译真正写了哪些语言的 control_*_date_*（用于把没选的语言发空）。 */
  const controlDateWrittenLangs = new Set();
  const emit = (key, value) => {
    if (used.has(key)) {
      const owner = keyOwner.get(key) || "";
      if (owner && activeId && owner !== activeId && !collisions.has(activeId) && !chartSharedKeys.has(key)) {
        collisions.set(activeId, { key, owner });
      }
      return;
    }
    used.add(key);
    keyOwner.set(key, activeId);
    lines.push(`[${key}]=${value}`);
  };

  /* FX-1343 / FX-1344：配置图标替换（负号 / 值冒号 / 天气双值分隔）。
     只有**当前设计确有该类型**且启用且有替换才写新值；
     停用/无替换不写（mergeTemplateConfig 会保留模板值）。不新增任何位置键；
     天气分隔符只用 fields.mjs 里已有的 `weather_temp_separator_icon_pos`。 */
  const configAssets = configAssetPlan(design, { screen: s, templateFonts, fallbackColon: controlColonFallback(design, s, templateFonts) });
  for (const item of configAssets.items) {
    if (item.action !== "replace") continue;
    emit(item.key, item.value);
    if (item.positionKey && item.positionValue) {
      emit(item.positionKey, item.positionValue);
      if (item.positionSource === "derived") {
        warnings.push(`${item.key}: 源模板没有 ${item.positionKey}，这次按最低/最高温两个盒子的交界推算（${item.positionValue}）；真机观感未确认。`);
      }
    }
  }

  /* FX-1370（站长 2026-11-19）：息屏前景层 —— 只服务 AOD 的整屏装饰。
     走**既有的** `time_center_polygon_icon1` + `time_center_pos`（官方包先把 801×801
     全屏图锚在屏心的先例）；不新增固件键，亮屏一个字节都不写。 */
  /* FX-1533（站长 2026-11-25 真机实测）：`time_center_polygon_icon2` + `time_center_pos`
     在**亮屏**也能把整张图盖在时间/日期上面 —— 这一条推翻了我们之前"图片永远盖不住文字"的判断，
     以实测为准。息屏继续用 icon1（站长同一次实测确认有效）。
     ⚠ 两个键都是**固件的图片位**，不是烘焙层：它们画在所有固件文字之后。 */
  const brightForegroundId = !aod ? String(design?.foreground?.imageId || "") : "";
  if (brightForegroundId) {    emit("time_center_polygon_icon2", "Fg.png");
    emit("time_center_pos", `{${Math.round(s / 2)},${Math.round(s / 2)}}`);
    const templateIcon2 = String(templateFonts?.centerIcon2 || templateFonts?.centerCap?.icon2 || "").trim();
    if (templateIcon2) {
      warnings.push(`前景图：已替换轴心装饰（源模板的 time_center_polygon_icon2 = ${templateIcon2} 不再生效）；前景图只有用这个键才能盖在最上层。`);
    }
    const offCenterAnalogBright = (design?.components || [])
      .filter((c) => c && c.type === "analog" && c.visible !== false)
      .some((c) => {
        const box = componentBox(c, "analog");
        const cx = Math.round(((Number(box.x) || 0) + (Number(box.w) || 0) / 2) * s / 800);
        const cy = Math.round(((Number(box.y) || 0) + (Number(box.h) || 0) / 2) * s / 800);
        return cx !== Math.round(s / 2) || cy !== Math.round(s / 2);
      });
    if (offCenterAnalogBright) {
      warnings.push("前景图：和指针时钟共用 time_center_pos —— 前景按屏心定位，指针轴心也会落在屏心（指针盒子中心不在屏心）。");
    }
  } else if (!aod && !verbatimConfig && String(templateFonts?.centerIcon2 || "").trim()) {
    /* FX-1835（站长 2026-12-03：「我这份包哪里加入过这些东西，我完全没放过」）：
       新做的稿子没有亮屏前景图，**不能**继承底稿模板的屏心装饰（`time_center_polygon_icon2`）——
       以前它靠 base config 合并在表上凭空出现一张图。显式写空 = 不放图。
       导入后没编辑过的稿子（verbatim）仍然按源包原样保留。
       FX-2627：导入源包同一屏且源 config 的 icon2 指向真实存在的文件（例如 416 指针表把
       盖片放在该键）时保留源值，不把源表盘自己的装饰清掉。 */
    const keepCenter2 = sourceExistingFileValue("time_center_polygon_icon2");
    emit("time_center_polygon_icon2", keepCenter2 || "");
  }
  const aodForegroundId = aod ? String(design?.modeOverrides?.aod?.foreground?.imageId || "") : "";
  if (aodForegroundId) {
    emit("time_center_polygon_icon1", "AODfg.png");
    emit("time_center_pos", `{${Math.round(s / 2)},${Math.round(s / 2)}}`);
    /* FX-1760（站长 2026-12-01 真机截图）：息屏前景层占的是**屏心整块**。
       源包常把另一张装饰图写在 `time_center_polygon_icon2`（同一个 time_center_pos）——
       它是固件的第二个图片位，会跟我们新写的前景**同时画出来**（站长见到源模板的
       「Now or Never」剪影压在图上）。icon2 在息屏必须显式关掉（空值 = 不放图）。 */
    emit("time_center_polygon_icon2", "");
    /* 源模板已经有轴心装饰（icon1）⇒ 会被我们替换：明确告警，不静默毁掉原厂图。 */
    const templateIcon1 = String(templateFonts?.centerIcon1 || "").trim();
    if (templateIcon1) {
      warnings.push(`息屏前景层：已替换轴心装饰（源模板的 time_center_polygon_icon1 = ${templateIcon1} 不再生效）；前景层只有用这个键才能盖在最上层。`);
    }
    const templateIcon2 = String(templateFonts?.centerIcon2 || templateFonts?.centerCap?.icon2 || "").trim();
    if (templateIcon2) {
      warnings.push(`息屏前景层：源模板的第二个屏心装饰（time_center_polygon_icon2 = ${templateIcon2}）已关闭 —— 否则它会跟前景图叠在一起。`);
    }
    /* 指针时钟也用 time_center_pos：前景按屏心锚定，指针轴心会被一起挪到屏心。 */
    const offCenterAnalog = (design?.components || [])
      .filter((c) => c && c.type === "analog" && c.visible !== false)
      .some((c) => {
        const box = componentBox(c, "analog");
        const cx = Math.round(((Number(box.x) || 0) + (Number(box.w) || 0) / 2) * s / 800);
        const cy = Math.round(((Number(box.y) || 0) + (Number(box.h) || 0) / 2) * s / 800);
        return cx !== Math.round(s / 2) || cy !== Math.round(s / 2);
      });
    if (offCenterAnalog) {
      warnings.push("息屏前景层：和指针时钟共用 time_center_pos —— 前景按屏心定位，指针轴心也会落在屏心（指针盒子中心不在屏心）。");
    }
  } else if (aod && !verbatimConfig && (String(templateFonts?.centerIcon1 || "").trim() || String(templateFonts?.centerIcon2 || "").trim())) {
    /* FX-1835：新做的稿子**没有**息屏前景图 ⇒ 不能继承底稿模板的屏心装饰（AODfg / 第二张图）。
       站长真机看到的「息屏明明没设置却有一张骷髅图」就是这条：`time_center_polygon_icon1`
       被 base 的 AODconfig 补回来了。显式写空 = 不放图；导入未编辑的稿子（verbatim）仍然保留源包。 */
    const keepIcon1 = sourceExistingFileValue("time_center_polygon_icon1");
    const keepIcon2 = sourceExistingFileValue("time_center_polygon_icon2");
    emit("time_center_polygon_icon1", keepIcon1 || "");
    emit("time_center_polygon_icon2", keepIcon2 || "");
  }

  /* FX-1840（站长 2026-12-03：「现在做表盘时间都是错的」）：
     设计里**没有指针时钟**时，底稿模板的 `time_hour_icon / time_minute_icon / time_second_icon`
     会被 `mergeTemplateConfig` 原样补回 ⇒ 数字表上叠出两根指针（看起来就是"时间错了"）。
     这里显式写空把它们关掉；`time_center_pos` 只在既没指针、也没前景图时才清。
     导入稿（有 `importMeta.sourceConfig`）不参与这条：源包自己的指针/轴心是它的原样，
     逐字节保留（FX-1520y 的官方包 AOD 轴心 `{400,400}` 就是被误清的）；
     导入后没编辑过的稿子（verbatim）同样按源包保留。 */
  {
    const fromImport = Boolean(design?.importMeta) || Boolean(importSrc);
    const hasAnalog = (design?.components || []).some((c) => c && c.type === "analog" && c.visible !== false);
    if (!hasAnalog && !verbatimConfig && !fromImport) {
      for (const key of ["time_hour_icon", "time_minute_icon", "time_second_icon"]) emit(key, "");
      if (!brightForegroundId && !aodForegroundId) emit("time_center_pos", "");
    }
  }

  const opacityOf = (c) => {
    if (!aod) return 1;
    const value = aodOpacity instanceof Map ? aodOpacity.get(String(c?.id)) : undefined;
    if (value !== undefined) return Math.max(0, Math.min(1, Number(value) || 0));
    return Number.isFinite(c?.opacity) ? Math.max(0, Math.min(1, c.opacity)) : 1;
  };

  const addDatePart = (part, box, fontFor, color, align, alignV = "center", family = "", langStyle = null, langs = DATE_LANGS, rectDigits = 2) => {
    /* 设计包叫 weekday，COROS config 叫 week（真实键：english_date_week_rect）。 */
    const corosPart = part === "weekday" ? "week" : part;
    for (const lang of langs) {
      /* FX-1520q：源包若是 selectable 控件槽家族，键名要带 control_ 前缀（没有 _font_color）。 */
      const prefix = `${family === "control" ? "control_" : ""}${lang === "english" ? "english" : lang}`;
      const fontValue = typeof fontFor === "function" ? fontFor(lang) : fontFor;
      /* INK-031247 R2：所有动态字模都是固定边界精灵（格内裁切效果），不再扩格，
       因此 rect / `_pos` 一律不做旧 `fontPad` 补偿。 */
      const pad = 0;
      /* FX-1520u：源包逐语言各写一份 rect / 颜色 ⇒ 有就照抄（以前所有语言共用主语言那一份）。 */
      /* FX-1520x：plain 与 control 两族各有自己的逐语言 rect/颜色，按本组件族取。 */
      const rectTable = family === "control" && langStyle?.langRectsControl && typeof langStyle.langRectsControl === "object"
        ? langStyle.langRectsControl
        : (langStyle?.langRects && typeof langStyle.langRects === "object" ? langStyle.langRects : null);
      const colorTable = family === "control" && langStyle?.langColorsControl && typeof langStyle.langColorsControl === "object"
        ? langStyle.langColorsControl
        : (langStyle?.langColors && typeof langStyle.langColors === "object" ? langStyle.langColors : null);
      const langRect = rectTable ? rectTable[lang] : null;
      const langColor = colorTable ? colorTable[lang] : "";
      const langBox0 = langRect && langRect.zero ? { ...langRect, w: 0, h: 0 } : langRect;
      const langBox = family === "control" ? controlBox(langBox0) : langBox0;
      const mainBox = family === "control" ? controlBox(box) : box;
      const rectKey = `${prefix}_date_${corosPart}_rect`;
      const fontKey = `${prefix}_date_${corosPart}_font`;
      const srcRectVal = importSrc && srcScreen === s ? sourceTextValue(rectKey) : null;
      const srcFontVal = importSrc && srcScreen === s ? sourceTextValue(fontKey) : null;
      /* FX-2627：同一屏编辑态只写源 config 本来就有的语言键；源包写成空值的语言保持空值，
         不把缺失语言补成默认字库（W331 模板 korean/russian 本来没有、thai 等声明为空）。 */
      if (importSrc && srcScreen === s) {
        if (srcRectVal === null && srcFontVal === null) continue;
        if (srcRectVal === "") emit(rectKey, "");
        if (srcFontVal === "") emit(fontKey, "");
        /* 两边都是源包声明的空值：保留空键即可（颜色等声明由模板空键合并保留）。 */
        if (srcRectVal === "" && srcFontVal === "") continue;
      }
      /* FX-1520y：导入稿 = 源包原值照发（含越界的历史值）；手绘稿仍夹在屏内。 */
      const rectOpts = importSrc ? { verbatim: true } : null;
      /* FX-1520y：源包把这一种语言的 rect 写成空值（隐藏该语言）或写坏了（缺括号）——
         分别照发空值 / 原样照抄。 */
      const langBlank = langStyle && langStyle.langRectBlank && langStyle.langRectBlank[lang] === true;
      const langRaw = langStyle && langStyle.langRectRaw ? langStyle.langRectRaw[lang] : "";
      /* FX-1520y：坏矩形的"原样照抄"只在这一层**没被编辑过**时成立（否则用户挪过位置还按旧值写）。 */
      const rawGuard = langStyle && langStyle.langRawGuard && typeof langStyle.langRawGuard === "object" ? langStyle.langRawGuard : null;
      const guardOk = !rawGuard
        || (Math.abs(Number(box.x) - Number(rawGuard.x)) < 0.01 && Math.abs(Number(box.y) - Number(rawGuard.y)) < 0.01
          && Math.abs(Number(box.w) - Number(rawGuard.w)) < 0.01 && Math.abs(Number(box.h) - Number(rawGuard.h)) < 0.01);
      if (langBlank) {
        emit(`${prefix}_date_${corosPart}_rect`, "");
      } else if (langRaw && guardOk && !aod && Math.abs(s - srcScreen) < 0.5) {
        /* 坏矩形只在**亮屏**照抄：息屏有自己的 AODconfig 矩形，不能被亮屏的坏值盖掉。 */
        emit(`${prefix}_date_${corosPart}_rect`, String(langRaw));
      } else {
      /* 2026-12-27：星期/月份是**整张标签帧**（7/12 帧，每帧宽各不相同语言不同），
         日期数字是 1–2 位。用目标分辨率下的真实帧尺寸（星期/月份按语言各取各的帧）
         检查 rect：盒子比帧小就按原锚点外扩到刚好装下，装得下则原样不动。
         否则固件会把标签/数字压进小 rect，表上就比预览小一圈。 */
      const useLangBox = langRect && Number.isFinite(Number(langRect.x)) && Number.isFinite(Number(langRect.w));
      const rawRectBox = useLangBox ? langBox : mainBox;
      const rectAlign = useLangBox ? (langRect.align || align) : align;
      const rectAlignV = useLangBox ? (langRect.alignV || alignV) : alignV;
      const fittedRectBox = fitStudioFontRectBox(rawRectBox, fontValue, fontMetrics, s, rectAlign, rectAlignV, rectDigits);
      const rect = rectValue(fittedRectBox, s, rectAlign, pad, rectAlignV, rectOpts);
      emit(`${prefix}_date_${corosPart}_rect`, rect);
      }
      /* FX-2627：导入源包同屏的 AOD 日期语言字库（例如 416 AOD 用 recovered/group-28..36）
         源 config 已有且文件在包里时保留源目录，不用亮屏字库目录覆盖。 */
      const sourceFontKeep = importSrc && srcFontVal ? sourceExistingFileValue(fontKey) : "";
      /* R2：源语言字库目录（recovered/group-*）存在时，亮屏/AOD、同屏/跨屏都保留；
         只有用户明确换了生成字库（studio\f_* / studio\zipfont_*）才让新字库接管。 */
      const generatedCustomFont = /^studio\\(?:f_|zipfont_)/i.test(String(fontValue || ""));
      const finalFontValue = sourceFontKeep && (aod || !generatedCustomFont)
        ? sourceFontKeep
        : fontValue;
      emit(`${prefix}_date_${corosPart}_font`, finalFontValue);
      /* FX-1520s：control 家族的**日期**确实有 `_font_color` 字段（fields.mjs 1244/1276/1308…），
         所以这里照写；只有 control 的**指标槽**（hr/step/kcal…）没有颜色键。 */
      const langColorValue = langColor ? colorValue({ color: langColor }, 1) : "";
      /* FX-1520x：源包把这层（或这一种语言）的颜色写成空值 ⇒ 编译也不填，别硬写白色。 */
      const langColorUnset = langStyle && typeof langStyle === "object"
        && ((langStyle.langColorUnset && langStyle.langColorUnset[lang] === true) || langStyle.colorUnset === true);
      /* FX-1720：控件槽家族**没有颜色键**（54 份含 control 日期的官方包实测 0 个 `_font_color`）。 */
      if (family === "control") continue;
      const dateColorKey = `${prefix}_date_${corosPart}_font_color`;
      if (!colorKeyAllowed(dateColorKey)) continue;
      if (langColorValue) emit(dateColorKey, fontTintColor(langColorValue, fontValue, importSrc));
      else if (color && !langColorUnset) emit(dateColorKey, fontTintColor(color, fontValue, importSrc));
    }
  };

  /* FX-1288：指针时钟 —— 轴心 + 三张手部 PNG（AOD 只给时/分针）。
     固件绕每张图**中心**旋转；图片由浏览器按目标分辨率烘好、随包放在 `hands/`。 */
  const addAnalog = (c) => {
    const box = componentBox(c, "analog");
    const px = screen / 800;
    /* G34J：轴心用**取整后的盒边**取中（与预览 `round(box.x + w/2)` 同一值）。
       直接对浮点盒中心取整会在 .5 边界偏 1（实测 167 vs 168）。 */
    const left = Math.round((Number(box.x) || 0) * px);
    const right = Math.round(((Number(box.x) || 0) + (Number(box.w) || 0)) * px);
    const top = Math.round((Number(box.y) || 0) * px);
    const bottom = Math.round(((Number(box.y) || 0) + (Number(box.h) || 0)) * px);
    const cx = Math.round((left + right) / 2);
    const cy = Math.round((top + bottom) / 2);
    /* FX-1299：文件名与「有没有中心盖片 / AOD 单独手部」全部由 analogHandPlan 决定
       （发布侧用同一个计划去准备 PNG，两边名字不会各算一套）。 */
    const plan = analogHandPlan(c, aod ? "aod" : "normal");
    const aodCenter = aodPosPx("time_center_pos");
    emit("time_center_pos", aodCenter ? `{${aodCenter.x},${aodCenter.y}}` : `{${cx},${cy}}`);
    /* FX-2627：导入稿的手部帧若来自源包（importRole 标记）且源 config 同屏指向存在的源文件，
       保留源键值（416 真实包：time_second_icon / time_center_polygon_icon2 = recovered\group-09/10\00.png），
       不改成我们生成的 hands/*.png（那样会让源表盘的指针/盖片文件被替换）。 */
    const fromSourceHand = (slot) => Boolean(slot?.source?.importRole);
    if (plan.hour) emit("time_hour_icon", fromSourceHand(plan.hour) && sourceExistingFileValue("time_hour_icon") || plan.hour.file);
    if (plan.minute) emit("time_minute_icon", fromSourceHand(plan.minute) && sourceExistingFileValue("time_minute_icon") || plan.minute.file);
    if (!aod && plan.second) emit("time_second_icon", fromSourceHand(plan.second) && sourceExistingFileValue("time_second_icon") || plan.second.file);
    /* V2-12：固件叠放中心层 1（minute 之上、second 之下）。只在亮屏写，息屏 icon1 保留前景语义。 */
    if (!aod && plan.center1) emit("time_center_polygon_icon1", fromSourceHand(plan.center1) && sourceExistingFileValue("time_center_polygon_icon1") || plan.center1.file);
    /* 中心盖片：关掉就不写这个键（也不再发 cap.png）。 */
    if (plan.cap) emit("time_center_polygon_icon2", fromSourceHand(plan.cap) && sourceExistingFileValue("time_center_polygon_icon2") || plan.cap.file);
  };

  const addTime = (c) => {
    const d = defaultsFor("time");
    const b = { ...(d.binding || {}), ...(c.binding || {}) };
    const style = { ...(d.style || {}), ...(c.style || {}) };
    const factor = opacityOf(c);
    if (factor <= 0) return;
    const box = componentBox(c, "time");
    const font = resolveComponentFont(c, "digits", "time", style, s, fonts, fontsUsed, aod, "", {
      fallback: templateFonts?.digits, defaultFolder: "auto", builtinCodes: templateFonts?.builtin,
      sourceBuiltinValue: templateFonts?.sourceBuiltin?.digits,
    });
    /* 自定义字模已经压暗成 __aod 副本，`_font_color` 不再二次压暗（避免亮度被乘两次）；
       内置 01/02/03 是白色蒙版，仍靠 `_font_color` 压暗。 */
    const color = colorValue(style, aod && !font.folderId && !aodExplicitColor.has(String(c.id)) ? AOD_DIM_FACTOR * factor : 1);
    if (!font.folderId && String(style.fontFamily || "").trim()) {
      warnings.push(`${c.id}: 字体 ${style.fontFamily} 没有随包上传为位图字库，表上使用模板/内置字体`);
    }
    const part = b.part === "hours" || b.part === "minutes" || b.part === "seconds" ? b.part : "hourMinute";
    /* FX-1170：时间槽按字模实测宽度排，不再按盒宽均分。
       字模来自设计包（自定义字库）或底包 `01/02/03`，所以每个数字的宽度是真实的。 */
    const metric = fontMetrics instanceof Map ? fontMetrics.get(font.value) : null;
    const slots = part === "hourMinute" ? (b.showSeconds ? 6 : 4) : 2;
    const align = alignOf(style);
    const px = screen / 800;
    const boxPx = boxPxOf(box, px);
    /* INK-031247 R2：时间字模与所有动态字模一样是固定边界精灵 —— 描边/阴影/发光
       已经由 GlyphEngine 在帧内裁切（`watchfaceLayerRequiresFixedSpriteBounds`），
       不再扩格、不再把每个槽位坐标减 effectPad。槽宽 = 字模 PNG 宽。 */
    const effectPad = 0;
    /* FX-1177：**CorosLink 的口径**（buildSeparateTimeOverrides :4766-4778）——
       槽宽 = 字模 PNG 宽（不再按盒宽夹紧），整块在盒内居中，y 也居中。
       旧实现把格宽夹到 box/slots，盒子一窄就挤压字距，与表上对不上。 */
    const cellW = metric && metric.w > 0 ? Math.max(1, metric.w) : Math.max(1, boxPx.w / slots);
    const cellH = metric && metric.h > 0 ? Math.max(1, metric.h) : Math.max(1, boxPx.h);
    /* FX-1690（站长 2026-11-27：「用户网页上制作，安装出来完全不一样；时间布局全不一」）：
       时分合一那一层必须**给冒号留一条 gutter** —— 与预览 `colonGutter()` 同一算式
       （`max(2, round(格高 × 0.16))`）。固件把 `colon_icon` 夹在「时·低位右缘」与
       「分·高位左缘」之间，没有 gutter 时 4 个槽紧贴着排，冒号直接压在数字上、
       整体也比预览窄一格 ⇒ 预览「12:34」、表上「1234」还叠字。
       时分**拆成两层**时没有冒号（预览 colonAt = -1），不预留。 */
    const colonAt = part === "hourMinute" && b.hideColon !== true ? 2 : -1;
    const gutter = colonAt >= 0 ? Math.max(2, Math.round(cellH * 0.16)) : 0;
    /* FX-1998：字距（-0.35..0.25 × 字号）逐槽右移；与预览 `firmwareCellLayout` 同一算式。 */
    const tracking = Math.max(-0.35, Math.min(0.25, Number(style.letterSpacing) || 0));
    const trackingPx = Math.round((Number(style.fontSize) || 40) * px * tracking);
    const totalW = cellW * slots + trackingPx * Math.max(0, slots - 1) + gutter;
    const startX = align === "left" ? boxPx.x
      : align === "right" ? boxPx.x + boxPx.w - totalW
        : boxPx.x + (boxPx.w - totalW) / 2;
    /* 2026-12-27：纵向锚点与预览 `alignVStartY` 同一口径；以前固定居中，用户选 top/bottom 时表上会偏。 */
    const timeAlignV = alignVOf(style);
    const startY0 = timeAlignV === "top" ? boxPx.y
      : timeAlignV === "bottom" ? boxPx.y + boxPx.h - cellH
        : boxPx.y + (boxPx.h - cellH) / 2;
    if (startX - effectPad < 0 || startY0 - effectPad < 0) {
      warnings.push(`${c.id}: 时间块超出表盘边界（x=${Math.round(startX)}, y=${Math.round(startY0)}）；固件的 parsePos 会吞掉负号 ⇒ 位置会跑，建议把盒子放大或居中`);
    }
    const startY = Math.round(startY0);
    /* FX-1176：AM/PM 走**固件原生** am_icon / pm_icon / am_pm_icon_pos
       （CorosLink `buildAmPmOverrides` 同一套键：`studio\ampm\00.png` / `01.png`）。
       以前是把字面 "AM" 烘进背景 —— PM 时段表上还是 AM，是错的。
       字模由浏览器随包导出（`<fontId>__ampm`，00=AM / 01=PM）。 */
    if (b.showAmPmIcon) {
      const templateAmpm = templateFonts?.ampm;
      const baseId = String(style.fontId || "").trim();
      /* 帧表里存的是**非 AOD** 的 id；`__aod` 是编译期从同一份帧压暗出来的副本
         （与 resolveComponentFont 同一口径：先按 base 查，再把 __aod 拼进目录名）。 */
      const baseFolder = baseId ? `${baseId}__ampm` : "";
      const frames = baseFolder && fonts ? fonts.get(baseFolder) : null;
      const hasCustomAmpm = Boolean(frames && frames.size >= 2);
      /* FX-1192：官方字体没有 AM/PM 帧（官方表盘里它们是模板的单文件图标）。
         没有随包 `__ampm` 时回退模板图标；两者都没有才报「没随包上来」。 */
      const canUseTemplateAmpm = Boolean(templateAmpm?.am && templateAmpm?.pm);
      if (canUseTemplateAmpm && (!font.folderId || !hasCustomAmpm)) {
        /* FX-1182：模板字模模式直接用模板自带的 AM/PM 图标（单文件）。 */
        const size = templateFonts.ampmSize || { w: Math.round(38 * (screen / 800)), h: Math.round(20 * (screen / 800)) };
        const x = posFloor(Math.round(startX + totalW + 4 * (screen / 800)));
        const y = posFloor(Math.round(boxPx.y + (boxPx.h - size.h) / 2));
        emit("am_icon", templateAmpm.am);
        emit("pm_icon", templateAmpm.pm);
        emit("am_pm_icon_pos", `{${x},${y}}`);
      } else if (hasCustomAmpm) {
        const folderId = `${baseFolder}${aod ? "__aod" : ""}`;
        fontsUsed.add(folderId);
        const meter = fontMetrics instanceof Map ? fontMetrics.get(`studio\\${folderId}`) : null;
        const sizePx = Math.max(8, (Number(style.fontSize) || 40) * px * 0.5);
        const w = meter && meter.w > 0 ? meter.w : Math.round(sizePx * 1.4);
        const h = meter && meter.h > 0 ? meter.h : Math.round(sizePx * 1.2);
        const x = Math.max(0, Math.min(s - w, Math.round(startX + totalW + 4 * px)));
        const y = posFloor(Math.round(boxPx.y + (boxPx.h - h) / 2));
        emit("am_icon", `studio\\${folderId}\\00.png`);
        emit("pm_icon", `studio\\${folderId}\\01.png`);
        emit("am_pm_icon_pos", `{${Math.round(x)},${Math.round(y)}}`);
      } else {
        const folderId = baseFolder ? `${baseFolder}${aod ? "__aod" : ""}` : "";
        warnings.push(`${c.id}: AM/PM 字模没随包上来（${folderId || "fontId 缺失"}），这次表上不显示 AM/PM；刷新编辑器页面重发可恢复`);
      }
    }
    /* FX-1233：CorosLink `buildStaticSeparatorOverrides` 的口径 —— 固件冒号只有
       `colon_icon` 这个图标键（没有位置键），要“隐藏”就把它写成空值；
       独立冒号是**烘进背景**的文字层，位置由那一层自己控制。
       证据：CorosLink-0.1.76 watchfaceStudio.ts `buildStaticSeparatorOverrides`
       （`values.colon_icon = ""`）+ colon_icon 在 fields.mjs 里是单图 icon 键。
       没有证据的位置键不写。 */
    /* FX-2627：导入稿没有 source 的 colon_icon 键时，不凭空补一个空的 colon_icon
       （CorosLink 只改被编辑的键；空白键会让编辑态 config 多出源包没有的键）。
       有 importMeta 之外的普通设计稿仍保留 FX-1233 的「写空以关闭固件冒号」。 */
    /* FX-2627：导入稿同一屏且源 config 的 colon_icon 指向存在的源文件时保留源值
       （416 指针包：colon_icon=recovered\group-05\00.png；以前 hideColon 把源冒号清成空值）。
       没有源键才不凭空补空键（CorosLink 只改被编辑的键）。 */
    const colonKeep = sourceExistingFileValue("colon_icon");
    const colonAllowed = !importSrc || sourceHasKey("colon_icon");
    /* R2：源包有真实冒号素材时，无论 hideColon 与否都保留源图（跨屏也保留，
       copy 循环负责按目标分辨率缩放），不再被模板/空值覆盖。 */
    if (part === "hourMinute" && colonKeep) emit("colon_icon", colonKeep);
    if (part === "hourMinute" && b.hideColon === true) {
      if (!colonKeep && colonAllowed) emit("colon_icon", "");
    }
    /* FX-1339：时分拆成两层时，固件冒号也关掉；独立冒号层会烘进背景。 */
    if ((part === "hours" || part === "minutes") && b.hideColon === true) {
      if (colonKeep) emit("colon_icon", colonKeep);
      else if (colonAllowed) emit("colon_icon", "");
    }
    /* FX-1520q / FX-1520r：导入稿带着源包**每个槽位自己的坐标**（style.slotPos）——
       固件是逐槽贴图的，我们按字模宽均分会差几像素（秒最多差 40px）。
       亮屏与息屏各有一份：息屏那份由 AODconfig 抄进 modeOverrides 的 style.slotPos。 */
    const slotPos = style?.slotPos && typeof style.slotPos === "object" ? style.slotPos : null;
    /* FX-1680（站长 2026-11-27：「预览 22/34 正常，装到表上两个数字叠在一起」）：
       `slotPos` 只有 high / low **两档** —— 它描述的是「两位数字」（小时=十位+个位、
       分钟=十位+个位）。时分合一那一层是 4 个槽（或 6 个，带秒），2 档坐标根本
       描述不了 ⇒ 以前 index 2/3 又拿 high/low 一遍，**分钟直接落在小时头上**
       （预览 `explicitSlotAnchors` 在 count>2 时返回 null，所以预览是对的）。
       现在只有两位那两种情况才认 slotPos；4/6 槽一律按字模宽均分（与预览同一条判据）。 */
    const slotAnchors = slotPos && slots <= 2 ? slotPos : null;
    /* FX-1967（站长 2026-12-04）：时间层十位/个位在源包里常是**两套字库**。
       目标屏与源包同分辨率时，直接写回源目录（`recovered\group-26/27`），不再重烘
       成 `studio\f_c_time_*` —— 字形与源包逐字节一致；不同分辨率才退回重烘。 */
    /* R2：AOD 也有自己的十位/个位源字库（ImportCorosPackage 的 addAod 已按 AODconfig 记进
       override.style.slotFontDirs）；不再限定亮屏，否则息屏低位会退回高位那套 3 帧目录。 */
    const sourceSlotDirs = importSrc && Number(importSrc.screen) === Number(screen)
      && style?.slotFontDirs && typeof style.slotFontDirs === "object"
      ? style.slotFontDirs
      : null;
    const emitSlot = (key, index, level = "") => {
      const explicit = slotAnchors && level ? slotAnchors[level] : null;
      const hasExplicit = explicit && Number.isFinite(Number(explicit.x)) && Number.isFinite(Number(explicit.y));
      /* FX-1690：冒号以后的槽整体右移一条 gutter（与预览 `slotXAt()` 同一算式）。 */
      const shifted = colonAt >= 0 && index >= colonAt ? gutter : 0;
      /* FX-1191：槽位 = 墨迹格子的左上角；扩过边的帧再往左上挪回扩边量。 */
      /* 未改动的源槽位：沿用目标机型源 config 的原坐标（避免 800→390 二次取整少 1px）。 */
      const posKey = `${key}_pos`;
      const explicitAtSource800 = !aod && explicit && source800Values
        ? (() => {
          const src = pairFromMap(source800Values, posKey);
          return src && Number(src.x) === Number(explicit.x) && Number(src.y) === Number(explicit.y) ? src : null;
        })()
        : null;
      const keepTargetRaw = explicitAtSource800 && baseTargetValues.has(posKey)
        ? baseTargetValues.get(posKey) : null;
      const x = hasExplicit
        ? posFloor(Math.round(Number(explicit.x) * px + index * trackingPx))
        : posFloor(Math.round(startX + index * (cellW + trackingPx) + shifted));
      const y = hasExplicit ? posFloor(Math.round(Number(explicit.y) * px)) : posFloor(Math.round(startY));
      emit(posKey, keepTargetRaw !== null ? keepTargetRaw : `{${x},${y}}`);
      /* FX-1967：同分辨率 + 源包有这套字库 ⇒ 原目录直出（同一层 high/low 可以各写各的）。
         不同分辨率则引用浏览器按槽位烘出来的 `<fontId>__high|__low`（两套源字模不会串）。 */
      const reuseDir = part !== "hourMinute" && sourceSlotDirs && level
        ? String(sourceSlotDirs[level] || "").trim()
        : "";
      const slotFontId = !reuseDir && part !== "hourMinute" && level && font.folderId
        && style.slotFonts && typeof style.slotFonts === "object"
        && String(style.slotFonts[level]?.id || "").trim()
        && fonts instanceof Map
        && (fonts.get(`${font.folderId}__${level}`)?.size || 0) > 0
        ? `${font.folderId}__${level}`
        : "";
      if (slotFontId) fontsUsed.add(slotFontId);
      const fontValue = reuseDir || (slotFontId ? `studio\\${slotFontId}` : font.value);
      emit(`${key}_font`, fontValue);
      if (color && !style.colorUnset && colorKeyAllowed(`${key}_font_color`)) emit(`${key}_font_color`, fontTintColor(color, fontValue, importSrc));
    };
    /* 十位、个位都复用源目录时，这次就不需要重烘出来的时间字库了（不写进包）。 */
    if (part !== "hourMinute" && sourceSlotDirs && font.folderId
      && ["high", "low"].every((level) => String(sourceSlotDirs[level] || "").trim())) {
      fontsUsed.delete(font.folderId);
    }
    if (part === "hourMinute") {
      const names = b.showSeconds ? ["hour", "hour", "minute", "minute", "second", "second"] : ["hour", "hour", "minute", "minute"];
      const levels = b.showSeconds ? ["high", "low", "high", "low", "high", "low"] : ["high", "low", "high", "low"];
      for (let i = 0; i < slots; i += 1) emitSlot(`time_${names[i]}_${levels[i]}`, i, levels[i]);
    } else {
      /* FX-1176：COROS 的键是**单数**（time_hour_* / time_minute_* / time_second_*）；
         FX-1170 写成了 time_hours_*，BIN 编译器的字段表里没有这个键 ⇒ 单部件时间
         （只显示小时 / 只显示分钟 / 只显示秒）在表上**整块消失**。 */
      const singular = part === "hours" ? "hour" : part === "minutes" ? "minute" : "second";
      for (const [i, level] of ["high", "low"].entries()) emitSlot(`time_${singular}_${level}`, i, level);
    }
  };

  const addDate = (c) => {
    const d = defaultsFor("date");
    const b = { ...(d.binding || {}), ...(c.binding || {}) };
    const style = { ...(d.style || {}), ...(c.style || {}) };
    const factor = opacityOf(c);
    if (factor <= 0) return;
    const box = componentBox(c, "date");
    /* FX-1689：只有真正要画**数字**的日期部件才解析 digit 字模。
       星期 / 月份标签是 7/12 帧；以前无条件解析 digits 会把 7 帧字库登记成
       “数字字库”，校验器回 FONT_ASSETS_INCOMPLETE（真实包 SATISFY白底 实测），
       也让浏览器发布链误以为缺 10 帧。 */
    const datePart = b.showWeekday ? "weekday" : b.part;
    const dateLabels = b.monthFormat === "labels";
    const dateUsesDigits = datePart === "day"
      || datePart === "monthDay"
      || datePart === ""
      || datePart === undefined
      || (datePart === "month" && !dateLabels);
    const digitFont = dateUsesDigits
      ? resolveComponentFont(c, "digits", "date", style, s, fonts, fontsUsed, aod, "", {
        fallback: templateFonts?.day || templateFonts?.digits, defaultFolder: "auto", builtinCodes: templateFonts?.builtin, baseLayoutPresent, baseAssetDirs,
        sourceBuiltinValue: templateFonts?.sourceBuiltin?.dayDefault || templateFonts?.sourceBuiltin?.digits,
      })
      : { value: "", folderId: "" };
    const weekOptions = (language) => ({
      fallback: templateFonts?.weekByLanguage?.[language] || templateFonts?.week,
      allowBuiltin: false, defaultFolder: "df_week", baseLayoutPresent, baseAssetDirs,
      sourceBuiltinValue: templateFonts?.sourceBuiltin?.week?.[language] || templateFonts?.sourceBuiltin?.weekDefault,
    });
    const monthOptions = (language) => ({
      fallback: templateFonts?.monthByLanguage?.[language] || templateFonts?.month,
      allowBuiltin: false, defaultFolder: "df_month", baseLayoutPresent, baseAssetDirs,
      sourceBuiltinValue: templateFonts?.sourceBuiltin?.month?.[language] || templateFonts?.sourceBuiltin?.monthDefault,
    });
    /* FX-1520t：导入稿带着**每种语言各自的字库**（style.langFonts，源包实测 english/chinese 不同目录）。
       有就按语言各用各的（固件就是逐语言读一张表），没有才退回"一套字模打天下"。 */
    const langFontValue = (role, language) => {
      const table = style?.langFonts && typeof style.langFonts === "object" ? style.langFonts : null;
      const entry = table ? (table[role] && typeof table[role] === "object" ? table[role][language] : table[language]) : null;
      /* FX-2622：语言字模目录（recovered/group-17…）随设计包根目录带来时，同分辨率直接写源目录；
         否则会因为没有 assets/fonts 帧而掉回内置 df_week。 */
      const langSrcDir = String(entry?.sourceDir || "").trim();
      if (langSrcDir && packageHasSourceDir(langSrcDir)) {
        /* 同屏直接引用；跨屏时 copy 循环会把设计包根目录的源语言字库按目标分辨率重采样到目标布局。 */
        return langSrcDir.replace(/\//g, "\\").replace(/\\+$/, "");
      }
      const id = String(entry?.id || "").trim();
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return "";
      /* FX-1649：语言字库可能按「<id>__week_<lang>」或「<id>__week>」两种命名导出发上来；
         两种都认，**都没有帧就不写**（否则就是 `studio\zipfont_7__week 只有 0 帧`）。 */
      for (const base of [`${id}__${role}_${language}`, `${id}__${role}`]) {
        const folderId = `${base}${aod ? "__aod" : ""}`;
        const frames = fonts instanceof Map ? fonts.get(folderId) : null;
        /* 2026-12-15（对账补齐）：AOD 的 `__aod` 是编译期从亮屏基础字模压暗出来的副本，
           字体表里只有基础目录 `f_c_date_12__week`，没有 `__aod` 键。
           以前只查 folderId ⇒ AOD 星期字模落回默认 df_week（网页是 f_c_date_12__week__aod）。 */
        const baseFrames = aod && fonts instanceof Map ? fonts.get(base) : null;
        /* FX-1649：浏览器没发帧 ≠ 包里没有 —— 导入稿的语言字库就在它自己的底稿里，
           底稿有 `studio/<id>__week` 目录就照写（包内会一起拷过去）。两边都没有才放弃、
           交给默认解析，绝不写一个空目录把整单发布害死。 */
        const inBase = baseStudioDirs instanceof Set
          && (baseStudioDirs.has(`studio/${folderId}`) || (aod && baseStudioDirs.has(`studio/${base}`)));
        if ((!frames || !frames.size) && (!baseFrames || !baseFrames.size) && !inBase) continue;
        fontsUsed.add(folderId);
        return `studio\\${folderId}`;
      }
      return "";
    };
    const weekFontFor = (language) => langFontValue("week", language)
      || resolveComponentFont(c, "week", "date", style, s, fonts, fontsUsed, aod, language, weekOptions(language)).value;
    const labels = b.monthFormat === "labels";
    const monthFontFor = (language) => langFontValue("month", language)
      || resolveComponentFont(c, "month", "date", style, s, fonts, fontsUsed, aod, language, monthOptions(language)).value;
    /* 预览/校验只需要一个样本语言；真正写 config 时逐语言取各自字库。 */
    const sampleWeek = b.showWeekday || b.part === "weekday"
      ? resolveComponentFont(c, "week", "date", style, s, fonts, fontsUsed, aod, DEFAULT_DATE_LANGUAGE, weekOptions(DEFAULT_DATE_LANGUAGE))
      : digitFont;
    const sampleMonth = labels
      ? resolveComponentFont(c, "month", "date", style, s, fonts, fontsUsed, aod, DEFAULT_DATE_LANGUAGE, monthOptions(DEFAULT_DATE_LANGUAGE))
      : digitFont;
    const customFont = Boolean(digitFont.folderId || sampleWeek.folderId || sampleMonth.folderId);
    const color = colorValue(style, aod && !customFont && !aodExplicitColor.has(String(c.id)) ? AOD_DIM_FACTOR * factor : 1);
    const align = alignOf(style);
    const alignV = alignVOf(style);
    /* FX-1520q：日期也可能挂在 selectable 控件槽里（control_<lang>_date_*）。
       FX-2627：官方 AODconfig 从不写 control_*_date_*；但 416 等真实源包 AOD 用普通
       `<lang>_date_*` 键，导入稿的 AOD 覆盖沿用亮屏 keyFamily=control 时以前直接 return
       丢掉全部 AOD 日期；同屏源 AOD 真有普通 date 键时按普通家族输出。 */
    const aodPlainSourceDates = aod && importSrc && srcScreen === s
      && (sourceTextValue("english_date_day_font") !== null || sourceTextValue("english_date_week_font") !== null);
    const dateFamily = String(b.keyFamily || "") === "control" && !aodPlainSourceDates ? "control" : "";
    /* FX-1720：官方 AODconfig **0/296 份**有 `control_*_date_*`（296 份实测）⇒
       控件槽日期只写亮屏，息屏不写（以前会凭空多出十几个语言的 AOD 键）。 */
    if (aod && dateFamily === "control") {
      warnings.push(`${c.id}: 控件槽日期只写亮屏（296 份官方 AODconfig 都没有 control_*_date_*）`);
      return;
    }
    /* FX-1720（站长 2026-11-30）：只写**源包真的写过**的语言。
       以前 control 家族日期无条件写全部 16 种语言 ⇒ 产物里凭空多出上百个
       `control_<lang>_date_*` 键（实测一份包 AOD 多 174 个键）。
       源包没有的语言一律不写；手绘稿只用用户选的那一种。 */
    const sourceDateLanguages = () => {
      const text = String(aod ? (importSrc?.aodText || "") : (importSrc?.text || ""));
      if (!text) return [];
      return DATE_LANGS.filter((lang) => new RegExp(`^\\[control_${lang}_date_`, "m").test(text));
    };
    /* FX-1725：普通日期同理 —— 只写源包真的写过的语言（官方不写韩/俄，写全语言就是凭空扩键）。 */
    const sourcePlainDateLanguages = () => {
      const text = String(aod ? (importSrc?.aodText || "") : (importSrc?.text || ""));
      if (!text) return [];
      return DATE_LANGS.filter((lang) => new RegExp(`^\\[${lang}_date_`, "m").test(text));
    };
    const controlDateLangs = (() => {
      if (dateFamily === "control") {
        const present = sourceDateLanguages();
        if (present.length) return present;
        /* 手绘稿：只写用户选中的那一种（默认简体中文），不再十六种一起写。 */
        const chosen = String(b.language || DEFAULT_DATE_LANGUAGE);
        return DATE_LANGS.includes(chosen) ? [chosen] : [DEFAULT_DATE_LANGUAGE];
      }
      if (importSrc) {
        const present = sourcePlainDateLanguages();
        if (present.length) return present;
      }
      return null;
    })();
    if (labels && !sampleMonth.folderId) {
      warnings.push(`${c.id}: 月份 labels 用模板的星期/月份字模近似，逐像素不保证一致`);
    }
    const part = b.showWeekday ? "weekday" : b.part;
    const dateLangs = controlDateLangs || undefined;
    if (dateLangs) for (const l of dateLangs) controlDateWrittenLangs.add(l);
    if (part === "weekday") {
      addDatePart(part, box, weekFontFor, color, align, alignV, dateFamily, style, dateLangs, 1);
    } else if (part === "month") {
      addDatePart(part, box, labels ? monthFontFor : digitFont.value, color, align, alignV, dateFamily, style, dateLangs, labels ? 1 : 2);
    } else if (part === "day") {
      addDatePart(part, box, digitFont.value, color, align, alignV, dateFamily, style, dateLangs, 2);
    } else {
      /* monthDay（默认）与未知值：拆成 month + day，绝不发明一个不存在的单键。 */
      const half = Math.max(1, (Number(box.w) || 0) / 2);
      addDatePart("month", { ...box, w: half }, labels ? monthFontFor : digitFont.value, color, align, alignV, dateFamily, style, dateLangs, labels ? 1 : 2);
      addDatePart("day", { ...box, x: (Number(box.x) || 0) + half, w: half }, digitFont.value, color, align, alignV, dateFamily, style, dateLangs, 2);
      warnings.push(`${c.id}: date.part="${b.part || "monthDay"}" 已拆成 month + day 两个 COROS 元素`);
    }
  };

  /* FX-1246：图标集目录。只有浏览器真的把帧带上来了（fonts 里有这个 id），
     才写 `studio\<id>` 并登记 fontsUsed；否则退回模板路径或纯数字。 */
  const iconSetDir = (set, needFrames = 0) => {
    const id = String(set?.id || "").trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return "";
    const frames = fonts instanceof Map ? fonts.get(id) : null;
    if (!frames || !frames.size) return "";
    fontsUsed.add(id);
    const need = Number(needFrames) > 0 ? Number(needFrames) : (set?.kind === "weather" ? 41 : 1);
    if (frames.size < need) {
      warnings.push(`${id}: 图标集只有 ${frames.size} 帧（天气图标通常需要 41 帧）；缺少的天气状态在表上会空白。`);
    }
    return `studio\\${id}`;
  };

  /** FX-1350：设计里声明了夜间集合、而且浏览器确实带了帧过来。 */
  const hasNightFrames = (ref) => {
    const id = String(ref?.id || "").trim();
    if (!id || !(fonts instanceof Map)) return false;
    const frames = fonts.get(id);
    return Boolean(frames && frames.size);
  };

  /** 天气图标：`weather_icon_pos` + 日/夜目录。没有真实图标就不写（纯数字）。 */
  const addWeatherIcon = (c, style, box) => {
    if (used.has("weather_icon_pos")) return;
    const wantsIcon = c.binding?.showWeatherIcon === true;
    /* 同一份设计里只要有一个天气组件勾了图标，就由它出真实图标；
       其它温度组件不再抢着写不可见图标块（固件键第一次出现生效）。 */
    const anyEnabled = components.some((item) => item?.visible !== false && item?.binding?.showWeatherIcon === true);
    if (!wantsIcon && anyEnabled) return;
    const set = wantsIcon && style?.iconSet && style.iconSet.kind === "weather" ? style.iconSet : null;
    /* CLINK-G20：选了风格就读 `styles[style]` 的日/夜引用；没有则回退基础 day/night。 */
    const styleId = set ? weatherStyleOf(c) : "";
    const stylePair = styleId ? weatherStylePair(set, styleId) : null;
    const dayRef = stylePair?.day || set?.day || null;
    const nightRef = stylePair?.night || set?.night || null;
    const dayDir = wantsIcon ? (iconSetDir(dayRef) || templateFonts?.weatherDay || "") : "";
    /* FX-1350：夜间目录同样是 41 帧（本机导入的 id 走 studio\…）；没有夜间帧才退回模板 / 日间。 */
    const nightDir = wantsIcon ? (iconSetDir(nightRef, 41) || templateFonts?.weatherNight || dayDir) : "";
    /* V2-11：不再读取透明占位天气图标集；缺图只诊断，不写占位图。 */
    /* FX-1520n：导入的天气图标有**自己的绝对位置**（`style.iconAt`，来自 `weather_icon_pos`）；
        没有它才按「文字盒 + 图标偏移」推。左上角语义两者一致。 */
    const at = style?.iconAt && typeof style.iconAt === "object" ? style.iconAt : null;
    const iconPos = (px) => {
      const ax = at ? Number(at.x) : NaN;
      const ay = at ? Number(at.y) : NaN;
      const rawX = (Number.isFinite(ax) ? ax : (Number(box.x) || 0) + (Number(style?.iconOffsetX) || 0)) * px;
      const rawY = (Number.isFinite(ay) ? ay : (Number(box.y) || 0) + (Number(style?.iconOffsetY) || 0)) * px;
      const x = Math.round(rawX);
      const y = Math.round(rawY);
      /* 固件的 parsePos 会吞掉负号（见本文件时间块那条告警）⇒ 夹到 0，但**必须说清楚**：
         官方包里有图标故意压在屏幕外一点（实测 y=-8），夹回来等于把它往下挪了几像素。 */
      if (x < 0 || y < 0) {
        warnings.push(`${c.id}: 天气图标位置 (${x},${y}) 在屏幕外，已夹到 (${Math.max(0, x)},${Math.max(0, y)})——固件不接受负坐标，图标会比原包偏几像素。`);
      }
      return { x: Math.max(0, x), y: Math.max(0, y) };
    };
    if (!dayDir) {
      /* 只有夜间帧、没有日间帧：固件的 weather 块以日间目录为主 ⇒ 不写夜间目录（否则表上会出现
         一个没有日间图标的半套图标），明确告警而不是假装成功。
         V2-11：缺图只给编辑器诊断 —— 不再写透明占位天气图标集。 */
      const nightOnly = hasNightFrames(nightRef);
      warnings.push(nightOnly
        ? `${c.id}: 只导入了夜间天气图标、没有日间帧 ⇒ 这次只输出天气数字（不写 weather_dark_icon_dir；不写占位图）。`
        : `${c.id}: 当前模板里没有天气图标（weather_icon_dir），这次只输出天气数字（不写占位图）。`);
      return;
    }
    const { x, y } = iconPos(s / 800);
    emit("weather_icon_pos", `{${x},${y}}`);
    emit("weather_icon_dir", dayDir);
    if (nightDir) emit("weather_dark_icon_dir", nightDir);
  };

  /** 日出 / 日落：control_sunrise_*（真实归档里的键族）。
     时间始终输出；图标有没有取决于模板/资产库，没有就只显示时间。 */
  /* FX-1520q：源包给过「时/分」两段 rect 就照它写（否则按盒宽等分）。 */
  const partRectValue = (style, part, fallbackBox, fallbackAlign = "center") => {
    const rect = style && style.partRects && typeof style.partRects === "object" ? style.partRects[part] : null;
    if (rect && Number.isFinite(Number(rect.x)) && Number.isFinite(Number(rect.w))) {
      const align = String(rect.align || fallbackAlign);
      const alignV = String(rect.alignV || "center");
      return rectValue({ x: rect.x, y: rect.y, w: rect.w, h: rect.h }, s, align, 0, alignV);
    }
    return rectValue(fallbackBox, s, fallbackAlign, 0, alignVOf(style));
  };

  const addSolar = (c, kind) => {
    const d = defaultsFor("number");
    const binding = { ...(d.binding || {}), ...(c.binding || {}) };
    const style = { ...(d.style || {}), ...(c.style || {}) };
    const factor = opacityOf(c);
    if (factor <= 0) return;
    const box = componentBox(c, "number");
    const px = s / 800;
    const font = resolveComponentFont(c, "digits", "number", style, s, fonts, fontsUsed, aod, "", {
      fallback: templateFonts?.metrics?.[kind] || templateFonts?.digits,
      defaultFolder: "auto", builtinCodes: templateFonts?.builtin,
    });
    const color = colorValue(style, aod && !font.folderId && !aodExplicitColor.has(String(c.id)) ? AOD_DIM_FACTOR * factor : 1);
    const set = style?.iconSet && style.iconSet.kind === kind ? style.iconSet.set : null;
    const setDir = iconSetDir(set);
    const iconFile = setDir ? `${setDir}\\00.png` : (kind === "sunrise" ? templateFonts?.sunriseIcon : templateFonts?.sunsetIcon) || "";
    const iconOn = binding[kind === "sunrise" ? "showSunriseIcon" : "showSunsetIcon"] === true && Boolean(iconFile);
    const iconScale = clampIconScale(style?.iconScale);
    const iconSize = iconOn ? Math.max(8, Math.round((Number(box.h) || 0) * 0.72 * iconScale * px)) : 0;
    const gap = iconOn ? Math.max(2, Math.round(6 * px)) : 0;
    const textBox = iconOn
      ? { ...box, x: (Number(box.x) || 0) + iconSize / px + gap / px, w: Math.max(1, (Number(box.w) || 0) - iconSize / px - gap / px) }
      : box;
    const half = Math.max(1, (Number(textBox.w) || 0) / 2);
    const hourBox = { ...textBox, w: half };
    const minuteBox = { ...textBox, x: (Number(textBox.x) || 0) + half, w: half };
    /* FX-1246：现代模板用 `sunriseset_*`（0x1164 起，version 5），旧归档用
       `control_sunrise_*`（0x418 起）。两族字段都在 fields.mjs 里；按模板实际存在的键族选。 */
    const family = templateFonts?.sunriseFamily === "sunriseset" ? "sunriseset" : "control";
    const hourKey = family === "sunriseset" ? "sunriseset_hour_rect" : `control_${kind}_hour_rect`;
    const minuteKey = family === "sunriseset" ? "sunriseset_minute_rect" : `control_${kind}_minute_rect`;
    const fontKey = family === "sunriseset" ? "sunriseset_font" : `control_${kind}_font`;
    emit(hourKey, partRectValue(style, "hour", hourBox, alignOf(style)));
    emit(minuteKey, partRectValue(style, "minute", minuteBox, alignOf(style)));
    emit(fontKey, font.value);
    if (color && family !== "sunriseset" && colorKeyAllowed(`control_${kind}_font_color`)) emit(`control_${kind}_font_color`, fontTintColor(color, font.value, importSrc));
    if (templateFonts?.colonIcon) emit(family === "sunriseset" ? "sunriseset_colon_icon" : "control_colon_icon", templateFonts.colonIcon);
    if (iconOn) {
      const ix = posFloor(Math.round(((Number(box.x) || 0) + (Number(style?.iconOffsetX) || 0)) * px));
      const iy = posFloor(Math.round(((Number(box.y) || 0) + ((Number(box.h) || 0) - iconSize / px) / 2 + (Number(style?.iconOffsetY) || 0)) * px));
      emit(family === "sunriseset" ? "sunriseset_icon_pos" : `control_${kind}_icon_pos`, `{${ix},${iy}}`);
      emit(family === "sunriseset" ? `sunriseset_${kind}_icon` : `control_${kind}_icon`, iconFile);
    } else if (binding[kind === "sunrise" ? "showSunriseIcon" : "showSunsetIcon"] === true) {
      warnings.push(`${c.id}: 当前模板里没有${kind === "sunrise" ? "日出" : "日落"}图标，这次只输出时间。`);
    }
  };

  /** FX-1247：手表状态图标。只写模板/图标集里真的存在的状态图；
      位置共用 `bluetooth_icon_pos` / `no_disturb_icon_pos`。
      状态切换语义来自 CorosLink `watchfaceStatusPairs.ts` + 官方字段布局，**未真机确认**。 */
  const addStatus = (c, kind) => {
    const d = defaultsFor("number");
    const style = { ...(d.style || {}), ...(c.style || {}) };
    const factor = opacityOf(c);
    if (factor <= 0) return;
    const box = componentBox(c, "number");
    const px = s / 800;
    const set = style?.iconSet && style.iconSet.kind === `status_${kind}` ? style.iconSet : null;
    const states = set?.states || {};
    const framesFor = (id) => (fonts instanceof Map ? fonts.get(id) : null);
    const fromSet = (state, minimum = 1) => {
      const id = String(states?.[state]?.id || "").trim();
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return "";
      const frames = framesFor(id);
      if (!frames || frames.size < minimum) return "";
      fontsUsed.add(id);
      return `studio\\${id}`;
    };
    const t = templateFonts?.status || {};
    const pick = (state, templateValue, minimum = 1) => {
      const dir = fromSet(state, minimum);
      if (dir) return { dir, file: `${dir}\\00.png` };
      if (!templateValue) return null;
      const raw = String(templateValue);
      const file = /\.png$/i.test(raw) ? raw : `${raw.replace(/[\\/]+$/, "")}/00.png`;
      return { dir: file.replace(/\\/g, "/").replace(/\/00\.png$/i, ""), file };
    };
    const pos = (key) => {
      /* FX-1520y：息屏的状态图标位置由 AODconfig 决定（源包常把它挪到别处）。 */
      const own = aodPosPx(key);
      const x = own ? own.x : posFloor(Math.round(((Number(box.x) || 0) + (Number(style?.iconOffsetX) || 0)) * px));
      const y = own ? own.y : posFloor(Math.round(((Number(box.y) || 0) + (Number(style?.iconOffsetY) || 0)) * px));
      emit(key, `{${x},${y}}`);
    };
    /* V2-11：缺件只给编辑器诊断，绝不写透明占位状态图标集。
       配对判定：on/off 至少要有一张真实图；只有模式位（airplane/sleep）视为缺配对，整组不写。 */
    if (kind === "bluetooth") {
      const on = pick("on", t.bluetoothOn);
      const off = pick("off", t.bluetoothOff);
      const air = pick("airplane", t.airplane);
      if (!on && !off && !air) {
        warnings.push(`${c.id}: 当前模板里没有蓝牙/飞行状态图标，这次不显示状态层。`);
        return;
      }
      if (!on && !off) {
        warnings.push(`STATE_ICON_PAIR_MISSING: ${c.id}: 蓝牙只有 airplane_icon、缺少开/关配对图；不写占位图，这次不输出该状态层。`);
        return;
      }
      pos("bluetooth_icon_pos");
      if (on) emit("bluetooth_icon", on.file);
      else warnings.push(`STATE_ICON_PARTIAL_PAIR: ${c.id}: 蓝牙状态缺 bluetooth_icon（不写占位图）。`);
      if (off) emit("bluetooth_off_icon", off.file);
      else warnings.push(`STATE_ICON_PARTIAL_PAIR: ${c.id}: 蓝牙状态缺 bluetooth_off_icon（不写占位图）。`);
      if (air) emit("airplane_icon", air.file);
      return;
    }
    if (kind === "dnd") {
      const on = pick("on", t.dndOn);
      const off = pick("off", t.dndOff);
      const sleep = pick("sleep", t.sleep);
      if (!on && !off && !sleep) {
        warnings.push(`${c.id}: 当前模板里没有勿扰/睡眠状态图标，这次不显示状态层。`);
        return;
      }
      if (!on && !off) {
        warnings.push(`STATE_ICON_PAIR_MISSING: ${c.id}: 勿扰只有 sleep_mode_icon、缺少开/关配对图；不写占位图，这次不输出该状态层。`);
        return;
      }
      pos("no_disturb_icon_pos");
      /* FX-1725：官方两种写法都在用（`no_disturb_icon` / `no_disturb_on_icon`）。
         源包用哪个就写哪个；FX-1965：只有 on 帧、没有 off 帧的导入层必须写
         `no_disturb_on_icon`（否则固件按 off 键找图，勿扰图标整层消失）。 */
      const dndOnKey = (!off && on) || (importSrc && sourceHasKey("no_disturb_on_icon"))
        ? "no_disturb_on_icon" : "no_disturb_icon";
      if (on) emit(dndOnKey, on.file);
      else warnings.push(`STATE_ICON_PARTIAL_PAIR: ${c.id}: 勿扰状态缺 ${dndOnKey}（不写占位图）。`);
      if (off) emit("no_disturb_off_icon", off.file);
      else warnings.push(`STATE_ICON_PARTIAL_PAIR: ${c.id}: 勿扰状态缺 no_disturb_off_icon（不写占位图）。`);
      if (sleep) emit("sleep_mode_icon", sleep.file);
      return;
    }
    if (kind === "sedentary") {
      if (String(c.binding?.moveStyle || "")) {
        warnings.push(`${c.id}: 久坐样式 ${String(c.binding.moveStyle)} 只在本机预览；导出仍用模板 7 帧（6→7 映射 UNKNOWN，不猜）。`);
      }
      const dir = fromSet("sedentary", 1);
      /* FX-1967：导入稿的久坐目录是**源包原目录**；帧由发布链按目标分辨率重采样后
         写回同一路径，所以任何分辨率都能直接引用（不相同也不重烘模板那套）。 */
      const sourceDir = importSrc ? String(c.binding?.sourceSedentaryDir || "").trim() : "";
      const value = dir || sourceDir || t.sedentaryDir || "";
      if (!value) {
        warnings.push(`${c.id}: 当前模板里没有久坐状态图标（sedentary_icon_dir），这次不显示状态层。`);
        return;
      }
      const id = String(states?.sedentary?.id || "");
      const frames = id ? framesFor(id) : null;
      if (frames && frames.size < 7) {
        warnings.push(`${c.id}: 久坐图标集只有 ${frames.size} 帧（应有 7 帧）；缺少的状态在表上会空白。`);
      }
      pos("sedentary_icon_pos");
      emit("sedentary_icon_dir", value);
      return;
    }
    /* FX-1365：睡眠 HRV 等级（5 帧）/ 风向（8 帧）—— 官方归档实测有真实帧。 */
    if (kind === "sleep_hrv") {
      const setDir = fromSet("level", 5) || String(t.sleepHrv?.dir || "");
      if (!setDir) {
        warnings.push(`${c.id}: 当前模板里没有睡眠 HRV 等级图标（sleep_hrv_level_icon），这次不显示状态层。`);
        return;
      }
      pos("sleep_hrv_level_pos");
      emit("sleep_hrv_level_icon", setDir);
      return;
    }
    if (kind === "weather_direction") {
      const setDir = fromSet("level", 8) || String(t.weatherDirection?.dir || "");
      if (!setDir) {
        warnings.push(`${c.id}: 当前模板里没有风向图标（weather_direction_icon_dir），这次不显示状态层。`);
        return;
      }
      pos("weather_direction_icon_pos");
      emit("weather_direction_icon_dir", setDir);
      return;
    }
  };

  /** FX-1250：控件槽（complication）—— 同一组 rect/font 写多个 control_* 组，
      手表设置里切换显示哪一个。只写 DESIGN_CONTROL_METRICS 里确证过的字段。 */
  /* FX-1520z：本次真正写进 config 的控件槽指标（union），用来把没勾的同族键发空。 */
  const controlSlotSelected = new Set();
  let controlSlotSeen = false;
  const controlIconClaims = new Map();
  const addComplication = (c) => {
    const d = defaultsFor("number");
    const style = { ...(d.style || {}), ...(c.style || {}) };
    const factor = opacityOf(c);
    if (factor <= 0) return;
    /* FX-2672：控件槽拆出的独立图标层只写 control_*_icon / _pos，不写 rect/font/font_color。 */
    const iconOnly = c.binding?.iconOnly === true;
    /* CLINK-G21：佩戴者可选 spot 只在配置文件真的有 control_* 键时写；
       没有就只做预览并标 BLOCKED，不写假键。 */
    const spotPlan = statusSpotExportPlan(c, { availableKeys: Object.keys(FIELDS) });
    if (spotPlan?.status === "BLOCKED") {
      warnings.push(`${c.id}: 佩戴者可选 spot 缺少 ${spotPlan.missing.join(" / ")} ⇒ 只做预览，不写 control_*（BLOCKED）。`);
      return;
    }
    const box = componentBox(c, "number");
    /* FX-1520z：图标位置要按目标屏算（这一类键是设备 px）。 */
    const px = s / 800;
    const allowed = DESIGN_CONTROL_METRICS.map((item) => item.id);
    const raw = Array.isArray(c.binding?.controlMetrics) ? c.binding.controlMetrics : [];
    const selected = [...new Set(raw.filter((id) => allowed.includes(String(id))))];
    /* FX-1520z（站长 2026-11-25）：「Link 是我勾选哪一项，手表里才出现哪一项」——
       记录本次真正写入的指标；循环结束后把**没勾的**同族 control_* 键发空值，
       这样源模板/导入包里多出来的项就不会再出现在手表的可切换列表里。 */
    for (const id of selected) controlSlotSelected.add(id);
    controlSlotSeen = true;
    if (!selected.length) {
      warnings.push(`${c.id}: 控件槽没有选中任何指标，这次不写 control_* 键。`);
      return;
    }
    const font = iconOnly
      ? { value: "", folderId: "" }
      : resolveComponentFont(c, "digits", "number", style, s, fonts, fontsUsed, aod, "", {
        fallback: templateFonts?.digits,
        defaultFolder: "auto", builtinCodes: templateFonts?.builtin,
      });
    const color = iconOnly
      ? ""
      : colorValue(style, aod && !font.folderId && !aodExplicitColor.has(String(c.id)) ? AOD_DIM_FACTOR * factor : 1);
    /* FX-1710：官方口径是「文字矩形就是设计里的盒子（不为图标让位）」——那只对**源包透传**成立
       （源包的 rect 本来就从图标右边开始）。FX-1830 真包实测：手绘稿的图标是**我们**摆在盒子
       左缘的（`source:"icon-pack"`，没有源包 pos），rect 若还是整盒，表上数字会被图标压住；
       而预览那边 `textInfoAfterMetricIcon()` 是**让位**的 ⇒ 预览/表上不一致。
       所以让位只对"我们自己摆的图标"生效，源包透传的一个字节不动。 */
    const slotIconOf = (metricId) => {
      const slotsNow = Array.isArray(c.binding?.controlSlots) ? c.binding.controlSlots : [];
      const slotNow = slotsNow.find((item) => item && String(item.id || "") === String(metricId || ""));
      return slotNow && slotNow.icon && typeof slotNow.icon === "object" ? slotNow.icon : null;
    };
    const iconIsOurs = (icon) => Boolean(icon && (icon.source === "icon-pack" || icon.source === "editor-glyph") && !icon.pos && icon.hidden !== true);
    const iconDecisionOf = (metricId) => controlSlotIconDecision(c, metricId, {
      defaultGlyphOf: defaultControlIconGlyph,
      page: aod ? "aod" : "light",
    });
    /* FX-2671：手绘控件槽打开图标（default / 显式替换）时，图标由固件 control_*_icon 画在盒子左缘；
       预览 textInfoAfterMetricIcon() 会让位，编译 rect 必须用同一份 IconSlot 几何让位。
       以前只对 controlSlots 里「我们摆的源图标」让位，手绘槽没有 controlSlots ⇒ 表上数字被图标压住。 */
    const iconReservesRect = (metricId) => {
      const per = style.controlIcons && typeof style.controlIcons === "object" ? style.controlIcons[metricId] : null;
      if (per && per.iconAt && typeof per.iconAt === "object") return false;
      if (iconIsOurs(slotIconOf(metricId))) return true;
      const decision = iconDecisionOf(metricId);
      return decision.decision === "default"
        || decision.decision === "replacement-glyph"
        || decision.decision === "replacement-image";
    };
    const shiftForIcon = (bx, metricId) => (iconReservesRect(metricId)
      ? textBoxAfterMetricIcon(bx, style, s)
      : bx);
    const labels = [];
    /* FX-1520s：导入稿带着**每个指标自己的矩形**（源包原值，绝对坐标）。
       有就用它（固件里控件槽各项本来就是右对齐/不同宽的），没有才按盒宽等分。 */
    const slots = Array.isArray(c.binding?.controlSlots) ? c.binding.controlSlots : [];
    const slotOf = (id) => slots.find((item) => item && item.id === id) || null;
    /* FX-2816：当前指标循环里算出的位移供下面的图标闭包（emitCtlFolderIcon / emitImportedSourceIcon）读取。 */
    let slotShiftX = 0;
    let slotShiftY = 0;
    let movedSlotRect = box;
    let activeIconBox = box;
    for (const id of selected) {
      const def = DESIGN_CONTROL_METRICS.find((item) => item.id === id);
      if (!def) continue;
      labels.push(def.label);
      const slot = slotOf(id);
      const aodRect = slot && slot.aodRect && typeof slot.aodRect === "object" ? slot.aodRect : null;
      const slotRect = slot && slot.rect && typeof slot.rect === "object" ? slot.rect : null;
      /* FX-2805（站长 2026-12-29「一起变强吧」）：源包逐项 rect 只是**初始几何**。
         用户把控件槽组件拖到别处后，按当前组件盒相对源 rect 的位移平移——不能再拿旧槽 rect 覆盖组件位置
         （那会让预览能拖动、装到表上还钉在旧坐标，看起来「不能往下移 / 坐标和预览不符」）。
         宽高仍保留逐项 rect（指标之间宽/对齐本来就不同）；只有用户也改了盒尺寸时才跟随当前盒。 */
      const slotOriginBox = controlBox(aod && aodRect ? aodRect : (slotRect || box));
      const currentSlotBox = controlBox(box);
      let baseBox = slotOriginBox;
      /* FX-2816：控件槽被用户拖走后，文字 rect 跟着当前盒位移（FX-2805），
         图标（control_*_icon_pos / 源图 pos）也必须跟同一个位移走，否则预览里数字和图标
         一起下移、实装图标仍钉在旧坐标 ⇒ 看起来数字单独掉到表盘最底部。 */
      slotShiftX = 0;
      slotShiftY = 0;
      if (!aod && slotRect) {
        /* 导入时组件盒 = 第一个指标的 rect；只有用户真的把组件从初始位置拖走（相对第一个槽 rect 有位移）才平移。 */
        const firstRect = Array.isArray(slots) && slots[0]?.rect && typeof slots[0].rect === "object" ? slots[0].rect : slotRect;
        const anchorBox = controlBox(firstRect);
        const moveDx = currentSlotBox.x - anchorBox.x;
        const moveDy = currentSlotBox.y - anchorBox.y;
        if (Math.abs(moveDx) > 0.5 || Math.abs(moveDy) > 0.5) {
          slotShiftX = moveDx;
          slotShiftY = moveDy;
          baseBox = { ...slotOriginBox, x: slotOriginBox.x + moveDx, y: slotOriginBox.y + moveDy };
        }
      }
      movedSlotRect = slotRect
        ? { ...slotRect, x: (Number(slotRect.x) || 0) + slotShiftX, y: (Number(slotRect.y) || 0) + slotShiftY }
        : box;
      activeIconBox = aod && aodRect ? aodRect : movedSlotRect;
      const slotAlign = slot && slot.align && typeof slot.align === "object" ? slot.align : null;
      const align = slotAlign?.align ? String(slotAlign.align) : alignOf(style);
      const alignV = slotAlign?.alignV ? String(slotAlign.alignV) : alignVOf(style);
      const partRects = slot && slot.partRects && typeof slot.partRects === "object" ? slot.partRects : null;
      /* FX-1520y：息屏的时/分两段（源包 AODconfig 自己写了一套，位置与亮屏不同）。 */
      const aodPartRects = slot && slot.aodPartRects && typeof slot.aodPartRects === "object" ? slot.aodPartRects : null;
      const activeParts = aod && aodPartRects ? aodPartRects : partRects;
      const slotRectOpts = importSrc ? { verbatim: true } : null;
      /* FX-1638（S24）：控件槽「日期」= 同一语言的 6 个键（week/month/day × rect/font）。
         证据：19 份真包只有 2 份带 control_*_date_*（完美大迫杰：day/week；
         PACE Pro：month/day/week），11 种语言；韩/俄未出现 ⇒ 不写。
         AOD 也不写：这 19 份的 AODconfig 里没有任何 control_*_date_*。 */
      if (def.date) {
        /* FX-2672：独立图标层不写日期 6 键（日期数据由数据层写）。 */
        if (iconOnly) continue;
        const info = controlDateLanguageInfo(c.binding || {});
        if (aod) {
          warnings.push(`${c.id}: 控件槽「日期」在息屏不写（19 份真包 AODconfig 都没有 control_*_date_*）`);
          continue;
        }
        if (info.disabled) warnings.push(`${c.id}: 控件槽日期语言「${info.requested}」证据不足，改用「${info.lang}」`);
        const lang = info.lang;
        controlDateWrittenLangs.add(lang);
        /* 注意：addDatePart 内部会再减一次控件槽原点，所以这里必须传**绝对设计坐标**。 */
        const dateBase = shiftForIcon(aod && aodRect ? aodRect : movedSlotRect, id);
        const dateBoxes = controlDateBoxes(dateBase);
        const dateBox = (part) => (partRects && partRects[part] && typeof partRects[part] === "object"
          ? partRects[part]
          : dateBoxes[part]);
        const weekFont = resolveComponentFont(c, "week", "date", style, s, fonts, fontsUsed, aod, lang, {
          fallback: templateFonts?.weekByLanguage?.[lang] || templateFonts?.week,
          allowBuiltin: false, defaultFolder: "df_week",
        });
        /* 6 键 = 只有 rect/font；颜色键在源包里一个都没写，这里也绝不补。 */
        const dateStyle = { colorUnset: true };
        addDatePart("week", dateBox("week"), weekFont.value, color, align, alignV, "control", dateStyle, [lang], 1);
        addDatePart("month", dateBox("month"), font.value, color, align, alignV, "control", dateStyle, [lang], 2);
        addDatePart("day", dateBox("day"), font.value, color, align, alignV, "control", dateStyle, [lang], 2);
        warnings.push(`${c.id}: 控件槽「日期」已按 ${lang} 写 6 键（星期/月/日）；预览与编译用同一语言。`);
        continue;
      }
      if (def.split) {
        /* FX-1927：时 / 分两段中间留出冒号位置（与预览 `controlValueSplit` 同一份几何）。
           时数字右对齐、分数字左对齐；源包自带的两段矩形（activeParts）原样透传。 */
        if (!iconOnly) {
          const synthetic = controlValueSplit(baseBox, { gap: Number(baseBox.h) * 0.28 });
          const hourBox = activeParts?.hour ? controlBox(activeParts.hour) : synthetic.hour;
          const minuteBox = activeParts?.minute ? controlBox(activeParts.minute) : synthetic.minute;
          /* FX-1613：图标在左 ⇒ 时/分两段各自让位（两段都比原盒窄，不能让完再切）。 */
          const hourAlign = activeParts?.hour?.align || (activeParts?.hour ? align : "right");
          const minuteAlign = activeParts?.minute?.align || (activeParts?.minute ? align : "left");
          const hourAlignV = activeParts?.hour?.alignV || alignV;
          const minuteAlignV = activeParts?.minute?.alignV || alignV;
          const hourRect = shiftForIcon(hourBox, id);
          const minuteRect = shiftForIcon(minuteBox, id);
          /* 2026-12-27：时分两段各最多 2 位；随手生成字库的 rect 不够 2×帧宽 / 帧高时，
             固件会压小（预览是按帧原尺寸铺开）⇒ 只扩不够的那一维，锚点不变。 */
          const hourFitted = activeParts?.hour ? hourRect
            : fitStudioFontRectBox(hourRect, font.value, fontMetrics, s, hourAlign, hourAlignV, 2);
          const minuteFitted = activeParts?.minute ? minuteRect
            : fitStudioFontRectBox(minuteRect, font.value, fontMetrics, s, minuteAlign, minuteAlignV, 2);
          emit(`control_${def.prefix}_hour_rect`, rectValue(hourFitted, s, hourAlign, 0, hourAlignV, activeParts?.hour ? slotRectOpts : null));
          emit(`control_${def.prefix}_minute_rect`, rectValue(minuteFitted, s, minuteAlign, 0, minuteAlignV, activeParts?.minute ? slotRectOpts : null));
        }
      } else if (!iconOnly) {
        /* FX-2681：随包生成字库的控件槽 rect 收成「最多位数 × 帧宽、高=帧高」；源包透传（slotRectOpts）不动。 */
        const slotBox0 = shiftForIcon(baseBox, id);
        /* FX-2805（站长 2026-12-29）：只要是**随包 studio 字模**（含源包导入的 studio\f_*、源模板逐项 slot.rect），
           就必须按字模帧格收齐 rect —— 仅「手绘新建的新字库」也走 fitStudioNumericRectBox 的同一口径。
           实测「一起变强吧」源包 control_step_rect 高 19px、f_slot 帧高 36px：旧分支因 slotRect 存在原样透传 19px，
           固件按 19/36 把数字压小且贴边；预览按 36px 帧居中绘制 ⇒ 装表偏小、位置也不符。
           用 fitStudioFontRectBox 后：宽 = 帧宽×最多位数、高 = 帧高，中心沿用盒中心（底部允许越界，verbatim 不 clamp）。 */
        const studioFrameFont = /^studio\\(?:f_|zipfont_)/i.test(String(font?.value || ""));
        let slotBox = slotRect ? slotBox0 : fitStudioNumericRectBox(slotBox0, font, fontMetrics, s, align, alignV, def.id);
        if (studioFrameFont) {
          const fittedSlot = fitStudioFontRectBox(slotBox0, font.value, fontMetrics, s, align, alignV, Math.max(1, Number(NUMERIC_MAX_DIGITS[def.id]) || 5));
          /* 只有源包旧 rect 比帧格「小」（固件会把它压小）才替换；本来够大/更大的官方源值逐字节透传。 */
          if (!slotRect || Number(slotBox0.w) < Number(fittedSlot.w) - 0.01 || Number(slotBox0.h) < Number(fittedSlot.h) - 0.01) {
            slotBox = fittedSlot;
          }
        }
        emit(`control_${def.prefix}_rect`, rectValue(slotBox, s, align, 0, alignV, studioFrameFont ? { verbatim: true } : slotRectOpts));
      }
      if (!iconOnly) {
        emit(`control_${def.prefix}_font`, font.value);
        /* FX-1520x：逐项颜色优先（源包每个指标自己的 font_color）。
           FX-1720：控件槽指标的 `_font_color` 只在**源包本来就有**时写；
           源包没有的颜色键不补（实测一份往返凭空多出 5 个 `control_*_font_color`）。 */
        const controlColorKey = `control_${def.prefix}_font_color`;
        const allowControlColor = !importSrc || sourceHasKey(controlColorKey);
        const slotColor = slot && /^#[0-9a-f]{6}$/i.test(String(slot.color || "")) ? colorValue({ color: slot.color }, 1) : "";
        if (!allowControlColor) { /* 源包没有颜色键 —— 不补 */ }
        else if (slot && slot.colorUnset) { /* 源包这一项没写颜色 —— 不填 */ }
        else if (slotColor) emit(controlColorKey, fontTintColor(slotColor, font.value, importSrc));
        else if (color && !style.colorUnset && colorKeyAllowed(controlColorKey)) emit(controlColorKey, fontTintColor(color, font.value, importSrc));
      }
      /* FX-1520z（站长 2026-11-25）：「控件槽默认没有任何图标在左侧」——
         现在**每一项都写图标**：源模板有真实 PNG 就用（日出/日落）；没有就用我们随包的
         `studio\ctl_<prefix>\00.png`（浏览器按同一份图标几何画、发布时铺进包）。
         图标位置与预览同一个 `metricIconSlot`，两边不会各算一套。 */
      /* FX-1532（站长 2026-11-25）：「控件槽的图标不能是我们另配的」——
         只认**源包带来的** `control_<prefix>_icon`（导入时照抄），我们不再生成任何图标：
         生成的那套和原版不一致，而且会在表上叠成一堆。手绘稿就只写数字/时间。 */
      const slotIcon = slot && slot.icon && typeof slot.icon === "object" ? slot.icon : null;
      const importedIcon = slotIcon && (slotIcon.file || slotIcon.pos) ? slotIcon : null;
      /* V2 10：图标最终优先级唯一真源 ControlSlotIcons.mjs
         明确关闭 > 显式替换 > 源包原件透传 > 手绘默认/旧帧兜底。
         源图未改（source-original）绝不走默认生成；替换/默认无帧时只清继承键并告警，不回退默认。 */
      const iconDecision = iconDecisionOf(id);
      const iconKeyPrefix = iconDecision.iconKeyPrefix || (def.id === "battery" ? "battery_level" : (def.iconPrefix || def.prefix));
      /* 旧键名表达式 control_${def.iconPrefix}_icon（battery 特例 control_battery_level_icon）；
         实际统一走 control_${iconKeyPrefix}_icon。 */
      const iconKey = `control_${iconKeyPrefix}_icon`;
      const iconPosKey = `control_${iconKeyPrefix}_icon_pos`;
      const claimIconKey = (sig, label) => {
        const prev = controlIconClaims.get(iconKey);
        if (prev) {
          const conflict = prev.sig !== sig;
          warnings.push(`${c.id}: 控件槽「${label}」${iconKey} ${conflict ? `与 ${prev.where} 冲突（${prev.sig} vs ${sig}）` : `已由 ${prev.where} 占用（同页同指标只保留先出现的槽）`}，本槽不覆盖`);
          return false;
        }
        controlIconClaims.set(iconKey, {sig, where: `${c.id}#${aod ? "aod" : "light"}/${id}`});
        return true;
      };
      /* FX-2672：独立图标层的盒子就是图标盒；旧单层槽仍用左侧图标槽几何。 */
      const iconGeomOf = (iconBox) => (iconOnly
        ? {
          x: Number(iconBox.x) || 0,
          y: Number(iconBox.y) || 0,
          size: Math.max(4, Math.min(Number(iconBox.w) || 0, Number(iconBox.h) || 0)),
        }
        : metricIconSlot({
          x: Number(iconBox.x) || 0,
          y: Number(iconBox.y) || 0,
          w: Number(iconBox.w) || 0,
          h: Number(iconBox.h) || 0,
        }, { iconScale: style.iconScale }));
      const emitCtlFolderIcon = (folder, label) => {
        const frames = fonts instanceof Map ? fonts.get(folder) : null;
        if (!(frames && frames.size)) return false;
        if (!claimIconKey(`ctl:${folder}`, label)) return false;
        fontsUsed.add(folder);
        emit(`control_${iconKeyPrefix}_icon`, `studio\\${folder}\\00.png`);
        const iconBox = activeIconBox;
        const geom = iconGeomOf(iconBox);
        const ix = posFloor(Math.round(geom.x * px - originTarget.x));
        const iy = posFloor(Math.round(geom.y * px - originTarget.y));
        emit(`control_${iconKeyPrefix}_icon_pos`, `{${ix},${iy}}`);
        return true;
      };
      const clearInheritedIcon = () => {
        if (importSrc && sourceHasKey(iconKey)) emit(iconKey, "");
      };
      const emitImportedSourceIcon = (label) => {
        const sourceIcon = importedIcon;
        if (!sourceIcon) return;
        if (sourceIcon.file && !claimIconKey(`source:${String(sourceIcon.file)}`, label)) return;
        /* 源包带来的图标：原样透传（亮屏与 AOD 各写一份，固件自己按当前选中指标画）。 */
        const aodIcon = aod ? aodPosPx(`control_${def.prefix}_icon_pos`) : null;
        if (aodIcon) {
          emit(iconPosKey, `{${posFloor(aodIcon.x)},${posFloor(aodIcon.y)}}`);
        } else if (sourceIcon.pos) {
          const ix = posFloor(Math.round(((Number(sourceIcon.pos.x) || 0) + slotShiftX) * px - originTarget.x));
          const iy = posFloor(Math.round(((Number(sourceIcon.pos.y) || 0) + slotShiftY) * px - originTarget.y));
          emit(iconPosKey, `{${ix},${iy}}`);
        }
        if (sourceIcon.file) {
          const dirId = String(sourceIcon.file)
            .replace(/\\/g, "/")
            .replace(/\/+$/, "")
            .replace(/\/00\.png$/i, "")
            .replace(/^.*?studio\//i, "")
            .trim();
          const dirIdOk = dirId && /^[A-Za-z0-9_-]{1,64}$/.test(dirId);
          const hasFrames = Boolean(dirIdOk && fonts instanceof Map && fonts.get(dirId)?.size);
          const oursIcon = sourceIcon.source === "icon-pack" || sourceIcon.source === "editor-glyph";
          const iconFileValue = /\.png$/i.test(String(sourceIcon.file))
            ? String(sourceIcon.file)
            : `${String(sourceIcon.file).replace(/[\\/]+$/, "")}\\00.png`;
          if (!oursIcon || hasFrames) {
            if (iconKey === `control_${def.prefix}_icon`) emit(`control_${def.prefix}_icon`, iconFileValue);
            else emit(iconKey, iconFileValue);
          }
          if (hasFrames) fontsUsed.add(dirId);
          else if (oursIcon) warnings.push(`${c.id}: 控件槽图标「${sourceIcon.file}」在本机没有帧，这次不写这个图标`);
          else warnings.push(`${c.id}: 控件槽「${label}」源图 ${sourceIcon.file} 缺图片文件，保持源路径透传（不生成默认图标）`);
        }
        if ((sourceIcon.source === "icon-pack" || sourceIcon.source === "editor-glyph") && !sourceIcon.pos && !aodIcon) {
          const iconBox = aod && aodRect ? aodRect : movedSlotRect;
          const geom = iconGeomOf(iconBox);
          const ix = posFloor(Math.round(geom.x * px - originTarget.x));
          const iy = posFloor(Math.round(geom.y * px - originTarget.y));
          emit(iconPosKey, `{${ix},${iy}}`);
        }
      };
      if (iconDecision.decision === "explicit-off") {
        /* FX-2671：手绘控件槽默认就是「不显示图标」（Link 同口径）——不是用户显式关闭的，
           不逐指标刷告警；只有源包本来有该图标键、现在被关闭/清继承键时才说明。 */
        const hadInherited = Boolean(importSrc && sourceHasKey(iconKey));
        clearInheritedIcon();
        if (hadInherited) warnings.push(`${c.id}: 控件槽「${def.label}」图标明确关闭（${iconDecision.reason}），不写图标键并清继承键`);
      } else if (iconDecision.decision === "replacement-glyph" || iconDecision.decision === "replacement-image") {
        if (!emitCtlFolderIcon(iconDecision.fontId, def.label)) {
          clearInheritedIcon();
          warnings.push(`${c.id}: 控件槽「${def.label}」替换图标（${iconDecision.decision}）没有可渲染帧，不写图标键（不回退默认/原件）`);
        }
      } else if (iconDecision.decision === "default") {
        if (!emitCtlFolderIcon(iconDecision.fontId, def.label)) {
          clearInheritedIcon();
          warnings.push(`${c.id}: 控件槽「${def.label}」默认图标没有可渲染帧，不写图标键`);
        }
      } else if (iconDecision.decision === "source-original") {
        emitImportedSourceIcon(def.label);
      } else if (def.id === "sunrise" || def.id === "sunset") {
        if (importedIcon) {
          emitImportedSourceIcon(def.label);
        } else {
          const icon = (def.id === "sunrise" || def.id === "sunset") ? templateFonts?.icons?.[def.id] : null;
          if (icon?.file) {
            const k = def.iconPrefix || def.prefix;
            emit(`control_${k}_icon_pos`, `{${posFloor(Math.round((Number(box.x) || 0) * px))},${posFloor(Math.round((Number(box.y) || 0) * px))}}`);
            emit(`control_${k}_icon`, icon.file);
          } else {
            warnings.push(`${c.id}: 控件槽的「${def.label}」只有数字/时间；当前模板没有对应图标，这次不写图标键。`);
          }
        }
      } else if (iconDecision.decision === "source-none" || iconDecision.decision === "none") {
        /* FX-1714 兼容：手绘稿/源模板无图标但调用方已提供 ctl_ 帧（例如 editor-icons 官方包）→ 写官方键；
           发布链 collectSlotIconFonts 不会为 source-none 生成默认帧，所以未改源图不会被补图。 */
        if (slotIcon?.hidden !== true && !(c.binding && c.binding.showIcon === false)) {
          const folder = iconDecision.fontId || `ctl_${def.iconPrefix || def.prefix}`;
          const frames = fonts instanceof Map ? fonts.get(folder) : null;
          if (frames && frames.size) {
            emitCtlFolderIcon(folder, def.label);
          } else if (def.id === "sunrise" || def.id === "sunset") {
            warnings.push(`${c.id}: 控件槽的「${def.label}」只有数字/时间；当前模板没有对应图标，这次不写图标键。`);
          }
        }
      } else if (importedIcon) {
        emitImportedSourceIcon(def.label);
      }
    }
    /* FX-1956（站长 2026-12-04）：「添加控件槽，它一直都有冒号」——
       值冒号只给「时:分」双值（运动时长 / 日出 / 日落）。选的是步数/心率/电量这种单值时，
       模板自带的 `control_colon_icon` / `sunriseset_colon_icon` 必须显式写空，
       否则表上会一直多一根冒号（预览那边本来就只有双值才画）。 */
    if (!selected.some((id) => isControlTimeMetric(id))) {
      for (const key of ["control_colon_icon", "sunriseset_colon_icon"]) {
        /* 只写 fields.mjs 真认识的键（不造字段）。两个键都在官方字段表里。 */
        if (Object.prototype.hasOwnProperty.call(FIELDS, key)) emit(key, "");
      }
    }
    if (!iconOnly) warnings.push(`${c.id}: 控件槽已写入 ${selected.length} 个可切换指标（${labels.join("、")}）；手表设置里的切换顺序/真机行为未确认。`);

  };

  /** FX-1251：原生图表页（v1 只做 daily-a 读数页）。
      只写 chart_*_rect / _font / chart_rect；不写背景/遮罩/颜色/图标——
      本机没有真实图表素材，几何也未真机确认。 */
  const addChartPage = (c) => {
    const d = defaultsFor("number");
    const style = { ...(d.style || {}), ...(c.style || {}) };
    const factor = opacityOf(c);
    if (factor <= 0) return;
    const pageId = String(c.binding?.chartPage || "daily-a");
    const page = DESIGN_CHART_PAGES.find((item) => item.id === pageId);
    /* FX-1364：整页隐藏 = 这次不写任何 chart_* 键（页面不会被固件翻到）。
       不伪造 1×1 空白帧；界面把限制写清楚。 */
    if (c.binding?.pageHidden === true) {
      warnings.push(`${c.id}: 图表页「${page?.label || pageId}」已设为隐藏；这次不写 chart_* 键。`);
      return;
    }
    /* FX-1351（设计驱动）：太阳页有 4 张真实 PNG 时，按本机设计写真实键；
       几何由图层框 + 官方恢复包比例算出，帧按目标分辨率缩放。
       这条**先**判，源模板直通（FX-1337）只在设计不完整时兜底 —— 两条路不会互相覆盖。 */
    if (!aod && pageId === "sun") {
      const sunFont = resolveComponentFont(c, "digits", "number", style, s, fonts, fontsUsed, aod, "", {
        fallback: templateFonts?.digits,
        defaultFolder: "auto", builtinCodes: templateFonts?.builtin,
      });
      const designSun = sunPageConfigPlan({ component: { ...c, style }, screen: s, fontDir: sunFont.value });
      if (designSun.ok) {
        for (const [key, value] of designSun.entries) emit(key, value);
        for (const line of designSun.warnings) warnings.push(line);
        return;
      }
    }
    /* FX-1352（设计驱动）：气压 / 潮汐页 —— 本机 1 张真实图标 + 图层框即可写真实键；
       柱状图背景/遮罩只从源模板透传（不造）。设计优先，源模板直通兜底。 */
    if (!aod && (pageId === "barometer" || pageId === "tide")) {
      const pageFont = resolveComponentFont(c, "digits", "number", style, s, fonts, fontsUsed, aod, "", {
        fallback: templateFonts?.digits,
        defaultFolder: "auto", builtinCodes: templateFonts?.builtin,
      });
      const designPage = baroTideConfigPlan({ component: { ...c, style }, screen: s, fontDir: pageFont.value, templateFonts });
      if (designPage.ok) {
        for (const [key, value] of designPage.entries) emit(key, value);
        for (const line of designPage.warnings) warnings.push(line);
        return;
      }
      if (templateBaroTideReady(templateFonts, pageId)) {
        const sourceScreen = Number(templateFonts.sourceScreen) > 0 ? Number(templateFonts.sourceScreen) : s;
        const k = s / sourceScreen;
        let wrote = 0;
        for (const key of templateBaroTideKeys(pageId)) {
          if (!Object.prototype.hasOwnProperty.call(templateFonts.chartKeys, key)) continue;
          const raw = templateFonts.chartKeys[key];
          emit(key, scaleChartScalar(key, scaleChartGeometry(key, raw, k), k));
          wrote += 1;
        }
        if (wrote) {
          warnings.push(`${c.id}: 图表页「${pageId}」按源模板直通（实验）：图标/几何来自源模板；数据由手机同步，真机翻页与观感未确认。`);
          return;
        }
      }
    }
    /* FX-1337（方案 A）：太阳页 = 源模板直通（实验）。
       源模板 config 里必须有太阳页的图标/两个 rect/曲线色，才写；否则保持不可用。
       几何按源模板屏 → 目标屏缩放；用户不能在这里改位置。 */
    if (!aod && pageId === "sun" && templateFonts?.chartSunReady && templateFonts.chartKeys) {
      const sourceScreen = Number(templateFonts.sourceScreen) > 0 ? Number(templateFonts.sourceScreen) : s;
      const k = s / sourceScreen;
      let written = 0;
      for (const key of SUN_CHART_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(templateFonts.chartKeys, key)) continue;
        const raw = templateFonts.chartKeys[key];
        emit(key, scaleChartScalar(key, scaleChartGeometry(key, raw, k), k));
        written += 1;
      }
      if (written) {
        warnings.push(`${c.id}: 图表页「太阳页」按源模板直通（实验）：几何/图标/曲线跟随源模板，这里改不了位置；真机翻页与观感未确认。`);
        return;
      }
    }
    /* FX-1365（方案 A）：月亮页 = 源模板直通。源模板 config 里必须有
       chart_moon_icon / chart_moonrise_* / chart_moon_percent_* 与页面几何，才写；
       几何/图标/曲线全部跟随源模板（界面不能改位置），真机翻页与观感未确认。 */
    if (!aod && pageId === "moon" && templateFonts?.chartMoonReady && templateFonts.chartKeys) {
      const sourceScreen = Number(templateFonts.sourceScreen) > 0 ? Number(templateFonts.sourceScreen) : s;
      const k = s / sourceScreen;
      let written = 0;
      for (const key of MOON_CHART_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(templateFonts.chartKeys, key)) continue;
        const raw = templateFonts.chartKeys[key];
        emit(key, scaleChartScalar(key, scaleChartGeometry(key, raw, k), k));
        written += 1;
      }
      if (written) {
        warnings.push(`${c.id}: 图表页「月亮页」按源模板直通：月相/月升/月落/照明/曲线跟随源模板，这里改不了位置；真机翻页与观感未确认。`);
        return;
      }
    }
    if (!page || (page.status !== "done" && page.status !== "conditional")) {
      warnings.push(`${c.id}: 图表页「${pageId}」BLOCKED：${page?.reason || "没有这个页面"}；这次不写 chart_* 键。`);
      return;
    }
    if (page.status === "conditional") {
      /* FX-1351：太阳页条件可用 —— 走到这里说明既没有设计素材，也没有源模板。 */
      warnings.push(`${c.id}: 图表页「${pageId}」暂不可用：${page?.reason || "缺素材"}这次不写 chart_* 键。`);
      return;
    }
    const sources = page.sources
      .map((id) => DESIGN_CHART_SOURCES.find((item) => item.id === id))
      .filter(Boolean);
    if (!sources.length) {
      warnings.push(`${c.id}: 图表页「${pageId}」没有可写的读数，这次跳过。`);
      return;
    }
    /* FX-1267：读数可逐个隐藏（绑定里的 chartReadouts[source] === false）。
       FX-1353：**隐藏 ≠ 删页面** —— 按上游 nativeData.ts:414-440 写「不可见读数」
       （plot 原点 8×4 小矩形 + 空白数字帧 + 1×1 透明图标），柱子/背景/遮罩照写。
       全部读数隐藏时也保留页面（上游 chartPageFillers 同口径）。 */
    const readoutPrefs = c.binding?.chartReadouts && typeof c.binding.chartReadouts === "object" ? c.binding.chartReadouts : {};
    const visible = sources.filter((source) => readoutPrefs[source.id] !== false);
    const box = componentBox(c, "number");
    const font = resolveComponentFont(c, "digits", "number", style, s, fonts, fontsUsed, aod, "", {
      fallback: templateFonts?.digits,
      defaultFolder: "auto", builtinCodes: templateFonts?.builtin,
    });
    /* chart_rect 是这一页的框；读数在框内等分。 */
    emit("chart_rect", rectValue(box, s, alignOf(style), 0, alignVOf(style)));
    const plotRect = box;
    const width = Math.max(1, (Number(box.w) || 0) / sources.length);
    let invisibleCount = 0;
    for (const [index, source] of sources.entries()) {
      const rect = { ...box, x: (Number(box.x) || 0) + width * index, w: width };
      if (readoutPrefs[source.id] === false) {
        for (const [key, value] of chartReadoutEntries({
          source: source.id, plotRect, screen: s, valueRect: null, fontDir: font.value,
        })) emit(key, value);
        invisibleCount += 1;
        continue;
      }
      emit(`chart_${source.id.replace(/^chart_/, "")}_rect`, rectValue(rect, s, alignOf(style), 0, alignVOf(style)));
      emit(`chart_${source.id.replace(/^chart_/, "")}_font`, font.value);
    }
    const hiddenCount = sources.length - visible.length;
    warnings.push(`${c.id}: 图表页「${page.label}」写读数 rect/font（无图表背景/遮罩/颜色/图标素材）；预览是样例数据，发布后由固件翻页。`
      + (hiddenCount ? ` 已隐藏 ${hiddenCount} 个读数（按上游规则写成不可见读数，页面仍保留）。` : ""));
    return;
  };

  const addNumber = (c, metric) => {
    const d = defaultsFor("number");
    const style = { ...(d.style || {}), ...(c.style || {}) };
    const factor = opacityOf(c);
    if (factor <= 0) return;
    /* FX-2672：拆分后的独立图标层只烘图标，不写任何数字 rect/font/gate 键（避免盖掉数据层）。 */
    if (c.binding && c.binding.iconOnly === true) return;
    const box = componentBox(c, "number");
    const font = resolveComponentFont(c, "digits", "number", style, s, fonts, fontsUsed, aod, "", {
      fallback: templateFonts?.metrics?.[metric] || templateFonts?.digits,
      defaultFolder: "auto", builtinCodes: templateFonts?.builtin,
    });
    const color = colorValue(style, aod && !font.folderId && !aodExplicitColor.has(String(c.id)) ? AOD_DIM_FACTOR * factor : 1);
    /* FX-1363：勾了「显示图标」时，固件 rect 从图标右边开始 —— 与预览（textInfoAfterMetricIcon）、
       烘焙（drawDesignIcons）同一份 IconSlot 几何，否则「预览不叠、表上叠」。 */
    const iconReserved = metricIconReservesText({
      component: c, binding: { ...(d.binding || {}), ...(c.binding || {}) }, style, metric,
    });
    const textBox = iconReserved ? textBoxAfterMetricIcon(box, style, s) : box;
    /* FX-2681：步数/心率/卡路里等的随包生成字库，rect 高度对齐帧高、宽度 = 最多位数 × 帧宽（与官方模板一致）。 */
    const rectBox = fitStudioNumericRectBox(textBox, font, fontMetrics, s, alignOf(style), alignVOf(style), metric);
    const rect = rectValue(rectBox, s, alignOf(style), 0, alignVOf(style));
    if (String(metric).startsWith("weather_") && (c.binding?.showWeatherIcon === true || metric === "weather_temp" || metric === "weather_temp_min" || metric === "weather_temp_max")) {
      addWeatherIcon(c, style, box);
    }
    /* FX-1360：表与 gate 表已搬到模块级（`NUMBER_READOUT_KEYS` / `NUMBER_GATE_KEYS`），
       导入器读同一份；这里只是取用，口径与搬动前逐字一致。 */
    /* FX-1520q：来源是 **selectable 控件槽**（`control_*` 家族）⇒ 按同一家族写回，
       否则「按一下切换数据」的那一格在表上就消失了。control 家族没有 `_font_color`
       （fields.ts 里没有该字段），颜色只由随包字模像素决定 ⇒ 这里不写颜色并说明一次。 */
    const keyFamily = String(c?.binding?.keyFamily || "");
    const controlKeys = keyFamily === "control" ? CONTROL_READOUT_KEYS[metric] : null;
    if (controlKeys) {
      if (metric === "exercise") {
        const half = Math.max(1, (Number(textBox.w) || 0) / 2);
        emit("control_exercise_hour_rect", partRectValue(style, "hour", { ...textBox, w: half }, "hcenter"));
        emit("control_exercise_minute_rect", partRectValue(style, "minute", { ...textBox, x: (Number(textBox.x) || 0) + half, w: half }, "hcenter"));
        emit("control_exercise_font", font.value);
      } else {
        emit(controlKeys[0], rect);
        emit(controlKeys[1], font.value);
      }
      if (color && !aod) {
        warnings.push(`${c.id}: ${metric} 在源包里是可切换控件槽（control_* 家族，没有 _font_color 字段）⇒ 颜色由随包字模像素决定；要改颜色请换字模。`);
      }
      return;
    }
    if (metric === "exercise") {
      /* FX-1363：让位后的文字盒（图标在左，时/分在图标右边等分）。 */
      const half = Math.max(1, (Number(textBox.w) || 0) / 2);
      emit("exercise_hour_rect", partRectValue(style, "hour", { ...textBox, w: half }, "hcenter"));
      emit("exercise_minute_rect", partRectValue(style, "minute", { ...textBox, x: (Number(textBox.x) || 0) + half, w: half }, "hcenter"));
      emit("exercise_font", font.value);
      if (color && !style.colorUnset && colorKeyAllowed("exercise_font_color")) emit("exercise_font_color", fontTintColor(color, font.value, importSrc));
      return;
    }
    const keys = NUMBER_READOUT_KEYS[metric];
    if (!keys) {
      warnings.push(`${c.id}: number.metric="${metric}" 在 R12-b 没有可靠 COROS 映射，已跳过`);
      return;
    }
    /* FX-1242：先写 gate，再写 rect/font；否则 BIN 编译器会认为这一组不存在。 */
    const gateKey = NUMBER_GATE_KEYS[metric];
    if (gateKey) {
      /* FX-1520u：源包给了指标图标自己的位置（style.gateAt ← weather_<m>_icon_pos）就照它写。 */
      const at = style && style.gateAt && typeof style.gateAt === "object" ? style.gateAt : null;
      const gx = at && Number.isFinite(Number(at.x))
        ? Math.max(0, Math.min(s, Math.round(Number(at.x) * s / 800)))
        : Math.max(0, Math.min(s, Math.round((Number(box.x) || 0) * s / 800)));
      const gy = at && Number.isFinite(Number(at.y))
        ? Math.max(0, Math.min(s, Math.round(Number(at.y) * s / 800)))
        : Math.max(0, Math.min(s, Math.round((Number(box.y) || 0) * s / 800)));
      emit(gateKey, `{${gx},${gy}}`);
    }
    emit(keys[0], rect);
    emit(keys[1], font.value);
    if (color && keys[2] && colorKeyAllowed(keys[2])) emit(keys[2], fontTintColor(color, font.value, importSrc));
    /* FX-1354：UV / AQI 的真实等级帧（weather_uv_level_icon / weather_aqi_level_icon，6/7 帧）。
       帧目录来自源模板（官方包实测），发布写同一个目录路径；没有帧就明确告警、不造占位。 */
    if (metric === "weather_uv" || metric === "weather_aqi") {
      const set = stateFrameSetOfMetric(metric);
      const dir = metric === "weather_uv" ? templateFonts?.uvLevel : templateFonts?.aqiLevel;
      if (set && dir) {
        const rawPos = metric === "weather_uv" ? templateFonts?.uvLevelPos : templateFonts?.aqiLevelPos;
        const sourceScreen = Number(templateFonts?.sourceScreen) > 0 ? Number(templateFonts.sourceScreen) : s;
        const k = s / sourceScreen;
        emit(set.dirKey, dir);
        emit(set.posKey, rawPos
          ? scaleChartGeometry(set.posKey, rawPos, k)
          : `{${posFloor(Math.round((Number(box.x) || 0) * px))},${posFloor(Math.round((Number(box.y) || 0) * px))}}`);
      } else if (set) {
        warnings.push(`${c.id}: 当前模板里没有 ${set.dirKey}（${set.framesLabel}），这次不显示${set.label}等级图标。`);
      }
    }
    if (metric === "floors" || metric === "date_year") controlMetrics.push(`${c.id}(${metric})`);
    if (color && !keys[2]) warnings.push(`${c.id}: ${metric} 没有 *_font_color 键；颜色只由随包字模像素决定。`);
    if (metric === "floors" || metric === "date_year") controlMetrics.push(`${c.id}(${metric})`);
    if (c.binding?.showIcon) warnings.push(`${c.id}: showIcon 的图标已在浏览器烘进背景图，固件不再单独生成 control_*_icon`);
    if (c.binding?.showUnit) warnings.push(`${c.id}: showUnit 的单位文本已在浏览器烘进背景`);
  };

  const addBattery = (c) => {
    const d = defaultsFor("battery");
    const b = { ...(d.binding || {}), ...(c.binding || {}) };
    const style = { ...(d.style || {}), ...(c.style || {}) };
    const factor = opacityOf(c);
    if (factor <= 0) return;
    const box = componentBox(c, "battery");
    /* FX-1450：静态图标模式 —— 图标由浏览器烘进 background.png（与步数/心率同一条通道），
       这里不再写 `battery_icon_dir`（12 帧固件键），只给百分比数字留出图标的位置。 */
    const staticIcon = String(b.iconMode || "") === "static";
    /* FX-1520c：电量图标与预览同根同源。
       发布时如果为电量生成/导入了 12 帧，style.batteryIconFontId 指向这套帧；
       编译只认它，不再退回模板/内置默认图标（那会让表上与预览长得不一样）。 */
    let explicitBatteryFont = null;
    if (!staticIcon) {
      const explicitId = String(style.batteryIconFontId || "").trim();
      const folder = /^[A-Za-z0-9_-]{1,64}$/.test(explicitId) ? `${explicitId}__battery` : "";
      if (folder) {
        const frames = fonts instanceof Map ? fonts.get(folder) : null;
        if (frames && frames.size) {
          if (frames.size !== 12) {
            warnings.push(`BATTERY_FRAME_COUNT_PARTIAL: ${c.id}: 电量图标字库只有 ${frames.size} 帧（应为 12 帧：00 充电 + 01–11 电量）；不补占位帧。`);
          }
          const folderId = aod ? `${folder}__aod` : folder;
          fontsUsed.add(folderId);
          explicitBatteryFont = { value: `studio\\${folderId}`, folderId };
        }
      }
    }
    /* FX-1520t（站长：「Link 明明没有图标，我们偏偏放个图标在那里」）：
       只有**真要图标**（没被静态图标模式接管、showIcon !== false）才去找图标字库；
       导入稿还额外禁止退回默认点阵 df_battery —— 那是我们自己造的字模，源包里没有。 */
    const importedDesign = Boolean(design && design.importMeta);
    const wantsIcon = !staticIcon && b.showIcon !== false;
    const iconFont = !wantsIcon ? null : (explicitBatteryFont || resolveComponentFont(c, "battery", "battery", style, s, fonts, fontsUsed, aod, "", {
      fallback: templateFonts?.batteryIcon,
      allowBuiltin: false,
      defaultFolder: importedDesign ? "" : "df_battery",
    }));
    const font = resolveComponentFont(c, "digits", "battery", style, s, fonts, fontsUsed, aod, "", {
      fallback: templateFonts?.battery || templateFonts?.digits,
      defaultFolder: "auto", builtinCodes: templateFonts?.builtin,
    });
    const customFont = Boolean((iconFont?.folderId) || font.folderId);
    const color = colorValue(style, aod && !customFont && !aodExplicitColor.has(String(c.id)) ? AOD_DIM_FACTOR * factor : 1);
    const px = s / 800;
    const boxPx = boxPxOf(box, px);
    let iconW = 0;
    const hasIcon = staticIcon
      ? b.showIcon !== false
      : Boolean(iconFont?.folderId)
        || Boolean(String(iconFont?.value || "").trim() && !/^\d{1,2}[A-Z]?$/.test(String(iconFont.value).trim()));
    if (staticIcon) {
      /* 与预览/烘焙同一份图标槽几何（IconSlot.mjs）：数字让到图标右边，不压图标。 */
      const slot = metricIconSlot(boxPx, {
        iconScale: style.iconScale,
        dx: (Number(style.iconOffsetX) || 0) * px,
        dy: (Number(style.iconOffsetY) || 0) * px,
      });
      iconW = slot.size;
    } else if (hasIcon) {
      const metric = fontMetrics instanceof Map ? fontMetrics.get(iconFont.value) : null;
      /* FX-1520t：导入稿的电池图标有自己的绝对位置（style.iconAt ← battery_icon_pos）——
         它**不占**文字槽，所以文字盒保持源包给的矩形（否则宽度会被吃掉一截）。 */
      const iconAt = style && style.iconAt && typeof style.iconAt === "object" ? style.iconAt : null;
      /* FX-1666：模板帧的 metric 是**源尺寸**，这里必须补上图标缩放；
         显式 12 帧（导入/内置生成）的 metric 已经是目标尺寸，不能再乘一次。 */
      const iconScale = clampIconScale(style.iconScale);
      const frameScale = explicitBatteryFont ? 1 : iconScale;
      iconW = iconAt ? 0 : (metric && metric.w > 0
        ? Math.max(1, Math.round(metric.w * frameScale))
        : Math.max(8, Math.round(Math.min(boxPx.w, boxPx.h * 1.8) * frameScale)));
      const iconH = metric && metric.h > 0
        ? Math.max(6, Math.round(metric.h * frameScale))
        : Math.max(6, Math.round(boxPx.h * frameScale));
      const isControlFamily = String(b.keyFamily || "") === "control";
      const originPx = { x: origin800.x * px, y: origin800.y * px };
      const rawX = iconAt && Number.isFinite(Number(iconAt.x))
        ? Number(iconAt.x) * px
        : boxPx.x + (Number(style.iconOffsetX) || 0) * px;
      const rawY = iconAt && Number.isFinite(Number(iconAt.y))
        ? Number(iconAt.y) * px
        : boxPx.y + (boxPx.h - iconH) / 2 + (Number(style.iconOffsetY) || 0) * px;
      const x = posFloor(Math.round(rawX - (isControlFamily ? originPx.x : 0)));
      const y = posFloor(Math.round(rawY - (isControlFamily ? originPx.y : 0)));
      /* FX-1520q：源包是控件槽家族 ⇒ 电量图标也走 control_*。 */
      const batteryFamily = String(b.keyFamily || "") === "control" ? "control_" : "";
      /* FX-1520y：息屏的电量图标位置由 AODconfig 决定（实测与亮屏差 1px，或 {0,0} 表示息屏不显示）。 */
      const ownBatteryPos = aodPosPx(`${batteryFamily}battery_icon_pos`) || aodPosPx("battery_icon_pos");
      if (ownBatteryPos) {
        emit(`${batteryFamily}battery_icon_pos`, `{${ownBatteryPos.x},${ownBatteryPos.y}}`);
      } else {
        emit(`${batteryFamily}battery_icon_pos`, `{${x},${y}}`);
      }
      emit(`${batteryFamily}battery_icon_dir`, iconFont.value);
    }
    if (b.showPercent !== true) {
      if (!hasIcon) warnings.push(`${c.id}: 电量既没有 12 帧图标字库，也没有开百分比，发布后不显示`);
      return;
    }
    const textBox = iconW > 0
      ? {
        ...box,
        x: (Number(box.x) || 0) + iconW / px + 4 / px,
        w: Math.max(1, (Number(box.w) || 0) - iconW / px - 4 / px),
      }
      : box;
    const batteryLevelFamily = String(b.keyFamily || "") === "control" ? "control_" : "";
    /* 2026-12-27：电量百分比是 3 位（100%）固定格，不足 3×帧宽时预先外扩，避免固件把「82」
       按 3 位宽压小；同时高度不足帧高也补齐。只对 studio\\ 随包字库生效。 */
    const batteryBoxRaw = batteryLevelFamily === "control_" ? controlBox(textBox) : textBox;
    const batteryBoxFit = fitStudioFontRectBox(
      batteryBoxRaw, font.value, fontMetrics, s, alignOf(style), alignVOf(style), 3,
    );
    emit(`${batteryLevelFamily}battery_level_rect`, rectValue(
      batteryBoxFit,
      s, alignOf(style), 0, alignVOf(style),
    ));
    emit(`${batteryLevelFamily}battery_level_font`, font.value);
    if (color && batteryLevelFamily !== "control_" && !style.colorUnset && colorKeyAllowed("battery_level_font_color")) emit("battery_level_font_color", fontTintColor(color, font.value, importSrc));
  };

  const addProgress = (c) => {
    const d = defaultsFor("progress");
    const b = { ...(d.binding || {}), ...(c.binding || {}) };
    const style = { ...(d.style || {}), ...(c.style || {}) };
    const factor = opacityOf(c);
    if (factor <= 0) return;
    const box = componentBox(c, "progress");
    const target = b.target === "kcal" || b.target === "calories" ? "kcal" : "exercise";
    const color = colorValue(style, aod && !aodExplicitColor.has(String(c.id)) ? AOD_DIM_FACTOR * factor : 1);
    if (b.kind === "bar") {
      /* FX-1176：进度条 rect 的第 5 段不是文字对齐，而是**填充方向** ——
         CorosLink `rectProgressAlignment()`：left|vcenter / right|vcenter /
         hcenter|top / hcenter|bottom。以前写 alignOf(style)（默认 hcenter|vcenter）
         ⇒ 固件从中心向两边填，跟预览的「从底部涨上去」不是一回事。 */
      const direction = String(b.fillDirection || "bottomUp");
      const flags = direction === "topDown" ? "hcenter|top"
        : direction === "leftToRight" ? "left|vcenter"
          : direction === "rightToLeft" ? "right|vcenter"
            : "hcenter|bottom";
      emit(`${target}_progress_rect`, rectValueFlags(box, s, flags));
      if (color) emit(`${target}_progress_color`, color);
      if (!["bottomUp", "topDown", "leftToRight", "rightToLeft"].includes(direction)) {
        warnings.push(`${c.id}: progress.fillDirection="${direction}" 不在固件四种方向里，已按 bottomUp 写`);
      }
      return;
    }
    /* arc：8 个数 = {cx,cy,rx,ry,起始角,结束角,描边宽,背景开关}
       （与 CorosLink `buildKcalProgressOverrides` / `buildExerciseProgressOverrides`
       完全同形；第 8 位 = `arc.background ? 1 : 0`，对应我们的 drawRemaining）。
       ⚠ 这两个键不在 BIN 字段表里（CorosLink 也照写），行为与上游一致，不要"修"掉。 */
    const sx = s / 800;
    const cx = clampScreen(((Number(box.x) || 0) + (Number(box.w) || 0) / 2) * sx, s);
    const cy = clampScreen(((Number(box.y) || 0) + (Number(box.h) || 0) / 2) * sx, s);
    const rx = Math.max(1, Math.round(((Number(box.w) || 0) / 2) * sx));
    const ry = Math.max(1, Math.round(((Number(box.h) || 0) / 2) * sx));
    const start = Math.round(Number.isFinite(Number(b.startDeg)) ? Number(b.startDeg) : -90);
    const end = Math.round(Number.isFinite(Number(b.endDeg)) ? Number(b.endDeg) : 270);
    const thickness = Math.max(1, Math.round((Number(b.thickness) || 10) * sx));
    emit(`${target}_progress_arc`, `{${cx},${cy},${rx},${ry},${start},${end},${thickness},${b.drawRemaining === false ? 0 : 1}}`);
    if (color) emit(`${target}_progress_arc_color`, color);
  };

  /* FX-1520m：状态图标（蓝牙 / 勿扰）—— 位置 + 两张原图（on/off）。
     固件按状态自己选帧；我们只写键与文件路径（文件名由 stateIconPlan 统一给）。 */
  const addStateIcon = (c) => {
    const d = defaultsFor("stateIcon");
    const b = { ...(d.binding || {}), ...(c.binding || {}) };
    const def = STATE_ICON_DEFS[b.kind];
    if (!def) {
      warnings.push(`${c.id}: stateIcon.kind="${b.kind}" 不在支持范围（bluetooth / no_disturb），这层不写`);
      return;
    }
    const plan = stateIconPlan(c);
    if (!plan.on && !plan.off) {
      if (plan.mode) {
        warnings.push(`STATE_ICON_PAIR_MISSING: ${c.id}: 状态图标只有模式帧（${def.modeKey}）、缺少 on/off 配对；不写占位图，这层不写`);
      } else {
        warnings.push(`${c.id}: 状态图标没有帧（on/off 都空），这层不写`);
      }
      return;
    }
    if (!plan.on) warnings.push(`STATE_ICON_PARTIAL_PAIR: ${c.id}: 状态图标缺 on 帧（不写占位图）`);
    if (!plan.off) warnings.push(`STATE_ICON_PARTIAL_PAIR: ${c.id}: 状态图标缺 off 帧（不写占位图）`);
    const box = componentBox(c, "stateIcon");
    const px = s / 800;
    /* FX-1520y：息屏的状态图标位置由 AODconfig 决定（实测 bluetooth_icon_pos {0,0} 表示息屏不显示）。 */
    const ownPos = aodPosPx(def.pos);
    const x = ownPos ? ownPos.x : posFloor(Math.round((Number(box.x) || 0) * px));
    const y = ownPos ? ownPos.y : posFloor(Math.round((Number(box.y) || 0) * px));
    emit(def.pos, `{${x},${y}}`);
    /* FX-2627：导入稿的状态图标帧若仍是源包那一张（assetId 与源 config 值指向同一文件，
       同分辨率），保留源包键名与原值 —— 编辑态只改被编辑的键，不改写路径；
       用户换过帧（assetId 变了）或源包没有该键时才写包内 icons/<id>-<slot>.png。 */
    const sourceStatusValue = (key) => {
      if (!importSrc || srcScreen !== s) return "";
      const raw = String(aod ? importSrc.aodText : importSrc.text || "");
      const escaped = String(key).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const hit = new RegExp(`^[ \\t]*\\[${escaped}\\][ \\t]*=[ \\t]*([^\\r\\n]*)`, "m").exec(raw);
      return hit ? hit[1].trim() : "";
    };
    const normRel = (value) => String(value || "").replace(/\\/g, "/").replace(/^watchface_\d+x\d+\//i, "").replace(/^\.?\//, "");
    const emitSlot = (slot, frame) => {
      if (!frame) return;
      if (slot === "airplane" || slot === "sleep") {
        const key = def.modeKey;
        const sourceValue = sourceStatusValue(key);
        const sameSourceFrame = Boolean(sourceValue) && normRel(sourceValue) === normRel(frame.assetId);
        emit(key, sameSourceFrame ? sourceValue : frame.file.replace(/\//g, "\\"));
        return;
      }
      const candidates = slot === "on"
        ? (b.kind === "bluetooth" ? ["bluetooth_icon", "bluetooth_on_icon"] : ["no_disturb_icon", "no_disturb_on_icon"])
        : (b.kind === "bluetooth" ? ["bluetooth_off_icon"] : ["no_disturb_off_icon"]);
      const sourceKey = candidates.find((key) => sourceStatusValue(key) !== "");
      const key = sourceKey || (slot === "on" ? def.on : def.off);
      const sourceValue = sourceKey ? sourceStatusValue(sourceKey) : "";
      const sameSourceFrame = Boolean(sourceValue) && normRel(sourceValue) === normRel(frame.assetId);
      emit(key, sameSourceFrame ? sourceValue : frame.file.replace(/\//g, "\\"));
    };
    /* V2-11：固定写回顺序 on → off → 模式位（airplane_icon / sleep_mode_icon）。 */
    emitSlot("on", plan.on);
    emitSlot("off", plan.off);
    emitSlot(def.mode, plan.mode);
  };

  /* FX-1224：AOD「只显示已单独调整的元素」——与预览同一条规则。
     默认 false，老设计一个字节不变。 */
  const aodOnlySelected = aod && design?.modeOverrides?.aod?.onlySelected === true;
  const aodKeptIds = aodOnlySelected
    ? new Set((Array.isArray(design?.modeOverrides?.aod?.components) ? design.modeOverrides.aod.components : [])
      .filter((item) => item && typeof item === "object" && !Array.isArray(item) && item.visible !== false)
      .map((item) => String(item.id || "")))
    : null;

  for (const c of components) {
    if (!c || c.visible === false) continue;
    /* CLINK-G23：subdial 没有固件键 ⇒ 只做预览层，不进发布配置。 */
    if (c.binding?.previewOnly === true) continue;
    if (aodOnlySelected && !aodKeptIds.has(String(c.id || ""))) continue;
    if (aod && opacityOf(c) <= 0) continue;
    const type = c.type;
    activeId = String(c.id || type || "");
    /* FX-1191：描边/阴影/发光到底落在哪儿，按**这条组件真实的字模来源**说清楚：
       · 文字：烘进 background.png（已经在预览里画了）；
       · 时间 + 随包字体：字模扩边 + 每槽 `_pos` 补偿 ⇒ 完整效果；
       · 日期星期/月份标签 + 随包字体：字模扩边 + rect 锚点补偿 ⇒ 完整效果；
       · 其它数字 + 随包字体：固件按帧宽排字 ⇒ 不扩边，效果按格子裁切；
       · 模板字模（没选字体的默认路径）：PNG 来自源模板，效果**不会**被画上去。
       以前这里一刀切说"数字不生效"，既漏了时间，也说不清为什么。 */
    if (hasEffects(c.style)) {
      const dateLabels = type === "date"
        && (c.binding?.showWeekday === true || c.binding?.part === "weekday"
          || (c.binding?.part === "month" && c.binding?.monthFormat === "labels"));
      const customFont = /^[A-Za-z0-9_-]{1,64}$/.test(String(c.style?.fontId || ""));
      if (type === "text") {
        /* 烘焙组件：效果随 background.png 一起进包。 */
      } else if (!customFont) {
        warnings.push(`${c.id}: 描边/阴影/发光没有生效 —— 这个组件用的是源模板字模（PNG 由模板提供）。给它选一个字体（随包字模）后，效果才会烘进字模。`);
      } else if (type === "time" || dateLabels) {
        /* 扩边 + 坐标补偿：完整效果。 */
      } else if (type === "number" || type === "heartRate" || type === "battery" || type === "date") {
        /* FX-2000：不再裁切 —— 帧宽不变，字形按效果扩边量缩进格子，效果完整、字距不变。 */
        warnings.push(`${c.id}: 数字的描边/阴影/发光会缩进字模格子（帧宽不变、字距不变），效果完整；字形会比不开效果时略小。`);
      } else {
        warnings.push(`${c.id}: 描边/阴影/发光只对文字、时间数字与日期标签生效；${type} 没有对应的字模通道。`);
      }
    }
    if (Number(c.rotation) && !supportsRotation(type)) {
      warnings.push(`${c.id}: ${type} 是固件组件，不支持整块旋转；rotation 已按 0° 忽略（界面也不提供旋转控件）`);
    }
    if (Number(c.opacity) < 1) warnings.push(`${c.id}: opacity=${c.opacity} 在 COROS config 里没有文本透明度键，已忽略`);
    if (type === "time") addTime(c);
    else if (type === "analog") addAnalog(c);
    else if (type === "date") addDate(c);
    else if (type === "number") {
      const metric = String(c.binding?.metric || "steps");
      if (metric === "sunrise" || metric === "sunset") addSolar(c, metric);
      else if (metric.startsWith("status_")) addStatus(c, metric.slice("status_".length));
      else if (metric === "complication") addComplication(c);
      else if (metric === "chart_page") addChartPage(c);
      else addNumber(c, metric);
    }
    else if (type === "heartRate") addNumber(c, "heartRate");
    else if (type === "battery") addBattery(c);
    else if (type === "progress") addProgress(c);
    else if (type === "stateIcon") addStateIcon(c);
    else if (BAKED_TYPES.has(type)) {
      /* 烘焙组件在浏览器里已经合成进 background.png；走到这里说明是静态包。 */
    } else {
      warnings.push(`${c.id}: 未知组件 type="${type}"，已跳过`);
    }
  }
  /* FX-1520z（站长 2026-11-25）：「Link 是我勾选哪一项，手表里才出现哪一项」。
     源模板 / 导入包里往往已经带了整族 `control_*`（也常被 mergeTemplateConfig 带回来），
     于是手表仍然列出所有指标 —— 这里把**没勾的**同族键一律发空值（空值 = 这一层不显示）。 */
  if (controlSlotSeen) {
    /* FX-1725：导入稿的清理只针对「源包真的存在」的键。
       以前对没勾的指标**无条件**发空 —— 即使源包根本没有这个键，也会凭空写出
       `[control_temperature_rect]=` 这类空键（实测一份往返多出 9 个）。
       手绘稿（没有源 config）保持原行为：把模板残留清掉。 */
    const keyPresent = (key) => (importSrc ? sourceHasKey(key) : true);
    /* 只有**真的有源 config 原文**时才保护源键；老稿/夹具没有原文 ⇒ 照旧清空。 */
    const hasSourceText = Boolean(String(aod ? (importSrc?.aodText || "") : (importSrc?.text || "")));
    for (const def of DESIGN_CONTROL_METRICS) {
      if (def.date) continue;               /* FX-1638：日期是 6 键一族，单独清理（见下） */
      if (controlSlotSelected.has(def.id)) continue;
      const base = `control_${def.prefix}`;
      const keys = [
        `${base}_rect`, `${base}_pos`, `${base}_font`, `${base}_font_color`,
        `${base}_hour_rect`, `${base}_minute_rect`,
        `${base}_icon`, `${base}_icon_pos`, `${base}_icon_dir`,
      ];
      /* 电量图标的键在固件里叫 control_battery_icon_*（名字里没有 level）。 */
      if (def.id === "battery") {
        keys.push("control_battery_icon_pos", "control_battery_icon_dir", "control_battery_level_icon_pos", "control_battery_level_icon");
      }
      for (const key of keys) {
        /* FX-1720/1725：源包自己写过的键绝不清空；源包/底稿都没有的键也不凭空创建。 */
        if (!keyPresent(key)) continue;
        if (hasSourceText && sourceHasKey(key)) continue;
        emit(key, "");
      }
    }
    /* FX-1638：日期没被勾选（或只勾了别的语言）⇒ 其余语言的 6 键发空，手表里不会
       再残留源模板的日期槽；勾了的那一种语言保持有值。 */
    for (const lang of DATE_LANGS) {
      if (controlDateWrittenLangs.has(lang)) continue;
      for (const part of ["month", "day", "week"]) {
        const rectKey = `control_${lang}_date_${part}_rect`;
        const fontKey = `control_${lang}_date_${part}_font`;
        if (!keyPresent(rectKey) && !keyPresent(fontKey)) continue;
        if (hasSourceText && sourceHasKey(rectKey)) continue;
        if (hasSourceText && sourceHasKey(fontKey)) continue;
        emit(rectKey, "");
        emit(fontKey, "");
      }
    }
  }
  if (controlMetrics.length > 1) {
    warnings.push(`控件槽互斥：${controlMetrics.join("、")} 用的是 control_* 控件键，固件同一时刻只显示一个；想同时显示请改用固定指标（海拔/步数/卡路里/心率/温度）。`);
  }
  for (const [id, hit] of collisions) {
    warnings.push(`${id}: 和 ${hit.owner} 抢同一组固件键（从 ${hit.key} 起），COROS 只认第一次出现的值 ⇒ 这个组件在表上不会单独显示。想两个都显示请把其中一个改成别的类型/部件。`);
  }
  /* FX-1496：原生精灵动画的三个键（**只在亮屏**）。同一个函数里只写一次。 */
  emitAnimationKeys();
  /* FX-1520y：AODconfig 里**写空**的键 ⇒ 我们也照发空值。
     源包就是用"[键]="（空值）把这一层在息屏关掉的（实测 4e141dc6 整族 control_* 全空）。 */
  if (aod && importSrc && Array.isArray(importSrc.aodBlankKeys) && importSrc.aodBlankKeys.length) {
    const blank = new Set(importSrc.aodBlankKeys);
    for (let i = 0; i < lines.length; i += 1) {
      const hit = /^\[([^\]]+)\]=/.exec(String(lines[i]));
      if (hit && blank.has(hit[1])) lines[i] = `[${hit[1]}]=`;
    }
  }
  return { text: applySourceFontDirs(`${lines.join("\n")}\n`), warnings, fontsUsed };
}
/* ---------------- 源模板 config 合并（FX-1181） ----------------
   CorosLink 从不"从零生成 config"：它读取源模板的 config，然后把要改的键**盖上去**。
   从零生成会丢掉模板里那些固件确实要读的元键（`watchface_time_format` 等），
   表上就会出现"结构对、但整体怪"的现象。
   这里做同一件事：保留模板的**元键/骨架**，丢掉它的元素键（blank start），
   我们的值覆盖同名键、其余追加。 */
const CONFIG_SKELETON_KEYS = new Set([
  "background_icon", "background_icon_pos", "watchface_thmb_icon", "rect_control1_pos",
  /* FX-1965：源包的这几个「元键」决定 12/24 小时、指针层和默认主题色；
     以前重编译会丢，导出的表盘时间格式/主题就可能和原包不一致。 */
  "watchface_time_format", "watchface_point_layer", "watchface_default_theme_color",
]);

function parseConfigLines(text) {
  const out = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const match = line.match(/^\s*\[([^\]]+)\]\s*=(.*)$/);
    if (!match) continue;
    const key = match[1].trim();
    if (!key || out.some((item) => item.key === key)) continue; /* 第一次出现生效 */
    out.push({ key, value: match[2].trim() });
  }
  return out;
}

export function mergeTemplateConfig(templateText, generatedText, options = {}) {
  const template = parseConfigLines(templateText);
  if (!template.length) return String(generatedText || "");
  const generated = parseConfigLines(generatedText);
  const genMap = new Map(generated.map((item) => [item.key, item.value]));
  /* FX-1343：配置图标（负号）在「停用 / 没有替换」时必须**保留模板值**，
     而在 `removedLayers` 里时才真正删掉。两个集合由编译链按 ConfigAssets 的计划给出。 */
  const preserve = new Set(Array.isArray(options.preserveKeys) ? options.preserveKeys : []);
  const drop = new Set(Array.isArray(options.dropKeys) ? options.dropKeys : []);
  /* FX-2627：这些骨架键（目前只有 watchface_thmb_icon）在编辑态仍保留模板原值，
     与 CorosLink「源 config + 只改被编辑的键」同口径；否则导入源包改一个颜色会
     顺手把 watchface_thmb_icon 从源素材换成 thmb.png（目标包还多出一张 thmb.png）。 */
  const keepTemplate = new Set(Array.isArray(options.keepTemplateKeys) ? options.keepTemplateKeys : []);
  /* FX-2627：导入源包同一屏编辑态，源模板里明确声明的空键（例如未配置语言的 month/week
     空矩形/空字库）保留为空白行 —— CorosLink 只是在源 config 上改被编辑的键，这些空声明还在；
     以前被 mergeTemplateConfig 当「元素键」删掉，编辑一个颜色就少 20+ 行。 */
  const keepBlankTemplate = options.keepBlankTemplateElements === true;
  const isElement = (key) => {
    if (drop.has(key)) return true;
    if (preserve.has(key)) return false;
    /* FX-1361：设计拥有的间接键（圆环 / 心率 / 图表 plot）与 FIELDS 元素键同一口径：
       模板里有、这次没生成 ⇒ 删掉。否则"没加圆环表上却有圆环"。 */
    if (DESIGN_OWNED_INDIRECT_KEYS.includes(key)) return true;
    return (key in FIELDS || key in COLORS) && !CONFIG_SKELETON_KEYS.has(key);
  };
  const out = [];
  const used = new Set();
  for (const item of template) {
    if (isElement(item.key) && !(keepBlankTemplate && String(item.value || "").trim() === "")) continue;
    /* 时间格式必须显式关掉 autoalign（我们的时间是自己排的槽位）。 */
    const keepTemplateValue = keepTemplate.has(item.key) && String(item.value || "").trim() !== "";
    const value = item.key === "watchface_time_format" ? "0"
      : (keepTemplateValue ? item.value : (genMap.has(item.key) ? genMap.get(item.key) : item.value));
    out.push({ key: item.key, value });
    if (genMap.has(item.key)) used.add(item.key);
  }
  for (const item of generated) {
    if (used.has(item.key)) continue;
    out.push(item);
  }
  return `${out.map((item) => `[${item.key}]=${item.value}`).join("\n")}\n`;
}

/* FX-1520l（P0 保真）：把**导入时没建模**的源配置键原样写回。
   为什么必须做：CorosLink 的编辑器以「源归档 + 差量」工作，未改的键天然还在；
   我们是从设计稿重新生成 config，不认识的键（图表/天气图标/状态图标/农历…）会被整段抹掉。
   规则：
     · 只回 `importMeta.sourceConfig.unmodeled` 里记下的键（我们建模过的键永远以设计稿为准，
       这样"删掉某层"仍然生效）；
     · 源机型 == 目标分辨率时连几何值一起回；不同分辨率只回非几何键（颜色/目录/开关），
       几何键跳过并明确告警 —— 绝不把 390 的坐标粘到 240 上；
     · 已存在同名键不覆盖（第一次出现生效，与 COROS 的解析一致）。 */
const SOURCE_GEOMETRY_KEY = /(?:^|_)(?:pos|rect|hour_rect|minute_rect|arc|arc_color|icon_pos)$/;

/* FX-1520n：跨分辨率透传的几何缩放。
   证据：官方 `electron/watchfaceCompiler/fields.ts` 里带 `{…}` 值的类型只有两种 ——
   `pos`（两个数 = x,y）与 `rect`（四个数 = x0,y0,x1,y1，后面可跟 `left|top` 之类的对齐标记）。
   所以这里**只按值形状**缩放，不靠键名单猜：
     · `{a,b}`      → 位置，两轴乘 k；
     · `{a,b,c,d[,flags]}` → 矩形，四个数都乘 k（等比 k 下与 CorosLink 的
       `scaleConfigRectValue` 绕中心缩放结果一致），对齐标记原样保留；
     · 其它形状（圆弧的 6 数写法等）没有证据 ⇒ 不缩放，交给调用方告警。
   为什么必须缩：不缩就等于把 390 的坐标粘到 240 上（图标跑到表外）；缩了即使
   素材像素不跟着变，也至少位置/占位是对的，而且会明确告诉用户。 */
function scaleConfigGeometry(value) {
  const raw = String(value || "").trim();
  const pos = /^\{\s*(-?\d+)\s*,\s*(-?\d+)\s*\}$/.exec(raw);
  if (pos) return { kind: "pos", numbers: [Number(pos[1]), Number(pos[2])], flags: "" };
  const rect = /^\{\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*(?:,\s*([^}]*))?\}$/.exec(raw);
  if (rect) {
    const flags = String(rect[5] || "").trim();
    /* 四个数后面紧跟的还是数字 ⇒ 这不是「x0,y0,x1,y1 + 对齐标记」矩形
       （圆弧一类是 5–6 个数），语义没有证据 ⇒ 返回 null，由调用方跳过并告警。 */
    if (flags && /^-?\d/.test(flags)) return null;
    return {
      kind: "rect",
      numbers: [Number(rect[1]), Number(rect[2]), Number(rect[3]), Number(rect[4])],
      flags,
    };
  }
  return null;
}

function scaleGeometryValue(value, k) {
  const geo = scaleConfigGeometry(value);
  if (!geo || !(k > 0) || k === 1) return null;
  const nums = geo.numbers.map((n) => Math.round(n * k));
  return geo.kind === "pos"
    ? `{${nums[0]},${nums[1]}}`
    : `{${nums[0]},${nums[1]},${nums[2]},${nums[3]}${geo.flags ? `,${geo.flags}` : ""}}`;
}

/* FX-1520q：`control_*` 家族在源包里是**相对 `rect_control1_pos` 的偏移**。
   我们编译时固定写 `rect_control1_pos={0,0}`（见 buildCorosConfig 的骨架键），
   所以透传这些键之前必须先把原点加回去，否则控件槽会整体挪到左上角。 */
function offsetControlGeometry(value, origin) {
  if (!origin || typeof origin !== "object") return value;
  const dx = Number(origin.x) || 0;
  const dy = Number(origin.y) || 0;
  if (!dx && !dy) return value;
  const geo = scaleConfigGeometry(value);
  if (!geo) return value;
  const n = geo.numbers;
  const nums = geo.kind === "pos" ? [n[0] + dx, n[1] + dy] : [n[0] + dx, n[1] + dy, n[2] + dx, n[3] + dy];
  return geo.kind === "pos"
    ? `{${nums[0]},${nums[1]}}`
    : `{${nums[0]},${nums[1]},${nums[2]},${nums[3]}${geo.flags ? `,${geo.flags}` : ""}}`;
}

/**
 * FX-1725：颜色键以源包为准补齐。
 * 官方包的颜色键（`*_font_color`）与几何无关，同分辨率下完全可以照抄；
 * 我们生成稿因为 `colorUnset` / 电量槽等分支偶尔漏写，会把源包的颜色丢掉（表上变白）。
 * 只补**源包有、生成稿没有**的颜色键；值不动。
 */
export function restoreSourceColorKeys(generatedText, sourceText) {
  return restoreSourceKeys(generatedText, sourceText, /_font_color$/);
}

/**
 * FX-1726：素材/居中位置键以源包为准补齐（`*_icon` / `*_icon_dir` / `time_center_pos`）。
 * 只补**源包里真的存在对应文件**的图标位，避免把悬空引用带进产物。
 */
export function restoreSourceIconKeys(generatedText, sourceText, { layoutName = "", baseNames = null, fonts = null } = {}) {
  if (!(baseNames instanceof Set) || !baseNames.size) return String(generatedText || "");
  const exists = (value) => {
    const rel = String(value || "").replace(/\\/g, "/").replace(/^\.?\//, "");
    if (!rel) return true;
    if (baseNames.has(`${layoutName}/${rel}`)) return true;
    if (baseNames.has(`${layoutName}/studio/${rel}`)) return true;
    if (baseNames.has(`${layoutName}/${rel}/00.png`)) return true;
    if (fonts instanceof Map && fonts.get(rel)) return true;
    return false;
  };
  const src = parseConfigLines(String(sourceText || "")).filter((item) => {
    if (/^arc_cut_icon(?:_pos)?$/.test(item.key)) return false;   /* FX-1706 由专门逻辑处理 */
    if (item.key === "time_center_pos") return true;
    if (!/_icon(?:_dir|\d+)?$/.test(item.key)) return false;
    const value = String(item.value || "").trim();
    return value === "" || exists(value);
  });
  if (!src.length) return String(generatedText || "");
  const gen = parseConfigLines(String(generatedText || ""));
  const have = new Set(gen.map((item) => item.key));
  const extra = src.filter((item) => !have.has(item.key));
  if (!extra.length) return String(generatedText || "");
  return `${String(generatedText || "").replace(/\s*$/, "")}\n${extra.map((item) => `[${item.key}]=${item.value}`).join("\n")}\n`;
}

/**
 * FX-1726：把**悬空的字库引用**收回到内置字库。
 * 真实包里偶见某个语言目录只在另一个布局；照写就会「引用了包里没有的资源」。
 * 只改 `*_font` 的值，不改几何/颜色；周/月退到 `studio\df_week` / `studio\df_month`。
 */
export function sanitizeDanglingFontRefs(text, { layoutName = "", baseNames = null, fonts = null } = {}) {
  if (!(baseNames instanceof Set) || !baseNames.size) return String(text || "");
  const exists = (rel) => {
    const r = String(rel || "").replace(/\\/g, "/").replace(/^studio\//, "");
    if (!r) return true;
    if (/^(0[1-9][A-Z]?)$/.test(r)) return true;
    /* FX-1726：内置兜底字库（我们每次都会写）永远视为有效。 */
    if (/^df_(?:0[1-9]|week|month)$/.test(r)) return true;
    if (baseNames.has(`${layoutName}/studio/${r}/00.png`)) return true;
    if (baseNames.has(`${layoutName}/${r}/00.png`)) return true;
    if (fonts instanceof Map && fonts.get(r)) return true;
    /* 2026-12-15（对账）：`__aod` 字模目录是编译期从亮屏基础字模压暗出来的副本，
       字体表里只有基础 id（如 f_c_date_12__week），没有 `__aod` 键。
       以前这里不认基础 id ⇒ 生成的 `studio\f_c_date_12__week__aod` 被当成悬空引用
       整段替换成 `studio\df_week`（网页端是对的，App 息屏星期字模全丢）。 */
    if (/__aod$/.test(r)) {
      const base = r.slice(0, -"__aod".length);
      if (fonts instanceof Map && fonts.get(base)) return true;
      if (baseNames.has(`${layoutName}/studio/${base}/00.png`)) return true;
      if (baseNames.has(`${layoutName}/${base}/00.png`)) return true;
    }
    return false;
  };
  return String(text || "").split(/\r?\n/).map((line) => {
    const m = /^\[([^\]]+_font)\]\s*=(.*)$/.exec(line);
    if (!m) return line;
    const key = m[1];
    const value = m[2].trim();
    if (!value || /^\d+$/.test(value)) return line;
    if (exists(value)) return line;
    if (/_week_font$/.test(key)) return `[${key}]=studio\\df_week`;
    if (/_month_font$/.test(key)) return `[${key}]=studio\\df_month`;
    return line;
  }).join("\n");
}

function restoreSourceKeys(generatedText, sourceText, keyPattern) {
  const src = parseConfigLines(String(sourceText || ""))
    .filter((item) => keyPattern.test(item.key)
      && (/^(?:0x[0-9a-fA-F]+|#[0-9a-fA-F]{6})$/.test(String(item.value || "").trim()) || String(item.value || "").trim() === ""));
  if (!src.length) return String(generatedText || "");
  const gen = parseConfigLines(String(generatedText || ""));
  const have = new Set(gen.map((item) => item.key));
  const extra = src.filter((item) => !have.has(item.key));
  if (!extra.length) return String(generatedText || "");
  return `${String(generatedText || "").replace(/\s*$/, "")}\n${extra.map((item) => `[${item.key}]=${item.value}`).join("\n")}\n`;
}

/**
 * FX-1724（站长 2026-11-30）：「不要自己发明机制」—— 息屏键集以源包为准。
 * 生成稿里**源包本来就有的键**用新值（跟随亮屏/用户修改），
 * **源包没有的键直接丢掉**；源包有、生成稿没写的键按源值补回。
 * 只有用户明确编辑过息屏（`modeOverrides.aod`）时才允许新增键。
 *
 * FX-1760（站长 2026-12-01 真机截图）：补回只许补**我们没建模的键**（`keepKeys`，
 * 即导入时记下的 `importMeta.sourceConfig.unmodeled`：图表 / 天气 / 挖空遮罩…）。
 * 建模过的层（日期 / 星期 / 电量 / 时间 / 屏心装饰）如果这次没生成，
 * 就说明**设计稿里已经没有这一层**（用户删了，或息屏从没配置过）——
 * 以前照样按源值补回，表上就会画出编辑器里根本不存在的东西：
 * 站长见到「数字歪了」「什么鬼」，实际是源包的月份 / 星期 / 装饰图被复活。
 */
export function preserveAodSourceKeySet(generatedText, sourceText, { allowExtra = false, keepKeys = null, warnings = null } = {}) {
  if (allowExtra) return String(generatedText || "");
  const src = parseConfigLines(String(sourceText || ""));
  if (!src.length) return String(generatedText || "");
  const gen = parseConfigLines(String(generatedText || ""));
  const srcKeys = new Set(src.map((item) => item.key));
  const genKeys = new Set(gen.map((item) => item.key));
  /* keepKeys 缺省（老草稿没有 importMeta）⇒ 维持旧行为：源包的键全补回。 */
  const keep = keepKeys ? new Set([...keepKeys].map((key) => String(key))) : null;
  const staleArcCut = /^\s*\[arc_cut_icon\]\s*=\s*(?:[\\/])?AODbg\.png\s*$/mi.test(String(sourceText || ""));
  const out = gen.filter((item) => srcKeys.has(item.key));
  let dropped = 0;
  for (const item of src) {
    if (genKeys.has(item.key)) continue;
    /* FX-1706：旧版把 AODbg 塞进 arc_cut_icon —— 不能因为「源包有」就补回来。 */
    if (staleArcCut && /^arc_cut_icon(?:_pos)?$/.test(item.key)) continue;
    if (keep && !keep.has(item.key) && !CONFIG_SKELETON_KEYS.has(item.key)) { dropped += 1; continue; }
    out.push(item);
  }
  if (dropped > 0 && Array.isArray(warnings)) {
    warnings.push(`息屏：源包里有 ${dropped} 项在你当前的设计里已经没有了，这次不再画到表上（以前会照源包补回，导致表上多出编辑器里看不到的内容）。`);
  }
  return `${out.map((item) => `[${item.key}]=${item.value}`).join("\n")}\n`;
}

export function mergeUnmodeledSourceKeys(text, sourceConfig, { screen = 0, aod = false, warnings = [], hasAsset = null, hasAssetDir = null, dropKeys = [] } = {}) {
  const src = sourceConfig && typeof sourceConfig === "object" ? sourceConfig : null;
  if (!src) return String(text || "");
  const raw = aod ? String(src.aodText || "") : String(src.text || "");
  const keys = new Set(Array.isArray(src.unmodeled) ? src.unmodeled.map(String) : []);
  const dropped = new Set(Array.isArray(dropKeys) ? dropKeys.map(String) : []);
  if (!raw || !keys.size) return String(text || "");
  const existing = new Set(parseConfigLines(text).map((item) => item.key));
  const sourceScreen = Number(src.screen) || 0;
  const sameScreen = sourceScreen > 0 && Number(screen) > 0 && sourceScreen === Number(screen);
  const scaleK = !sameScreen && sourceScreen > 0 && Number(screen) > 0 ? Number(screen) / sourceScreen : 0;
  /* 值像资源引用吗？（路径 / PNG / 目录名）—— 这类键只有产物里真有那份文件才能写，
     否则安装性自检会判「引用了包里不存在的资源」并整单拒绝。 */
  const looksAsset = (v) => /[\\/]/.test(v) || /\.(?:png|bmp|jpg|jpeg)$/i.test(v);
  const assetOk = (v) => {
    if (typeof hasAssetDir === "function" && hasAssetDir(v)) return true;
    if (!looksAsset(v)) return true;
    return typeof hasAsset === "function" && hasAsset(v);
  };
  const extra = [];
  let scaledGeometry = 0, skippedGeometry = 0, skippedAsset = 0;
  /* FX-1706：旧版我们把 AODbg.png 塞进 `arc_cut_icon`（官方包这个键是透明挖空图）。
     真机实测：睡眠模式会把这张不透明整屏图当顶层遮罩 ⇒ 元素全被盖住。
     重发旧包时源包还带着这两行 —— 只要值指向 AODbg.png，就当它是我方历史产物，不再透传。 */
  const staleArcCut = aod && /^\s*\[arc_cut_icon\]\s*=\s*(?:[\\/])?AODbg\.png\s*$/mi.test(raw);
  /* FX-1520q：控件槽原点 —— `control_*` 键的量在源包里是相对它的偏移，
     而编译固定写 `rect_control1_pos={0,0}` ⇒ 透传前先把原点加回去。 */
  const controlOrigin = src.controlOrigin && typeof src.controlOrigin === "object" ? src.controlOrigin : null;
  for (const item of parseConfigLines(raw)) {
    if (!keys.has(item.key) || existing.has(item.key) || dropped.has(item.key)) continue;
    if (!item.value || item.value.startsWith("#")) continue;
    if (staleArcCut && /^arc_cut_icon(?:_pos)?$/.test(item.key)) continue;
    let value = item.value;
    /* FX-1520u：编译现在**保留源包原点**（`rect_control1_pos` 照抄），所以透传的 control_* 值
       也保持源包的相对形式，不再加原点。 */
    if (!sameScreen) {
      const scaled = scaleGeometryValue(value, scaleK);
      if (scaled) {
        value = scaled;
        scaledGeometry += 1;
      } else if (SOURCE_GEOMETRY_KEY.test(item.key)) {
        skippedGeometry += 1;
        continue;
      }
    }
    if (!assetOk(value)) { skippedAsset += 1; continue; }
    extra.push({ key: item.key, value });
    existing.add(item.key);
  }
  if (scaledGeometry) {
    warnings.push(`源机型 ${sourceScreen} → 目标 ${Number(screen)}：${scaledGeometry} 个未建模的几何键（位置/矩形）已按比例缩放；`
      + "它们引用的图标素材仍是源分辨率的像素（固件按原图尺寸贴，可能比设计稿里偏小）。");
  }
  if (skippedGeometry) {
    warnings.push(`源配置里有 ${skippedGeometry} 个未建模的几何键（圆弧/其它写法）无法安全按比例换算，这次没有沿用；其余未建模键已保留。`);
  }
  if (skippedAsset) {
    warnings.push(`源配置里有 ${skippedAsset} 个未建模的键引用了包里没有的素材（图标/字库目录），这次未写回；带素材的透传是下一步（先把这些文件随包带过来）。`);
  }
  if (extra.length) {
    warnings.push(`已原样保留 ${extra.length} 个我们还没建模的源配置键（源模板的新功能不会因为导入而被抹掉）。`);
    return `${String(text || "").replace(/\s*$/, "")}\n${extra.map((item) => `[${item.key}]=${item.value}`).join("\n")}\n`;
  }
  return String(text || "");
}

/* FX-1364：清空空键 —— 上游发布选项。只删「值真的为空」的 `[key]=` 行，
   注释行与有值的键一个不动（不做 trim/改格式）。 */
export function stripEmptyConfigKeys(text) {
  return String(text || "")
    .split(/\r?\n/)
    .filter((line) => !/^\s*\[[^\]]+\]\s*=\s*$/.test(line))
    .join("\n");
}

function readBaseConfigText(zipBytes, layout, name = "config.txt") {
  if (!zipBytes) return "";
  try {
    const entries = readZipEntries(Buffer.from(zipBytes));
    const entry = entries.find((item) => item.name === `${layout}/${name}`);
    return entry ? Buffer.from(entry.data).toString("utf8") : "";
  } catch { return ""; }
}



/* ---------------- PNG 背景 ---------------- */
function solidPng(size, color) {
  const hex = /^#[0-9a-fA-F]{6}$/.test(String(color || "")) ? String(color).slice(1) : "000000";
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  const rgba = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i += 1) {
    rgba[i * 4] = r; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = b; rgba[i * 4 + 3] = 255;
  }
  return encodePngRgba(rgba, size, size);
}

function coverPng(raw, size, zoom = 1, offsetX = 0, offsetY = 0) {
  const img = decodePng(Buffer.from(raw));
  /* FX-1824：裁切原点与预览共用 `backgroundCropOrigin`（DesignBackground.mjs）——
     "画布上拖成什么样、发布出来就是什么样"由同一条公式保证，不靠两处手抄。 */
  const crop = backgroundCropOrigin({ iw: img.width, ih: img.height, size, zoom, offsetX, offsetY });
  const { ox, oy, sw, sh } = crop;
  const scaled = (sw === img.width && sh === img.height)
    ? { width: img.width, height: img.height, data: img.data }
    : scaleImage(img, sw, sh);
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    const from = ((oy + y) * sw + ox) * 4;
    out.set(Buffer.from(scaled.data.subarray(from, from + size * 4)), y * size * 4);
  }
  return encodePngRgba(out, size, size);
}

/**
 * FX-2628：zoom < 1 时照片小于画布，四周要露出背景色 / 渐变底。
 * 预览走 DesignRender `backgroundCoverRect`，这里用同一份几何把照片叠到
 * `backgroundPixels` 底上，保证「画布看见的 = 发布出来的」。
 */
function compositeZoomedOutPng(raw, size, zoom, offsetX, offsetY, bg) {
  const img = decodePng(Buffer.from(raw));
  const s = Math.max(1, Math.round(Number(size) || 1));
  const k = s / 800;
  const rect = backgroundCoverRect({
    iw: img.width,
    ih: img.height,
    frame: { x: 0, y: 0, w: s, h: s },
    zoom,
    offsetX: (Number(offsetX) || 0) * k,
    offsetY: (Number(offsetY) || 0) * k,
  });
  const baseBg = isGradientActive(bg) ? bg : { ...bg, gradient: null };
  const out = Buffer.from(backgroundPixels(baseBg, s, s));
  const dw = Math.max(1, Math.round(rect.w));
  const dh = Math.max(1, Math.round(rect.h));
  const scaled = (dw === img.width && dh === img.height)
    ? { width: img.width, height: img.height, data: img.data }
    : scaleImage(img, dw, dh);
  const x0 = Math.round(rect.x);
  const y0 = Math.round(rect.y);
  const rawOpacity = Number(bg?.opacity);
  const alphaBg = Number.isFinite(rawOpacity) ? Math.max(0, Math.min(1, rawOpacity)) : 1;
  for (let y = 0; y < dh; y += 1) {
    const ty = y0 + y;
    if (ty < 0 || ty >= s) continue;
    for (let x = 0; x < dw; x += 1) {
      const tx = x0 + x;
      if (tx < 0 || tx >= s) continue;
      const si = (y * dw + x) * 4;
      const alpha = (scaled.data[si + 3] / 255) * alphaBg;
      if (alpha <= 0) continue;
      const di = (ty * s + tx) * 4;
      if (alpha >= 1) {
        out[di] = scaled.data[si];
        out[di + 1] = scaled.data[si + 1];
        out[di + 2] = scaled.data[si + 2];
      } else {
        out[di] = Math.round(scaled.data[si] * alpha + out[di] * (1 - alpha));
        out[di + 1] = Math.round(scaled.data[si + 1] * alpha + out[di + 1] * (1 - alpha));
        out[di + 2] = Math.round(scaled.data[si + 2] * alpha + out[di + 2] * (1 - alpha));
      }
      out[di + 3] = 255;
    }
  }
  return encodePngRgba(out, s, s);
}

/**
 * FX-1169：字库帧按目标分辨率缩放。浏览器在 800 母版上渲染，
 * 这里按 `screen / 800` 落到设备像素；PNG 编码是确定的（同输入同字节）。
 */
function scalePngTo(raw, width, height) {
  const img = decodePng(Buffer.from(raw));
  if (img.width === width && img.height === height) return Buffer.from(raw);
  const scaled = scaleImage(img, width, height);
  return encodePngRgba(Buffer.from(scaled.data), width, height);
}

/**
 * FX-1520n：按比例缩放一张 PNG（跨分辨率透传素材用）。
 * 缩放不了就返回 null，调用方原样落盘 —— 编译不因为一张图标整单失败。
 */
function scalePngBy(raw, k) {
  const f = Number(k);
  if (!Number.isFinite(f) || f <= 0 || Math.abs(f - 1) < 1e-6) return null;
  const img = decodePng(Buffer.from(raw));
  const width = Math.max(1, Math.round(img.width * f));
  const height = Math.max(1, Math.round(img.height * f));
  if (width === img.width && height === img.height) return null;
  const scaled = scaleImage(img, width, height);
  return encodePngRgba(Buffer.from(scaled.data), width, height);
}

/**
 * FX-1343：配置图标替换的 PNG 字节。
 * 合同里的 dataUrl 只能是 PNG；解码/缩放失败一律返回 null（编译链报明确错误，不落假图）。
 */
function configAssetPngBytes(dataUrl) {
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(dataUrl || ""));
  if (!match) return null;
  try {
    const bytes = Buffer.from(match[1].replace(/\s+/g, ""), "base64");
    if (bytes.length < 8 || bytes.toString("latin1", 0, 8) !== "\x89PNG\r\n\x1a\n") return null;
    return bytes;
  } catch { return null; }
}

/** FX-1496：动画帧随包（目标布局 + 800 布局各按自己的分辨率缩放）。
 *  帧数/尺寸/时长的合法性用与编译器**同一份**判据；不合格就整包失败，不落半套帧。 */
export function animationEntriesForLayout(design, layout, screen) {
  const anim = design?.animation;
  if (!anim?.enabled || !Array.isArray(anim.frames) || !anim.frames.length) return { ok: true, entries: [] };
  const problem = animationProblem(anim);
  if (problem) return fail("ANIMATION_INVALID", problem);
  const raws = [];
  for (const dataUrl of anim.frames) {
    const raw = configAssetPngBytes(dataUrl);
    if (!raw) return fail("ANIMATION_PNG_INVALID", "动画帧必须是可解码的 PNG（dataUrl 合同要求 data:image/png;base64,…）。");
    raws.push(raw);
  }
  let size = null;
  for (const raw of raws) {
    let img = null;
    try { img = decodePng(Buffer.from(raw)); } catch { img = null; }
    if (!img) return fail("ANIMATION_PNG_INVALID", "动画帧里有解不开的 PNG。");
    if (!size) size = { width: img.width, height: img.height };
    else if (img.width !== size.width || img.height !== size.height) {
      return fail("ANIMATION_SIZE_MISMATCH", `每一帧都必须是 ${size.width} × ${size.height}（和第一帧一样）。`);
    }
  }
  /* FX-1496 B2：缩放用**设计稿声明的帧尺寸**（`animation.width/height`），不是 PNG 的实际像素。
     为什么：设计稿是 466 母版、帧图也是 466 像素，而 toAuthoringCoords 只搬坐标不搬图片字节；
     若按 PNG 像素 × screen/800 算，表上的精灵只有 466/800 = 58% 大（预览一个样、表上另一个样）。
     声明尺寸会被 `EditorMaster.scaleDesignCoords` 一起放大到 800，所以这里 × screen/800 就是目标像素。
     老稿没有声明尺寸 ⇒ 退回 PNG 的实际像素（与改动前逐字节一致）。 */
  const sourceW = Math.max(1, Number(anim.width) || size.width);
  const sourceH = Math.max(1, Number(anim.height) || size.height);
  const k = screen / 800;
  const width = Math.max(1, Math.round(sourceW * k));
  const height = Math.max(1, Math.round(sourceH * k));
  const folder = animationFolder(raws.length);
  const entries = [];
  raws.forEach((raw, index) => {
    let bytes;
    try { bytes = scalePngTo(raw, width, height); }
    catch (e) { throw new Error(`动画第 ${index} 帧缩放失败：${e?.message || e}`); }
    entries.push({ name: `${layout}/${animationFramePath(folder, index)}`, data: bytes });
  });
  return { ok: true, entries, folder, width, height, count: raws.length };
}

/** 按布局/分辨率生成配置图标替换文件（目标布局 + 800 布局各一份）。
 *  G42（GAP-18）：浏览器已经按目标分辨率出帧时（`configAssetsNative`），
 *  编译**原字节拷贝**，不再走服务端 `scaleImage` —— 预览是浏览器 drawImage
 *  缩放，服务端重采样是另一套栅格器，两边对不上。
 *  native 帧只对生成它的那个 screen 有效；另一份布局（800）仍按原逻辑缩放。 */
/**
 * FX-1927：控件槽双值时间（运动时长 / 日出 / 日落）的默认值冒号。
 * 模板自带 `control_colon_icon` 时保留模板的；没有就画内核同款的两个圆点，
 * 按目标分辨率生成 PNG —— 否则表上 H:MM 中间是空的。
 */
export function controlColonFallback(design, screen, templateFonts) {
  if (templateFonts?.colonIcon) return null;
  /* FX-2622 / R2：源包本来就有值冒号图标（设计包根目录带着它）时保留源图，
     不再生成默认的两个圆点覆盖掉设计稿的真实样式。跨分辨率同样成立：
     随包源图会在 copy 循环里按目标比例重采样，config 保持源相对路径。 */
  if (design?.importMeta?.sourceConfig) {
    /* R3：源 config 显式写了 `[control_colon_icon]=`（空值）表示源表盘本就没有冒号图标
       （常见：冒号已烘进 background.png，或该控件槽本来不显示冒号）——不能自绘一个补上。
       源包有非空值也保留源图（R2 行为）；只有键完全不存在才允许模板/默认冒号兜底。 */
    const m = /^\s*\[control_colon_icon\]\s*=(.*)$/m.exec(String(design.importMeta.sourceConfig.text || ""));
    if (m) {
      const raw = String(m[1] || "").trim();
      if (!raw) return null;
      const rel = raw.replace(/\\/g, "/").replace(/^\.?\//, "");
      if (rel && (packageHasSourceFile(rel) || packageHasSourceDir(rel)
        || [...CURRENT_PACKAGE_EXTRA_FILES].some((name) => name.startsWith(`${rel}/`)))) return null;
    }
  }
  const slot = (design?.components || []).find((component) => {
    if (!component || component.type !== "number") return false;
    if (String(component.binding?.metric || "") !== "complication") return false;
    const list = Array.isArray(component.binding?.controlMetrics) ? component.binding.controlMetrics : [];
    return list.some(isControlTimeMetric);
  });
  if (!slot) return null;
  /* FX-2655：设计稿里的 style.fontSize 是 800 母版 px（编译全链 `s / 800`），
    以前这里误用 `screen / 466`，生成的冒号比同字号数字高 1.7 倍（实测 390 屏 80→67 vs 数字 39）。 */
  const k = Number(screen) > 0 ? Number(screen) / 800 : 1;
  /* 冒号高度跟数字字号走（不是整个槽盒高）—— 槽盒可能比字高很多。 */
  const fontSize = Number(slot.style?.fontSize) > 0 ? Number(slot.style.fontSize) : (Number(slot.box?.h) || 40) * 0.8;
  const height = Math.max(3, Math.round(fontSize * k));
  /* 与内核 `renderControlColonIcon(width, height, color)` 同形：
     宽 = 半格数字宽；半径 = min(宽×0.3, 高×0.08)；两个圆点在 0.32 / 0.72 高度。 */
  const width = Math.max(3, Math.round(height * 0.5));
  const rgb = /^#[0-9a-f]{6}$/i.test(String(slot.style?.color || ""))
    ? [parseInt(slot.style.color.slice(1, 3), 16), parseInt(slot.style.color.slice(3, 5), 16), parseInt(slot.style.color.slice(5, 7), 16)]
    : [255, 255, 255];
  const rgba = Buffer.alloc(width * height * 4);
  const dot = Math.max(1, Math.min(width * 0.3, height * 0.08));
  const cx = width / 2;
  const cy1 = height * 0.32;
  const cy2 = height * 0.72;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const inside = (x - cx) ** 2 + (y - cy1) ** 2 <= dot * dot || (x - cx) ** 2 + (y - cy2) ** 2 <= dot * dot;
      if (!inside) continue;
      const i = (y * width + x) * 4;
      rgba[i] = rgb[0];
      rgba[i + 1] = rgb[1];
      rgba[i + 2] = rgb[2];
      rgba[i + 3] = 255;
    }
  }
  return {
    dataUrl: `data:image/png;base64,${encodePngRgba(rgba, width, height).toString("base64")}`,
    width,
    height,
  };
}

function configAssetEntriesForLayout(design, layout, screen, templateFonts = null, nativeFrames = null, cfgText = "") {
  const plan = configAssetPlan(design, { screen, templateFonts, fallbackColon: controlColonFallback(design, screen, templateFonts) });
  /* FX-1731 收口：只随包带**最终 config 真的引用了的**配置图标。
     导入稿「原件直出」时 config 是源包原文，编译侧仍可能生成 fallback 冒号 ——
     那份 PNG 没有键引用（或键指向源包 recovered\group-*），审计会判「多出来的素材」。
     以最终 config 的**值**为准：只有等于本次计划生成路径的才落包。 */
  /* 目标布局与 800 布局的亮屏/AOD 两份配置会拼在一起查引用：同一个键可能在 AOD 里
     仍是源包值（例如 recovered\group-08\00.png），在亮屏里已经换成 studio\config-…；
     以前用 Map 后者覆盖前者，导致亮屏真正引用的配置图标 PNG 被漏掉（装表 390 缺冒号）。
     现在按「任意一份配置引用了这次生成的路径」判定。 */
  const cfgLines = [...String(cfgText || "").matchAll(/^\s*\[([^\]]+)\]\s*=(.*)$/gm)]
    .map((m) => [m[1].trim(), m[2].trim()]);
  const hasCfgLines = cfgLines.length > 0;
  const referencedByCfg = (key, value) => {
    if (!hasCfgLines) return true;
    const wanted = String(value || "").trim();
    return cfgLines.some(([lineKey, lineValue]) => lineKey === key && lineValue === wanted);
  };
  const entries = [];
  for (const item of plan.items) {
    if (item.action !== "replace") continue;
    if (!referencedByCfg(item.key, item.value)) continue;
    const nativeLookup = nativeFrames && typeof nativeFrames === "object"
      ? [nativeFrames[item.key], nativeFrames[`${item.key}__${screen}`]]
      : [];
    const native = nativeLookup.find((entry) => entry && Number(entry.screen) === Number(screen)) || null;
    const nativeRaw = native && Number(native.screen) === Number(screen)
      && Number(native.width) === Number(item.width) && Number(native.height) === Number(item.height)
      ? configAssetPngBytes(native.dataUrl) : null;
    const raw = nativeRaw || configAssetPngBytes(item.replacement?.dataUrl);
    if (!raw) {
      return fail("CONFIG_ASSET_PNG_INVALID", `配置图标 ${item.key} 的替换不是可解码的 PNG（dataUrl 合同要求 data:image/png;base64,…）。`);
    }
    let bytes;
    try { bytes = nativeRaw ? nativeRaw : scalePngTo(raw, item.width, item.height); }
    catch (e) {
      return fail("CONFIG_ASSET_PNG_INVALID", `配置图标 ${item.key} 的替换 PNG 缩放失败：${e?.message || e}`);
    }
    entries.push({ name: `${layout}/${item.relativePath}`, data: bytes });
  }
  return { ok: true, entries };
}

/** FX-1351/1352：图表页图标（太阳 4 张 / 气压·潮汐各 1 张）的 PNG 字节（目标布局 + 800 布局各一份）。 */
function sunPageEntriesForLayout(design, layout, screen) {
  const entries = [];
  for (const item of [...sunPageIconFiles(design, { screen }), ...baroTideIconFiles(design, { screen })]) {
    const raw = configAssetPngBytes(item.dataUrl);
    if (!raw) return fail("SUN_PAGE_PNG_INVALID", `图表页图标 ${item.key} 不是可解码的 PNG（要求 data:image/png;base64,…）。`);
    let bytes;
    try { bytes = scalePngTo(raw, item.width, item.height); }
    catch (e) { return fail("SUN_PAGE_PNG_INVALID", `图表页图标 ${item.key} 缩放失败：${e?.message || e}`); }
    entries.push({ name: `${layout}/${item.relativePath}`, data: bytes });
  }
  return { ok: true, entries };
}

/** AOD 背景：按 CorosLink 的 AOD_DIM_FACTOR=0.55 压暗，保留 alpha 形状。 */function dimPng(raw, factor) {
  const img = decodePng(Buffer.from(raw));
  const out = Buffer.alloc(img.width * img.height * 4);
  const f = Math.max(0, Math.min(1, Number(factor) || 0));
  for (let i = 0; i < img.width * img.height; i += 1) {
    out[i * 4] = Math.round(img.data[i * 4] * f);
    out[i * 4 + 1] = Math.round(img.data[i * 4 + 1] * f);
    out[i * 4 + 2] = Math.round(img.data[i * 4 + 2] * f);
    out[i * 4 + 3] = img.data[i * 4 + 3];
  }
  return encodePngRgba(out, img.width, img.height);
}

/** 字库帧的最小数量：数字 10、星期 7、月份 12、电量 12。AOD 副本沿用源字库的帧数。 */
function fontFrameMinimum(folderId) {
  const base = String(folderId).replace(/__aod$/, "");
  /* FX-1246：图标集（天气 41 帧 / 单图标 1 帧）不是 10 帧数字字库。 */
  if (base.startsWith("wi_")) return 1;
  /* FX-1830：控件槽图标（`ctl_step` / `ctl_hr` …）是**单帧图标**，不是 10 帧数字字库 ——
     漏这一条会把「图标随包」误判成缺帧、整单发布失败。 */
  if (base.startsWith("ctl_")) return 1;
  /* FX-1176：AM/PM 是两帧图标（00=AM / 01=PM），不是 10 帧数字字库。 */
  if (base.endsWith("__ampm")) return 2;
  if (base.endsWith("__week") || base.includes("__week_")) return 7;
  if (base.endsWith("__month") || base.includes("__month_")) return 12;
  if (base.endsWith("__battery")) return 12;
  /* 2026-12-16（Link 口径）：十位槽（小时十位 0–2 只需 3 帧，12 小时制 0–1 只需 2 帧；
     分钟十位官方恢复包常见 7 帧）在官方 BIN 恢复包里本来就是部分集合，不能按个位 10 帧卡死 ——
     Link 同样不要求十位槽凑满 10 帧（f_c_time_1__high 3 帧 / f_c_time_2__high 7 帧）。 */
  if (base.endsWith("__high")) return 1;
  return 10;
}

/** 读一张 PNG 的尺寸；坏图返回 null（由调用方决定是否拒绝）。 */
function pngSizeOf(data) {
  try { const img = decodePng(Buffer.from(data)); return { w: img.width, h: img.height }; }
  catch { return null; }
}

/** 自定义字库的实测尺寸（800 母版 px）：取整族最大宽/高。 */
function customFontMetrics(fonts) {
  const out = new Map();
  for (const [id, frames] of fonts || []) {
    let w = 0, h = 0;
    for (const data of frames.values()) {
      const size = pngSizeOf(data);
      if (size) { w = Math.max(w, size.w); h = Math.max(h, size.h); }
    }
    if (w > 0 && h > 0) out.set(id, { w, h });
  }
  return out;
}

/**
 * 源模板自己的字体计划：转换/恢复包常常只有 `recovered\group-*`，没有 01/02/03。
 * 这里按角色找模板 config 里实际引用、且归档里真存在的字体目录。
 *
 * FX-1360：拆成 `templateFontPlanFromEntries(entries, layout)`（纯函数，收已解包条目），
 * 官方模板导入器与单测读**同一份**；`templateFontPlan(zipBytes, layout)` 仍是原来的入口，
 * 内部只多一步解包 —— 编译口径一个字没改。
 */
export function templateFontPlanFromEntries(entries, layout) {
  const plan = {
    digits: "", week: "", month: "", day: "", battery: "", batteryIcon: "",
    metrics: {}, builtin: new Set(), available: new Set(),
  };
  if (!Array.isArray(entries) || !entries.length) return plan;
  const names = entries.map((entry) => String(entry?.name || ""));
  for (const name of names) plan.available.add(name);
  const prefix = `${layout}/`;
  const configEntry = entries.find((entry) => entry?.name === `${layout}/config.txt`);
  const cfg = new Map();
  if (configEntry) {
    const text = Buffer.from(configEntry.data).toString("utf8");
    for (const line of text.split(/\r?\n/)) {
      const match = line.match(/^\s*\[([^\]]+)\]\s*=(.*)$/);
      if (match && match[2].trim() && !cfg.has(match[1].trim())) cfg.set(match[1].trim(), match[2].trim());
    }
  }
  const hasFolder = (value) => {
    if (!value) return false;
    const rel = String(value).replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+|\/+$/g, "");
    return names.some((name) => name.startsWith(`${prefix}${rel}/`));
  };
  const folderFrames = (value) => {
    if (!value) return 0;
    const rel = String(value).replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+|\/+$/g, "");
    return names.filter((name) => name.startsWith(`${prefix}${rel}/`) && /\.png$/i.test(name)).length;
  };
  const pick = (minimum, ...keys) => {
    for (const key of keys) {
      const value = cfg.get(key) || "";
      if (value && hasFolder(value) && folderFrames(value) >= minimum) return value;
    }
    return "";
  };
  plan.digits = pick(10, "time_hour_high_font", "time_hour_low_font", "time_minute_high_font", "time_minute_low_font", "battery_level_font", "step_font");
  plan.week = pick(7, "english_date_week_font", "chinese_date_week_font");
  plan.month = pick(12, "english_date_month_font", "chinese_date_month_font");
  plan.day = pick(10, "english_date_day_font", "chinese_date_day_font");
  plan.battery = pick(10, "battery_level_font");
  plan.batteryIcon = pick(12, "battery_icon_dir");
  plan.weekByLanguage = {};
  plan.monthByLanguage = {};
  for (const language of ["english", "chinese", "chinese_tw", "germany", "spanish", "french", "japanese", "thai", "polish", "portugal", "italian", "korean", "russian"]) {
    plan.weekByLanguage[language] = pick(7, `${language}_date_week_font`);
    plan.monthByLanguage[language] = pick(12, `${language}_date_month_font`);
  }
  plan.metrics = {
    steps: pick(10, "step_font") || plan.digits,
    calories: pick(10, "kcal_font") || plan.digits,
    heartRate: pick(10, "heartreate_level_font") || plan.digits,
    battery: plan.battery || plan.digits,
    elevation: pick(10, "elevation_font", "control_elevation_font") || plan.digits,
    temperature: pick(10, "temperature_font", "control_temperature_font") || plan.digits,
    floors: pick(10, "control_floor_font") || plan.digits,
    exercise: pick(10, "exercise_font") || plan.digits,
    date_year: pick(10, "control_number_date_year_font") || plan.digits,
    sunrise: pick(10, "control_sunrise_font") || plan.digits,
    sunset: pick(10, "control_sunset_font") || plan.digits,
    weather_temp: pick(10, "weather_temp_font") || plan.digits,
    weather_temp_min: pick(10, "weather_temp_min_font") || plan.digits,
    weather_temp_max: pick(10, "weather_temp_max_font") || plan.digits,
  };
  /* FX-1182：模板自带的 AM/PM 图标（单文件，不是目录）。模板字模模式下直接沿用，
     不再为了 AM/PM 去生成一整套 system-ui 字库。 */
  plan.ampm = { am: cfg.get("am_icon") || "", pm: cfg.get("pm_icon") || "" };
  plan.ampmSize = null;  if (plan.ampm.am && plan.ampm.pm) {
    const sizes = [plan.ampm.am, plan.ampm.pm].map((value) => {
      const rel = String(value).replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
      const entry = entries.find((item) => item.name === `${prefix}${rel}`);
      return entry ? pngSizeOf(entry.data) : null;
    });
    if (sizes[0] && sizes[1]) {
      plan.ampmSize = {
        w: Math.max(sizes[0].w, sizes[1].w),
        h: Math.max(sizes[0].h, sizes[1].h),
      };
    } else {
      plan.ampm = { am: "", pm: "" };
    }
  }
  /* FX-1246：模板自己的图标（天气 / 日出日落 / 日月）。
     截图/恢复包可能只认 `control_sunrise_icon`，也可能只认 `sunriseset_*`，两边都查。 */
  const fileExists = (value) => {
    const rel = String(value || "").replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+|\/+$/g, "");
    return Boolean(rel) && names.includes(`${prefix}${rel}`);
  };
  plan.weatherDay = hasFolder(cfg.get("weather_icon_dir")) ? cfg.get("weather_icon_dir") : "";
  plan.weatherNight = hasFolder(cfg.get("weather_dark_icon_dir")) ? cfg.get("weather_dark_icon_dir") : "";
  plan.sunriseFamily = fileExists(cfg.get("sunriseset_sunrise_icon")) || fileExists(cfg.get("sunriseset_sunset_icon"))
    ? "sunriseset" : "control";
  plan.sunriseIcon = [plan.sunriseFamily === "sunriseset" ? "sunriseset_sunrise_icon" : "control_sunrise_icon"]
    .map((key) => cfg.get(key)).find(fileExists) || "";
  plan.sunsetIcon = [plan.sunriseFamily === "sunriseset" ? "sunriseset_sunset_icon" : "control_sunset_icon"]
    .map((key) => cfg.get(key)).find(fileExists) || "";
  plan.chartSunIcon = fileExists(cfg.get("chart_sun_icon")) ? cfg.get("chart_sun_icon") : "";
  plan.chartMoonIcon = fileExists(cfg.get("chart_moon_icon")) ? cfg.get("chart_moon_icon") : "";
  /* FX-1368：源模板的 arc_cut_icon（原厂「挖空图」）——息屏背景借这个键承载时不能把它顶掉。 */
  plan.arcCutIcon = fileExists(cfg.get("arc_cut_icon")) ? cfg.get("arc_cut_icon") : "";
  /* FX-1370：源模板是否已经用了轴心装饰（time_center_polygon_icon1）——息屏前景层要借这个键。
     亮屏 / AOD 两份配置任一份用过都算（AOD 模板键会被 mergeTemplateConfig 带过来）。 */
  plan.centerIcon1 = String(cfg.get("time_center_polygon_icon1") || "").trim();
  if (!plan.centerIcon1) {
    const aodConfig = entries.find((entry) => entry?.name === `${layout}/AODconfig.txt`);
    if (aodConfig) {
      const hit = Buffer.from(aodConfig.data).toString("utf8").match(/^\s*\[time_center_polygon_icon1\]\s*=(.+)$/m);
      if (hit) plan.centerIcon1 = hit[1].trim();
    }
  }
  /* FX-1337（方案 A）：太阳页按源模板直通 —— 只把源 config 里的 chart_* 键原样带过来，
     几何/图标/曲线都跟随源模板；界面明确标“实验、不可编辑几何”。 */
  plan.sourceScreen = Number((String(layout).match(/(\d+)x(\d+)/) || [])[1]) || 800;
  plan.chartKeys = {};
  for (const [key, value] of cfg) if (key.startsWith("chart_")) plan.chartKeys[key] = value;
  const chartKey = (key) => String(cfg.get(key) || "");
  const chartFileOk = (key) => fileExists(chartKey(key));
  const chartFolderOk = (key) => hasFolder(chartKey(key));
  plan.chartSunReady = ["chart_sun_icon", "chart_sun_angle_icon", "chart_sunrise_icon", "chart_sunset_icon"].every(chartFileOk)
    && ["chart_sun_angle_rect", "chart_sunrise_hour_rect", "chart_sunrise_minute_rect", "chart_rect",
      "chart_curves_upper_color", "chart_curves_lower_color", "chart_curves_width"].every((key) => Boolean(chartKey(key)))
    && chartFolderOk("chart_sunrise_font") && chartFolderOk("chart_sun_angle_font");
  /* FX-1365：月亮页源模板直通 —— 月相/月升/月落/月面照明四套帧 + 页面几何齐全才可用。 */
  plan.chartMoonReady = ["chart_moon_icon", "chart_moonrise_icon", "chart_moonset_icon"].every(chartFileOk)
    && chartFolderOk("chart_moon_percent_icon")
    && ["chart_moon_percent_rect", "chart_moonrise_hour_rect", "chart_moonrise_minute_rect", "chart_rect",
      "chart_curves_upper_color", "chart_curves_lower_color", "chart_curves_width"].every((key) => Boolean(chartKey(key)))
    && chartFolderOk("chart_moonrise_font") && chartFolderOk("chart_moon_percent_font");
  plan.colonIcon = fileExists(cfg.get("control_colon_icon")) ? cfg.get("control_colon_icon") : "";
  /* FX-1344：天气双值分隔的图标与既有位置键（官方归档实测位置=最低温盒右缘/上缘）。 */
  plan.weatherTempSeparatorIcon = fileExists(cfg.get("weather_temp_separator_icon")) ? cfg.get("weather_temp_separator_icon") : "";
  plan.weatherTempSeparatorPos = cfg.get("weather_temp_separator_icon_pos") || "";
  /* FX-1247：状态图标（on/off 可能是文件，也可能是目录）。 */
  const iconValue = (keys) => {
    for (const key of keys) {
      const value = cfg.get(key);
      if (!value) continue;
      if (fileExists(value) || hasFolder(value)) return value;
    }
    return "";
  };
  plan.status = {
    bluetoothOn: iconValue(["bluetooth_icon", "bluetooth_on_icon"]),
    bluetoothOff: iconValue(["bluetooth_off_icon"]),
    airplane: iconValue(["airplane_icon"]),
    dndOn: iconValue(["no_disturb_icon", "no_disturb_on_icon"]),
    dndOff: iconValue(["no_disturb_off_icon"]),
    sleep: iconValue(["sleep_mode_icon"]),
    sedentaryDir: hasFolder(cfg.get("sedentary_icon_dir")) ? cfg.get("sedentary_icon_dir") : "",
    /* FX-1354：UV / AQI 的真实等级帧目录（官方包实测 6 / 7 帧）+ 模板位置。 */
    uvLevel: hasFolder(cfg.get("weather_uv_level_icon")) ? cfg.get("weather_uv_level_icon") : "",
    aqiLevel: hasFolder(cfg.get("weather_aqi_level_icon")) ? cfg.get("weather_aqi_level_icon") : "",
    uvLevelPos: cfg.get("weather_uv_level_pos") || "",
    aqiLevelPos: cfg.get("weather_aqi_level_pos") || "",
  };
  const hasDigits = (code) => {
    for (let digit = 0; digit < 10; digit += 1) {
      if (!names.includes(`${prefix}${code}/${String(digit).padStart(2, "0")}.png`)) return false;
    }
    return true;
  };
  for (const code of ["01", "02", "03"]) if (hasDigits(code)) plan.builtin.add(code);
  /* 17B：源 config 里合法写着的固件内置字模号/语言字库（01/02/03/english_week…），
     即使包内没有对应目录，也是固件能画的合法引用 —— 重新生成 config 时必须原值沿用，
     不能擅自改成 studio\df_* 或 chinese_week。 */
  plan.sourceBuiltin = { digits: "", week: {}, weekDefault: "", month: {}, monthDefault: "", day: {}, dayDefault: "", battery: "" };
  for (const [key, rawValue] of cfg) {
    if (!/_font$/.test(key)) continue;
    const value = String(rawValue || "").trim();
    if (!value || !isBuiltinFontRef(value)) continue;
    if (/^\d{1,2}[A-Za-z]?$/.test(value)) plan.builtin.add(value);
    if (["time_hour_high_font", "time_hour_low_font", "time_minute_high_font", "time_minute_low_font"].includes(key) && !plan.sourceBuiltin.digits) plan.sourceBuiltin.digits = value;
    if (key === "battery_level_font" && !plan.sourceBuiltin.battery) plan.sourceBuiltin.battery = value;
    if (key === "date_week_font" && !plan.sourceBuiltin.weekDefault) plan.sourceBuiltin.weekDefault = value;
    if (key === "date_month_font" && !plan.sourceBuiltin.monthDefault) plan.sourceBuiltin.monthDefault = value;
    if (key === "date_day_font" && !plan.sourceBuiltin.dayDefault) plan.sourceBuiltin.dayDefault = value;
    const w = /^(.+)_date_week_font$/.exec(key);
    if (w && !plan.sourceBuiltin.week[w[1]]) plan.sourceBuiltin.week[w[1]] = value;
    const mo = /^(.+)_date_month_font$/.exec(key);
    if (mo && !plan.sourceBuiltin.month[mo[1]]) plan.sourceBuiltin.month[mo[1]] = value;
    const da = /^(.+)_date_day_font$/.exec(key);
    if (da && !plan.sourceBuiltin.day[da[1]]) plan.sourceBuiltin.day[da[1]] = value;
  }
  /* 只量模板真正会用到的字体目录，避免解码整包 600+ 张图。 */
  plan.fontMetrics = new Map();
  const values = new Set([
    plan.digits, plan.week, plan.month, plan.day, plan.battery, plan.batteryIcon,
    ...Object.values(plan.weekByLanguage), ...Object.values(plan.monthByLanguage),
    ...Object.values(plan.metrics),
  ].filter(Boolean));
  for (const value of values) {
    const rel = String(value).replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+|\/+$/g, "");
    let w = 0, h = 0;
    for (const entry of entries) {
      const name = String(entry.name || "");
      if (!name.startsWith(`${prefix}${rel}/`) || !/\.png$/i.test(name)) continue;
      const size = pngSizeOf(entry.data);
      if (!size) continue;
      w = Math.max(w, size.w); h = Math.max(h, size.h);
    }
    if (w > 0 && h > 0) plan.fontMetrics.set(value, { w, h });
  }
  return plan;
}

/** FX-1360：原来的入口保留（读 ZIP → 同一个纯函数），编译路径调用签名与行为不变。 */
function templateFontPlan(zipBytes, layout) {
  if (!zipBytes) return templateFontPlanFromEntries(null, layout);
  let entries;
  try { entries = readZipEntries(Buffer.from(zipBytes)); } catch { return templateFontPlanFromEntries(null, layout); }
  return templateFontPlanFromEntries(entries, layout);
}

/**
 * 当前 screen 的字体尺寸表：自定义字库从**渲染时的原生分辨率**缩放到 screen；
 * 内置 01/02/03 直接用该布局原生尺寸（底包就是按机型分辨率出的）。
 *
 * FX-1360：导出 —— 导入器的往返判据要按编译同一套字形尺寸复算时间槽。
 */
export function metricsForScreen({ custom, builtin, fallbackBuiltin, templateMetrics, screen, nativeScreen = 800 }) {
  const out = new Map();
  const scale = Number(screen) / (Number(nativeScreen) > 0 ? Number(nativeScreen) : 800);
  for (const [id, metric] of custom || []) {
    const size = { w: Math.max(1, Math.round(metric.w * scale)), h: Math.max(1, Math.round(metric.h * scale)) };
    out.set(`studio\\${id}`, size);
    if (!id.endsWith("__aod")) out.set(`studio\\${id}__aod`, size);
  }
  for (const [value, metric] of templateMetrics || []) {
    const size = { w: Math.max(1, Math.round(metric.w)), h: Math.max(1, Math.round(metric.h)) };
    out.set(value, size);
    if (!String(value).startsWith("studio\\")) out.set(`studio\\${value}`, size);
    out.set(`${value}__aod`, size);
  }
  for (const [code, metric] of builtin || []) out.set(code, { ...metric });
  for (const code of ["01", "02", "03"]) {
    if (out.has(code) || !fallbackBuiltin?.has(code)) continue;
    const metric = fallbackBuiltin.get(code);
    out.set(code, { w: Math.max(1, Math.round(metric.w * scale)), h: Math.max(1, Math.round(metric.h * scale)) });
  }
  /* 兜底点阵字库的尺寸（与 DefaultFonts 的刻度同源）。
     G34K：高度必须是**实际帧高** —— `pixelText()` 按 `7 × floor(height / 7)` 栅格化，
     以前这里写的是取整前的 `height`（390 → 55，实际 49），编译按 55 居中/
     算冒号 gutter（9 vs 8），时间就整体比预览低 3px、右偏 1px。 */
  const digitHeight = {
    "01": Math.max(10, Math.round(Number(screen) * 0.14)),
    "02": Math.max(8, Math.round(Number(screen) * 0.08)),
    "03": Math.max(6, Math.round(Number(screen) * 0.055)),
  };
  for (const [code, height] of Object.entries(digitHeight)) {
    const scale = Math.max(1, Math.floor(height / 7));
    out.set(`studio\\df_${code}`, { w: Math.max(1, 5 * scale), h: Math.max(1, 7 * scale) });
  }
  /* FX-1666：`df_battery` 的**度量必须和实际帧同形**。
     帧由 DefaultFonts 按「宽 7.5% 屏 / 高 = 宽 × 50%」生成（FX-1661），
     这里以前写的是「高 8% 屏 / 宽 = 高 × 1.8」—— 度量比帧大近一倍，
     编译器按它算 iconW / 垂直居中，数字被推远、图标被压扁 ⇒ 站长看到的「比例极其奇怪」。 */
  const batteryW = Math.max(12, Math.round(Number(screen) * 0.075));
  const batteryH = Math.max(6, Math.round(batteryW * 0.5));
  out.set("studio\\df_battery", { w: batteryW, h: batteryH });
  return out;
}

/** 把用到的字库按目标分辨率铺进布局目录。AOD 字库是源字库的压暗副本。
    FX-1178：帧是在 `nativeScreen` 上原生栅格化的（CorosLink 同口径），
    这里只把它缩放到当前布局分辨率；原生那一档 scale=1，不再二次缩放。 */
function fontEntriesForLayout(fonts, used, layout, screen, nativeScreen = 800) {
  const scale = Number(screen) / (Number(nativeScreen) > 0 ? Number(nativeScreen) : 800);
  const out = [];
  for (const folderId of [...used].sort()) {
    const aod = folderId.endsWith("__aod");
    const sourceId = aod ? folderId.slice(0, -"__aod".length) : folderId;
    const frames = fonts.get(sourceId);
    if (!frames) continue;
    for (const name of [...frames.keys()].sort()) {
      const raw = frames.get(name);
      let data;
      try {
        const img = decodePng(Buffer.from(raw));
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));
        data = scalePngTo(raw, width, height);
        if (aod) data = dimPng(data, AOD_DIM_FACTOR);
      } catch (e) {
        return fail("FONT_FRAME_INVALID", `字库 ${sourceId}/${name} 不是可读的 PNG：${e?.message || e}`);
      }
      out.push({ name: `${layout}/studio/${folderId}/${name}`, data });
    }
  }
  return out;
}

/** G40：预览已经是 800 且四角已经透明（编辑器已裁圆）时，封面直接用它本身。
    以前无条件再走 coverPng + circleMaskPng：对已圆形输入重新羽化一次，
    实测 2423 个 RGBA 字节与 preview.png 不同 ⇒ L2 零容差失败。 */
function isAlreadyRoundPng(raw, size = 800) {
  try {
    const img = decodePng(Buffer.from(raw));
    const pixels = img?.rgba || img?.data;
    if (!pixels || !pixels.length || img.width !== size || img.height !== size) return false;
    const alpha = (x, y) => pixels[(y * size + x) * 4 + 3];
    return alpha(0, 0) === 0 && alpha(size - 1, 0) === 0
      && alpha(0, size - 1) === 0 && alpha(size - 1, size - 1) === 0
      && alpha(size / 2, size / 2) > 0;
  } catch { return false; }
}

/** FX-1200：封面图裁成圆形（表盘是圆的）。四角透明，边缘 1px 羽化；
    对已经是圆形的输入是幂等的。
    FX-1680：逐像素那一份搬到 `DesignBackground.circleMaskAlpha()` —— 预览裁剪与发布 PNG
    必须是**同一个圆**（不再在这里另写一遍几何）。 */
export function circleMaskPng(bytes) {
  try {
    const img = decodePng(Buffer.from(bytes || []));
    if (!img) return bytes;
    const { width: w, height: h } = img;
    const rgba = Buffer.from(img.rgba || img.data || []);
    if (!rgba.length) return bytes;
    /* FX-2007：已经是圆形的输入原样返回（幂等）—— 否则客户端裁一次、服务端再乘一次
       边缘 alpha，预览与包会差一圈 1px 羽化。四角透明是既有的“已裁圆”判据。 */
    const alphaAt = (x, y) => rgba[(y * w + x) * 4 + 3];
    if (w > 2 && h > 2
      && alphaAt(0, 0) === 0 && alphaAt(w - 1, 0) === 0
      && alphaAt(0, h - 1) === 0 && alphaAt(w - 1, h - 1) === 0) return bytes;
    circleMaskAlpha(rgba, w, h);
    return encodePngRgba(rgba, w, h);
  } catch { return bytes; }
}

export function buildBackgroundPng({ design, screen, previewPng, assets, staticMode }) {
  /* FX-2007：静态包背景（preview.png 直接缩放）也统一裁圆。 */
  if (staticMode) return circleMaskPng(resizePngBytes(previewPng, screen, screen));
  const bg = design?.background || {};
  if (bg.imageId) {
    const asset = assets.get(String(bg.imageId));
    if (!asset) return fail("DESIGN_ASSET_MISSING", `设计稿引用的背景图 ${bg.imageId} 不在设计包里。`);
    if (!/\.png$/i.test(asset.name)) {
      return fail("BACKGROUND_IMAGE_UNSUPPORTED", `服务端只支持 PNG 背景；${asset.name} 需要先转成 PNG（设计包仍可正常导出）。`);
    }
    try {
      /* FX-1731（站长 2026-11-30）：「刷新 / 改编 / 多轮改编，分辨率都不能糊」——
         背景已经正好是目标尺寸、没有缩放/偏移、且已经是圆形（四角透明）时，
         **原字节返回**，不再走一次重采样（每轮重采样都会软一点）。 */
      const src = decodePng(Buffer.from(asset.bytes));
      const neutral = (Number(bg.zoom) || 1) === 1 && !Number(bg.offsetX) && !Number(bg.offsetY);
      const rgba = src?.rgba || src?.data;
      const alreadyRound = Boolean(rgba && rgba.length >= screen * screen * 4
        && rgba[3] === 0
        && rgba[(screen - 1) * 4 + 3] === 0
        && rgba[(screen * (screen - 1)) * 4 + 3] === 0
        && rgba[(screen * screen - 1) * 4 + 3] === 0);
      if (src && src.width === screen && src.height === screen && neutral
        && (backgroundCropShape(bg) !== "circle" || alreadyRound)
        && rgba && rgba.length >= screen * screen * 4) {
        /* CLINK-G26：未改动的导入背景，RGBA 与源模板一致 ⇒ 原字节返回（不重编码）。
           C-LINK 对未改动的模板背景是原样保留字节（build.ts keepTemplateBackground），
           之前这里再 encode 一次会让 background.png 字节与源包不同（RGBA 虽同，normalized ZIP 哈希不同）。
           decodePng 已成功 ⇒ 源字节是可解码的合法 PNG，无需再“修成合法 PNG”。 */
        return Buffer.from(asset.bytes);
      }
      const rawZoom = Number(bg.zoom);
      const zoomValue = Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;
      /* FX-2628：缩放无上限/下限；<1 时走「背景底 + 等比缩小照片」合成。 */
      const cover = zoomValue < 1
        ? compositeZoomedOutPng(asset.bytes, screen, zoomValue, bg.offsetX, bg.offsetY, bg)
        : coverPng(asset.bytes, screen, bg.zoom, bg.offsetX, bg.offsetY);
      /* FX-1680 / FX-1690：**有背景图就一定是圆的**（站长：永远不要方形，也不给选择）。
         形状判据只有 `backgroundCropShape` 一处。 */
      return backgroundCropShape(bg) === "circle" ? circleMaskPng(cover) : cover;
    }
    catch (e) {
      /* FX-1496：把「后缀 .png 但不是 PNG」说成人话（按文件头认真实格式，不看后缀）。 */
      const advice = imageFormatAdvice(asset.bytes);
      return fail("BACKGROUND_IMAGE_DECODE_FAILED",
        `背景图 ${asset.name} 解不开：${advice || e?.message || e}`);
    }
  }
  /* FX-1209：渐变/辉光的 background.png 与预览同一份像素算法（不是 canvas 另算一套）。 */
  if (isGradientActive(bg)) {
    try {
      const pixels = backgroundPixels(bg, screen, screen);
      return encodePngRgba(Buffer.from(pixels), screen, screen);
    } catch (e) {
      return fail("BACKGROUND_GRADIENT_FAILED", `渐变背景生成失败：${e?.message || e}`);
    }
  }
  return solidPng(screen, bg.color || "#000000");
}

/**
 * FX-1370：息屏前景层 PNG。
 * 用户选的图按 800 母版像素换算到目标分辨率，**原尺寸居中**放在一张 screen×screen
 * 的透明画布上（不猜满铺：图多大就画多大，屏心对齐）；编译写的是同一张图的两个分辨率。
 * @returns {{ok:true, bytes:Buffer|null, width:number, height:number}|{ok:false}}
 */
export function buildForegroundPng({ design, screen, assets, aod = false } = {}) {
  const block = aod ? design?.modeOverrides?.aod?.foreground : design?.foreground;
  const id = String(block?.imageId || "");
  if (!id) return { ok: true, bytes: null, width: 0, height: 0 };
  const size = Math.max(1, Math.round(Number(screen) || 800));
  const asset = assets && typeof assets.get === "function" ? assets.get(id) : null;
  if (!asset) return fail(aod ? "AOD_FOREGROUND_ASSET_MISSING" : "FOREGROUND_ASSET_MISSING", `${aod ? "息屏" : ""}前景图引用的图 ${id} 不在设计包里。`);
  if (!/\.png$/i.test(String(asset.name || ""))) {
    return fail(aod ? "AOD_FOREGROUND_UNSUPPORTED" : "FOREGROUND_UNSUPPORTED", `${aod ? "息屏" : ""}前景图只支持 PNG；${asset.name} 需要先转成 PNG。`);
  }
  let img;
  try { img = decodePng(Buffer.from(asset.bytes)); }
  catch (e) {
    const advice = imageFormatAdvice(asset.bytes);
    return fail(aod ? "AOD_FOREGROUND_DECODE_FAILED" : "FOREGROUND_DECODE_FAILED", `${aod ? "息屏" : ""}前景图 ${asset.name} 解不开：${advice || e?.message || e}`);
  }
  const k = size / 800;
  const w = Math.max(1, Math.round(img.width * k));
  const h = Math.max(1, Math.round(img.height * k));
  const scaled = (w === img.width && h === img.height)
    ? { width: img.width, height: img.height, data: img.data }
    : scaleImage(img, w, h);
  const out = Buffer.alloc(size * size * 4);
  const x0 = Math.round((size - w) / 2);
  const y0 = Math.round((size - h) / 2);
  for (let y = 0; y < h; y += 1) {
    const ty = y0 + y;
    if (ty < 0 || ty >= size) continue;
    for (let x = 0; x < w; x += 1) {
      const tx = x0 + x;
      if (tx < 0 || tx >= size) continue;
      const si = (y * w + x) * 4;
      const di = (ty * size + tx) * 4;
      out[di] = scaled.data[si];
      out[di + 1] = scaled.data[si + 1];
      out[di + 2] = scaled.data[si + 2];
      out[di + 3] = scaled.data[si + 3];
    }
  }
  /* FX-2007：前景层是一整张画布 —— 永远裁成圆形，四角不露元素。 */
  return { ok: true, bytes: circleMaskPng(encodePngRgba(out, size, size)), width: size, height: size };
}

/** 兼容旧调用（息屏那份）。 */
export function buildAodForegroundPng(args = {}) {
  return buildForegroundPng({ ...args, aod: true });
}

/* ---------------- info.json ---------------- */

export function buildInfoJson({ manifest, target, srcTemplateId, lineageTemplateId = "", language = "zh-CN", watchfaceVersion = 0, name = "", mName = "STANDARD" }) {
  const modelCode = watchfaceTargetHardware(target);
  const displayName = String(target?.label || "").trim();
  const watchName = String(name || manifest?.name || "").trim();
  const lang = String(language || "zh-CN");
  return {
    m_name: String(mName) === "DIVIDED" ? "DIVIDED" : "STANDARD",
    m_app: "watchface_800x800",
    m_preview: "watchface_customize.png",
    m_style: { m_color: "" },
    o_author: String(manifest?.author || ""),
    o_default_language: /^en\b/i.test(lang) ? "en" : "zh",
    o_wf_ver: Number(watchfaceVersion) || 0,
    o_template_id: String(srcTemplateId),
    o_diy_version: 1,
    srcWatchFaceTemplateId: String(lineageTemplateId || srcTemplateId),
    watchFaceTemplateName: watchName,
    firmwareType: String(target?.firmwareType || ""),
    /* FX-1723（站长 2026-11-30）：「不要自己发明机制」——
       以前这里塞了我们自己的 `corosWebTool` 命名空间（官方 info.json 没有这个字段）。
       现在产物只写官方字段；导入器仍能读旧包的 corosWebTool（向后兼容），只是不再生产它。 */
  };
}

/* ---------------- 源模板底包里的字体/图标素材 ---------------- */

/**
 * FX-1167c：编辑器生成的设计包只有背景/缩略图，没有 `01/02/03` 字体精灵、
 * 周/月素材、图标等。只写 config 不把这些素材带上，手表上就是黑屏/缺字。
 * 这里从**源模板 ZIP**（拉链接/账号里已有的那份表盘）复制素材目录：
 *   · 目标分辨率目录下除 config/background/thmb/customize 之外的全部文件；
 *   · watchface_800x800 下同样的素材（预览/800 配置也可能引用 01/02/03）。
 * 生成的文件最后覆盖同名项，所以背景/配置永远是新设计的。
 */
function baseAssetEntries(baseZipBytes, layout, { keepLayoutCustomize = false } = {}) {
  if (!baseZipBytes) return [];
  let entries;
  try { entries = readZipEntries(Buffer.from(baseZipBytes)); } catch { return []; }
  const replace = new Set(["config.txt", "background.png", "thmb.png", "watchface_customize.png"]);
  const out = [];
  for (const e of entries) {
    const name = String(e.name || "");
    if (!name || name.endsWith("/") || name === "info.json") continue;
    let rel = "";
    if (name.startsWith(`${layout}/`)) rel = name.slice(layout.length + 1);
    else if (name.startsWith("watchface_800x800/")) rel = name.slice("watchface_800x800/".length);
    else continue;
    /* FX-2627：部分真实归档（如 editor-import / MIP 多分辨率模板）在机型目录里也带
       watchface_customize.png；直出时保留源字节，否则 prepareWatchfaceArchive 的
       store ZIP 会少一个条目 ⇒ faceId/BIN 与源包不一致。 */
    const keepLayoutCustom = keepLayoutCustomize && rel === "watchface_customize.png" && name.startsWith(`${layout}/`);
    if (replace.has(rel) && !keepLayoutCustom) continue;
    out.push({ name, data: Buffer.from(e.data) });
  }
  return out;
}


/**
 * @param {object} input
 * @param {Buffer|Uint8Array} input.zipBytes 设计包 zip 字节
 * @param {string} input.srcTemplateId COROS 源模板 ID（1–20 位数字，外部给）
 * @param {Buffer|Uint8Array} [input.baseZipBytes] 源模板 ZIP（用于复制 01/02/03 等素材）
 * @param {boolean} [input.requireBase] 动态设计是否必须带源模板素材
 * @param {string} [input.lineageTemplateId] 血统模板 ID；缺省 = srcTemplateId
 * @param {string} [input.language] zh-CN / en-US
 * @param {number} [input.watchfaceVersion] 0–999
 * @param {string} [input.name] 覆盖表盘名
 * @param {Buffer} [input.backgroundPng] 浏览器烘好的目标分辨率背景（混排/烘焙）
 * @param {Buffer} [input.background800Png] 浏览器烘好的 800 预览背景
 * @param {string[]} [input.extraFileNames] 设计包里要一起铺进两个布局目录的额外 PNG（hands/ 等）
 * @param {string[]} [input.sourceFileNames] 其中来自「未建模键引用」的那一批（跨分辨率时按比例重采样）
 * @returns {{ok:boolean, code?:string, message?:string, bytes?:Buffer, sha256?:string, report?:object}}
 */
/** 17B：最小编辑判定辅助 —— 除背景/主题色以外的设计区块是否有变化。 */
function sectionsHasNonBackground(changedSections) {
  return (changedSections || []).some((s) => s !== "background" && s !== "watchThemeColor");
}

export function compileDesignPackageToCoros(input = {}) {
  try {
    return compileDesignPackageToCorosBody(input);
  } finally {
    CURRENT_PACKAGE_EXTRA_DIRS = new Set();
    CURRENT_PACKAGE_EXTRA_FILES = new Set();
  }
}
function compileDesignPackageToCorosBody(input = {}) {
  /* 2026-12-25 P0：高驰 10MB 上限只约束「上传到高驰」入口（FX-1835 实测高驰服务器上传接口）。
     本地 ZIP→BIN / 蓝牙安装 / 本机草稿导出不再被这个上传限制误拦；需要上传的调用方显式传
     enforceCorosUploadLimit: true。 */
  const COROS_UPLOAD_LIMIT_BYTES = 10 * 1024 * 1024;
  const enforceCorosUploadLimit = input.enforceCorosUploadLimit === true;
  const parsed = readDesignPackage(input.zipBytes);
  if (!parsed.ok) return parsed;
  CURRENT_PACKAGE_EXTRA_DIRS = parsed.extraDirs instanceof Set ? parsed.extraDirs : new Set();
  CURRENT_PACKAGE_EXTRA_FILES = new Set(parsed.extraEntries instanceof Map ? parsed.extraEntries.keys() : []);
  /* 17B：投影脏跟踪 —— 用**落盘原样**的 design.json 对照导入基线（后续
     withProjectedLayers/applyTheme 是编译期投影，不算用户修改）。 */
  const projection = diffProjection({
    design: parsed.design,
    baseline: parsed.design?.importMeta?.sourceProjection,
    previewPng: parsed.previewPng,
    assets: parsed.assets,
    fonts: parsed.fonts,
  });
  const changedSections = projection.sectionsChanged || [];

  const srcTemplateId = String(input.srcTemplateId ?? "").trim();
  if (!/^\d{1,20}$/.test(srcTemplateId)) {
    return fail("SOURCE_TEMPLATE_REQUIRED", "生成 COROS 可安装包需要源模板 ID（1–20 位数字，来自你账号里已有的表盘）。");
  }
  const lineageTemplateId = String(input.lineageTemplateId ?? "").trim();
  if (lineageTemplateId && !/^\d{1,20}$/.test(lineageTemplateId)) {
    return fail("LINEAGE_TEMPLATE_INVALID", "血统模板 ID 必须是 1–20 位数字。");
  }
  const language = String(input.language ?? "zh-CN").trim();
  if (!/^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(language)) {
    return fail("LANGUAGE_INVALID", `发布语言格式应为 zh-CN / en-US，收到：${language}`);
  }
  const version = Number(input.watchfaceVersion ?? 0);
  if (!Number.isInteger(version) || version < 0 || version > 999) {
    return fail("WATCHFACE_VERSION_INVALID", "表盘版本必须是 0–999 的整数。");
  }
  /* FX-1364：清单名 / 清空空键（上游同款发布选项）。只认官方归档实测过的两个值。 */
  const mName = String(input.mName || "STANDARD").trim();
  if (!["STANDARD", "DIVIDED"].includes(mName)) {
    return fail("M_NAME_INVALID", "清单名只能是 STANDARD / DIVIDED。");
  }
  const clearEmptyKeys = input.clearEmptyKeys === true;
  /* G42：浏览器按目标分辨率出好的配置图标帧（key → {screen,width,height,dataUrl}）。
     只在字段形状正确时使用；坏值退回服务端缩放，不让整单失败。 */
  const configAssetsNative = input.configAssetsNative && typeof input.configAssetsNative === "object"
    ? input.configAssetsNative : null;
  const manifest = parsed.manifest;
  /* FX-1273：三类层先投影成组件（幂等）；旧包没有这三个数组时与以前完全一致。 */
  const design = applyThemeToDesign(withProjectedLayers(parsed.design));
  /* FX-1496：发布面板选的 MIP 主题色覆盖设计稿里的值（0–13；没传就不动）。 */
  if (input.watchThemeColor !== undefined && input.watchThemeColor !== null && input.watchThemeColor !== "") {
    const idx = Number(input.watchThemeColor);
    if (!Number.isInteger(idx) || idx < 0 || idx > 13) return fail("WATCH_THEME_INVALID", "主题色必须是 0–13 的整数。");
    design.watchThemeColor = idx;
  }
  const name = String(input.name || manifest?.name || "").trim();
  if (!name) return fail("DESIGN_NAME_INVALID", "设计稿没有表盘名。");
  if (name.length > 100) return fail("DESIGN_NAME_TOO_LONG", `表盘名必须 1–100 字符，当前 ${name.length} 字符。`);

  const model = String(manifest?.model || "").trim();
  const target = getWatchfaceTarget(model);
  if (!target) return fail("DESIGN_MODEL_UNSUPPORTED", `manifest.model="${model}" 不在机型表内，不能编译。`);
  const bin = watchfaceBinTarget(target);
  const screen = bin.screen;
  const layout = bin.layout;
  const firmwareType = String(target.firmwareType || "");
  const modelCode = watchfaceTargetHardware(target);
  /* FX-2722（R-05）：官方 Studio / C-LINK 拒绝空 config（syn-empty-config REF-IMPORT-REJECT）。
     产品旧版 FX-2638 对源包空 config 的宽容是自创差异，已按官方口径移除。 */

  /* FX-1228：混排/烘焙背景由浏览器合成，服务端只校验尺寸后落盘。
     FX-2007：落盘前**再裁一次圆** —— 旧客户端/任何未来新增的烘焙类型都逃不过这一道，
     背景与所有静态元素最后一定在圆内。`circleMaskPng` 对已经是圆的输入是幂等的。 */
  const overrideBg = input.backgroundPng ? circleMaskPng(Buffer.from(input.backgroundPng)) : null;
  const overrideBg800 = input.background800Png ? circleMaskPng(Buffer.from(input.background800Png)) : null;
  /* FX-1918：息屏烘焙背景（文字/图片/形状）也由浏览器画好。 */
  const overrideAodBg = input.aodBackgroundPng ? circleMaskPng(Buffer.from(input.aodBackgroundPng)) : null;
  const overrideAodBg800 = input.aodBackground800Png ? circleMaskPng(Buffer.from(input.aodBackground800Png)) : null;
  const checkBg = (buf, want, label) => {
    if (!buf) return null;
    const img = decodePng(buf);
    if (!img) return fail("BACKGROUND_OVERRIDE_INVALID", `${label} 不是可解码的 PNG。`);
    if (img.width !== want || img.height !== want) {
      return fail("BACKGROUND_OVERRIDE_SIZE", `${label} 是 ${img.width}×${img.height}，应为 ${want}×${want}。`);
    }
    return null;
  };
  const bgBad = checkBg(overrideBg, screen, "目标背景") || checkBg(overrideBg800, 800, "800 背景");
  if (bgBad) return bgBad;
  /* FX-1918：息屏烘焙背景也要尺寸对（浏览器按同一 screen/800 画）。 */
  const aodBgBad = checkBg(overrideAodBg, screen, "息屏背景") || checkBg(overrideAodBg800, 800, "息屏 800 背景");
  if (aodBgBad) return aodBgBad;
  const hasBgOverrides = Boolean(overrideBg && overrideBg800);

  const components = Array.isArray(design?.components) ? design.components : [];
  const firmware = components.filter((c) => c && c.visible !== false && FIRMWARE_TYPES.has(c.type));
  const baked = components.filter((c) => c && c.visible !== false && BAKED_TYPES.has(c.type));
  if (firmware.length && baked.length && !hasBgOverrides) {
    return fail(
      "DESIGN_BAKED_MIXED_UNSUPPORTED",
      "R12-b 不能把“文字/图片/形状”和动态时间/日期混在同一个可安装包里，除非浏览器先把它烘成背景。请用当前编辑器重新发布一次（会自动烘背景）；旧客户端请先只保留动态组件。",
    );
  }
  for (const c of firmware) {
    if (c.type === "progress" && c.binding?.kind && c.binding.kind !== "arc" && c.binding.kind !== "bar") {
      return fail("PROGRESS_KIND_UNSUPPORTED", `${c.id}: progress.kind="${c.binding.kind}" 不是 arc/bar。`);
    }
  }
  const staticMode = firmware.length === 0;
  /* 17B：用户直接打开原始表盘 / 保存未修改的表盘 —— 源包资源逐字节直通
     （C-LINK original 路径就是源归档直接进 prepareWatchfaceArchive + compileWatchface，
     不经过 studio 重导出）。这里仍然完成全部导入校验、字体真实缺失校验、元数据与安装性审计，
     复制的是**未修改资源**而不是绕过编译。 */
  const explicitMetaOverride = input.name !== undefined || input.language !== undefined
    || input.watchfaceVersion !== undefined || input.mName !== undefined || input.lineageTemplateId !== undefined;
  const untouchedPassthrough = Boolean(
    input.baseZipBytes
    && (input.verbatimConfig === true || input.forceRecompile !== true)
    && input.forceRecompile !== true
    && projection.available && projection.pristine
    && !explicitMetaOverride
    && !clearEmptyKeys
    && !hasBgOverrides && !overrideBg && !overrideBg800 && !overrideAodBg && !overrideAodBg800
    && !input.coverPng && (input.watchThemeColor === undefined || input.watchThemeColor === null || input.watchThemeColor === ""),
  );
  if (untouchedPassthrough) {
    const sourceEntries = readZipEntries(Buffer.from(input.baseZipBytes)).filter((e) => {
      const name = String(e?.name || "");
      return name && !name.endsWith("/");
    });
    const sourceNames = new Set(sourceEntries.map((e) => String(e.name)));
    /* 真实缺失的外置字模目录仍拒绝；固件内置字模号/语言字库合法放行。
       800 预览目录常是母版模板的悬空引用（如 Vertix 800 config 引 group-42，字体只在 466 真机目录），
       C-LINK 原包直出只 warn、不拒；这里只校验真机运行的目标布局（含 AOD）。 */
    const fontMiss = findMissingExternalFont(readBaseConfigText(input.baseZipBytes, layout), layout, sourceNames)
      || findMissingExternalFont(readBaseConfigText(input.baseZipBytes, layout, "AODconfig.txt"), layout, sourceNames);
    if (fontMiss) {
      return fail("FONT_ASSETS_MISSING", `源模板里缺少字体素材 ${fontMiss}，生成出来会在手表上缺字/黑屏。请换一个带完整字体的源模板，或先在官方 App 用该机型建一个表盘。`, { missing: fontMiss });
    }
    const outputEntries = sourceEntries.map((e) => ({ name: String(e.name), data: Buffer.from(e.data) }));
    let bytes;
    try { bytes = writeZipDeflate(outputEntries, { level: 9 }); }
    catch (e) { return fail("COMPILE_ZIP_FAILED", `可安装包 ZIP 生成失败：${e?.message || e}`); }
    if (enforceCorosUploadLimit && bytes.length > COROS_UPLOAD_LIMIT_BYTES) {
      const mb = (bytes.length / 1024 / 1024).toFixed(2);
      return fail("PUBLISH_PACKAGE_TOO_LARGE",
        `生成的可安装包 ${mb}MB，超过高驰 10MB 上限：把壁纸 / 封面换小一点（或压缩后再上传），再发一次。`,
        { bytes: bytes.length, limit: COROS_UPLOAD_LIMIT_BYTES });
    }
    let metadata;
    try { metadata = extractMetadata(bytes); }
    catch (e) { return fail("SELF_CHECK_FAILED", `产物没有通过发布元数据校验：${e?.message || e}`); }
    const audit = auditDeviceArchive(bytes, firmwareType);
    if (!audit.ok) {
      return fail("SELF_CHECK_FAILED", `产物没有通过安装性审计：${(audit.problems || []).join("；")}`, { audit });
    }
    const hasAod = sourceNames.has(`${layout}/AODconfig.txt`) || sourceNames.has("AODconfig.txt");
    const report = {
      format: "coros-watchface-package",
      model,
      modelCode,
      firmwareType,
      resolution: `${screen}x${screen}`,
      layout,
      static: staticMode,
      aod: hasAod,
      aodForeground: sourceNames.has(`${layout}/AODfg.png`),
      fonts: [],
      sourceTemplateId: srcTemplateId,
      lineageTemplateId: String(lineageTemplateId || srcTemplateId),
      watchfaceVersion: version,
      language,
      name,
      configAssets: [],
      entries: outputEntries.map((e) => ({ name: e.name, bytes: e.data.length, crc32: crc32of(e.data) })),
      warnings: [...(parsed.warnings || []), "未编辑：源包快照资源逐字节保留（source-passthrough）"],
      audit: { ok: audit.ok, warnings: audit.warnings || [], problems: audit.problems || [] },
      passthrough: true,
      dirty: { state: projection.state, pristine: true, modelChanged: false, assetsChanged: [], assetsRemoved: [], previewChanged: false, fontsChanged: [] },
      resourceState: { config: "passthrough", aod: hasAod ? "passthrough" : "absent", fonts: "passthrough", images: "passthrough", preview: "passthrough" },
      metadata: {
        sourceTemplateId: metadata.sourceTemplateId,
        diyVersion: metadata.diyVersion,
        watchfaceVersion: metadata.watchfaceVersion,
        watchFaceTemplateName: metadata.watchFaceTemplateName,
        firmwareType: metadata.firmwareType,
      },
    };
    return {
      ok: true,
      bytes,
      sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
      report,
    };
  }
  /* 17D：未改动的归档强制重编（force）必须走 C-LINK Studio 同一条入口：
     studio.ts buildFinal → archive/build.ts buildWatchfaceArchive。
     参考端从归档强制导出时与 Studio 同等输入：
       · 800 母版背景 = 源归档自己的 watchface_800x800/background.png（不允许从低分辨率放大伪装）
       · 可选 800 预览 = 源归档 800/watchface_customize.png 或 800/thmb.png；缺失时**不传**，
         由 build.ts:156 原生回退到背景（不能由本端补画或放大）
       · keepTemplateBackground=true（未改动的模板背景原样保留）
       · 不传元数据覆盖 / configOverrides / assetReplacements
     这样 force 不再绕道“按设计包整表重画”，也不会伪造不存在的 800 母版。 */
  const forcedPristineRebuild = Boolean(
    input.baseZipBytes
    && input.forceRecompile === true
    && input.verbatimConfig === false
    && projection.available
    && projection.pristine
    && !explicitMetaOverride
    && !clearEmptyKeys
    && !hasBgOverrides && !overrideBg && !overrideBg800 && !overrideAodBg && !overrideAodBg800
    && !input.coverPng && (input.watchThemeColor === undefined || input.watchThemeColor === null || input.watchThemeColor === ""),
  );
  if (forcedPristineRebuild) {
    try {
      const sourceEntries = readZipEntries(Buffer.from(input.baseZipBytes)).filter((e) => {
        const n = String(e?.name || "");
        return n && !n.endsWith("/");
      });
      const sourceBytes = new Map(sourceEntries.map((e) => [String(e.name), Buffer.from(e.data)]));
      /* build.ts:154 在读取 backgroundDataUrl 之前先做目标机型分辨率兼容检查。这里保持同一顺序，
         否则 PACE 4 无 800 布局的归档会被误报成“缺背景母版”，掩盖真正的结构不合格。 */
      const resolutionDirs = [...new Set([...sourceBytes.keys()]
        .map((n) => n.split("/", 1)[0])
        .filter((d) => /^watchface_\d+x\d+$/.test(d)))];
      try {
        assertFirmwareResolutionCompatibility(resolutionDirs, firmwareType, model);
      } catch (e) {
        return fail("EXECUTION_FAILED", String(e?.message || e));
      }
      const bg800 = sourceBytes.get("watchface_800x800/background.png");
      if (!bg800) {
        return fail("STUDIO_MASTER_MISSING", "archive has no watchface_800x800 background master");
      }
      const pv800 = sourceBytes.get("watchface_800x800/watchface_customize.png")
        || sourceBytes.get("watchface_800x800/thmb.png");
      const dataUrl = (b) => `data:image/png;base64,${Buffer.from(b).toString("base64")}`;
      let archived;
      try {
        archived = buildWatchfaceArchive(Buffer.from(input.baseZipBytes), {
          backgroundDataUrl: dataUrl(bg800),
          ...(pv800 ? { previewDataUrl: dataUrl(pv800) } : {}),
          watchModel: model,
          firmwareType,
          keepTemplateBackground: true,
        });
      } catch (e) {
        return fail("EXECUTION_FAILED", String(e?.message || e));
      }
      const bytes = Buffer.from(archived);
      if (enforceCorosUploadLimit && bytes.length > COROS_UPLOAD_LIMIT_BYTES) {
        const mb = (bytes.length / 1024 / 1024).toFixed(2);
        return fail("PUBLISH_PACKAGE_TOO_LARGE",
          `生成的可安装包 ${mb}MB，超过高驰 10MB 上限：把壁纸 / 封面换小一点（或压缩后再上传），再发一次。`,
          { bytes: bytes.length, limit: COROS_UPLOAD_LIMIT_BYTES });
      }
      let metadata;
      try { metadata = extractMetadata(bytes); }
      catch (e) { return fail("SELF_CHECK_FAILED", `产物没有通过发布元数据校验：${e?.message || e}`); }
      const audit = auditDeviceArchive(bytes, firmwareType);
      if (!audit.ok) {
        return fail("SELF_CHECK_FAILED", `产物没有通过安装性审计：${(audit.problems || []).join("；")}`, { audit });
      }
      const outEntries = readZipEntries(bytes).filter((e) => e.name && !String(e.name).endsWith("/"));
      const names = new Set(outEntries.map((e) => String(e.name)));
      const fontMiss = findMissingExternalFont(Buffer.from(outEntries.find((e) => e.name === `${layout}/config.txt`)?.data || "").toString("utf8"), layout, names)
        || findMissingExternalFont(Buffer.from(outEntries.find((e) => e.name === `${layout}/AODconfig.txt`)?.data || "").toString("utf8"), layout, names);
      if (fontMiss) {
        return fail("FONT_ASSETS_MISSING", `源模板里缺少字体素材 ${fontMiss}，生成出来会在手表上缺字/黑屏。请换一个带完整字体的源模板，或先在官方 App 用该机型建一个表盘。`, { missing: fontMiss });
      }
      const hasAod = names.has(`${layout}/AODconfig.txt`);
      const report = {
        format: "coros-watchface-package",
        model, modelCode, firmwareType,
        resolution: `${screen}x${screen}`,
        layout,
        static: staticMode,
        aod: hasAod,
        aodForeground: names.has(`${layout}/AODfg.png`),
        fonts: [],
        sourceTemplateId: srcTemplateId,
        lineageTemplateId: String(lineageTemplateId || srcTemplateId),
        watchfaceVersion: version,
        language,
        name,
        configAssets: [],
        passthrough: false,
        dirty: {
          state: "forced_recompile",
          available: true, pristine: true, modelChanged: false,
          sectionsChanged: [],
          assetsChanged: [], assetsRemoved: [],
          previewChanged: false, fontsChanged: [],
        },
        resourceState: {
          config: "clink_build",
          aod: hasAod ? "clink_build" : "absent",
          fonts: "clink_build",
          images: "clink_build",
          preview: "clink_build",
        },
        entries: outEntries.map((e) => ({ name: String(e.name), bytes: e.data.length, crc32: crc32of(Buffer.from(e.data)) })),
        warnings: [...(parsed.warnings || []), "强制重编：按 C-LINK buildWatchfaceArchive 同源构建器重编（clink-archive-build）"],
        audit: { ok: audit.ok, warnings: audit.warnings || [], problems: audit.problems || [] },
        metadata: {
          sourceTemplateId: metadata.sourceTemplateId,
          diyVersion: metadata.diyVersion,
          watchfaceVersion: metadata.watchfaceVersion,
          watchFaceTemplateName: metadata.watchFaceTemplateName,
          firmwareType: metadata.firmwareType,
        },
      };
      return { ok: true, bytes, sha256: crypto.createHash("sha256").update(bytes).digest("hex"), report };
    } catch (e) {
      return fail("FORCE_REBUILD_FAILED", `强制重编失败：${e?.message || e}`);
    }
  }
  /* FX-1171：没有源模板底包不再拒绝。空白新建/底包缺字体时，
     用内置兜底字库（studio/df_*）与内置图标生成，先保证能发布、能显示。
     `requireBase` 仍保留参数名（旧调用方传 true 不报错），但不再是硬闸。 */

  /* 17C：用户只修改背景图/背景颜色（没有动组件、AOD、字模、动画、图标）——
     直接走 C-LINK 同源 `buildWatchfaceArchive`，输入与 Studio 同等：
       · 800 母版背景 = 设计包当前背景图按圆裁切后的 800 PNG（maskCanvasToCircle 几何/面积口径）
       · preview = 设计包 preview.png 按同一圆裁切（幂等）
       · keepTemplateBackground=false；config 无额外覆盖（Studio 不会把 background.color 写成 [bg_color]）
     这样归档的逐条目内容（背景/缩略图/自定义背景缩放、config 规范化、字模去重与未引用 studio sprite 清理）
     与参考构建器同源，而不是另写一份近似补丁。 */
  const surgicalBackgroundEdit = Boolean(
    input.baseZipBytes
    && input.verbatimConfig === false
    && projection.available
    && !sectionsHasNonBackground(changedSections)
    && (changedSections.includes("background") || (projection.assetsChanged || []).length > 0 || projection.previewChanged)
    && !(projection.assetsRemoved || []).length
    && !clearEmptyKeys && !hasBgOverrides && !overrideBg && !overrideBg800 && !overrideAodBg && !overrideAodBg800 && !input.coverPng,
  );
  if (surgicalBackgroundEdit) {
    try {
      const bg800 = buildBackgroundPng({ design, screen: 800, previewPng: parsed.previewPng, assets: parsed.assets, staticMode });
      if (bg800?.ok === false) return bg800;
      if (!bg800) return fail("BACKGROUND_MISSING", "设计稿没有可用的背景图，无法执行背景编辑。");
      const maskedPreview = circleMaskPng(parsed.previewPng);
      const dataUrl = (b) => `data:image/png;base64,${Buffer.from(b).toString("base64")}`;
      let archived;
      try {
        archived = buildWatchfaceArchive(Buffer.from(input.baseZipBytes), {
          backgroundDataUrl: dataUrl(circleMaskPng(bg800)),
          previewDataUrl: dataUrl(maskedPreview),
          watchModel: model,
          firmwareType,
          keepTemplateBackground: false,
        });
      } catch (e) {
        return fail("EXECUTION_FAILED", String(e?.message || e));
      }
      const bytes = Buffer.from(archived);
      if (enforceCorosUploadLimit && bytes.length > COROS_UPLOAD_LIMIT_BYTES) {
        const mb = (bytes.length / 1024 / 1024).toFixed(2);
        return fail("PUBLISH_PACKAGE_TOO_LARGE",
          `生成的可安装包 ${mb}MB，超过高驰 10MB 上限：把壁纸 / 封面换小一点（或压缩后再上传），再发一次。`,
          { bytes: bytes.length, limit: COROS_UPLOAD_LIMIT_BYTES });
      }
      let metadata;
      try { metadata = extractMetadata(bytes); }
      catch (e) { return fail("SELF_CHECK_FAILED", `产物没有通过发布元数据校验：${e?.message || e}`); }
      const audit = auditDeviceArchive(bytes, firmwareType);
      if (!audit.ok) {
        return fail("SELF_CHECK_FAILED", `产物没有通过安装性审计：${(audit.problems || []).join("；")}`, { audit });
      }
      const outEntries = readZipEntries(bytes).filter((e) => e.name && !String(e.name).endsWith("/"));
      const names = new Set(outEntries.map((e) => String(e.name)));
      const fontMiss = findMissingExternalFont(Buffer.from(outEntries.find((e) => e.name === `${layout}/config.txt`)?.data || "").toString("utf8"), layout, names)
        || findMissingExternalFont(Buffer.from(outEntries.find((e) => e.name === `${layout}/AODconfig.txt`)?.data || "").toString("utf8"), layout, names);
      if (fontMiss) {
        return fail("FONT_ASSETS_MISSING", `源模板里缺少字体素材 ${fontMiss}，生成出来会在手表上缺字/黑屏。请换一个带完整字体的源模板，或先在官方 App 用该机型建一个表盘。`, { missing: fontMiss });
      }
      const hasAod = names.has(`${layout}/AODconfig.txt`);
      const report = {
        format: "coros-watchface-package",
        model, modelCode, firmwareType,
        resolution: `${screen}x${screen}`,
        layout,
        static: staticMode,
        aod: hasAod,
        aodForeground: names.has(`${layout}/AODfg.png`),
        fonts: [],
        sourceTemplateId: srcTemplateId,
        lineageTemplateId: String(lineageTemplateId || srcTemplateId),
        watchfaceVersion: version,
        language,
        name,
        configAssets: [],
        passthrough: false,
        dirty: {
          state: "explicitly_modified",
          available: true, pristine: false, modelChanged: projection.modelChanged,
          sectionsChanged: changedSections,
          assetsChanged: projection.assetsChanged || [], assetsRemoved: [],
          previewChanged: projection.previewChanged, fontsChanged: [],
        },
        resourceState: {
          config: "clink_build",
          aod: hasAod ? "clink_build" : "absent",
          fonts: "clink_build",
          images: (projection.assetsChanged || []).length ? "clink_build" : "passthrough",
          preview: projection.previewChanged ? "clink_build" : "passthrough",
        },
        entries: outEntries.map((e) => ({ name: String(e.name), bytes: e.data.length, crc32: crc32of(Buffer.from(e.data)) })),
        warnings: [...(parsed.warnings || []), "背景编辑：按 C-LINK buildWatchfaceArchive 同源构建器重建受影响资源（clink-archive-build）"],
        audit: { ok: audit.ok, warnings: audit.warnings || [], problems: audit.problems || [] },
        metadata: {
          sourceTemplateId: metadata.sourceTemplateId,
          diyVersion: metadata.diyVersion,
          watchfaceVersion: metadata.watchfaceVersion,
          watchFaceTemplateName: metadata.watchFaceTemplateName,
          firmwareType: metadata.firmwareType,
        },
      };
      return { ok: true, bytes, sha256: crypto.createHash("sha256").update(bytes).digest("hex"), report };
    } catch (e) {
      return fail("SURGICAL_EDIT_FAILED", `最小编辑失败：${e?.message || e}`);
    }
  }

  /* FX-1197/1199：AOD 可以是**另一份布局 + 另一张背景**。
     AOD 专属背景（modeOverrides.aod.background）原样使用，不再二次压暗；
     没配专属背景才沿用亮屏背景并压暗 0.55（原有行为）。 */
  const supportsAod = !staticMode && String(target.display || "") === "amoled";
  /* FX-1721：原件直出（同分辨率、没改过）—— 背景/息屏背景也直接用源包字节。
     FX-1724：只有**自洽**的源包才直出。历史上有一些包（很多是我们旧版本产出的）
     config 指向的目录/图片根本不在包里、或背景不是屏幕尺寸；照抄会把一个坏包原样
     发出去。这类包仍走正常编译链（会修好并如实报警）。 */
  const baseNameSet = (() => {
    const set = new Set();
    if (!input.baseZipBytes) return set;
    try { for (const e of readZipEntries(Buffer.from(input.baseZipBytes))) set.add(String(e.name || "")); } catch { /* 解不开时主链更早失败 */ }
    return set;
  })();
  const baseDims = (() => {
    const map = new Map();
    if (!input.baseZipBytes) return map;
    try {
      for (const e of readZipEntries(Buffer.from(input.baseZipBytes))) {
        const name = String(e.name || "");
        if (!/\.png$/i.test(name) || e.data.length < 24) continue;
        const b = Buffer.from(e.data);
        map.set(name, { w: b.readUInt32BE(16), h: b.readUInt32BE(20) });
      }
    } catch { /* 同上 */ }
    return map;
  })();
  /* 17B：源包本来没有 AOD 的导入稿，只有用户明确改动/清除了 AOD（sections.aod 变了）
     才新生成 AODconfig/AODbg；未修改的 AOD 资源（哪怕 MIP 机型）一律按源包保留。 */
  const sourceHasAodConfig = baseNameSet.has(`${layout}/AODconfig.txt`) || baseNameSet.has("AODconfig.txt");
  const explicitAodClear = Boolean(
    design?.aodCleared === true
    || design?.modeOverrides?.aod?.enabled === false
    || (Array.isArray(design?.removedLayers) && design.removedLayers.some((x) => /aod/i.test(typeof x === "string" ? x : JSON.stringify(x || "")))),
  );
  const supportsAodEffective = supportsAod && (
    !input.baseZipBytes
    || !design?.importMeta?.sourceConfig
    || sourceHasAodConfig
    || explicitAodClear
    || changedSections.includes("aod")
  );
  /* FX-1724：目录只要**有任何一帧 PNG**就算存在（真包有从 01.png 开始的字库）。 */
  const baseDirNames = (() => {
    const set = new Set();
    for (const name of baseNameSet) {
      const i = name.lastIndexOf("/");
      if (i > 0) set.add(name.slice(0, i));
    }
    return set;
  })();
  const baseHasDir = (dir) => baseDirNames.has(dir);
  const verbatimSelfConsistent = (() => {
    if (!input.baseZipBytes) return false;
    /* FX-2016（站长 2026-12-06）：「完全和 Link 保持一致，不要任何元素有改动」。
       800 源包常常同时带真机目录（BOLD2 实测：watchface_390x390 有 206 个文件）。
       旧判据要求「母版分辨率 == 目标分辨率」才直出 —— 800→390 被当成改了分辨率，
       于是把源包逐键重算：control_*_pos {139,349} 变 {138,349}、*_font 从 02 变 studio/...。
       直出判据应该是「底包里有没有目标布局自己的 config」：有就照抄，没有才重算。 */
    const layoutName = bin.layout;
    if (!readBaseConfigText(input.baseZipBytes, layoutName)) return false;
    const texts = [readBaseConfigText(input.baseZipBytes, layoutName), readBaseConfigText(input.baseZipBytes, layoutName, "AODconfig.txt")];
    for (const text of texts) {
      if (!text) continue;
      for (const line of text.split(/\r?\n/)) {
        const m = /^\[([^\]]+)\]\s*=(.*)$/.exec(line);
        if (!m) continue;
        const key = m[1];
        const value = m[2].trim().replace(/\\/g, "/");
        if (!value) continue;
        /* 字库/图标目录：`studio/x` 或裸 `x_week` —— 目录里至少有一帧 PNG。 */
        if (/^studio\/[A-Za-z0-9._-]+$/.test(value)) {
          if (!baseHasDir(`${layoutName}/${value}`)) return false;
        /* 具体文件：路径里带 `/` 且以 .png 结尾。 */
        } else if (/\/[^/]+\.png$/i.test(value)) {
          if (!baseNameSet.has(`${layoutName}/${value}`)) return false;
        /* FX-1724：`*_font` 写的是裸目录名（真包实测：`english_week` / `de_week`）——
           必须能在机型目录或 studio/ 下找到目录。
           2026-12-15（对账）：裸数字内置码（01/02/03）若源包没有该目录，不应“原件直出”——
           否则会把固件内置码原样带进包；改走正常重建（与网页端同一条 studio/df_* 兜底）。 */
        } else if (/_font$/.test(key) && /^[A-Za-z0-9._-]+$/.test(value)) {
          if (!baseHasDir(`${layoutName}/studio/${value}`) && !baseHasDir(`${layoutName}/${value}`)) return false;
        }
      }
    }
    /* FX-2016：`AODbg.png` 不是每份官方包都有（BOLD2 390 实测没有，息屏用纯黑）。
       它若真被 config/AODconfig 引用，上面的逐值检查已经会拦；这里不再强制要求。 */
    /* 2026-12-15（站长：官方表盘导入后字体/字模不对）：底稿缺同分辨率 background（App 底稿
       可能只带 800 母版背景）不再阻止「原件直出」—— 背景会按目标机型重新烘；配置/字模/素材
       仍逐字节沿用源包，和 Link/库 ZIP 一致。 */
    for (const [file] of [["background.png"], ["thmb.png"]]) {
      const hit = baseDims.get(`${layoutName}/${file}`);
      if (!hit && file !== "thmb.png") continue;
    }
    /* FX-1706：旧版我们把 AODbg 塞进 `arc_cut_icon` —— 这种包必须走修复链，不能直出。 */
    const aodText = readBaseConfigText(input.baseZipBytes, layoutName, "AODconfig.txt");
    if (/^\s*\[arc_cut_icon\]\s*=\s*(?:[\\/])?AODbg\.png\s*$/mi.test(aodText)) return false;
    return true;
  })();
  const verbatim = input.verbatimConfig === true && verbatimSelfConsistent;
  const baseEntryBytes = (layoutName, fileName) => {
    if (!input.baseZipBytes) return null;
    try {
      const hit = readZipEntries(Buffer.from(input.baseZipBytes)).find((e) => e.name === `${layoutName}/${fileName}`);
      return hit ? Buffer.from(hit.data) : null;
    } catch { return null; }
  };
  /* 底稿背景尺寸不匹配目标机型时不用它（改走烘焙/重建），避免 800 背景贴到 390 包。 */
  const verbatimBgRaw = verbatim ? baseEntryBytes(layout, "background.png") : null;
  const verbatimBgDim = verbatimBgRaw ? baseDims.get(`${layout}/background.png`) : null;
  const verbatimBg = verbatimBgRaw && verbatimBgDim && verbatimBgDim.w === screen && verbatimBgDim.h === screen
    ? verbatimBgRaw : null;
  /* FX-2626：原件直出（未编辑的官方导入稿）时，info.json 与根预览图保持源包原字节；
     否则 BIN 的版本/清单/缩略图会与 CorosLink 编译源包的结果不同（正常发布仍按输入重建）。 */
  const baseEntryRaw = (name) => {
    if (!input.baseZipBytes) return null;
    try {
      const hit = readZipEntries(Buffer.from(input.baseZipBytes)).find((e) => e.name === name);
      return hit ? Buffer.from(hit.data) : null;
    } catch { return null; }
  };
  const verbatimRootPreview = (() => {
    if (!verbatim) return null;
    const raw = baseEntryRaw("watchface_customize.png");
    if (!raw?.length) return null;
    try { decodePng(raw); return raw; } catch { return null; }
  })();
  /* FX-1721：800 只是展示布局，仍按正常链生成 —— 源包 800 素材本身就可能是 801×801，
     照抄会被安装性检查拒绝（实测）。 */
  const verbatimBg800 = null;
  /* FX-2016：源包自带的 AODbg 尺寸不对（阿迪达斯实测 391×391，应 390）时，
     不照抄那张坏图，但仍保留 config 直出（元素键零改动）；只把息屏背景重新生成到正确尺寸。 */
  const verbatimAodBgRaw = verbatim ? baseEntryBytes(layout, "AODbg.png") : null;
  const verbatimAodBgDim = verbatimAodBgRaw ? baseDims.get(`${layout}/AODbg.png`) : null;
  const verbatimAodBg = verbatimAodBgRaw && verbatimAodBgDim
    && verbatimAodBgDim.w === screen && verbatimAodBgDim.h === screen ? verbatimAodBgRaw : null;
  const verbatimAodBg800 = null;
  const verbatimThmb = verbatim ? baseEntryBytes(layout, "thmb.png") : null;
  const verbatimThmb800 = verbatimThmb;
  const aodDesign = supportsAodEffective ? applyModeOverrides(design, "aod") : null;
  const aodBgOverride = design?.modeOverrides?.aod?.background;
  const hasOwnAodBg = Boolean(aodBgOverride && (aodBgOverride.imageId || aodBgOverride.color));

  let backgroundTarget;
  let background800;
  let aodBackgroundTarget = null;
  let aodBackground800 = null;
  /* FX-1370：息屏前景层（AOD 专属）按目标分辨率 + 800 各生成一张，随包为 AODfg.png。 */
  let aodForegroundTarget = null;
  let aodForeground800 = null;
  /* FX-1533：亮屏前景图（Fg.png）—— 目标屏与 800 各一份。 */
  let foregroundTarget = null;
  let foreground800 = null;
  try {
    backgroundTarget = verbatimBg || overrideBg || buildBackgroundPng({ design, screen, previewPng: parsed.previewPng, assets: parsed.assets, staticMode });
    if (backgroundTarget?.ok === false) return backgroundTarget;
    background800 = verbatimBg800 || overrideBg800 || buildBackgroundPng({ design, screen: 800, previewPng: parsed.previewPng, assets: parsed.assets, staticMode });
    if (background800?.ok === false) return background800;
    {
      const fgT = buildForegroundPng({ design, screen, assets: parsed.assets, aod: false });
      if (fgT?.ok === false) return fgT;
      foregroundTarget = fgT?.bytes || null;
      const fg8 = buildForegroundPng({ design, screen: 800, assets: parsed.assets, aod: false });
      if (fg8?.ok === false) return fg8;
      foreground800 = fg8?.bytes || null;
    }
    if (supportsAodEffective) {
      const fgTarget = buildAodForegroundPng({ design, screen, assets: parsed.assets });
      if (fgTarget?.ok === false) return fgTarget;
      aodForegroundTarget = fgTarget?.bytes || null;
      const fg800 = buildAodForegroundPng({ design, screen: 800, assets: parsed.assets });
      if (fg800?.ok === false) return fg800;
      aodForeground800 = fg800?.bytes || null;
    }
    if (supportsAodEffective && aodDesign) {
      aodBackgroundTarget = overrideAodBg || verbatimAodBg || buildBackgroundPng({ design: aodDesign, screen, previewPng: parsed.previewPng, assets: parsed.assets, staticMode });
      if (aodBackgroundTarget?.ok === false) return aodBackgroundTarget;
      aodBackground800 = overrideAodBg800 || verbatimAodBg800 || buildBackgroundPng({ design: aodDesign, screen: 800, previewPng: parsed.previewPng, assets: parsed.assets, staticMode });
      if (aodBackground800?.ok === false) return aodBackground800;
      /* FX-2782：生成的/用户改的息屏背景把近黑暗底（如 #060606）归零为透明+纯黑，
         与官方 AOD 背景一致；睡眠模式就不会把它整屏点亮成黄色。原件直出的官方
         源图保持原字节（未编辑稿的逐字节对账不能被重编码破坏）。 */
      if (Buffer.isBuffer(aodBackgroundTarget) && aodBackgroundTarget !== verbatimAodBg) {
        aodBackgroundTarget = keyAodBackgroundPng(aodBackgroundTarget);
      }
      if (Buffer.isBuffer(aodBackground800) && aodBackground800 !== verbatimAodBg800) {
        aodBackground800 = keyAodBackgroundPng(aodBackground800);
      }
    }
  } catch (e) {
    return fail("BACKGROUND_BUILD_FAILED", `背景图生成失败：${e?.message || e}`);
  }

  /* FX-1235：用户上传的封面要打进 800 文件夹（`watchface_800x800/watchface_customize.png`），
     它才是手表列表/在线卡片读的那张；没上传才回退到设计预览图。 */
  const coverOverride = input.coverPng ? Buffer.from(input.coverPng) : null;
  let cover, coverRoot, thumbTarget, thumb800;
  try {
    const rawCover = coverOverride || parsed.previewPng;
    /* G40：没有上传封面 + 预览已是 800 圆形 ⇒ 原字节直通（L2 要求 preview == customize）。 */
    cover = !coverOverride && isAlreadyRoundPng(rawCover, 800)
      ? Buffer.from(rawCover)
      : circleMaskPng(coverPng(rawCover, 800));
  } catch (e) {
    return fail(coverOverride ? "COVER_INVALID" : "DESIGN_PREVIEW_INVALID",
      coverOverride ? `上传的封面不是可解码的 PNG：${e?.message || e}` : `preview.png 不是服务端能处理的 PNG：${e?.message || e}`);
  }
  try {
    const thumbTargetSize = Math.max(1, Number(bin.thumbnail) || Math.round(screen * 0.7572));
    /* FX-1834（真包实测）：根目录的 `watchface_customize.png` 在官方包里是 **315×315 的小预览**，
       我们一直塞 800×800（681KB）⇒ 白白多出 ~640KB，直接把包顶过高驰 10MB 的上限（E1116）。
       800 目录里那份仍是 800 —— 只有根目录这张按 `bin.thumbnail`（官方尺寸）缩。 */
    const rootPreviewSize = Math.max(64, Math.round(Number(bin.thumbnail) || screen * 0.807));
    /* FX-2626：未编辑导入稿直出根预览（源包字节），不重采样/裁圆 —— 编译 BIN 缩略图才与源包一致。 */
    /* CLINK-G26：设计稿重新导出时，根预览按 C-LINK build.ts 的规则来：
       creatorImage 先把预览缩到 800×800，artworkAt 再缩到**底包根 watchface_customize.png 自己的尺寸**
       （源包 390 是 315×315 / 416 是 295×295 / 466 是 800×800），编码用同一份 clink encodePng。
       之前固定用 bin.thumbnail（390→295）且自己重采样，尺寸和像素都与 C-LINK 不同。 */
    const baseRootPreviewDim = baseDims.get("watchface_customize.png");
    let clinkRootPreview = null;
    if (!verbatim && !verbatimRootPreview && !coverOverride && baseRootPreviewDim?.w > 0 && baseRootPreviewDim?.h > 0) {
      try {
        const img800 = shrinkImage(decodeClinkPng(parsed.previewPng), 800, 800);
        const at = shrinkImage(img800, baseRootPreviewDim.w, baseRootPreviewDim.h);
        clinkRootPreview = encodeClinkPng({ width: at.width, height: at.height, data: Buffer.from(at.data) });
      } catch { clinkRootPreview = null; }
    }
    coverRoot = clinkRootPreview || verbatimRootPreview || resizePngBytes(cover, rootPreviewSize, rootPreviewSize) || cover;
    /* FX-2007：列表缩略图也必须是圆的（旧 preview 可能是方图）。 */
    thumbTarget = verbatimThmb || circleMaskPng(resizePngBytes(parsed.previewPng, thumbTargetSize, thumbTargetSize));
    thumb800 = verbatimThmb800 || circleMaskPng(resizePngBytes(parsed.previewPng, 606, 606));
  } catch (e) {
    return fail("DESIGN_PREVIEW_INVALID", `preview.png 不是服务端能处理的 PNG：${e?.message || e}`);
  }

  const customMetrics = customFontMetrics(parsed.fonts);
  /* FX-1178：字库是浏览器按**目标机型分辨率**原生栅格化的（与 CorosLink 同口径）。
     没带这个字段的老客户端按 800 处理（行为与以前一致）。 */
  const fontsNativeScreen = Number(input.fontsNativeScreen) > 0 ? Number(input.fontsNativeScreen) : 800;
  /* FX-1191：字模扩边量（浏览器在 `fonts[].pad` 里报上来，单位=渲染时的设备 px）。
     布局按原生分辨率排，所以这里跟着 screen/nativeScreen 换算。 */
  const fontPadNative = normalizeFontPad(input.fontPad);
  const fontPadTarget = scalePadMap(fontPadNative, screen / fontsNativeScreen);
  const fontPad800 = scalePadMap(fontPadNative, 800 / fontsNativeScreen);
  const planTarget = templateFontPlan(input.baseZipBytes, layout);
  const plan800 = templateFontPlan(input.baseZipBytes, "watchface_800x800");
  /* 目标布局没有可保留的源模板值冒号、按默认画出两个圆点时，800 预览布局也走同一份
     生成帧 —— 否则 390 用 studio\config-control_colon_icon-*、800 仍指向源包 recovered
     图标，两份布局的配置与素材不一致。 */
  if (screen !== 800 && controlColonFallback(design, screen, planTarget) && !String(planTarget.colonIcon || "").trim()) {
    plan800.colonIcon = "";
  }
  /* FX-1721（站长 2026-11-30）：「导进去什么样，导出来什么样」——
     没改过的导入稿直接沿用源包的 config / AODconfig（只在同分辨率发布时）。
     源包自己就是权威；我们不再用它「重新生成」一份看起来差不多的配置。 */
  const verbatimConfigOf = (layoutName, fileName) => {
    if (!verbatim) return "";
    return readBaseConfigText(input.baseZipBytes, layoutName, fileName);
  };
  const verbatimTarget = verbatimConfigOf(layout, "config.txt");
  /* FX-1721：800 布局只用于展示（不是手表运行时的那份），仍按正常链生成 ——
     有些源包 800 目录自带的 config 引用了不存在的字库，照抄会让安装性检查拒绝。 */
  const verbatimTarget800 = "";
  const verbatimAodTarget = verbatimConfigOf(layout, "AODconfig.txt");
  const verbatimAod800 = "";
  /* FX-1649：底稿里真实存在的 studio 字库目录 —— 导入稿的语言字库就在它自己的包里，
     写进 config 是合法的（包内会一起拷过去），不该因为浏览器没发帧就退回内置。
     FX-1726：必须**按布局**分开 —— 800 目录有、390 没有的目录，写到 390 的 config 里
     就是「引用了包里不存在的资源」（实测 `english_week` 只在 800 目录）。 */
  const studioDirsForLayout = (layoutName) => {
    const set = new Set();
    if (!input.baseZipBytes) return set;
    try {
      for (const e of readZipEntries(Buffer.from(input.baseZipBytes))) {
        const name = String(e.name || "");
        if (!name.startsWith(`${layoutName}/`)) continue;
        const m = /^(?:watchface_\d+x\d+\/)?(studio\/[^/]+)\//.exec(name);
        if (m) set.add(m[1]);
      }
    } catch { /* 解不开时主链更早失败 */ }
    return set;
  };
  const baseStudioDirs = studioDirsForLayout(layout);
  const baseStudioDirs800 = studioDirsForLayout("watchface_800x800");
  /* FX-1726：底包里是否有**目标布局**目录。没有（如 800→390 转换）就不能引用模板的
     字库目录 —— 那些目录只在 800 目录里，写到 390 的 config 里就是悬空引用。 */
  const baseLayoutPresent = (() => {
    for (const name of baseNameSet) if (String(name).startsWith(`${layout}/`)) return true;
    return false;
  })();
  const assetDirsForLayout = (layoutName) => {
    const set = new Set();
    for (const name of baseNameSet) {
      const s = String(name);
      if (!s.startsWith(`${layoutName}/`)) continue;
      const rel = s.slice(layoutName.length + 1);
      const i = rel.lastIndexOf("/");
      if (i > 0) set.add(rel.slice(0, i));
    }
    return set;
  };
  const baseAssetDirs = assetDirsForLayout(layout);
  const baseAssetDirs800 = assetDirsForLayout("watchface_800x800");
  const metricsTarget = metricsForScreen({
    custom: customMetrics, templateMetrics: planTarget.fontMetrics, fallbackBuiltin: plan800.fontMetrics, screen, nativeScreen: fontsNativeScreen,
  });
  const metrics800 = metricsForScreen({
    custom: customMetrics, templateMetrics: plan800.fontMetrics, fallbackBuiltin: plan800.fontMetrics, screen: 800, nativeScreen: fontsNativeScreen,
  });
  /* FX-2668：目标 / 800 两份源 AODconfig 各自读取未编辑的 `background_icon`（Link 保留模板引用）；
     改过息屏壁纸则返回空，走 `studio\aod_background\00.png`。 */
  const sourceAodTargetText = input.baseZipBytes ? readBaseConfigText(input.baseZipBytes, layout, "AODconfig.txt") : "";
  const sourceAod800Text = input.baseZipBytes ? readBaseConfigText(input.baseZipBytes, "watchface_800x800", "AODconfig.txt") : "";
  const aodBgPreservedTarget = sourceAodBackgroundIcon({ design, screen, sourceAodText: sourceAodTargetText, availableNames: baseNameSet });
  const aodBgPreserved800 = sourceAodBackgroundIcon({ design, screen: 800, sourceAodText: sourceAod800Text, availableNames: baseNameSet });
  const baseTargetConfigText = input.baseZipBytes ? readBaseConfigText(input.baseZipBytes, layout) : "";
  const baseTargetAodConfigText = input.baseZipBytes ? readBaseConfigText(input.baseZipBytes, layout, "AODconfig.txt") : "";
  const cfgTarget = buildCorosConfig({ design, screen, staticMode, fonts: parsed.fonts, fontMetrics: metricsTarget, templateFonts: planTarget, fontPad: fontPadTarget, baseStudioDirs, baseLayoutPresent: baseLayoutPresent, baseAssetDirs, verbatimConfig: verbatim, baseTargetConfigText });
  const cfg800 = buildCorosConfig({ design, screen: 800, staticMode, fonts: parsed.fonts, fontMetrics: metrics800, templateFonts: plan800, fontPad: fontPad800, baseStudioDirs: baseStudioDirs800, baseLayoutPresent: true, baseAssetDirs: baseAssetDirs800, verbatimConfig: verbatim });
  /* FX-1169：AMOLED 机型生成与当前表同布局的息屏配置；MIP / 静态包不生成。
     `modeOverrides.aod.components` 里的 opacity 在这里生效（0 = 息屏不显示）。 */
  const aodOpacity = new Map();
  for (const item of design?.modeOverrides?.aod?.components || []) {
    if (!item || typeof item.id !== "string") continue;
    aodOpacity.set(item.id, Number.isFinite(Number(item.opacity)) ? Number(item.opacity) : 1);
  }
  /* FX-1197：`aodDesign` 已在背景生成前算好（位置/样式/背景合并），这里直接用。 */
  const cfgAodTarget = supportsAodEffective
    ? buildCorosConfig({ design: aodDesign, screen, staticMode, mode: "aod", fonts: parsed.fonts, aodOpacity, fontMetrics: metricsTarget, templateFonts: planTarget, fontPad: fontPadTarget, baseStudioDirs, baseLayoutPresent: baseLayoutPresent, baseAssetDirs, verbatimConfig: verbatim, preservedAodBgIconValue: aodBgPreservedTarget, baseTargetConfigText: baseTargetAodConfigText })
    : null;
  const cfgAod800 = supportsAodEffective
    ? buildCorosConfig({ design: aodDesign, screen: 800, staticMode, mode: "aod", fonts: parsed.fonts, aodOpacity, fontMetrics: metrics800, templateFonts: plan800, fontPad: fontPad800, baseStudioDirs: baseStudioDirs800, baseLayoutPresent: true, baseAssetDirs: baseAssetDirs800, verbatimConfig: verbatim, preservedAodBgIconValue: aodBgPreserved800 })
    : null;
  const warnings = [
    ...(parsed.warnings || []),
    ...cfgTarget.warnings.map((w) => `[target] ${w}`),
    ...cfg800.warnings.map((w) => `[800] ${w}`),
    ...(cfgAodTarget ? cfgAodTarget.warnings.map((w) => `[aod] ${w}`) : []),
  ];
  if (staticMode) warnings.push("设计稿没有动态组件：本次生成的是静态可安装包，时间/日期不会变化。");
  if (supportsAodEffective) warnings.push("AODconfig.txt 已按当前表布局生成（0.55 压暗）；AMOLED 息屏效果仍建议真机确认。");
  if (!input.baseZipBytes && !staticMode) {
    warnings.push("没有源模板归档：已使用内置点阵字库（studio/df_*）与内置电量图标生成；外观与模板无关。");
  }

  /* 字库必须真的带上对应帧数：数字 10、星期 7、月份 12。
     少一帧就会在手表上出现空白块，所以在这里拦住，而不是等安装后才发现。
     FX-1649：但「浏览器没把帧发上来」不等于「包里没有」—— 导入稿/模板稿的字库目录
     本来就在**底稿 ZIP** 里（`studio/zipfont_*`）。只要底稿里真有这个目录，就放行；
     真正缺帧的（既没发上来、底稿也没有）才拦。`baseStudioDirs` 在上面已按底稿算好。 */
  const usedFonts = new Set([
    ...cfgTarget.fontsUsed,
    ...cfg800.fontsUsed,
    ...(cfgAodTarget ? cfgAodTarget.fontsUsed : []),
    ...(cfgAod800 ? cfgAod800.fontsUsed : []),
  ]);
  /* FX-1727：按布局分开写 —— 目标布局换回源目录的字库，不再写我们的副本；800 仍按它自己的引用写。 */
  const usedFontsTarget = new Set([...cfgTarget.fontsUsed, ...(cfgAodTarget ? cfgAodTarget.fontsUsed : [])]);
  const usedFonts800 = new Set([...cfg800.fontsUsed, ...(cfgAod800 ? cfgAod800.fontsUsed : [])]);
  /* FX-1721：原件直出只替换 config/AODconfig 文本；字库仍按正常链生成
     （源包目录名不同，不会被覆盖；生成物只是多出来的未引用目录，不影响契约）。 */
  for (const folderId of usedFonts) {
    const sourceId = folderId.endsWith("__aod") ? folderId.slice(0, -"__aod".length) : folderId;
    const frames = parsed.fonts.get(sourceId);
    const need = fontFrameMinimum(folderId);
    if (baseStudioDirs.has(`studio/${String(sourceId).replace(/\\/g, "/")}`)) continue;
    if (!frames || frames.size < need) {
      return fail("FONT_ASSETS_INCOMPLETE", `字库 ${sourceId} 只有 ${frames ? frames.size : 0} 帧，至少需要 ${need} 帧（数字 0–9 / 星期 7 / 月份 12）。`, { fontId: sourceId, have: frames ? frames.size : 0, need });
    }
  }

  /* FX-2626：直出时 info.json 用源包原文（保留 o_wf_ver/o_template_id/m_name/语言等原始字节）；
     只有调用方显式改了表盘版本（version > 0）才改 o_wf_ver，其余字段与源包保持一致。 */
  const verbatimInfoText = (() => {
    if (!verbatim) return "";
    const raw = baseEntryRaw("info.json");
    if (!raw?.length) return "";
    let text = raw.toString("utf8");
    let obj;
    try { obj = JSON.parse(text); } catch { return ""; }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return "";
    if (version > 0 && Number(obj.o_wf_ver) !== version) {
      text = /"o_wf_ver"\s*:/.test(text)
        ? text.replace(/("o_wf_ver"\s*:)\s*\d+/, `$1${version}`)
        : text.replace("{", () => `{"o_wf_ver":${version},`);
    }
    return text;
  })();
  const info = buildInfoJson({ manifest, target, srcTemplateId, lineageTemplateId, language, watchfaceVersion: version, name, mName });
  /* CLINK-G26：非直出（设计稿重新导出）但底包带 info.json、且调用方没有显式改任何清单元数据时，
     沿用源包 info.json 原文 —— 与 C-LINK build.ts 未传 templateName/version 等覆盖时原样保留 info.json 一致。
     显式传了 name/language/watchfaceVersion/mName/lineageTemplateId 的发布调用仍走 buildInfoJson（原有口径不变）。 */
  const baseInfoKeptText = (() => {
    if (verbatim) return "";
    if (input.name !== undefined || input.language !== undefined || input.watchfaceVersion !== undefined
      || input.mName !== undefined || input.lineageTemplateId !== undefined) return "";
    const raw = baseEntryRaw("info.json");
    if (!raw?.length) return "";
    const text = raw.toString("utf8");
    let obj;
    try { obj = JSON.parse(text); } catch { return ""; }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return "";
    /* 只保留「本身已带合法 o_template_id、且与调用方显式给的 srcTemplateId 一致」的源 info.json：
       源底包 info.json 为空/缺模板 ID（如 {}）或调用方改指了别的模板时必须走 buildInfoJson，
       否则发布校验会报 info.json 缺少合法 o_template_id（test/parity/package.test.mjs 的 {} 底包）。 */
    /* 模板 ID 从原始文本抠（不经 JSON.parse，避免 >2^53 的整数丢精度），与调用方文本口径比较。 */
    const keptMatch = text.match(/"(?:o_template_id|oTemplateId|src_template_id|srcTemplateId)"\s*:\s*"?(\d+)"?/);
    const keptTplText = keptMatch ? keptMatch[1] : "";
    if (!/^\d+$/.test(keptTplText)) return "";
    if (input.srcTemplateId !== undefined && String(input.srcTemplateId).trim() !== keptTplText) return "";
    return text;
  })();
  const infoBytes = (verbatimInfoText || baseInfoKeptText)
    ? Buffer.from(verbatimInfoText || baseInfoKeptText, "utf8")
    : Buffer.from(`${JSON.stringify(info, null, 2)}\n`, "utf8");
  /* FX-1343：负号等配置图标在「停用 / 无替换」时保留模板值；只有 removedLayers 才删键。 */
  const assetPreserveKeys = configAssetPreserveKeys(design, { templateFonts: planTarget, fallbackColon: controlColonFallback(design, screen, planTarget) });
  const assetDropKeys = configAssetDeleteKeys(design);
  const mergeAssetOptions = { preserveKeys: assetPreserveKeys, dropKeys: assetDropKeys };
  /* FX-1520l：透传前先知道产物里到底有哪些文件 —— 引用了不存在素材的键不许写，
     否则安装性自检会整单拒绝。 */
  const layoutNames = new Set();
  for (const zip of [input.baseZipBytes, input.zipBytes]) {
    if (!zip) continue;
    try { for (const e of readZipEntries(Buffer.from(zip))) layoutNames.add(String(e.name)); } catch { /* 解不开时主链更早失败 */ }
  }
  const relOf = (value) => String(value || "").replace(/\\/g, "/").replace(/^\.?\//, "").replace(/\/+$/, "");
  /* FX-2627：编辑态 config 的逐字节对齐 CorosLink —— Link 改配置是「在源 config 文本上
     只替换被改动的键行」，保留注释/空行/顺序/CRLF。我们生成稿的键集合若与源 config 完全一致，
     就把发生变化的键值按行贴回源字节（其余字节原样），仅键集合变化（加键/删键）才用生成稿全文。 */
  const rebaseConfigOntoSourceBytes = (rawBytes, finalText) => {
    if (!rawBytes || !rawBytes.length) return null;
    const rawText = Buffer.from(rawBytes).toString("latin1");
    const parseLines = (text) => {
      const map = new Map();
      for (const line of String(text || "").split(/\r?\n/)) {
        const m = /^\s*\[([^\]]+)\]\s*=(.*)$/.exec(line);
        if (!m) continue;
        const key = m[1].trim();
        if (!map.has(key)) map.set(key, m[2].trim());
      }
      return map;
    };
    const base = parseLines(rawText);
    const fin = parseLines(finalText);
    if (!base.size || base.size !== fin.size) return null;
    for (const key of base.keys()) if (!fin.has(key)) return null;
    const changes = new Map();
    for (const [key, value] of fin) if (base.get(key) !== value) changes.set(key, value);
    if (!changes.size) return Buffer.from(rawBytes);
    const newline = rawText.includes("\r\n") ? "\r\n" : "\n";
    let bad = false;
    const lines = rawText.split(/\r?\n/).map((line) => {
      const m = /^(\s*)\[([^\]]+)\]\s*=/.exec(line);
      if (!m) return line;
      const key = m[2].trim();
      if (!changes.has(key)) return line;
      const value = changes.get(key);
      if (/[^\x00-\x7f]/.test(value)) { bad = true; return line; }
      return `${m[1]}[${m[2]}]=${value}`;
    });
    return bad ? null : Buffer.from(lines.join(newline), "latin1");
  };
  const hasAsset = (value) => {
    const p = relOf(value);
    if (!p) return false;
    return layoutNames.has(`${layout}/${p}`) || layoutNames.has(`watchface_800x800/${p}`) || layoutNames.has(p);
  };
  const hasAssetDir = (value) => {
    const p = relOf(value);
    if (!p) return false;
    const prefixes = [`${layout}/${p}/`, `watchface_800x800/${p}/`, `${p}/`];
    for (const n of layoutNames) if (prefixes.some((x) => n.startsWith(x))) return true;
    return false;
  };
  const sourceConfig = design?.importMeta?.sourceConfig || null;
  const mergeOpts = { screen, warnings, hasAsset, hasAssetDir };
  /* FX-2627：源 config 的 watchface_thmb_icon 指向的素材仍在源包里时，编辑态保留源键值
     （CorosLink 改一个颜色不会改缩略图引用）；悬空引用仍按生成值 thmb.png 修复。 */
  const keepSourceThmbTemplate = (() => {
    if (!input.baseZipBytes) return false;
    const srcText = readBaseConfigText(input.baseZipBytes, layout);
    const hit = /^[ \t]*\[watchface_thmb_icon\][ \t]*=[ \t]*([^\r\n]*)/m.exec(srcText);
    const value = hit ? hit[1].trim() : "";
    if (!value) return false;
    const rel = value.replace(/\\/g, "/").replace(/^\.?\//, "");
    return baseNameSet.has(`${layout}/${rel}`) || baseNameSet.has(`${layout}/studio/${rel}`);
  })();
  const cfgTargetText = verbatimTarget || sanitizeDanglingFontRefs(restoreSourceIconKeys(restoreSourceColorKeys(mergeUnmodeledSourceKeys(
    mergeTemplateConfig(readBaseConfigText(input.baseZipBytes, layout), cfgTarget.text, {
      ...mergeAssetOptions,
      keepTemplateKeys: keepSourceThmbTemplate ? ["watchface_thmb_icon"] : [],
      keepBlankTemplateElements: Boolean(input.baseZipBytes && design?.importMeta?.sourceConfig && Number(design.importMeta.sourceConfig.screen) === screen),
    }),
    sourceConfig, { ...mergeOpts, screen, dropKeys: assetDropKeys },
  ), sourceConfig?.text || ""), sourceConfig?.text || "", { layoutName: layout, baseNames: baseNameSet, fonts: parsed.fonts }), { layoutName: layout, baseNames: baseNameSet, fonts: parsed.fonts });
  const cfg800Text = verbatimTarget800 || mergeUnmodeledSourceKeys(
    mergeTemplateConfig(readBaseConfigText(input.baseZipBytes, "watchface_800x800"), cfg800.text, mergeAssetOptions),
    sourceConfig, { ...mergeOpts, screen: 800, dropKeys: assetDropKeys },
  );
  const cfgAodTargetText = verbatimAodTarget || (cfgAodTarget
    ? sanitizeDanglingFontRefs(preserveAodSourceKeySet(
      mergeUnmodeledSourceKeys(
        mergeTemplateConfig(readBaseConfigText(input.baseZipBytes, layout, "AODconfig.txt"), cfgAodTarget.text, {
          ...mergeAssetOptions,
          keepBlankTemplateElements: Boolean(input.baseZipBytes && design?.importMeta?.sourceConfig && Number(design.importMeta.sourceConfig.screen) === screen),
        }),
        sourceConfig, { ...mergeOpts, screen, aod: true, dropKeys: assetDropKeys },
      ),
      readBaseConfigText(input.baseZipBytes, layout, "AODconfig.txt"),
      /* FX-1724：导入稿的 `modeOverrides.aod` 代表「源包本来就有一套息屏」，
         不代表用户改过键集。只有**息屏独有元素**（id 不在亮屏里）才算新增，才允许补键。 */
      {
        allowExtra: (() => {
          const brightIds = new Set((design?.components || []).map((c) => String(c?.id || "")));
          const aodList = Array.isArray(design?.modeOverrides?.aod?.components) ? design.modeOverrides.aod.components : [];
          return aodList.some((c) => c && c.id && !brightIds.has(String(c.id)));
        })(),
        /* FX-1760：只补回「导入时就没建模」的键；建模过的基本都跟着设计稿走。 */
        keepKeys: Array.isArray(sourceConfig?.unmodeled) ? sourceConfig.unmodeled : null,
        warnings,
      },
    ), { layoutName: layout, baseNames: baseNameSet, fonts: parsed.fonts })
    : "");
  /* 2026-12-15（对账）：800 的 AODconfig 与网页同一口径 —— 只保留设计的 AOD 覆盖 +
     底稿模板键，不把源包 `sourceConfig.aodText` 里未建模的键（watchface_point_layer /
     watchface_time_format / watchface_thmb_icon / time_center_polygon_*）再灌回来。
     目标屏 AOD 仍保留 mergeUnmodeledSourceKeys（网页那边也按源布局取 AOD 键）。 */
  const cfgAod800Text = verbatimAod800 || (cfgAod800 ? cfgAod800.text : "");
  /* FX-1364：清空空键（只在用户勾选时；默认一个字节不变）。 */
  const applyEmptyKeyPolicy = (text) => (clearEmptyKeys ? stripEmptyConfigKeys(text) : text);
  const cfgFinalTargetText = applyEmptyKeyPolicy(cfgTargetText);
  const cfgFinal800Text = applyEmptyKeyPolicy(cfg800Text);
  const cfgFinalAodTargetText = applyEmptyKeyPolicy(cfgAodTargetText);
  /* 2026-12-15（对账）：800 的 AOD 固定多出两行空指针中心图标；网页端不写空值。
     只在**值为空**时移除（真用了指针中心图时不碰）。 */
  const cfgFinalAod800Text = applyEmptyKeyPolicy(cfgAod800Text)
    .replace(/^\[time_center_polygon_icon[12]\]=\s*\r?\n/gm, "");
  const cfgTargetBytes = (() => {
    /* FX-2627：原件直出且未清空空键时，config/AODconfig 用源包**原始字节**——
       有些真实归档的注释是 GBK，读成 UTF-8 再编码会替换成 U+FFFD（字节变长），
       store ZIP / faceId 就与源包不一致；键值本身虽相同，逐字节对账必须保留原字节。
       编辑态（非直出）若键集合与源 config 一致，也把改动的键值贴回源字节（其余原样），
       与 CorosLink「源 config + 仅替换改动键行」逐字节同口径。 */
    const raw = input.baseZipBytes ? baseEntryRaw(`${layout}/config.txt`) : null;
    if (verbatim && !clearEmptyKeys && raw && raw.toString("utf8") === cfgFinalTargetText) return raw;
    if (!verbatim && raw) {
      const rebased = rebaseConfigOntoSourceBytes(raw, cfgFinalTargetText);
      if (rebased) return rebased;
    }
    return Buffer.from(cfgFinalTargetText, "utf8");
  })();
  const cfgAodTargetBytes = (() => {
    if (!cfgAodTarget) return Buffer.alloc(0);
    const raw = input.baseZipBytes ? baseEntryRaw(`${layout}/AODconfig.txt`) : null;
    if (verbatim && !clearEmptyKeys && raw && raw.toString("utf8") === cfgFinalAodTargetText) return raw;
    if (!verbatim && raw) {
      const rebased = rebaseConfigOntoSourceBytes(raw, cfgFinalAodTargetText);
      if (rebased) return rebased;
    }
    return Buffer.from(cfgFinalAodTargetText, "utf8");
  })();
  const cfg800Bytes = Buffer.from(cfgFinal800Text, "utf8");
  /* 条目顺序固定，绝不依赖对象/文件系统顺序。
     FX-1167c：先铺源模板素材（01/02/03、周/月、图标…），再覆盖新设计的
     config/background/thmb/customize —— 否则 config 指向 01/02/03 但包里没有，
     手表上就是黑屏/缺字。
     FX-1169：自定义字库按 `<layout>/studio/<fontId>/…` 铺进去，AOD 配置/背景随布局。 */
  const byName = new Map();
  for (const e of baseAssetEntries(input.baseZipBytes, layout, { keepLayoutCustomize: verbatim })) byName.set(e.name, e);
  /* 17B：源包里两个布局目录之外的未建模资源（根 AODconfig.txt、custom/*、recovered/* 等）
     属于未修改透传资源，C-LINK 模板导出会原样带走 —— 这里补回，避免「原始资源被删除」。 */
  if (input.baseZipBytes && design?.importMeta?.sourceConfig) {
    try {
      for (const e of readZipEntries(Buffer.from(input.baseZipBytes))) {
        const name = String(e.name || "");
        if (!name || name.endsWith("/") || byName.has(name)) continue;
        if (name.startsWith(`${layout}/`) || name.startsWith("watchface_800x800/")) continue;
        if (name === "info.json" || name === "watchface_customize.png" || name === "manifest.json") continue;
        byName.set(name, { name, data: Buffer.from(e.data) });
      }
    } catch { /* 主链已校验 */ }
  }
  /* FX-1835：config/AODconfig 都不再引用 `AODfg.png` / `Fg.png` 时，底稿里那两张图不进包 ——
     既省体积（高驰 10MB 上限），也避免"包里躺着一张谁都没设置的骷髅图"。 */
  {
    const allText = `${cfgFinalTargetText}\n${cfgFinal800Text}\n${cfgFinalAodTargetText}\n${cfgFinalAod800Text}`;
    for (const key of [...byName.keys()]) {
      if (/\/AODfg\.png$/i.test(key) && !allText.includes("AODfg.png")) byName.delete(key);
      if (/\/Fg\.png$/i.test(key) && !allText.includes("Fg.png")) byName.delete(key);
      /* FX-1840：没有指针时钟时，底稿的 `hands/*.png` 也不进包（省体积、也避免"包里有指针图但没引用"）。 */
      if (/\/hands\//.test(key) && !allText.includes("hands/")) byName.delete(key);
    }
    /* FX-1836（真包实测）：底稿模板的 `studio/` 下有 **467 个目录 / 4000+ 个 PNG**，
       全量照搬会让 ZIP 光「条目头」就多出 700KB（4157 条目 ⇒ 10.4MB，超过高驰 createLink 的上限）。
       这里只保留**四份 config 真正引用到**的 studio 目录；没被任何 config 引用的整目录丢掉。
       判定按目录名包含在 config 文本里（`_font=studio\xxx` / `..._icon=studio\xxx` 都算）。 */
    for (const key of [...byName.keys()]) {
      const m = /\/studio\/([^/]+)\//.exec(key);
      if (!m) continue;
      if (!allText.includes(m[1]) && !baseNameSet.has(key)) byName.delete(key);
    }
  }
  /* FX-1288：设计包里的 `hands/*.png`（指针手部）复制进两个布局目录 ——
     config 写的是相对路径 `hands/<id>-hour.png`，所以每个分辨率目录下都要有。
     FX-1520l：未建模键引用的图标/目录文件（`input.extraFileNames` 点名）同样复制。 */
  try {
    const autoExtras = parsed.extraEntries instanceof Map ? [...parsed.extraEntries.keys()] : [];
    const extraNames = new Set([
      ...(Array.isArray(input.extraFileNames) ? input.extraFileNames.map(String) : []),
      ...autoExtras,
    ]);
    /* FX-1721：原件直出时，源包素材已经在底包里按原路径带过来了（config 也原样引用）；
       再按 extraFileNames 复制一遍只会多出「config 未引用」的素材。 */
    if (verbatim) throw new Error("verbatim-skip-extras");
    /* FX-1520n：**未建模键引用的素材**（`sourceFileNames`）要跟几何一起换算 ——
       目标分辨率与源机型不同时按 same k 重采样，否则「位置放大了、图标还是源像素」。
       手部/状态图标是浏览器按目标分辨率烘好的，不在这里再缩。 */
    const passthroughNames = new Set([
      ...(Array.isArray(input.sourceFileNames) ? input.sourceFileNames.map(String) : []),
      ...autoExtras.filter((name) => !name.startsWith("icons/")),
    ]);
    const sourceScreen = Number(design?.importMeta?.sourceConfig?.screen) || 0;
    const artScale = sourceScreen > 0 && sourceScreen !== screen ? screen / sourceScreen : 0;
    /* FX-1731 收口：**我们生成的配置图标**只放到最终 config 真的引用了它的布局里。
       导入包会把上一轮生成的 `studio/config-control_colon_icon-*` 也列成 extra；
       390 的 config 引用的是源包 recovered\\group-*，再把它复制到 390 就是「多出来的素材」。
       源包透传素材（weather/、hands/ 等）不受这条影响，仍按 extraFileNames 复制两份。 */
    const normCfg = (text) => String(text || "").replace(/\\/g, "/");
    const targetRefText = normCfg(`${cfgFinalTargetText}\n${cfgFinalAodTargetText}`);
    const ref800Text = normCfg(`${cfgFinal800Text}\n${cfgFinalAod800Text}`);
    const referencedIn = (text, rel) => {
      if (!rel) return false;
      if (text.includes(rel)) return true;
      const slash = rel.lastIndexOf("/");
      return slash > 0 && text.includes(rel.slice(0, slash));
    };
    for (const e of readZipEntries(Buffer.from(input.zipBytes))) {
      const name = String(e?.name || "");
      const isHand = /^hands\/[A-Za-z0-9._-]{1,80}\.png$/i.test(name);
      if (!isHand && !extraNames.has(name)) continue;
      /* 只有**我们生成的配置图标**才按 config 引用筛选；
         源包透传素材（weather/、hands/ 等）仍按 extraFileNames 原样复制到两个布局，
         与 FX-1520n 的跨分辨率重采样口径一致。 */
      const generatedConfig = /^studio\/config-/i.test(name);
      const inTarget = !generatedConfig || referencedIn(targetRefText, name);
      const in800 = !generatedConfig || referencedIn(ref800Text, name);
      if (!inTarget && !in800) continue;
      let data = Buffer.from(e.data);
      if (artScale > 0 && passthroughNames.has(name)) {
        try {
          const scaled = scalePngBy(data, artScale);
          if (scaled) data = scaled;
        } catch { /* 单张缩放失败就按原图落盘（几何已缩放，只是像素偏大/偏小） */ }
      }
      /* 跨屏时 800 布局也要按 800/源屏缩放；同屏保持原数据（历史行为不变）。 */
      let data800 = data;
      if (artScale > 0 && passthroughNames.has(name)) {
        try {
          const scaled800 = scalePngBy(Buffer.from(e.data), 800 / sourceScreen);
          if (scaled800) data800 = scaled800;
        } catch { /* 单张缩放失败就按原图落盘 */ }
      }
      if (inTarget) byName.set(`${layout}/${name}`, { name: `${layout}/${name}`, data });
      if (in800) byName.set(`watchface_800x800/${name}`, { name: `watchface_800x800/${name}`, data: data800 });
    }
    /* R2：跨分辨率（240→390）源包布局里被源 config 引用的真实素材 ——
       源冒号 colon_icon / control_colon_icon / sunriseset_colon_icon、星期/月份语言字库目录、
       状态图标等 —— 按目标比例重采样并写进目标布局 + 800 布局，config 保留源相对路径。
       这些目录在旧链里只按同屏复制，跨屏会悬空/被模板/自绘圆点覆盖。 */
    const sourceScreenDir = sourceScreen > 0 ? `watchface_${sourceScreen}x${sourceScreen}` : "";
    if (sourceScreenDir && sourceScreenDir !== layout && input.baseZipBytes) {
      const sourceEntries = readZipEntries(Buffer.from(input.baseZipBytes))
        .filter((entry) => !entry.name.endsWith("/") && String(entry.name).startsWith(`${sourceScreenDir}/`));
      const sourceNameSet = new Set(sourceEntries.map((entry) => String(entry.name)));
      const wantedRels = new Set();
      const addWanted = (rawValue) => {
        const raw = String(rawValue || "").trim();
        if (!raw || raw.startsWith("0x") || raw.startsWith("{") || /^[#\d.\-]+$/.test(raw)) return;
        const rel = raw.replace(/\\/g, "/").replace(/^\.?\//, "").replace(/^\/+/, "");
        if (!rel || rel.includes("..")) return;
        if (sourceNameSet.has(`${sourceScreenDir}/${rel}`)
          || sourceEntries.some((entry) => String(entry.name).startsWith(`${sourceScreenDir}/${rel}/`))) {
          wantedRels.add(rel);
        }
      };
      const srcMeta = design?.importMeta?.sourceConfig || {};
      for (const text of [srcMeta.text, srcMeta.aodText]) {
        for (const line of String(text || "").split(/\r?\n/)) {
          const match = line.match(/^\s*\[([^\]]+)\]\s*=\s*(.*)$/);
          if (match) addWanted(match[2]);
        }
      }
      if (wantedRels.size) {
        const targetFactor = screen / sourceScreen;
        const previewFactor = 800 / sourceScreen;
        const reserved = new Set(["config.txt", "AODconfig.txt", "thmb.png", "background.png", "AODbg.png", "Fg.png", "watchface_customize.png"]);
        const matchesWanted = (rel) => [...wantedRels].some((wanted) => rel === wanted || rel.startsWith(`${wanted}/`));
        for (const entry of sourceEntries) {
          const rel = String(entry.name).slice(sourceScreenDir.length + 1);
          if (reserved.has(rel) || !/\.png$/i.test(rel) || !matchesWanted(rel)) continue;
          const sourceData = Buffer.from(entry.data);
          let targetData = sourceData;
          let previewData = sourceData;
          try {
            const scaledTarget = scalePngBy(sourceData, targetFactor);
            if (scaledTarget) targetData = scaledTarget;
          } catch { /* 缩放失败按原图 */ }
          try {
            const scaledPreview = scalePngBy(sourceData, previewFactor);
            if (scaledPreview) previewData = scaledPreview;
          } catch { /* 缩放失败按原图 */ }
          if (!byName.has(`${layout}/${rel}`)) {
            byName.set(`${layout}/${rel}`, { name: `${layout}/${rel}`, data: targetData });
          }
          if (!byName.has(`watchface_800x800/${rel}`)) {
            byName.set(`watchface_800x800/${rel}`, { name: `watchface_800x800/${rel}`, data: previewData });
          }
        }
      }
    }
  } catch { /* 解不开设计包时主链会更早失败，这里不重复报 */ }
  /* FX-2626 / FX-2627：直出稿与「有源模板底包的编辑稿」不生成源包没有、也没被 config 引用的
     目标布局素材（thmb.png / AODbg.png）—— 否则 store ZIP 条目集合与 CorosLink 不同，faceId/BIN 跟着变。 */
  const includeTargetThmb = Boolean(verbatimThmb)
    || baseNameSet.has(`${layout}/thmb.png`)
    || /thmb\.png/i.test(`${cfgFinalTargetText}\n${cfgFinalAodTargetText}`);
  const includeTargetAodBg = Boolean(verbatimAodBg)
    || /AODbg\.png/i.test(`${cfgFinalTargetText}\n${cfgFinalAodTargetText}`);
  /* FX-2668：Link 口径的息屏背景引用识别（`studio\aod_background\00.png`）。
     生成/用户改过的息屏背景放到 `<layout>/studio/aod_background/00.png`；
     未改过的源模板引用原样保留，不覆盖源包文件。 */
  const configRefValue = (text, key) => {
    const hit = new RegExp(`^[ \\t]*\\[${String(key).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\][ \\t]*=[ \\t]*([^\\r\\n]*)`, "m").exec(String(text || ""));
    return hit ? hit[1].trim() : "";
  };
  const usesLinkAodBgRef = (value) => normalizeAodBgRef(value).toLowerCase() === AOD_BACKGROUND_LINK_PATH.toLowerCase();
  const aodTargetUsesLinkBg = Boolean(cfgAodTarget) && usesLinkAodBgRef(configRefValue(cfgFinalAodTargetText, "background_icon"));
  const aod800UsesLinkBg = Boolean(cfgAod800) && usesLinkAodBgRef(configRefValue(cfgFinalAod800Text, "background_icon"));
  const aodBgMeta = design?.modeOverrides?.aod?.background;
  const aodBgUserData = Boolean(aodBgMeta && typeof aodBgMeta === "object" && aodBgMeta.dataUri);
  const aodLinkTargetData = (() => {
    if (!aodTargetUsesLinkBg) return null;
    const preservedFromSource = usesLinkAodBgRef(aodBgPreservedTarget) && !overrideAodBg && !aodBgUserData
      && baseNameSet.has(`${layout}/${AOD_BACKGROUND_LINK_PATH}`);
    if (preservedFromSource) return null;
    return (overrideAodBg || hasOwnAodBg) && aodBackgroundTarget ? aodBackgroundTarget : solidPng(screen, "#000000");
  })();
  const aodLink800Data = (() => {
    if (!aod800UsesLinkBg) return null;
    const preservedFromSource = usesLinkAodBgRef(aodBgPreserved800) && !overrideAodBg800 && !aodBgUserData
      && baseNameSet.has(`watchface_800x800/${AOD_BACKGROUND_LINK_PATH}`);
    if (preservedFromSource) return null;
    return (overrideAodBg800 || hasOwnAodBg) && aodBackground800 ? aodBackground800 : solidPng(800, "#000000");
  })();
  const baseLayoutCustomizeRaw = baseEntryBytes(layout, "watchface_customize.png");
  const layoutCustomizeTarget = (() => {
    if (!baseLayoutCustomizeRaw) return null;
    const dim = baseDims.get(`${layout}/watchface_customize.png`);
    if (dim?.w && dim?.h) {
      try { return resizePngBytes(cover, dim.w, dim.h); } catch { /* 缩放失败保留源字节 */ }
    }
    return baseLayoutCustomizeRaw;
  })();
  const fixed = [
    { name: "info.json", data: infoBytes },
    { name: "watchface_customize.png", data: coverRoot || cover },
    ...(!verbatim && layoutCustomizeTarget ? [{ name: `${layout}/watchface_customize.png`, data: layoutCustomizeTarget }] : []),
    { name: `${layout}/config.txt`, data: cfgTargetBytes },
    { name: `${layout}/background.png`, data: backgroundTarget },
    ...(includeTargetThmb ? [{ name: `${layout}/thmb.png`, data: thumbTarget }] : []),
    ...(cfgAodTarget ? [
      { name: `${layout}/AODconfig.txt`, data: cfgAodTargetBytes },
      /* FX-2668：Link 的息屏壁纸引用——`<layout>/studio/aod_background/00.png`。 */
      ...(aodLinkTargetData ? [{ name: `${layout}/${AOD_BACKGROUND_LINK_PATH}`, data: aodLinkTargetData }] : []),
      /* FX-1199：AOD 专属背景原样用；没有专属背景才压暗亮屏背景（0.55）。 */
      /* FX-1227：没有 AOD 专属背景时，AODbg 必须是**纯黑**（与预览一致）；
         以前压暗亮屏背景，表上会出现“变暗的亮屏”，正是站长否掉的观感。
         FX-2668：仅源模板未编辑且仍引用 AODbg.png 时保留这一条；生成稿走 Link 的 studio 路径。 */
      ...(includeTargetAodBg ? [{ name: `${layout}/AODbg.png`, data: (overrideAodBg || hasOwnAodBg) && aodBackgroundTarget ? aodBackgroundTarget : solidPng(screen, "#000000") }] : []),
      /* FX-1370：息屏前景层（有才随包，不造空白图）。 */
      ...(foregroundTarget ? [{ name: `${layout}/Fg.png`, data: foregroundTarget }] : []),
    ...(aodForegroundTarget ? [{ name: `${layout}/AODfg.png`, data: aodForegroundTarget }] : []),
    ] : []),
    { name: "watchface_800x800/config.txt", data: cfg800Bytes },
    { name: "watchface_800x800/background.png", data: background800 },
    { name: "watchface_800x800/thmb.png", data: thumb800 },
    { name: "watchface_800x800/watchface_customize.png", data: cover },
    ...(cfgAod800 ? [
      { name: "watchface_800x800/AODconfig.txt", data: Buffer.from(cfgFinalAod800Text, "utf8") },
      ...(aodLink800Data ? [{ name: `watchface_800x800/${AOD_BACKGROUND_LINK_PATH}`, data: aodLink800Data }] : []),
      ...(!aod800UsesLinkBg ? [{ name: "watchface_800x800/AODbg.png", data: (overrideAodBg800 || hasOwnAodBg) && aodBackground800 ? aodBackground800 : solidPng(800, "#000000") }] : []),
      ...(foreground800 ? [{ name: "watchface_800x800/Fg.png", data: foreground800 }] : []),
    ...(aodForeground800 ? [{ name: "watchface_800x800/AODfg.png", data: aodForeground800 }] : []),
    ] : []),
  ];
  for (const e of fixed) byName.set(e.name, e);

  /* FX-1343：配置图标替换 PNG 随包（目标布局 + 800 布局各按自己的分辨率缩放）。 */
  for (const [assetLayout, assetScreen, assetPlan] of [[layout, screen, planTarget], ["watchface_800x800", 800, plan800]]) {
    const assetCfgText = assetLayout === layout
      ? `${cfgFinalTargetText}\n${cfgFinalAodTargetText}`
      : `${cfgFinal800Text}\n${cfgFinalAod800Text}`;
    const assetEntries = configAssetEntriesForLayout(design, assetLayout, assetScreen, assetPlan, configAssetsNative, assetCfgText);
    if (!assetEntries.ok) return assetEntries;
    for (const e of assetEntries.entries) byName.set(e.name, e);
  }

  /* FX-1496：动画帧随包（与配置图标同一条通道：目标布局 + 800 布局各按自己分辨率缩放）。 */
  for (const [animLayout, animScreen] of [[layout, screen], ["watchface_800x800", 800]]) {
    const animEntries = animationEntriesForLayout(design, animLayout, animScreen);
    if (!animEntries.ok) return animEntries;
    for (const e of animEntries.entries) byName.set(e.name, e);
  }

  /* FX-1351：太阳页图标 PNG 随包（与配置图标同一条通道，只是路径在 studio/sunpage-<role>/）。 */
  for (const [assetLayout, assetScreen] of [[layout, screen], ["watchface_800x800", 800]]) {
    const sunEntries = sunPageEntriesForLayout(design, assetLayout, assetScreen);
    if (!sunEntries.ok) return sunEntries;
    for (const e of sunEntries.entries) byName.set(e.name, e);
  }

  /* FX-1353：图表「不可见读数」用的 1×1 透明图标 + 10 帧空白数字字库（两种布局各一份）。
     FX-2016：原件直出时源包自己已经带齐图表素材（config 也原样引用），
     再生成一份就成了「config 未引用」的多余素材 —— 直出路径跳过。 */
  if (!verbatim && (design?.components || []).some((item) => item && String(item?.binding?.metric || "") === "chart_page")) {
    const blank = encodePngRgba(Buffer.alloc(4), 1, 1);
    for (const targetLayout of [layout, "watchface_800x800"]) {
      const iconName = `${targetLayout}/studio/${CHART_BLANK_ICON_FOLDER}/00.png`;
      byName.set(iconName, { name: iconName, data: blank });
      for (let index = 0; index < CHART_BLANK_DIGITS_FRAMES; index += 1) {
        const name = `${targetLayout}/studio/${CHART_BLANK_DIGITS_FOLDER}/${String(index).padStart(2, "0")}.png`;
        byName.set(name, { name, data: blank });
      }
    }
  }

  /* 不生成 AOD 时（MIP / 静态包）：只有**源包本来就没有 AOD**（或用户明确清除）才清理；
     17B：源包自带 AODconfig/AODbg 属于未修改资源，按 C-LINK passthrough 保留，不得顺手删。
     「缺少编辑器字段」不等于「用户清除」。 */
  if (!cfgAodTarget) {
    for (const name of [...byName.keys()]) {
      if (!/^watchface_\d+x\d+\/AOD(config\.txt|bg\.png|fg\.png)$/i.test(name)) continue;
      if (!explicitAodClear && design?.importMeta?.sourceConfig && baseNameSet.has(name)) continue;
      byName.delete(name);
    }
  }

  /* 字库帧：目标分辨率与 800 预览各一份（同一字库，按各自比例缩放）。
     FX-1721：原件直出的目标布局不写我们的副本（config 引用的是源包自己的目录）。 */
  const fontFailures = [];
  for (const [fontLayout, fontScreen] of [[layout, screen], ["watchface_800x800", 800]]) {
    const usedForLayout = verbatim && fontLayout === layout
      ? new Set()
      : (fontLayout === layout ? usedFontsTarget : usedFonts800);
    const entries = fontEntriesForLayout(parsed.fonts, usedForLayout, fontLayout, fontScreen, fontsNativeScreen);
    if (!Array.isArray(entries)) { fontFailures.push(entries); continue; }
    for (const e of entries) byName.set(e.name, e);
  }
  if (fontFailures.length) return fontFailures[0];
  /* FX-1171：内置兜底字库（点阵数字/星期/月份/电量）始终进包。
     源模板没有 01/02/03、或用户从空白新建时，config 仍能指向真实存在的帧。
     FX-2626：直出稿只补 config 真的引用的兜底字库（源包没有引用时不许多塞 studio/df_*）。 */
  for (const [fontLayout, fontScreen] of [[layout, screen], ["watchface_800x800", 800]]) {
    const cfgForFontLayout = fontLayout === layout
      ? `${cfgFinalTargetText}\n${cfgFinalAodTargetText}`
      : `${cfgFinal800Text}\n${cfgFinalAod800Text}`;
    for (const entry of defaultFontEntries(fontLayout, fontScreen)) {
      if (input.baseZipBytes && (verbatim || (design?.importMeta?.sourceConfig && Number(design.importMeta.sourceConfig.screen) === screen && !verbatim))) {
        /* 底稿已有的字节由 baseAssetEntries 原样带入，不覆盖成生成器版本 */
        if (baseNameSet.has(entry.name)) continue;
        const m = /\/studio\/([^/]+)\//.exec(entry.name);
        const dir = m?.[1] || "";
        const code = dir.replace(/^df_/, "");
        /* 17B：导入稿/直出稿里 `_font=01/02/03` 是固件内置字模号，不是对 studio/df_* 的引用，
           绝不因此凭空生成 studio/df_*（用户没要求过这些字模）。只有 config 真的写了
           `studio\df_xx` 才补对应帧；空白新建（无源包）仍保留旧的兜底口径。 */
        const importedSource = Boolean(design?.importMeta?.sourceConfig);
        const referenced = Boolean(dir) && (
          cfgForFontLayout.includes(`studio\\${dir}`)
          || cfgForFontLayout.includes(`studio/${dir}`)
          || (!importedSource && new RegExp(`_font\\]\\s*=\\s*${code}\\s*(?:\\r?\\n|$)`).test(cfgForFontLayout))
        );
        if (dir && !referenced) continue;
      }
      byName.set(entry.name, entry);
    }
  }
  /* FX-2622：状态图标（蓝牙 / 勿扰）在设计稿里是组件、在 config 里是 icons/c_stateIcon_*.png。
     老设计包把源帧留在根目录 recovered/ 下、没有预生成 icons/ 文件；这里按组件帧补生成，
     保证 config 指向的文件真的在包里（config 路径已统一成反斜杠）。 */
  {
    const iconComponents = [
      ...(Array.isArray(design?.components) ? design.components : []),
      ...(Array.isArray(design?.modeOverrides?.aod?.components) ? design.modeOverrides.aod.components : []),
    ];
    const cfgTexts = {
      [layout]: `${cfgFinalTargetText}\n${cfgFinalAodTargetText}`,
      watchface_800x800: `${cfgFinal800Text}\n${cfgFinalAod800Text}`,
    };
    const sourceScreen0 = Number(design?.importMeta?.sourceConfig?.screen) || CURRENT_SOURCE_SCREEN || 0;
    for (const component of iconComponents) {
      if (!component || component.type !== "stateIcon" || component.visible === false) continue;
      const plan = stateIconPlan(component);
      /* V2-11：模式位（airplane/sleep）与 on/off 同一套包内 PNG 落盘规则。 */
      for (const frame of [plan.on, plan.off, plan.mode]) {
        if (!frame || !frame.file) continue;
        const rel = String(frame.file).replace(/\\/g, "/").replace(/^\/+/, "");
        if (!/^icons\/[A-Za-z0-9._-]+\.png$/i.test(rel)) continue;
        const assetId = String(frame.assetId || "").replace(/\\/g, "/").replace(/^\/+/, "");
        const relAsset = assetId.replace(/^watchface_\d+x\d+\//i, "");
        let raw = (parsed.extraEntries instanceof Map ? parsed.extraEntries.get(relAsset) : null)
          || (parsed.extraEntries instanceof Map ? parsed.extraEntries.get(rel) : null)
          || null;
        if (!raw && assetId) {
          const m = /(?:^|\/)assets\/images\/([A-Za-z0-9_-]{1,64})\.(?:png|jpe?g|webp|gif)$/i.exec(assetId);
          const asset = m ? parsed.assets.get(m[1]) : null;
          if (asset?.bytes?.length) raw = Buffer.from(asset.bytes);
        }
        if (!raw?.length) continue;
        for (const [iconLayout, iconScreen] of [[layout, screen], ["watchface_800x800", 800]]) {
          const fullName = `${iconLayout}/${rel}`;
          if (byName.has(fullName)) continue;
          if (!String(cfgTexts[iconLayout] || "").replace(/\\/g, "/").includes(rel)) continue;
          const frameScreen = Number(frame.screen) || sourceScreen0 || iconScreen;
          const ratio = frameScreen > 0 ? iconScreen / frameScreen : 1;
          let data = Buffer.from(raw);
          if (Math.abs(ratio - 1) > 1e-6 && Number(frame.width) > 0 && Number(frame.height) > 0) {
            try {
              data = scalePngTo(data, Math.max(1, Math.round(Number(frame.width) * ratio)), Math.max(1, Math.round(Number(frame.height) * ratio)));
            } catch { /* 缩放失败按原图落盘，不整单失败 */ }
          }
          byName.set(fullName, { name: fullName, data });
        }
      }
    }
  }
  const outputEntries = [...byName.values()];

  /* FX-1167c：字体指针必须真有对应目录，否则就是黑屏。只在带了源模板底包时检查；
     服务器发布路径会强制带底包，测试里的纯编译可单独决定。 */
  if (input.baseZipBytes) {
    const names = new Set(outputEntries.map((e) => e.name));
    /* 17B：固件内置字模（01/02/03/01A 与 english_week 等语言字库）不要求包内帧；
       只有 config 指向的**外置自定义字模目录**在产物里查无任何 PNG 帧才是真缺失。 */
    const checkFonts = (text, prefix) => findMissingExternalFont(text, prefix, names);
    const miss = checkFonts(cfgFinalTargetText, layout)
      || (cfgAodTarget ? checkFonts(cfgFinalAodTargetText, layout) : "");
    if (miss) {
      return fail("FONT_ASSETS_MISSING", `源模板里缺少字体素材 ${miss}，生成出来会在手表上缺字/黑屏。请换一个带完整字体的源模板，或先在官方 App 用该机型建一个表盘。`, { missing: miss });
    }
  }

  let bytes;
  try { bytes = writeZipDeflate(outputEntries, { level: 9 }); }
  catch (e) { return fail("COMPILE_ZIP_FAILED", `可安装包 ZIP 生成失败：${e?.message || e}`); }
  /* FX-1835（站长 2026-12-03）实测：高驰上传接口硬上限 10MB（10,485,760B 过，多 1B 回 9021）。
     2026-12-25 P0：这项检查只在 enforceCorosUploadLimit=true 的上传入口执行；本地编译/安装/导出
     不受此限制，但仍保留下面真实的元数据与安装性审计。 */
  if (enforceCorosUploadLimit && bytes.length > COROS_UPLOAD_LIMIT_BYTES) {
    const mb = (bytes.length / 1024 / 1024).toFixed(2);
    return fail("PUBLISH_PACKAGE_TOO_LARGE",
      `生成的可安装包 ${mb}MB，超过高驰 10MB 上限：把壁纸 / 封面换小一点（或压缩后再上传），再发一次。`,
      { bytes: bytes.length, limit: COROS_UPLOAD_LIMIT_BYTES });
  }
  let metadata;
  try { metadata = extractMetadata(bytes); }
  catch (e) { return fail("SELF_CHECK_FAILED", `产物没有通过发布元数据校验：${e?.message || e}`); }
  const audit = auditDeviceArchive(bytes, firmwareType);
  if (!audit.ok) {
    return fail("SELF_CHECK_FAILED", `产物没有通过安装性审计：${(audit.problems || []).join("；")}`, { audit });
  }

  const report = {
    format: "coros-watchface-package",
    model,
    modelCode,
    firmwareType,
    resolution: `${screen}x${screen}`,
    layout,
    static: staticMode,
    aod: Boolean(cfgAodTarget || outputEntries.some((e) => e.name === `${layout}/AODconfig.txt`)),
    /* FX-1370：息屏前景层是否随包（有图才 true）。 */
    aodForeground: Boolean(aodForegroundTarget),
    fonts: [...usedFonts].sort().map((id) => ({ id, frames: parsed.fonts.get(id.endsWith("__aod") ? id.slice(0, -"__aod".length) : id)?.size || 0 })),
    sourceTemplateId: srcTemplateId,
    lineageTemplateId: String(lineageTemplateId || srcTemplateId),
    watchfaceVersion: version,
    language,
    name,
    /* FX-1343：负号等配置图标的处理结果（replace / preserve / delete）。 */
    configAssets: configAssetPlan(design, { screen, templateFonts: planTarget }).items.map((item) => ({
      key: item.key,
      action: item.action,
      ...(item.reason ? { reason: item.reason } : {}),
      ...(item.action === "replace" ? { relativePath: item.relativePath, width: item.width, height: item.height } : {}),
      ...(item.positionKey ? { positionKey: item.positionKey, positionValue: item.positionValue || "" } : {}),
    })),
    passthrough: false,
    dirty: {
      state: projection.available
        ? (projection.pristine ? (input.forceRecompile === true ? "forced_recompile" : projection.state) : projection.state)
        : (input.forceRecompile === true ? "forced_or_edited_unmeasured" : "unmeasured"),
      available: projection.available,
      pristine: projection.pristine,
      modelChanged: projection.modelChanged,
      sectionsChanged: projection.sectionsChanged || [],
      assetsChanged: projection.assetsChanged || [],
      assetsRemoved: projection.assetsRemoved || [],
      previewChanged: projection.previewChanged,
      fontsChanged: projection.fontsChanged || [],
    },
    resourceState: {
      config: projection.pristine ? "passthrough" : "rebuilt_or_merged",
      aod: explicitAodClear ? "explicitly_cleared" : (baseNameSet.has(`${layout}/AODconfig.txt`) ? "preserved_from_source" : (cfgAodTarget ? "generated" : "absent")),
      fonts: projection.pristine ? "passthrough" : "modified_or_modeled",
      images: projection.assetsChanged?.length || projection.assetsRemoved?.length ? "explicitly_modified" : "passthrough",
      preview: projection.previewChanged ? "explicitly_modified" : "passthrough",
    },
    entries: outputEntries.map((e) => ({ name: e.name, bytes: e.data.length, crc32: crc32of(e.data) })),
    warnings,
    audit: { ok: audit.ok, warnings: audit.warnings || [], problems: audit.problems || [] },
    sizePolicy: {
      corosUploadLimitEnforced: enforceCorosUploadLimit,
      corosUploadLimitBytes: COROS_UPLOAD_LIMIT_BYTES,
      packageBytes: bytes.length,
      exceedsCorosUploadLimit: bytes.length > COROS_UPLOAD_LIMIT_BYTES,
    },
    metadata: {
      sourceTemplateId: metadata.sourceTemplateId,
      diyVersion: metadata.diyVersion,
      watchfaceVersion: metadata.watchfaceVersion,
      watchFaceTemplateName: metadata.watchFaceTemplateName,
      firmwareType: metadata.firmwareType,
    },
  };
  return {
    ok: true,
    bytes,
    sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
    report,
  };
}


