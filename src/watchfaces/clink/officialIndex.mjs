/* ============================================================
   clink/officialIndex — 官方素材的「机型 → 键」索引（P31）
   ------------------------------------------------------------
   输入：本机 official-asset-library 的 index（从官方归档抽出来的资产表）。
   输出：**每个机型每把配置键一条**的紧凑索引（不是 5 万条资产的镜像）：
     key / 分类 / 用途 / tags / 尺寸 / 帧数 / 来源表盘 / 下载地址；
   带 `builtAt` / `source` / `version`，并明确记录「云端会话」这一路是否可用。

   为什么按 (屏宽, 键) 去重：资产库是 53MB（49k 条，每次归档一整套），
   云端要的是「390 的时间字库有哪些、从哪下」，不是把整库搬上云。
   同一 (屏宽, 键) 有多个候选时取**帧数最多**的那套（其次取更宽/更高的）。
   ============================================================ */
import { officialTags } from "./officialAssets.mjs";

export const OFFICIAL_INDEX_SCHEMA = "clink-official-asset-index";
export const OFFICIAL_INDEX_VERSION = 1;
export const INDEX_SOURCES = Object.freeze(["archives", "coros", "mixed"]);
/** 落盘目录名（`<dataDir>/official-asset-index`）。读写走 `application/OfficialIndexStore.mjs`。 */
export const OFFICIAL_INDEX_DIR = "official-asset-index";

/** 官方素材文件的下载地址（与服务器 `/api/editor/official-icon-file` 同一形状）。 */
export function assetDownloadUrl(assetId, file = "00.png") {
  const id = String(assetId || "");
  if (!id) throw new Error("downloadUrl 需要 assetId");
  return `/api/editor/official-icon-file?id=${encodeURIComponent(id)}&file=${encodeURIComponent(String(file || "00.png"))}`;
}

const frameCount = (asset) => (Array.isArray(asset?.frames) ? asset.frames.length : 0);
const sizeOf = (asset) => (Number(asset?.width) || 0) * (Number(asset?.height) || 0);

/** 同一 (屏宽, 键) 里挑代表：帧多优先，其次面积大，其次 id 小（稳定）。 */
function better(a, b) {
  const fa = frameCount(a), fb = frameCount(b);
  if (fa !== fb) return fa > fb ? a : b;
  const sa = sizeOf(a), sb = sizeOf(b);
  if (sa !== sb) return sa > sb ? a : b;
  return String(a?.id || "") <= String(b?.id || "") ? a : b;
}

function tagsOf(key) {
  return officialTags([key]).map((tag) => tag.id);
}

/**
 * @param {object} library `official-asset-library/index.json` 的内容
 * @param {{builtAt?:string|Date, coros?:object|null, downloadBase?:string}} [options]
 *   `coros`：云端会话那一路的**真实结论**。拿不到就传
 *   `{ status: "UNKNOWN", reason: "..." }`，不许伪造列表。
 */
export function buildOfficialIndex(library, { builtAt = new Date(), coros = null } = {}) {
  const assets = Array.isArray(library?.assets) ? library.assets : [];
  if (!assets.length) throw new Error("资产库为空：先 buildOfficialAssetLibrary()");
  const screens = new Map();
  const faces = new Set();
  let skipped = 0;
  for (const asset of assets) {
    const key = String(asset?.key || "");
    const assetId = String(asset?.id || "");
    const list = Array.isArray(asset?.screens) ? asset.screens : [];
    if (!key || !assetId || !list.length) { skipped += 1; continue; }
    for (const screen of list) {
      const width = Number(screen);
      if (!Number.isFinite(width) || width <= 0) { skipped += 1; continue; }
      if (!screens.has(width)) screens.set(width, new Map());
      const bucket = screens.get(width);
      const prev = bucket.get(key);
      bucket.set(key, prev ? better(prev, asset) : asset);
      for (const face of asset.faceNames || []) faces.add(String(face));
    }
  }

  const out = { schema: OFFICIAL_INDEX_SCHEMA, version: OFFICIAL_INDEX_VERSION, builtAt: new Date(builtAt).toISOString(), source: "archives", sourceDetail: {}, screens: {}, stats: {} };
  let keyCount = 0;
  for (const [width, bucket] of [...screens.entries()].sort((a, b) => a[0] - b[0])) {
    const keys = {};
    const categories = {};
    for (const [key, asset] of [...bucket.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const tags = tagsOf(key);
      const frames = Array.isArray(asset.frames) ? asset.frames : [];
      const firstFrame = frames[0] || {};
      const category = String(asset.category || "other");
      categories[category] = (categories[category] || 0) + 1;
      keys[key] = {
        key,
        category,
        role: tags[0] || category,
        tags,
        width: Number(asset.width) || Number(firstFrame.width) || 0,
        height: Number(asset.height) || Number(firstFrame.height) || 0,
        frames: frames.length,
        /* 帧清单：API 的 strips/set 直接读索引就能回答，不用再翻 50MB 资产库。 */
        frameList: frames.slice(0, 96).map((frame) => ({
          file: String(frame?.file || ""),
          width: Number(frame?.width) || 0,
          height: Number(frame?.height) || 0,
        })),
        assetId: String(asset.id),
        file: String(firstFrame.file || "00.png"),
        downloadUrl: assetDownloadUrl(asset.id, firstFrame.file || "00.png"),
        sources: [...(asset.faceNames || [])].map(String).sort(),
      };
      keyCount += 1;
    }
    const screenFaces = new Set();
    for (const entry of Object.values(keys)) for (const face of entry.sources) screenFaces.add(face);
    out.screens[String(width)] = {
      screen: width,
      keyCount: Object.keys(keys).length,
      faceCount: screenFaces.size,
      categories,
      keys,
    };
  }

  const corosInfo = coros && typeof coros === "object" ? { ...coros } : { status: "UNKNOWN", reason: "没有传入云端会话结果" };
  if (corosInfo.status === "OK") out.source = "mixed";
  out.sourceDetail = {
    libraryVersion: library?.version ?? null,
    libraryBuiltAt: library?.builtAt ?? null,
    archives: Array.isArray(library?.archives) ? library.archives.length : null,
    coros: corosInfo,
  };
  out.stats = {
    screens: Object.keys(out.screens).length,
    keys: keyCount,
    faces: faces.size,
    assetsScanned: assets.length,
    assetsSkipped: skipped,
  };
  return out;
}

/** 结构 + 计数自检（云端拿到索引先跑这个，别让坏索引进编辑器）。 */
export function validateOfficialIndex(index) {
  const errors = [];
  const s = index || {};
  if (s.schema !== OFFICIAL_INDEX_SCHEMA) errors.push(`schema 必须是 ${OFFICIAL_INDEX_SCHEMA}`);
  if (Number(s.version) !== OFFICIAL_INDEX_VERSION) errors.push(`version 必须是 ${OFFICIAL_INDEX_VERSION}`);
  if (!s.builtAt || Number.isNaN(Date.parse(s.builtAt))) errors.push("builtAt 不是合法时间");
  if (!INDEX_SOURCES.includes(s.source)) errors.push(`source 必须是 ${INDEX_SOURCES.join(" / ")}`);
  if (!s.screens || typeof s.screens !== "object" || !Object.keys(s.screens).length) errors.push("screens 为空");
  let keys = 0;
  for (const [screen, bucket] of Object.entries(s.screens || {})) {
    if (!Number.isFinite(Number(screen)) || Number(screen) <= 0) { errors.push(`screens["${screen}"] 屏宽非法`); continue; }
    const list = bucket?.keys || {};
    const ids = new Set();
    for (const [key, entry] of Object.entries(list)) {
      keys += 1;
      if (!key) errors.push(`screens["${screen}"] 有空键`);
      if (entry?.key !== key) errors.push(`screens["${screen}"].keys["${key}"] 的 key 不一致`);
      if (ids.has(entry?.assetId)) errors.push(`screens["${screen}"] 资产重复 ${entry?.assetId}`);
      ids.add(entry?.assetId);
      if (!Number.isFinite(Number(entry?.width)) || Number(entry.width) <= 0) errors.push(`${screen}/${key} 缺 width`);
      if (!Number.isFinite(Number(entry?.frames)) || Number(entry.frames) < 1) errors.push(`${screen}/${key} 缺帧`);
      if (!Array.isArray(entry?.frameList) || !entry.frameList.length) errors.push(`${screen}/${key} 缺 frameList`);
      if (Array.isArray(entry?.frameList) && entry.frameList.length !== Math.min(96, Number(entry?.frames) || 0)) {
        errors.push(`${screen}/${key} frameList 与帧数不符`);
      }
      if (!/^\/api\/editor\/official-icon-file\?id=/.test(String(entry?.downloadUrl || ""))) errors.push(`${screen}/${key} 下载地址形状不对`);
      if (!Array.isArray(entry?.sources)) errors.push(`${screen}/${key} 缺来源表盘`);
    }
    if (Number(bucket?.keyCount) !== Object.keys(list).length) errors.push(`screens["${screen}"].keyCount 与实际不符`);
  }
  if (s.stats && Number(s.stats.keys) !== keys) errors.push(`stats.keys=${s.stats.keys} 与实际 ${keys} 不符`);
  return { ok: errors.length === 0, errors, stats: { screens: Object.keys(s.screens || {}).length, keys } };
}

/** 给人看的一行摘要（CLI 与接口共用）。 */
export function describeOfficialIndex(index) {
  const s = index?.stats || {};
  const parts = [`机型 ${s.screens ?? 0}`, `键 ${s.keys ?? 0}`, `来源表盘 ${s.faces ?? 0}`];
  if (index?.sourceDetail?.coros?.status && index.sourceDetail.coros.status !== "OK") parts.push(`云端会话 ${index.sourceDetail.coros.status}`);
  return parts.join(" · ");
}
