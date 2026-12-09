function parseConfig(text) {
  const values = /* @__PURE__ */ new Map();
  /* FX-1496：**带 BOM 的文件第一行会解析丢**（`^\s*\[` 匹配不到 BOM）。
     真实导出里确实出现过 BOM（Windows 工具链常见），而第一行往往是 `[cl_animation_pos]`
     这种关键键 ⇒ 丢掉就等于「动画永远不出现」。
     ⚠ 编译器把 config.txt 按 **latin1** 读（为了不改字节），所以 UTF-8 的 BOM 到这里
     是 `ï»¿`（U+00EF U+00BB U+00BF），不是 U+FEFF —— 两种都要剥。 */
  for (const line of String(text).replace(/^(?:\uFEFF|\u00EF\u00BB\u00BF)/, "").split(/\r?\n/)) {
    const match = line.match(/^\s*\[([^\]]+)\]\s*=(.*)$/);
    if (!match) continue;
    const key = match[1].trim(), value = match[2].trim();
    if (value && !values.has(key)) values.set(key, value);
  }
  return values;
}
function parsePos(value) {
  const digits = value.match(/\d+/g) ?? [];
  if (digits.length < 2) return [0, 0];
  return [Number(digits[0]) | 0, Number(digits[1]) | 0];
}
const H_LEFT = 1, H_CENTER = 2, H_RIGHT = 4, V_TOP = 8, V_CENTER = 16, V_BOTTOM = 32;
function atoi(text) {
  const match = text.match(/^\s*([+-]?\d+)/);
  return match ? Number(match[1]) | 0 : 0;
}
const int16 = (value) => value << 16 >> 16;
function parseRect(value) {
  const parts = value.replace(/^\s*\{|\}\s*$/g, "").split(",");
  const [x0, y0, x1, y1] = [0, 1, 2, 3].map((i) => int16(atoi(parts[i] ?? "")));
  let align = 0;
  if (parts.length > 4) {
    let horizontal = H_CENTER, vertical = V_CENTER;
    for (const token of parts.slice(4).join(",").split("|").map((t) => t.trim().toLowerCase())) {
      if (token === "left") horizontal = H_LEFT;
      else if (token === "hcenter") horizontal = H_CENTER;
      else if (token === "right") horizontal = H_RIGHT;
      else if (token === "top") vertical = V_TOP;
      else if (token === "vcenter") vertical = V_CENTER;
      else if (token === "bottom") vertical = V_BOTTOM;
    }
    align = horizontal | vertical;
  }
  return { x0, y0, x1, y1, align };
}
function parseNumber(value) {
  return /^\s*0x/i.test(value) ? parseInt(value.trim().slice(2), 16) || 0 : atoi(value);
}
function rgb222(color) {
  const channel = (shift) => Math.round((color >> shift & 255) * 3 / 255);
  return channel(16) << 4 | channel(8) << 2 | channel(0);
}
function configPath(value) {
  return value.replace(/\\/g, "/").replace(/^\/+/, "");
}
export {
  configPath,
  parseConfig,
  parseNumber,
  parsePos,
  parseRect,
  rgb222
};
