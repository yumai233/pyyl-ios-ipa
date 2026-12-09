/**
 * FX-153：发布前整合包（封面 + 加密 800 文件夹）。
 *
 * 用户痛点：发布前要分别做「改名 / 文件夹加密(防盗) / 打封面 / 混淆」，
 * 每做一次都要重新发布一次 → 白白占用好几个 COROS 表盘位。
 * 解决：在这些加工里，水印 + 混淆在浏览器本地完成（prepublish.js），
 * 而封面（用户 PNG）与防盗（需要服务端载体）必须走服务端 —— 把它们折进
 * **唯一一次 publishCanonical 之前的字节加工**，于是整条流水线只占用一个 COROS 表盘位。
 *
 * 顺序（与既有路由一致）：
 *   raw 字节 → ① 换封面(replaceCoverInZip) → ② 打防盗(applyAntiTheftZip) → 交回调用方 preparePublishBytes。
 * 注：封面替换与防盗替换都不改 info.json / o_template_id，故 metadata 解析不受顺序影响；
 * 调用方仍应在本函数返回后统一 preparePublishBytes 一次（安全重打包唯一实现）。
 */
import { replaceCoverInZip } from "./CoverReplace.mjs";
import { applyAntiTheftZip } from "./AntiTheft.mjs";
import { loadCarrier } from "./AntiTheftCarrier.mjs";

/**
 * 把「封面」与「防盗 800 文件夹」折进归档字节。
 * @param {Buffer|Uint8Array} bytes 原始归档字节（尚未 repack）
 * @param {{coverPng?:Buffer|Uint8Array|null, antiTheft?:boolean}} [opts]
 * @param {string} dataDir 防盗载体目录根（loadCarrier 需要）
 * @returns {Buffer|Uint8Array} 加工后的字节（未 repack，调用方负责 preparePublishBytes）
 */
export async function applyCoverAndAntiTheft(bytes, opts = {}, dataDir) {
  let out = bytes;
  const coverPng = opts?.coverPng || null;
  const antiTheft = !!opts?.antiTheft;
  if (coverPng) {
    /* 封面：把 ZIP 内全部 watchface_customize.png 替换为用户 PNG（含校验 PNG / ≤5MB）。 */
    const { zip } = replaceCoverInZip(out, coverPng);
    out = zip;
  }
  if (antiTheft) {
    /* 防盗：用「特制 watchface_800x800 载体」整目录替换表盘里的预览目录。 */
    const carrier = await loadCarrier(dataDir);
    if (!carrier.files.length) {
      const e = new Error("尚未配置防盗载体：请先在设置 → 防盗载体（800×800）上传一份载体 ZIP（含 config.txt / AODconfig.txt / background.png / thmb.png）。");
      e.code = "NO_ANTI_THEFT_CARRIER";
      throw e;
    }
    out = applyAntiTheftZip(out, carrier.files).bytes;
  }
  return out;
}
