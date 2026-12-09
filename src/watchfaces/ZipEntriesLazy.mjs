/**
 * FX-1626（S12 / B04）：**按需解压**的 ZIP 条目视图（扫描专用）。
 *
 * 为什么需要：`readZipEntries` 会把**所有**条目一次解压成 Buffer 数组。
 * 用户端/后台的「扫描尺寸」只需要**图片条目**的几十字节文件头，
 * 一个 30MB 的包（大量 padding / 大图）就会白白多占 ≈30MB（实测见 `docs/ZIP-MEMORY-B04.md`）。
 *
 * 形态：`listZipEntries` 只读中央目录（零解压），`data` 是 getter ——
 * 只有真正访问时（`inspectZipEntries` 对图片调用 `imageSizeOf`）才解压**那一条**，用完即弃。
 * 接口与 `readZipEntries` 的产物兼容（`name` / `data`），所以 `scanZipEntries` 一个字不用改。
 *
 * ⚠ 语义没有放宽：CRC 仍逐条校验（`readZipEntryData` → `extractEntry`），
 *    坏条目会抛 `ZipFormatError`，调用方照旧把它转成 `ZIP_UNREADABLE`。
 * ⚠ 不缓存解压结果：缓存等于把"按需"又变回"全量"，峰值会原样回来。
 */
import { listZipEntries, readZipEntryData } from "../backup/ZipReader.mjs";

export function lazyZipEntries(zipBytes) {
  const list = listZipEntries(zipBytes);
  return list.map((entry) => ({
    name: entry.name,
    size: entry.size,
    compressedSize: entry.compressedSize,
    method: entry.method,
    get data() {
      return readZipEntryData(zipBytes, entry);
    },
  }));
}
