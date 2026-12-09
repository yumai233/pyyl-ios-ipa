/* ============================================================
   EditorFontStyles —— FX-1230：字体风格组（运动 / 圆体 / 等宽 / 衬线）
   ------------------------------------------------------------
   Link 的字体页先给四张风格缩略图（运动 / 圆体 / 等宽 / 衬线），再给字重/尺寸。
   我们不用第三方字体文件，只用**系统字族**做四套风格；官方位图字体仍走官方字体库。
   这里的映射是**唯一一份**：下拉选项也从它生成，避免“缩略图一套、下拉另一套”。
   ============================================================ */
export const FONT_STYLE_GROUPS = [
  {
    id: "sport",
    label: "运动",
    family: "\"Arial Black\", Impact, \"PingFang SC\", \"Microsoft YaHei\", sans-serif",
  },
  {
    id: "round",
    label: "圆体",
    family: "\"Arial Rounded MT Bold\", \"Yuanti SC\", \"Hiragino Maru Gothic ProN\", \"PingFang SC\", sans-serif",
  },
  {
    id: "mono",
    label: "等宽",
    family: "\"SF Mono\", Menlo, Consolas, \"Courier New\", monospace",
  },
  {
    id: "serif",
    label: "衬线",
    family: "Georgia, \"Songti SC\", \"SimSun\", \"Times New Roman\", serif",
  },
];

export const TEMPLATE_FONT_CHOICE = { id: "", label: "跟随源模板（官方字模）" };
export const SYSTEM_FONT_CHOICE = { id: "-apple-system, \"PingFang SC\", \"Microsoft YaHei\", sans-serif", label: "系统黑体" };

/** 下拉选项：模板 + 四组风格 + 系统黑体（本机上传的字体由壳层再拼进去）。 */
export const FONT_CHOICES = [
  TEMPLATE_FONT_CHOICE,
  ...FONT_STYLE_GROUPS.map((group) => ({ id: group.family, label: group.label, groupId: group.id })),
  SYSTEM_FONT_CHOICE,
];

/** 当前 fontFamily 属于哪一组风格（不属于就返回 null）。 */
export function fontStyleOf(fontFamily) {
  const family = String(fontFamily || "");
  if (!family) return null;
  return FONT_STYLE_GROUPS.find((group) => group.family === family) || null;
}
