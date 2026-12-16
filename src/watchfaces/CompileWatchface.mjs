/* WatchfaceCompiler.mjs — 编译链唯一入口（在 CorosLink clink 编译器之前做输入安全归一）。
 *
 * FX-2626：旧链曾修过（现由本入口统一处理）「config 文件带 UTF-8 BOM 时第一行键被解析丢掉」
 * （真实导出出现过 BOM）。vendor 的 clink compiler 逐字节保持上游原文；这里在进入
 * 编译器前只剥掉 config/AODconfig 的 3 字节 BOM，其余条目与字节原样透传。
 * 无 BOM 的输入与直接调用 clink compileWatchface 逐字节一致。
 */
import { compileWatchface as clinkCompile } from "./clink/compiler.mjs";

export function compileWatchface(files, options) {
  let cleaned = files;
  for (const [name, data] of files || []) {
    if (!/(?:^|\/)(?:AOD)?config\.txt$/i.test(String(name))) continue;
    const buf = Buffer.from(data);
    if (buf.length < 3 || buf[0] !== 0xef || buf[1] !== 0xbb || buf[2] !== 0xbf) continue;
    if (cleaned === files) cleaned = new Map(files);
    cleaned.set(name, buf.subarray(3));
  }
  return clinkCompile(cleaned, options);
}

export { WatchfaceCompileError, ANIMATION_KEYS, MAX_ANIMATION_FRAMES, PACE_PRO_BIN, parseAnimationDelays } from "./clink/compiler.mjs";
export default { compileWatchface };
