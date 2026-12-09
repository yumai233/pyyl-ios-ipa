/* ============================================================
   OfficialStatusIcons.mjs —— 状态 spot（蓝牙 / 勿扰 / 睡眠 / 久坐 / 风向…）的官方图标
   ------------------------------------------------------------
   站长 2026-11-29：
     「对于我们蓝牙久坐勿扰这些，为什么没有图标呢？……这个东西不应该跟官方的字体、
      官方的图标是同一个东西吗？都是我们存在云端，用户要用的时候就从云端拿下来。」
     —— 编辑器永远跑在用户手机/电脑上，需要的官方素材必须从**云端**取，不能假设本机有归档。

   这里的「官方图标」有两个来源，优先级写死：
     ① 源模板自带的帧（导入稿，`templateFonts.icons.status`）—— 保持原样，永远优先；
     ② 云端官方图标包（`editor-icons`，随数据同步上云）—— 用户没导入模板时补上默认那一套。

   本模块只做三件纯事（不读盘、不联网、不碰 DOM）：
     · `STATUS_ICON_SETS`：哪个状态用哪个固件键/几帧/落到 `icons.status` 的哪个字段（唯一一张表）；
     · `statusIconSetFor(metric, icons)`：按这张表拼出设计稿里的 `style.iconSet`（预览/发布同形）；
     · `applyStatusIconFills(templateFonts, fills)`：把云端取来的帧合进 `icons.status`（缺的才补）。
   ============================================================ */
import { DESIGN_CONTROL_METRICS } from "./DesignComponentDefaults.mjs";

/** 每个状态 spot 需要哪些键（`dirKey` = 官方 config 里那个图标键）。 */
export const STATUS_ICON_SETS = Object.freeze([
  { kind: "bluetooth_on", metric: "status_bluetooth", state: "on", label: "蓝牙（开）", dirKey: "bluetooth_on_icon", frames: 1, field: "bluetoothOn" },
  { kind: "bluetooth_off", metric: "status_bluetooth", state: "off", label: "蓝牙（关）", dirKey: "bluetooth_off_icon", frames: 1, field: "bluetoothOff" },
  { kind: "airplane", metric: "status_bluetooth", state: "airplane", label: "飞行模式", dirKey: "airplane_icon", frames: 1, field: "airplane" },
  { kind: "dnd_on", metric: "status_dnd", state: "on", label: "勿扰（开）", dirKey: "no_disturb_on_icon", frames: 1, field: "dndOn" },
  { kind: "dnd_off", metric: "status_dnd", state: "off", label: "勿扰（关）", dirKey: "no_disturb_off_icon", frames: 1, field: "dndOff" },
  { kind: "sleep_mode", metric: "status_dnd", state: "sleep", label: "睡眠模式", dirKey: "sleep_mode_icon", frames: 1, field: "sleep" },
  { kind: "sedentary", metric: "status_sedentary", state: "sedentary", label: "久坐", dirKey: "sedentary_icon_dir", frames: 7, field: "sedentary" },
  { kind: "sleep_hrv", metric: "status_sleep_hrv", state: "level", label: "睡眠 HRV", dirKey: "sleep_hrv_level_icon", frames: 5, field: "sleepHrv" },
  { kind: "weather_direction", metric: "status_weather_direction", state: "level", label: "风向", dirKey: "weather_direction_icon_dir", frames: 8, field: "weatherDirection" },
]);

/** 按 kind 取定义。 */
export function statusIconSetOf(kind) {
  return STATUS_ICON_SETS.find((item) => item.kind === String(kind || "")) || null;
}

/** 某个状态 spot 需要哪几组帧（蓝牙要 开/关/飞行 三组；久坐只要一组 7 帧）。 */
export function statusIconKindsForMetric(metric) {
  const m = String(metric || "");
  return STATUS_ICON_SETS.filter((item) => item.metric === m);
}

/** 组件状态 → `style.iconSet.states` 里的键（久坐 / 等级类只有一项）。 */
function stateKeyOf(set) {
  return set.kind === "sedentary" || set.kind === "sleep_hrv" || set.kind === "weather_direction"
    ? "level"
    : String(set.state || "");
}

function framesOfField(icons, field) {
  const entry = icons?.[field];
  return entry && Array.isArray(entry.frames) ? entry.frames : null;
}

/**
 * 按设计稿需要的形状拼 `style.iconSet`（与 `EditorTemplateFonts` 的 `icons.status` 完全同形）。
 * 任何一组帧不够就返回 null —— 宁可不画，也不拿半套图冒充。
 * @param {string} metric
 * @param {object|null} icons `templateFonts.icons`
 */
export function statusIconSetFor(metric, icons) {
  const status = icons && typeof icons === "object" ? icons.status : null;
  if (!status) return null;
  const sets = statusIconKindsForMetric(metric);
  if (!sets.length) return null;
  /* 图标 id 用的是「家族」（bluetooth / dnd / sedentary / sleep_hrv / weather_direction），
     不是组自己的 kind（bluetooth_on 之类）—— 预览缓存与发布文件名都按这个 id 走。 */
  const family = metric === "status_bluetooth" ? "bluetooth"
    : metric === "status_dnd" ? "dnd"
      : String(metric).replace(/^status_/, "");
  const states = {};
  for (const set of sets) {
    const frames = framesOfField(status, set.field);
    if (!frames || frames.length < set.frames) return null;
    const key = stateKeyOf(set);
    states[key] = { id: statusStateId(family, key), frames: frames.length };
  }
  return Object.keys(states).length ? { kind: String(metric), states } : null;
}

/** 与既有通道一致的图标 id（预览缓存 / 发布文件名都用它）。 */
export function statusStateId(kind, state) {
  if (kind === "sedentary") return "wi_status_sedentary";
  const short = kind === "bluetooth" ? "bt" : kind === "dnd" ? "dnd" : kind;
  return `wi_status_${short}_${String(state || "")}`;
}

/**
 * 把云端取来的帧合进模板字模（**缺的才补**，模板自带的永远优先）。
 * `fills` 形如 `{ bluetooth_on: [dataUrl], sedentary: [..7 张..] }`（就是 `design.stateFrameFills`）。
 * @returns {{applied:number, templateFonts:object|null}}
 */
export function applyStatusIconFills(templateFonts, fills) {
  if (!templateFonts || !fills || typeof fills !== "object") return { applied: 0, templateFonts };
  const icons = templateFonts.icons && typeof templateFonts.icons === "object" ? templateFonts.icons : (templateFonts.icons = {});
  const status = icons.status && typeof icons.status === "object" ? icons.status : (icons.status = {});
  let applied = 0;
  for (const set of STATUS_ICON_SETS) {
    const list = Array.isArray(fills[set.kind]) ? fills[set.kind] : [];
    if (list.length < set.frames) continue;
    if (framesOfField(status, set.field)?.length >= set.frames) continue;
    status[set.field] = { frames: list.slice(0, set.frames), source: "cloud-icons" };
    applied += 1;
  }
  return { applied, templateFonts };
}

/** 这枚状态 spot 目前缺哪几组帧（界面用它决定要不要去云端取）。 */
export function missingStatusKinds(metric, icons) {
  const status = icons && typeof icons === "object" ? icons.status : null;
  return statusIconKindsForMetric(metric)
    .filter((set) => (framesOfField(status, set.field)?.length || 0) < set.frames)
    .map((set) => set.kind);
}

/**
 * 校验一份「状态图标帧」（`design.stateFrameFills[kind]`）。
 * 帧数必须正好等于那一组需要的数量（单帧图标就是 1），每一帧必须是 PNG dataURL。
 */
export function normalizeStatusIconFill(kind, frames) {
  const set = statusIconSetOf(kind);
  if (!set) return { ok: false, code: "STATE_FILL_UNKNOWN_KIND", message: `不认识的字段：${kind}` };
  const list = Array.isArray(frames) ? frames : [];
  if (list.length !== set.frames) {
    return { ok: false, code: "STATE_FILL_FRAME_COUNT", message: `${set.label} 需要正好 ${set.frames} 帧，实际 ${list.length} 帧。` };
  }
  for (const frame of list) {
    if (typeof frame !== "string" || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(frame)) {
      return { ok: false, code: "STATE_FILL_FRAME_INVALID", message: "每一帧都必须是 PNG dataURL。" };
    }
  }
  return { ok: true, frames: list.slice() };
}

/* 控件槽指标清单只用来校验 metric 拼写，避免上面这张表写错字却没人发现。 */
const KNOWN_METRICS = new Set([
  ...DESIGN_CONTROL_METRICS.map((item) => String(item.id)),
  "status_bluetooth", "status_dnd", "status_sedentary", "status_sleep_hrv", "status_weather_direction",
]);
export function statusIconSetKnownMetric(metric) {
  return KNOWN_METRICS.has(String(metric || ""));
}
