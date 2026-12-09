/* ============================================================
   AodLimits — CLINK-G22：常亮（AOD）实时值上限的唯一判据
   ------------------------------------------------------------
   证据：REF:152-153 / `study/clink-apk-1.0.30/README.md:156`
     “Always-on: up to 4 live values, Bluetooth and Do Not Disturb icons,
      and seconds on digital clocks.”
   所以：
     · 实时值 = 现有 `isDataValueComponent()` 那一类（number 且不是状态 / 控件槽 /
       图表页 / 日历年），**最多 4 个**；
     · 蓝牙 / 勿扰图标**不占**这 4 个名额；
     · 数字钟秒**不占**这 4 个名额；
     · 电池 / 控件槽 / 状态图标是否算“live value”没有逐项证据 ⇒ 不并入，
       免得把官方允许的组合误判成超限。
   AOD 视图与 `viewDesign()` 同一口径：先 `applyModeOverrides`，再按
   `onlySelected` 过滤；隐藏（visible:false）的层不计数。
   ============================================================ */
import { applyModeOverrides } from "./DesignModes.mjs";
import { isDataValueComponent } from "./EditorLayout.mjs";

export const AOD_LIVE_VALUE_LIMIT = 4;
export const AOD_LIVE_VALUE_MESSAGE = "常亮最多 4 个实时值";

/** 当前设计在 AOD 下真正会显示的实时值组件（不含隐藏层）。 */
export function aodLiveValueComponents(design) {
  if (!design || typeof design !== "object") return [];
  const view = applyModeOverrides(design, "aod") || design;
  let components = Array.isArray(view.components) ? view.components : [];
  if (design.modeOverrides?.aod?.onlySelected === true) {
    const keep = new Set((design.modeOverrides.aod.components || [])
      .filter((item) => item && item.visible !== false)
      .map((item) => String(item.id || "")));
    components = components.filter((component) => keep.has(String(component?.id || "")));
  }
  return components.filter((component) => component && component.visible !== false && isDataValueComponent(component));
}

export function aodLiveValueCount(design) {
  return aodLiveValueComponents(design).length;
}

/** 超限时返回一份可展示的说明；没超返回 null。 */
export function aodLiveValueIssue(design) {
  const ids = aodLiveValueComponents(design).map((component) => String(component.id || "")).filter(Boolean);
  if (ids.length <= AOD_LIVE_VALUE_LIMIT) return null;
  return {
    count: ids.length,
    limit: AOD_LIVE_VALUE_LIMIT,
    componentIds: ids,
    message: `${AOD_LIVE_VALUE_MESSAGE}（当前 ${ids.length} 个）：先关掉或删掉几项。`,
  };
}

/** 再加一个实时值会不会超限（替换原部件不算新增）。 */
export function canAddAodLiveValue(design, { replacing = false } = {}) {
  if (replacing) return true;
  return aodLiveValueCount(design) < AOD_LIVE_VALUE_LIMIT;
}
