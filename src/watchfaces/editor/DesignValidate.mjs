/* ============================================================
   R01 · 设计包校验器（同构：浏览器 + Node 同一份）
   ------------------------------------------------------------
   这是 R01 的硬产出（§2.4）。客户端导出前自检（R10）与服务端收到后校验（R12）
   必须跑**这同一份代码** —— 否则"客户端觉得合法、服务端读不懂"迟早发生。

   ⚠ 三条形状约定，都是本仓反复出事的地方：
     ① **入参是已解包的 `{manifest, design, entries}`，不是 zip 字节**（偏离 §2.4 写的
        `validateDesignPackage(zip)`，理由与代价见 docs/R01-STATUS.md）。
        给字节一律 `PKG_NOT_UNZIPPED` 明确拒绝，**不许**静默通过。
     ② **只读，绝不改写被校验的对象**，并且拒绝任何深度上的 `__proto__`/`constructor`/`prototype`
        自有键（§2.4 最后一条）。实测 `JSON.parse('{"__proto__":{...}}')` 会把 `__proto__`
        做成**自有可枚举键**（不会自动污染原型），所以必须按 `Object.keys` 扫出来主动拒绝。
     ③ 报错字符串一律 `[CODE] 路径: 中文说明`，路径能定位到具体键（§4.5 的要求）。
        机器要用的码同时进 `codes` 数组，别去 parse 中文。
   ============================================================ */
import {
  DESIGN_ASSET_DIRS,
  DESIGN_COMPONENT_TYPES,
  DESIGN_FORMAT,
  DESIGN_FORMAT_VERSION,
  DESIGN_MASTER,
  DESIGN_MODELS,
  DESIGN_REQUIRED_ENTRIES,
  DESIGN_THUMBNAIL_NAME,
  MODEL_DISPLAY_BY_ID,
  SUPPORTED_FORMAT_VERSIONS,
} from "./DesignSchema.mjs";
import { projectedComponentId } from "./DesignLayerModel.mjs";
/* FX-1343：配置资产键的唯一真源（校验器不另抄一份键名清单）。 */
import { CONFIG_ASSET_BY_ID, CONFIG_ASSET_LAYER_IDS } from "./ConfigAssets.mjs";
import { REMOVED_COMPONENT_KEYS } from "./RemovedLayers.mjs";
/* FX-1351：太阳页素材块的角色/尺寸判据（与编译/预览同一份纯模块）。 */
import { SUN_PAGE_ICONS, normalizeSunPageIcon } from "./SunPage.mjs";
/* FX-1352：气压/潮汐页图标校验（与太阳页共用 ChartPageShared）。 */
import { normalizePageIcon } from "./ChartPageShared.mjs";
/* FX-1496 B2：动画的帧数上限与时长区间只认 AnimationModel（校验器不写第二套数字）。 */
import { MAX_ANIMATION_FRAMES, MAX_ANIMATION_DELAY, MIN_ANIMATION_DELAY } from "./AnimationModel.mjs";
/* FX-1680：背景图裁剪形状的唯一枚举（校验 / 预览 / 编译同一份）。 */
import { BACKGROUND_CROP_SHAPES } from "./DesignBackground.mjs";
/* FX-1496 B5：字段状态帧的帧数与 dataURL 判据只认 OfficialStateFrames。 */
import { normalizeStateFrameFill, stateFrameFillKinds } from "./OfficialStateFrames.mjs";
/* FX-1708：状态 spot 的官方图标（云端图标包）与字段状态帧共用 `stateFrameFills`。 */
import { STATUS_ICON_SETS, normalizeStatusIconFill } from "./OfficialStatusIcons.mjs";
import { THEME_ROLES } from "./DesignTheme.mjs";
import { REMIX_ORIGINS } from "./RemixModel.mjs";
import { MOVE_STYLES, MOVE_STYLE_FRAME_COUNT } from "./MoveStyles.mjs";

/**
 * R02 要给组件加新字段时，**只在这里登记**（校验器主体不再被改）。
 * 空数组是有意为之：没有登记过的键 = 未知键 = 报错，避免两边各写各的形状。
 */
export const DESIGN_COMPONENT_EXTRA_KEYS = ["layerClass", "sourceLayerId"];
/** 同上，但作用于 design 顶层。 */
/* FX-1520l：导入稿保留 `importMeta`（源机型 / unknownKeys / sourceConfig 原文）。
   以前它会被校验器判 `DESIGN_UNKNOWN_KEY`，导入稿发布时会整单失败；
   现在作为**只读元数据**放行，发布链只读不写（透传未建模键时用到）。 */
export const DESIGN_TOP_LEVEL_EXTRA_KEYS = ["importMeta",
  /* CLINK-G15：Remix 血统（全部可选；旧稿缺省 = made / 行为不变）。 */
  "origin", "remixOf", "replacedParts", "sourceSha",
  /* CLINK-G17：图标来源标记（publish rights 用；旧稿缺省 = 不声明）。 */
  "iconSource",
  /* CLINK-G18：久坐三风格的本机帧（只存用户导入的合成 PNG；旧稿缺省 = 模板原样）。 */
  "moveStyles"];

const MANIFEST_KEYS = ["format", "formatVersion", "id", "name", "master", "model",
  "createdAt", "updatedAt", "author", "thumbnail", "stats",
  /* FX-1532：草稿/设计包都可能记着「从哪份源模板来的」—— 模板字模按它取，
     以前只在编辑器内部用，发布时被判成未知键整单拒绝（站长实测 16 处报错）。 */
  "srcTemplateId"];
export const DESIGN_KEYS = ["version", "background", "components", "modeOverrides", "editorGroups", "editorGuides",
  /* FX-1533：亮屏前景图（固件 time_center_polygon_icon2 位，能盖住时间/日期）。 */
  "foreground",
  /* FX-1273：三类层（可选）。旧稿没有它们 = 行为不变。 */
  /* FX-1281：运动分隔（可选，烘焙件；发布时画进背景，不是固件键）。 */
  /* FX-1343：配置图标覆盖层（负号）+ 删除留痕（恢复接口）。旧稿缺省 = {} / []。 */
  "exerciseSeparator", "sprites", "backgroundElements", "nativeData",
  "configAssetOverrides", "removedLayers",
  /* FX-1364：发布元信息覆盖（版本 / 模板 ID / 清单名 / 语言 / 清空空键）与三带顺序。 */
  "publishMeta", "layerBandOrder",
  /* FX-1368：逐层跨类换序的唯一顺序表。 */
  "layerOrder",
  /* FX-1496 B2：原生精灵动画（`{enabled,x,y,width,height,frames,delays}`，亮屏专有）。
     旧稿没有它 = 行为不变；有它才写 `cl_animation_*` 三键与 `cl_animation_<NN>/` 帧目录。 */
  "animation",
  /* FX-1496 B5：用本机官方素材库填的「字段状态帧」（uv / aqi / sedentary，每类一串 PNG dataURL）。 */
  "stateFrameFills",
  /* CLINK-G13：设计时主题（rows / groupColors / roleColors）；固件 14 行主题色仍走 publishMeta。 */
  "theme"];
const COMPONENT_KEYS = ["id", "type", "name", "box", "rotation", "opacity", "visible", "locked", "z", "binding", "style"];
const BACKGROUND_KEYS = ["color", "opacity", "imageId", "zoom", "offsetX", "offsetY", "gradient", "cropShape"];
const POLLUTED_KEYS = ["__proto__", "constructor", "prototype"];
const ID_RE = /^[A-Za-z0-9._-]{1,80}$/;
const ASSET_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const HEX_RE = /^#[0-9A-Fa-f]{6}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
/** design.json 软上限：超过只是警告（内存里画得动，但 diff 与传输会很贵）。 */
const DESIGN_TEXT_SOFT_LIMIT = 2_000_000;

/** 资源在包里的规范路径（**唯一来源**：R10 写文件、R12 取文件都调它，别自己拼）。 */
export function designAssetPath(kind, id) {
  const dir = DESIGN_ASSET_DIRS[kind];
  if (!dir) return null;
  if (kind === "fonts") return `${dir}/${id}`;
  return `${dir}/${id}.png`;
}

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const finite = (v) => typeof v === "number" && Number.isFinite(v);

export function validateDesignPackage(pkg) {
  const codes = [];
  const errors = [];
  const warnings = [];
  /** 结构化诊断（R05 的前后对账要按 `code + where` 比对"是不是新错误"，**不许去 parse 中文**）。 */
  const items = [];
  const err = (code, where, msg) => {
    codes.push(code); errors.push(`[${code}] ${where}: ${msg}`);
    items.push({ severity: "error", code, where, message: msg });
  };
  const warn = (code, where, msg) => {
    codes.push(code); warnings.push(`[${code}] ${where}: ${msg}`);
    items.push({ severity: "warning", code, where, message: msg });
  };

  /* ---- 0. 形态：必须是已解包的 {manifest, design, entries} ---- */
  if (pkg instanceof Uint8Array || pkg instanceof ArrayBuffer || typeof pkg === "string") {
    return { ok: false, errors: [`[PKG_NOT_UNZIPPED] pkg: 校验器只收已解包的对象 {manifest, design, entries}；zip 字节请先解包（R10/R12 各解一次）`],
      codes: ["PKG_NOT_UNZIPPED"], warnings: [],
      items: [{ severity: "error", code: "PKG_NOT_UNZIPPED", where: "pkg", message: "校验器只收已解包的对象 {manifest, design, entries}；zip 字节请先解包（R10/R12 各解一次）" }] };
  }
  if (!isObj(pkg)) {
    return { ok: false, errors: ["[PKG_MISSING] pkg: 入参必须是一个对象"], codes: ["PKG_MISSING"], warnings: [],
      items: [{ severity: "error", code: "PKG_MISSING", where: "pkg", message: "入参必须是一个对象" }] };
  }

  /* ---- 1. 原型污染（先扫，后面任何深度访问都建立在它干净的前提上） ---- */
  const polluted = [];
  const scan = (node, where, depth) => {
    if (depth > 32 || node === null || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach((item, i) => scan(item, `${where}[${i}]`, depth + 1)); return; }
    for (const key of Object.keys(node)) {
      if (POLLUTED_KEYS.includes(key)) { polluted.push(`${where}/${key}`); continue; }
      scan(node[key], `${where}/${key}`, depth + 1);
    }
  };
  scan(pkg.manifest, "manifest", 0);
  scan(pkg.design, "design", 0);
  if (polluted.length) err("PROTO_POLLUTION_KEY", polluted[0], "出现原型污染键（__proto__/constructor/prototype），一律拒绝");

  /* ---- 2. entries：包内路径清单 ---- */
  const entries = new Set();
  if (pkg.entries === undefined) {
    warn("ENTRIES_MISSING", "entries", "没给包内文件清单，资源存在性与预览图检查跳过");
  } else if (!Array.isArray(pkg.entries) || pkg.entries.some((e) => typeof e !== "string")) {
    err("ENTRIES_INVALID", "entries", "必须是字符串数组（zip 内的相对路径清单）");
  } else {
    for (const raw of pkg.entries) {
      const p = raw.trim();
      if (p.startsWith("/") || p.includes("\\") || p.split("/").includes("..")) {
        err("ENTRY_PATH_UNSAFE", `entries/${raw}`, "包内路径必须是相对、`/` 分隔、不含 `..`");
        continue;
      }
      const clean = p.replace(/^\.\//, "").replace(/\/+$/, "");
      if (clean) entries.add(clean);
    }
    for (const need of DESIGN_REQUIRED_ENTRIES) {
      if (!entries.has(need) && need !== DESIGN_THUMBNAIL_NAME) err("ENTRY_REQUIRED_MISSING", `entries/${need}`, "设计包缺少必需文件");
    }
  }
  const hasEntries = entries.size > 0;

  /* ---- 3. manifest ---- */
  const m = pkg.manifest;
  if (!isObj(m)) {
    err("MANIFEST_MISSING", "manifest", "必须存在且是对象");
  } else {
    for (const k of Object.keys(m)) {
      if (!MANIFEST_KEYS.includes(k)) {
        if (k === "starterRef") err("STARTER_REF_FORBIDDEN", "manifest/starterRef", "starter 是服务端内部事实，设计包不引用（决策见 docs/R01-STATUS.md §2）");
        else err("MANIFEST_UNKNOWN_KEY", `manifest/${k}`, `未知键（允许：${MANIFEST_KEYS.join(", ")}）`);
      }
    }
    if (m.format !== DESIGN_FORMAT) err("FORMAT_MISMATCH", "manifest/format", `必须是 "${DESIGN_FORMAT}"`);
    if (!finite(m.formatVersion) || !Number.isInteger(m.formatVersion)) err("FORMAT_VERSION_INVALID", "manifest/formatVersion", "必须是整数");
    else if (!SUPPORTED_FORMAT_VERSIONS.includes(m.formatVersion)) err("FORMAT_VERSION_UNSUPPORTED", "manifest/formatVersion", `不支持的版本 ${m.formatVersion}（本校验器支持 ${SUPPORTED_FORMAT_VERSIONS.join("/")}）`);
    else if (m.formatVersion !== DESIGN_FORMAT_VERSION) warn("FORMAT_VERSION_NOT_LATEST", "manifest/formatVersion", `可以读，但不是当前版本 ${DESIGN_FORMAT_VERSION}`);
    if (typeof m.id !== "string" || !ID_RE.test(m.id)) err("ID_INVALID", "manifest/id", "字符集 [A-Za-z0-9._-]，长度 1–80");
    if (typeof m.name !== "string" || m.name.trim().length < 1 || m.name.length > 120) err("NAME_INVALID", "manifest/name", "长度 1–120");
    if (!isObj(m.master) || m.master.width !== DESIGN_MASTER.width || m.master.height !== DESIGN_MASTER.height) {
      err("MASTER_NOT_800", "manifest/master", `母版恒为 ${DESIGN_MASTER.width}×${DESIGN_MASTER.height}（铁律 3）`);
    }
    if (typeof m.model !== "string" || !MODEL_DISPLAY_BY_ID[m.model]) {
      err("MODEL_UNKNOWN", "manifest/model", `必须是设备表里的字面值（${DESIGN_MODELS.map((x) => x.model).join(", ")}）`);
    }
    for (const k of ["createdAt", "updatedAt"]) {
      if (typeof m[k] !== "string" || !ISO_RE.test(m[k]) || Number.isNaN(Date.parse(m[k]))) err("TIMESTAMP_INVALID", `manifest/${k}`, "必须是 ISO8601");
    }
    if (typeof m.author !== "string") err("AUTHOR_INVALID", "manifest/author", "必须是字符串（可空串，投稿时再补）");
    if (m.thumbnail !== DESIGN_THUMBNAIL_NAME) err("THUMBNAIL_INVALID", "manifest/thumbnail", `必须是 "${DESIGN_THUMBNAIL_NAME}"`);
    else if (hasEntries && !entries.has(DESIGN_THUMBNAIL_NAME)) err("THUMBNAIL_MISSING", "entries/preview.png", "manifest 说有预览图，包里没有");
    if (!isObj(m.stats)) err("STATS_MISSING", "manifest/stats", "必须是 {componentCount, assetCount}");
  }

  /* ---- 4. design 主体 ---- */
  const d = pkg.design;
  const componentIds = new Set();
  // 资源引用**只扫这一遍**（R05 的 stats 重算也调 `designAssetRefs`，两份实现会立刻对不上）。
  const referencedAssets = designAssetRefs(d).refs;
  if (!isObj(d)) {
    err("DESIGN_MISSING", "design", "必须存在且是对象");
  } else {
    for (const k of Object.keys(d)) {
      if (!DESIGN_KEYS.includes(k) && !DESIGN_TOP_LEVEL_EXTRA_KEYS.includes(k)) err("DESIGN_UNKNOWN_KEY", `design/${k}`, "未知顶层键");
    }
    if (d.version !== DESIGN_FORMAT_VERSION) err("DESIGN_VERSION_UNSUPPORTED", "design/version", `必须是 ${DESIGN_FORMAT_VERSION}`);
    validateBackground(d.background, err);
    validateTheme(d.theme, err);
    validateRemix(d, err);
    validateMoveStyles(d.moveStyles, err);
    if (!Array.isArray(d.components)) {
      err("COMPONENTS_NOT_ARRAY", "design/components", "必须是数组");
    } else {
      if (d.components.length === 0) warn("COMPONENTS_EMPTY", "design/components", "空画布可以存草稿，但别拿它去发布");
      d.components.forEach((c, i) => validateComponent(c, `design/components[${i}]`, i, err, warn, componentIds));
    }
    validateModeOverrides(d.modeOverrides, m, componentIds, err, warn, d);
  /* FX-1533：亮屏前景图（顶层 design/foreground）。 */
  if (d.foreground !== undefined && d.foreground !== null) {
    if (!isObj(d.foreground)) {
      err("FOREGROUND_TYPE", "design/foreground", "必须是对象（{ imageId }）");
    } else if (d.foreground.imageId !== undefined && typeof d.foreground.imageId !== "string") {
      err("FOREGROUND_IMAGE", "design/foreground/imageId", "必须是字符串（素材 id 或空串）");
    }
  }
    /* FX-1214：编辑器分组（可选）。旧设计没有这个字段 = 空数组，行为不变。 */
    validateEditorGroups(d.editorGroups, componentIds, err, d);
    /* FX-1271：项目参考线（可选，编辑器专用）。编译器不读 —— 发布产物里不出现。 */
    validateEditorGuides(d.editorGuides, err);
    /* FX-1273：三类层（可选）。id 与组件共用一份去重集合（投影后不能撞名）。 */
    validateLayerArrays(d, componentIds, err);
    /* FX-1281：运动分隔（可选，烘焙件）。形状照上游 exerciseSeparator（enabled/x/y/size/scale/color）。 */
    validateExerciseSeparator(d.exerciseSeparator, err);
    /* FX-1343：配置图标覆盖层（本单只有负号两键）+ 删除留痕（恢复接口）。 */
    validateConfigAssetOverrides(d, err, warn);
    /* FX-1364：发布元信息与三类层带顺序（都只是我们 IR 的编辑偏好，发布时按白名单取值）。 */
    validatePublishMeta(d.publishMeta, err);
    validateLayerBandOrder(d.layerBandOrder, err);
    validateLayerOrder(d.layerOrder, err);
    /* FX-1496 B2：原生精灵动画（可选；亮屏专有，帧以 dataURL 随设计稿走）。
       形状不符就整单拒绝 —— 静默忽略会变成「预览会动、表上不动」。 */
    validateAnimation(d.animation, err, warn);
    /* FX-1496 B5：用本机官方素材库填的字段状态帧（可选；每类必须正好 N 帧）。 */
    validateStateFrameFills(d.stateFrameFills, err, warn);
  }

  /* ---- 5. 资源引用 ⇄ entries 双向核对 ---- */
  const uniqueAssetIds = new Set();
  for (const ref of referencedAssets) if (!ref.bad) uniqueAssetIds.add(`${ref.kind}:${ref.id}`);
  /* 严格 V2 07：图片按真实 MIME 保留扩展名（jpeg/webp/gif 不硬写成 png）。
     引用是否落地按「同一 imageId + 受支持图片扩展名」核对，不能只认 .png，
     否则 App 相册选的 jpg 照片打出来是 bgphoto.jpg 却被判 IMAGE_ASSET_MISSING。 */
  const imageAssetPathsOf = (id) => {
    const prefix = `${DESIGN_ASSET_DIRS.images}/${id}.`;
    return [...entries].filter((p) => p.startsWith(prefix) && /^(?:png|jpe?g|webp|gif)$/i.test(p.slice(prefix.length)));
  };
  const referencedImagePaths = new Set();
  for (const ref of referencedAssets) {
    if (!ref.bad && ref.kind === "images") for (const p of imageAssetPathsOf(ref.id)) referencedImagePaths.add(p);
  }
  if (hasEntries) {
    for (const ref of referencedAssets) {
      if (ref.bad) { err("ASSET_ID_INVALID", ref.where, `资源 id "${ref.id}" 字符集不合法（[A-Za-z0-9_-]{1,64}）`); continue; }
      if (ref.kind === "images") {
        if (!entries.has(ref.path) && !imageAssetPathsOf(ref.id).length) {
          err("IMAGE_ASSET_MISSING", ref.where, `引用了 ${ref.id}，但包里找不到 ${ref.path}（或同 id 的 jpg/webp/gif）`);
        }
        continue;
      }
      /* 字库：目录里有字形才算。缺目录与"有目录没字形"是两回事，报两个码，
         因为前者的修法是补文件、后者的修法是别导空壳。 */
      const kids = [...entries].some((p) => p.startsWith(`${ref.path}/`));
      if (kids) continue;
      if (entries.has(ref.path)) err("FONT_ASSET_EMPTY", ref.where, `${ref.path}/ 目录里没有字形文件`);
      else err("FONT_ASSET_MISSING", ref.where, `引用了字库 ${ref.id}，但包里找不到 ${ref.path}/`);
    }
    for (const p of entries) {
      if (p.startsWith(`${DESIGN_ASSET_DIRS.images}/`) && !referencedImagePaths.has(p)
        && !referencedAssets.some((r) => r.path === p)) {
        warn("ASSET_UNREFERENCED", `entries/${p}`, "包里有图但没组件引用（发布前值得清一下）");
      }
    }
  }

  /* ---- 5b. stats 只是快查值，但说谎就要报错（冗余不等于可以不真） ---- */
  if (isObj(m) && isObj(pkg.design) && Array.isArray(pkg.design.components)) {
    if (Number.isInteger(m.stats?.componentCount) && m.stats.componentCount !== pkg.design.components.length) {
      err("STATS_COMPONENT_COUNT_MISMATCH", "manifest/stats/componentCount",
        `说 ${m.stats.componentCount} 个，实际 ${pkg.design.components.length} 个`);
    }
    if (Number.isInteger(m.stats?.assetCount) && hasEntries && m.stats.assetCount !== uniqueAssetIds.size) {
      err("STATS_ASSET_COUNT_MISMATCH", "manifest/stats/assetCount",
        `说 ${m.stats.assetCount} 个资源，design.json 实际引用 ${uniqueAssetIds.size} 个（去重后）`);
    }
  }

  /* ---- 6. 不许内联 base64 + 体积软上限 ---- */
  const inlineHit = [];
  const scanInline = (node, where, depth) => {
    if (depth > 32 || node === null) return;
    if (typeof node === "string") {
      /* FX-1343：配置图标替换按合同就是 `replacement.dataUrl`（小尺寸图标；
         编译时真写 PNG 文件）。它不是「组件资源内联」，只对这一条路径开豁免。 */
      if (/^design\/configAssetOverrides\/[^/]+\/replacement\/dataUrl$/.test(where)) return;
      /* FX-1351：太阳页的 4 张图标同理（用户从本机选的 PNG，编译时写成
         studio/sunpage-<role>/00.png）。只对这四个角色开豁免。 */
      if (/^design\/components\[\d+\]\/style\/sunPage\/icons\/[a-z]+\/dataUrl$/.test(where)) return;
      /* FX-1352：气压/潮汐页的同一条（1 张图标 PNG）。
         FX-1353：以及 3 张图表结构素材（背景 / 柱遮罩 / 无数据遮罩）。 */
      if (/^design\/components\[\d+\]\/style\/chartPage\/icon\/dataUrl$/.test(where)) return;
      if (/^design\/components\[\d+\]\/style\/chartPage\/(assets\/[A-Za-z]+|plot\/[A-Za-z]+)\//.test(where)) {
        if (/\/dataUrl$/.test(where)) return;
      }
      /* FX-1496 B2：原生精灵动画的帧同理 —— 用户从本机挑的 PNG，编译时按目标分辨率
         写成 `cl_animation_<NN>/00.png…`（B1/B3 已落地）。它不是「组件资源内联」：
         帧数有 44 上限，MIP 机型还要过 64KB 适配（超了丢帧或退成静止图）。 */
      if (/^design\/animation\/frames\[\d+\]$/.test(where)) return;
      /* FX-1496 B5：字段状态帧同理（官方位图，编译时写成
         `studio/wi_status_*` 或模板那个等级目录）。
         FX-1708：键名统一放宽到 `[a-z_]+` —— 状态 spot（bluetooth_on/dnd_off/sleep_mode/
         sleep_hrv/weather_direction）也走这一条；**键本身**由 validateStateFrameFills 逐个校验。 */
      if (/^design\/stateFrameFills\/[a-z_]+\[\d+\]$/.test(where)) return;
      /* CLINK-G18：久坐三风格的本机帧（每套 6 张合成 PNG；只存这台设备，导出仍 BLOCKED）。 */
      if (/^design\/moveStyles\/(figure|hourglass|ring)\/frames\[\d+\]$/.test(where)) return;
      if (node.startsWith("data:") || node.startsWith("iVBOR")) inlineHit.push(where);
      return;
    }
    if (typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach((item, i) => scanInline(item, `${where}[${i}]`, depth + 1)); return; }
    for (const key of Object.keys(node)) scanInline(node[key], `${where}/${key}`, depth + 1);
  };
  scanInline(pkg.design, "design", 0);
  if (inlineHit.length) err("ASSET_INLINE_FORBIDDEN", inlineHit[0], "资源必须以 id 引用 assets/ 下的文件，不许内联 base64（铁律 1：会炸内存）");
  if (typeof pkg.designText === "string" && pkg.designText.length > DESIGN_TEXT_SOFT_LIMIT) {
    warn("DESIGN_TOO_LARGE", "design", `design.json 文本 ${pkg.designText.length} 字符，超过软上限 ${DESIGN_TEXT_SOFT_LIMIT}`);
  }

  return { ok: errors.length === 0, errors, codes, warnings, items };
}

/**
 * 资源引用扫描（**唯一实现**：校验器 §5 与 R05 的 `stats` 重算都调它）。
 * 按**键名**扫（binding 里放什么键由 R02 定，校验器不猜组件语义）：
 * `imageId` / `fontId` / `assets` 三个键名，扫 background + components。
 *
 * ★背景的 `imageId` 也算引用：R03 渲染器会真去取它（画不出背景图是看得见的事故）。
 *   R01 当初只在 validateBackground 里查了格式、没进引用表 ⇒ 包里缺这张图**校验器不报错**、
 *   `stats.assetCount` 也跟着少算一个（R03 实测踩到，判据 ㉙）。
 * @returns {{refs:Array, total:number, unique:number}} `unique` = 去重后的合法引用数（`kind:id`）
 */
export function designAssetRefs(design) {
  const refs = [];
  if (!isObj(design)) return { refs, total: 0, unique: 0 };
  collectAssetRefs(design.background, "design/background", refs);
  if (Array.isArray(design.components)) {
    design.components.forEach((component, index) => collectAssetRefs(component, `design/components[${index}]`, refs));
  }
  /* FX-1273：三类层里的 imageId / fontId 也是真引用（精灵图、背景文字字体）。 */
  for (const key of ["sprites", "backgroundElements", "nativeData"]) {
    if (Array.isArray(design[key])) design[key].forEach((item, index) => collectAssetRefs(item, `design/${key}[${index}]`, refs));
  }
  /* FX-1204：息屏覆盖里的 imageId / fontId 也是**真引用**（AOD 专属背景、AOD 字体）。
     以前只扫亮屏 components ⇒ manifest 说 7 个、校验器算 6 个（STATS_ASSET_COUNT_MISMATCH），
     而且 AOD 专属资源缺失也查不出来。这里与 countDesignAssets 的扫描范围对齐。 */
  collectAssetRefs(design.modeOverrides, "design/modeOverrides", refs);
  /* FX-1533：亮屏前景图也会随包（缺了编译会拒）。 */
  collectAssetRefs(design.foreground, "design/foreground", refs);
  const unique = new Set();
  for (const ref of refs) if (!ref.bad) unique.add(`${ref.kind}:${ref.id}`);
  return { refs, total: refs.length, unique: unique.size };
}

/**
 * FX-1175：把「包里没有字库」的 `fontId` 引用清成 `null`。
 *
 * 为什么需要：字库帧是**浏览器**栅格化后随发布请求上来的（服务端没有字体）。
 * 只要客户端版本旧一步、或某个组件渲染失败，`design.json` 就会引用
 * `assets/fonts/<id>/` 而包里没有那个目录 —— 校验器回 `FONT_ASSET_MISSING`，
 * 整单发布直接死掉，用户看到的就是「刚刚还能发布，现在一直失败」。
 * 发布**不能**因为一个可选资源整单失败：清掉引用后编译链会退回载体模板的
 * `01/02/03`（`resolveComponentFont` 的既定行为），表盘照样能装，
 * 代价只是这几个组件的字形跟预览不一致 —— 所以调用方必须把 `dropped` 说出来。
 *
 * 只改 `fontId`，不动 `fontFamily`：字体名留着，下一次刷新页面重发时还能重新出字库。
 *
 * @param {object} design 设计稿（不改入参，返回深拷贝）
 * @param {Iterable<string>|Set<string>} availableIds 包里真有的字库 id
 * @returns {{design:object, dropped:Array<{id:string, where:string}>}}
 */
export function dropMissingFontRefs(design, availableIds) {
  const have = availableIds instanceof Set ? availableIds : new Set(availableIds || []);
  const dropped = [];
  const walk = (node, where, depth) => {
    if (depth > 16 || node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, `${where}[${index}]`, depth + 1));
      return;
    }
    for (const key of Object.keys(node)) {
      const value = node[key];
      if (key === "fontId" && typeof value === "string") {
        if (value && !have.has(value)) {
          node[key] = null;
          dropped.push({ id: value, where: `${where}/${key}` });
        }
        continue;
      }
      walk(value, `${where}/${key}`, depth + 1);
    }
  };
  const out = JSON.parse(JSON.stringify(design || {}));
  walk(out, "design", 0);
  return { design: out, dropped };
}

function validateTheme(theme, err) {
  if (theme === undefined || theme === null) return;
  if (!isObj(theme)) { err("THEME_TYPE", "design/theme", "必须是对象"); return; }
  for (const key of Object.keys(theme)) {
    if (!["rows", "groupColors", "roleColors"].includes(key)) err("THEME_UNKNOWN_KEY", `design/theme/${key}`, "未知键");
  }
  if (!Array.isArray(theme.rows)) err("THEME_ROWS", "design/theme/rows", "必须是二维颜色数组");
  else {
    theme.rows.forEach((row, index) => {
      if (!Array.isArray(row)) err("THEME_ROW", `design/theme/rows[${index}]`, "每一行必须是颜色数组");
      else row.forEach((color, i) => {
        if (!/^#[0-9a-f]{6}$/i.test(String(color || ""))) err("THEME_COLOR", `design/theme/rows[${index}][${i}]`, "必须是 #RRGGBB");
      });
    });
  }
  const map = (value, where, roles = false) => {
    if (value === undefined) return;
    if (!isObj(value)) { err("THEME_MAP", where, "必须是对象"); return; }
    for (const [key, color] of Object.entries(value)) {
      if (roles && !THEME_ROLES.includes(key)) err("THEME_ROLE", `${where}/${key}`, "未知颜色角色");
      if (!/^#[0-9a-f]{6}$/i.test(String(color || ""))) err("THEME_COLOR", `${where}/${key}`, "必须是 #RRGGBB");
    }
  };
  map(theme.groupColors, "design/theme/groupColors");
  map(theme.roleColors, "design/theme/roleColors", true);
}

/* CLINK-G15：Remix 血统字段（全部可选；旧稿没有它们 = made / 行为不变）。 */
function validateRemix(design, err) {
  const origin = design?.origin;
  if (origin !== undefined && !REMIX_ORIGINS.includes(origin)) {
    err("ORIGIN_INVALID", "design/origin", `必须是 ${REMIX_ORIGINS.join(" / ")}`);
  }
  if (design?.remixOf !== undefined && design.remixOf !== null) {
    const remixOf = design.remixOf;
    if (!isObj(remixOf)) {
      err("REMIX_OF_TYPE", "design/remixOf", "必须是对象或 null");
    } else {
      for (const key of Object.keys(remixOf)) {
        if (!["faceKey", "sourceSha", "name"].includes(key)) err("REMIX_OF_UNKNOWN_KEY", `design/remixOf/${key}`, "未知键");
      }
      if (typeof remixOf.faceKey !== "string" || !remixOf.faceKey.trim()) {
        err("REMIX_FACE_KEY_INVALID", "design/remixOf/faceKey", "必须是非空字符串");
      }
      if (remixOf.sourceSha !== undefined && typeof remixOf.sourceSha !== "string") {
        err("REMIX_SOURCE_SHA_INVALID", "design/remixOf/sourceSha", "必须是字符串");
      }
      if (remixOf.name !== undefined && typeof remixOf.name !== "string") {
        err("REMIX_NAME_INVALID", "design/remixOf/name", "必须是字符串");
      }
    }
  }
  if (design?.replacedParts !== undefined) {
    if (!Array.isArray(design.replacedParts)) {
      err("REPLACED_PARTS_TYPE", "design/replacedParts", "必须是数组");
    } else {
      const seen = new Set();
      design.replacedParts.forEach((item, index) => {
        const where = `design/replacedParts[${index}]`;
        if (!isObj(item)) { err("REPLACED_PART_TYPE", where, "必须是对象"); return; }
        for (const key of Object.keys(item)) {
          if (!["originalId", "newId"].includes(key)) err("REPLACED_PART_UNKNOWN_KEY", `${where}/${key}`, "未知键");
        }
        for (const key of ["originalId", "newId"]) {
          if (typeof item[key] !== "string" || !ID_RE.test(item[key])) {
            err("REPLACED_PART_ID_INVALID", `${where}/${key}`, "字符集 [A-Za-z0-9._-]{1,80}");
          }
        }
        if (item.originalId === item.newId) err("REPLACED_PART_ID_INVALID", where, "originalId 与 newId 不能相同");
        if (item.originalId) {
          if (seen.has(item.originalId)) err("REPLACED_PART_DUPLICATE", where, `originalId ${item.originalId} 重复`);
          seen.add(item.originalId);
        }
      });
    }
  }
  if (design?.sourceSha !== undefined && typeof design.sourceSha !== "string") {
    err("SOURCE_SHA_INVALID", "design/sourceSha", "必须是字符串");
  }
  if (design?.iconSource !== undefined && typeof design.iconSource !== "string") {
    err("ICON_SOURCE_INVALID", "design/iconSource", "必须是字符串（图标来源标记）");
  }
}

/* CLINK-G18：久坐三风格的本机帧（可选；旧稿没有 = 用模板原样）。 */
function validateMoveStyles(value, err) {
  if (value === undefined || value === null) return;
  if (!isObj(value)) { err("MOVE_STYLES_TYPE", "design/moveStyles", "必须是对象"); return; }
  const ids = MOVE_STYLES.map((style) => style.id);
  for (const [style, entry] of Object.entries(value)) {
    if (!ids.includes(style)) { err("MOVE_STYLE_UNKNOWN", `design/moveStyles/${style}`, "未知久坐风格"); continue; }
    if (!isObj(entry)) { err("MOVE_STYLE_TYPE", `design/moveStyles/${style}`, "必须是 { frames } 对象"); continue; }
    for (const key of Object.keys(entry)) {
      if (!["frames", "source"].includes(key)) err("MOVE_STYLE_UNKNOWN_KEY", `design/moveStyles/${style}/${key}`, "未知键");
    }
    if (!Array.isArray(entry.frames) || entry.frames.length !== MOVE_STYLE_FRAME_COUNT) {
      err("MOVE_STYLE_FRAME_COUNT", `design/moveStyles/${style}/frames`, `必须正好 ${MOVE_STYLE_FRAME_COUNT} 帧`);
      continue;
    }
    entry.frames.forEach((frame, index) => {
      if (typeof frame !== "string" || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(frame)) {
        err("MOVE_STYLE_FRAME_INVALID", `design/moveStyles/${style}/frames[${index}]`, "必须是 PNG dataURL");
      }
    });
    if (entry.source !== undefined && typeof entry.source !== "string") {
      err("MOVE_STYLE_SOURCE_INVALID", `design/moveStyles/${style}/source`, "必须是字符串");
    }
  }
}

function validateBackground(bg, err) {
  if (bg === undefined) return;
  if (!isObj(bg)) { err("BACKGROUND_TYPE", "design/background", "必须是对象"); return; }
  for (const k of Object.keys(bg)) if (!BACKGROUND_KEYS.includes(k)) err("BACKGROUND_UNKNOWN_KEY", `design/background/${k}`, "未知键");
  if (bg.color !== undefined && (typeof bg.color !== "string" || !HEX_RE.test(bg.color))) err("BG_COLOR_INVALID", "design/background/color", "必须是 #RRGGBB");
  if (bg.opacity !== undefined && (!finite(bg.opacity) || bg.opacity < 0 || bg.opacity > 1)) err("BG_OPACITY_RANGE", "design/background/opacity", "必须在 0–1");
  if (bg.zoom !== undefined && (!finite(bg.zoom) || bg.zoom <= 0)) err("BG_ZOOM_INVALID", "design/background/zoom", "必须是 > 0 的有限数字");
  /* FX-1225：手动平移（母版 px）。给一个宽松但有限的边界，防止 NaN/Infinity 进渲染。 */
  for (const key of ["offsetX", "offsetY"]) {
    if (bg[key] !== undefined && (!finite(bg[key]) || Math.abs(bg[key]) > 4000)) {
      err("BG_OFFSET_INVALID", `design/background/${key}`, "必须是 −4000–4000 的有限数字（母版 px）");
    }
  }
  if (bg.imageId !== undefined && bg.imageId !== null) {
    if (typeof bg.imageId !== "string" || !ASSET_ID_RE.test(bg.imageId)) err("ASSET_ID_INVALID", "design/background/imageId", "字符集 [A-Za-z0-9_-]{1,64}");
  }
  /* FX-1680：背景图裁剪形状。缺省 = 圆形（表盘是圆的）；只有显式写 square 才保留方角。 */
  if (bg.cropShape !== undefined && !BACKGROUND_CROP_SHAPES.includes(bg.cropShape)) {
    err("BG_CROP_SHAPE_INVALID", "design/background/cropShape", '只能是 "circle" / "square"');
  }
  /* FX-1209：背景渐变 / 辉光。缺省 = 纯色；显式写了才校验。 */
  if (bg.gradient !== undefined) {
    const g = bg.gradient;
    if (!isObj(g)) {
      err("BG_GRADIENT_TYPE", "design/background/gradient", "必须是对象");
    } else {
      const GRADIENT_KEYS = ["enabled", "type", "from", "to", "angle", "glow"];
      for (const k of Object.keys(g)) {
        if (!GRADIENT_KEYS.includes(k)) err("BG_GRADIENT_UNKNOWN_KEY", `design/background/gradient/${k}`, "未知键");
      }
      if (g.enabled !== undefined && typeof g.enabled !== "boolean") err("BG_GRADIENT_ENABLED", "design/background/gradient/enabled", "必须是布尔");
      if (g.type !== undefined && !["linear", "radial", "mirror"].includes(g.type)) err("BG_GRADIENT_KIND", "design/background/gradient/type", '只能是 "linear" / "radial" / "mirror"');
      for (const key of ["from", "to"]) {
        if (g[key] !== undefined && (typeof g[key] !== "string" || !HEX_RE.test(g[key]))) {
          err("BG_GRADIENT_COLOR", `design/background/gradient/${key}`, "必须是 #RRGGBB");
        }
      }
      if (g.enabled === true && (!g.from || !g.to)) {
        err("BG_GRADIENT_COLOR_REQUIRED", "design/background/gradient", "开了渐变就必须有 from / to 两个颜色");
      }
      if (g.angle !== undefined && (!finite(g.angle) || g.angle < 0 || g.angle > 360)) {
        err("BG_GRADIENT_ANGLE", "design/background/gradient/angle", "角度必须在 0–360");
      }
      if (g.glow !== undefined && typeof g.glow !== "boolean") err("BG_GRADIENT_GLOW", "design/background/gradient/glow", "必须是布尔");
    }
  }
}

function validateComponent(c, where, index, err, warn, seenIds) {
  if (!isObj(c)) { err("COMPONENT_TYPE", where, "组件必须是对象"); return; }
  for (const k of Object.keys(c)) {
    if (!COMPONENT_KEYS.includes(k) && !DESIGN_COMPONENT_EXTRA_KEYS.includes(k)) err("COMPONENT_UNKNOWN_KEY", `${where}/${k}`, "未知键（R02 加字段请登记 DESIGN_COMPONENT_EXTRA_KEYS）");
  }
  if (typeof c.id !== "string" || !ID_RE.test(c.id)) err("COMPONENT_ID_INVALID", `${where}/id`, "字符集 [A-Za-z0-9._-]{1,80}");
  else if (seenIds.has(c.id)) err("COMPONENT_ID_DUPLICATE", `${where}/id`, `id "${c.id}" 与前面的组件重复`);
  else seenIds.add(c.id);

  if (typeof c.type !== "string" || !DESIGN_COMPONENT_TYPES.includes(c.type)) {
    err("COMPONENT_TYPE_UNSUPPORTED", `${where}/type`, `不在枚举内（${DESIGN_COMPONENT_TYPES.join(", ")}）`);
  }
  const box = c.box;
  if (!isObj(box)) { err("BOX_MISSING", `${where}/box`, "必须存在（左上角 + 宽高，母版坐标）"); }
  else {
    for (const axis of ["x", "y", "w", "h"]) {
      if (!finite(box[axis])) {
        err("BOX_NOT_FINITE", `${where}/box/${axis}`, `必须是有限数字，实得 ${JSON.stringify(box[axis]) ?? String(box[axis])}`);
      }
    }
    if (finite(box.w) && finite(box.h) && (box.w <= 0 || box.h <= 0)) err("BOX_SIZE_INVALID", `${where}/box`, "宽高必须 > 0");
    if (["x", "y", "w", "h"].every((a) => finite(box[a]))) {
      const out = box.x < 0 || box.y < 0 || box.x + box.w > DESIGN_MASTER.width || box.y + box.h > DESIGN_MASTER.height;
      if (out) warn("BOX_OUT_OF_MASTER", `${where}/box`, "越出母版边界：允许（真机会裁掉出界部分），但发布前值得看一眼");
    }
  }
  if (c.opacity !== undefined && (!finite(c.opacity) || c.opacity < 0 || c.opacity > 1)) err("COMPONENT_OPACITY_RANGE", `${where}/opacity`, "必须在 0–1");
  if (c.rotation !== undefined && !finite(c.rotation)) err("COMPONENT_ROTATION_INVALID", `${where}/rotation`, "必须是有限数字");
  for (const flag of ["visible", "locked"]) {
    if (c[flag] !== undefined && typeof c[flag] !== "boolean") err("COMPONENT_FLAG_TYPE", `${where}/${flag}`, "必须是布尔");
  }
  if (c.z !== undefined && (!Number.isInteger(c.z) || !finite(c.z))) err("COMPONENT_Z_INVALID", `${where}/z`, "必须是整数（小的先画）");
  for (const objKey of ["binding", "style"]) {
    if (c[objKey] !== undefined && !isObj(c[objKey])) err("COMPONENT_OBJECT_TYPE", `${where}/${objKey}`, "必须是对象");
  }
  validateSunPageBlock(c, where, err, warn);
  validateChartPageBlock(c, where, err, warn);
}

/**
 * FX-1352：气压/潮汐页素材块 `style.chartPage = { icon:{dataUrl,width,height}, barWidth?, barInterval?, selectedColor?, unselectedColor? }`。
 * 只收这一张图标 + 柱宽/间隔/颜色；未知键一律报错（不猜）。
 */
function validateChartPageBlock(component, where, err, warn) {
  const block = component?.style?.chartPage;
  if (block === undefined) return;
  const at = `${where}/style/chartPage`;
  if (!isObj(block)) { err("CHART_PAGE_TYPE", at, "必须是对象"); return; }
  for (const key of Object.keys(block)) {
    if (!["icon", "barWidth", "barInterval", "selectedColor", "unselectedColor", "assets", "plot"].includes(key)) {
      err("CHART_PAGE_UNKNOWN_KEY", `${at}/${key}`, "未知键（只支持 icon / assets / plot / barWidth / barInterval / selectedColor / unselectedColor）");
    }
  }
  if (block.icon !== undefined) {
    if (!normalizePageIcon(block.icon)) {
      err("CHART_PAGE_ICON_INVALID", `${at}/icon`, "必须是 PNG data URL + 1–4096 的宽高");
    } else if (String(block.icon.dataUrl).length > 1_000_000) {
      warn("CHART_PAGE_ICON_LARGE", `${at}/icon/dataUrl`, "图标超过约 750KB；会明显撑大 design.json，建议先缩小");
    }
  }
  /* FX-1353：图表结构素材（背景 / 柱遮罩 / 无数据遮罩）。 */
  if (block.assets !== undefined) {
    if (!isObj(block.assets)) err("CHART_PAGE_ASSETS_TYPE", `${at}/assets`, "必须是对象");
    else for (const role of Object.keys(block.assets)) {
      if (!["background", "mask", "noDataMask"].includes(role)) {
        err("CHART_PAGE_ASSET_ROLE", `${at}/assets/${role}`, "不是图表结构素材角色（background / mask / noDataMask）");
        continue;
      }
      if (!normalizePageIcon(block.assets[role])) {
        err("CHART_PAGE_ASSET_INVALID", `${at}/assets/${role}`, "必须是 PNG data URL + 1–4096 的宽高");
      }
    }
  }
  /* FX-1353：柱/线参数（上游默认值 8 / 4 / 2）。 */
  if (block.plot !== undefined) {
    if (!isObj(block.plot)) err("CHART_PAGE_PLOT_TYPE", `${at}/plot`, "必须是对象");
    else {
      for (const key of Object.keys(block.plot)) {
        if (!["barWidth", "barGap", "lineWidth", "selectedBarColor", "unselectedBarColor", "upperColor", "lowerColor"].includes(key)) {
          err("CHART_PAGE_PLOT_UNKNOWN_KEY", `${at}/plot/${key}`, "未知键（只支持 barWidth / barGap / lineWidth / 三个颜色）");
        }
      }
      for (const key of ["barWidth", "barGap", "lineWidth"]) {
        if (block.plot[key] === undefined) continue;
        const value = Number(block.plot[key]);
        if (!Number.isFinite(value) || value < 0 || value > 40) err("CHART_PAGE_PLOT_SIZE", `${at}/plot/${key}`, "必须是 0–40");
      }
      for (const key of ["selectedBarColor", "unselectedBarColor", "upperColor", "lowerColor"]) {
        if (block.plot[key] === undefined) continue;
        if (!/^#[0-9a-f]{6}$/i.test(String(block.plot[key]))) err("CHART_PAGE_PLOT_COLOR", `${at}/plot/${key}`, "必须是 #RRGGBB");
      }
    }
  }
  if (block.barWidth !== undefined) {
    const value = Number(block.barWidth);
    if (!Number.isFinite(value) || value < 1 || value > 40) err("CHART_PAGE_BAR_WIDTH", `${at}/barWidth`, "必须是 1–40");
  }
  if (block.barInterval !== undefined) {
    const value = Number(block.barInterval);
    if (!Number.isFinite(value) || value < 0 || value > 40) err("CHART_PAGE_BAR_INTERVAL", `${at}/barInterval`, "必须是 0–40");
  }
  for (const key of ["selectedColor", "unselectedColor"]) {
    const value = block[key];
    if (value === undefined) continue;
    if (!/^#[0-9a-f]{6}$/i.test(String(value))) err("CHART_PAGE_COLOR_INVALID", `${at}/${key}`, "必须是 #RRGGBB");
  }
}

/**
 * FX-1351：太阳页素材块 `style.sunPage = { icons:{sun,angle,sunrise,sunset}, colors?, curvesWidth? }`。
 * 只收 4 个角色 + PNG dataUrl；未知键/坏图一律报错（不猜、不占位）。
 */
function validateSunPageBlock(component, where, err, warn) {
  const block = component?.style?.sunPage;
  if (block === undefined) return;
  const at = `${where}/style/sunPage`;
  if (!isObj(block)) { err("SUN_PAGE_TYPE", at, "必须是对象"); return; }
  for (const key of Object.keys(block)) {
    if (!["icons", "colors", "curvesWidth"].includes(key)) {
      err("SUN_PAGE_UNKNOWN_KEY", `${at}/${key}`, "未知键（只支持 icons / colors / curvesWidth）");
    }
  }
  if (block.icons !== undefined) {
    if (!isObj(block.icons)) err("SUN_PAGE_ICONS_TYPE", `${at}/icons`, "必须是对象");
    else {
      const roles = new Set(SUN_PAGE_ICONS.map((item) => item.role));
      for (const role of Object.keys(block.icons)) {
        const iconWhere = `${at}/icons/${role}`;
        if (!roles.has(role)) { err("SUN_PAGE_ICON_ROLE", iconWhere, "不是太阳页的图标角色（sun/angle/sunrise/sunset）"); continue; }
        const icon = block.icons[role];
        if (!normalizeSunPageIcon(icon)) {
          err("SUN_PAGE_ICON_INVALID", iconWhere, "必须是 PNG data URL + 1–4096 的宽高");
          continue;
        }
        if (String(icon.dataUrl).length > 1_000_000) {
          warn("SUN_PAGE_ICON_LARGE", `${iconWhere}/dataUrl`, "图标超过约 750KB；会明显撑大 design.json，建议先缩小");
        }
      }
    }
  }
  if (block.colors !== undefined) {
    if (!isObj(block.colors)) err("SUN_PAGE_COLORS_TYPE", `${at}/colors`, "必须是对象");
    else for (const key of ["upper", "lower"]) {
      const value = block.colors[key];
      if (value === undefined) continue;
      if (!/^#[0-9a-f]{6}$/i.test(String(value))) err("SUN_PAGE_COLOR_INVALID", `${at}/colors/${key}`, "必须是 #RRGGBB");
    }
  }
  if (block.curvesWidth !== undefined) {
    const value = Number(block.curvesWidth);
    if (!Number.isFinite(value) || value < 1 || value > 12) err("SUN_PAGE_CURVES_WIDTH", `${at}/curvesWidth`, "必须是 1–12");
  }
}

/**
 * 收集资源引用：见 `designAssetRefs`（本函数只是它的递归体）。
 */
function collectAssetRefs(node, where, out, depth = 0) {
  if (depth > 16 || node === null || typeof node !== "object") return;
  if (Array.isArray(node)) { node.forEach((item, i) => collectAssetRefs(item, `${where}[${i}]`, out, depth + 1)); return; }
  for (const key of Object.keys(node)) {
    const value = node[key];
    /* FX-1353：`style.chartPage.assets` 是**内联 PNG**（不是 assets/ 下的 id 引用），
       不能按资源引用收集 —— 否则校验器会要求包里有 assets/images/background.png。 */
    if (key === "assets" && /\/style\/chartPage$/.test(where)) continue;
    if ((key === "imageId" || key === "fontId") && typeof value === "string") {
      if (!ASSET_ID_RE.test(value)) { out.push({ bad: true, where: `${where}/${key}`, id: value }); continue; }
      const kind = key === "imageId" ? "images" : "fonts";
      out.push({ kind, id: value, path: designAssetPath(kind, value), where: `${where}/${key}` });
    } else if (key === "assets" && isObj(value)) {
      for (const id of Object.keys(value)) {
        if (!ASSET_ID_RE.test(id)) { out.push({ bad: true, where: `${where}/assets/${id}`, id }); continue; }
        out.push({ kind: "images", id, path: designAssetPath("images", id), where: `${where}/assets/${id}` });
      }
    } else {
      collectAssetRefs(value, `${where}/${key}`, out, depth + 1);
    }
  }
}

function validateEditorGroups(groups, componentIds, err, design = null) {
  if (groups === undefined) return;
  if (!Array.isArray(groups)) {
    err("EDITOR_GROUPS_TYPE", "design/editorGroups", "必须是数组");
    return;
  }
  /* FX-1276：组员可以是三类层（存 raw id 或投影 id 都算有效）。 */
  const knownLayerIds = new Set(componentIds);
  if (design && typeof design === "object") {
    for (const key of ["sprites", "backgroundElements", "nativeData"]) {
      if (!Array.isArray(design[key])) continue;
      for (const item of design[key]) {
        const raw = String(item?.id || "");
        if (!raw) continue;
        knownLayerIds.add(raw);
        knownLayerIds.add(projectedComponentId(key === "sprites" ? "sprite" : key === "backgroundElements" ? "backgroundElement" : "nativeData", raw));
      }
    }
  }
  const seenGroups = new Set();
  const seenMembers = new Set();
  groups.forEach((group, index) => {
    const where = `design/editorGroups[${index}]`;
    if (!isObj(group)) {
      err("EDITOR_GROUP_TYPE", where, "必须是对象");
      return;
    }
    for (const key of Object.keys(group)) {
      if (!["id", "name", "componentIds", "z", "locked", "visible"].includes(key)) err("EDITOR_GROUP_UNKNOWN_KEY", `${where}/${key}`, "未知键");
    }
    for (const flag of ["locked", "visible"]) {
      if (group[flag] !== undefined && typeof group[flag] !== "boolean") {
        err("EDITOR_GROUP_FLAG_TYPE", `${where}/${flag}`, "必须是布尔（旧组缺省 locked=false / visible=true）");
      }
    }
    if (typeof group.id !== "string" || !ID_RE.test(group.id)) {
      err("EDITOR_GROUP_ID_INVALID", `${where}/id`, "字符集 [A-Za-z0-9._-]{1,80}");
    } else if (seenGroups.has(group.id)) {
      err("EDITOR_GROUP_ID_DUPLICATE", `${where}/id`, `组 id "${group.id}" 重复`);
    } else {
      seenGroups.add(group.id);
    }
    if (group.name !== undefined && (typeof group.name !== "string" || group.name.length > 60)) {
      err("EDITOR_GROUP_NAME_INVALID", `${where}/name`, "必须是 ≤60 字的字符串");
    }
    if (!Array.isArray(group.componentIds) || group.componentIds.length === 0) {
      err("EDITOR_GROUP_MEMBERS_TYPE", `${where}/componentIds`, "必须是非空数组");
    } else {
      for (const member of group.componentIds) {
        if (typeof member !== "string" || !member) {
          err("EDITOR_GROUP_MEMBER_INVALID", `${where}/componentIds`, "每个成员必须是组件 id 字符串");
          continue;
        }
        if (!knownLayerIds.has(member)) {
          /* FX-1500（站长 2026-11-23）：「发布时提示 design 里有个成员 7c… 不存在，这到底是什么原因，
             必须告诉用户问题在哪。」⇒ 说清是**哪个分组**里有个残留成员、怎么一键修好。 */
          const groupName = String(group.name || group.id || "未命名分组");
          err("EDITOR_GROUP_MEMBER_UNKNOWN", `${where}/componentIds`,
            `分组「${groupName}」里记录的元素 ${member} 已经被删掉了（分组没跟着更新）。`
            + "修法：在「已添加」里把这个分组解组后重新编组，或点一次「保存」让编辑器自动清掉这条残留。");
        }
        if (seenMembers.has(member)) err("EDITOR_GROUP_MEMBER_DUPLICATE", `${where}/componentIds`, `组件 ${member} 同时属于两个组`);
        else seenMembers.add(member);
      }
    }
    if (group.z !== undefined && (!Number.isInteger(group.z) || group.z < 0)) {
      err("EDITOR_GROUP_Z_INVALID", `${where}/z`, "必须是非负整数");
    }
  });
}

/**
 * FX-1281：运动分隔（烘焙件）。形状照上游 `exerciseSeparator`
 * （`watchfaceAutomationSchema.ts:60`：enabled/x/y/size/scale/color，可选 fontWeight/fontStyle/artwork）。
 * 我们只接受**我们真的能画**的字段：enabled / x / y / size / scale / color；
 * 出现别的键就报未知键（不静默丢掉用户数据，也不假装支持 artwork）。
 */
function validateExerciseSeparator(separator, err) {
  if (separator === undefined) return;
  const where = "design/exerciseSeparator";
  if (!isObj(separator)) {
    err("EXERCISE_SEPARATOR_TYPE", where, "必须是对象");
    return;
  }
  for (const key of Object.keys(separator)) {
    if (!["enabled", "x", "y", "size", "scale", "color"].includes(key)) {
      err("EXERCISE_SEPARATOR_UNKNOWN_KEY", `${where}/${key}`, "未知键（当前只支持 enabled/x/y/size/scale/color）");
    }
  }
  if (separator.enabled !== undefined && typeof separator.enabled !== "boolean") {
    err("EXERCISE_SEPARATOR_ENABLED_INVALID", `${where}/enabled`, "必须是布尔值");
  }
  for (const key of ["x", "y"]) {
    if (!Number.isFinite(Number(separator[key]))) {
      err("EXERCISE_SEPARATOR_POSITION_INVALID", `${where}/${key}`, "必须是有限数字（母版坐标）");
    }
  }
  for (const key of ["size", "scale"]) {
    const value = Number(separator[key]);
    if (!Number.isFinite(value) || value <= 0) {
      err("EXERCISE_SEPARATOR_SIZE_INVALID", `${where}/${key}`, "必须是正数");
    }
  }
  if (!/^#[0-9a-f]{6}$/i.test(String(separator.color || ""))) {
    err("EXERCISE_SEPARATOR_COLOR_INVALID", `${where}/color`, "必须是 #RRGGBB");
  }
}

/**
 * FX-1343：配置图标覆盖层。
 * 合同（本单）：
 *   `{ [configKey]: { enabled?, replacement?: { dataUrl, width, height }, nativeSize?, scale? } }`
 * 键只允许 `ConfigAssets.mjs` 登记过的（负号两键）；未知键一律报错，
 * 避免又出现「界面上有、固件不认识的键」。
 * `removedLayers` 只收本单接口认识的 `configAsset:config:*`（完整恢复见 FX-1345）。
 */
function validateConfigAssetOverrides(design, err, warn) {
  const overrides = design?.configAssetOverrides;
  if (overrides !== undefined) {
    if (!isObj(overrides)) {
      err("CONFIG_ASSET_OVERRIDES_TYPE", "design/configAssetOverrides", "必须是对象（旧稿缺省 = {}）");
    } else {
      for (const key of Object.keys(overrides)) {
        const where = `design/configAssetOverrides/${key}`;
        if (!CONFIG_ASSET_BY_ID[key]) {
          err("CONFIG_ASSET_KEY_UNSUPPORTED", where, "不是已登记的配置图标键（本单只支持 negative_sign_icon / control_negative_sign_icon）");
          continue;
        }
        const item = overrides[key];
        if (!isObj(item)) {
          err("CONFIG_ASSET_OVERRIDE_TYPE", where, "必须是对象");
          continue;
        }
        for (const field of Object.keys(item)) {
          if (!["enabled", "replacement", "nativeSize", "scale"].includes(field)) {
            err("CONFIG_ASSET_OVERRIDE_UNKNOWN_KEY", `${where}/${field}`, "未知键（只支持 enabled/replacement/nativeSize/scale）");
          }
        }
        if (item.enabled !== undefined && typeof item.enabled !== "boolean") {
          err("CONFIG_ASSET_OVERRIDE_ENABLED", `${where}/enabled`, "必须是布尔值");
        }
        if (item.nativeSize !== undefined && typeof item.nativeSize !== "boolean") {
          err("CONFIG_ASSET_OVERRIDE_NATIVE_SIZE", `${where}/nativeSize`, "必须是布尔值");
        }
        if (item.scale !== undefined && (!Number.isFinite(Number(item.scale)) || Number(item.scale) <= 0 || Number(item.scale) > 8)) {
          err("CONFIG_ASSET_OVERRIDE_SCALE", `${where}/scale`, "必须是 0–8 的正数");
        }
        if (item.replacement !== undefined) {
          const replacement = item.replacement;
          const rWhere = `${where}/replacement`;
          if (!isObj(replacement)) {
            err("CONFIG_ASSET_REPLACEMENT_TYPE", rWhere, "必须是对象 { dataUrl, width, height }");
            continue;
          }
          for (const field of Object.keys(replacement)) {
            if (!["dataUrl", "width", "height"].includes(field)) {
              err("CONFIG_ASSET_REPLACEMENT_UNKNOWN_KEY", `${rWhere}/${field}`, "未知键（只支持 dataUrl/width/height）");
            }
          }
          if (typeof replacement.dataUrl !== "string" || !/^data:image\/png;base64,[A-Za-z0-9+/=\s]+$/i.test(replacement.dataUrl)) {
            err("CONFIG_ASSET_DATA_URL_INVALID", `${rWhere}/dataUrl`, "必须是 PNG data URL（data:image/png;base64,…）");
          } else if (replacement.dataUrl.length > 1_000_000) {
            warn("CONFIG_ASSET_DATA_URL_LARGE", `${rWhere}/dataUrl`, "替换图超过约 750KB；会明显撑大 design.json，建议先缩小再上传");
          }
          for (const axis of ["width", "height"]) {
            const value = Number(replacement[axis]);
            if (!Number.isFinite(value) || value <= 0 || value > 4096) {
              err("CONFIG_ASSET_SIZE_INVALID", `${rWhere}/${axis}`, "必须是 1–4096 的有限数字（母版 800 口径）");
            }
          }
        }
      }
    }
  }

  const removed = design?.removedLayers;
  if (removed !== undefined) {
    if (!Array.isArray(removed)) {
      err("REMOVED_LAYERS_TYPE", "design/removedLayers", "必须是数组（旧稿缺省 = []）");
      return;
    }
    const seen = new Set();
    removed.forEach((value, index) => {
      const where = `design/removedLayers[${index}]`;
      if (typeof value === "string") {
        if (!CONFIG_ASSET_LAYER_IDS.has(value)) {
          err("REMOVED_LAYER_UNSUPPORTED", where, "字符串条目只认识已登记的配置资产 layerId（configAsset:config:…）");
          return;
        }
        if (seen.has(value)) warn("REMOVED_LAYER_DUPLICATE", where, `重复的 layerId "${value}"（会被规范化去重）`);
        seen.add(value);
        return;
      }
      /* FX-1345：组件快照（可放回）。只校验重建必需的字段；未知键报错。 */
      if (!isObj(value)) {
        err("REMOVED_COMPONENT_TYPE", where, "必须是配置资产 layerId 字符串或组件快照对象");
        return;
      }
      for (const key of Object.keys(value)) {
        if (!REMOVED_COMPONENT_KEYS.includes(key)) {
          err("REMOVED_COMPONENT_UNKNOWN_KEY", `${where}/${key}`, "未知键（快照字段见 RemovedLayers.mjs）");
        }
      }
      if (typeof value.id !== "string" || !ID_RE.test(value.id)) {
        err("REMOVED_COMPONENT_ID", `${where}/id`, "字符集 [A-Za-z0-9._-]{1,80}");
      } else {
        if (seen.has(value.id)) err("REMOVED_COMPONENT_DUPLICATE", `${where}/id`, `快照 id "${value.id}" 重复`);
        seen.add(value.id);
      }
      if (typeof value.type !== "string" || !DESIGN_COMPONENT_TYPES.includes(value.type)) {
        err("REMOVED_COMPONENT_ID", `${where}/type`, "组件快照的 type 必须是已登记组件类型");
      }
      if (!isObj(value.box)) {
        err("REMOVED_COMPONENT_BOX", `${where}/box`, "组件快照必须有 box");
      } else {
        for (const axis of ["x", "y", "w", "h"]) {
          if (!finite(value.box[axis])) err("REMOVED_COMPONENT_BOX", `${where}/box/${axis}`, "必须是有限数字");
        }
        if (finite(value.box.w) && finite(value.box.h) && (value.box.w <= 0 || value.box.h <= 0)) {
          err("REMOVED_COMPONENT_BOX", `${where}/box`, "宽高必须 > 0");
        }
      }
    });
  }
}

function validateEditorGuides(guides, err) {
  if (guides === undefined) return;
  if (!Array.isArray(guides)) {
    err("EDITOR_GUIDES_TYPE", "design/editorGuides", "必须是数组");
    return;
  }
  const seen = new Set();
  guides.forEach((guide, index) => {
    const where = `design/editorGuides[${index}]`;
    if (!isObj(guide)) {
      err("EDITOR_GUIDE_TYPE", where, "必须是对象");
      return;
    }
    for (const key of Object.keys(guide)) {
      if (!["id", "axis", "position"].includes(key)) err("EDITOR_GUIDE_UNKNOWN_KEY", `${where}/${key}`, "未知键");
    }
    if (typeof guide.id !== "string" || !ID_RE.test(guide.id)) {
      err("EDITOR_GUIDE_ID_INVALID", `${where}/id`, "字符集 [A-Za-z0-9._-]{1,80}");
    } else if (seen.has(guide.id)) {
      err("EDITOR_GUIDE_ID_DUPLICATE", `${where}/id`, `参考线 id "${guide.id}" 重复`);
    } else {
      seen.add(guide.id);
    }
    if (guide.axis !== "x" && guide.axis !== "y") {
      err("EDITOR_GUIDE_AXIS_INVALID", `${where}/axis`, '只能是 "x"（竖线）或 "y"（横线）');
    }
    if (!Number.isFinite(Number(guide.position))) {
      err("EDITOR_GUIDE_POSITION_INVALID", `${where}/position`, "必须是有限数字（母版坐标）");
    }
  });
}

/* FX-1364：发布元信息覆盖。只允许我们真的会写进 info.json 的五个键；
   版本/模板 ID 的范围与编译链同口径（0–999 / 1–20 位数字）。 */
function validatePublishMeta(meta, err) {
  if (meta === undefined) return;
  if (!isObj(meta)) {
    err("PUBLISH_META_TYPE", "design/publishMeta", "必须是对象");
    return;
  }
  const allowed = ["version", "templateId", "lineageTemplateId", "mName", "language", "clearEmptyKeys", "translateLabels",
    /* FX-1496：主题色是发布偏好（0–13，来自固件 14 行色表）。以前只允许写在 design 顶层，
       而编辑器面板把它存进了 publishMeta ⇒ 一发布就报 PUBLISH_META_UNKNOWN_KEY。 */
    "watchThemeColor"];
  for (const key of Object.keys(meta)) {
    if (!allowed.includes(key)) err("PUBLISH_META_UNKNOWN_KEY", `design/publishMeta/${key}`, "未知键");
  }
  if (meta.version !== undefined) {
    const value = Number(meta.version);
    if (!Number.isInteger(value) || value < 0 || value > 999) {
      err("PUBLISH_META_VERSION", "design/publishMeta/version", "必须是 0–999 的整数");
    }
  }
  for (const key of ["templateId", "lineageTemplateId"]) {
    if (meta[key] === undefined || meta[key] === "") continue;
    if (typeof meta[key] !== "string" || !/^\d{1,20}$/.test(meta[key])) {
      err("PUBLISH_META_TEMPLATE_ID", `design/publishMeta/${key}`, "必须是 1–20 位数字");
    }
  }
  if (meta.mName !== undefined && !["STANDARD", "DIVIDED"].includes(String(meta.mName))) {
    err("PUBLISH_META_M_NAME", "design/publishMeta/mName", "只能是 STANDARD / DIVIDED（官方归档实测值）");
  }
  if (meta.language !== undefined && !/^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(String(meta.language))) {
    err("PUBLISH_META_LANGUAGE", "design/publishMeta/language", "格式应为 zh-CN / en-US");
  }
  if (meta.clearEmptyKeys !== undefined && typeof meta.clearEmptyKeys !== "boolean") {
    err("PUBLISH_META_CLEAR_EMPTY", "design/publishMeta/clearEmptyKeys", "必须是布尔值");
  }
  if (meta.translateLabels !== undefined && typeof meta.translateLabels !== "boolean") {
    err("PUBLISH_META_TRANSLATE", "design/publishMeta/translateLabels", "必须是布尔值");
  }
  /* FX-1496：主题色 0–13（固件 14 行）；空串 / null = 跟随模板（不写这一项）。 */
  if (meta.watchThemeColor !== undefined && meta.watchThemeColor !== null && meta.watchThemeColor !== "") {
    const value = Number(meta.watchThemeColor);
    if (!Number.isInteger(value) || value < 0 || value > 13) {
      err("PUBLISH_META_THEME_COLOR", "design/publishMeta/watchThemeColor", "必须是 0–13 的整数（14 行固件色表）");
    }
  }
}

/* FX-1364：三类层带顺序（背景元素 / 精灵 / 原生数据）—— 必须是这三项的一个排列。 */
function validateLayerBandOrder(order, err) {
  if (order === undefined) return;
  const expected = ["backgroundElement", "sprite", "nativeData"];
  if (!Array.isArray(order) || order.length !== expected.length
    || new Set(order).size !== expected.length
    || !expected.every((item) => order.includes(item))) {
    err("LAYER_BAND_ORDER_INVALID", "design/layerBandOrder", `必须是 ${expected.join(" / ")} 的一个排列`);
  }
}

/* FX-1368：逐层跨类换序表。key 形如 component:<id> / sprite:<id> / backgroundElement:<id> / nativeData:<id>。 */
function validateLayerOrder(order, err) {
  if (order === undefined) return;
  if (!Array.isArray(order)) {
    err("LAYER_ORDER_TYPE", "design/layerOrder", "必须是数组");
    return;
  }
  if (order.length > 2000) {
    err("LAYER_ORDER_TOO_LONG", "design/layerOrder", "最多 2000 项");
    return;
  }
  const seen = new Set();
  order.forEach((key, index) => {
    const where = `design/layerOrder[${index}]`;
    if (typeof key !== "string" || !/^(component|sprite|backgroundElement|nativeData):[A-Za-z0-9._-]{1,80}$/.test(key)) {
      err("LAYER_ORDER_KEY_INVALID", where, "必须是 component:<id> / sprite:<id> / backgroundElement:<id> / nativeData:<id>");
      return;
    }
    if (seen.has(key)) err("LAYER_ORDER_DUPLICATE", where, `层 ${key} 重复`);
    seen.add(key);
  });
}

/* FX-1496 B2：原生精灵动画。上限/时长区间**只从 AnimationModel 取**，校验器里不写第二套数字。 */
function validateAnimation(animation, err, warn) {
  if (animation === undefined) return;
  if (!isObj(animation)) { err("ANIMATION_INVALID", "design/animation", "必须是对象"); return; }
  const frames = Array.isArray(animation.frames) ? animation.frames : [];
  const delays = Array.isArray(animation.delays) ? animation.delays : [];
  if (animation.enabled !== true && animation.enabled !== false) {
    err("ANIMATION_INVALID", "design/animation/enabled", "必须是 true / false");
  }
  for (const key of ["x", "y"]) {
    if (animation[key] !== undefined && !finite(animation[key])) err("ANIMATION_INVALID", `design/animation/${key}`, "必须是数字");
  }
  for (const key of ["width", "height"]) {
    if (animation[key] === undefined || animation[key] === 0) continue;
    if (!finite(animation[key]) || animation[key] <= 0) err("ANIMATION_INVALID", `design/animation/${key}`, "必须是正数（帧在设计稿里的像素尺寸）");
  }
  if (animation.enabled !== true) {
    /* 关掉的动画不参与导出：帧序可以留空（撤销/替换时也不许挡路）。 */
    if (frames.length && delays.length && delays.length !== frames.length) {
      warn("ANIMATION_DELAYS_MISMATCH", "design/animation/delays", `有 ${frames.length} 帧、${delays.length} 个时长；导出前会按最后一帧补齐`);
    }
    return;
  }
  if (!frames.length) { err("ANIMATION_EMPTY", "design/animation/frames", "开着的动画至少要有一帧"); return; }
  if (frames.length > MAX_ANIMATION_FRAMES) {
    err("ANIMATION_TOO_MANY_FRAMES", "design/animation/frames", `最多 ${MAX_ANIMATION_FRAMES} 帧（固件 0x94 记录的上限）`);
  }
  if (delays.length !== frames.length) {
    err("ANIMATION_DELAYS_MISMATCH", "design/animation/delays", `有 ${frames.length} 帧，就必须有 ${frames.length} 个时长`);
  }
  frames.forEach((frame, index) => {
    if (typeof frame !== "string" || !/^data:image\/png;base64,/i.test(frame)) {
      err("ANIMATION_FRAME_INVALID", `design/animation/frames[${index}]`, "必须是 data:image/png;base64,… 的 PNG 帧");
    }
  });
  delays.forEach((delay, index) => {
    if (!Number.isInteger(delay) || delay < MIN_ANIMATION_DELAY || delay > MAX_ANIMATION_DELAY) {
      err("ANIMATION_DELAY_INVALID", `design/animation/delays[${index}]`, `必须是 ${MIN_ANIMATION_DELAY}–${MAX_ANIMATION_DELAY} 的整数毫秒`);
    }
  });
}

/* FX-1496 B5：字段状态帧（可选）。`source` 只用于界面溯源，绝不进产物。
   FX-1708：同一张表也承载状态 spot 的官方图标（bluetooth_on / dnd_off / sleep_mode…）。 */
function validateStateFrameFills(fills, err, warn) {
  if (fills === undefined) return;
  if (!isObj(fills)) { err("STATE_FILL_TYPE", "design/stateFrameFills", "必须是对象"); return; }
  const known = new Set(stateFrameFillKinds());
  const statusKnown = new Set(STATUS_ICON_SETS.map((item) => item.kind));
  for (const key of Object.keys(fills)) {
    if (key === "source") continue;
    if (statusKnown.has(key)) {
      const checked = normalizeStatusIconFill(key, fills[key]);
      if (!checked.ok) err(checked.code, `design/stateFrameFills/${key}`, checked.message);
      continue;
    }
    if (!known.has(key)) { err("STATE_FILL_UNKNOWN_KIND", `design/stateFrameFills/${key}`, `不认识的字段（只认 ${[...known, ...statusKnown].join(" / ")}）`); continue; }
    const checked = normalizeStateFrameFill(key, fills[key]);
    if (!checked.ok) err(checked.code, `design/stateFrameFills/${key}`, checked.message);
  }
  if (fills.source !== undefined) {
    if (!isObj(fills.source)) err("STATE_FILL_SOURCE_TYPE", "design/stateFrameFills/source", "必须是对象（只用于界面溯源）");
    else for (const [kind, value] of Object.entries(fills.source)) {
      if (!known.has(kind) && !statusKnown.has(kind)) err("STATE_FILL_UNKNOWN_KIND", `design/stateFrameFills/source/${kind}`, "不认识的字段");
      else if (typeof value !== "string" || value.length > 200) warn("STATE_FILL_SOURCE_INVALID", `design/stateFrameFills/source/${kind}`, "来源文字会被忽略");
    }
  }
  /* 刻意不检查「填了帧但模板没有那个键」：B5 的通道就是把帧合进模板字模，
     键由组件自己的 metric 决定（uv/aqi/sedentary 都有既有的 4 键契约）。 */
}

function validateLayerArrays(design, seenIds, err) {
  const LAYER_KEYS = {
    sprite: ["id", "imageId", "box", "style", "rotation", "opacity", "visible", "locked", "name"],
    backgroundElement: ["id", "kind", "box", "binding", "style", "rotation", "opacity", "visible", "locked", "name"],
    nativeData: ["id", "metric", "box", "binding", "style", "visible", "locked", "name"],
  };
  const arrays = [
    ["sprites", "sprite", "SPRITE"],
    ["backgroundElements", "backgroundElement", "BACKGROUND_ELEMENT"],
    ["nativeData", "nativeData", "NATIVE_DATA"],
  ];
  for (const [key, kind, code] of arrays) {
    const list = design?.[key];
    if (list === undefined) continue;
    if (!Array.isArray(list)) {
      err(key === "sprites" ? "EDITOR_SPRITES_TYPE"
        : key === "backgroundElements" ? "EDITOR_BACKGROUND_ELEMENTS_TYPE"
          : "EDITOR_NATIVE_DATA_LIST_TYPE", `design/${key}`, "必须是数组");
      continue;
    }
    list.forEach((item, index) => {
      const where = `design/${key}[${index}]`;
      if (!isObj(item)) {
        err(`EDITOR_${code}_TYPE`, where, "必须是对象");
        return;
      }
      for (const field of Object.keys(item)) {
        if (!LAYER_KEYS[kind].includes(field)) err(`EDITOR_${code}_UNKNOWN_KEY`, `${where}/${field}`, "未知键");
      }
      if (typeof item.id !== "string" || !ID_RE.test(item.id)) {
        err(`EDITOR_${code}_ID_INVALID`, `${where}/id`, "字符集 [A-Za-z0-9._-]{1,80}");
      } else if (seenIds.has(item.id)) {
        err(`EDITOR_${code}_ID_DUPLICATE`, `${where}/id`, `id "${item.id}" 与组件/其它层重复`);
      } else {
        seenIds.add(item.id);
      }
      const box = item.box;
      if (!isObj(box)) {
        err("BOX_MISSING", `${where}/box`, "必须存在（左上角 + 宽高，母版坐标）");
      } else {
        for (const axis of ["x", "y", "w", "h"]) {
          if (!finite(box[axis])) err("BOX_NOT_FINITE", `${where}/box/${axis}`, "必须是有限数字");
        }
        if (finite(box.w) && finite(box.h) && (box.w <= 0 || box.h <= 0)) err("BOX_SIZE_INVALID", `${where}/box`, "宽高必须 > 0");
      }
      for (const flag of ["visible", "locked"]) {
        if (item[flag] !== undefined && typeof item[flag] !== "boolean") {
          err(`EDITOR_${code}_FLAG_TYPE`, `${where}/${flag}`, "必须是布尔");
        }
      }
      if (kind === "sprite" && item.imageId !== undefined && typeof item.imageId !== "string") {
        err("EDITOR_SPRITE_IMAGE_INVALID", `${where}/imageId`, "必须是字符串（素材 id 或空串）");
      }
      if (kind === "backgroundElement" && !["rect", "ellipse", "line", "text"].includes(String(item.kind))) {
        err("EDITOR_BACKGROUND_ELEMENT_KIND", `${where}/kind`, '只能是 rect / ellipse / line / text');
      }
      if (kind === "nativeData" && (typeof item.metric !== "string" || !item.metric)) {
        err("EDITOR_NATIVE_DATA_METRIC", `${where}/metric`, "必须是非空字符串（指标 id）");
      }
    });
  }
}

function validateModeOverrides(mo, manifest, componentIds, err, warn, design) {
  if (mo === undefined) return;
  if (!isObj(mo)) { err("MODE_OVERRIDES_TYPE", "design/modeOverrides", "必须是对象"); return; }
  for (const mode of Object.keys(mo)) {
    if (mode !== "aod") { err("MODE_UNSUPPORTED", `design/modeOverrides/${mode}`, "R01 只定义 aod"); continue; }
    const model = manifest && typeof manifest.model === "string" ? manifest.model : "";
    if (MODEL_DISPLAY_BY_ID[model] && MODEL_DISPLAY_BY_ID[model] !== "amoled") {
      /* FX-1669（站长 2026-11-27）：「M 屏用户可以编辑息屏，只是表上不显示；发布时正常打包，
         提醒他一声就行，一定不要拒绝用户。」⇒ 从硬错误降为提示；编译器本来就不写 AODconfig/AODbg。 */
      warn("MODE_AOD_NOT_ALLOWED", `design/modeOverrides/aod`, `${model} 是 MIP 屏，没有息屏显示；息屏元素会保留在设计里并正常打包，但不会显示在手表上。`);
    }
    const block = mo[mode];
    if (!isObj(block)) { err("MODE_BLOCK_TYPE", `design/modeOverrides/${mode}`, "必须是对象"); continue; }
    if (block.components !== undefined) {
      if (!Array.isArray(block.components)) { err("MODE_COMPONENTS_TYPE", `design/modeOverrides/${mode}/components`, "必须是数组"); continue; }
      for (const item of block.components) {
        const id = isObj(item) ? item.id : undefined;
        if (typeof id !== "string") { err("MODE_COMPONENT_ID", `design/modeOverrides/${mode}/components`, "每一项都要有字符串 id"); continue; }
        /* FX-1661：带 type/box 的完整对象 = AOD 专属组件（息屏可以有亮屏没有的元素）。 */
        const aodOnly = isObj(item) && typeof item.type === "string" && isObj(item.box);
        if (!componentIds.has(id) && !aodOnly) err("MODE_COMPONENT_UNKNOWN_ID", `design/modeOverrides/${mode}/components/${id}`, "覆盖了不存在的组件");
      }
    }
    /* FX-1370：息屏前景层（AOD 专属数据，不是组件）。旧稿没有这个字段 = 没有前景层；
       写了就必须是 { imageId: string }，素材引用由第 5 步的资源核对管。 */
    if (block.foreground !== undefined && block.foreground !== null) {
      if (!isObj(block.foreground)) {
        err("MODE_FOREGROUND_TYPE", `design/modeOverrides/${mode}/foreground`, "必须是对象（{ imageId }）");
      } else if (block.foreground.imageId !== undefined && typeof block.foreground.imageId !== "string") {
        err("MODE_FOREGROUND_IMAGE", `design/modeOverrides/${mode}/foreground/imageId`, "必须是字符串（素材 id 或空串）");
      }
    }
  }
}

/** 便捷出口：R10/R12 常只做"能不能收"这一步。 */
export function isDesignPackageValid(pkg) { return validateDesignPackage(pkg).ok; }
