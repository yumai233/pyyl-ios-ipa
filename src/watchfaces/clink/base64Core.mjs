/* 纯 JS base64（无 Buffer，RN / 浏览器 / Node 共用；原 app-rn/src/data/local/base64.ts）。 */
/* 纯 JS base64（无 Buffer，RN / 浏览器 / Node 共用；原 app-rn/src/data/local/base64.ts）。 */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
/* FX-2659：解码表替代 ALPHABET.indexOf（原实现每个字符 O(64)，解析 3MB 设计包的
   332 个条目时在 Hermes 上会明显卡住）。表大小 128，ASCII 之外的字符按非法跳过。 */
const DECODE = new Int16Array(128).fill(-1);
for (let i = 0; i < ALPHABET.length; i += 1)
    DECODE[ALPHABET.charCodeAt(i)] = i;
export function encodeBase64(bytes) {
    let out = '';
    let i = 0;
    for (; i + 2 < bytes.length; i += 3) {
        const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
        out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63] + ALPHABET[(n >> 6) & 63] + ALPHABET[n & 63];
    }
    const rest = bytes.length - i;
    if (rest === 1) {
        const n = bytes[i] << 16;
        out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63] + '==';
    }
    else if (rest === 2) {
        const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
        out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63] + ALPHABET[(n >> 6) & 63] + '=';
    }
    return out;
}
export function decodeBase64(text) {
    const source = String(text ?? '');
    let valid = 0;
    for (let i = 0; i < source.length; i += 1) {
        const code = source.charCodeAt(i);
        if (code < 128 && DECODE[code] >= 0)
            valid += 1;
    }
    const out = new Uint8Array(Math.floor((valid * 3) / 4));
    let p = 0;
    let quad = 0;
    let c0 = 0;
    let c1 = 0;
    let c2 = 0;
    for (let i = 0; i < source.length; i += 1) {
        const code = source.charCodeAt(i);
        const v = code < 128 ? DECODE[code] : -1;
        if (v < 0)
            continue;
        if (quad === 0)
            c0 = v;
        else if (quad === 1)
            c1 = v;
        else if (quad === 2)
            c2 = v;
        else {
            if (p < out.length)
                out[p++] = (c0 << 2) | (c1 >> 4);
            if (p < out.length)
                out[p++] = ((c1 & 15) << 4) | (c2 >> 2);
            if (p < out.length)
                out[p++] = ((c2 & 3) << 6) | v;
            quad = -1;
        }
        quad += 1;
    }
    if (quad === 2) {
        if (p < out.length)
            out[p++] = (c0 << 2) | (c1 >> 4);
    }
    else if (quad === 3) {
        if (p < out.length)
            out[p++] = (c0 << 2) | (c1 >> 4);
        if (p < out.length)
            out[p++] = ((c1 & 15) << 4) | (c2 >> 2);
    }
    return out;
}
