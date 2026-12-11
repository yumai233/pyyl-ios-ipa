/* ============================================================
   LinkStudioDetails.mjs — 把源包（entries）翻成 CorosLink Studio 的模板模型
   ------------------------------------------------------------
   FX-2186：站长 2026-12-11「Link 那边什么样，我们这边就是什么样，完完全全一致」。
   App 画布直接跑 Link 的渲染器（`coroslink-studio.mjs`），它吃的就是这份
   `CorosWatchfaceTemplateDetails`。这里逐行对齐
   `study/coroslink-src/CorosLink-0.1.43/electron/corosWatchfaceService.ts`：

     · normalizeConversionPath()          —— `watchface_390×390` / `??` → `x`
     · restoreWatchfaceDateLayout()       —— PACE 3 导出的日期矩形换回编写坐标
     · parseCorosWatchfaceConfig()        —— `[key]=value`（Link 的解析器）
     · describeCorosWatchfaceTemplate()   —— resolutions[]
     · discoverSpriteAssets()             —— spriteFolders / icons
     · classifySpriteFolder()             —— 12 / 10 / 7 帧的用途判定

   纯函数：不读文件、不碰 canvas。PNG 宽高从字节头（IHDR）读，不猜。
   ============================================================ */

/* ---------- ① 路径与日期布局（watchfaceArchiveConversion / watchfaceDeviceLayout） ---------- */

export function normalizeConversionPath(name) {
  return String(name || "").replace(/^watchface_(\d+)(?:×|\?\?)(\d+)\//, "watchface_$1x$2/");
}

const PACE3_DATE_MARKER = "// CorosLink device layout: pace-3-date-rects-v1";
const MARKER_LINE = /^(\uFEFF?)\/\/ CorosLink device layout: pace-3-date-rects-v1\r?\n/;
const DATE_RECT = /^([\t ]*\[english_date_(month|day)_rect\][\t ]*=)([^\r\n]*)/gm;
const RECT_VALUE = /^\s*\{\s*-?\d+\s*,\s*-?\d+\s*,\s*-?\d+\s*,\s*-?\d+(?:,[^{}\r\n]+)?\}\s*$/;

function exchangeDateRects(text) {
  const matches = [...text.matchAll(DATE_RECT)];
  const months = matches.filter((match) => match[2] === "month");
  const days = matches.filter((match) => match[2] === "day");
  if (months.length !== 1 || days.length !== 1
    || !RECT_VALUE.test(months[0][3]) || !RECT_VALUE.test(days[0][3])) return text;
  return text.replace(DATE_RECT, (_line, prefix, part) => prefix + (part === "month" ? days[0][3] : months[0][3]));
}

export function restoreWatchfaceDateLayout(text) {
  const source = String(text || "");
  if (!MARKER_LINE.test(source)) return source;
  const canonical = source.replace(MARKER_LINE, "$1");
  const bom = canonical.startsWith("\uFEFF") ? "\uFEFF" : "";
  return bom + exchangeDateRects(canonical.slice(bom.length));
}

/* ---------- ② Link 的 config 解析器（不是我们那套） ---------- */

export function parseLinkConfig(text) {
  const entries = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const match = line.match(/^\s*\[([^\]]+)\]\s*=\s*(.*?)\s*$/);
    if (match) entries[match[1]] = match[2];
  }
  return entries;
}

/* ---------- ③ PNG 尺寸（IHDR） ---------- */

export function pngSizeOfBytes(bytes) {
  const data = bytes || [];
  if (data.length < 24) return { width: 0, height: 0 };
  const be32 = (at) => ((data[at] << 24) | (data[at + 1] << 16) | (data[at + 2] << 8) | data[at + 3]) >>> 0;
  return { width: be32(16), height: be32(20) };
}

/* ---------- ④ 精灵目录发现（discoverSpriteAssets 逐行对照） ---------- */

function classifySpriteFolder(numbered) {
  const hasRange = (count) => Array.from({ length: count }, (_, index) => index).every((index) => numbered.has(index));
  if (hasRange(12)) return "month";
  if (hasRange(10)) return "digits";
  if (hasRange(7)) return "week";
  return null;
}

function discoverSpriteAssets(files, resolutionDirectory, configs) {
  const prefix = `${resolutionDirectory}/`;
  const folderFiles = new Map();
  const iconEntries = [];
  const iconEntryPaths = new Set();
  const directlyReferencedPngs = new Set(
    configs.flatMap((config) => Object.values(config))
      .map((value) => String(value || "").replace(/\\/g, "/").replace(/^\.\//, ""))
      .filter((value) => /^[^/].*\.png$/i.test(value)),
  );

  const addIconEntry = (entry) => {
    if (!iconEntryPaths.has(entry.path)) {
      iconEntryPaths.add(entry.path);
      iconEntries.push(entry);
    }
  };

  for (const entry of files) {
    if (!entry.path.startsWith(prefix)) continue;
    const relative = entry.path.slice(prefix.length);
    if (directlyReferencedPngs.has(relative)) addIconEntry(entry);
    const spriteMatch = relative.match(/^(.+)\/(\d{2})\.png$/i);
    if (spriteMatch) {
      const folder = spriteMatch[1];
      const numbered = folderFiles.get(folder) || new Map();
      numbered.set(Number(spriteMatch[2]), entry);
      folderFiles.set(folder, numbered);
      continue;
    }
    if (/^(a\/)?icon\/[^/]+\.png$/i.test(relative)) addIconEntry(entry);
  }

  const spriteFolders = [];
  const stateFolders = new Set(
    configs.flatMap((config) => Object.entries(config))
      .filter(([key, value]) => (/_icon_dir$/.test(key) || /_level_icon$/.test(key)
        || /^(today|week)_\w+_unit_icon$/.test(key) || key === "chart_moon_icon"
        || key === "weather_temp_max_min_dgree_icon") && Boolean(value))
      .map(([, value]) => String(value).replace(/\\/g, "/").replace(/^\.\//, "")),
  );
  for (const [folder, numbered] of folderFiles) {
    const plainFolder = folder.replace(/^a\//, "");
    const kind = stateFolders.has(folder) || stateFolders.has(plainFolder)
      || /^(?:battery|weather|cl_battery_icon|cl_nd_(?![a-z0-9_]*_d$)[a-z0-9_]+)$/i.test(plainFolder)
      ? "state"
      : classifySpriteFolder(numbered);
    if (!kind) continue;
    const indices = kind === "state"
      ? [...numbered.keys()].sort((left, right) => left - right)
      : Array.from({ length: kind === "month" ? 12 : kind === "digits" ? 10 : 7 }, (_, index) => index);
    const spriteFiles = [];
    for (const index of indices) {
      const entry = numbered.get(index);
      if (!entry) continue; /* Link 这里是非空断言；缺帧时我们宁可少一帧，不让整个模板打不开 */
      spriteFiles.push(describeSpriteFile(entry));
    }
    if (!spriteFiles.length) continue;
    spriteFolders.push({ folder, kind, aod: folder === "a" || folder.startsWith("a/"), files: spriteFiles });
  }
  spriteFolders.sort((left, right) => left.folder.localeCompare(right.folder));

  const icons = iconEntries.map(describeSpriteFile).sort((left, right) => left.path.localeCompare(right.path));
  return { spriteFolders, icons };
}

function describeSpriteFile(entry) {
  const size = pngSizeOfBytes(entry.data);
  return { path: entry.path, width: size.width, height: size.height };
}

/* ---------- ⑤ 模板模型（describeCorosWatchfaceTemplate） ---------- */

/**
 * @param {Array<{path: string, data?: Uint8Array, text?: string}>} rawEntries
 * @returns {{resolutions: Array<{directory:string,width:number,height:number,config:object,aodConfig:object,spriteFolders:Array,icons:Array}>}}
 */
export function describeLinkTemplate(rawEntries) {
  const files = (Array.isArray(rawEntries) ? rawEntries : [])
    .filter((entry) => entry && entry.path)
    .map((entry) => ({ ...entry, path: normalizeConversionPath(String(entry.path)), type: "File" }));
  const textOf = (path) => {
    const hit = files.find((entry) => entry.path.toLowerCase() === path.toLowerCase());
    if (!hit) return "";
    if (typeof hit.text === "string") return hit.text;
    if (typeof hit.data === "string") return hit.data;
    try {
      return new TextDecoder("utf-8").decode(hit.data || new Uint8Array());
    } catch {
      return "";
    }
  };

  const resolutionNames = [...new Set(
    files.map((entry) => String(entry.path).match(/^(watchface_(\d+)x(\d+))\//)?.[1]).filter(Boolean),
  )];
  if (!resolutionNames.length) return { resolutions: [] };

  const resolutions = [];
  for (const directoryName of resolutionNames) {
    const dims = directoryName.match(/_(\d+)x(\d+)$/);
    if (!dims) continue;
    const configText = restoreWatchfaceDateLayout(textOf(`${directoryName}/config.txt`));
    const aodText = restoreWatchfaceDateLayout(textOf(`${directoryName}/AODconfig.txt`));
    const config = parseLinkConfig(configText);
    const aodConfig = parseLinkConfig(aodText);
    resolutions.push({
      directory: directoryName,
      width: Number(dims[1]),
      height: Number(dims[2]),
      config,
      aodConfig,
      ...discoverSpriteAssets(files, directoryName, [config, aodConfig]),
    });
  }
  return { resolutions };
}
