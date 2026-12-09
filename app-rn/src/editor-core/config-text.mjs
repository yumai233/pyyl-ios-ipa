/* ============================================================
   editor-core/config-text.mjs — 配置文本层（A 层 passthrough 的唯一入口）
   ------------------------------------------------------------
   真源：`src/watchfaces/clink/archiveConfig.mjs`（C-LINK 0.2.0 config.ts 逐字移植）。
   本文件只做**索引与差异**，不重写任何改写规则（改写仍走 applyCorosWatchfaceConfigOverrides），
   所以「注释 / 顺序 / CRLF / 重复声明」的保真性由上游那一份决定，这里不会长出第二套。

   为什么单独一层：完整模式里绝大多数键没有专属 UI，但用户可能直接改原始值；
   必须能「读出一行 → 改这一行 → 其它字节不变」。UI 只准通过这里的 get/set。
   ============================================================ */
import {
  COROS_CONFIG_DELETE_VALUE,
  applyCorosWatchfaceConfigOverrides,
  parseCorosWatchfaceConfig,
} from "../../../src/watchfaces/clink/archiveConfig.mjs";

export { COROS_CONFIG_DELETE_VALUE, applyCorosWatchfaceConfigOverrides, parseCorosWatchfaceConfig };

/** `watchface_390x390/config.txt` 与 `.../AODconfig.txt`（大小写不敏感，C-LINK 同）。 */
export const CONFIG_PATH_RE = /^watchface_\d{3,4}x\d{3,4}\/(?:AOD)?config\.txt$/i;
/** 只认 config / AODconfig（用于遍历包内文本）。 */
export const ANY_CONFIG_PATH_RE = /(^|\/)(AOD)?config\.txt$/i;

/** 一行在原文里的位置与数值（只读；写仍交给上游 apply）。 */
export function configLineIndex(text) {
  const index = new Map();
  const lines = String(text ?? "").split(/\r?\n/);
  lines.forEach((line, i) => {
    const match = line.match(/^\s*\[([^\]]+)\]\s*=\s*(.*?)\s*$/);
    if (!match) return;
    const list = index.get(match[1]) ?? [];
    list.push({ line: i, value: match[2] });
    index.set(match[1], list);
  });
  return index;
}

/** 文本里出现的键（顺序 = 首次出现顺序，重复声明只留一次）。 */
export function configKeysInText(text) {
  const out = [];
  const seen = new Set();
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const match = line.match(/^\s*\[([^\]]+)\]\s*=/);
    if (!match || seen.has(match[1])) continue;
    seen.add(match[1]);
    out.push(match[1]);
  }
  return out;
}

/** 行式改写：只对点名键应用 value；value === null ⇒ 删行（C-LINK 的 DELETE 语义）。 */
export function applyConfigEdits(text, edits) {
  const overrides = {};
  for (const [key, value] of edits) overrides[key] = value === null ? COROS_CONFIG_DELETE_VALUE : String(value);
  if (!Object.keys(overrides).length) return text;
  return applyCorosWatchfaceConfigOverrides(text, overrides);
}

/** 逐行 diff（测试与「最小差异报告」用）：返回 {changed:[{key,before,after}]}。 */
export function diffConfigText(before, after) {
  const left = parseCorosWatchfaceConfig(before);
  const right = parseCorosWatchfaceConfig(after);
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  const changed = [];
  for (const key of keys) {
    if (left[key] !== right[key]) changed.push({ key, before: left[key] ?? null, after: right[key] ?? null });
  }
  return { changed, identical: before === after };
}

/** 值语法分类（给 UI 选控件；与固件语法一一对应，不看键名也能工作）。 */
export function valueShapeOf(value) {
  const text = String(value ?? "").trim();
  if (/^\{-?\d+\s*,\s*-?\d+\}$/.test(text)) return "point";
  if (/^\{-?\d+\s*,\s*-?\d+\s*,\s*-?\d+\s*,\s*-?\d+\}$/.test(text)) return "rect";
  if (/^#[0-9a-f]{6}$/i.test(text)) return "color";
  if (/^-?\d+(\.\d+)?$/.test(text)) return "number";
  if (/^\d+(,\d+)*$/.test(text)) return "numberList";
  return "text";
}
