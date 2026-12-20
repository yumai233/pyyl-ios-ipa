/* ============================================================
   editor-core/bytes.mjs — 不依赖 Buffer / node:zlib 的字节工具
   （Hermes 上要能跑：只用手写 utf8 / base64 / hex）
   ============================================================ */

export function decodeUtf8(data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data ?? []);
  if (typeof TextDecoder !== "undefined") {
    try {
      return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    } catch {}
  }
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i];
    if (byte < 0x80) out += String.fromCharCode(byte);
    else if (byte >= 0xc0 && byte < 0xe0) out += String.fromCharCode(((byte & 0x1f) << 6) | (bytes[++i] & 0x3f));
    else if (byte >= 0xe0 && byte < 0xf0) out += String.fromCharCode(((byte & 0x0f) << 12) | ((bytes[++i] & 0x3f) << 6) | (bytes[++i] & 0x3f));
    else out += "?";
  }
  return out;
}

export function encodeUtf8(text) {
  const string = String(text ?? "");
  if (typeof TextEncoder !== "undefined") {
    try {
      return new TextEncoder().encode(string);
    } catch {}
  }
  const out = [];
  for (let i = 0; i < string.length; i++) {
    let code = string.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < string.length) {
      code = 0x10000 + ((code - 0xd800) << 10) + (string.charCodeAt(++i) - 0xdc00);
    }
    if (code < 0x80) out.push(code);
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    else out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
  }
  return new Uint8Array(out);
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function base64Encode(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
  const len = data.length;
  let out = "";
  let i = 0;
  for (; i + 2 < len; i += 3) {
    const triple = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
    out += B64[(triple >> 18) & 63] + B64[(triple >> 12) & 63] + B64[(triple >> 6) & 63] + B64[triple & 63];
  }
  const rest = len - i;
  if (rest === 1) {
    const triple = data[i] << 16;
    out += B64[(triple >> 18) & 63] + B64[(triple >> 12) & 63] + "==";
  } else if (rest === 2) {
    const triple = (data[i] << 16) | (data[i + 1] << 8);
    out += B64[(triple >> 18) & 63] + B64[(triple >> 12) & 63] + B64[(triple >> 6) & 63] + "=";
  }
  return out;
}

export function dataUriOf(bytes, mime = "image/png") {
  return `data:${mime};base64,${base64Encode(bytes)}`;
}

/** 32 位 FNV-1a：只用于「有没有变」的快速判据，不是安全哈希。 */
export function fingerprint(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
  let hash = 0x811c9dc5;
  for (let i = 0; i < data.length; i++) {
    hash ^= data[i];
    hash = (hash * 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** 多段字节的增量指纹（不拼大数组，O(n)）。 */
export function fingerprintMany(list) {
  let hash = 0x811c9dc5;
  for (const item of list) {
    const data = item instanceof Uint8Array ? item : new Uint8Array(item ?? []);
    for (let i = 0; i < data.length; i++) {
      hash ^= data[i];
      hash = (hash * 0x01000193) >>> 0;
    }
  }
  return hash.toString(16).padStart(8, "0");
}
