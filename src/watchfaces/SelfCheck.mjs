/**
 * FX-122：表盘自检引擎（纯模块，可单测，不依赖 DOM / 不依赖运行环境）。
 *
 * 职责：**只检查，不改任何东西**。所有修复都在 SelfCheckFixes.mjs（且必须经用户确认）。
 *
 * 设计要点（对应"可扩展、可配置"要求）：
 *   1. 引擎不认识任何具体规则 ID —— 只遍历 RULE_CATALOG 按 scope 分发；
 *   2. 规则 = 数据 + check(ctx) 函数，新增规格/表盘类型只需往目录里加对象；
 *   3. 严重度与开关来自配置（data-web/selfcheck-config.json），可用设置覆盖；
 *   4. 每条 Finding 必须给出「哪个表盘 / 哪个文件 / 哪个字段 / 第几行 / 怎么修」。
 */
import { readZipEntries } from "../backup/ZipReader.mjs";
import { imageSizeOf } from "../shared/ImageSize.mjs";
import { decodeConfigText, parseConfigLines } from "./EditorPack.mjs";
import { inspectRemovableEntries } from "./DeviceArchive.mjs";
import { checkArchiveResolutions } from "../coros/CorosDeviceRegistry.mjs";
import { availableResolutions, sizeOfResDir } from "./WatchfaceConvert.mjs";
import { RULE_CATALOG, DEFAULT_RULE_CONFIG, resolveRuleConfig } from "./SelfCheckRules.mjs";

const CONFIG_FILES = ["config.txt", "AODconfig.txt"];
/** 图片边长合理性上限：超过即认为"头部不可信"（混淆/加密数据被当成 PNG 头时的典型症状） */
const MAX_TRUSTED_DIM = 16384;
export const SELFCHECK_CATEGORIES = ["资源", "尺寸", "配置", "打包", "预览", "兼容"];
export const SEVERITY_ORDER = { error: 0, warn: 1, info: 2 };

/** 配置里引用的资源名（含反斜杠路径）→ 规范化后的相对路径 */
function normalizeRef(ref) {
  return String(ref || "").trim().replace(/^\\+/, "").replace(/\\/g, "/");
}

/**
 * 构造检查上下文（纯函数，规则只读它）。
 * @param {Buffer} bytes
 * @param {{firmwareType?: string, watchface?: object, name?: string}} [opts]
 */
export function buildCheckContext(bytes, opts = {}) {
  const buf = Buffer.from(bytes);
  const entries = readZipEntries(buf);
  const byName = new Map(entries.map((e) => [e.name, e]));
  const basenames = new Set(entries.map((e) => String(e.name).split("/").pop()));
  const resDirs = availableResolutions(entries);
  const firmwareType = String(opts.firmwareType || opts.watchface?.firmwareType || opts.watchface?.firmware_type || "").trim();
  const compat = checkArchiveResolutions(firmwareType, resDirs);
  const targetDir = compat?.required ? `watchface_${compat.required}` : null;
  const targetSize = targetDir ? sizeOfResDir(targetDir) : null;

  const imgCache = new Map();
  const configCache = new Map();
  let obfCache = null;

  const ctx = {
    bytes: buf,
    bytesLength: buf.length,
    entries, byName, basenames, resDirs,
    firmwareType, compat, targetDir, targetSize,
    watchface: opts.watchface || null,
    watchfaceName: String(opts.watchface?.name || opts.name || ""),
    removable: null, // 惰性
    /** 图片尺寸（带缓存）；无法解析、或尺寸离谱（头部不可信）一律返回 null */
    image(name) {
      if (imgCache.has(name)) return imgCache.get(name);
      const e = byName.get(name);
      let out = null;
      if (e?.data) {
        try {
          const s = imageSizeOf(Buffer.from(e.data));
          /* 实测：混淆产物的"图片"其实是加密数据，头部会被读成 3.5 亿 × 13 亿这种荒谬尺寸 ——
             那不是"超屏"，是根本读不懂。这里统一按"不可解析"处理，交给混淆包判定统一提示。 */
          if (s && s.width > 0 && s.height > 0 && s.width <= MAX_TRUSTED_DIM && s.height <= MAX_TRUSTED_DIM) out = s;
        } catch { out = null; }
      }
      imgCache.set(name, out);
      return out;
    },
    /**
     * 这个包是不是"整体读不懂"（混淆/加密产物）。
     * 判据保守：图片数 ≥ 10 且其中一半以上头部不可信 —— 才认定，避免误伤个别坏图。
     * 命中后图片类 / 引用类规则一律跳过，只报一条"请先复原再自检"，否则会刷出成百条噪音。
     */
    obfuscatedArchive() {
      if (obfCache !== null) return obfCache;
      const imgs = entries.filter((e) => /\.(png|jpe?g)$/i.test(e.name));
      if (imgs.length < 10) { obfCache = false; return obfCache; }
      let bad = 0;
      for (const e of imgs) if (!ctx.image(e.name)) bad += 1;
      /* 阈值实测标定：混淆产物约 15% 的条目头部不可读（不是全部 —— 它把一部分图
         原样保留、另一部分加密），所以「过半」会漏判。改为"至少 5 张且超一成"。 */
      obfCache = bad >= 5 && bad / imgs.length > 0.1;
      return obfCache;
    },
    /** config.txt / AODconfig.txt 的解析结果（带行号） */
    config(dir, file = "config.txt") {
      const key = `${dir}|${file}`;
      if (configCache.has(key)) return configCache.get(key);
      const e = byName.get(`${dir}/${file}`);
      let out = null;
      if (e?.data) {
        const { text, codec } = decodeConfigText(Buffer.from(e.data));
        out = { name: `${dir}/${file}`, data: Buffer.from(e.data), text, codec, parsed: parseConfigLines(text) };
      }
      configCache.set(key, out);
      return out;
    },
    /** 该目录里存在的配置文件名 */
    configFiles(dir) { return CONFIG_FILES.filter((f) => byName.has(`${dir}/${f}`)); },
    /** 资源引用是否存在（先按目录内相对路径，再按 basename 兜底 —— 与 auditDeviceArchive 同口径） */
    refExists(dir, ref) {
      const rel = normalizeRef(ref);
      if (!rel) return true;
      if (byName.has(`${dir}/${rel}`)) return true;
      return basenames.has(rel.split("/").pop());
    },
    /** FX-121 只读盘点（惰性，避免无谓解析） */
    removableReport() {
      if (!ctx.removable) ctx.removable = inspectRemovableEntries(buf);
      return ctx.removable;
    },
  };
  return ctx;
}

/**
 * 跑一遍自检。
 * @param {{bytes:Buffer, firmwareType?:string, watchface?:object, name?:string, ruleConfig?:object}} input
 * @returns {{ok:boolean, counts:object, findings:object[], summary:string, meta:object}}
 */
export function runSelfCheck(input) {
  const { bytes, firmwareType, watchface, name, ruleConfig } = input;
  const cfg = resolveRuleConfig(ruleConfig);
  const findings = [];
  let ctx;
  try {
    ctx = buildCheckContext(bytes, { firmwareType, watchface, name });
  } catch (error) {
    return {
      ok: false,
      counts: { error: 1, warn: 0, info: 0 },
      findings: [{
        ruleId: "ARCHIVE_ZIP_UNREADABLE", severity: "error", category: "打包",
        title: "归档无法解析", path: "", field: null, line: null,
        message: `这个 ZIP 读不出来：${error?.message || String(error)}`,
        howToFix: "确认选择的是表盘 ZIP（不是文件夹压缩包或已损坏的文件）；必要时重新导出一份。",
        fix: null,
      }],
      summary: "✗ 归档无法解析",
      meta: { entryCount: 0, targetDir: null, resDirs: [] },
    };
  }

  for (const rule of RULE_CATALOG) {
    if (cfg.rules[rule.id]?.enabled === false) continue;
    /* 整体读不懂的包（混淆/加密产物）只报一条总纲，不逐图刷屏 —— 标记由规则自己声明，引擎不认识具体 ID */
    if (rule.skipWhenObfuscated && ctx.obfuscatedArchive()) continue;
    let produced = [];
    try { produced = rule.check(ctx) || []; } catch { produced = []; }   // 单条规则炸了不能拖垮整体自检
    for (const f of produced) {
      findings.push({
        ruleId: rule.id,
        severity: cfg.rules[rule.id]?.severity || rule.severity,
        category: rule.category,
        title: rule.title,
        source: rule.source,
        path: f.path ?? "",
        field: f.field ?? null,
        line: f.line ?? null,
        message: f.message,
        howToFix: f.howToFix || "",
        fix: f.fix || null,
        watchfaceId: ctx.watchface?.id ?? null,
        watchfaceName: ctx.watchfaceName || "",
      });
    }
  }

  findings.sort((a, b) => (SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]) || String(a.path).localeCompare(String(b.path)) || (a.line ?? 0) - (b.line ?? 0));
  const counts = findings.reduce((acc, f) => { acc[f.severity] = (acc[f.severity] || 0) + 1; return acc; }, { error: 0, warn: 0, info: 0 });
  const parts = [];
  if (counts.error) parts.push(`✗ ${counts.error} 错误`);
  if (counts.warn) parts.push(`⚠ ${counts.warn} 告警`);
  if (counts.info) parts.push(`ⓘ ${counts.info} 提示`);
  return {
    ok: counts.error === 0,
    counts,
    findings,
    summary: parts.length ? parts.join(" · ") : "✓ 未发现问题",
    meta: { entryCount: ctx.entries.length, targetDir: ctx.targetDir, resDirs: ctx.resDirs, firmwareType: ctx.firmwareType, bytes: ctx.bytesLength },
  };
}

/**
 * 批量自检（纯编排：调用方负责逐个取字节）。
 * @param {Array<{id?:string, name?:string, firmwareType?:string, bytes:Buffer}>} items
 */
export function runSelfCheckBatch(items = [], opts = {}) {
  const out = [];
  const totals = { total: 0, error: 0, warn: 0, info: 0, withProblems: 0 };
  for (const item of items) {
    totals.total += 1;
    let report;
    try {
      /* ⚠ kind:"archive" 的本地归档**不算表盘记录**（它的 name 是文件名）——
         传 watchface.id 会让"名称超长""发布字段"这类记录级规则误判。 */
      const watchface = item.kind === "archive"
        ? { name: item.name, kind: "archive" }
        : { id: item.id, name: item.name, firmwareType: item.firmwareType };
      report = runSelfCheck({ bytes: item.bytes, firmwareType: item.firmwareType, watchface, ruleConfig: opts.ruleConfig });
    } catch (error) {
      report = { ok: false, counts: { error: 1, warn: 0, info: 0 }, findings: [], summary: `✗ 自检失败：${error?.message || error}`, meta: {} };
    }
    totals.error += report.counts.error; totals.warn += report.counts.warn; totals.info += report.counts.info;
    if (report.counts.error || report.counts.warn) totals.withProblems += 1;
    out.push({ id: item.id ?? null, name: item.name || "", firmwareType: item.firmwareType || "", kind: item.kind || "watchface", report });
  }
  return { items: out, totals };
}

export { DEFAULT_RULE_CONFIG };
