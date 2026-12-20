/* ============================================================
   editor-core/package.mjs — 设计稿 → 设计包 ZIP（R01 格式）
   ------------------------------------------------------------
   为什么在这里做：内核只有 `import_raster_font` 一个 stub，没有
   `build_package`（docs/APP-EDITOR-BLOCKERS.md B-W15-01）。但打包本身
   就是 `DesignPackage.buildDesignPackage`（浏览器可跑的纯函数），
   App 直接复用同一份实现，不重写 ZIP/清单逻辑。
   ============================================================ */
import { buildDesignPackage } from "../../../src/watchfaces/editor/DesignPackage.mjs";
import { designAssetRefs, dropMissingFontRefs } from "../../../src/watchfaces/editor/DesignValidate.mjs";
import { normalizeDesignForPublish } from "../../../src/watchfaces/editor/DesignRepair.mjs";
import { resolveResourceEntry, resolveSourceDir, stableHash } from "../../../src/watchfaces/editor/ResourceResolver.mjs";

/** 1×1 透明 PNG（preview.png 必须有，编译链只校验存在）。 */
export const PLACEHOLDER_PREVIEW_PNG = Uint8Array.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0,
  31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 218, 99, 252, 207, 192, 80, 15, 0, 4, 133, 1, 128,
  132, 169, 140, 33, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
]);

const IMAGE_ENTRY = /(?:^|\/)assets\/images\/([A-Za-z0-9_-]{1,64})\.([A-Za-z0-9]+)$/;

/** 从工程条目里抽出 `assets/images/<id>.<ext>`（App 导入的官方素材就是这种路径）。
    严格 V2 07：保留真实扩展名；同 id 多候选按源分辨率目录 → 路径字典序稳定选择，
    不再依赖 entries 遍历顺序，也不把非 PNG 强制成 png。 */
export function imageAssetsFromEntries(entries = [], resolutionDir = "") {
  const buckets = new Map();
  for (const entry of entries) {
    const path = String(entry?.path || "").replace(/\\/g, "/").replace(/^\/+/, "");
    const match = IMAGE_ENTRY.exec(path);
    if (!match) continue;
    const id = match[1];
    const ext = match[2].toLowerCase();
    const bytes = entry.data;
    const hash = bytes instanceof Uint8Array ? stableHash(bytes) : stableHash(String(entry?.dataUrl || ""));
    if (!buckets.has(id)) buckets.set(id, []);
    const under = resolutionDir && path.startsWith(`${resolutionDir}/`);
    buckets.get(id).push({ id, ext, bytes, hash, path, under });
  }
  const out = new Map();
  for (const [id, list] of buckets) {
    const sorted = [...list].sort((a, b) => {
      if (a.under !== b.under) return a.under ? -1 : 1;
      if (a.path !== b.path) return a.path < b.path ? -1 : 1;
      return a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0;
    });
    const chosen = sorted[0];
    out.set(id, { id, ext: chosen.ext, bytes: chosen.bytes });
  }
  return out;
}

function clampName(name) {
  const text = String(name ?? "").trim() || "我的表盘";
  /* 2026-12-15（对账）：网页 info.json 保留完整模板名（30 字），App 以前截到 20 字，
     导致同一款表盘的 watchFaceTemplateName 不一致。放宽到 40，不截断合法名称。 */
  return text.length > 40 ? text.slice(0, 40) : text;
}

/**
 * 把工程打成设计包。
 * @param {{design:object, entries?:Array<{path:string,data:Uint8Array}>, name?:string}} project
 * @param {{targetId:string, author?:string, name?:string, id?:string, extraAssets?:Array<{id:string,ext:string,bytes:Uint8Array}>, fonts?:Array<{id:string,frames:Array<{name:string,bytes:Uint8Array}>}>, now?:Date}} options
 * @returns {{ok:boolean, zip?:Uint8Array, entries?:string[], missing?:string[], message?:string}}
 */
export function buildProjectPackage(project, options = {}) {
  if (!project || !project.design || typeof project.design !== "object") {
    return { ok: false, message: "没有设计稿" };
  }
  const targetId = String(options.targetId || "").trim();
  if (!targetId) return { ok: false, message: "缺少目标机型" };

  let design = JSON.parse(JSON.stringify(project.design));
  /* 2026-12-15（站长：完整编辑器发出去报 [DESIGN_UNKNOWN_KEY] design/targetId / coverUri）：
     App 草稿信封会把页面用的 targetId / coverUri 塞在 design 上，它们不是 R01 设计稿键。
     打包前统一走网页发布同一个 normalizeDesignForPublish（顺手修 layerOrder 裸 id）。 */
  design = normalizeDesignForPublish(design).design;
  const assets = imageAssetsFromEntries(project.entries ?? [], resolveSourceDir({ design, entries: project.entries ?? [] }));

  /* 官方字模帧只在编辑器内存里（服务端按需返回），包里没有 assets/fonts/<id>/。
     不清掉引用的话编译会报 FONT_ASSET_MISSING 整单失败；清掉后退回模板字体，
     与网页 `dropMissingFontRefs` 同一策略，并把 dropped 交回 UI。 */
  const fontIds = new Set();
  const FONT_FRAME_RE = /^[A-Za-z0-9._-]{1,40}\.png$/i;
  for (const entry of project.entries ?? []) {
    const rel = String(entry?.path || "").replace(/\\/g, "/");
    const match = /(?:^|\/)assets\/fonts\/([A-Za-z0-9_-]{1,64})\/([^/]+)$/.exec(rel);
    if (match && FONT_FRAME_RE.test(match[2]) && entry?.data?.length) fontIds.add(match[1]);
  }
  /* FX-2222：官方字模是通过 options.fonts 进包的（assets/fonts/<id>/），
     不是 project.entries —— 不把它们算进来，dropMissingFontRefs 会把引用清掉，
     结果「带了字模却仍退回模板字体」。
     但 id 在 ≠ 帧真的进了包：buildDesignPackage 只收合法名字 + 非空字节的 PNG 帧。
     以前这里只看 id，一旦某套字模帧没解出来/全不合法，fontId 仍留着 ⇒
     编译报 FONT_ASSET_MISSING / FONT_ASSET_EMPTY。按同一过滤口径只算真有帧的 id。 */
  for (const font of options.fonts ?? []) {
    const id = String(font?.id || "").trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) continue;
    const frames = Array.isArray(font?.frames) ? font.frames : [];
    const landed = frames.some((frame) => FONT_FRAME_RE.test(String(frame?.name || "")) && frame?.bytes?.length > 0);
    if (landed) fontIds.add(id);
  }
  const droppedFonts = dropMissingFontRefs(design, fontIds);
  design = droppedFonts.design;

  /* 背景照片：App 预览用的是 `background.dataUri`（file:// 或 data:），
     但 R01 格式只认 `background.imageId` + `assets/images/<id>.png`。
     这里把照片注册成真实素材，再把 dataUri 拆掉 —— 否则打包校验会报
     `BACKGROUND_UNKNOWN_KEY`，而且照片根本进不了包（B4 的核心问题）。 */
  const background = design.background && typeof design.background === "object" ? design.background : null;
  if (background && background.dataUri) {
    const id = "bgphoto";
    const extra = (options.extraAssets ?? []).find((item) => item.id === id);
    delete background.dataUri;
    if (extra) {
      assets.set(id, { id, ext: String(extra.ext || "png").toLowerCase(), bytes: extra.bytes });
      background.imageId = id;
    } else {
      background.imageId = null;
    }
  }
  for (const extra of options.extraAssets ?? []) {
    if (!extra || !extra.id || !extra.bytes || !extra.bytes.length) continue;
    assets.set(String(extra.id), {
      id: String(extra.id),
      ext: String(extra.ext || "png").toLowerCase(),
      bytes: extra.bytes,
    });
  }

  /* design 里引用了但包里没有的图片 —— 直接返回 missing，让 UI 说出来。 */
  /* FX-2237v：官方导入稿的 AOD 背景是 `modeOverrides.aod.background.imageId = aod_bg_import`。
     旧草稿（修复前导入的）没有这个素材字节，照旧会整单失败；这里只对 **AOD 背景** 做降级：
     没有字节就把引用清空（不显示 AOD 背景），亮屏/其它图片仍严格校验。 */
  /* 设计里引用了但包里没有的图片：先从工程原始条目里按相对路径/文件名找回
     （导入官方模板的 image 组件、透传图标常常引用源包里的 recovered/... / icons/...）。
     找不到的才返回 missing 让 UI 说出来。 */
  const entryList = Array.isArray(project.entries) ? project.entries : [];
  const sourceDir = resolveSourceDir({ design, entries: entryList });
  const findEntryForAsset = (assetId) => {
    const hit = resolveResourceEntry(entryList, assetId, { sourceDir });
    return hit.ok ? hit.entry : null;
  };
  const aodBg = design?.modeOverrides?.aod?.background;
  if (aodBg && typeof aodBg === "object" && aodBg.imageId && !assets.has(String(aodBg.imageId))) {
    aodBg.imageId = null;
  }
  const collectMissing = () => {
    const { refs: current } = designAssetRefs(design);
    return current.filter((ref) => ref && !ref.bad && String(ref.kind || "").startsWith("image") && !assets.has(String(ref.id)));
  };
  let stillMissing = collectMissing();
  for (const ref of stillMissing) {
    const id = String(ref.id);
    const entry = findEntryForAsset(id);
    if (!entry || !entry.data || !entry.data.length) continue;
    const ext = (String(entry.path || "").split(".").pop() || "png").toLowerCase();
    assets.set(id, {id, ext, bytes: entry.data});
  }
  const { refs, unique } = designAssetRefs(design);
  const missing = [];
  for (const ref of refs) {
    if (!ref || ref.bad) continue;
    if (!String(ref.kind || "").startsWith("image")) continue;
    if (!assets.has(String(ref.id))) missing.push(String(ref.id));
  }
  if (missing.length) {
    return { ok: false, missing, message: `缺图片素材：${missing.join("、")}` };
  }

  const now = options.now instanceof Date ? options.now : new Date();
  const id = String(options.id || `app-${now.getTime().toString(36)}`).replace(/[^A-Za-z0-9._-]/g, "-");
  const manifest = {
    format: "coros-watchface-design",
    formatVersion: 1,
    id,
    name: clampName(options.name ?? project.name),
    master: { width: 800, height: 800 },
    model: targetId,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    author: String(options.author ?? ""),
    thumbnail: "preview.png",
    stats: {
      componentCount: Array.isArray(design.components) ? design.components.length : 0,
      assetCount: unique,
    },
  };

  const built = buildDesignPackage({
    manifest,
    design,
    previewPng: options.previewPng ?? PLACEHOLDER_PREVIEW_PNG,
    assets: [...assets.values()],
    fonts: Array.isArray(options.fonts) ? options.fonts : [],
    refs,
    extraFiles: Array.isArray(options.extraFiles) ? options.extraFiles : [],
  });
  return {...built, dropped: droppedFonts.dropped};
}
