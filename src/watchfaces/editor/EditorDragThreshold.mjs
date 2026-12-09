/* ============================================================
   FX-1356 · 拖动 / 缩放的「起手阈值」
   ------------------------------------------------------------
   站长反馈（2026-11-18）：「手感太过灵敏，手经常放上去，不小心碰到某个元素组件，
   它一下就被缩小了，或者把位置挪动了。」

   原因（读代码确认，不是猜）：
     · `onPointerDown` 命中四角手柄就立刻 `startTransform()`，触屏的可视热区是
       26 CSS px（`HANDLE_HIT_CSS_COARSE`）—— 手指落在附近就开始缩放；
     · 拖动只要 `|dx|+|dy| > 1` 母版 px 就 `moved = true`，触屏抖动一下就算移动。

   做法：**先攒位移、过阈值才起手**。
     · 鼠标/触控笔：4 CSS px（精细指针本来就好控制）
     · 手指：12 CSS px（约 1/3 厘米，能滤掉落下时的抖动）
   没过阈值就当作一次点选：不移动、不缩放、不写设计、不进撤销栈。

   同构模块：不出现 document / window / Buffer / fs / node:*。
   ============================================================ */

export const DRAG_ARM_CSS_FINE = 4;
export const DRAG_ARM_CSS_COARSE = 12;

/** 阈值：粗指针（手指）更宽，避免「放上去就动」。 */
export function dragArmThreshold(coarse = false) {
  return coarse ? DRAG_ARM_CSS_COARSE : DRAG_ARM_CSS_FINE;
}

/** 位移是否已经够「起手」。`dist` 是 CSS px 的直线距离。 */
export function dragArmed({ dist = 0, coarse = false, armed = false } = {}) {
  if (armed) return true;
  return Number(dist) >= dragArmThreshold(coarse);
}

/** 一次手势是否应该被当成「点选」而不是拖动/缩放。 */
export function gestureIsTap({ dist = 0, coarse = false } = {}) {
  return !dragArmed({ dist, coarse });
}
