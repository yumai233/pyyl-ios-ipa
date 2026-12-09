/* ============================================================
   FX-1271 · Simple / Advanced 两种编辑模式（纯逻辑）
   ------------------------------------------------------------
   上游口径：`watchfaceStudioMode.ts`
     · 只有 simple / advanced 两个值；**默认 simple**；
     · 偏好按机器保存（`localStorage`），存储不可用时退回默认；
     · 切模式**只改可见性**，不动设计值（所以切回来一切都在）。

   我们这一侧只把这个判定做成纯函数，壳层负责 DOM/localStorage。
   分区清单是「高级才显示」的**唯一一份**（HTML 上用 data-advanced 标）。
   ============================================================ */

export const STUDIO_MODE_KEY = "fe.studioMode.v1";

export const STUDIO_MODES = Object.freeze([
  { id: "simple", label: "简单" },
  { id: "advanced", label: "高级" },
]);

/** 高级才显示的分区（props 里用 data-advanced="<id>" 标出来）。 */
export const ADVANCED_SECTIONS = Object.freeze([
  "effects",     // 描边层 / 外阴影栈
  "transform",   // 图片翻转/斜切/原点/着色
  "chart",       // 图表页与读数
  "raw",         // 原始数据 / 控件槽细节
]);

export function normalizeStudioMode(value) {
  return value === "advanced" ? "advanced" : "simple";
}

/** 读数失败 / 没有存储都退回 simple（上游同口径）。 */
export function readStudioMode(storage) {
  try {
    return normalizeStudioMode(storage?.getItem?.(STUDIO_MODE_KEY));
  } catch {
    return "simple";
  }
}

export function writeStudioMode(storage, mode) {
  const value = normalizeStudioMode(mode);
  try {
    storage?.setItem?.(STUDIO_MODE_KEY, value);
  } catch {
    /* 存储不可用：本次会话仍按 value 生效，不阻断编辑。 */
  }
  return value;
}
