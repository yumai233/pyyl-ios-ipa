/* ============================================================
   compressionPolicy — 共享压缩策略与参数合同（P0 / FX-2727）
   ------------------------------------------------------------
   纯 JS，不依赖 Buffer / node:zlib / node:crypto，可同时被
   Node 服务端、React Native（Metro）与浏览器读取。

   口径：
     · 自动投稿/发布路径默认 losslessOnly=true（只做像素无损优化与
       精确调色板，不允许量化/改色/缩字模）；
     · 只有显式传入 losslessOnly:false 才走 C-LINK 的分层降级，
       用于保留「与 Link 逐档对齐」的独立能力与老测试；
     · 10MiB 触发、8MiB 目标、10MiB 硬上限与 C-LINK 对齐。
   ============================================================ */

export const ARCHIVE_FIT_TRIGGER_BYTES = 10 * 1024 * 1024;
export const ARCHIVE_FIT_TARGET_BYTES = 8 * 1024 * 1024;
export const ARCHIVE_UPLOAD_MAX_BYTES = ARCHIVE_FIT_TRIGGER_BYTES;
export const DEFAULT_MAX_PIXEL_BYTES = 256 * 1024 * 1024;

/** C-LINK pngRecompress 丢弃的纯元数据 chunk（不影响像素与颜色）。 */
export const PNG_METADATA_DROP_CHUNKS = Object.freeze([
  'iTXt', 'tEXt', 'zTXt', 'pHYs', 'tIME', 'eXIf',
]);

/** 真正影响颜色的 ancillary chunk：精确调色板输出时按 Link 规则保留。 */
export const PNG_COLOR_CHUNKS = Object.freeze(['gAMA', 'cHRM', 'sRGB', 'iCCP']);

/**
 * 候选过滤器顺序（与 PNG 规范编号一致；-1 = 每行自适应选最小绝对和）。
 * 默认 [0, -1] 与 C-LINK 0.2.0 pngRecompress 一致；调用方可显式传
 * [0, 1, 2, 3, 4, -1] 做全候选评估，结果仍按 deflate 后字节数取最小。
 */
export const PNG_FILTER_CANDIDATES = Object.freeze([0, 1, 2, 3, 4, -1]);
export const LINK_FILTER_CANDIDATES = Object.freeze([0, -1]);

export const COMPRESSION_CONCURRENCY = 4;
export const CLIENT_COMPRESSION_CONCURRENCY = 2;

export const COMPRESSION_CODES = Object.freeze({
  STILL_TOO_LARGE: 'ARCHIVE_STILL_TOO_LARGE',
  TOO_LARGE: 'ARCHIVE_TOO_LARGE',
  UNAVAILABLE: 'COMPRESSION_UNAVAILABLE',
  INVALID_INPUT: 'COMPRESSION_INVALID_INPUT',
  TIMEOUT: 'COMPRESSION_TIMEOUT',
  QUEUE_FULL: 'COMPRESSION_QUEUE_FULL',
  FAILED: 'COMPRESSION_FAILED',
  WORKER_UNAVAILABLE: 'COMPRESSION_WORKER_UNAVAILABLE',
});

/**
 * 图片用途 → 编辑副本尺寸上限。原图不删除；只限制进入编辑器/草稿的副本。
 * 800 是官方母版宽度（与现有相册选图 maxWidth/maxHeight 800 口径一致）。
 */
export const IMAGE_USAGE_LIMITS = Object.freeze({
  background: Object.freeze({maxSize: 800, preserveAlpha: false, format: 'auto'}),
  aod: Object.freeze({maxSize: 800, preserveAlpha: true, format: 'auto'}),
  foreground: Object.freeze({maxSize: 800, preserveAlpha: true, format: 'auto'}),
  icon: Object.freeze({maxSize: 256, preserveAlpha: true, format: 'png'}),
  animation: Object.freeze({maxSize: 512, preserveAlpha: true, format: 'auto'}),
  default: Object.freeze({maxSize: 800, preserveAlpha: true, format: 'auto'}),
});

export function imageUsagePolicy(kind) {
  return IMAGE_USAGE_LIMITS[String(kind || '').toLowerCase()] || IMAGE_USAGE_LIMITS.default;
}

function positiveInt(value, fallback) {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * 归一化压缩策略。默认值必须是安全的自动投稿口径：
 * losslessOnly=true、optimizeUnderLimit=false（默认不重写未受影响的原始包）。
 */
export function normalizeCompressionPolicy(input = {}) {
  const maxBytes = positiveInt(input.maxBytes, ARCHIVE_UPLOAD_MAX_BYTES);
  const triggerBytes = positiveInt(input.triggerBytes, ARCHIVE_FIT_TRIGGER_BYTES);
  const targetBytes = positiveInt(input.targetBytes, ARCHIVE_FIT_TARGET_BYTES);
  const losslessOnly = input.losslessOnly !== false;
  const optimizeUnderLimit = input.optimizeUnderLimit === true;
  const concurrency = Math.max(1, Math.min(8, positiveInt(input.concurrency, input.platform === 'rn' ? CLIENT_COMPRESSION_CONCURRENCY : COMPRESSION_CONCURRENCY)));
  return Object.freeze({
    losslessOnly,
    optimizeUnderLimit,
    triggerBytes,
    targetBytes,
    maxBytes,
    concurrency,
    candidates: Array.isArray(input.candidates) && input.candidates.length
      ? Object.freeze([...new Set(input.candidates.map(Number).filter((n) => n === -1 || (n >= 0 && n <= 4)))])
      : (losslessOnly ? LINK_FILTER_CANDIDATES : LINK_FILTER_CANDIDATES),
    maxPixelBytes: positiveInt(input.maxPixelBytes, DEFAULT_MAX_PIXEL_BYTES),
  });
}

/** 是否需要对这份归档运行优化（按字节数）。 */
export function shouldOptimizeArchive(byteLength, policyInput = {}) {
  const policy = normalizeCompressionPolicy(policyInput);
  const size = Math.max(0, Number(byteLength) || 0);
  if (!size) return false;
  return policy.optimizeUnderLimit ? true : (size > policy.triggerBytes || size > policy.maxBytes);
}

/** 内容寻址缓存 key 合同：算法 + 用途 + 字节指纹 + 影响结果的参数。 */
export function compressionCacheKey({purpose = 'archive', sha256 = '', params = {}} = {}) {
  const sorted = Object.keys(params)
    .sort()
    .map((k) => `${k}=${typeof params[k] === 'object' ? JSON.stringify(params[k]) : String(params[k])}`)
    .join('&');
  return `sha256:${String(sha256 || '')}?purpose=${String(purpose || '')}${sorted ? `&${sorted}` : ''}`;
}

/** 重复资源分组键：指纹 + 长度，长度不同绝不归并。 */
export function resourceGroupKey(sha256, byteLength) {
  return `${String(sha256 || '')}:${Math.max(0, Number(byteLength) || 0)}`;
}