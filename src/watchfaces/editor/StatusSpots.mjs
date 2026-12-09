/* ============================================================
   StatusSpots — CLINK-G21：状态 spot 的唯一模型
   ------------------------------------------------------------
   证据（docs/LINK-KEY-EVIDENCE.md §4）：
     · 蓝牙：bluetooth_icon_pos + bluetooth_icon / bluetooth_off_icon
     · 飞行：airplane_icon（画在蓝牙位；必须同时有蓝牙图）
     · 勿扰：no_disturb_icon_pos + no_disturb_icon / no_disturb_off_icon
     · 睡眠：sleep_mode_icon（画在勿扰位；必须同时有勿扰图）
     · 久坐：sedentary_icon_pos + sedentary_icon_dir（7 帧）
     · 佩戴者可选 spot：control_* 家族（rect_control1_pos gate），键确证；
       “spot = control 槽”是语义推断 ⇒ 标 INFERRED，不假装真机已确认。
   规则：
     · 有键才写配置；没有键只做预览并返回 BLOCKED（不写假键）。
     · 久坐三风格仍是本机素材，6→7 导出 BLOCKED（G18）。
   ============================================================ */

export const STATUS_SPOT_MAPPING = Object.freeze({
  status_bluetooth: "bluetooth",
  status_dnd: "no_disturb",
  status_sedentary: "sedentary",
  complication: "wearer",
});

export const STATUS_SPOT_STATES = Object.freeze({
  bluetooth: Object.freeze(["on", "off", "airplane"]),
  no_disturb: Object.freeze(["on", "off", "sleep"]),
  sedentary: Object.freeze(["0", "1", "2", "3", "4", "5", "6"]),
  wearer: Object.freeze(["steps", "heartRate", "calories"]),
});

export const WEARER_SPOT_MAPPING = "INFERRED";
export const WEARER_SPOT_REASON = "可切换槽的键已确证；但“佩戴者可选 spot = 可切换槽”是语义推断，真机切换顺序未确认。";
export const SEDENTARY_STYLE_EXPORT_STATUS = "BLOCKED";
export const SEDENTARY_STYLE_EXPORT_REASON = "三风格素材每套 6 帧，固件 sedentary_icon_dir 是 7 帧；6→7 映射 UNKNOWN，不猜。";

export const STATUS_SPOTS = Object.freeze([
  {
    id: "bluetooth",
    labelZh: "蓝牙",
    label: "Bluetooth",
    metric: "status_bluetooth",
    states: STATUS_SPOT_STATES.bluetooth,
    keys: ["bluetooth_icon_pos", "bluetooth_icon", "bluetooth_off_icon", "airplane_icon"],
    evidence: "确证（airplane 共用蓝牙位，必须同时有蓝牙图）",
  },
  {
    id: "no_disturb",
    labelZh: "勿扰",
    label: "Do Not Disturb",
    metric: "status_dnd",
    states: STATUS_SPOT_STATES.no_disturb,
    keys: ["no_disturb_icon_pos", "no_disturb_icon", "no_disturb_off_icon", "sleep_mode_icon"],
    evidence: "确证（sleep 共用勿扰位，必须同时有勿扰图）",
  },
  {
    id: "sedentary",
    labelZh: "久坐",
    label: "Move reminder",
    metric: "status_sedentary",
    states: STATUS_SPOT_STATES.sedentary,
    keys: ["sedentary_icon_pos", "sedentary_icon_dir"],
    evidence: "确证（7 帧）；三风格只是素材",
  },
  {
    id: "wearer",
    labelZh: "佩戴者可选",
    label: "Wearer-selectable",
    metric: "complication",
    states: STATUS_SPOT_STATES.wearer,
    keys: ["rect_control1_pos", "control_step_rect", "control_step_font", "control_hr_rect", "control_hr_font"],
    coreKeys: ["rect_control1_pos", "control_step_rect", "control_hr_rect"],
    evidence: WEARER_SPOT_MAPPING,
    mapping: WEARER_SPOT_MAPPING,
  },
]);

export function statusSpotById(id) {
  return STATUS_SPOTS.find((spot) => spot.id === String(id || "")) || null;
}

/** 组件 metric → spot；不是状态 / 控件槽返回 null。 */
export function statusSpotOf(component) {
  const metric = String(component?.binding?.metric || "");
  return statusSpotById(STATUS_SPOT_MAPPING[metric]) || null;
}

/**
 * P42：把「状态 spot」的成员收成**一行**（蓝牙 on/off/飞行；勿扰 on/off/睡眠；久坐 7 帧）。
 * @param {Array<{layer:object, component:object}>} entries
 * @returns {Array<{id:string,label:string,labelEn:string,states:Array<{state:string,label:string}>,
 *                 members:Array<object>, visible:boolean, locked:boolean}>}
 */
export function statusSpotRows(entries = []) {
  const map = new Map();
  for (const entry of Array.isArray(entries) ? entries : []) {
    const spot = statusSpotOf(entry?.component);
    const layer = entry?.layer;
    if (!spot || !layer) continue;
    if (!map.has(spot.id)) {
      map.set(spot.id, {
        id: spot.id,
        label: spot.labelZh || spot.label || spot.id,
        labelEn: spot.label || spot.id,
        states: (spot.states || STATUS_SPOT_STATES[spot.id] || []).map((state) => ({ state, label: statusSpotStateLabel(spot.id, state) })),
        members: [],
        visible: true,
        locked: false,
      });
    }
    const row = map.get(spot.id);
    row.members.push(layer);
    if (layer.visible === false) row.visible = false;
    if (entry.component?.locked === true) row.locked = true;
  }
  return [...map.values()];
}

/** 某个 spot 的所有成员图层 id（隐显 / 选择 / 锁定都按整行处理）。 */
export function statusSpotMemberIds(row) {
  return (row?.members || []).map((layer) => String(layer?.componentId || "")).filter(Boolean);
}

export function statusSpotStateLabel(spotId, state) {
  const id = String(spotId || "");
  const value = String(state ?? "");
  /* FX-1992（站长 2026-12-05）：「蓝牙开 / 蓝牙关 / 飞行模式、勿扰开 / 勿扰关」
     这些键在界面上要看得见 —— 图层行和预览下拉都用这一份标签（不再只写「连接 / 关闭」）。 */
  if (id === "bluetooth") return { on: "蓝牙开", off: "蓝牙关", airplane: "飞行模式" }[value] || value;
  if (id === "no_disturb") return { on: "勿扰开", off: "勿扰关", sleep: "睡眠模式" }[value] || value;
  if (id === "sedentary") {
    const labels = ["坐着 0", "坐着 1", "坐着 2", "坐着 3", "坐着 4", "该站起来", "不活跃"];
    return labels[Number(value)] || `帧 ${value}`;
  }
  return value;
}

/**
 * 导出计划（唯一判据）：
 *   · availableKeys = null ⇒ 按已确证的字段表（可写）；
 *   · 传 Set / 数组 ⇒ 只写真正存在的键；缺核心键 ⇒ BLOCKED（只预览）。
 *   · 久坐三风格单独标 BLOCKED，不影响 7 帧状态 spot 本身。
 */
export function statusSpotExportPlan(component, { availableKeys = null } = {}) {
  const spot = statusSpotOf(component);
  if (!spot) return null;
  const keys = availableKeys == null ? null : new Set([...availableKeys].map(String));
  const core = spot.coreKeys || spot.keys;
  const missing = keys ? core.filter((key) => !keys.has(key)) : [];
  const blocked = missing.length > 0;
  const styleExport = spot.id === "sedentary" ? SEDENTARY_STYLE_EXPORT_STATUS : "";
  return {
    ok: !blocked,
    spot: spot.id,
    metric: spot.metric,
    labelZh: spot.labelZh,
    evidence: spot.evidence,
    status: blocked ? "BLOCKED" : "WRITABLE",
    write: !blocked,
    preview: true,
    keys: [...spot.keys],
    missing,
    reason: blocked
      ? `当前配置文件没有 ${missing.join(" / ")} ⇒ 只做预览，不写配置（BLOCKED）。`
      : (spot.id === "wearer" ? WEARER_SPOT_REASON : "键确证，可写进 config。"),
    mapping: spot.mapping || "CONFIRMED",
    styleExport,
    styleReason: styleExport ? SEDENTARY_STYLE_EXPORT_REASON : "",
  };
}
