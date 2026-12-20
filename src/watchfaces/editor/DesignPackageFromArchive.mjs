/**
 * DesignPackageFromArchive —— 把一份 **COROS 表盘 ZIP** 转成 **App 可直接编译的设计包**。
 *
 * 为什么需要它（2026-12-14，站长定）：
 *   · 新形态 = 服务器只存源 ZIP，BIN 在手机上编译（C-LINK 也是手机里编译）；
 *   · App 的编译入口吃的是「设计包」（manifest.json + design.json + assets/…），
 *     不是 COROS 原始归档；要让 App 本地编译，就必须为每款作品准备一份设计包；
 *   · 编辑器发布的作品本来就有设计包（浏览器那边打包），
 *     但**导入/链接来的作品**只有 COROS 归档 —— 这份模块就是补那一类。
 *
 * 口径（全部来自已有实现，不另造一套）：
 *   · 解析：`importCorosPackage`（与编辑器「导入官方模板」同一条链）；
 *   · 打包：`buildDesignPackage`（与编辑器发布同一个打包器）；
 *   · 字模：官方归档里的 PNG 帧按 `800 / sourceScreen` 放大到 800 母版
 *     （App 编译只认 800 母版字模；不放大就会得到一张"字号不对"的表盘）；
 *   · 校验：`designAssetRefs` 决定 `manifest.stats.assetCount`（少一个校验器就判红）。
 *
 * 红线：
 *   · 不猜。解析失败 / 缺背景 / 缺预览 → 返回结构化失败原因，绝不生成半成品包；
 *   · 不改源归档 —— 只读字节。
 */
import crypto from "node:crypto";
import { readZipEntries } from "../../backup/ZipReader.mjs";
import { importCorosPackage } from "./ImportCorosPackage.mjs";
import { designAssetRefs } from "./DesignValidate.mjs";
import { buildDesignPackage } from "./DesignPackage.mjs";
import { resizePngBytes, pngSizeOf } from "../ServerImageScale.mjs";
import { buildProjectionBaseline, isBuiltinFontRef } from "./SourceResourceState.mjs";

const MASTER = 800;

function decodePngDataUrl(value) {
  const m = /^data:image\/png;base64,(.*)$/i.exec(String(value || ""));
  if (!m) return null;
  try {
    const bytes = Buffer.from(m[1], "base64");
    return bytes.length ? bytes : null;
  } catch { return null; }
}

function pngSizeOfBytes(bytes) {
  try {
    const size = pngSizeOf(bytes);
    if (size && size.width && size.height) return size;
  } catch { /* 读不出就当 0 */ }
  try {
    const b = Buffer.from(bytes);
    if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) {
      return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    }
  } catch { /* ignore */ }
  return { width: 0, height: 0 };
}

/** 从归档里挑一张预览图：优先主分辨率目录的 watchface_customize.png（C-LINK 同款）。 */
function pickPreview(entries, masterDir) {
  const patterns = [
    new RegExp(`^${masterDir}/watchface_customize\\.png$`, "i"),
    /^watchface_[0-9]+x[0-9]+\/watchface_customize\.png$/i,
    new RegExp(`^${masterDir}/thmb\\.png$`, "i"),
    /^watchface_[0-9]+x[0-9]+\/thmb\.png$/i,
    /* 2026-12-16（FX-2627）：恢复包（coros-bin-recover / CorosLink 同构）只在根目录放
       watchface_customize.png，没有 target layout 内的缩略图；以前这里漏了根目录 ⇒
       真实成品 BIN 恢复后 buildDesignPackageFromArchive 直接 PREVIEW_MISSING。 */
    /^watchface_customize\.png$/i,
    /^thmb\.png$/i,
  ];
  for (const re of patterns) {
    const hit = entries.find((e) => re.test(String(e.name || "")));
    if (hit?.data?.length) return Buffer.from(hit.data);
  }
  return null;
}

/**
 * @param {object} input
 * @param {Uint8Array} input.archiveBytes COROS 表盘 ZIP 原始字节
 * @param {string} [input.name] 表盘名（缺省用归档里的名字）
 * @param {string} [input.firmwareType] COROS 机型代号（只用于解析口径）
 * @param {string} [input.targetModel] manifest.model（App 的设备表字面值，如 pace-4）
 * @param {string} [input.templateId] 模板号（写进 manifest.srcTemplateId）
 * @param {number} [input.preferSourceScreen] FX-2325：本地版迁移批次强制按该分辨率设备目录打包
 *   （如 466 = PACE 4 Pro），不使用 800 预览目录；不传保持既有逻辑。
 * @returns {{ok:true, zip:Uint8Array, entries:string[], warnings:string[], sourceScreen:number, fontCount:number, frameCount:number}
 *          | {ok:false, code:string, message:string}}
 */
export function buildDesignPackageFromArchive({ archiveBytes, name = "", firmwareType = "", targetModel = "pace-4", templateId = "", preferSourceScreen = 0 } = {}) {
  const bytes = Buffer.from(archiveBytes || []);
  if (!bytes.length) return { ok: false, code: "ARCHIVE_EMPTY", message: "源归档是空的。" };
  let rawEntries;
  try { rawEntries = readZipEntries(bytes); }
  catch (e) { return { ok: false, code: "ARCHIVE_UNREADABLE", message: `源归档读不出目录：${e?.message || e}` }; }

  const entries = rawEntries.map((e) => {
    const data = Buffer.from(e.data || []);
    const size = /\.png$/i.test(String(e.name || "")) ? pngSizeOfBytes(data) : { width: 0, height: 0 };
    return { name: e.name, data, width: size.width, height: size.height };
  });

  let parsed;
  try { parsed = importCorosPackage({ entries, watchfaceName: String(name || ""), firmwareType: String(firmwareType || ""), forceSourceScreen: Number(preferSourceScreen) > 0 ? Number(preferSourceScreen) : 0 }); }
  catch (e) { return { ok: false, code: e?.code === "PACKAGE_FORCED_RESOLUTION_MISSING" ? "FORCED_RESOLUTION_MISSING" : "IMPORT_FAILED", message: `归档解析失败：${e?.message || e}` }; }
  const design = parsed?.design;
  if (!design || !Array.isArray(design.components)) {
    return { ok: false, code: "IMPORT_EMPTY", message: "归档里没有可识别的设计主体（可能是成品包 / 恢复包）。" };
  }
  /* 2026-12-15：纯静态壁纸表盘（config 里所有 control_* 为空）也允许生成设计包 ——
     compileDesignPackageToCoros 的 staticMode（firmware.length===0）会用预览图烘成背景，
     产出可安装的静态表盘。此前一律判 IMPORT_EMPTY，导致后台「有源 ZIP」但 App 永远等待适配。 */
  const staticOnly = design.components.length === 0;

  const sourceScreen = Number(design?.importMeta?.sourceScreen) || 390;
  const masterDir = `watchface_${sourceScreen}x${sourceScreen}`;
  const factor = MASTER / sourceScreen;

  const assets = [];
  const background = decodePngDataUrl(parsed.background?.dataUrl);
  const aodBackground = decodePngDataUrl(parsed.aodBackground?.dataUrl);
  if (background) assets.push({ id: "bg_import", ext: "png", bytes: background });
  if (aodBackground) assets.push({ id: "aod_bg_import", ext: "png", bytes: aodBackground });
  if (!background) return { ok: false, code: "BACKGROUND_MISSING", message: "归档里没有背景图，无法生成设计包。" };

  /* 字模：组件的 officialFont.sourceDir 指向归档里的字模目录；
     同一个 fontId 只打一次；帧按 800/源屏放大，保持视觉尺寸。 */
  const fontDirs = new Map();
  for (const c of design.components || []) {
    const fontId = String(c?.style?.fontId || "");
    const dir = String(c?.style?.officialFont?.sourceDir || "");
    if (fontId && dir && !fontDirs.has(fontId)) fontDirs.set(fontId, dir);
  }
  const fonts = [];
  const missingFontDirs = [];
  let frameCount = 0;
  const scaleWarnings = [];
  for (const [fontId, dir] of fontDirs) {
    const prefix = `${masterDir}/${dir}/`;
    const list = entries
      .filter((e) => String(e.name || "").startsWith(prefix) && /\.png$/i.test(String(e.name || "")))
      .sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { numeric: true }));
    const frames = [];
    for (const e of list) {
      let data = Buffer.from(e.data);
      if (factor !== 1 && e.width && e.height) {
        try { data = resizePngBytes(data, Math.round(e.width * factor), Math.round(e.height * factor)); }
        catch { scaleWarnings.push(`${fontId}/${String(e.name).split("/").pop()} 放大失败（原样保留）`); }
      }
      frames.push({ name: String(e.name).split("/").pop(), bytes: data });
    }
    if (!frames.length) { missingFontDirs.push(dir); continue; }
    fonts.push({ id: fontId, frames });
    frameCount += frames.length;
  }
  /* 17B：只有「明确建模为外置字模目录、却一帧都取不到」才是真缺失。
     官方最小包（r17-333 / r17-450 / r17-152）全部使用固件内置字模号
     （01/02/03/01A）与内置语言字库（english_week 等），包内没有字模目录，
     这是合法档案，不再整单 FONTS_MISSING；导入后按内置字模正常编译/原样直出。 */
  if (!staticOnly && !fonts.length && missingFontDirs.length) {
    return { ok: false, code: "FONTS_MISSING", message: `归档里的字模目录没找到（config 指向的目录不在主分辨率下）：${missingFontDirs.slice(0, 4).join("、")}` };
  }
  if (!staticOnly && !fontDirs.size) {
    scaleWarnings.push("源归档只使用固件内置字模（01/02/03/语言字库），按内置字模保留");
  }
  if (staticOnly) scaleWarnings.push("源归档没有动态控件：生成的是静态表盘（时间/日期不会变）");

  const extraFiles = [];
  for (const f of parsed.sourceFiles || []) {
    const data = decodePngDataUrl(f.dataUrl);
    if (data && data.length) extraFiles.push({ name: String(f.name || ""), bytes: data });
  }

  const previewPng = pickPreview(entries, masterDir);
  if (!previewPng) return { ok: false, code: "PREVIEW_MISSING", message: "归档里没有预览图（watchface_customize.png / thmb.png）。" };

  const refs = designAssetRefs(design).refs;
  const assetCount = new Set(refs.map((r) => String(r.id))).size;
  const now = new Date();
  const manifest = {
    format: "coros-watchface-design",
    formatVersion: 1,
    id: `face-${crypto.randomBytes(6).toString("hex")}`,
    name: String(name || design?.importMeta?.name || "导入的表盘").trim() || "导入的表盘",
    master: { width: MASTER, height: MASTER },
    model: String(targetModel || "pace-4"),
    author: "",
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    thumbnail: "preview.png",
    stats: { componentCount: design.components.length, assetCount },
    srcTemplateId: templateId || null,
  };

  /* 17B：记录源包快照与投影基线（模型/资产/预览/字模内容哈希），供编译期判定
     「未修改 / 明确修改 / 用户清除 / 未建模透传」，不再靠调用方一个布尔开关猜。 */
  design.importMeta = {
    ...(design.importMeta || {}),
    importFontMode: fonts.length ? "custom" : (staticOnly ? "none" : "builtin"),
    builtinFontRefs: (parsed.diagnostics || []).filter((d) => d && d.code === "BUILTIN_FONT").length,
  };
  design.importMeta = {
    ...design.importMeta,
    sourceProjection: buildProjectionBaseline({ design, sourceBytes: bytes, previewPng, assets, fonts }),
  };

  const pkg = buildDesignPackage({ manifest, design, previewPng, assets, fonts, refs, extraFiles });
  if (!pkg.ok) {
    return { ok: false, code: "PACKAGE_FAILED", message: `${pkg.message || "设计包打包失败"}${pkg.missing?.length ? `（缺 ${pkg.missing.join("、")}）` : ""}` };
  }
  return {
    ok: true,
    zip: pkg.zip,
    entries: pkg.entries,
    warnings: [...(parsed.warnings || []), ...scaleWarnings].slice(0, 50),
    sourceScreen,
    fontCount: fonts.length,
    frameCount,
  };
}

export default { buildDesignPackageFromArchive };
