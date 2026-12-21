/**
 * watchfaces/BinWorkRender.mjs —— BIN 表盘的「工程即真源」渲染层（FX-2154，2026-12-10）。
 *
 * 站长 2026-12-10：「慢你就做到他们那种形态」。
 * C-LINK 的形态是：发布存的是**工程 ZIP**，BIN 是下载时按目标机型现编译出来的产物。
 * 这里就是那一层，和上传入口解耦（`app-admin/server/ZipImport.mjs` 也调这里）：
 *
 *   readPack()       —— 从上传的 ZIP 里找出真正的 COROS 表盘包（C-LINK 项目包取 starter.dat）
 *   planModels()     —— 这个源包能给哪些机型出 BIN（直接编译 / 跨分辨率转换 / 不支持）
 *   compilePack()    —— 按请求机型编译（必要时先 buildTargetZip 转分辨率）
 *   ensureTargetBin()—— 公开下载口用：没编译过就从源 ZIP 现渲染，渲染完写回缓存
 *
 * 三条纪律：
 *   ① **BIN 是缓存，不是真源**：源 ZIP 在，任何登记过的机型都能重新出；
 *   ② **不做无限放大**：跨分辨率最多放大 1.25 倍，超出的机型明确列 unsupported，不假装能出；
 *   ③ **同一机型只渲染一次**：并发请求合并到同一个 Promise，避免重复编译。
 */
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { binTargets, compileZipToBin, planTargets } from "./BinCompiler.mjs";
import { buildTargetZip } from "./TargetZipBuilder.mjs";
import { listZipEntries, readZipEntryBytes, writeZipDeflate } from "../backup/ZipReader.mjs";

const MAX_UPSCALE = 1.25;
const MAX_SOURCE_BYTES = 80 * 1024 * 1024;

/* ============================================================
   分发包（对应 C-LINK `desktop/watchface/archive/distribution.ts`）
   ------------------------------------------------------------
   C-LINK 上传给网站的是一个 **多分辨率 DAT**：info.json + watchface_customize.png
   + 每个目标分辨率的 `watchface_<W>x<H>/` 目录（只含 json/png/txt 素材）。
   他们的校验器只认这些名字，所以编辑器里的恢复块、系统垃圾文件都不许进包。

   我们照同样的形状生成自己的分发包（我们的转换层等价于他们的 conversion.ts）。
   ============================================================ */
const RES_ROOT = "watchface_[1-9][0-9]{1,3}x[1-9][0-9]{1,3}";
const DIST_ASSET = new RegExp(`^(${RES_ROOT})/(?:[A-Za-z0-9._-]+/)*[A-Za-z0-9._-]+\\.(?:json|png|txt)$`, "u");
const DIST_COMPANION = new RegExp(
  `^${RES_ROOT}/(?:watchface(?:_ota)?\\.bin|(?:[A-Za-z0-9._-]+/)*[Tt][Hh][Uu][Mm][Bb][Ss]\\.[Dd][Bb]|(?:[A-Za-z0-9._-]+/)*PDF/[A-Za-z0-9._-]+\\.pdf)$`,
  "u",
);

/** 这个条目能不能进分发包（与 C-LINK 网站的 DAT 校验器同一条规则）。 */
export function isDistributableEntry(name) {
  return name === "info.json" || name === "watchface_customize.png"
    || DIST_ASSET.test(name) || DIST_COMPANION.test(name);
}

/** 列 ZIP 条目（忽略目录项）。坏 ZIP 会抛，由调用方决定怎么报。 */
export function listEntries(bytes) {
  return listZipEntries(bytes).filter((e) => !String(e.name).endsWith("/"));
}

/** 从上传的 ZIP 里找出真正可编译的 COROS 表盘包 + 项目元数据。 */
export function readPack(bytes, names) {
  try {
    let project = null;
    if (names.has("coroslink-project.json")) {
      try { project = JSON.parse(readZipEntryBytes(bytes, "coroslink-project.json").toString("utf8")); }
      catch { return { ok: false, code: "PROJECT_INVALID", message: "coroslink-project.json 不是合法 JSON。" }; }
    }
    let packBytes = bytes;
    if ((project || !names.has("info.json")) && names.has("starter.dat")) {
      const starter = readZipEntryBytes(bytes, "starter.dat");
      if (starter && starter.length > 4) packBytes = Buffer.from(starter);
    }
    if (!(packBytes[0] === 0x50 && packBytes[1] === 0x4b)) {
      return { ok: false, code: "COROS_PACKAGE_MISSING", message: "ZIP 里没有可编译的 COROS 表盘包（info.json / starter.dat）。" };
    }
    return { ok: true, project, packBytes };
  } catch (e) {
    return { ok: false, code: "COROS_PACKAGE_MISSING", message: `ZIP 里的表盘包读不出来：${e?.message || e}` };
  }
}

function resolutionOf(layout) {
  return (/(\d+x\d+)/.exec(String(layout || "")) || [])[1] || "";
}

function sideOfLayout(layout) {
  const m = /^watchface_(\d+)x(\d+)$/.exec(String(layout || ""));
  if (!m) return 0;
  const w = Number(m[1]);
  const h = Number(m[2]);
  return w === h ? w : 0;
}

/**
 * 这个源包能给哪些机型出 BIN。
 *
 * - `direct`：包里本来就有该机型的 layout ⇒ 直接编译；
 * - `convert`：没有 layout，但目标分辨率 / 源分辨率 ≤ 1.25 ⇒ 先转分辨率再编译；
 * - `unsupported`：放大超过 1.25 倍（补不回细节），明确不出。
 */
export function planModels({ packBytes, project = null }) {
  const plan = planTargets(packBytes);
  const layouts = (plan?.layouts || []).map((x) => String(x).replace(/\/$/, ""));
  const targets = binTargets();
  const layoutOf = (t) => `watchface_${t.resolution}`;
  /* 2026-12-15：`watchface_800x800` 是分享页/定制页大图目录，**不是**表盘屏，
     TargetZipBuilder 明确拒绝它作为转换源（CONVERT_SOURCE_RES_MISSING）。
     这里必须从真实表盘分辨率目录里挑最大的一张做源；只有 800 的包如实报缺源，
     不能把预览大图当表盘缩放下去。 */
  const nativeLayouts = layouts
    .filter((name) => name && name !== "watchface_800x800")
    .sort((a, b) => (sideOfLayout(a) || 0) - (sideOfLayout(b) || 0));
  const sourceLayout = nativeLayouts[nativeLayouts.length - 1] || "";
  const sourceRes = resolutionOf(sourceLayout);
  const sourceSide = Number((/^(\d+)/.exec(sourceRes) || [])[1]) || 0;

  const detected = (() => {
    const fw = String(project?.firmwareType || "").trim();
    if (fw) {
      const byFw = targets.find((t) => String(t.firmwareType).toUpperCase() === fw.toUpperCase());
      if (byFw) return byFw.model;
    }
    const byLayout = targets.find((t) => layouts.includes(layoutOf(t)));
    return byLayout ? byLayout.model : "";
  })();

  const models = targets.map((t) => {
    const has = layouts.includes(layoutOf(t));
    const side = Number((/^(\d+)/.exec(String(t.resolution || "")) || [])[1]) || 0;
    const ratio = sourceSide && side ? side / sourceSide : 0;
    const mode = has ? "direct" : sourceSide > 0 && ratio > 0 && ratio <= MAX_UPSCALE ? "convert" : "unsupported";
    return {
      targetId: t.model,
      label: t.label,
      resolution: t.resolution,
      magic: t.magic,
      mode,
      upsample: mode === "convert" && ratio > 1 ? Number(ratio.toFixed(3)) : 0,
    };
  });

  return {
    ok: Boolean(sourceRes),
    code: sourceRes ? "" : "SOURCE_RESOLUTION_MISSING",
    message: sourceRes ? "" : `包里的目录认不出分辨率：${layouts.join("、") || "（无）"}`,
    layouts,
    sourceLayout,
    sourceResolution: sourceRes,
    detectedModel: detected,
    models,
    renderable: models.filter((m) => m.mode !== "unsupported").map((m) => m.targetId),
  };
}

/** 把一份 COROS 包按请求机型编译成 BIN（含跨分辨率转换）。 */
export function compilePack({ packBytes, project = null, requested = [] }) {
  const planned = planModels({ packBytes, project });
  if (!planned.ok) return planned;

  const asked = Array.isArray(requested) ? requested.map(String).filter(Boolean) : [];
  const wanted = (asked.length
    ? asked
    : planned.detectedModel
      ? [planned.detectedModel]
      : planned.models.filter((m) => m.mode === "direct").map((m) => m.targetId))
    .map((id) => planned.models.find((m) => m.targetId === id))
    .filter(Boolean);
  if (!wanted.length) return { ok: false, code: "TARGET_REQUIRED", message: "没有可编译的机型。", planned };

  const bins = [];
  const report = [];
  for (const target of wanted) {
    if (target.mode === "unsupported") {
      report.push({
        targetId: target.targetId, label: target.label, ok: false,
        code: "UPSCALE_TOO_LARGE",
        message: `${target.resolution} 比源分辨率 ${planned.sourceResolution} 放大超过 ${MAX_UPSCALE} 倍，补不回细节。`,
      });
      continue;
    }
    try {
      let zipForTarget = packBytes;
      const converted = target.mode === "convert";
      if (converted) {
        zipForTarget = buildTargetZip({
          zipBytes: packBytes,
          sourceResolution: planned.sourceResolution,
          targetResolution: target.resolution,
          maxUpscale: MAX_UPSCALE,
        }).bytes;
      }
      const out = compileZipToBin({ zipBytes: zipForTarget, targetModel: target.targetId });
      bins.push({ targetId: target.targetId, label: target.label, bytes: out.bin });
      report.push({
        targetId: target.targetId, label: target.label, magic: out.magic || target.magic,
        bytes: out.bin.length, converted, warnings: out.warnings || [],
      });
    } catch (e) {
      report.push({
        targetId: target.targetId, label: target.label, ok: false,
        code: e?.code || "COMPILE_FAILED", message: String(e?.message || e),
      });
    }
  }
  if (!bins.length) {
    return { ok: false, code: report[0]?.code || "COMPILE_FAILED", message: report[0]?.message || "没有任何机型编译成功。", report, planned };
  }
  return { ok: true, bins, report, planned, detectedModel: planned.detectedModel };
}

/**
 * 生成与 C-LINK 同形的**多分辨率分发包**（DAT/ZIP）：
 * 源包自带的 800 母版与源分辨率目录 + 每个可转换机型的 `watchface_<W>x<H>/` 目录，
 * 只保留网站校验器认的条目（json/png/txt + info.json + watchface_customize.png + 模板伴生文件）。
 */
export function buildDistribution({ packBytes, project = null, planned: preplanned = null } = {}) {
  const planned = preplanned && preplanned.ok ? preplanned : planModels({ packBytes, project });
  if (!planned.ok) return planned;

  const files = new Map();
  for (const e of listEntries(packBytes)) files.set(e.name, readZipEntryBytes(packBytes, e.name));

  const roots = new Set(planned.layouts);
  const added = [];
  const failed = [];
  for (const m of planned.models) {
    if (m.mode !== "convert") continue;
    const root = `watchface_${m.resolution}`;
    if (roots.has(root)) continue;
    let conv = null;
    try {
      conv = buildTargetZip({
        zipBytes: packBytes,
        sourceResolution: planned.sourceResolution,
        targetResolution: m.resolution,
        maxUpscale: MAX_UPSCALE,
      });
    } catch (e) {
      failed.push({ targetId: m.targetId, resolution: m.resolution, message: String(e?.message || e) });
      continue;
    }
    for (const e of listEntries(conv.bytes)) {
      if (!e.name.startsWith(`${root}/`)) continue;
      files.set(e.name, readZipEntryBytes(conv.bytes, e.name));
    }
    roots.add(root);
    added.push(root);
  }

  const kept = [];
  const dropped = [];
  for (const [name, data] of files) {
    if (isDistributableEntry(name)) kept.push({ name, data });
    else dropped.push(name);
  }
  if (!kept.length) return { ok: false, code: "DIST_EMPTY", message: "分发包里没有任何可分发文件。", failed };

  return {
    ok: true,
    bytes: writeZipDeflate(kept),
    roots: [...roots],
    added,
    dropped,
    failed,
    entries: kept.length,
  };
}

const distJobs = new Map();

/**
 * 取一款作品的分发包；没有就现场从源 ZIP 生成并落盘。
 * （App/网页下载 ZIP 时用；BIN 下载仍走 ensureTargetBin。）
 */
export async function ensureDistribution({ binWorks, key } = {}) {
  const k = String(key || "").trim();
  if (!k) return { ok: false, code: "KEY_REQUIRED", message: "缺少作品 key。" };
  const running = distJobs.get(k);
  if (running) return running;
  const job = (async () => {
    const rec = binWorks.raw(k);
    if (!rec || rec.listed !== true) return { ok: false, code: "BIN_WORK_NOT_FOUND", message: "没有这款 BIN 表盘。" };

    if (rec.distribution?.file) {
      const cached = await fs.readFile(path.join(binWorks.workDir(k), rec.distribution.file)).catch(() => null);
      if (cached) return { ok: true, bytes: cached, distribution: rec.distribution };
    }
    if (!rec.source?.file) {
      return { ok: false, code: "SOURCE_MISSING", message: "这款没有留档源 ZIP，生成不了分发包。" };
    }
    const src = await fs.readFile(path.join(binWorks.workDir(k), rec.source.file)).catch(() => null);
    if (!src) return { ok: false, code: "SOURCE_UNREADABLE", message: "源 ZIP 读不出来（文件可能已被删除）。" };

    let entries = null;
    try { entries = listEntries(src); }
    catch { return { ok: false, code: "SOURCE_UNREADABLE", message: "源 ZIP 已损坏，读不出目录。" }; }
    const names = new Set(entries.map((e) => e.name));
    const pack = readPack(src, names);
    if (!pack.ok) return pack;

    const built = buildDistribution({ packBytes: pack.packBytes, project: pack.project });
    if (!built.ok) return built;
    const put = await binWorks.putDistribution(k, built.bytes, { roots: built.roots, entries: built.entries });
    if (!put.ok) return put;
    return { ok: true, bytes: built.bytes, distribution: put.distribution };
  })().finally(() => distJobs.delete(k));
  distJobs.set(k, job);
  return job;
}

/* 同一机型并发只渲染一次：key/target -> Promise */
const inFlight = new Map();
/* FX-2683：ZIP-only 作品的现编译 BIN 限额内存缓存（按 key+target+源 ZIP mtime/size 失效）。
   站长问「100 个人同时按安装会不会卡」：同一作品同一机型只编译一次，后续直接命中内存，
   不会每次都重新解 ZIP + 编译；源 ZIP 被重新发布（mtime/大小变）即视为新 key。 */
const BIN_MEM_CACHE_MAX_ENTRIES = 64;
const BIN_MEM_CACHE_MAX_BYTES = 24 * 1024 * 1024;
const binMemCache = new Map();
let binMemCacheBytes = 0;

function memCacheGet(cacheKey) {
  const hit = binMemCache.get(cacheKey);
  if (!hit) return null;
  binMemCache.delete(cacheKey);
  binMemCache.set(cacheKey, hit); // LRU：命中挪到队尾
  return hit;
}

function memCachePut(cacheKey, entry) {
  if (!entry?.bytes?.length || entry.bytes.length > BIN_MEM_CACHE_MAX_BYTES) return;
  const old = binMemCache.get(cacheKey);
  if (old) { binMemCache.delete(cacheKey); binMemCacheBytes -= old.bytes.length; }
  while (binMemCache.size >= BIN_MEM_CACHE_MAX_ENTRIES || binMemCacheBytes + entry.bytes.length > BIN_MEM_CACHE_MAX_BYTES) {
    const oldest = binMemCache.keys().next().value;
    if (oldest === undefined) break;
    const evicted = binMemCache.get(oldest);
    binMemCache.delete(oldest);
    binMemCacheBytes -= evicted.bytes.length;
  }
  binMemCache.set(cacheKey, entry);
  binMemCacheBytes += entry.bytes.length;
}

/** 测试用：清空现编译 BIN 内存缓存。 */
export function clearTargetBinMemCacheForTests() {
  binMemCache.clear();
  binMemCacheBytes = 0;
}
/**
 * 公开下载口用：拿到某个机型的 BIN 字节。
 *
 * 顺序：磁盘缓存（校验 sha256）→ 源 ZIP 现渲染 → 写回缓存。
 * 没有源 ZIP 且没缓存 ⇒ 明确拒绝（`BIN_TARGET_NOT_AVAILABLE` / `BIN_FILE_MISSING`），
 * 不返回 0 字节、不把它说成“没有这款表盘”。
 */
export async function ensureTargetBin({ binWorks, key, targetId } = {}) {
  const jobKey = `${String(key || "")}::${String(targetId || "")}`;
  const running = inFlight.get(jobKey);
  if (running) return running;
  const job = (async () => {
    const cached = await binWorks.artifact(key, targetId);
    if (cached.ok) return cached;
    if (cached.code === "BIN_WORK_NOT_FOUND") return cached;

    const rec = binWorks.raw(key);
    if (!rec || rec.listed !== true) return { ok: false, code: "BIN_WORK_NOT_FOUND", message: "没有这款 BIN 表盘。" };
    if (!rec.source?.file) return cached;

    const target = binWorks.targetOf(rec.key, targetId);
    if (!target) return { ok: false, code: "BIN_TARGET_NOT_AVAILABLE", message: "没有这个机型的登记信息。" };

    let bytes = null;
    let srcPath = "";
    try {
      srcPath = path.join(binWorks.workDir(rec.key), rec.source.file);
      bytes = await fs.readFile(srcPath);
    }
    catch { return { ok: false, code: "SOURCE_UNREADABLE", message: "源 ZIP 读不出来（文件可能已被删除）。" }; }
    let srcStat = null;
    try { srcStat = await fs.stat(srcPath); } catch { srcStat = null; }
    const memKey = srcStat ? `${jobKey}::${srcStat.mtimeMs}:${srcStat.size}` : "";
    if (memKey) {
      const hit = memCacheGet(memKey);
      if (hit) return { ok: true, bytes: hit.bytes, target: hit.target, work: rec };
    }
    if (bytes.length > MAX_SOURCE_BYTES) return { ok: false, code: "SOURCE_TOO_LARGE", message: "源 ZIP 超过 80MB。" };

    let entries = null;
    try { entries = listEntries(bytes); }
    catch { return { ok: false, code: "SOURCE_UNREADABLE", message: "源 ZIP 已损坏，读不出目录。" }; }
    const names = new Set(entries.map((e) => e.name));
    const pack = readPack(bytes, names);
    if (!pack.ok) return pack;

    let compiled = null;
    try { compiled = compilePack({ packBytes: pack.packBytes, project: pack.project, requested: [target.targetId] }); }
    catch (e) { return { ok: false, code: e?.code || "COMPILE_FAILED", message: String(e?.message || e) }; }
    if (!compiled.ok) return compiled;

    const bin = compiled.bins[0];
    /* ZIP-only：BIN 是缓存，不落盘；源 ZIP 是唯一真源（FX-2683 起在内存限额缓存，源文件变即失效）。 */
    const sha256 = crypto.createHash("sha256").update(bin.bytes).digest("hex");
    const result = {
      ok: true,
      bytes: bin.bytes,
      target: {
        targetId: bin.targetId,
        label: bin.label,
        magic: target.magic,
        sha256,
        bytes: bin.bytes.length,
      },
      work: rec,
    };
    if (memKey) memCachePut(memKey, { bytes: result.bytes, target: result.target });
    return result;
  })().finally(() => inFlight.delete(jobKey));
  inFlight.set(jobKey, job);
  return job;
}
