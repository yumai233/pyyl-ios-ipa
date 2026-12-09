/**
 * FX-59：表盘文件检测 —— 核对 ZIP 内每个分辨率目录的图片元素尺寸是否等于该目录标称分辨率。
 *
 * 用户诉求（原文）：PACE4 表盘分辨率 390×390，里面元素也必须是 390×390；
 * 若出现 391×390 则不合格；同一文件夹内只要分辨率有问题，整个目录都不允许。
 *
 * 判定口径（真机校准过，勿改回「一刀切」）：
 * 目录名形如 watchface_390x390 → 期望 390×390。但真实表盘里除满屏元素外还有大量小元件
 * （实测 watchface_390x390/01/00.png 为 46×73，是数字精灵图），若要求每张图都等于标称，
 * 会把 371/373 张正常小图误判为不合格 —— 毫无可用性。
 * 因此按「相对标称的占比」分类：
 *   - 主元素（任一边 ≥ 标称的 50%）：必须**精确**等于标称，391×390 这类即判不合格；
 *   - 装饰元件（远小于标称）：不判错，只统计数量与尺寸范围，供参考。
 * strict=true 时恢复「所有图片都必须等于标称」的严格口径。
 */
import { imageSizeOf, looksLikeImage } from "../shared/ImageSize.mjs";

/* 允许 watchface_WxH 出现在任意层级：ZIP 内是顶层，而直接拖入的「解包文件夹」
   通常多一层（如 我的表盘/watchface_390x390/bg.png），必须都能识别。 */
const RES_DIR_RE = /(?:^|\/)watchface_(\d+)x(\d+)\//i;
/** 占比阈值：宽和高都达到才算「主元素」（避免 109×390 这类窄条元素被误判） */
export const MAIN_RATIO = 0.5;
/** 缩略图/预览图/封面图属于元数据，规格独立于表盘分辨率，不参与核对
 *  （实测 watchface_customize.png 封面为 750×750，与所在目录的 390×390 无关） */
const AUX_FILE_RE = /(thmb|thumb|preview|customize)/i;

/** 从条目名解析所属分辨率目录与标称尺寸 */
export function dirResolutionOf(name) {
  const m = RES_DIR_RE.exec(String(name ?? ""));
  if (!m) return null;
  return { dir: `watchface_${m[1]}x${m[2]}`, width: Number(m[1]), height: Number(m[2]) };
}

/**
 * @param {{name:string, data:Buffer}[]} entries ZIP 条目（readZipEntries 产物）
 * @param {{strict?:boolean}} [opts] strict=true → 所有图片都必须等于标称分辨率
 * @returns {{directories:Array, summary:object}}
 */
export function inspectZipEntries(entries, { strict = false } = {}) {
  const groups = new Map();
  for (const e of entries || []) {
    const info = dirResolutionOf(e.name);
    if (!info) continue;
    if (!groups.has(info.dir)) {
      groups.set(info.dir, { dir: info.dir, expected: { width: info.width, height: info.height }, images: [], unparsable: [] });
    }
    const g = groups.get(info.dir);
    if (!looksLikeImage(e.name)) continue;
    const size = imageSizeOf(e.data);
    if (!size) { g.unparsable.push(e.name); continue; }
    const isAux = AUX_FILE_RE.test(e.name);
    const bothLarge = size.width / info.width >= MAIN_RATIO && size.height / info.height >= MAIN_RATIO;
    g.images.push({
      name: e.name, width: size.width, height: size.height, format: size.format,
      main: !isAux && (strict || bothLarge),
      aux: isAux,
    });
  }

  const directories = [];
  for (const g of groups.values()) {
    const checked = g.images.filter((i) => i.main);
    const mismatches = checked
      .filter((i) => i.width !== g.expected.width || i.height !== g.expected.height)
      .map((i) => ({ name: i.name, width: i.width, height: i.height, format: i.format }));
    const deco = g.images.filter((i) => !i.main);
    directories.push({
      dir: g.dir,
      expected: g.expected,
      imageCount: g.images.length,
      mainCount: checked.length,
      decoCount: deco.length,
      mismatchCount: mismatches.length,
      mismatches,
      unparsable: g.unparsable,
      ok: mismatches.length === 0 && g.unparsable.length === 0,
    });
  }
  directories.sort((a, b) => a.dir.localeCompare(b.dir));

  const totalImages = directories.reduce((n, d) => n + d.imageCount, 0);
  const badImages = directories.reduce((n, d) => n + d.mismatchCount, 0);
  const badDirs = directories.filter((d) => !d.ok).length;

  return {
    directories,
    summary: {
      dirCount: directories.length,
      badDirCount: badDirs,
      imageCount: totalImages,
      badImageCount: badImages,
      strict: strict === true,
      ok: badDirs === 0,
    },
  };
}
