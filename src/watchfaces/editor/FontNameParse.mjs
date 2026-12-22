/* ============================================================
   FontNameParse — 从本机 TTF/OTF 字节里读「字的家族名」
   ------------------------------------------------------------
   为什么需要：Android 文档选择器对用户上传的字体常只给一个 UUID 文件名
   （如 `8f2c....ttf`），直接拿文件主名当 family 会让草稿/字体按钮/反馈里
   全是一串 UUID，而且用户换一个同名字体时还会串。这里按 OpenType
   `name` 表读真正的家族名（nameID 16 / 1），失败才退回文件主名。
   ============================================================ */

function cleanFamily(value) {
  return String(value || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^["'`\s]+|["'`\s]+$/g, '')
    .trim()
    .slice(0, 40);
}

function readTag(bytes, at) {
  return String.fromCharCode(bytes[at] || 0, bytes[at + 1] || 0, bytes[at + 2] || 0, bytes[at + 3] || 0);
}

function u16(bytes, at) {
  return ((bytes[at] || 0) << 8) | (bytes[at + 1] || 0);
}

function u32(bytes, at) {
  return (((bytes[at] || 0) << 24) | ((bytes[at + 1] || 0) << 16) | ((bytes[at + 2] || 0) << 8) | (bytes[at + 3] || 0)) >>> 0;
}

function decodeNameRecord(bytes, offset, length, platformId) {
  const end = Math.min(bytes.length, offset + length);
  if (offset < 0 || end <= offset) return '';
  if (platformId === 0 || platformId === 3) {
    let out = '';
    for (let i = offset; i + 1 < end; i += 2) out += String.fromCharCode(u16(bytes, i));
    return out;
  }
  let out = '';
  for (let i = offset; i < end; i += 1) out += String.fromCharCode(bytes[i]);
  return out;
}

/**
 * @param {Uint8Array|ArrayBuffer|number[]} input TTF / OTF 字节
 * @param {string} [fallback] 解析失败时的名字（通常是去掉扩展名的文件名）
 * @returns {string} 家族名（最多 40 字）
 */
export function fontFamilyNameFromBytes(input, fallback = '') {
  const bytes = input instanceof Uint8Array
    ? input
    : input instanceof ArrayBuffer
      ? new Uint8Array(input)
      : Array.isArray(input) ? Uint8Array.from(input) : new Uint8Array(0);
  const fallbackClean = cleanFamily(fallback);
  if (bytes.length < 12) return fallbackClean;
  const signature = readTag(bytes, 0);
  if (!['\u0000\u0001\u0000\u0000', 'OTTO', 'true', 'typ1'].includes(signature)) return fallbackClean;
  const tableCount = u16(bytes, 4);
  if (!tableCount || tableCount > 512) return fallbackClean;
  let nameOffset = -1;
  let nameLength = 0;
  for (let i = 0; i < tableCount; i += 1) {
    const record = 12 + i * 16;
    if (record + 16 > bytes.length) break;
    if (readTag(bytes, record) === 'name') {
      nameOffset = u32(bytes, record + 8);
      nameLength = u32(bytes, record + 12);
      break;
    }
  }
  if (nameOffset < 0 || nameLength < 6 || nameOffset + 6 > bytes.length) return fallbackClean;
  const count = u16(bytes, nameOffset + 2);
  const stringOffset = nameOffset + u16(bytes, nameOffset + 4);
  if (!count || count > 4096) return fallbackClean;
  const candidates = [];
  for (let i = 0; i < count; i += 1) {
    const rec = nameOffset + 6 + i * 12;
    if (rec + 12 > bytes.length) break;
    const platformId = u16(bytes, rec);
    const languageId = u16(bytes, rec + 4);
    const nameId = u16(bytes, rec + 6);
    if (nameId !== 1 && nameId !== 16) continue;
    const length = u16(bytes, rec + 8);
    const offset = stringOffset + u16(bytes, rec + 10);
    if (offset + length > bytes.length) continue;
    const raw = decodeNameRecord(bytes, offset, length, platformId);
    const name = cleanFamily(raw);
    if (!name) continue;
    let score = 0;
    if (nameId === 16) score += 100;
    if (platformId === 3) score += 40;
    if (platformId === 0) score += 30;
    if (platformId === 1) score += 10;
    if (platformId === 3 && languageId === 0x0409) score += 20;
    else if (platformId === 1 && languageId === 0) score += 10;
    if (nameId === 1) score += 5;
    if (languageId === 0x0804) score += 2;
    candidates.push({ score, name });
  }
  if (!candidates.length) return fallbackClean;
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0].name || fallbackClean;
}
