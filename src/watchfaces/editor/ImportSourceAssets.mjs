/* ============================================================
   ImportSourceAssets.mjs — 导入官方表盘后，把「设计里引用的素材」
   从源包文件里解析出来（FX-2185）
   ------------------------------------------------------------------
   背景：App 侧的工程只保存 `entries`（源包解出来的 PNG 字节）+ design，
   不像网页编辑器那样把素材写进 IndexedDB 的 asset store。于是编辑画布
   换到同源 `DesignRender` 之后，必须有一层把
   `bg_import` / `wi_import_*` / `recovered\group-24\00.png` / 官方字模目录
   这些引用还原成可渲染的图。

   解析口径与网页编辑器 `ensureAssetIcons()` / `ensureOfficialFonts()`
   完全一致：都按 design 里已有的引用去找，不新增第二套命名规则。
   ============================================================ */

const IMAGE_RE = /\.(png|jpe?g|webp)$/i;
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/* FX-2185：透传图标层用网页编辑器那一条实现（唯一坐标规则）。 */
import { passthroughIconPlans } from "./PassthroughIcons.mjs";
import { STATE_ICON_DEFS } from "./StateIcons.mjs";

/** 纯 JS base64（RN / Node / 浏览器都能跑，不依赖 Buffer / btoa）。 */
export function base64Of(bytes) {
  const data = bytes || [];
  let out = "";
  for (let i = 0; i < data.length; i += 3) {
    const b0 = data[i] & 255;
    const b1 = i + 1 < data.length ? data[i + 1] & 255 : NaN;
    const b2 = i + 2 < data.length ? data[i + 2] & 255 : NaN;
    out += B64[b0 >> 2];
    out += B64[((b0 & 3) << 4) | (Number.isNaN(b1) ? 0 : b1 >> 4)];
    out += Number.isNaN(b1) ? "=" : B64[((b1 & 15) << 2) | (Number.isNaN(b2) ? 0 : b2 >> 6)];
    out += Number.isNaN(b2) ? "=" : B64[b2 & 63];
  }
  return out;
}

export function normPath(value) {
  return String(value == null ? "" : value).replace(/\\/g, "/").replace(/^\/+/, "");
}

/** `[key]=value` 形态的 config.txt → 普通对象（与网页解析同形）。 */
export function parseSourceConfig(text) {
  const out = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = /^\s*\[([^\]]+)\]\s*=\s*(.*?)\s*$/.exec(line);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

function configOf(design) {
  const text = design?.importMeta?.sourceConfig?.text;
  if (typeof text === "string" && text) return parseSourceConfig(text);
  const raw = design?.importMeta?.sourceConfig;
  return raw && typeof raw === "object" && !Array.isArray(raw) ? { ...raw } : {};
}

function resolutionDirOf(design, entries) {
  const meta = String(design?.importMeta?.sourceDir || "").replace(/\/+$/, "");
  if (meta) return meta;
  for (const entry of entries) {
    const head = normPath(entry.path).split("/")[0];
    if (/^watchface_\d+x\d+$/.test(head)) return head;
  }
  return "";
}

function mimeOf(path) {
  if (/\.png$/i.test(path)) return "image/png";
  if (/\.webp$/i.test(path)) return "image/webp";
  return "image/jpeg";
}

export function dataUrlOfEntry(entry) {
  const url = String(entry?.dataUrl || "");
  if (url.startsWith("data:")) return url;
  return `data:${mimeOf(entry.path)};base64,${base64Of(entry.data)}`;
}

/** PNG 宽高（IHDR 头，字节 16..23）—— 只读真实字节，不猜尺寸。 */
export function pngSizeOf(entry) {
  const bytes = entry?.data;
  if (!bytes || bytes.length < 24) return { width: Number(entry?.width) || 0, height: Number(entry?.height) || 0 };
  const be32 = (at) => ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
  return { width: be32(16), height: be32(20) };
}

/**
 * @param {{design: object, entries: Array<{path: string, data?: Uint8Array, dataUrl?: string}>}} input
 * @returns {{
 *   design: object,
 *   config: Record<string,string>,
 *   resolutionDir: string,
 *   assets: Map<string, {frames: string[], width: number, height: number}>,
 *   batteryFrames: Map<string, string[]>,
 *   officialFonts: Record<string, {kind: string, images: string[], w: number, h: number}>,
 *   iconFrames: Record<string, string>,
 *   passthrough: Array<{assetId: string, x: number, y: number, width: number, height: number, masterScale?: number, configKey?: string}>,
 *   warnings: string[],
 * }}
 */
export function resolveImportSourceAssets({ design, entries, at = null }) {
  const list = Array.isArray(entries) ? entries.filter((e) => e && e.path) : [];
  const resolutionDir = resolutionDirOf(design, list);
  const config = configOf(design);
  const warnings = [];
  /* App 侧把封面/上传图直接存在 `background.dataUri`（不落 assets/）。
     渲染器只认 `background.imageId`，这里补一个稳定的 id（不改别的字段）。 */
  let nextDesign = design;
  const bgDataUri = String(design?.background?.dataUri || "");
  if (bgDataUri.startsWith("data:") && !design?.background?.imageId) {
    nextDesign = { ...design, background: { ...(design.background || {}), imageId: "bg_import" } };
  }
  design = nextDesign;

  /* 路径索引：源包里的路径都是 `<分辨率目录>/<相对路径>`，设计里写的是相对路径。 */
  const byRel = new Map();
  const byName = new Map();
  for (const entry of list) {
    const full = normPath(entry.path);
    const rel = resolutionDir && full.startsWith(`${resolutionDir}/`)
      ? full.slice(resolutionDir.length + 1)
      : full;
    const record = { entry, full, rel, url: null };
    byRel.set(rel, record);
    byRel.set(full, record);
    const name = rel.split("/").pop();
    const bucket = byName.get(name) || [];
    bucket.push(record);
    byName.set(name, bucket);
  }

  const urlOf = (record) => {
    if (!record) return "";
    if (!record.url) record.url = dataUrlOfEntry(record.entry);
    return record.url;
  };

  /** 设计里的引用（可能是相对路径 / 反斜杠 / 完整路径 / 只有文件名）→ 源包条目。 */
  const lookup = (value) => {
    const raw = String(value == null ? "" : value).trim();
    if (!raw) return null;
    const slash = normPath(raw);
    const candidates = [slash, normPath(`${resolutionDir}/${slash}`), slash.replace(/^\.\//, "")];
    for (const key of candidates) {
      const hit = byRel.get(key);
      if (hit) return hit;
    }
    const base = slash.split("/").pop();
    const bucket = byName.get(base);
    if (bucket && bucket.length === 1) return bucket[0];
    return null;
  };

  const framesInDir = (dirValue) => {
    const dir = normPath(dirValue).replace(/\/+$/, "");
    if (!dir) return [];
    const prefix = `${dir}/`;
    return list
      .map((entry) => {
        const full = normPath(entry.path);
        const rel = resolutionDir && full.startsWith(`${resolutionDir}/`)
          ? full.slice(resolutionDir.length + 1)
          : full;
        return { entry, full, rel, url: null };
      })
      .filter((record) => IMAGE_RE.test(record.rel) && record.rel.startsWith(prefix))
      .sort((a, b) => a.rel.localeCompare(b.rel, undefined, { numeric: true }));
  };

  const assets = new Map();
  const addAsset = (key, url, size) => {
    const id = String(key == null ? "" : key).trim();
    if (!id || !url) return;
    if (!assets.has(id)) {
      assets.set(id, { frames: [url], width: Number(size?.width) || 0, height: Number(size?.height) || 0 });
    }
  };
  const addFrameAsset = (key, records) => {
    const id = String(key == null ? "" : key).trim();
    if (!id || !records.length) return;
    assets.set(id, {
      frames: records.map(urlOf),
      width: Number(records[0].entry?.width) || 0,
      height: Number(records[0].entry?.height) || 0,
    });
  };

  /* 1) 背景（亮屏 / 息屏）。App 草稿的封面底图在 `background.dataUri`，优先用它。 */
  const bgRecord = lookup(config.background_icon);
  if (bgRecord) addAsset("bg_import", urlOf(bgRecord), bgRecord.entry);
  if (bgDataUri.startsWith("data:")) addAsset("bg_import", bgDataUri);
  const aodDataUri = String(design?.background?.aodDataUri || "");
  if (aodDataUri.startsWith("data:")) addAsset("aod_bg_import", aodDataUri);
  const aodBgRecord = lookup(config.aod_background_icon);
  if (aodBgRecord) addAsset("aod_bg_import", urlOf(aodBgRecord), aodBgRecord.entry);

  /* 2) 天气图标（日 / 夜 两套，可能来自 control_* 家族）。 */
  const weatherDay = framesInDir(config.weather_icon_dir || config.control_weather_icon_dir);
  const weatherNight = framesInDir(config.weather_dark_icon_dir || config.control_weather_dark_icon_dir);
  for (const component of design?.components || []) {
    const set = component?.style?.iconSet;
    if (!set || String(set.kind || "") !== "weather") continue;
    const dayId = String(set.day?.id || "");
    const nightId = String(set.night?.id || "");
    if (weatherDay.length) {
      if (dayId) addFrameAsset(dayId, weatherDay);
      for (const style of Object.values(set.styles && typeof set.styles === "object" ? set.styles : {})) {
        if (weatherDay.length && style?.day?.id) addFrameAsset(String(style.day.id), weatherDay);
      }
    }
    if (weatherNight.length) {
      if (nightId) addFrameAsset(nightId, weatherNight);
      for (const style of Object.values(set.styles && typeof set.styles === "object" ? set.styles : {})) {
        if (style?.night?.id) addFrameAsset(String(style.night.id), weatherNight);
      }
    }
  }

  /* 3) 设计里以「文件路径」出现的图标（控件槽 icon.file / style.iconAssetId / 百分比符号…）。 */
  const fileRefs = new Set();
  const pushRef = (value) => {
    const text = String(value == null ? "" : value).trim();
    if (!text) return;
    if (IMAGE_RE.test(text) || text.includes("/") || text.includes("\\")) fileRefs.add(text);
  };
  for (const component of design?.components || []) {
    const style = component?.style || {};
    pushRef(style.iconAssetId);
    pushRef(style.percentIconAssetId);
    pushRef(style.slotImage?.imageId);
    pushRef(style.chartPage?.sunriseIcon?.assetId);
    pushRef(style.chartPage?.angleIcon?.assetId);
    pushRef(style.chartPage?.colonIcon?.assetId);
    pushRef(style.chartPage?.pointIcon?.assetId);
    for (const slot of Array.isArray(component?.binding?.controlSlots) ? component.binding.controlSlots : []) {
      pushRef(slot?.icon?.file);
      pushRef(slot?.icon?.assetId);
    }
    /* FX-2237l：状态图标（蓝牙 / 勿扰）的 on/off 原图也要进素材表 ——
       否则 DesignRender 的 stateIcon 画家只会报 STATE_ICON_FRAME_MISSING。 */
    const stateFrames = component?.binding?.frames;
    if (component?.type === "stateIcon" && stateFrames && typeof stateFrames === "object") {
      for (const slot of ["on", "off"]) pushRef(stateFrames[slot]?.assetId);
    }
  }
  pushRef(config.battery_level_percent_icon || config.control_battery_level_percent_icon);
  for (const ref of fileRefs) {
    const record = lookup(ref);
    if (!record) {
      warnings.push(`SOURCE_ASSET_MISSING: ${ref}（源包里找不到这张图）`);
      continue;
    }
    addAsset(ref, urlOf(record), record.entry);
    addAsset(record.rel, urlOf(record), record.entry);
    addAsset(record.full, urlOf(record), record.entry);
    addAsset(normPath(ref), urlOf(record), record.entry);
  }

  /* FX-2237l：旧草稿 / 旧源包里 stateIcon 的 frames 只有 importRole、没有 assetId。
     这里按官方 config 的同一对键补回来（`bluetooth_icon` / `bluetooth_off_icon` …），
     并把素材登记进 assets；这样预览、自绘画布和发布三条路都能拿到同一张图。 */
  const statePatches = new Map();
  for (const component of design?.components || []) {
    if (component?.type !== "stateIcon") continue;
    const frames = component?.binding?.frames;
    if (!frames || typeof frames !== "object") continue;
    const def = STATE_ICON_DEFS[String(component?.binding?.kind || "")];
    if (!def) continue;
    const nextFrames = { ...frames };
    let changed = false;
    for (const slot of ["on", "off"]) {
      const frame = frames[slot];
      if (!frame || typeof frame !== "object") continue;
      const existing = String(frame.assetId || "").trim();
      if (existing) {
        const record = lookup(existing);
        if (record) {
          addAsset(existing, urlOf(record), record.entry);
          addAsset(record.rel, urlOf(record), record.entry);
          addAsset(record.full, urlOf(record), record.entry);
        }
        continue;
      }
      const key = slot === "on" ? def.on : def.off;
      const record = lookup(config[key]);
      if (!record) continue;
      nextFrames[slot] = { ...frame, assetId: record.full };
      addAsset(record.full, urlOf(record), record.entry);
      addAsset(record.rel, urlOf(record), record.entry);
      changed = true;
    }
    if (changed) statePatches.set(String(component.id), nextFrames);
  }
  if (statePatches.size) {
    design = {
      ...design,
      components: (design.components || []).map((component) =>
        statePatches.has(String(component?.id))
          ? { ...component, binding: { ...(component.binding || {}), frames: statePatches.get(String(component.id)) } }
          : component,
      ),
    };
  }

  /* FX-2237n：控件槽每个指标的源包图标（`control_<metric>_icon` / `_icon_pos`）要按页带上。
     `binding.controlSlots[].icon` 是源包原值；这里换算出母版尺寸（800 / 源机型像素），
     写进 `style.controlIcons[metric].iconAt`，DesignRender 才会按原位置贴图，
     而不是把图标塞到文字盒左侧、和数字挤在一起。 */
  const sourceScreen = Number(design?.importMeta?.sourceConfig?.screen) || 390;
  const masterScale = 800 / (sourceScreen > 0 ? sourceScreen : 390);
  const controlStyles = new Map();
  for (const component of design?.components || []) {
    const binding = component?.binding || {};
    if (String(binding.metric || "") !== "complication") continue;
    const slots = Array.isArray(binding.controlSlots) ? binding.controlSlots : [];
    const next = { ...(component.style?.controlIcons && typeof component.style.controlIcons === "object" ? component.style.controlIcons : {}) };
    let changed = false;
    for (const slot of slots) {
      const id = String(slot?.id || "");
      const icon = slot?.icon;
      if (!id || !icon || typeof icon !== "object") continue;
      const record = icon.file ? lookup(icon.file) : null;
      const size = record ? pngSizeOf(record.entry).width * masterScale : 0;
      const style = {
        ...(next[id] || {}),
        ...(record ? { iconAssetId: record.rel } : {}),
        ...(icon.pos ? { iconAt: { x: Number(icon.pos.x) || 0, y: Number(icon.pos.y) || 0, ...(size > 0 ? { size } : {}) } } : {}),
      };
      if (Object.keys(style).length) {
        next[id] = style;
        changed = true;
      }
    }
    if (changed) controlStyles.set(String(component.id), next);
  }
  if (controlStyles.size) {
    design = {
      ...design,
      components: (design.components || []).map((component) =>
        controlStyles.has(String(component?.id))
          ? { ...component, style: { ...(component.style || {}), controlIcons: controlStyles.get(String(component.id)) } }
          : component,
      ),
    };
  }

  /* 3b) 电量百分比符号（`battery_level_percent_icon` / control 家族同名键）：
     网页 createDraftFromImport 会把这张原图挂到电量层 style.percentIconAssetId；
     这里补同一条，App 预览/烘焙才画得出「82%」的 % 图标（否则只有数字没有百分号）。 */
  const pctRef = config.control_battery_level_percent_icon || config.battery_level_percent_icon;
  const pctRecord = pctRef ? lookup(pctRef) : null;
  if (pctRecord) {
    const pctSize = pngSizeOf(pctRecord.entry);
    const pctW = Math.max(1, Math.round((Number(pctSize.width) || 1) * masterScale));
    const pctH = Math.max(1, Math.round((Number(pctSize.height) || 1) * masterScale));
    const pctAssetId = pctRecord.rel;
    addAsset(pctAssetId, urlOf(pctRecord), pctRecord.entry);
    design = {
      ...design,
      components: (design.components || []).map((component) =>
        component?.type === "battery"
          ? {
              ...component,
              style: {
                ...(component.style || {}),
                percentIconAssetId: pctAssetId,
                percentIconSize: { w: pctW, h: pctH },
              },
            }
          : component,
      ),
    };
  }

  /* 4) 电量 12 帧（`battery_icon_dir`，与固件同一条目录）。 */
  const batteryFrames = new Map();
  const batteryDir = config.control_battery_icon_dir || config.battery_icon_dir;
  const batteryRecords = framesInDir(batteryDir);
  if (batteryRecords.length) {
    const batteryComponents = (design?.components || []).filter((c) => c?.type === "battery");
    const frames = batteryRecords.map(urlOf);
    for (const component of batteryComponents) {
      batteryFrames.set(String(component.id), frames);
      /* `binding.frameAssets` 是 `frame_0…frame_11` 这类虚拟 id —— 也按帧登记到素材表，
         这样 `DesignRender` 那条「按 frameAssets 取图」的路径同样能拿到（App/网页同一份）。 */
      const ids = Array.isArray(component?.binding?.frameAssets) ? component.binding.frameAssets : [];
      ids.forEach((id, index) => {
        if (frames[index]) addAsset(String(id), frames[index], batteryRecords[index]?.entry);
      });
    }
  } else if (batteryDir) {
    warnings.push(`BATTERY_FRAMES_MISSING: ${batteryDir}`);
  }

  /* 5) 官方字模（`style.officialFont.sourceDir` / `style.slotFonts.high|low`）。 */
  const officialFonts = {};
  const addFont = (key, slot, component) => {
    if (!slot || typeof slot !== "object") return;
    const dir = String(slot.sourceDir || "").trim();
    if (!dir) return;
    const records = framesInDir(dir);
    if (!records.length) {
      warnings.push(`OFFICIAL_FONT_MISSING: ${component?.id || ""} ${dir}`);
      return;
    }
    officialFonts[key] = {
      kind: String(slot.kind || "digits"),
      images: records.map(urlOf),
      w: Number(records[0].entry?.width) || 0,
      h: Number(records[0].entry?.height) || 0,
    };
  };
  for (const component of design?.components || []) {
    const style = component?.style || {};
    addFont(String(component.id), style.officialFont, component);
    const slots = style.slotFonts && typeof style.slotFonts === "object" ? style.slotFonts : null;
    if (slots) {
      /* 与网页 ensureOfficialFonts 同一条：槽位字模 id 与主字模 id 相同时不另出一套
         （否则 App 会多出 `<id>__high/__low` 目录，config 也改用它，和网页/预览不一致）。 */
      const mainId = String(style.officialFont?.id || "").trim();
      if (String(slots.high?.id || "").trim() && String(slots.high?.id || "").trim() !== mainId) {
        addFont(`${component.id}:high`, slots.high, component);
      }
      if (String(slots.low?.id || "").trim() && String(slots.low?.id || "").trim() !== mainId) {
        addFont(`${component.id}:low`, slots.low, component);
      }
    }
    /* 2026-12-15（对账）：AOD 自己的字模（`style.aodFont`）与按语言的星期/月份字模
       （`style.langFonts`）也要进 officialFonts —— 与网页 ensureOfficialFonts 同一组键，
       否则 App 编译时 `__aod` / `__week_<lang>` 目录拿不到源帧，只能退回 df_* 默认字。 */
    if (style.aodFont && typeof style.aodFont === "object") {
      addFont(`${component.id}:aod`, style.aodFont, component);
    }
    const langFonts = style.langFonts && typeof style.langFonts === "object" ? style.langFonts : null;
    if (langFonts) {
      for (const [role, byLang] of Object.entries(langFonts)) {
        if (byLang && typeof byLang === "object" && !byLang.id) {
          for (const [lang, info] of Object.entries(byLang)) addFont(`${component.id}:${role}:${lang}`, info, component);
        } else {
          addFont(`${component.id}:${role}`, byLang, component);
        }
      }
    }
  }

  /* 6) 状态帧：设计里直接带 dataURL（`design.stateFrameFills.sedentary`），
     键与网页编辑器缓存一致 —— `iconset:<状态图 id>:<帧号>`。 */
  const iconFrames = {};
  const fills = design?.stateFrameFills && typeof design.stateFrameFills === "object"
    ? design.stateFrameFills : null;
  if (fills) {
    for (const component of design?.components || []) {
      const set = component?.style?.iconSet;
      if (!set || !String(set.kind || "").startsWith("status_")) continue;
      const kind = String(set.kind).slice("status_".length);
      const frames = Array.isArray(fills[kind]) ? fills[kind] : null;
      if (!frames || !frames.length) continue;
      const stateId = String(set.states?.[kind]?.id || "");
      if (!stateId) continue;
      frames.forEach((url, index) => {
        if (url) iconFrames[`iconset:${stateId}:${index}`] = String(url);
      });
    }
  }

  /* 7) 透传图标层：源包里没建模的 `<stem>_icon` / `<stem>_icon_dir`。
     与网页编辑器共用 `passthroughIconPlans()` 同一份计划（不重写一套坐标规则），
     这里只把计划里的 assetId 接到源包字节上。 */
  const passthrough = [];
  try {
    const src = design?.importMeta?.sourceConfig;
    if (src && typeof src === "object") {
      const files = [];
      for (const record of byRel.values()) {
        if (!IMAGE_RE.test(record.rel)) continue;
        if (files.some((item) => item.name === record.rel)) continue;
        const size = pngSizeOf(record.entry);
        files.push({ name: record.rel, assetId: `pt:${record.rel}`, width: size.width, height: size.height });
      }
      if (files.length) {
        const plans = passthroughIconPlans({
          design: { ...design, importMeta: { ...(design.importMeta || {}), sourceConfig: { ...src, files } } },
          masterSize: 800,
          at: at instanceof Date ? at : null,
          mode: "bright",
        });
        for (const plan of plans) {
          const record = lookup(plan.file);
          if (!record) continue;
          addAsset(plan.assetId, urlOf(record), record.entry);
          passthrough.push({
            assetId: plan.assetId,
            x: plan.x,
            y: plan.y,
            width: plan.width,
            height: plan.height,
            masterScale: plan.masterScale,
            configKey: plan.configKey,
          });
        }
      }
    }
  } catch (e) {
    warnings.push(`PASSTHROUGH_LAYER_FAILED: ${e && e.message ? e.message : e}`);
  }

  return { design, config, resolutionDir, assets, batteryFrames, officialFonts, iconFrames, passthrough, warnings };
}
