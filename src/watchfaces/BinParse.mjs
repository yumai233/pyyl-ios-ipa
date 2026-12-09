/**
 * BinParse —— FX-84：解析 COROS 表盘 .bin 文件（忠实移植 CorosLink 的判定逻辑）
 * ---------------------------------------------------------------------------
 * CorosLink 里的 .bin 实际分两类（这是定位源码后确认的事实，不是猜测）：
 *
 *   1) DIY 模板包：本质就是 ZIP（PK\x03\x04 头）。CorosLink 在线拉取官方表盘时，
 *      若下载到的是 PK 头就存成 .zip/.dat，可编辑。
 *
 *   2) `614A` 已编译表盘：手表上运行的只读固件二进制（18 字节头 + payload）。
 *      CorosLink 对它只能做三件事：
 *        a. 校验 18 字节头部 + payload CRC16（"可读形式"）
 *        b. 蓝牙直刷到手表（且默认禁用 —— DIRECT_TRANSFER_ENABLED = false）
 *        c. 仅对两款特定公开表盘（MULTIDATA ELEV / BLOCK3）做哈希锁定的有限打补丁
 *      它**无法**把 614A 反编译成可编辑 ZIP —— 本工具也绝不假装能做到。
 *
 * 本模块只做"本地可安全验证"的部分：类型识别 + 614A 头/CRC 校验。
 * 蓝牙 SFT 传输、官方分享链接拉取不在 Web 工具职责内（需移动端会话 / 蓝牙 GATT）。
 *
 * 移植自 CorosLink `corosRawWatchfaceTransfer.ts` 的 `crc16CcittFalse` 与
 * `inspectCorosRawWatchfaceBin`，逐字节对齐其算法（CRC-16/CCITT-FALSE）。
 */
const LEGACY_HEADER_BYTES = 0x12;
const LEGACY_MAGIC = [0x36, 0x31, 0x34, 0x41]; // "614A"
import { parseCorosFaceMagic as parseBuiltinCorosFaceMagic } from "../lib/coros-bin-layout.mjs";

const DEFAULT_BIN_RULES = { schema: "coros-bin-rules", schemaVersion: 1, magics: [] };
let activeBinRules = DEFAULT_BIN_RULES;
export function setBinParserRules(rules) {
  if (!rules || rules.schema !== "coros-bin-rules" || rules.schemaVersion !== 1 || !Array.isArray(rules.magics)) throw new TypeError("BIN 解析规则 schema 无效。");
  activeBinRules = { ...rules, magics: rules.magics.map((r) => ({ magic: String(r.magic), size: Number(r.size), variant: String(r.variant) })) };
}
export function resetBinParserRules() { activeBinRules = DEFAULT_BIN_RULES; }
export function currentBinParserRules() { return activeBinRules; }
function parseCorosFaceMagic(magic, rules = activeBinRules) {
  const override = rules.magics.find((r) => r.magic === magic);
  return override ? { size: override.size, variant: override.variant } : parseBuiltinCorosFaceMagic(magic);
}

function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (Buffer.isBuffer(input)) return new Uint8Array(input);
  if (Array.isArray(input)) return Uint8Array.from(input);
  throw new TypeError("BinParse 需要字节序列（Uint8Array / Buffer / number[]）。");
}
function readUint32Le(bytes, offset) {
  return (
    (bytes[offset] | 0) |
    ((bytes[offset + 1] | 0) << 8) |
    ((bytes[offset + 2] | 0) << 16) |
    ((bytes[offset + 3] | 0) * 0x1000000)
  ) >>> 0;
}
function readInt32Le(bytes, offset) {
  const value = readUint32Le(bytes, offset);
  return value > 0x7fffffff ? value - 0x100000000 : value;
}

/** CRC-16/CCITT-FALSE（与 CorosLink `crc16CcittFalse` 逐位一致）。 */
export function crc16CcittFalse(bytes) {
  const data = toBytes(bytes);
  let crc = 0xffff;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i] << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc >>> 0;
}

/**
 * 校验 614A 已编译表盘的 18 字节头部：魔数 + 声明 payload 长度@8 + payload CRC16@12-13。
 * 通过则返回结构化报告；失败抛错（错误信息与 CorosLink 措辞一致）。
 */
export function inspectCorosRawWatchfaceBin(rawBytes) {
  const bytes = toBytes(rawBytes);
  if (bytes.length < LEGACY_HEADER_BYTES) {
    throw new Error("BIN 小于 614A 头（18 字节），无法识别为已编译表盘。");
  }
  for (let i = 0; i < LEGACY_MAGIC.length; i++) {
    if (bytes[i] !== LEGACY_MAGIC[i]) {
      throw new Error("不是 614A 编译表盘（魔数 614A 不匹配）。");
    }
  }
  const declaredPayloadBytes = readUint32Le(bytes, 8);
  const actualPayload = bytes.length - LEGACY_HEADER_BYTES;
  if (declaredPayloadBytes !== actualPayload) {
    throw new Error(
      `614A 头声明 payload=${declaredPayloadBytes} 字节，但文件实际 payload=${actualPayload} 字节（可能截断或拼接错误）。`
    );
  }
  const payloadCrc16 = (bytes[12] | 0) | ((bytes[13] | 0) << 8);
  const calculated = crc16CcittFalse(bytes.subarray(LEGACY_HEADER_BYTES));
  if (payloadCrc16 !== calculated) {
    throw new Error(
      `614A payload CRC 校验失败（头部标记 0x${payloadCrc16.toString(16).padStart(4, "0")}，实算 0x${calculated.toString(16).padStart(4, "0")}）。`
    );
  }
  return {
    watchFaceId: readInt32Le(bytes, 4),
    sizeBytes: bytes.length,
    declaredPayloadBytes,
    payloadCrc16,
    fullFileCrc16: crc16CcittFalse(bytes),
    crcValid: true,
  };
}

/**
 * 三态识别：DIY 模板包 / 已编译 / 未知。
 *  - diy-zip       ：PK\x03\x04（0x50 0x4b 0x03 0x04）头 —— 本质 ZIP，可转编辑
 *  - compiled-614a ：前 4 字节是任意 COROS 编译魔数（614A=416px / 062R=260px / 093A=390px …）。
 *                    CorosLink 0.1.43 已能把这类已编译表盘恢复成可编辑 ZIP（见 coros-bin-recover）。
 *  - unknown       ：两者皆非
 */
export function inspectBin(bytes, options = {}) {
  const b = toBytes(bytes);
  const rules = options.rules || activeBinRules;
  const isPk = b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
  if (isPk) return { kind: "diy-zip", canEdit: true };
  const magic = b.length >= 4 ? Buffer.from(b.subarray(0, 4)).toString("latin1") : "";
  const rule = rules.magics.find((r) => r.magic === magic);
  const face = rule ? { size: Number(rule.size), variant: String(rule.variant) } : parseCorosFaceMagic(magic, rules);
  if (face) {
    let report = null;
    let error = null;
    try {
      report = inspectCorosRawWatchfaceBin(b);
    } catch (e) {
      error = e.message; // 非 614A 布局的魔数过不了 18 字节头 CRC 校验属正常，不影响识别
    }
    return { kind: "compiled-614a", canEdit: false, magic, screen: face, report, error };
  }
  return { kind: "unknown", canEdit: false };
}

/** 仅做类型识别（不触发 614A 完整性校验），用于前端快速分支。 */
export function detectBinKind(bytes) {
  return inspectBin(bytes).kind;
}
