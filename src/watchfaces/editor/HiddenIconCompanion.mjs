/* ============================================================
   FX-332（P0 出表正确性 · 第 4 段）— 隐藏图标 = 隐形图标，不是缺键
   ------------------------------------------------------------
   移植自 CorosLink-0.1.51 `src/watchfaces/nativeData.ts`
   （251-281 blankIcon/icon、385-408 addWeatherConditionCompanion、184 帧数常量），
   MIT License, Copyright (c) 2026 AtoZ。

   固件事实（上游注释里的反编译取证，不是推测）：
     4.9.9 的解析器**只有当 `X_icon_pos` 这个键存在时**才读这一整块 icon+value；
     而"缺 `X_icon` 键"本身就会让整块被跳过 ——
     *"A missing `_icon` key is skipped on its own, so a hidden icon still writes
       the position, or the value never reaches the watch."*
   上游还记了一次真实事故（2026-09-26）：一个转换出来的 SATISFY 3，湿度与紫外线只留了位置键，
   **表上两个数值都不显示**，而带着图标的降雨量正常。于是他们的规则是：
     隐藏图标 → 写一张 **1×1 全透明图标** + 保留位置键，读数照样上表。
   天气条件表同理（nativeData.ts:385-408）：只出数字不出图标时也要给一份
   **41 帧**（WEATHER_CONDITION_FRAMES）的透明条件表，否则固件取不到状态表；
   上游实测"能用的 PACE Pro 表盘包含 41 张透明条件帧，失败的 BOLD 导出把它们省了"。

   我方此前的做法（`toggleVisible` 把 `el.fileKey` 写成空串）正撞在这个坑上，
   预览里数字还在、表上整块消失 —— 编辑器与真机不一致，且用户完全看不见发生了什么。
   本模块只做**计划**（纯函数、可在 Node 里测），PNG 字节与写盘由调用方负责。
   ============================================================ */

/** 上游 nativeData.ts:263 的目录名，逐字保留（同一家固件解析器认的普通目录）。 */
export const BLANK_ICON_FOLDER = "cl_nd_blank_icon";
/** 上游 nativeData.ts:401 的天气条件表目录名。 */
export const BLANK_WEATHER_FOLDER = "cl_nd_weather_blank";
/** 上游 nativeData.ts:184：天气条件表固定 41 帧。 */
export const WEATHER_CONDITION_FRAMES = 41;

const frameName = (index) => String(index).padStart(2, "0");

/** 这个键指向的是"目录"还是"单图"？固件里 `_icon` 是单图、`_icon_dir`/状态表是目录。 */
export function isFolderReference(fileKey) {
  return /(_icon_dir|_dir)$/i.test(String(fileKey || ""));
}

/** 天气条件表（日/夜两套 + 状态表）—— 只有这类需要 41 帧。 */
export function isWeatherConditionReference(fileKey) {
  return /^weather_(icon_dir|dark_icon_dir)$/i.test(String(fileKey || ""));
}

/**
 * 计算"隐藏这个图标层"应该写什么。
 * @param {object} input
 * @param {string} input.fileKey   指向素材的配置键（`X_icon` / `X_icon_dir`）
 * @param {number} [input.frameCount] 原目录里真实有多少帧（调用方从归档模型数出来，**不要猜**）
 * @returns {{value:string, folder:string, frames:number, paths:string[], kind:"single"|"folder"}}
 *          value   = 要写进配置的值（单图给 `folder\\00.png`，目录给目录名，与上游一致）
 *          paths   = 需要写进归档的 PNG 条目（相对当前分辨率目录，全部是同一张 1×1 透明图）
 */
export function hiddenIconPlan({ fileKey, frameCount = 0 } = {}) {
  const folder = String(fileKey || "");
  if (!folder) {
    throw new Error("HIDDEN_ICON_PLAN_MISSING_KEY");
  }
  const weather = isWeatherConditionReference(folder);
  const folderRef = isFolderReference(folder);
  const name = weather ? BLANK_WEATHER_FOLDER : BLANK_ICON_FOLDER;
  /* 帧数一律**沿用原目录的帧数**：这是从归档里数出来的事实，不是猜。
     只在原目录数不出来（用户已经写空 / 素材缺失）时，天气表退到上游的固定 41 帧，
     其它目录退到 1 帧 —— 宁多不少，缺帧固件会读不到状态。 */
  const fallback = weather ? WEATHER_CONDITION_FRAMES : 1;
  const frames = folderRef ? Math.max(1, Number(frameCount) || fallback) : 1;
  const paths = Array.from({ length: frames }, (_, index) => `${name}/${frameName(index)}.png`);
  return {
    kind: folderRef ? "folder" : "single",
    folder: name,
    frames,
    paths,
    value: folderRef ? name : `${name}\\${frameName(0)}.png`,
  };
}

/**
 * 反向：这个键当前的值是不是"我们写的隐形图标"（用于判断图层是否处于隐藏态、
 * 以及取消隐藏时要不要还原成原值）。
 */
export function isHiddenIconValue(value) {
  const text = String(value || "").trim();
  if (!text) return false;
  const base = text.replace(/\\/g, "/");
  return base === BLANK_ICON_FOLDER || base === BLANK_WEATHER_FOLDER
    || base.startsWith(`${BLANK_ICON_FOLDER}/`) || base.startsWith(`${BLANK_WEATHER_FOLDER}/`);
}
