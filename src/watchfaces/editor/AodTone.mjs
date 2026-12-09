/* ============================================================
   FX-1644（S30）· AOD 压暗的唯一真源
   ------------------------------------------------------------
   发布编译、主画布息屏预览、导出预览三处必须同一个因子：
     · 编译：AOD 文字/颜色按 0.55 压暗（导入稿自带 AOD 字模/显式颜色除外）；
     · 主预览：盖一层黑（alpha = 1 - 0.55 = 0.45），不是 0.55 黑；
     · 导出预览：以前根本没盖，导致和真机一样亮 —— 本单修掉。
   两条豁免（与编译一致）：
     ① 导入稿 `importMeta.sourceConfig.aodText` 有源包 AOD 字模/颜色 ⇒ 预览不再二次压暗；
     ② `modeOverrides.aod.components[].style.color` 显式给了颜色的层 ⇒ 编译不压，
        预览也要把它们从压暗层里“挖回来”（用 overlay 前快照 + 组件盒裁剪还原）。
   ============================================================ */
export const AOD_DIM_FACTOR = 0.55;
/** 黑底叠层的 alpha：把亮度乘 0.55 ⇒ 黑占 0.45。 */
export const AOD_PREVIEW_OVERLAY_ALPHA = 0.45;

/** 导入稿自带 AOD 字模/颜色 ⇒ 预览不再盖整层黑。 */
export function aodPreviewNeedsDim(design) {
  return !design?.importMeta?.sourceConfig?.aodText;
}

/** 显式给了 AOD 颜色的组件 id（与编译端 `aodExplicitColor` 同一判据）。 */
export function aodExplicitColorIds(design) {
  const list = Array.isArray(design?.modeOverrides?.aod?.components) ? design.modeOverrides.aod.components : [];
  return new Set(list
    .filter((item) => item && typeof item.id === "string" && /^#[0-9a-f]{6}$/i.test(String(item.style?.color || "")))
    .map((item) => String(item.id)));
}
