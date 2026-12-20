/**
 * BinCompiler —— 「ZIP → 按目标机型的 BIN」的服务端唯一入口（FX-426）。
 *
 * 纯逻辑来自材料包 `source/compiler/*.ts`（COROS 4.9.9 编译器的 TypeScript 重实现），
 * 旧 `bincompiler/` 已删除（FX-2626），现在统一走 `./clink/compiler.mjs`（CorosLink vendor）；
 * 本文件是它在服务端发布链里的适配层：把「按目录跑的 .bat 脚本」换成「按目标机型编译一个 BIN 的函数」。
 *
 * 三条不可退让的红线（站长要求，逐条都有测试钉住）：
 *   ① **不和稀泥**：只认精确路径 `<prefix>watchface_<W>x<H>/config.txt`。
 *      目标机型对应的 layout 不存在 ⇒ 直接失败，**绝不回退到别的分辨率**。
 *   ② **不替用户决定机型**：多 layout 的 ZIP 必须**显式**给出目标机型；
 *      「取第一个找到的 layout」这种静默决定在本文件里不存在（见 `planTargets`）。
 *   ③ **警告不是装饰**：编译警告一律带回，且带警告的产物**不得**自动变成
 *      「可公开安装」（判据在 `BinArtifactStore.mjs`，状态一律 `ready_with_warnings`）。
 *
 * 安全约束（ZIP 解析侧）：防 zip-slip、防绝对路径、防重复条目名、条目数与体积有界、
 * 异常 PNG（后缀是 .png 但内容不是 PNG）记为警告而不是静默放过。
 * 全部在 Node 侧完成 —— Buffer 不进浏览器。
 */
import crypto from "node:crypto";
import { listZipEntries, readZipEntryBytes, ZipFormatError } from "../backup/ZipReader.mjs";
/* 2026-12-16（对齐 CorosLink）：服务端 ZIP→BIN 与 App 本地引擎同源，统一走 clink 编译器
   （CorosLink 0.1.80 vendor + P12 MIP 指针预旋转表）；不再走旧 bincompiler 分叉实现。 */
import { compileWatchface } from "./CompileWatchface.mjs";
import { prepareWatchfaceArchive } from "./clink/prepareLocal.mjs";
import {
  WATCHFACE_TARGETS,
  getWatchfaceTarget,
  watchfaceBinTarget,
  watchfaceTargetHardware,
} from "./watchfaceTargets.mjs";
import { deviceOf } from "../coros/CorosDeviceRegistry.mjs";

/** 编译器版本：参与产物新鲜度指纹（ZIP 哈希 + 目标配置 + 编译器版本三者一起变才算过期）。 */
export const BIN_COMPILER_VERSION = "2.0.0+clink";

/** ZIP 解析的硬上限（超限直接失败，不尝试继续）。 */
export const ZIP_LIMITS = Object.freeze({
  maxEntries: 20_000,
  maxTotalUncompressed: 512 * 1024 * 1024,
  maxEntryUncompressed: 64 * 1024 * 1024,
});

export class BinCompileError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "BinCompileError";
    this.code = code;
  }
}

/* ------------------------------------------------------------------ *
 * 机型 × 目标：两份注册表必须互相认可
 * ------------------------------------------------------------------ */

/**
 * 可编译目标清单。
 *
 * 目标来自材料包（`WATCHFACE_TARGETS`，含屏幕尺寸 / amoled|mip / layout / magic），
 * 但**只有同时被本项目机型注册表收录的机型才算可用** —— 材料包里出现而本项目不认的
 * 机型一律 `unsupported`（红线：不臆造机型，也不把没登记的机型悄悄放行）。
 */
export function binTargets() {
  return WATCHFACE_TARGETS.map((t) => {
    const bin = watchfaceBinTarget(t);
    const code = watchfaceTargetHardware(t);
    const device = deviceOf(code);
    return {
      model: t.model,
      label: t.label,
      firmwareType: t.firmwareType,
      modelCode: code,
      display: t.display,
      screen: bin.screen,
      layout: bin.layout,
      magic: bin.magic,
      thumbnail: bin.thumbnail,
      /* 项目注册表没这条 ⇒ 不支持（不是"缺个名字"，是这台机器我们根本没登记过） */
      known: !!device,
      deviceName: device?.displayName || null,
      resolution: device?.resolution || `${bin.screen}x${bin.screen}`,
    };
  });
}

/** 取一个可编译目标；不存在或项目注册表未收录 ⇒ null。 */
export function binTargetOf(modelOrFirmware) {
  const t = getWatchfaceTarget(modelOrFirmware);
  if (!t) return null;
  if (!deviceOf(watchfaceTargetHardware(t))) return null;
  return binTargets().find((x) => x.model === t.model) || null;
}

/* ------------------------------------------------------------------ *
 * ZIP 侧防护
 * ------------------------------------------------------------------ */

/** 单个条目名的安全校验。返回 {ok:false, code, reason} 或直接 {ok:true, name}。 */
export function checkEntryName(raw) {
  const name = String(raw ?? "");
  if (!name) return { ok: false, code: "ZIP_ENTRY_EMPTY", reason: "条目名为空。" };
  if (name.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(name)) {
    return { ok: false, code: "ZIP_ENTRY_ABSOLUTE", reason: `条目名是绝对路径：${name}` };
  }
  if (name.includes("\\")) {
    return { ok: false, code: "ZIP_ENTRY_BACKSLASH", reason: `条目名含反斜杠：${name}` };
  }
  const segments = name.split("/");
  for (const seg of segments) {
    if (seg === "..") return { ok: false, code: "ZIP_ENTRY_TRAVERSAL", reason: `条目名含 .. 穿越段：${name}` };
  }
  return { ok: true, name };
}

/**
 * 解析 ZIP 中央目录并做全部防护校验。**不解压**。
 * @returns {{entries: Array, warnings: string[], stats: object}}
 */
export function inspectZipForBin(zipBytes) {
  let entries;
  try {
    entries = listZipEntries(zipBytes);
  } catch (e) {
    if (e instanceof ZipFormatError) throw new BinCompileError("ZIP_FORMAT_INVALID", e.message);
    throw new BinCompileError("ZIP_READ_FAILED", String(e?.message || e));
  }
  if (entries.length > ZIP_LIMITS.maxEntries) {
    throw new BinCompileError("ZIP_TOO_MANY_ENTRIES", `ZIP 条目数 ${entries.length} 超过上限 ${ZIP_LIMITS.maxEntries}。`);
  }
  const warnings = [];
  const seen = new Set();
  const out = [];
  let total = 0;
  for (const e of entries) {
    const chk = checkEntryName(e.name);
    if (!chk.ok) throw new BinCompileError(chk.code, chk.reason);
    if (seen.has(e.name)) {
      throw new BinCompileError("ZIP_DUPLICATE_ENTRY", `ZIP 里有重复条目名：${e.name}`);
    }
    seen.add(e.name);
    if (e.size > ZIP_LIMITS.maxEntryUncompressed) {
      throw new BinCompileError("ZIP_ENTRY_TOO_LARGE", `条目 ${e.name} 解压后 ${e.size} 字节，超过单条目上限。`);
    }
    total += e.size;
    out.push(e);
  }
  if (total > ZIP_LIMITS.maxTotalUncompressed) {
    throw new BinCompileError("ZIP_TOO_LARGE", `ZIP 解压后总计 ${total} 字节，超过上限 ${ZIP_LIMITS.maxTotalUncompressed}。`);
  }
  return { entries: out, warnings, stats: { count: out.length, totalUncompressed: total } };
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** 异常 PNG：后缀是 .png 但内容不是 PNG。只记录，不阻断（COROS 自己也会放过）。 */
function isAnomalousPng(name, data) {
  if (!/\.png$/i.test(name)) return false;
  if (!data || data.length < 8) return true;
  return !data.subarray(0, 8).equals(PNG_SIGNATURE);
}

/* ------------------------------------------------------------------ *
 * layout 探测
 * ------------------------------------------------------------------ */

/** 归档里的 `watchface_<W>x<H>` layout 目录（按出现顺序，已去重）。 */
export function layoutsInEntries(entries) {
  const out = [];
  const seen = new Set();
  for (const e of entries) {
    const m = /^(.*?)(watchface_(\d+)x(\d+))\//.exec(e.name);
    if (!m) continue;
    if (!seen.has(m[2])) { seen.add(m[2]); out.push(m[2]); }
  }
  return out;
}

/** info.json 所在前缀（归档可能被包一层目录）。没有 info.json ⇒ 抛错。 */
function infoPrefixOf(entries) {
  const hit = entries.find((e) => e.name === "info.json" || e.name.endsWith("/info.json"));
  if (!hit) throw new BinCompileError("INFO_JSON_MISSING", "归档里没有 info.json，不是有效的表盘包。");
  return hit.name.slice(0, hit.name.length - "info.json".length);
}

/**
 * 探测这个 ZIP 能编译出哪些机型的 BIN。
 *
 * ⚠ 红线②：本函数**只报告**，不替调用方挑一个。「单机型包 → 一个目标」和
 * 「多 layout 包 → 多个目标」在这里是同一套规则：layout 与目标的屏幕尺寸精确相等才算。
 * 调用方想只要一个，必须自己显式传 `targetModel`。
 */
export function planTargets(zipBytes) {
  const { entries, warnings } = inspectZipForBin(zipBytes);
  const prefix = infoPrefixOf(entries);
  const layouts = layoutsInEntries(entries);
  const all = binTargets();
  const matched = [];
  for (const t of all) {
    const configPath = `${prefix}${t.layout}/config.txt`;
    const hasConfig = entries.some((e) => e.name === configPath);
    if (!hasConfig) continue;
    matched.push({
      ...t,
      configPath,
      /* 该 layout 在包里的其它证据（AOD / 资源），仅作诊断，不参与判定 */
      hasAod: entries.some((e) => e.name === `${prefix}${t.layout}/AODconfig.txt`),
    });
  }
  return {
    prefix,
    layouts,
    /* 中央目录条目（不解压）：给 compileZipToBin 复用，避免重复解析 */
    entries,
    /* 明确的「这个包能编译的目标」 */
    targets: matched,
    /* 包里有 layout 但没有对应目标机型 ⇒ 显式 unsupported，不静默丢 */
    unsupportedLayouts: layouts.filter((l) => !matched.some((t) => t.layout === l)),
    warnings,
    entryCount: entries.length,
  };
}

/* ------------------------------------------------------------------ *
 * 按目标编译
 * ------------------------------------------------------------------ */

/**
 * 取出编译某个目标所需的全部文件（info.json + 该 layout 目录下所有条目 + 封面）。
 * 只解压需要的条目（归档可达数百 MB，全量解压既慢又吃内存）。
 */
function collectFiles(zipBytes, entries, prefix, target) {
  const files = new Map();
  const anomalous = [];
  const push = (key, entry) => {
    const data = readZipEntryBytes(zipBytes, entry.name);
    if (data == null) throw new BinCompileError("ZIP_ENTRY_UNREADABLE", `条目 ${entry.name} 读不出来。`);
    if (isAnomalousPng(entry.name, data)) anomalous.push(entry.name.slice(prefix.length));
    files.set(key, data);
  };
  const infoEntry = entries.find((e) => e.name === `${prefix}info.json`);
  push("info.json", infoEntry);
  const want = `${prefix}${target.layout}/`;
  for (const e of entries) {
    if (!e.name.startsWith(want)) continue;
    push(e.name.slice(prefix.length), e);
  }
  const cover = entries.find((e) => e.name === `${prefix}watchface_customize.png`);
  if (cover) push("watchface_customize.png", cover);
  return { files, anomalous };
}

/**
 * 把一个表盘 ZIP 编译成**指定目标机型**的 BIN。
 *
 * @param {object} args
 * @param {Buffer} args.zipBytes   ZIP 原始字节（服务端持有，绝不进浏览器）
 * @param {string} args.targetModel 目标机型（"pace-pro" / "COROS W332" / "W332"）
 * @param {object} [args.plan]     已算好的 planTargets 结果（省一次解析）
 * @returns {{bin:Buffer, faceId:number, target:object, warnings:string[], zipSha256:string, layout:string}}
 * @throws {BinCompileError} 目标不存在 / 未登记 / 缺 config.txt / 归档损坏
 */
export function compileZipToBin({ zipBytes, targetModel, plan = null } = {}) {
  if (!Buffer.isBuffer(zipBytes) || !zipBytes.length) {
    throw new BinCompileError("ZIP_EMPTY", "归档字节为空。");
  }
  const target = binTargetOf(targetModel);
  if (!target) {
    throw new BinCompileError(
      "TARGET_UNSUPPORTED",
      `机型 ${String(targetModel || "(空)")} 不在可编译目标表内（或项目机型注册表未收录），不能编译 BIN。`,
    );
  }
  const p = plan || planTargets(zipBytes);
  const list = p.entries;
  const configPath = `${p.prefix}${target.layout}/config.txt`;
  /* 红线①：精确路径，缺了就失败 —— 不回退到别的分辨率，也不"找最接近的" */
  if (!list.some((e) => e.name === configPath)) {
    throw new BinCompileError(
      "LAYOUT_MISSING",
      `归档里没有 ${target.layout}/config.txt（目标机型 ${target.label} ${target.firmwareType}），` +
      `不能为该机型编译 BIN。包内实际 layout：${p.layouts.join("、") || "（无）"}`,
    );
  }
  const { files, anomalous } = collectFiles(zipBytes, list, p.prefix, target);
  /* 2026-12-16：与 CorosLink prepareLocalWatchfaceZip 逐字节同口径（只保留目标 layout +
     info.json + watchface_customize.png，按规范化 store ZIP 的 sha256 算 faceId）。 */
  let prepared;
  try {
    prepared = prepareWatchfaceArchive(files, watchfaceBinTarget(getWatchfaceTarget(target.model)));
  } catch (e) {
    if (/info\.json/i.test(String(e?.message || ""))) {
      throw new BinCompileError("INFO_JSON_INVALID", "info.json 不是合法 JSON。");
    }
    throw new BinCompileError("COMPILE_FAILED", String(e?.message || e));
  }
  const faceId = prepared.faceId;

  let result;
  try {
    /* 2026-12-17 严格 V2 第15轮：显式传 C-LINK `.12` 设备发送实际参数
       （desktop/renderer/parts/StudioSend.tsx:131,151 fullColor:false, smoothEdges:false），
       不依赖编译器默认值，便于与参考 compileWatchface 逐字节对照。 */
    result = compileWatchface(prepared.files, {
      faceId,
      target: prepared.target,
      fullColor: false,
      smoothEdges: false,
    });
  } catch (e) {
    throw new BinCompileError("COMPILE_FAILED", String(e?.message || e));
  }

  const warnings = [...result.warnings];
  for (const name of anomalous) warnings.push(`${name} 后缀是 .png 但内容不是 PNG（该图在表盘上会缺失）。`);

  return {
    bin: result.bin,
    faceId,
    target,
    layout: target.layout,
    configPath,
    warnings,
    zipSha256: crypto.createHash("sha256").update(zipBytes).digest("hex"),
    fileCount: files.size,
  };
}

/**
 * 新鲜度指纹：ZIP 哈希 + 目标配置 + 编译器版本。
 * 三者任一变化 ⇒ 产物过期（stale），必须重编译。
 */
export function freshnessOf({ zipSha256, targetModel, modelCode, layout }) {
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        v: BIN_COMPILER_VERSION,
        zip: String(zipSha256 || ""),
        target: String(targetModel || ""),
        modelCode: String(modelCode || ""),
        layout: String(layout || ""),
      }),
    )
    .digest("hex")
    .slice(0, 32);
}

export { WATCHFACE_TARGETS, getWatchfaceTarget, watchfaceBinTarget };
