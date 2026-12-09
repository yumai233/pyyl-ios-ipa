/* ============================================================
   LunarDate — CLINK-G25：农历日期的证据边界
   ------------------------------------------------------------
   G02 §1 确证了**槽位键**：
     chinese_lunar_{year,month,day}_{rect,icon_dir}（23 / 13 / 30 帧）
     + 繁体孪生 chinese_tw_lunar_*；rect 宽度 = 帧宽 × 3 / 1.5 / 1。
   但本机 **没有**可发布的农历素材/原厂样例（FX-1234 / G10 复扫 624 个归档）：
     · 含 lunar 的 config 键：0；
     · 农历命名的 PNG：0；
     · 23/13/30 帧字形目录：0；
     · chinese_lunar_* / chinese_tw_lunar_* 非空值：0。
   另外 `lunar_date_rect` 的语义 UNKNOWN（CorosLink 自己只写 chinese_lunar_*_rect）。
   ⇒ 没有帧就不能产出可安装包；本轮 **BLOCKED**，只做预览占位，不写任何假键。
   ============================================================ */

export const LUNAR_DATE = Object.freeze({
  status: "BLOCKED",
  component: "lunar",
  previewText: "农历（预览占位）",
  frames: Object.freeze({ year: 23, month: 13, day: 30 }),
  keys: Object.freeze([
    "chinese_lunar_year_rect", "chinese_lunar_year_icon_dir",
    "chinese_lunar_month_rect", "chinese_lunar_month_icon_dir",
    "chinese_lunar_day_rect", "chinese_lunar_day_icon_dir",
    "chinese_tw_lunar_year_rect", "chinese_tw_lunar_year_icon_dir",
    "chinese_tw_lunar_month_rect", "chinese_tw_lunar_month_icon_dir",
    "chinese_tw_lunar_day_rect", "chinese_tw_lunar_day_icon_dir",
  ]),
  missingEvidence: Object.freeze([
    "23 + 13 + 30 帧农历字形（简体/繁体各一套）",
    "原厂中文表盘里非空的 chinese_lunar_* / chinese_tw_lunar_* 取值",
    "lunar_date_rect 的语义（我们的字段表有，但没有写入证据）",
    "真机确认：闰月第 13 帧、3 / 1.5 / 1 帧宽排布、非中文语言不显示",
  ]),
  reason: "键在 G02 §1 已确证，但本机 624 个归档里农历键 0、农历 PNG 0、23/13/30 帧目录 0；没有帧就产不出可安装包，也不能用系统字体现渲染冒充。故只做预览占位（previewOnly），不写 chinese_lunar_* / lunar_date_rect。",
});

/** 给预览占位用的纯文本内容；不是真实农历日期，避免冒充动态农历。 */
export function lunarPreviewText() {
  return LUNAR_DATE.previewText;
}
