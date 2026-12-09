/* ============================================================
   FX-1956 · 冒号逻辑（唯一真源）
   ------------------------------------------------------------
   站长 2026-12-04：
     「我们现在冒号的逻辑是有问题的，比如说添加控件槽，它一直都有冒号……
      冒号只在完全该显示的地方才显示，比如运动时长、日出日落……逻辑要完全对标 Link。」

   实测到的两类问题：
     ① 新建草稿时 `addDefaultColonLayer()` **无条件**塞一颗可见的「冒号」文字层，
        哪怕时间是「上下两排」（站长明确说中间不要冒号）—— 而且文字层会烘进
        background.png（`BAKED_TYPES` 含 text），所以删时间也删不掉它。
     ② 控件槽：模板自带的 `control_colon_icon` 会在 config 里留着，即使槽里选的是
        步数/心率这种单值指标 —— 表上就"一直有冒号"。

   本模块只回答两件事（纯函数，预览 / 编辑器 / 编译共用这一份）：
     · 独立冒号文字层该不该存在（只有「一行 时:分:秒」需要两颗）；
     · 控件槽的值冒号该不该写（只有运动时长 / 日出 / 日落这种双值才要）。
   ============================================================ */
import { isControlTimeMetric } from "./ControlValue.mjs";

export const COLON_TEXT = ":";

/** 是不是「独立冒号」文字层（与内核 `text` 组件同一形状）。 */
export function isColonTextComponent(component) {
  return Boolean(component
    && component.type === "text"
    && String(component.binding?.content || "").trim() === COLON_TEXT);
}

/**
 * 独立冒号需要几颗：
 *   · 一行 时:分:秒（hourMinute + showSeconds）⇒ 2 颗；
 *   · 用户显式勾了「独立冒号」（时间层 `binding.colonLayer === true`）⇒ 1 颗；
 *   · 一行 时:分 ⇒ 0（固件 `colon_icon` 画，Link 同口径）；
 *   · 上下两排（hours + minutes 分开）⇒ 0（站长 2026-12-04：中间不要冒号）；
 *   · 没有时间 ⇒ 0。
 */
export function standaloneColonNeed(design) {
  const times = (Array.isArray(design?.components) ? design.components : [])
    .filter((component) => component && component.type === "time" && component.visible !== false);
  const oneLine = times.find((component) => String(component.binding?.part || "hourMinute") === "hourMinute");
  if (oneLine && oneLine.binding?.showSeconds === true) return 2;
  if (times.some((component) => component.binding?.colonLayer === true)) return 1;
  return 0;
}

/** 当前设计里「多余、必须收起来」的独立冒号 id（可见的、need 之外的那些）。 */
export function colonHideIds(design) {
  const need = standaloneColonNeed(design);
  const cols = (Array.isArray(design?.components) ? design.components : [])
    .filter((component) => isColonTextComponent(component) && component.visible !== false);
  const keep = need > 0 ? cols.slice(0, need) : [];
  const keepIds = new Set(keep.map((component) => String(component.id || "")));
  return cols.map((component) => String(component.id || ""))
    .filter((id) => id && !keepIds.has(id));
}

/** 控件槽的值冒号：只有选中的指标里有「时:分」双值才写 `control_colon_icon`。 */
export function controlSlotNeedsValueColon(binding) {
  const list = Array.isArray(binding?.controlMetrics) ? binding.controlMetrics : [];
  return list.some((id) => isControlTimeMetric(id));
}
