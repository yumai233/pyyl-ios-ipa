/* ============================================================
   FX-1388 · 组件唯一性（固件固定键 = 只能有一个）
   ------------------------------------------------------------
   上游（CorosLink `add_native_data`）：nativeData 是一张 **id → 样式** 的表，
   同一个 id 再点一次只会选中已有的那一项，不会新增 —— 因为固件里
   `battery_level_font` / `step_font` / `heart_rate_*` 都是**固定键**，
   放两个只会互相覆盖，表上永远只显示一个。

   本仓用 components 数组，所以在 UI 与内核两层都拦：
     · 编辑器点「添加」时：有同键组件 ⇒ 选中它，不再加；
     · 内核 add_component / duplicate_component：拒绝，防止自动化或复制绕过。

   键的规则（与发布时写固件键的口径一致）：
     · number         → metric:<metric>（chart_page 按页面区分）
     · battery        → metric:battery
     · heartRate      → metric:heartRate
     · date           → date:<part>（不同部位写的键不同，可以共存）
     · analog         → analog（整套指针只有一份）
     · progress       → progress:<target>（目标进度弧只有一份）
     · complication   → complication（控件槽只有一份）
     · text/image/shape/time → 不在这里管（time 有自己的槽位规则）
   ============================================================ */

const NUMBER_SINGLETON_SKIP = new Set(["", "chart_page"]);

/** 组件 → 唯一键；空串 = 这类组件允许多个。 */
export function singletonKeyOf(component, bindingOverride = null) {
  if (!component || typeof component !== "object") return "";
  const type = String(component.type || "");
  const binding = bindingOverride && typeof bindingOverride === "object"
    ? bindingOverride
    : (component.binding && typeof component.binding === "object" ? component.binding : {});
  if (type === "battery") return "metric:battery";
  if (type === "heartRate") return "metric:heartRate";
  if (type === "analog") return "analog";
  if (type === "stateIcon") return `stateIcon:${String(binding.kind || "bluetooth")}`;
  if (type === "complication") return "complication";
  if (type === "progress") return `progress:${String(binding.target || "exercise")}`;
  if (type === "date") return `date:${String(binding.part || "monthDay")}`;
  if (type === "number") {
    const metric = String(binding.metric || "steps");
    if (metric === "chart_page") return `chart:${String(binding.chartPage || "daily-a")}`;
    if (NUMBER_SINGLETON_SKIP.has(metric)) return "";
    return `metric:${metric}`;
  }
  return "";
}

/** 找一个与 candidate 抢同一个固件键的**已有**组件（不算 candidate 自己）。 */
export function findSingletonConflict(components, candidate) {
  const key = singletonKeyOf(candidate);
  if (!key) return null;
  const selfId = String(candidate?.id || "");
  for (const item of (Array.isArray(components) ? components : [])) {
    if (!item || item === candidate || String(item.id || "") === selfId) continue;
    if (singletonKeyOf(item) === key) return item;
  }
  return null;
}
