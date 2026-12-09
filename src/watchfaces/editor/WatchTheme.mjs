/* ============================================================
   WatchTheme.mjs —— MIP 机型的「主题色」14 行（CorosLink 0.1.78）
   ------------------------------------------------------------
   事实（上游源码 `watchfaceThemeColor.ts` + `corosBinLayout.ts`）：
     · 主题色是 **0–13 共 14 行**，每行 5 个 RGB222 字节；
     · 存进 BIN 头 flags 的高 4 位（`defaultTheme = flags >> 4`）；
       我们的 `bincompiler/compiler.mjs` **早就写了**这一位
       （`header[16] = … | watchface_default_theme_color << 4`），
       缺的只是**编辑器里的 14 色选择器 + 预览重绘**；
     · 只有 MIP 屏、且 `watchface_theme_color_off !== 1` 的面才有主题；
     · 固件把「纯红」按行重绘成该行颜色 —— 所以预览只重绘红色部分。

   ⚠ 这 14 行是**固件色表**（不是美术素材），照抄数值即可；
     不要把它当成「设计的默认配色」用在别处。
   ============================================================ */

/** 一行 5 个 RGB222 字节；行 0 = 这个面原本的颜色。 */
export const WATCH_THEME_ROWS = [
  [0x10, 0x20, 0x30, 0x35, 0x3a],
  [0x10, 0x24, 0x34, 0x39, 0x3e],
  [0x10, 0x24, 0x38, 0x3d, 0x3e],
  [0x14, 0x28, 0x3c, 0x3d, 0x3e],
  [0x14, 0x18, 0x2c, 0x2d, 0x3e],
  [0x04, 0x08, 0x0c, 0x1d, 0x2e],
  [0x04, 0x08, 0x18, 0x19, 0x2e],
  [0x04, 0x09, 0x1e, 0x2e, 0x3e],
  [0x05, 0x0a, 0x0f, 0x1f, 0x2f],
  [0x02, 0x03, 0x07, 0x1b, 0x2f],
  [0x01, 0x12, 0x23, 0x27, 0x3b],
  [0x11, 0x22, 0x33, 0x37, 0x3b],
  [0x10, 0x21, 0x32, 0x36, 0x3b],
  [0x00, 0x15, 0x16, 0x3f, 0x3f],
];

/** RGB222 → `#RRGGBB`（每通道 2 位，×85 展开成 0/85/170/255）。 */
export function rgb222Hex(value) {
  const level = (shift) => (((Number(value) >> shift) & 3) * 85).toString(16).padStart(2, "0");
  return `#${level(4)}${level(2)}${level(0)}`.toUpperCase();
}

/** 该主题把「纯红」重绘成什么颜色 —— 预览里红元素就按它替换。 */
export function watchThemeSwatch(theme) {
  const row = WATCH_THEME_ROWS[Number(theme)] || WATCH_THEME_ROWS[0];
  return rgb222Hex(row[2] ?? 0x30);
}

/** `watchface_default_theme_color` 解析成 0–13；越界/非数字一律 0。 */
export function themeIndex(value) {
  const parsed = Number.parseInt(String(value ?? "").trim(), 0);
  return Number.isInteger(parsed) && parsed >= 0 && parsed < WATCH_THEME_ROWS.length ? parsed : 0;
}

/**
 * 这个面有没有主题色能力。
 * 判据与上游一致：**MIP 屏** 且 `watchface_theme_color_off !== 1`（缺失按 0 = 开）。
 */
export function watchThemeSupport({ display, config } = {}) {
  if (String(display) !== "mip") return null;
  const off = Number.parseInt(String(config?.watchface_theme_color_off ?? "0"), 10);
  if (off === 1) return null;
  return { templateDefault: themeIndex(config?.watchface_default_theme_color) };
}

/** 面最终用的主题行：用户选过就用用户的，否则用模板默认；不支持主题时返回 null。 */
export function effectiveWatchTheme({ display, config } = {}, chosen) {
  const support = watchThemeSupport({ display, config });
  if (!support) return null;
  if (chosen === undefined || chosen === null || chosen === "") return support.templateDefault;
  return themeIndex(chosen);
}

/** 14 行渲染成「色块 + 序号」，给选择器直接铺。 */
export function watchThemeOptions() {
  return WATCH_THEME_ROWS.map((row, index) => ({
    index,
    label: `主题 ${index}`,
    swatch: rgb222Hex(row[2] ?? 0x30),
    row: row.slice(),
  }));
}
