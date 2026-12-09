/* ============================================================
   FX-1276 · 编译后预览的载荷整理（服务端专用）
   ------------------------------------------------------------
   输入：编译链产出的 ZIP 字节（`compileDesignPackageToCoros().bytes`）
   输出：只含预览需要的底图 dataURL + 元信息；**不落盘、不返回 ZIP**。
   之前这段逻辑内联在 server.mjs 的 previewOnly 分支里，异常会冒成 500 HTML；
   现在收成一个可单测的纯函数（异常由调用方转成 JSON 错误）。
   ============================================================ */
import { listZipEntries, readZipEntryBytes } from "../backup/ZipReader.mjs";

const TARGET_BG_RE = /^watchface_\d+x\d+\/background\.png$/;
const TARGET_AOD_RE = /^watchface_\d+x\d+\/AODbg\.png$/;
const TARGET_CONFIG_RE = /^watchface_\d+x\d+\/config\.txt$/;

export function compiledPreviewPayload(bytes, { screen = 0, warnings = [], sha256 = "" } = {}) {
  const names = listZipEntries(bytes).map((entry) => String(entry?.name || ""));
  const targetBg = names.find((name) => TARGET_BG_RE.test(name)) || "";
  const targetAod = names.find((name) => TARGET_AOD_RE.test(name)) || "";
  const targetConfig = names.find((name) => TARGET_CONFIG_RE.test(name)) || "";
  const resolvedScreen = Number((targetBg.match(/watchface_(\d+)x\d+\//) || [])[1])
    || Number(screen) || 0;
  const toDataUrl = (name) => {
    if (!name) return null;
    const data = readZipEntryBytes(bytes, name);
    return data && data.length ? `data:image/png;base64,${Buffer.from(data).toString("base64")}` : null;
  };
  return {
    ok: true,
    previewOnly: true,
    screen: resolvedScreen,
    width: resolvedScreen,
    height: resolvedScreen,
    backgroundPng: toDataUrl(targetBg),
    aodPng: toDataUrl(targetAod),
    hasAod: Boolean(targetAod),
    configEntry: targetConfig,
    entries: names.length,
    warnings: Array.isArray(warnings) ? warnings.map(String) : [],
    sha256: String(sha256 || ""),
  };
}
