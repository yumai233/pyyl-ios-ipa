/* ============================================================
   FX-1272 · 模拟器（纯逻辑：速度 / 时间推进 / 场景 / 能力表）
   ------------------------------------------------------------
   上游口径：`watchfaceSimulation.ts`
     · SIMULATION_SPEEDS = [1, 60, 3600, 86400]（每秒推进多少秒）
     · parseSimulationDateTime：ISO，年份 1900–9999，非法就报错
     · advanceSimulationDateTime：加秒并在 1900/9999 边界夹住
     · WATCHFACE_SIMULATION_CAPABILITIES：editorOnly / speeds / dateTime / values /
       valueFormat / weather / chartHistory / chartProgress / limitations

   我们只支持**预览**：不改设计、不发内核命令、不落盘。
   这一份是壳层与测试共用的唯一判定（能力表不另写第二份）。
   ============================================================ */

/** 每秒推进多少秒。1× / 10× / 60× 是倍速；3600 / 86400 是「1 小时/秒」「1 天/秒」。 */
export const SIMULATION_SPEEDS = Object.freeze([1, 10, 60, 3600, 86400]);

export const SPEED_LABELS = Object.freeze({
  1: "1×（实时）",
  10: "10×",
  60: "60×（1 分钟/秒）",
  3600: "1 小时/秒",
  86400: "1 天/秒",
});

/**
 * 场景/预置在**同一个文件**里，但只有两份各司其职的视图（FX-1274）：
 * · `SIMULATION_SCENES`：模拟器/顶栏下拉的三条（日常 / 运动中 / 低电量）；
 * · `SIMULATION_PRESETS`：上游 doc 里有出处的时间/电量预设（旧 `PREVIEW_SCENARIOS` 原样搬来）。
 * 以前这两份散在两个模块、id 还不一样（`lowbatt` vs `lowBattery`）——现在只差“用途”，不差数据来源。
 */
export const SIMULATION_SCENES = Object.freeze([
  {
    id: "daily", label: "日常", ui: true,
    at: "2026-03-14T10:08:00Z", clock: "2026-03-14T10:08:00",
    values: { battery: 62, steps: 8200, heartRate: 72 }, battery: 62, steps: 8200,
    note: "上午、电量中等",
  },
  {
    id: "training", label: "运动中", ui: true,
    at: "2026-03-14T18:30:00Z", clock: "2026-03-14T18:30:00",
    values: { battery: 74, steps: 6400, heartRate: 148 }, battery: 74, steps: 6400,
    note: "傍晚、心率高",
  },
  {
    id: "lowbatt", label: "低电量", ui: true,
    at: "2026-03-14T10:08:00Z", clock: "2026-03-14T10:08:00",
    values: { battery: 5, steps: 8200, heartRate: 72 }, battery: 5, steps: 8200,
    note: "电量 5%",
  },
]);

/** 旧 `PREVIEW_SCENARIOS` 的原文清单（出处：`docs/watch-face-studio.md:616-625`）。 */
export const SIMULATION_PRESETS = Object.freeze([
  { id: "now", label: "当前时间", inV1: true, evidence: "doc:616 Now / Play / Pause" },
  { id: "manual", label: "手改数值", inV1: true, note: "检查器里逐字段填值，不套场景", evidence: "doc:620-622 每个 native 字段可改值" },
  { id: "lowBattery", label: "低电量 5%", clock: "2026-03-14T09:41:00", battery: 5, evidence: "doc:623 low battery 5%" },
  { id: "fullBattery", label: "满电 100%", clock: "2026-03-14T09:41:00", battery: 100, evidence: "doc:623 full battery 100%" },
  { id: "midnight", label: "午夜跨天", clock: "2026-03-14T23:59:58", battery: 42, evidence: "doc:623 midnight rollover" },
  { id: "newYear", label: "跨年", clock: "2026-12-31T23:59:59", battery: 60, evidence: "doc:623 new-year rollover" },
  { id: "leapDay", label: "闰日 2028", clock: "2028-02-29T12:00:00", battery: 60, evidence: "doc:623 leap-day rollover (2028)" },
  { id: "wideNumbers", label: "宽数字", clock: "2026-08-08T08:08:08", battery: 88, steps: 88888, evidence: "doc:623 wide numbers" },
]);

/** 兼容旧名字：数据仍只有这一份（`PREVIEW_SCENARIOS` = 上游预设）。 */
export const PREVIEW_SCENARIOS = SIMULATION_PRESETS;

export const PREVIEW_SURFACES = Object.freeze([
  { id: "raised", label: "抬起（亮屏）" },
  { id: "always-on", label: "常亮（息屏）" },
]);

/**
 * 能力表：**只写我们真的支持的东西**。
 * 与上游最大差别：不模拟天气素材、图表历史、坐标点；这些字段我们预览侧没有接，
 * 所以不列进去（宁可少列，也不写“支持”然后什么都不动）。
 */
export const WATCHFACE_SIMULATION_CAPABILITIES = Object.freeze({
  editorOnly: true,
  speeds: SIMULATION_SPEEDS,
  dateTime: "ISO 日期时间，年份 1900–9999；不带时区按本地时间理解。驱动时钟、AM/PM、星期、月份、日与年份。",
  values: Object.freeze(["battery", "steps", "heartRate", "calories", "weatherTemp", "status"]),
  valueFormat: "battery 是 0–100；steps / heartRate 是整数。没给的字段用设计里的样例值。",
  scenes: Object.freeze(SIMULATION_SCENES.map((scene) => scene.id)),
  surfaces: Object.freeze(PREVIEW_SURFACES.map((surface) => surface.id)),
  limitations: "只做预览模拟，不是固件模拟器：只有设计里已经有对应元素的字段才会显示；时间/日期按设计稿的固件元素绘制；不改设计、不进发布包。",
});

const pad = (value, length = 2) => String(value).padStart(length, "0");

/* FX-1274：时间**统一按 UTC 解释/输出**。
   原因：`DesignSample` 用 `getUTCHours()` 画表盘（既有口径，测试也按 UTC 钉），
   模拟器如果按本地时间显示/提交，Asia/Shanghai 下会出现「输入 18:08、预览 10:08」。
   这里统一成 UTC 之后，输入框、`sim.at`、预览三处是同一串时间。 */
const hasOffset = (value) => /(?:Z|[+-]\d{2}:\d{2})$/.test(String(value || ""));

/* FX-1604（站长 2026-11-25）：「显示当前时间」结果小时慢了 8 小时（分钟却是对的）。
   真因：上面那条 UTC 口径是给 `sim.at`（用户手输的一串墙上时间）用的，
   而「现在」喂进去的是**真 instant** —— `getUTCHours()` 读到的是 UTC 的小时。
   ⇒ 「现在」要换成「UTC 字段 = 本机此刻」的那张 Date：反着平移一个时区偏移。
   模拟时间（`sim.at`）不经过这里，仍是用户打的那个数，不受影响。 */
export function wallClockNow(now = new Date()) {
  const d = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000);
}

export function simulationDateTime(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?$/;

/** 合法返回 Date，非法返回 null（不抛异常，壳层据此保留上一次的值）。 */
export function parseSimulationDateTime(value) {
  if (typeof value !== "string" || !ISO_RE.test(value)) return null;
  const [year, month, day, hour, minute, second = 0] = value.split(/\D/).slice(0, 6).map(Number);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  /* 不带时区偏移 ⇒ 按 **UTC** 解释（与 `simulationDateTime` / DesignSample 的 getUTC* 同口径）。 */
  const date = hasOffset(value) ? new Date(value) : new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (year < 1900 || year > 9999) return null;
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  if (!Number.isFinite(date.getTime())) return null;
  const utcYear = date.getUTCFullYear();
  if (utcYear < 1900 || utcYear > 9999) return null;
  return date;
}

/** 加秒并在 1900/9999 边界夹住（上游同口径）。非法输入原样返回。 */
export function advanceSimulationDateTime(value, seconds) {
  const date = parseSimulationDateTime(value);
  if (!date) return String(value ?? "");
  const delta = Number(seconds);
  if (!Number.isFinite(delta)) return simulationDateTime(date);
  date.setTime(date.getTime() + delta * 1000);
  if (date.getFullYear() > 9999) return "9999-12-31T23:59:59";
  if (date.getFullYear() < 1900) return "1900-01-01T00:00:00";
  return simulationDateTime(date);
}

export function normalizeSimulationSpeed(value) {
  const n = Number(value);
  return SIMULATION_SPEEDS.includes(n) ? n : 1;
}

export function normalizeSurface(value) {
  return value === "always-on" ? "always-on" : "raised";
}

export function sceneById(id) {
  const key = String(id || "");
  return SIMULATION_SCENES.find((scene) => scene.id === key)
    || SIMULATION_PRESETS.find((scene) => scene.id === key)
    || null;
}

/**
 * 场景 → 预览补丁（壳层直接并到 `sim` 上）。
 * 只返回值，不碰设计；场景不存在返回 null。
 */
export function simulationScenePatch(id) {
  const scene = sceneById(id);
  if (!scene) return null;
  const values = scene.values && typeof scene.values === "object" ? scene.values : {};
  const at = scene.at || (scene.clock ? `${scene.clock}Z` : "");
  const battery = Number.isFinite(Number(values.battery)) ? Number(values.battery)
    : (Number.isFinite(Number(scene.battery)) ? Number(scene.battery) : undefined);
  const steps = Number.isFinite(Number(values.steps)) ? Number(values.steps)
    : (Number.isFinite(Number(scene.steps)) ? Number(scene.steps) : undefined);
  const heartRate = Number.isFinite(Number(values.heartRate)) ? Number(values.heartRate)
    : (Number.isFinite(Number(scene.heartRate)) ? Number(scene.heartRate) : undefined);
  return {
    scene: scene.id,
    ...(at ? { at } : {}),
    ...(battery !== undefined ? { battery } : {}),
    ...(steps !== undefined ? { steps } : {}),
    ...(heartRate !== undefined ? { heartRate } : {}),
    playing: false,
  };
}

/** 播放状态下每次时钟 tick 推进的秒数（0 = 不推进）。 */
export function simulationStepSeconds(playing, speed) {
  return playing === true ? normalizeSimulationSpeed(speed) : 0;
}

/* ------------------------------------------------------------------
   FX-1272：编译后预览的**展示判定**（纯函数）
   ----------------------------------------------------------------
   服务端只回字节与告警；这里决定「能不能显示编译后」：
     · ok !== true 或没有 backgroundPng ⇒ 不显示画面，原样回错误；
     · 成功才有 shots（当前 / 常亮），告警原样列出。
   ------------------------------------------------------------------ */
export function compiledPreviewView(result, fallbackScreen = 0) {
  const ok = Boolean(result && result.ok === true && result.backgroundPng);
  if (!ok) {
    return {
      ok: false,
      error: {
        code: String(result?.code || "COMPILE_FAILED"),
        message: String(result?.message || "编译失败"),
        errors: Array.isArray(result?.errors) ? result.errors.map(String) : [],
      },
      shots: [],
      warnings: [],
      screen: Number(result?.screen) || Number(fallbackScreen) || 0,
      entries: 0,
      sha: "",
    };
  }
  const shots = [{ id: "current", label: "当前（亮屏）", src: String(result.backgroundPng) }];
  if (result.hasAod === true && result.aodPng) {
    shots.push({ id: "aod", label: "常亮（息屏）", src: String(result.aodPng) });
  }
  return {
    ok: true,
    error: null,
    shots,
    warnings: Array.isArray(result.warnings) ? result.warnings.map(String) : [],
    screen: Number(result.screen) || Number(fallbackScreen) || 0,
    entries: Number(result.entries) || 0,
    sha: String(result.sha256 || ""),
  };
}
