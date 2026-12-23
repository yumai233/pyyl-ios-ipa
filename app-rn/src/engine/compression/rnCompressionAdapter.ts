/**
 * RN 平台压缩适配器（P0 FX-2727）。
 *
 * 共享策略/PNG 算法在 `src/watchfaces/clink/*`（纯 JS，不 import Node 模块）；
 * 这里只把 deflate / inflate 交给 Android（java.util.zip.Deflater/Inflater）
 * 或 iOS（zlib）在后台线程执行，并限制并发（policy concurrency = 2）。
 * 旧安装包 / Jest 环境没有原生方法时返回 null → 上传前优化按「能力不可用」
 * 原样透传，绝不阻塞发布（服务端仍有 losslessOnly + 10MB 兜底）。
 */
import {NativeModules} from 'react-native';
import {encodeBase64, decodeBase64} from '../../data/local/base64';
import {optimizeZipLossless} from '../../../../src/watchfaces/clink/zipLosslessOptimize.mjs';
import {COMPRESSION_CODES} from '../../../../src/watchfaces/clink/compressionPolicy.mjs';

type NativeCompression = {
  zlibDeflateBase64?: (base64: string, level: number) => Promise<string>;
  zlibInflateBase64?: (base64: string, maxOutput: number) => Promise<string>;
};

function nativeModule(): NativeCompression | null {
  const mod = NativeModules?.PyylImageTone as NativeCompression | undefined;
  if (!mod) return null;
  if (typeof mod.zlibDeflateBase64 !== 'function' || typeof mod.zlibInflateBase64 !== 'function') return null;
  return mod;
}

export function createRnCompressionAdapter() {
  const mod = nativeModule();
  if (!mod) return null;
  return {
    async deflate(bytes: Uint8Array, options: {level?: number} = {}): Promise<Uint8Array> {
      const out = await mod.zlibDeflateBase64!(encodeBase64(bytes), Number(options.level) || 9);
      if (!out) throw new Error('empty deflate result');
      return decodeBase64(out);
    },
    async inflate(bytes: Uint8Array, options: {maxOutputLength?: number} = {}): Promise<Uint8Array> {
      const out = await mod.zlibInflateBase64!(encodeBase64(bytes), Number(options.maxOutputLength) || 0);
      if (!out) throw new Error('empty inflate result');
      return decodeBase64(out);
    },
  };
}

export type RnZipOptimizeResult = {
  bytes: Uint8Array;
  changed: boolean;
  ok: boolean;
  before: number;
  after: number;
  reason: string;
  code?: string;
  stats?: Record<string, unknown>;
};

/** 上传前无损优化：始终 losslessOnly，即使 <10MB 也主动精简（无变化时原样返回）。 */
export async function optimizeArchiveForRnUpload(zip: Uint8Array, options: {signal?: AbortSignal} = {}): Promise<RnZipOptimizeResult> {
  if (options.signal?.aborted) {
    return {bytes: zip, changed: false, ok: false, before: zip.length, after: zip.length, reason: 'aborted', code: 'ABORTED'};
  }
  const adapter = createRnCompressionAdapter();
  if (!adapter) {
    return {
      bytes: zip,
      changed: false,
      ok: zip.length <= 10 * 1024 * 1024,
      before: zip.length,
      after: zip.length,
      reason: 'adapter-unavailable',
    };
  }
  try {
    const result = (await optimizeZipLossless(zip, adapter, {
      platform: 'rn',
      concurrency: 2,
      optimizeUnderLimit: true,
      losslessOnly: true,
      signal: options.signal,
    })) as RnZipOptimizeResult;
    if (options.signal?.aborted) {
      return {bytes: zip, changed: false, ok: false, before: zip.length, after: zip.length, reason: 'aborted', code: 'ABORTED'};
    }
    return result;
  } catch (error) {
    return {
      bytes: zip,
      changed: false,
      ok: zip.length <= 10 * 1024 * 1024,
      before: zip.length,
      after: zip.length,
      reason: `optimize-failed: ${(error as Error)?.message || error}`,
    };
  }
}

export {COMPRESSION_CODES};