/* Node 平台压缩适配器：zlib + crypto（仅服务端/测试使用，不进入 RN/浏览器）。 */
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import {promisify} from 'node:util';

const deflate = promisify(zlib.deflate);
const inflate = promisify(zlib.inflate);

export function createNodeCompressionAdapter() {
  return {
    async deflate(bytes, options = {}) {
      const out = await deflate(Buffer.from(bytes), {
        level: options.level ?? 9,
        memLevel: options.memLevel ?? 9,
      });
      return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
    },
    async inflate(bytes, options = {}) {
      const out = await inflate(Buffer.from(bytes), {
        ...(options.maxOutputLength ? {maxOutputLength: options.maxOutputLength} : null),
      });
      return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
    },
    sha256Hex(bytes) {
      return crypto.createHash('sha256').update(Buffer.from(bytes)).digest('hex');
    },
  };
}