/**
 * 零依赖图片尺寸解析（PNG / JPEG / GIF）。
 * 只读取文件头，不解码像素 —— 用于表盘文件检测：核对资源尺寸是否等于标称分辨率。
 * FX-508：补 GIF —— 公众号协同 Banner 允许动图，比例按**首帧尺寸**校验；
 *   GIF 的逻辑屏幕描述符（文件头 6..9 字节，小端）就是首帧画布尺寸，全部帧共用，
 *   所以这里读到的正是"首帧尺寸"，不需要解帧、也不会把动图当静态图处理。
 */
const PNG_SIG_1 = 0x89504e47;
const PNG_SIG_2 = 0x0d0a1a0a;

/**
 * @param {Buffer} buf
 * @returns {{format:"png"|"jpeg"|"gif", width:number, height:number}|null} null = 不是可识别的图片
 */
export function imageSizeOf(buf) {
  /* 下限只用于排除明显不可能的碎片；PNG/JPEG 各自在分支内做自己的长度校验。
     曾因统一卡 24 字节，导致小尺寸 JPEG 被误判为「非图片」。 */
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;

  /* PNG：签名 8B，随后 IHDR chunk：长度(4) + "IHDR"(4) + width(4) + height(4) */
  if (buf.length >= 24 && buf.readUInt32BE(0) === PNG_SIG_1 && buf.readUInt32BE(4) === PNG_SIG_2) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width > 0 && height > 0) return { format: "png", width, height };
    return null;
  }

  /* JPEG：SOI(FFD8) 起，逐个 marker 找 SOFn（FFC0~FFCF，排除 DHT/JPG/DAC） */
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let off = 2;
    while (off + 9 < buf.length) {
      if (buf[off] !== 0xff) { off += 1; continue; }
      const marker = buf[off + 1];
      /* 无长度字段的独立 marker */
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) { off += 2; continue; }
      const len = buf.readUInt16BE(off + 2);
      if (len < 2) break;
      const isSOF = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSOF) {
        const height = buf.readUInt16BE(off + 5);
        const width = buf.readUInt16BE(off + 7);
        if (width > 0 && height > 0) return { format: "jpeg", width, height };
        return null;
      }
      off += 2 + len;
    }
  }
  /* GIF：签名 "GIF87a" / "GIF89a"（6B）+ 逻辑屏幕描述符
     width(2B, 小端) + height(2B, 小端)。FX-508：动图按**首帧尺寸**校验。 */
  if (buf.length >= 10 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) {
    const width = buf.readUInt16LE(6);
    const height = buf.readUInt16LE(8);
    if (width > 0 && height > 0) return { format: "gif", width, height };
    return null;
  }

  return null;
}

/** 是否按扩展名看起来像图片（用于提示「无法解析但可能是图片」） */
export function looksLikeImage(name) {
  return /\.(png|jpe?g|bmp|webp|gif)$/i.test(String(name ?? ""));
}
