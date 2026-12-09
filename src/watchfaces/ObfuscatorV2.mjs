/**
 * FX-124：资源混淆系统（从零实现，v2）
 *
 * ## 为什么重写（旧实现的真实故障）
 * 旧混淆把**被 config 引用的素材**搬进 10~14 层深目录：
 *   实测（390×390 真实包）被引用素材 深度 中位 13 / 最长 14，路径长度 中位 180 / 最长 192 字符。
 *   引用本身**没有断链**（逐条校验 BROKEN=0），扩展名与 ASCII 也都正常 ——
 *   但固件要逐层走完这条路径才能取到图；层数/长度越界时表现为「元素不渲染」
 *   （用户实测：冒号不显示、息屏整块不显示；非混淆版同装则正常）。
 *   同类故障在本项目早有记录：FX-66「层数叠到 33 层 → 手表读不动」。
 *
 * ## 本实现的设计取舍（核心）
 *   **混淆强度来自「名字熵」，不来自「路径深度」。**
 *   - 被引用素材：随机乱码名，但**只放 1~2 层**、路径总长控制在 ~80 字符内
 *     （原包自身最深 3 层且可正常显示，2 层比原包更保守）。
 *   - 未被引用素材 / 诱饵：随便多深多乱，固件根本不会走，怎么用都安全。
 *   于是「第三方看到的仍是满屏乱码」，同时固件要走的路径比原包还短。
 *
 * ## 四条硬约束
 *   1. 引用零断链、零错位：映射以**完整路径**为键（杜绝 basename 碰撞），
 *      同文件被多个键引用、目录型引用（字体/图标目录）都按同一份映射改写。
 *   2. 只改值、不改行：config 的注释、空行、键名、键序、行尾全部逐字节保留。
 *   3. 诱饵：极小（≤48B）、散布各目录、**绝不参与任何引用**，生成后逐条反证。
 *   4. 通用：不写死后缀/目录/命名；config 靠「扫描出能解析出路径的 [key]=value 文本」
 *      自动发现（因此集中式/共用式 config 同样适用）；固定名清单可通过 opts 覆盖。
 */
import crypto from "crypto";
import { readZipEntries, writeZipDeflate } from "../backup/ZipReader.mjs";

/* ------------------------------------------------------------------ */
/* 基础工具                                                            */
/* ------------------------------------------------------------------ */
const B62 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const DECOY_EXTS = [".png", ".txt", ".dat", ".bin", ".cfg", ".json", ".jpg", ".log", ""];

/** 乱码名：纯 [A-Za-z0-9]，无语义、无规律 */
function gib(n) {
  const b = crypto.randomBytes(n);
  let s = "";
  for (let i = 0; i < n; i += 1) s += B62[b[i] % B62.length];
  return s;
}
function gibRange(min, max) {
  return gib(min + (crypto.randomBytes(1)[0] % (max - min + 1)));
}
/** latin1 与字节一一对应：decode/encode 往返无损，config 是 GBK 也不会被破坏 */
/**
 * FX-377：把用户填的文字切成**有序条目** —— 一行一条，内容原样保留（只 trim 行首尾空白、丢掉空行）。
 *
 * 旧写法（FX-混乱度升级）是 `[...seed.replace(/[\s/.]+/g, "")]` —— 把整段文字拆成**单字符池**，
 * 之后每个名字段、每个诱饵内容都从池里随机抽字符拼出来。后果就是站长说的
 * 「把用户填写的文本内容完全打乱重排」：行与行之间的顺序没了、条目被拆散重组、
 * 一条完整的话再也读不出来。
 * 这里改成以"条目"为单位：顺序 = 填写顺序，内容 = 原文；
 * 只允许**非破坏性**处理（去掉文件系统非法字符、结尾截断、行首加干扰前缀）。
 */
function buildTextEntries(seed) {
  return String(seed ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}
/** 文件名/内容里不许出现的字符：删掉它们，不重排、不替换成别的字。 */
const NAME_ILLEGAL_RE = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;
/**
 * 取第 i 条（按序号轮转，**不是随机**）做名字段：整条原样，只在超长时截尾。
 * @param {string[]} entries @param {number} i @param {number} maxChars
 */
function entrySeg(entries, i, maxChars = 12) {
  if (!entries || !entries.length) return gibRange(4, 9);
  const raw = entries[i % entries.length].replace(NAME_ILLEGAL_RE, "");
  const cap = Math.max(1, Math.min(64, maxChars | 0));
  return raw.slice(0, cap) || gibRange(4, 9);
}
/** 诱饵内容：整条原文，只在超过字节预算时**截尾**（说明文件里保留完整原文，见 addTextReadme）。 */
function entryFrag(entries, i, maxBytes = 48) {
  if (!entries || !entries.length) return textBytesFallback(maxBytes);
  let s = entries[i % entries.length];
  while (Buffer.byteLength(s, "utf8") > Math.max(1, maxBytes)) s = s.slice(0, -1);
  return s;
}
function textBytesFallback(n) {
  let s = "";
  for (let i = 0; i < Math.max(1, n); i += 1) s += B62[crypto.randomBytes(1)[0] % B62.length];
  return s;
}
/**
 * 三类用户文字的**唯一出口**：按填写顺序逐条输出原文，一条一行。
 * 允许的非破坏性处理只有两种 —— 行首 `# ` 干扰前缀（config 注释风格，固件跳过）、
 * 以及整行之间插入的随机十六进制噪声行（噪声是**额外的行**，不会挤掉或打乱用户那几行）。
 */
function orderedTextBlock(entries, { prefix = "# " } = {}) {
  return (entries || []).map((line) => `${prefix}${line}`).join("\n");
}

const decLatin1 = (buf) => Buffer.from(buf).toString("latin1");
const encLatin1 = (str) => Buffer.from(str, "latin1");

const dirOf = (p) => {
  const i = String(p).lastIndexOf("/");
  return i < 0 ? "" : p.slice(0, i);
};
const baseOf = (p) => String(p).slice(String(p).lastIndexOf("/") + 1);
const extOf = (p) => {
  const m = String(p).match(/(\.[A-Za-z0-9]{1,8})$/);
  return m ? m[1] : "";
};

/**
 * FX-180：一份 config 自己的路径分隔符习惯（'\' 还是 '/'）。
 *
 * 为什么需要它（真实事故，2026-09-26「强风吹拂 390」）：
 *   官方 AODconfig.txt 全文用 '\'（`studio\aod_00_1gj9mj\00.png`、`icon\step.png`），
 *   但 `[background_icon]=AODbg.png` 这类**单段值**本身不含任何分隔符。
 *   旧逻辑"值里没有 '\' 就写 '/'"，于是把它改写成 `qT7QsVeiZH7/TxKguTmy3r.png`
 *   —— 固件按 '\' 解析，'/' 路径取不到图：息屏背景 + 息屏中心盘整块消失。
 *   同一份文件里带 '\' 的引用（控件图标、字体目录）改名后全部正常，
 *   主屏引用恰好是 keep 名单里的 background.png（没被改写）所以主屏也正常
 *   —— 变量只有"分隔符"，据此锁定。
 * 规则：单段/无分隔符的值，跟随**整份 config 的主导分隔符**；
 *       整份 config 一个分隔符都没有时，按 COROS 官方书写习惯用 '\'。
 */
function dominantSepOf(text) {
  let bs = 0;
  let fs = 0;
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(CONFIG_LINE_RE);
    if (!m) continue;
    const v = String(m[2]);
    bs += (v.match(/\\/g) || []).length;
    fs += (v.match(/\//g) || []).length;
  }
  return bs >= fs ? "\\" : "/";   // 相等或全零 → '\'（COROS WatchFace Studio 的习惯）
}

/** 一个值"应该"用哪种分隔符写回：先用它自己的，没有就用整份 config 的习惯 */
function sepForValue(value, cfgSep) {
  const v = String(value);
  if (v.includes("\\")) return "\\";
  if (v.includes("/")) return "/";
  return cfgSep;
}

/** 固件/手机端按固定路径读取的结构性文件（可通过 opts.keepNames 覆盖或清空） */
/** FX-133：默认受保护的 config 键（实证来源：用户四次装机 + 定向排查得出的失效集合） */
const DEFAULT_PROTECT_KEYS = [
  "colon_icon", "control_colon_icon",            // 冒号 / 分号
  "negative_sign_icon", "control_negative_sign_icon",  // 负号
  "control_hr_icon", "control_step_icon", "control_kcal_icon",
  "control_sunrise_icon", "control_sunset_icon", // 息屏状态图标
];

/**
 * 保持原名的文件（**永不改名、永不搬家**）。
 *
 * ⚠️ FX-137：`background.png` 必须在这里 —— 真实装机反馈"黑屏，其实是背景图没了，
 * 其他元素（息屏图、息屏图标、冒号分号）全都还在"。之前它不在此表：
 * 安全模式靠 `isReferenced` 顺带保住，**一旦开激进模式就被改名搬走 → 背景消失**。
 * `1.png / 2.png` 同属固定名（息屏/固定槽位），一并保护。
 */
const DEFAULT_KEEP = [
  "info.json", "watchface_customize.png",
  "config.txt", "AODconfig.txt",
  "background.png", "thmb.png", "1.png", "2.png",
];

const MANIFEST_NAME = "x.pf";
const CONFIG_LINE_RE = /^(\s*\[[^\]]+\]\s*=\s*)(.*?)(\s*)$/;

/* ------------------------------------------------------------------ */
/* 条目集合 + 引用解析                                                  */
/* ------------------------------------------------------------------ */
function makeIndex(entries) {
  const names = new Set();
  const dirs = new Set();
  for (const e of entries) {
    const n = String(e.name);
    if (!n || n.endsWith("/")) continue;
    names.add(n);
    let d = dirOf(n);
    while (d) { dirs.add(d); d = dirOf(d); }
  }
  return { names, dirs };
}

/**
 * 把一个 config 里的 [key]=value 取值解析成包内真实路径。
 * @returns {null | {kind:"file"|"dir", path:string, raw:string}}
 */
function resolveRef(index, configDir, raw) {
  if (!raw || raw.includes("{")) return null;           // {x,y,..} 是坐标不是路径
  const norm = String(raw).replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+|\/+$/g, "");
  if (!norm) return null;
  const bases = [];
  if (norm.startsWith("/")) bases.push(norm.slice(1));
  else {
    if (configDir) bases.push(`${configDir}/${norm}`);
    bases.push(norm);
  }
  /* viaRoot：该值是「相对包根」还是「相对 config 所在目录」——
     写回时必须按同样的基准表达，否则固件解析会错位（曾实测踩坑：多出一层前缀）。 */
  for (const b of bases) {
    const isFile = index.names.has(b);
    if (!isFile && !index.dirs.has(b)) continue;
    return {
      kind: isFile ? "file" : "dir",
      path: b,
      raw: String(raw),
      viaRoot: norm.startsWith("/") || b === norm,
    };
  }
  return null;
}

/** 判断一份字节是不是「承载资源引用的配置文本」——不靠文件名，靠内容 */
function looksLikeConfig(index, configDir, data) {
  const buf = Buffer.from(data);
  if (buf.length === 0 || buf.length > 2 * 1024 * 1024) return false;
  const head = buf.subarray(0, 4096);
  if (head.includes(0)) return false;                    // 二进制
  const text = decLatin1(buf);
  let hits = 0;
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(CONFIG_LINE_RE);
    if (!m) continue;
    if (resolveRef(index, configDir, m[2])) hits += 1;
    if (hits >= 1) return true;
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* 主流程                                                              */
/* ------------------------------------------------------------------ */
/**
 * @param {Buffer|Uint8Array} bytes 原始（未混淆）表盘归档
 * @param {object} [opts]
 * @param {number} [opts.decoyCount=180]       诱饵文件数量
 * @param {number} [opts.maxDecoyBytes=48]     单个诱饵最大字节
 * @param {string[]} [opts.keepNames]          保持原名的文件（默认 DEFAULT_KEEP）
 * @param {number} [opts.maxRefDepth=2]        被引用素材允许的目录层数（相对 config 所在目录）
 * @param {number} [opts.maxRefLen=80]         被引用素材路径最大字符数
 */
export function obfuscateArchive(bytes, opts = {}) {
  const {
    textSeed = "",
    decoyCount = 500,
    decoyDepth = 30,
    maxDecoyBytes = 48,
    keepNames = DEFAULT_KEEP,
    maxRefDepth = 2,
    maxRefLen = 80,
    /* ✅ 默认 **true**（真混淆）—— 2026-09-24 实机验证通过（用户："安装使用没任何问题"）。
       完整实验链（同一台手表、同一个表盘）：
         · 什么都不动（safe）           → 正常 ✅
         · 只加包根诱饵（不动素材）     → 正常 ✅
         · 定向保护 9 键 + 其余 179 改名 → 元素全在，**但背景没了**（看着像黑屏）❌
         · 保护名单 + `background.png` 进 KEEP → **179 个素材改名搬移，全部元素正常** ✅
       结论：**改名本身可行**；必须永不改名/搬家的是那些"固定名"（见 DEFAULT_KEEP）——
       其中 `background.png` 曾漏在名单外，是上一版失败的唯一原因。
       ⚠ `protectKeys` 是按**这台设备 + 这个表盘**的实测得出的，换表盘若仍有元素丢失，
         请把**具体元素名**报来，加进注释里标了来源的名单即可（不要退回 safe 模式）。 */
    renameReferenced = true,
    /* 是否造"伪装成真实 group-NN/0X.png"的假分组。
       默认关闭：这类诱饵会落在 watchface_ 分辨率目录的 recovered 下（固件资源树里），
       实测即使只是新增也可能影响其枚举 → AOD / 冒号失效。 */
    mimicGroups = false,
    /* 诱饵是否允许进入 watchface_* 目录。默认 false：一律只落在包根自建垃圾目录。 */
    decoysInResolutionDir = false,
    /* FX-133：**定向保护**。这些 config 键指向的素材，即使在激进模式下也保持原位原值。
       为什么是这几个：用户实测指出冒号/分号与状态图标是最先失效的一组，
       且 `[control_*]` 系列 + `[colon_icon]` 在任何"改名/搬家"方案下都会丢。
       保护清单是**可配置**的（传 protectKeys:[] 即可全部参与混淆）—— 它只是默认值，不是写死的规则。 */
    protectKeys = DEFAULT_PROTECT_KEYS,
    protectRefs = [],
  } = opts;
  /* FX-377：条目序列 + 轮转游标 —— 名字段与诱饵内容**按填写顺序循环取用整条原文**，
     不再从字符池里随机抽字拼串。 */
  const textEntries = buildTextEntries(textSeed);
  const textCursor = { i: 0 };
  const protectKeySet = new Set((protectKeys || []).map((k) => String(k).toLowerCase()));
  const protectRefSet = new Set((protectRefs || []).map((p) => String(p).replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+|\/+$/g, "")));
  const protectedFiles = new Set();
  const protectedRefDirs = new Set();   // 注意：与下方诱饵逻辑用的 protectedDirs 不是同一个

  const raw = Buffer.from(bytes);
  const srcEntries = readZipEntries(raw).filter((e) => e.name && !e.name.endsWith("/"));
  if (!srcEntries.length) throw new Error("OBF_EMPTY: 归档里没有可用文件。");
  if (srcEntries.some((e) => e.name === MANIFEST_NAME)) {
    throw new Error("OBF_ALREADY: 该归档已混淆（含 x.pf），请先复原再混淆。");
  }

  const index = makeIndex(srcEntries);
  const keep = new Set(keepNames.map((n) => String(n).toLowerCase()));

  /* 1. 自动发现配置（含集中式/共用式） */
  const configs = [];
  for (const e of srcEntries) {
    const dir = dirOf(e.name);
    if (looksLikeConfig(index, dir, e.data)) configs.push({ name: e.name, dir, data: e.data });
  }
  if (!configs.length) throw new Error("OBF_NO_CONFIG: 没找到承载资源引用的配置文件。");
  const configNames = new Set(configs.map((c) => c.name));

  /* FX145：先把「受保护路径全集」算出来，与引用出现的文件/顺序无关。
     为什么必须预扫：保护一旦只在「命中保护键的那一行」就地判定，同一文件若还被某个
     非保护键（如 AODconfig 的 [background_icon]）引用，那条非保护引用会把它登记进
     fileMap；之后搬移阶段 protectedFiles 又把它物理留在原位 → config 被改写到一个
     从未落盘的乱码路径（真实断链，测试 obfuscator-v2.test.mjs:65 抓到的就是它）。
     一个文件只要被任意一个保护键指向，就永不改名/搬家、也永不被任何引用改写。 */
  for (const cfg of configs) {
    const text = decLatin1(cfg.data);
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(CONFIG_LINE_RE);
      if (!m) continue;
      const hit = resolveRef(index, cfg.dir, m[2]);
      if (!hit) continue;
      const keyName = (String(m[1]).match(/\[([^\]]+)\]/)?.[1] || "").trim().toLowerCase();
      if (!protectKeySet.has(keyName) && !protectRefSet.has(hit.path)) continue;
      if (hit.kind === "file") protectedFiles.add(hit.path); else protectedRefDirs.add(hit.path);
    }
  }

  /* 2. 收集全部引用（同一文件被多键引用 → 同一条映射） */
  const fileMap = new Map();   // 原路径 -> 新路径
  const dirMap = new Map();    // 原目录 -> 新目录
  const usedNew = new Set();
  const allocNew = (prefixFn) => {
    for (let i = 0; i < 200; i += 1) {
      const p = prefixFn();
      if (!usedNew.has(p)) { usedNew.add(p); return p; }
    }
    throw new Error("OBF_ALLOC: 无法分配唯一路径。");
  };

  /* 被引用的资源全集：无论哪种模式，这些都不允许被破坏。
     安全模式（renameReferenced=false，默认）连名字和位置都不动 ——
     于是"混淆后渲染异常"在数学上不可能发生：config 与被引用的素材都与原包逐字节相同。 */
  const refFiles = new Set();
  const refDirs = new Set();
  const refStats = { total: 0, byKind: { file: 0, dir: 0 } };
  for (const cfg of configs) {
    const text = decLatin1(cfg.data);
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(CONFIG_LINE_RE);
      if (!m) continue;
      const hit = resolveRef(index, cfg.dir, m[2]);
      if (!hit) continue;
      refStats.total += 1;
      refStats.byKind[hit.kind] += 1;
      /* FX-133：受保护的键/路径 → 不进映射表、不改写（脚本里 `!next` 分支会原样保留该行） */
      /* ⚠ CONFIG_LINE_RE 的 group1 是 `[key]=` 整个前缀，**不是键名**，必须再抠一次方括号；
         直接拿 m[1] 比会永远不匹配（已踩：保护名单静默失效）。
         命中保护的条件 = 本键是保护键 / 路径被 protectRefs 点名 / 路径已被预扫阶段标记为受保护。
         第三种覆盖「非保护键指向了一个被保护键引用过的文件」——那种引用同样不许登记进映射。 */
      const keyName = (String(m[1]).match(/\[([^\]]+)\]/)?.[1] || "").trim().toLowerCase();
      const hitProtected = protectKeySet.has(keyName)
        || protectRefSet.has(hit.path)
        || (hit.kind === "file" && protectedFiles.has(hit.path))
        || (hit.kind === "dir" && protectedRefDirs.has(hit.path));
      if (hitProtected) {
        refStats.protected = (refStats.protected || 0) + 1;
        if (hit.kind === "file") protectedFiles.add(hit.path); else protectedRefDirs.add(hit.path);
        continue;
      }
      if (hit.kind === "file") {
        refFiles.add(hit.path);
        if (!renameReferenced) continue;                            // 安全模式：只登记
        if (fileMap.has(hit.path)) continue;
        if (keep.has(baseOf(hit.path).toLowerCase())) continue;     // 结构性固定名，不搬
        const ext = extOf(hit.path);
        const target = allocNew(() => `${cfg.dir}/${gibRange(8, 12)}/${gibRange(10, 14)}${ext}`);
        fileMap.set(hit.path, target);
      } else {
        refDirs.add(hit.path);
        if (!renameReferenced) continue;                            // 安全模式：只登记
        if (dirMap.has(hit.path)) continue;
        const target = allocNew(() => `${cfg.dir}/${gibRange(8, 12)}`);
        dirMap.set(hit.path, target);
      }
    }
  }
  const isReferenced = (name) => {
    if (refFiles.has(name)) return true;
    for (const d of refDirs) if (name.startsWith(`${d}/`)) return true;
    return false;
  };

  /* 3. 搬移：被引用的文件 / 被引用的目录（目录内文件名必须原样保留，
        固件按 00.png、01.png… 逐帧加载）/ 其余进垃圾区 */
  const out = new Map();
  const manifestEntries = [];
  /* 垃圾区必须落在**包根**，绝不能放在 watchface_* 分辨率目录内 ——
     否则即使只是"改名后的残留"，也等于往固件枚举的那棵树里塞了新条目（真实事故根因）。 */
  const junkRootOf = () => gibRange(10, 14);
  const junkRoots = new Map();

  for (const e of srcEntries) {
    const name = e.name;
    const dir = dirOf(name);
    /* 固定名文件（含位于分辨率目录内的 2.png / 息屏中心圆盘）必须原地保留、不改名 */
    if (keep.has(baseOf(name).toLowerCase())) { out.set(name, e.data); continue; }
    /* 配置文件一律留在原位：固件按固定路径读取（哪怕是自定义命名的 config） */
    if (configNames.has(name)) { out.set(name, e.data); continue; }
    /* 安全模式：被引用的素材原地不动 → 渲染结果与未混淆包逐字节等价 */
    if (!renameReferenced && isReferenced(name)) { out.set(name, e.data); continue; }
    /* FX-133：受保护引用指向的文件（含目录）—— 激进模式下也原地不动 */
    if (protectedFiles.has(name) || [...protectedRefDirs].some((d) => name.startsWith(`${d}/`))) { out.set(name, e.data); continue; }

    /* 3a. 直接文件映射 */
    if (fileMap.has(name)) {
      const t = fileMap.get(name);
      out.set(t, e.data);
      manifestEntries.push({ from: name, to: t, kind: "file" });
      continue;
    }
    /* 3b. 落在被引用目录下 → 随目录整体搬移，内部文件名不变 */
    let owner = null;
    for (const [d, t] of dirMap) {
      if (name.startsWith(`${d}/`) && (!owner || d.length > owner.d.length)) owner = { d, t };
    }
    if (owner) {
      const t = `${owner.t}/${name.slice(owner.d.length + 1)}`;
      out.set(t, e.data);
      continue;
    }
    /* 3c. 未被引用的残留 → 垃圾区（固件不读，可以多深多乱） */
    if (!junkRoots.has(dir)) junkRoots.set(dir, junkRootOf(dir));
    const t = `${junkRoots.get(dir)}/${gibRange(10, 16)}${extOf(name)}`;
    out.set(t, e.data);
    manifestEntries.push({ from: name, to: t, kind: "junk" });
  }

  /* 4. 改写 config：只换值，其余逐字节保留 */
  const configOriginals = {};
  for (const cfg of configs) {
    const text = decLatin1(cfg.data);
    configOriginals[cfg.name] = text;
    if (!renameReferenced) continue;      // 安全模式：config 一字不改（引用原样，绝无错位）
    const eol = cfg.data.includes(0x0d) ? "\r\n" : "\n";
    /* FX-180：单段值（如 AODbg.png）改写后要用这份 config 的主导分隔符，绝不能凭空写 '/' */
    const cfgSep = dominantSepOf(text);
    const lines = text.split(/\r?\n/).map((line) => {
      const m = line.match(CONFIG_LINE_RE);
      if (!m) return line;                       // 注释 / 空行 / 非配置行：原样
      const hit = resolveRef(index, cfg.dir, m[2]);
      if (!hit) return line;
      const next = hit.kind === "file" ? fileMap.get(hit.path) : dirMap.get(hit.path);
      if (!next) return line;                    // 固定名 / 未搬移：保持原值
      /* 必须按原值同样的基准写回（多数是"相对 config 目录"），否则固件解析会多一层前缀 */
      const rel = !hit.viaRoot && next.startsWith(`${cfg.dir}/`) ? next.slice(cfg.dir.length + 1) : next;
      const sep = sepForValue(m[2], cfgSep);
      return m[1] + rel.split("/").join(sep) + m[3];
    });
    out.set(cfg.name, encLatin1(lines.join(eol)));
  }

  /* 5. 诱饵：极小、散布、绝不参与引用 */
  const decoys = [];
  /* 目录型引用（字体/图标目录）内不撒诱饵：固件可能按目录枚举 00.png、01.png… */
  const protectedDirs = [...dirMap.values(), ...refDirs];
  /* 诱饵默认只落在包根自建的垃圾目录下，**绝不进入 watchface_* 分辨率目录**：
     固件会扫描那棵树，往里面加东西（哪怕是不被引用的）都可能改变其枚举结果。 */
  const junkTop = [];
  for (let i = 0; i < 6; i += 1) junkTop.push(gibRange(8, 12) + String(i));
  const seedDirs = [
    ...junkTop,
    ...[...new Set([...out.keys()].map(dirOf))]
      .filter(Boolean)
      .filter((d) => (decoysInResolutionDir || !/^watchface_/i.test(d))
        && !protectedDirs.some((pd) => d === pd || d.startsWith(`${pd}/`))),
  ];
  for (let i = 0; i < decoyCount; i += 1) {
    /* 多数诱饵直接挂在包根，叠 18~decoyDepth 层（默认 30 层）的深乱码目录树；
       少数挂到包根已有的垃圾目录上，让整包「到处都是文件夹」。
       固件只枚举 watchface_*，这些根级深目录它永远不碰 → 越深越乱越安全。 */
    const host = seedDirs.length && (crypto.randomBytes(1)[0] % 100) < 30
      ? seedDirs[crypto.randomBytes(1)[0] % seedDirs.length]
      : "";
    const depth = Math.max(1, decoyDepth - 12 + (crypto.randomBytes(1)[0] % 13)); // 18..decoyDepth 层
    const parts = [];
    for (let d = 0; d < depth; d += 1) parts.push(entrySeg(textEntries, textCursor.i++, 3));
    const ext = DECOY_EXTS[crypto.randomBytes(1)[0] % DECOY_EXTS.length];
    let name = `${host}/${parts.join("/")}/${entrySeg(textEntries, textCursor.i++, 9)}${ext}`;
    /* FX-377：条目是按序取的，重名概率比旧的随机字符高得多 ——
       只在**撞名时**在尾巴上追加噪声（噪声加在用户文字之后，不动它内部的字与顺序）。 */
    for (let tries = 0; out.has(name) && tries < 6; tries += 1) {
      name = `${host}/${parts.join("/")}/${entrySeg(textEntries, textCursor.i - 1, 9)}-${gib(4)}${ext}`;
    }
    if (out.has(name)) continue;
    /* 诱饵本体 = 按填写顺序轮转的整条原文（超长只截尾）；完整原文见下面的说明文件 */
    const content = Buffer.from(entryFrag(textEntries, textCursor.i++, 1 + (crypto.randomBytes(1)[0] % maxDecoyBytes)), "utf8");
    out.set(name, content);
    decoys.push(name);
  }

  /* 5a2. FX-377：**用户文字的完整有序副本**。
     名字段与诱饵内容都会因为长度预算而只放得下一条的前缀，所以这里单独落一个说明文件：
     三类文字（水印文字 / 附加说明，按填写顺序）一条一行、**一字不改**地写全。
     它不参与任何 config 引用（下面会逐条反证），并且登记进 manifest ⇒ 复原时整条清除。 */
  const textReadmeName = `${entrySeg(textEntries, 0, 24) || gib(8)}.txt`;
  if (textEntries.length && !out.has(textReadmeName)) {
    out.set(textReadmeName, Buffer.from(orderedTextBlock(textEntries) + "\n", "utf8"));
    decoys.push(textReadmeName);
  }

  /* 5b. 伪装成真实资源结构的诱饵：在真实分组目录的**同级**造一批 group-NN/0X.png。
        纯新增、零风险（没有任何 config 引用它们），但能让第三方分不清哪个分组是真的 ——
        这是安全模式下混淆强度的主要来源。 */
  const groupParents = mimicGroups ? [...new Set([...refDirs].map(dirOf))].filter(Boolean) : [];
  let fakeGroupBase = 1;
  for (const d of refDirs) {
    const m = String(d).match(/(\d+)\s*$/);
    if (m) fakeGroupBase = Math.max(fakeGroupBase, Number(m[1]) + 1);
  }
  const fakeGroups = [];
  for (const parent of groupParents) {
    for (let g = 0; g < 24; g += 1) {
      const gd = `${parent}/group-${String(fakeGroupBase + g).padStart(2, "0")}`;
      const count = 1 + (crypto.randomBytes(1)[0] % 10);
      for (let i = 0; i < count; i += 1) {
        const name = `${gd}/0${i}.png`;
        if (out.has(name)) continue;
        out.set(name, crypto.randomBytes(crypto.randomBytes(1)[0] % 33));
        decoys.push(name);
      }
      fakeGroups.push(gd);
    }
  }

  /* 6. 清单（集中映射，供复原与校验） */
  const manifest = {
    v: 2,
    algo: "rename-v2",
    createdAt: new Date().toISOString(),
    configs: configOriginals,
    files: manifestEntries,
    dirs: [...dirMap].map(([from, to]) => ({ from, to })),
    decoys,
    junkRoots: [...junkRoots.values()],
  };
  out.set(MANIFEST_NAME, Buffer.from(JSON.stringify(manifest), "utf8"));

  const outBytes = writeZipDeflate([...out].map(([name, data]) => ({ name, data })));
  const report = verifyArchive(outBytes, { maxRefDepth, maxRefLen });
  report.sourceEntries = srcEntries.length;
  report.sourceBytes = raw.length;
  report.entriesRatio = +(report.entries / srcEntries.length).toFixed(2);
  report.sizeRatio = +(outBytes.length / raw.length).toFixed(2);
  report.decoyBytes = decoys.reduce((s, n) => s + (out.get(n)?.length || 0), 0);
  return { bytes: outBytes, manifest, report };
}

/* ------------------------------------------------------------------ */
/* 校验：引用零断链、诱饵零引用、深度/长度不越界                        */
/* ------------------------------------------------------------------ */
export function verifyArchive(bytes, { maxRefDepth = 2, maxRefLen = 80 } = {}) {
  const entries = readZipEntries(Buffer.from(bytes)).filter((e) => e.name && !e.name.endsWith("/"));
  const index = makeIndex(entries);
  const byName = new Map(entries.map((e) => [e.name, e]));
  let manifest = null;
  try { manifest = JSON.parse(byName.get(MANIFEST_NAME)?.data?.toString("utf8") || "null"); } catch { manifest = null; }
  const decoys = new Set(manifest?.decoys || []);

  const refs = [];
  const broken = [];
  let decoyHits = 0;
  for (const e of entries) {
    if (!looksLikeConfig(index, dirOf(e.name), e.data)) continue;
    const cfgDir = dirOf(e.name);
    for (const line of decLatin1(e.data).split(/\r?\n/)) {
      const m = line.match(CONFIG_LINE_RE);
      if (!m) continue;
      const hit = resolveRef(index, cfgDir, m[2]);
      if (!hit) continue;
      refs.push({ cfg: e.name, key: line.match(/\[([^\]]+)\]/)?.[1] || "?", kind: hit.kind, path: hit.path });
      if (decoys.has(hit.path)) decoyHits += 1;
      if (hit.kind === "file" && !byName.has(hit.path)) broken.push(`${e.name}::${hit.path}`);
      if (hit.kind === "dir" && !index.dirs.has(hit.path)) broken.push(`${e.name}::${hit.path}(dir)`);
    }
  }
  /* FX-180：分隔符一致性自检。
     清单里存着**原始 config**，而改写只换值、行数与行序不变 —— 逐行配对即可：
     被改写过的行，其分隔符必须与「原值自己的分隔符 / 整份 config 的主导分隔符」一致。
     旧版就是缺了这道闸，才让 `qT7QsVeiZH7/TxKguTmy3r.png` 这种 '/' 写法直出到手表。 */
  const sepViolations = [];
  for (const [name, origText] of Object.entries(manifest?.configs || {})) {
    const e = byName.get(name);
    if (!e) continue;
    const origLines = String(origText).split(/\r?\n/);
    const outLines = decLatin1(e.data).split(/\r?\n/);
    const cfgSep = dominantSepOf(origText);
    for (let i = 0; i < Math.min(origLines.length, outLines.length); i += 1) {
      const mo = origLines[i].match(CONFIG_LINE_RE);
      const mn = outLines[i].match(CONFIG_LINE_RE);
      if (!mo || !mn) continue;
      const vo = String(mo[2]);
      const vn = String(mn[2]);
      if (vo === vn) continue;                          // 未改写：原样保留，不检查
      const want = sepForValue(vo, cfgSep);
      const got = vn.includes("\\") ? "\\" : (vn.includes("/") ? "/" : "");
      if (got && got !== want) sepViolations.push(`${name}:${i + 1} ${vn} 应写为 '${want}'`);
    }
  }

  /* 越界统计：被引用素材相对 config 目录的层数与总长 */
  let maxDepth = 0, maxLen = 0;
  const over = [];
  for (const r of refs) {
    const relDepth = r.path.split("/").length - 1 - (r.cfg.split("/").length - 1);
    const d = Math.max(0, relDepth);
    maxDepth = Math.max(maxDepth, d);
    maxLen = Math.max(maxLen, r.path.length);
    if (d > maxRefDepth || r.path.length > maxRefLen) over.push(`${r.path} (d=${d},len=${r.path.length})`);
  }
  return {
    ok: broken.length === 0 && decoyHits === 0 && over.length === 0 && sepViolations.length === 0,
    refs: refs.length, broken, decoyHits, over, sepViolations,
    maxRefDepth: maxDepth, maxRefLen: maxLen,
    maxDepth: (() => { let m = 0; for (const e of entries) m = Math.max(m, e.name.split("/").length - 1); return m; })(),
    decoyCount: decoys.size, entries: entries.length,
  };
}

/* ------------------------------------------------------------------ */
/* 复原                                                                */
/* ------------------------------------------------------------------ */
export function restoreArchive(bytes) {
  const entries = readZipEntries(Buffer.from(bytes)).filter((e) => e.name && !e.name.endsWith("/"));
  const byName = new Map(entries.map((e) => [e.name, e]));
  const mfRaw = byName.get(MANIFEST_NAME);
  if (!mfRaw) throw new Error("RESTORE_NO_MANIFEST: 这份归档不是本系统产物（缺 x.pf）。");
  const mf = JSON.parse(mfRaw.data.toString("utf8"));
  if (mf?.algo !== "rename-v2") throw new Error(`RESTORE_UNSUPPORTED: 未知清单算法 ${mf?.algo}。`);

  const out = new Map();
  const decoys = new Set(mf.decoys || []);
  for (const [name, e] of byName) {
    if (name === MANIFEST_NAME || decoys.has(name)) continue;
    out.set(name, Buffer.from(e.data));
  }
  /* 目录映射：搬回原目录，内部文件名保持（固件按 00.png、01.png… 加载） */
  for (const { from, to } of mf.dirs || []) {
    for (const name of [...out.keys()]) {
      if (!name.startsWith(`${to}/`)) continue;
      const data = out.get(name);
      out.delete(name);
      out.set(`${from}/${name.slice(to.length + 1)}`, data);
    }
  }
  /* 文件映射（含未被引用的残留 junk）：搬回原位 */
  for (const { from, to } of mf.files || []) {
    const data = out.get(to);
    if (!data) continue;
    out.delete(to);
    out.set(from, data);
  }
  /* config 原文覆盖（保证与混淆前逐字节一致） */
  for (const [name, text] of Object.entries(mf.configs || {})) out.set(name, encLatin1(text));

  return { bytes: writeZipDeflate([...out].map(([name, data]) => ({ name, data }))), restoredFiles: out.size };
}

export function readManifest(bytes) {
  const entries = readZipEntries(Buffer.from(bytes));
  const hit = entries.find((e) => e.name === MANIFEST_NAME);
  if (!hit) return null;
  try { return JSON.parse(hit.data.toString("utf8")); } catch { return null; }
}

/* 供回归测试：命名/引用发现的内部实现（不是对外 API） */
export const _internal = {
  gib, gibRange, resolveRef, makeIndex, looksLikeConfig, DEFAULT_KEEP, dominantSepOf, sepForValue,
  /* FX-377：用户文字的"有序条目"处理三件套 —— 顺序与内容不许变是硬约束，直接可测 */
  buildTextEntries, entrySeg, entryFrag, orderedTextBlock, NAME_ILLEGAL_RE,
};
