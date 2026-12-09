/* ============================================================
   FX-472：「我的表盘」**表盘尺寸偏差扫描**（只读）
   ------------------------------------------------------------
   站长诉求（原话要点）：找出已保存作品里「`watchface_390x390/` 下出现 391×390 满屏主图」这类问题；
   **只扫描、只展示、只缓存，扫描时不改也不重打包 ZIP**。

   本模块**不新造规则**，它是既有 `ZipInspector.inspectZipEntries()` 之上的一层**归类与缓存**：
     · 主图判定、辅助图排除、精确等值判定 —— 全部沿用 ZipInspector（MAIN_RATIO / AUX_FILE_RE / 精确相等）；
     · 本模块只多做两件事：
        ① **排除两类"按设计就不是满屏图"的输入**：
           · `watchface_800x800/` —— 分享页/定制页的 800 预览目录，不是设备分辨率目录；
           · 路径里的 `recovered/`（如 `watchface_390x390/recovered/group-01/00.png`）——
             这类图是 `src/lib/coros-bin-recover.mjs` **从官方表盘 BIN 还原**出来的位图块，
             该文件 **285 行** `encodeCorosRgbaPng(block.width, block.height, rgba)` 明确
             **按原图原始像素写出**（多帧的是 `group-NN/NN.png` 精灵）。也就是说它们
             **本来就不是满屏图**，296×296 是 COROS 官方存的原图大小，不是"素材尺寸异常"，
             也**无法用既有转换链去修** —— 报出来只会是噪音（站长 2026-10-17 拍板排除）。
           ⚠ 排除范围**只限这两个**，且**只是不把它算进主图口径**；排除掉的数量会如实
             统计进 `summary.skippedRecovered` 并在界面里说明，**不隐藏**。
        ② 把"不合格"再**分两桶**显示：**小幅偏差**（可按既有转换链微调修正）与
           **大幅偏差/无法判定**（需人工检查）。
     ⚠ 分桶**不改变任何判定**：两桶在既有口径下都是"不合格"，`ok` 字段一字不改。
        分桶只决定界面上是"可以试着修正"还是"得人看一眼"。

   ⚠ 两条硬边界（都写在类型与返回值里，调用方绕不过去）：
     · **只读**：本模块只吃 `entries`（`readZipEntries` 的产物），不写文件、不重打包、不生成新 ZIP；
     · **不触网**：归档字节由调用方**只从本机磁盘**取（见 server.mjs 的 local-only 解析），
       本模块里没有任何 fetch / 续链 / 发布 / 转换 / BIN 编译。
   ============================================================ */
import crypto from "node:crypto";
import { inspectZipEntries, dirResolutionOf } from "./ZipInspector.mjs";

/** 规则版本：**规则一变就要 +1** —— 缓存键里带着它，旧结果会自动失效而不是掩盖新问题。
    fx472-1 → fx472-2：排除 `recovered/`（见文件头 ① 的取证）。 */
export const ZIP_SCAN_RULE_VERSION = "fx472-2";

/** 800×800 预览目录：**不是**设备分辨率目录，扫描一律跳过（见文件头说明）。 */
export const PREVIEW_DIR_RE = /^watchface_800x800$/i;

/** `recovered/` —— 从官方表盘 BIN 还原的位图块，**按设计就不是满屏图**（见文件头 ①）。
    ⚠ 它出现在 `watchface_WxH/` **里面**，所以只能按**条目路径**排除，不能按目录排除。 */
export const RECOVERED_DIR_RE = /(?:^|\/)recovered\//i;

/** 「一键修正」产物的文件名标记：`<原名>-fix-390x390-to-390x390.zip`。
    ⚠ 导出到这里的理由：服务端 `resolveLocalArchiveForScan`（**不读文件内容**）要按文件名认出"这是修正产物"
      —— 修正产物**只剩一个分辨率目录**，不排除就会被当成该作品最完整的包，
      把"按作品扫"的结果收窄成只剩那一个目录（看起来像别的分辨率全坏了）。
    ⚠ 常量必须写在模块顶层：`const` 不做函数提升，写在函数后面会 ReferenceError。 */
export const ZIP_FIX_NAME_RE = /-fix-\d+x\d+-\d+x\d+/i;

/** 小幅偏差的像素上限：≤ 这个值算"可按既有转换链微调修正"。
    ⚠ 它**不是**合格线 —— 既有口径是"主图必须精确等于标称"，1px 也是不合格；
       这只是把不合格分成"转换能救"和"要人看"两桶（站长要求分开显示）。 */
export const MINOR_DEV_PX = 8;

/** 一条偏差/疑点。 */
const issue = (kind, o) => ({ kind, ...o });

/**
 * 纯函数：条目 → 每个 `watchface_WxH/` 目录的扫描结论。
 * @param {{name:string,data:Buffer}[]} entries
 * @returns {{ruleVersion:string, directories:Array, summary:object, state:string}}
 */
export function scanZipEntries(entries = []) {
  /* ① 先按本站规则把输入筛一遍（去掉 800 预览目录与 recovered/ 还原位图），再交给既有检测器 */
  let skippedRecovered = 0;
  const kept = [];
  for (const e of entries || []) {
    const info = dirResolutionOf(e?.name);
    if (info && PREVIEW_DIR_RE.test(info.dir)) continue;
    if (RECOVERED_DIR_RE.test(String(e?.name || ""))) { skippedRecovered += 1; continue; }
    kept.push(e);
  }
  const raw = inspectZipEntries(kept);

  const directories = raw.directories.map((d) => {
    const issues = [];
    /* 主图尺寸不等于标称 —— 按偏差大小分两桶（判定本身不变，仍然是不合格） */
    for (const m of d.mismatches || []) {
      const dw = Math.abs((m.width || 0) - d.expected.width);
      const dh = Math.abs((m.height || 0) - d.expected.height);
      const dev = Math.max(dw, dh);
      issues.push(issue(dev <= MINOR_DEV_PX ? "size-minor" : "size-major", {
        path: m.name, actual: { width: m.width, height: m.height }, expected: d.expected,
        deviation: dev, format: m.format || "",
      }));
    }
    /* 解析不出尺寸的图片：**不许当成正常**，单列"需人工检查" */
    for (const p of d.unparsable || []) {
      issues.push(issue("unparsable", { path: p, expected: d.expected }));
    }
    /* 一个目录里连一张主图都没有 ⇒ 无法判定（不是"正常"） */
    if (!d.mainCount) {
      issues.push(issue("no-main-image", { expected: d.expected, imageCount: d.imageCount || 0 }));
    }
    const hasMajor = issues.some((i) => i.kind === "size-major" || i.kind === "unparsable" || i.kind === "no-main-image");
    const hasMinor = issues.some((i) => i.kind === "size-minor");
    const state = hasMajor ? "needs-review" : (hasMinor ? "size-minor" : "ok");
    return {
      dir: d.dir, expected: d.expected,
      imageCount: d.imageCount, mainCount: d.mainCount, decoCount: d.decoCount,
      issues,
      state,
      /* 目录级文案同样由服务端下发（前端一个字都不翻译）。 */
      stateLabel: DIR_STATE_LABEL[state],
      /* ⚠ 两个字段含义不同，界面**必须**用 state，不许用 ok 直接显示"正常"：
         · state —— 本次扫描的四态结论（未检测 / 正常 / 发现尺寸偏差 / 需人工检查）；
         · exactOk —— **既有口径**的原判定（主图是否全部精确等于标称；1px 也 false）。
         分开的理由：目录里一张主图都没有时，既有口径"没有不符项"会给出 true，
         但那**不能**对用户显示"正常" —— 那是"无法判定，需人工检查"。 */
      ok: state === "ok",
      exactOk: (d.mismatches || []).length === 0 && (d.unparsable || []).length === 0,
    };
  });

  const summary = {
    dirCount: directories.length,
    okDirCount: directories.filter((d) => d.ok).length,
    minorCount: directories.reduce((n, d) => n + d.issues.filter((i) => i.kind === "size-minor").length, 0),
    majorCount: directories.reduce((n, d) => n + d.issues.filter((i) => i.kind === "size-major").length, 0),
    unparsableCount: directories.reduce((n, d) => n + d.issues.filter((i) => i.kind === "unparsable").length, 0),
    noMainCount: directories.reduce((n, d) => n + d.issues.filter((i) => i.kind === "no-main-image").length, 0),
    imageCount: directories.reduce((n, d) => n + (d.imageCount || 0), 0),
    /* 被排除的"按设计就不是满屏图"的数量 —— **如实报出来，不隐藏**（站长要能看到我们跳过了什么）。 */
    skippedRecovered,
  };
  return { ruleVersion: ZIP_SCAN_RULE_VERSION, directories, summary, state: stateOfScan({ directories }) };
}

/** 作品级状态：**未检测 / 正常 / 发现尺寸偏差 / 需人工检查**（四态互斥，取最坏）。 */
export function stateOfScan(scan) {
  if (!scan || !Array.isArray(scan.directories) || !scan.directories.length) return "unscanned";
  if (scan.directories.some((d) => d.state === "needs-review")) return "needs-review";
  if (scan.directories.some((d) => d.state === "size-minor")) return "size-mismatch";
  return "ok";
}
export const SCAN_STATE_LABEL = Object.freeze({
  unscanned: "未检测",
  ok: "正常",
  "size-mismatch": "发现尺寸偏差",
  "needs-review": "需人工检查",
});

/** 目录级文案：与作品级同一套说法（`size-minor` 就是作品级的「发现尺寸偏差」）。 */
export const DIR_STATE_LABEL = Object.freeze({
  ok: "正常",
  "size-minor": "发现尺寸偏差",
  "needs-review": "需人工检查",
});

/* ============================================================
   缓存：**按归档内容哈希 + 规则版本**（站长点名）。
   两条纪律：
     · 内容一变（换了母版 / 重新导入 / 转换后）哈希就变 ⇒ 必然重扫，旧结果盖不住新问题；
     · 规则版本一变（本模块改了判定归类）也必然重扫。
   只读缓存，有界；缓存里存的只是结论（小对象），不存 ZIP 字节。
   ============================================================ */
export function contentHashOf(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 32);
}
export function scanCacheKeyOf(bytes, ruleVersion = ZIP_SCAN_RULE_VERSION) {
  return `${contentHashOf(bytes)}|${ruleVersion}`;
}
export function createZipScanCache({ max = 200 } = {}) {
  const map = new Map();
  const stats = { hits: 0, misses: 0, stored: 0, evicted: 0 };
  return {
    get(key) {
      const hit = map.get(key);
      if (hit) { stats.hits += 1; return hit; }
      stats.misses += 1;
      return null;
    },
    set(key, value) {
      if (map.size >= max) { const first = map.keys().next().value; map.delete(first); stats.evicted += 1; }
      map.set(key, value);
      stats.stored += 1;
      return value;
    },
    stats: () => ({ ...stats, size: map.size }),
    clear() { map.clear(); },
  };
}

/**
 * 有上限并发地跑一批扫描（站长要求：**不得**对全部作品无上限 Promise.all）。
 * 失败**逐个隔离**：一个作品扫不了不影响其它作品。
 * @param {string[]} keys
 * @param {(key:string)=>Promise<any>} worker
 * @param {{limit?:number}} [opts]
 */
export async function scanWithLimit(keys = [], worker, { limit = 2 } = {}) {
  const list = [...new Set((keys || []).map(String).filter(Boolean))];
  const cap = Math.max(1, Math.min(4, Number(limit) || 2));
  const out = [];
  let cursor = 0;
  const runner = async () => {
    while (cursor < list.length) {
      const key = list[cursor]; cursor += 1;
      try { out.push({ key, ...(await worker(key)) }); }
      catch (e) { out.push({ key, ok: false, state: "unscanned", reason: String(e?.code || e?.message || e).slice(0, 160) }); }
    }
  };
  await Promise.all(new Array(Math.min(cap, list.length)).fill(0).map(runner));
  return out;
}
