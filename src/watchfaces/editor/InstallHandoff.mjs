/**
 * InstallHandoff.mjs — 安装交接的共享纯逻辑（第 16 轮，严格 V2）。
 *
 * 供两端共用：
 *   · App（app-rn）：app-rn/src/ble/transport.ts / features/install/* 调用；
 *   · Node 取证/测试：tools/link-v2-round16-*.mjs 直接 import 本文件。
 *
 * 这里只放纯函数（不碰 RN / 文件系统 / 网络）：
 *   1. 安装前「表盘 BIN 是否属于这只手表」的校验（机型支持 + 魔数 + 长度/CRC + 布局头）；
 *   2. 槽位清单按机型解码（只有 PACE Pro 把 5 槽补齐成 10 槽，对齐 C-LINK watchSlots.ts）；
 *   3. 安装目标槽选择（空槽/覆盖确认/槽位变化保护，对齐 watchSlots.ts selectWatchfaceSlot）；
 *   4. 传输计划（HF 文件封装 + 4096 分块头 + 净载荷切块），平台层只负责把字节写出去；
 *   5. 下载包 → 草稿的稳定键（不得截断碰撞）、已有编辑稿保护判据；
 *   6. 缓存交接校验（编译目标/摘要/旧缓存）；
 *   7. 失败分类（取消 / 超时 / 断线 / 机型不符 / 缓存过期 / 未确认 / 其他失败）。
 */
import {stableHash} from './ResourceResolver.mjs';
import {
  BLOCK_BYTES,
  FILE_INDEX,
  crc16Ccitt,
  decodeInventory,
  encodeBlockHeader,
  encodeWatchfaceFile,
  readU16LE,
  readU32LE,
} from '../../web/components/ble-protocol.js';

export const EMPTY_SLOT = 0xffffffff;
export const PACKAGE_META_VERSION = 'r4-archive-v1';
/** R4（INK-031247）：本机安装缓存只认「COROS 成品归档 → BIN」这一条链；旧设计源包缓存一律不命中。 */
export const INSTALL_CACHE_FORMAT = 'coros-archive-v1';
export const WATCHFACE_COMPILER_VERSION = 'clink-0.2.0-clink.12-r4';
export const IMPORT_DRAFT_META_KEY = 'install:draft:import-meta';
export const PACKAGE_META_PREFIX = 'package:meta:';
export const LEGACY_PACKAGE_TARGET_PREFIX = 'package:target:';

export const INSTALL_VERIFICATION = Object.freeze({
  INVENTORY: 'inventory-id',
  TRANSFER_ONLY: 'transfer-acknowledged',
});

export function handoffError(code, message) {
  const error = new Error(message);
  error.name = 'InstallHandoffError';
  error.code = code;
  return error;
}

/** 与 watchfaceTargets.watchfaceBinTarget 同式：屏幕尺寸反转 + 显示变体字母。 */
export function magicForWatch(watch) {
  const size = String(watch?.screen ?? watch?.width ?? '');
  const variant = watch?.mip || watch?.display === 'mip' ? 'R' : 'A';
  return size.split('').reverse().join('') + variant;
}

function latin1(bytes, from, to) {
  let s = '';
  for (let i = from; i < to && i < bytes.length; i += 1) s += String.fromCharCode(bytes[i] & 0xff);
  return s;
}

/**
 * 纯 Uint8Array 版布局头检查（对齐 C-LINK corosBinLayout.ts readLayoutHeaders 的核心判据）：
 * 普通布局头在 0 偏移、AOD 头偏移在 0x322 指向；头里魔数必须与文件头相同，头长度在 0x340..0x2000 且不越界。
 * 不依赖 Node Buffer（Hermes 没有 Buffer）。
 */
export function readLayoutHeadersPure(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const MIN_HEADER = 0x340;
  const MAX_HEADER = 0x2000;
  const magic = bytes.length >= 4 ? latin1(bytes, 0, 4) : '';
  const m = /^(\d)(\d)(\d)([AR])$/.exec(magic);
  const size = m ? Number(`${m[3]}${m[2]}${m[1]}`) : 0;
  if (!m || size < 200 || size > 800) throw handoffError('BLE_BIN_INVALID', `BIN 表盘魔数不合法（${magic.replace(/[^ -~]/g, '?')}）`);
  const header = (offset, mode) => {
    if (offset < 0 || offset + MIN_HEADER > bytes.length) {
      throw handoffError('BLE_BIN_INVALID', `BIN 的 ${mode} 布局头位置不合法（0x${offset.toString(16)}）`);
    }
    if (latin1(bytes, offset, offset + 4) !== magic) {
      throw handoffError('BLE_BIN_INVALID', `BIN 的 ${mode} 布局头魔数不匹配（0x${offset.toString(16)}）`);
    }
    const declared = readU16LE(bytes, offset + 0x138);
    const length = declared || (mode === 'normal' ? readU32LE(bytes, offset + 0x1a) : 0);
    if (length < MIN_HEADER || length > MAX_HEADER) {
      throw handoffError('BLE_BIN_INVALID', `BIN 的 ${mode} 布局头长度不合法（0x${length.toString(16)}）`);
    }
    if (offset + length > bytes.length) {
      throw handoffError('BLE_BIN_INVALID', `BIN 的 ${mode} 布局被截断（需要 ${offset + length} 字节，实际 ${bytes.length}）`);
    }
    return {mode, offset, length, magic, width: size, height: size, variant: m[4]};
  };
  const normal = header(0, 'normal');
  const aodOffset = normal.length >= 0x326 ? readU32LE(bytes, 0x322) : 0;
  if (!aodOffset) return [normal];
  if (aodOffset < normal.length) throw handoffError('BLE_BIN_INVALID', 'BIN 的 AOD 布局头与普通布局头重叠');
  return [normal, header(aodOffset, 'aod')];
}

/**
 * 安装前校验（对齐 C-LINK faces.ts requireInstallable + protocol.ts encodeFaceFile）：
 *   · 机型必须能识别（不认识的表拒绝安装，绝不"通用放行"）；
 *   · BIN 魔数必须等于这只手表的魔数（错型号在写任何数据前拒绝）；
 *   · 体积 / 长度 / CRC16 / faceId / 布局头都合法。
 */
export function assertWatchfaceForInstall(bin, watch) {
  if (!watch || !watch.id) {
    throw handoffError('BLE_MODEL_UNSUPPORTED', '无法识别这只手表的型号，已拒绝写入表盘 BIN；请确认型号后重试。');
  }
  const bytes = bin instanceof Uint8Array ? bin : new Uint8Array(bin);
  const expected = magicForWatch(watch);
  const actual = bytes.length >= 4 ? latin1(bytes, 0, 4) : '';
  if (actual !== expected) {
    throw handoffError(
      'BLE_BIN_WRONG_MODEL',
      `这个安装包不是给当前手表（${watch.label || watch.id}）的：BIN 魔数 ${actual.replace(/[^ -~]/g, '?') || '空'}，这只手表需要 ${expected}。请返回重新生成安装包。`,
    );
  }
  if (bytes.length < 0x340 || bytes.length + 16 > 0x320000) {
    throw handoffError('BLE_BIN_INVALID', `BIN 体积不合法：${bytes.length} 字节`);
  }
  const storedLen = readU32LE(bytes, 8);
  const storedCrc = readU16LE(bytes, 12);
  if (storedLen !== bytes.length - 18 || storedCrc !== crc16Ccitt(bytes, 18, bytes.length - 18)) {
    throw handoffError('BLE_BIN_INVALID', 'BIN 长度字段或 CRC16 校验不通过');
  }
  const faceId = readU32LE(bytes, 4);
  if (faceId === EMPTY_SLOT) throw handoffError('BLE_BIN_INVALID', 'BIN 的 faceId 无效');
  const headers = readLayoutHeadersPure(bytes);
  return {magic: actual, faceId, bodyBytes: bytes.length, fileBytes: bytes.length + 16, headers};
}

/** 只有 PACE Pro 的槽位清单允许 5→10 补齐；其他手表只认它实际报告的槽位（watchSlots.ts parseFaceList）。 */
export function decodeSlotsForModel(payload, modelId, decoder = decodeInventory) {
  const padsToTen = String(modelId || '') === 'pace-pro';
  return decoder(payload, padsToTen);
}

/** 对齐 watchSlots.ts selectWatchfaceSlot：槽位范围 / 预期 faceId / 覆盖确认。 */
export function chooseInstallSlot(slots, request = {}) {
  const list = (slots || []).map(id => Number(id) >>> 0);
  const hasTarget = request.replaceSlot !== undefined && request.replaceSlot !== null;
  const replaceSlot = request.replaceSlot;
  if (hasTarget) {
    if (!Number.isInteger(replaceSlot) || replaceSlot < 0 || replaceSlot > 9 || replaceSlot >= list.length) {
      throw handoffError('BLE_SLOT_INVALID', `槽位 ${String(replaceSlot)} 不存在或无效（手表只报告了 ${list.length} 个槽位）。`);
    }
    const current = list[replaceSlot];
    const expected = request.expectedFaceId === undefined
      ? current
      : (request.expectedFaceId === null ? EMPTY_SLOT : (Number(request.expectedFaceId) >>> 0));
    if (current !== expected) {
      throw handoffError('BLE_SLOT_CHANGED', `槽位 ${replaceSlot + 1} 的表盘在安装前变了，请刷新槽位后重新选择。`);
    }
    if (current !== EMPTY_SLOT && request.replaceExisting !== true) {
      throw handoffError('BLE_REPLACE_REQUIRED', `槽位 ${replaceSlot + 1} 已有表盘，请先确认覆盖再安装。`);
    }
    return {slot: replaceSlot, expectedFaceId: expected, replaceExisting: current !== EMPTY_SLOT};
  }
  if (list.length < 1 || list.length > 10) throw handoffError('BLE_SLOT_INVALID', '槽位清单无效。');
  const empty = list.indexOf(EMPTY_SLOT);
  if (empty < 0) throw handoffError('BLE_NO_SLOT', '手表上没有空槽位，请先选一个要覆盖的槽位。');
  return {slot: empty, expectedFaceId: EMPTY_SLOT, replaceExisting: false};
}

/**
 * 传输计划（对齐 C-LINK watchSlots.ts installPlan）：
 *   netPayload = 编译产物 BIN（不改一个字节）；
 *   wrapper    = HF 文件封装（encodeWatchfaceFile，16B 文件头 + BIN）；
 *   blocks     = 每块 4096 字节 + 21B 块头（offset/total/slot）。
 */
export function buildInstallPlan(bin, watch, slot) {
  const checked = assertWatchfaceForInstall(bin, watch);
  if (!(Number.isInteger(slot) && slot >= 0 && slot <= 9)) {
    throw handoffError('BLE_NO_SLOT', `槽位不合法：${slot}`);
  }
  const encoded = encodeWatchfaceFile(bin);
  const file = encoded.file;
  const blocks = [];
  for (let offset = 0; offset < file.length; offset += BLOCK_BYTES) {
    const block = file.subarray(offset, Math.min(offset + BLOCK_BYTES, file.length));
    const header = encodeBlockHeader(block, offset, file.length, slot);
    blocks.push({index: blocks.length, offset, length: block.length, header, block});
  }
  return {
    slot,
    magic: checked.magic,
    faceId: encoded.faceId,
    netPayload: bin instanceof Uint8Array ? bin : new Uint8Array(bin),
    netBytes: checked.bodyBytes,
    file,
    fileBytes: file.length,
    blockCount: blocks.length,
    blocks,
    fileIndex: FILE_INDEX,
  };
}

/** 下载包 → 草稿 id：前缀只留可读片段，全量 key 用 64bit 稳定哈希兜底，避免 80 字符截断碰撞。 */
export function draftIdForSourceKey(key) {
  const raw = String(key ?? '');
  const safe = raw.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 24) || 'design';
  return `dl-${safe}-${stableHash(raw)}`;
}

export function designFingerprint(design) {
  return stableHash(JSON.stringify(design ?? null));
}

export function forkDraftId(baseId, n) {
  return n <= 1 ? baseId : `${baseId}-${n}`;
}

/** 现有草稿是否仍是导入时的原样（只有原样才允许被同一 key 的下一次下载原地更新）。 */
export function isImportMetaCurrent(meta, sourceKey, existingFingerprint) {
  return Boolean(
    meta &&
      String(meta.sourceKey ?? '') === String(sourceKey ?? '') &&
      String(meta.designFingerprint ?? '') === String(existingFingerprint ?? '') &&
      String(meta.designFingerprint ?? '') !== '',
  );
}

/** 缓存包元数据（编译产物/目标机型/摘要/字节数/版本）——所有写 package 的入口共用同一形状。 */
export function buildPackageMeta({id, key, targetId, bytes, sha256, sourceSha256 = '', savedAt, archiveSha256 = '', compilerVersion = WATCHFACE_COMPILER_VERSION, preferSourceScreen = 0}) {
  return {
    version: PACKAGE_META_VERSION,
    format: INSTALL_CACHE_FORMAT,
    id: String(id || ''),
    key: String(key || ''),
    targetId: String(targetId || ''),
    sha256: String(sha256 || ''),
    byteLength: bytes?.length ?? 0,
    sourceSha256: String(sourceSha256 || ''),
    archiveSha256: String(archiveSha256 || sourceSha256 || ''),
    compilerVersion: String(compilerVersion || ''),
    preferSourceScreen: Math.max(0, Math.floor(Number(preferSourceScreen) || 0)),
    savedAt: savedAt || new Date().toISOString(),
  };
}

/**
 * 缓存交接校验：编译目标必须等于当前连接手表；缓存里的字节摘要必须等于元数据摘要。
 * meta 缺省（旧缓存）时仍用旧 package:target 值做目标校验；摘要校验只在 meta 存在时做。
 */
export function verifyCacheHandoff({meta, legacyTarget = '', currentTargetId, bytes, sha256}) {
  const digest = String(sha256 || '');
  /* R4（INK-031247）：本机缓存必须是「COROS 成品归档 → BIN」新格式。
     旧设计源包缓存（无 format / r16-v1 / 缺成品 SHA 或编译器版本）一律拒绝，绝不静默命中。 */
  if (!meta || String(meta.format || '') !== INSTALL_CACHE_FORMAT) {
    return {
      ok: false,
      code: 'BLE_CACHE_LEGACY_PACKAGE',
      message: '本机安装包已过期，请重新准备安装包后再试。',
      digest,
    };
  }
  if (!String(meta.archiveSha256 || '').trim() || !String(meta.compilerVersion || '').trim()) {
    return {
      ok: false,
      code: 'BLE_CACHE_LEGACY_PACKAGE',
      message: '本机安装包已过期，请重新准备安装包后再试。',
      digest,
    };
  }
  const target = String(currentTargetId || '');
  const byteLength = bytes?.length ?? -1;
  const metaTarget = String(meta?.targetId || legacyTarget || '');
  if (target && metaTarget && metaTarget !== target) {
    return {
      ok: false,
      code: 'BLE_CACHE_STALE_TARGET',
      message: `本机缓存的安装包是给 ${metaTarget} 机型编译的，当前手表是 ${target}；请返回作品页重新下载安装包。`,
      digest,
    };
  }
  if (meta) {
    if (meta.sha256 && String(meta.sha256) !== digest) {
      return {ok: false, code: 'BLE_CACHE_DIGEST_MISMATCH', message: '本机缓存的安装包校验和不一致（缓存已损坏或被替换），请重新下载安装包。', digest};
    }
    if (Number(meta.byteLength) >= 0 && Number(meta.byteLength) !== byteLength) {
      return {ok: false, code: 'BLE_CACHE_DIGEST_MISMATCH', message: '本机缓存的安装包大小与记录不一致，请重新下载安装包。', digest};
    }
  }
  return {ok: true, digest, metaPresent: Boolean(meta), targetChecked: Boolean(metaTarget)};
}

/** 把传输/缓存/界面抛出的错误分成可区分的状态，供状态日志与文案使用。 */
export function classifyInstallError(error) {
  const code = String(error?.code || '');
  const message = error instanceof Error ? error.message : String(error?.message || error || '安装失败');
  const kindOf = (kind, trackStep, retryable = true) => ({kind, code, message, retryable, trackStep});
  if (code === 'BLE_CANCELLED' || error?.name === 'AbortError') return kindOf('cancelled', 'send_cancelled');
  if (code === 'BLE_MODEL_UNSUPPORTED' || code === 'BLE_BIN_WRONG_MODEL') return kindOf('mismatch', 'send_mismatch', false);
  if (code === 'BLE_CACHE_STALE_TARGET' || code === 'BLE_CACHE_DIGEST_MISMATCH' || code === 'BLE_CACHE_LEGACY_PACKAGE') {
    return kindOf('stale_cache', 'send_stale_cache');
  }
  if (code === 'BLE_NOT_CONNECTED' || code === 'BLE_DISCONNECTED') return kindOf('disconnected', 'send_disconnected');
  if (code === 'BLE_ACK_TIMEOUT' || code === 'BLE_SLOTS_FAILED' || code === 'BLE_WRITE_TIMEOUT' || /TIMEOUT$/.test(code)) {
    return kindOf('timeout', 'send_timeout');
  }
  if (code === 'BLE_NOT_CONFIRMED') return kindOf('unconfirmed', 'send_unconfirmed');
  if (code === 'BLE_SLOT_CHANGED' || code === 'BLE_REPLACE_REQUIRED' || code === 'BLE_NO_SLOT' || code === 'BLE_SLOT_INVALID' || code === 'BLE_BIN_INVALID' || code === 'BLE_BLOCK_REJECTED' || code === 'BLE_ACK_BAD') {
    return kindOf('failed', 'send_fail');
  }
  // 没带 code 的旧错误：从文案区分断线/未确认
  if (/断开|disconnect/i.test(message)) return kindOf('disconnected', 'send_disconnected');
  return kindOf('failed', 'send_fail');
}