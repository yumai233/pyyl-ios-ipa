/**
 * Vendored/ported from CorosLink 0.1.80
 * `electron/corosWatchfaceCompiler.ts#prepareLocalWatchfaceZip` (MIT, Copyright (c) 2026 AtoZ).
 *
 * 2026-12-16：App 本地引擎与服务端 BinCompiler 的「最终表盘归档 → 编译器输入」必须与
 * CorosLink 逐字节同口径：
 *   · 只保留 `info.json` + 目标机型 layout 目录 + `watchface_customize.png`；
 *   · `info.json` 写 `m_app = target.layout`，缺失的 `m_preview` 补成 customize / 空串；
 *   · 按文件名 `localeCompare` 排序后用 store ZIP 重打包；
 *   · faceId = sha256(规范化 ZIP).readUInt32LE(0) & 0x3fffffff | 0x40000000。
 * 不是读 config 里的 `[watchface_id]`（CorosLink 编译器本身只接收 options.faceId）。
 */
import { createHash } from "node:crypto";
import { createStoreZip } from "./zipStore.mjs";

/** 计算 CorosLink 规范化 ZIP 的 faceId。 */
export function faceIdOfStoreZip(zip) {
  return ((createHash("sha256").update(zip).digest().readUInt32LE(0) & 0x3fffffff) | 0x40000000) >>> 0;
}

/**
 * @param {Map<string, Uint8Array>|Record<string, Uint8Array>} input 最终归档条目（键=归档内路径）
 * @param {{layout:string; screen:number; label?:string}} target `watchfaceBinTarget(...)`
 * @returns {{files: Map<string, Buffer>, faceId: number, zip: Buffer, target: object}}
 */
export function prepareWatchfaceArchive(input, target) {
  if (!target || !target.layout || !Number(target.screen)) {
    throw new Error("prepareWatchfaceArchive: 缺少目标机型（layout / screen）。");
  }
  const entries = input instanceof Map
    ? input
    : new Map(Object.entries(input && typeof input === "object" ? input : {}).map(([name, data]) => [name, Buffer.from(data || [])]));
  const layout = String(target.layout);
  const configName = `${layout}/config.txt`;
  if (!entries.has(configName)) {
    const label = target.label || layout;
    throw new Error(`This archive has no ${target.screen} × ${target.screen} ${label} layout.`);
  }
  const infoRaw = entries.get("info.json");
  if (!infoRaw) throw new Error("This archive has no info.json.");
  let info;
  try {
    info = JSON.parse(Buffer.from(infoRaw).toString("utf8"));
  } catch {
    throw new Error("Invalid watch face manifest.");
  }
  if (!info || typeof info !== "object" || Array.isArray(info)) throw new Error("Invalid watch face manifest.");
  info.m_app = layout;
  /* COROS's LoadInfo calls strlen on m_preview unchecked; recovered faces may have none. */
  if (typeof info.m_preview !== "string") {
    info.m_preview = entries.has("watchface_customize.png") ? "watchface_customize.png" : "";
  }
  const source = [{name: "info.json", data: Buffer.from(JSON.stringify(info), "utf8")}];
  const wanted = [...entries.keys()]
    .filter((name) => name !== "info.json" && !name.endsWith("/")
      && (name.startsWith(`${layout}/`) || name === "watchface_customize.png"))
    .sort((a, b) => a.localeCompare(b));
  for (const name of wanted) {
    source.push({name, data: Buffer.from(entries.get(name) || [])});
  }
  const zip = createStoreZip(source);
  const faceId = faceIdOfStoreZip(zip);
  return {
    files: new Map(source.map((entry) => [entry.name, entry.data])),
    faceId,
    zip,
    target,
  };
}

export default { prepareWatchfaceArchive, faceIdOfStoreZip };
