/**
 * TargetZipBuilder —— 从**母版 ZIP** 生成**指定目标分辨率**的机型 ZIP（FX-427）。
 *
 * ## 它解决的是什么问题
 *
 * FX-426 的「补齐 BIN」只能为**归档里已经存在**的 resolution 目录编译 BIN：
 *   `BinCompiler.planTargets()` 精确匹配 `watchface_<W>x<H>/config.txt`，
 *   缺 layout 就抛 `LAYOUT_MISSING`（这是红线，不许回退到别的分辨率）。
 * 所以"全量补齐"要覆盖全部机型，缺的那一半正是本文件：**把母版 ZIP 转成目标分辨率的 ZIP**。
 *
 * ## 与浏览器版的关系（同一套规则，两个执行环境）
 *
 * 浏览器版在 `components/resolution-convert.js` + `/api/watchfaces/convert-resolution`
 * 里（FX-71 / FX-112 / FX-119）。它的规则**一条没改**，本文件是它的服务端等价实现：
 * 后台作业跑几十分钟，不能依赖一个人的浏览器挂着。
 * 两边共用同一批纯函数，所以规则不可能漂移：
 *   · 缩放决策 —— `WatchfaceConvert.planImage` / `planConversion`（含 FX-112 硬上限）
 *   · 坐标缩放 —— `WatchfaceConvert.scaleConfigText`（弧线角度/开关不缩放）
 *   · 产物自检 —— `WatchfaceConvert.validateConvertedFiles`
 *   · 图像缩放 —— `ServerImageScale.resizePngBytes`
 *   · 打包     —— `ZipReader.writeZipDeflate`（deflate，与官方产物同构）
 *   · 根文件策略 —— 与 `/api/watchfaces/convert-resolution` 逐条对齐（见下）
 *
 * ## 目录搬运规则（与既有转换路由逐条一致，不是新规则）
 *
 *   ① 根文件（`info.json` / `watchface_customize.png` / 其它非分辨率目录）原样搬运
 *   ② `watchface_800x800/` 原样搬运 —— FX-151：它是分享页/定制页的大图载体，**任何分辨率都必须保留**
 *   ③ 产物只含「目标分辨率目录 + 800 预览目录」（FX-86 移除「母包」概念）
 *   ④ 源分辨率目录里的**非图片文件**全部跟过去：
 *        · `config.txt` / `AODconfig.txt` → 服务端在字节层缩放坐标（GBK 安全，全程 latin1）
 *        · 其它（字体清单等）→ 原样搬运
 *   ⑤ 图片按 `planImage` 的目标尺寸缩放后放进目标目录
 *   ⑥ 导出前跑 `validateConvertedFiles`（裁切 / 缺满屏图 / 坐标越界）
 *
 * ## 无人值守的诚实性（本文件最重要的一条）
 *
 * 浏览器版遇到「疑似满屏但差得太多」的图会**弹窗问用户**。全量补齐没有人可问，
 * 于是只有两种正当处理：
 *   · 默认 ⇒ `needsReview`：**不发布、不编译**，把它列进"需要人工处理"，让站长回适配页处理；
 *   · 站长显式传 `approveReview: true` ⇒ 才按"钉成精确屏幕尺寸"处理（等价于浏览器里点了同意）。
 * **绝不**悄悄自己决定 —— 那正是"看起来成功、装上去不对"的来源。
 */
import {
  FULLSCREEN_RATIO,
  isConfigEntry,
  planImage,
  scaleConfigText,
  validateConvertedFiles,
} from "./WatchfaceConvert.mjs";
import { resizePngBytes, pngSizeOf } from "./ServerImageScale.mjs";
import { listZipEntries, readZipEntryBytes, writeZipDeflate } from "../backup/ZipReader.mjs";
import fsp from "node:fs/promises";
import { listZipFileEntries, readZipEntryFromFile, rewriteZipFile } from "../backup/FileZipArchive.mjs";

/** 转换失败的分类（调用方按码决策，不解析文案）。 */
export const TARGET_ZIP_ERRORS = Object.freeze({
  SOURCE_RES_MISSING: "CONVERT_SOURCE_RES_MISSING",
  SOURCE_CONFIG_MISSING: "CONVERT_SOURCE_CONFIG_MISSING",
  SOURCE_IMAGES_MISSING: "CONVERT_SOURCE_IMAGES_MISSING",
  TARGET_INVALID: "CONVERT_TARGET_INVALID",
  /* FX-1447：向上转换（目标分辨率大于母版源）会把像素硬拉大，产物结构合法但内容发虚。
     由调用方传 `maxUpscale` 决定允许多少；像素包投稿传 1（禁止），后台补齐传 1.25（上一档）。 */
  TARGET_UPSCALE_BLOCKED: "CONVERT_TARGET_UPSCALE_BLOCKED",
  DECODE_FAILED: "CONVERT_IMAGE_DECODE_FAILED",
  SELF_CHECK_FAILED: "CONVERT_SELF_CHECK_FAILED",
});

export class TargetZipError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "TargetZipError";
    this.code = code;
  }
}

const RES_DIR = /^(watchface_\d+x\d+)\//;
const PREVIEW_DIR = "watchface_800x800/";
/** 同上，导出成常量给调用方与测试用（避免"800x800"这个字面量散落成第二份口径）。 */
export const PREVIEW_RESOLUTION = "800x800";

/**
 * **转换规则版本**（FX-438）：人工确认的批准绑定它，规则一变旧批准**自动失效**。
 *
 * 把 `FULLSCREEN_RATIO` 编进版本号 ⇒ 满屏判定阈值一改，版本号跟着变，
 * 不需要谁记得手动 +1 —— "靠人记得"在这个项目里已经出过事（CHANGES 索引就是那么丢的）。
 *
 * ⚠ 改 `planImage` / `scaleConfigText` / 根文件策略 / 图像缩放实现时，**必须把 tz 前缀 +1**。
 */
export const TARGET_ZIP_RULE_VERSION = `tz1-r${FULLSCREEN_RATIO}`;

/**
 * **疑似满屏素材的默认处置**（站长 2026-10-16 指令）。
 *
 * 站长原话：「有 1 张疑似满屏素材需人工确认，未编译本分辨率任何机型 —— 这个非常影响我，
 *   很多时候都需要直接进行转换，所以……只要是工具里面涉及到这条链路的，需要问到这个问题的，
 *   **就直接转换就行，不用再问我这个问题了**。」
 *
 * ⇒ 默认改为 **true = 直接按「钉成精确屏幕尺寸」转换，不再拦下来问人**。
 *
 * ⚠ 这不是"悄悄替人决定"：
 *   · 每一次自动放行都会由调用方写进 `ConvertReviewStore`（`via:"auto-policy"`），
 *     **可查、可撤回** —— 想回到"逐张问"，把这里改成 false 即可；
 *   · 产物里会带 `autoApproved` 列出这次到底放了哪几张，界面如实标注，不假装没发生过；
 *   · 其余**会丢画面**的硬错误（图读不出来 / 自检不过 / 缺 config）**不受影响**，仍然中止 ——
 *     本开关只放"疑似满屏要不要钉成精确尺寸"这一件事。
 */
export const CONVERT_AUTO_APPROVE = true;
/* FX-1447：向上转换的上限倍数（后台「补齐所有机型」用）。1.25 ⇒ 390→466(1.195) 仍可，
   260→466(1.79) / 280→466(1.66) 拦下。像素包投稿传 1（禁止放大）。 */
export const CONVERT_MAX_UPSCALE = 1.25;
const IMAGE_RE = /\.(png|jpe?g)$/i;

/** 归档里出现的分辨率目录（不含 800 预览目录），升序。 */
export function resolutionDirsOf(entries) {
  const set = new Set();
  for (const e of entries) {
    const d = RES_DIR.exec(String(e.name))?.[1];
    if (d && d !== "watchface_800x800") set.add(d);
  }
  return [...set].sort((a, b) => (Number(a.match(/\d+/)?.[0]) || 0) - (Number(b.match(/\d+/)?.[0]) || 0));
}

/** `watchface_390x390` → 390；非正方形/格式不对 → null（不猜）。 */
export function sideOfResolutionDir(dir) {
  const m = /^watchface_(\d+)x(\d+)$/.exec(String(dir || ""));
  if (!m) return null;
  const w = Number(m[1]);
  const h = Number(m[2]);
  return w === h ? w : null;
}

/**
 * 解析源/目标分辨率 + 放大上限（Buffer 路径与文件路径**共用这一处**，避免两套规则）。
 * @returns {{source:string,target:string,sourceSide:number,targetSide:number}}
 */
function resolveConversionArgs({ sourceResolution, targetResolution, maxUpscale = Infinity } = {}) {
  const source = String(sourceResolution || "").toLowerCase();
  const target = String(targetResolution || "").toLowerCase();
  const sourceSide = sideOfResolutionDir(`watchface_${source}`);
  const targetSide = sideOfResolutionDir(`watchface_${target}`);
  if (!sourceSide || !targetSide) {
    throw new TargetZipError(TARGET_ZIP_ERRORS.TARGET_INVALID, `源/目标分辨率格式应为 宽x高（正方形屏），实得 ${source || "(空)"} → ${target || "(空)"}。`);
  }
  /* FX-1447：向上转换 = 把已经有像素硬拉大（260→466 是 1.79 倍），结构合法但画面必然发虚。
     站长 2026-11-19：「260 的母版补不出 466」。上限由调用方决定（见 maxUpscale），
     默认 Infinity 只保历史调用点行为不变 —— 新链路必须显式传值，别依赖默认。 */
  const upscale = targetSide / sourceSide;
  if (Number.isFinite(maxUpscale) && upscale > Number(maxUpscale) + 1e-9) {
    throw new TargetZipError(
      TARGET_ZIP_ERRORS.TARGET_UPSCALE_BLOCKED,
      `母版是 ${sourceSide}×${sourceSide}，目标是 ${targetSide}×${targetSide}（放大 ${upscale.toFixed(2)} 倍，上限 ${Number(maxUpscale).toFixed(2)} 倍）：不会生成放大发虚的包。`,
    );
  }
  /* ⚠ 800×800 绝不能当**转换源** —— 它是分享页/定制页的大图目录（FX-151），不是一块真的手表屏。
     而真实 COROS 归档每一份都带 `watchface_800x800/config.txt`，所以"挑最大的正方形"
     会永远挑中它，把预览大图当表盘素材缩放下去：产物结构合法、BIN 能编出来，内容却是错的。
     本轮真机 GET 实测到过（source 报 800x800）。这里显式拒绝，而不是指望每个调用方都记得排掉。 */
  if (source === PREVIEW_RESOLUTION) {
    throw new TargetZipError(
      TARGET_ZIP_ERRORS.SOURCE_RES_MISSING,
      `watchface_${PREVIEW_RESOLUTION} 是分享页大图目录（不是表盘屏），不能作为转换源。`,
    );
  }
  if (target === PREVIEW_RESOLUTION) {
    throw new TargetZipError(TARGET_ZIP_ERRORS.TARGET_INVALID, `目标不能是 watchface_${PREVIEW_RESOLUTION}（分享页大图目录，不是表盘机型）。`);
  }
  return { source, target, sourceSide, targetSide };
}

/** 只带 IHDR 的 33 字节 PNG 头：让 `validateConvertedFiles` 能读到尺寸，而不用持有整张图。 */
function pngHeaderOfSize(width, height) {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(Math.max(1, Number(width) || 1), 16);
  b.writeUInt32BE(Math.max(1, Number(height) || 1), 20);
  b[24] = 8; b[25] = 6;
  return b;
}

/**
 * 从母版 ZIP 生成指定目标分辨率的 ZIP。
 *
 * @param {object} args
 * @param {Buffer} args.zipBytes             母版 ZIP 字节
 * @param {string} args.sourceResolution     母版分辨率（"390x390"）—— **必须显式给**，不自动挑
 * @param {string} args.targetResolution     目标分辨率（"260x260"）—— **必须显式给**
 * @param {boolean} [args.approveReview]     站长已批准「疑似满屏」的图钉成精确尺寸（**整组放行**，仅显式全批/测试用）
 * @param {Set<string>|string[]} [args.approvedPaths]
 *        **逐素材**批准：只放行这里列出的路径（相对源分辨率目录）。FX-438 人工确认走的就是这一条 ——
 *        管理员在审核界面逐项勾选，勾了哪张就只放行哪张，绝不因为勾了一张就整组通过。
 * @returns {{bytes:Buffer, source:string, target:string, sourceSide:number, targetSide:number,
 *            imageCount:number, configCount:number, check:object, review:Array, warnings:string[],
 *            needsReview:boolean, bytesLength:number, ruleVersion:string}}
 * @throws {TargetZipError}
 */
export function buildTargetZip({
  zipBytes,
  sourceResolution,
  targetResolution,
  approveReview = false,
  approvedPaths = null,
  /* null = 跟随项目默认策略 `CONVERT_AUTO_APPROVE`；显式 false = 仍然拦下来问人。 */
  autoApprove = null,
  /* FX-1447：允许的最大放大倍数。Infinity = 不限制（历史行为）；1 = 禁止放大；
     `CONVERT_MAX_UPSCALE`(1.25) = 允许往上走一档（后台补齐的默认策略）。 */
  maxUpscale = Infinity,
} = {}) {
  const autoOn = autoApprove === null ? CONVERT_AUTO_APPROVE === true : autoApprove === true;
  const { source, target, sourceSide, targetSide } = resolveConversionArgs({ sourceResolution, targetResolution, maxUpscale });

  const entries = listZipEntries(zipBytes).filter((e) => !e.name.endsWith("/"));
  if (entries.some((e) => e.name === "x.pf")) {
    throw new TargetZipError(TARGET_ZIP_ERRORS.SELF_CHECK_FAILED, "母版是**混淆产物**（根目录有 x.pf），它的目录结构已被打乱，不能作为转换源。请先复原。");
  }

  const sourceDir = `watchface_${source}/`;
  const sourceEntries = entries.filter((e) => e.name.startsWith(sourceDir));
  if (!sourceEntries.length) {
    const have = resolutionDirsOf(entries).join("、") || "（无）";
    /* 红线：绝不回退到"就找一个能用的"。母版没有这个分辨率 ⇒ 如实报错并列出实际有的。 */
    throw new TargetZipError(TARGET_ZIP_ERRORS.SOURCE_RES_MISSING, `母版里没有 ${sourceDir}（实际有：${have}），不能以它为源转换。`);
  }
  if (!sourceEntries.some((e) => e.name === `${sourceDir}config.txt`)) {
    throw new TargetZipError(TARGET_ZIP_ERRORS.SOURCE_CONFIG_MISSING, `${sourceDir} 缺少 config.txt，不能生成可安装的目标包。`);
  }

  const imageRels = sourceEntries
    .map((e) => e.name.slice(sourceDir.length))
    .filter((rel) => rel && IMAGE_RE.test(rel));
  if (!imageRels.length) {
    throw new TargetZipError(TARGET_ZIP_ERRORS.SOURCE_IMAGES_MISSING, `${sourceDir} 没有可转换的图片，已停止生成不完整的目标包。`);
  }

  const files = [];
  /* ① 根文件：原样搬运（非分辨率目录的一切）。 */
  for (const e of entries) {
    if (RES_DIR.test(e.name)) continue;
    files.push({ name: e.name, data: readZipEntryBytes(zipBytes, e.name) });
  }
  /* ② 800 预览目录：原样搬运（FX-151，无条件保留）。 */
  for (const e of entries) {
    if (!e.name.startsWith(PREVIEW_DIR)) continue;
    files.push({ name: e.name, data: readZipEntryBytes(zipBytes, e.name) });
  }
  /* ④ 源目录非图片：config 缩放坐标，其余原样。 */
  let configCount = 0;
  for (const e of sourceEntries) {
    const rel = e.name.slice(sourceDir.length);
    if (!rel || IMAGE_RE.test(rel)) continue;
    const raw = readZipEntryBytes(zipBytes, e.name);
    if (!raw) continue;
    if (isConfigEntry(rel)) {
      const { text } = scaleConfigText(raw.toString("latin1"), sourceSide, targetSide);
      files.push({ name: `watchface_${target}/${rel}`, data: Buffer.from(text, "latin1") });
      configCount += 1;
    } else {
      files.push({ name: `watchface_${target}/${rel}`, data: raw });
    }
  }
  /* ⑤ 图片：按 planImage 的目标尺寸缩放。
        目标尺寸**只**由 WatchfaceConvert 的纯函数决定 —— 这里不另写一套缩放规则。 */
  const review = [];
  const decodeFailed = [];
  let imageCount = 0;
  /* FX-438：批准有两条来源 —— `approveReview===true`（整组，显式全批/测试）与
     `approvedPaths`（逐素材，人工确认的正规路径）。
     FX-440：第三条来源是**策略自动放行**（`CONVERT_AUTO_APPROVE`，默认开）——
     命中即按「钉成精确屏幕尺寸」转换，只记一笔审计，不再问人。
     只有"显式关掉策略"（autoApprove:false）时，未批准的命中才进 review 且**不生成这张图**。
     判据只写这一处，调用方不许自己再判一次。 */
  const approvedSet = approvedPaths instanceof Set
    ? approvedPaths
    : (Array.isArray(approvedPaths) ? new Set(approvedPaths.map(String)) : null);
  const isApproved = (rel) => approveReview === true || !!(approvedSet && approvedSet.has(String(rel)));
  /* 本次**按策略直接放行**的素材（站长 2026-10-16 指令）—— 如实记下来交给调用方落审计。 */
  const autoApproved = [];
  for (const rel of imageRels) {
    const raw = readZipEntryBytes(zipBytes, `${sourceDir}${rel}`);
    if (!raw) continue;
    const size = pngSizeOf(raw);
    if (!size) {
      /* JPEG 或异常 PNG：不静默丢图，如实记下来（下面按错误处理）。 */
      decodeFailed.push(rel);
      continue;
    }
    const plan = planImage(size.width, size.height, sourceSide, targetSide);
    if (plan.needsConfirm && !isApproved(rel)) {
      if (!autoOn) {
        review.push({
          path: rel,                                  // 相对源分辨率目录
          sourcePath: `${sourceDir}${rel}`,           // 归档里的完整路径（后台要照着它找图）
          from: `${size.width}×${size.height}`,       // 源尺寸
          scaled: `${plan.width}×${plan.height}`,     // 按规则缩放后会得到什么
          to: `${targetSide}×${targetSide}`,          // 批准后会钉成的精确屏幕尺寸
          mode: "钉成精确屏幕尺寸（拉伸到整屏）",
          diff: plan.diff,
          reason: plan.reason,
        });
        continue;                                    // 只有"没放行"才跳过这张图
      }
      /* 站长指令：默认直接钉成精确屏幕尺寸，不再拦下来问人（仍记一笔供审计/撤回）。
         ⚠ 这里**绝不 continue** —— 一 continue 这张图就被 silently 丢掉，
         产物变成缺图的假成功包（比问人更糟）。 */
      autoApproved.push(rel);
    }
    const useExact = plan.needsConfirm && (isApproved(rel) || autoApproved.includes(rel));
    const w = useExact ? targetSide : plan.width;
    const h = useExact ? targetSide : plan.height;
    let out;
    try {
      out = resizePngBytes(raw, w, h);
    } catch (e) {
      decodeFailed.push(`${rel}（${e?.code || "DECODE"}：${e?.message || e}）`);
      continue;
    }
    files.push({ name: `watchface_${target}/${rel}`, data: out });
    imageCount += 1;
  }

  if (decodeFailed.length) {
    throw new TargetZipError(
      TARGET_ZIP_ERRORS.DECODE_FAILED,
      `有 ${decodeFailed.length}/${imageRels.length} 张素材无法在服务端缩放，已中止（避免生成缺图的假成功包）：${decodeFailed.slice(0, 3).join("、")}${decodeFailed.length > 3 ? " …" : ""}`,
    );
  }
  /* 有人工待办 ⇒ 不产出半成品。站长处理完（或显式批准）再跑一次。 */
  if (review.length) {
    return {
      bytes: null, source, target, sourceSide, targetSide,
      imageCount, configCount, review, needsReview: true,
      check: null, warnings: [], bytesLength: 0,
      ruleVersion: TARGET_ZIP_RULE_VERSION,
      autoApproved,
    };
  }
  if (!files.length) {
    throw new TargetZipError(TARGET_ZIP_ERRORS.SELF_CHECK_FAILED, "没有可打包的内容。");
  }

  /* ⑥ 导出前自检（与转换路由同一条：只量目标分辨率目录）。 */
  const prefix = `watchface_${target}/`;
  const check = validateConvertedFiles(files.filter((f) => f.name.startsWith(prefix)), targetSide);
  const warnings = [...(check.warnings || [])];
  if (check.overLimitCount) {
    /* FX-112 硬上限：任何一边 > target 的图（含窄条精灵）—— 严格屏会丢元素，必须阻断。
       注：planImage/capSide 已把它收口，正常路径不会走到这里；走到说明有真实越界。 */
    throw new TargetZipError(TARGET_ZIP_ERRORS.SELF_CHECK_FAILED, `适配产物自检未通过：${warnings.join("；")}`);
  }
  const bytes = writeZipDeflate(files);

  return {
    bytes,
    source, target, sourceSide, targetSide,
    imageCount, configCount,
    check: { ok: check.ok, images: check.images, exactFullScreen: check.exactFullScreen, maxSide: check.maxSide, overLimitCount: check.overLimitCount },
    review: [],
    warnings,
    needsReview: false,
    bytesLength: bytes.length,
    ruleVersion: TARGET_ZIP_RULE_VERSION,
    autoApproved,
    /* 供报告用的、可复核的常量（证明用的是项目既有口径，不是这里另拍的） */
    fullscreenRatio: FULLSCREEN_RATIO,
  };
}

/**
 * **文件化**版本：从母版 ZIP 文件生成目标分辨率 ZIP 文件，任何时刻不把整包读进内存。
 *
 * 与 `buildTargetZip` 共用：分辨率/放大校验、`planImage`、`scaleConfigText`、
 * `validateConvertedFiles` 自检规则。区别只在于读写：按条目读、按条目写。
 *
 * @param {object} args
 * @param {string} args.zipPath            母版 ZIP 路径
 * @param {string} args.outputPath         产物 ZIP 路径
 * @param {string} args.sourceResolution
 * @param {string} args.targetResolution
 * @param {boolean} [args.approveReview]
 * @param {Set<string>|string[]} [args.approvedPaths]
 * @param {boolean|null} [args.autoApprove]
 * @param {number} [args.maxUpscale]
 * @returns {Promise<object>} 与 `buildTargetZip` 同形，但 `bytes:null` + `filePath`；
 *          `needsReview:true` 时**不产出文件**（`filePath:null`）。
 */
export async function buildTargetZipFile({
  zipPath,
  outputPath,
  sourceResolution,
  targetResolution,
  approveReview = false,
  approvedPaths = null,
  autoApprove = null,
  maxUpscale = Infinity,
} = {}) {
  if (!zipPath || !outputPath) {
    throw new TargetZipError(TARGET_ZIP_ERRORS.TARGET_INVALID, "文件化转换需要 zipPath 与 outputPath。");
  }
  const autoOn = autoApprove === null ? CONVERT_AUTO_APPROVE === true : autoApprove === true;
  const { source, target, sourceSide, targetSide } = resolveConversionArgs({ sourceResolution, targetResolution, maxUpscale });
  const entries = (await listZipFileEntries(zipPath)).filter((e) => !e.name.endsWith("/"));
  if (entries.some((e) => e.name === "x.pf")) {
    throw new TargetZipError(TARGET_ZIP_ERRORS.SELF_CHECK_FAILED, "母版是**混淆产物**（根目录有 x.pf），它的目录结构已被打乱，不能作为转换源。请先复原。");
  }
  const sourceDir = `watchface_${source}/`;
  const sourceEntries = entries.filter((e) => e.name.startsWith(sourceDir));
  if (!sourceEntries.length) {
    const have = resolutionDirsOf(entries).join("、") || "（无）";
    throw new TargetZipError(TARGET_ZIP_ERRORS.SOURCE_RES_MISSING, `母版里没有 ${sourceDir}（实际有：${have}），不能以它为源转换。`);
  }
  if (!sourceEntries.some((e) => e.name === `${sourceDir}config.txt`)) {
    throw new TargetZipError(TARGET_ZIP_ERRORS.SOURCE_CONFIG_MISSING, `${sourceDir} 缺少 config.txt，不能生成可安装的目标包。`);
  }
  const imageRels = sourceEntries
    .map((e) => e.name.slice(sourceDir.length))
    .filter((rel) => rel && IMAGE_RE.test(rel));
  if (!imageRels.length) {
    throw new TargetZipError(TARGET_ZIP_ERRORS.SOURCE_IMAGES_MISSING, `${sourceDir} 没有可转换的图片，已停止生成不完整的目标包。`);
  }

  /* 第一遍：只读单张图算计划（不保留数据）。既决定要不要人工确认，也记下目标尺寸。 */
  const approvedSet = approvedPaths instanceof Set
    ? approvedPaths
    : (Array.isArray(approvedPaths) ? new Set(approvedPaths.map(String)) : null);
  const isApproved = (rel) => approveReview === true || !!(approvedSet && approvedSet.has(String(rel)));
  const plans = new Map();
  const review = [];
  const decodeFailed = [];
  const autoApproved = [];
  for (const rel of imageRels) {
    const raw = await readZipEntryFromFile(zipPath, `${sourceDir}${rel}`);
    if (!raw) continue;
    const size = pngSizeOf(raw);
    if (!size) {
      decodeFailed.push(rel);
      continue;
    }
    const plan = planImage(size.width, size.height, sourceSide, targetSide);
    if (plan.needsConfirm && !isApproved(rel)) {
      if (!autoOn) {
        review.push({
          path: rel,
          sourcePath: `${sourceDir}${rel}`,
          from: `${size.width}×${size.height}`,
          scaled: `${plan.width}×${plan.height}`,
          to: `${targetSide}×${targetSide}`,
          mode: "钉成精确屏幕尺寸（拉伸到整屏）",
          diff: plan.diff,
          reason: plan.reason,
        });
        continue;
      }
      autoApproved.push(rel);
    }
    const useExact = plan.needsConfirm && (isApproved(rel) || autoApproved.includes(rel));
    plans.set(rel, { w: useExact ? targetSide : plan.width, h: useExact ? targetSide : plan.height });
  }
  if (decodeFailed.length) {
    throw new TargetZipError(
      TARGET_ZIP_ERRORS.DECODE_FAILED,
      `有 ${decodeFailed.length}/${imageRels.length} 张素材无法在服务端缩放，已中止（避免生成缺图的假成功包）：${decodeFailed.slice(0, 3).join("、")}${decodeFailed.length > 3 ? " …" : ""}`,
    );
  }
  if (review.length) {
    return {
      bytes: null, filePath: null, source, target, sourceSide, targetSide,
      imageCount: 0, configCount: 0, review, needsReview: true,
      check: null, warnings: [], bytesLength: 0,
      ruleVersion: TARGET_ZIP_RULE_VERSION, autoApproved,
    };
  }

  /* 第二遍：按条目重写。`rewriteZipFile` 每次只 inflate 一个条目。 */
  const imagesMeta = [];
  const configsMeta = [];
  let imageCount = 0;
  let configCount = 0;
  const dirOf = (name) => RES_DIR.exec(name)?.[1] ?? null;
  await rewriteZipFile(zipPath, outputPath, {
    shouldDrop: (entry) => {
      if (entry.name.endsWith("/")) return true;   // 与原 Buffer 路径一致：目录条目不进产物
      const dir = dirOf(entry.name);
      if (!dir) return false;
      const withSlash = `${dir}/`;
      if (withSlash === PREVIEW_DIR) return false;
      if (withSlash === sourceDir) return false;
      return true;
    },
    transformEntry: ({ name, data }) => {
      if (!name.startsWith(sourceDir)) return { name, data };
      const rel = name.slice(sourceDir.length);
      if (!rel) return null;
      if (IMAGE_RE.test(rel)) {
        const plan = plans.get(rel);
        if (!plan) throw new TargetZipError(TARGET_ZIP_ERRORS.DECODE_FAILED, `${name} 没有可用的缩放计划。`);
        let out;
        try { out = resizePngBytes(data, plan.w, plan.h); }
        catch (e) {
          throw new TargetZipError(TARGET_ZIP_ERRORS.DECODE_FAILED, `${rel} 缩放失败（${e?.code || "RESIZE_FAILED"}：${e?.message || e}）`);
        }
        const outName = `watchface_${target}/${rel}`;
        imagesMeta.push({ name: outName, width: plan.w, height: plan.h });
        imageCount += 1;
        return { name: outName, data: out };
      }
      if (isConfigEntry(rel)) {
        const { text } = scaleConfigText(data.toString("latin1"), sourceSide, targetSide);
        const outName = `watchface_${target}/${rel}`;
        configsMeta.push({ name: outName, text });
        configCount += 1;
        return { name: outName, data: Buffer.from(text, "latin1") };
      }
      return { name: `watchface_${target}/${rel}`, data };
    },
  });

  /* 用「只有 IHDR 的 PNG 头」喂既有自检：尺寸照样读得出，不复制第二套规则、也不持有整图。 */
  const check = validateConvertedFiles([
    ...imagesMeta.map((x) => ({ name: x.name, data: pngHeaderOfSize(x.width, x.height) })),
    ...configsMeta.map((x) => ({ name: x.name, data: Buffer.from(x.text, "latin1") })),
  ], targetSide);
  const warnings = [...(check.warnings || [])];
  if (check.overLimitCount) {
    await fsp.rm(outputPath, { force: true }).catch(() => {});
    throw new TargetZipError(TARGET_ZIP_ERRORS.SELF_CHECK_FAILED, `适配产物自检未通过：${warnings.join("；")}`);
  }
  const stat = await fsp.stat(outputPath);
  if (!stat.size) {
    await fsp.rm(outputPath, { force: true }).catch(() => {});
    throw new TargetZipError(TARGET_ZIP_ERRORS.SELF_CHECK_FAILED, "没有可打包的内容。");
  }
  return {
    bytes: null,
    filePath: outputPath,
    source, target, sourceSide, targetSide,
    imageCount, configCount,
    check: { ok: check.ok, images: check.images, exactFullScreen: check.exactFullScreen, maxSide: check.maxSide, overLimitCount: check.overLimitCount },
    review: [],
    warnings,
    needsReview: false,
    bytesLength: stat.size,
    ruleVersion: TARGET_ZIP_RULE_VERSION,
    autoApproved,
    fullscreenRatio: FULLSCREEN_RATIO,
  };
}

/**
 * **真实**生成一张待确认素材的「原图 / 转换后预览」（FX-438）。
 *
 * 审核界面上的预览必须来自**实际转换逻辑**（`resizePngBytes`，参数与批准后的正式转换**完全相同**：
 * 钉成 `targetSide × targetSide`），不许用示意图或等比缩放冒充 —— 那会让管理员
 * 基于错误画面批准"把 380×380 的图拉成 454×454"。
 *
 * @returns {{ok:boolean, path?:string, from?:string, to?:string, mode?:string, reason?:string,
 *            diff?:number, originalPng?:Buffer, previewPng?:Buffer, error?:string}}
 *          `ok:false` 时带 `error` —— 调用方必须显示「预览不可用」并说明缺什么，
 *          **不许静默批准**。
 */
export function previewReviewItem({ zipBytes, sourceResolution, targetResolution, rel } = {}) {
  const source = String(sourceResolution || "").toLowerCase();
  const target = String(targetResolution || "").toLowerCase();
  const sourceSide = sideOfResolutionDir(`watchface_${source}`);
  const targetSide = sideOfResolutionDir(`watchface_${target}`);
  if (!sourceSide || !targetSide || !rel) {
    return { ok: false, error: "源/目标分辨率或素材路径不完整。" };
  }
  const sourceDir = `watchface_${source}/`;
  let raw;
  try {
    raw = readZipEntryBytes(zipBytes, `${sourceDir}${rel}`);
  } catch (e) {
    return { ok: false, error: `读取母版里的 ${rel} 失败：${String(e?.message || e)}` };
  }
  if (!raw) return { ok: false, error: `母版里没有 ${sourceDir}${rel}。` };
  const size = pngSizeOf(raw);
  if (!size) return { ok: false, error: `${rel} 不是能读出尺寸的 PNG（JPEG 或已损坏），服务端无法缩放。` };
  const plan = planImage(size.width, size.height, sourceSide, targetSide);
  let previewPng;
  try {
    /* 与正式转换**同一行代码路径**：useExact ⇒ w=h=targetSide */
    previewPng = resizePngBytes(raw, targetSide, targetSide);
  } catch (e) {
    return { ok: false, error: `${rel} 缩放失败（${String(e?.code || "RESIZE_FAILED")}）：${String(e?.message || e).slice(0, 160)}` };
  }
  return {
    ok: true,
    path: rel,
    sourcePath: `${sourceDir}${rel}`,
    from: `${size.width}×${size.height}`,
    scaled: `${plan.width}×${plan.height}`,
    to: `${targetSide}×${targetSide}`,
    mode: "钉成精确屏幕尺寸（拉伸到整屏）",
    reason: plan.reason || "",
    diff: plan.diff,
    needsConfirm: !!plan.needsConfirm,
    originalPng: raw,
    previewPng,
    ruleVersion: TARGET_ZIP_RULE_VERSION,
  };
}
