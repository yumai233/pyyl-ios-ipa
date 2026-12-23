/**
 * 设备包收口（真实样本取证，不是猜测）。
 *
 * 取证来源：data-web/archives/可安装.zip 与 真正的不可安装包.zip（同流程 240×240 对照组）。
 * 两个包的 info.json 字段键、240 config.txt 键集合（99 项）完全一致，坐标值仅有 ±1 取整差异；
 * 差异只有 4 个条目，且全部只存在于不可安装包：
 *   recovery/layout.json、recovery/source.bin、
 *   watchface_240x240/AODconfig.txt、watchface_240x240/2.png
 * 可安装包保留 watchface_800x800/AODconfig.txt —— 说明该对照组里 AOD 配置只留在 800 预览目录。
 *
 * ⚠ FX-121 契约变更（用户明确要求）：
 *   旧版据此**默认静默删除**主分辨率目录的 AODconfig.txt 及其专用资源。
 *   真实事故：390×390 表盘经本工具上传后，`watchface_390x390/AODconfig.txt` 与
 *   `watchface_390x390/2.png`（`[time_center_polygon_icon1/2]=2.png`）被删掉，
 *   息屏/锁屏显示元素全部消失，且**不可逆**。
 *   "对照组缺少"只说明**该对照组**不带 AOD，不等于"带 AOD 必然装不上"；
 *   用一条个案取证去静默销毁用户素材，代价远高于偶发安装失败。
 *
 *   新契约：**默认一个字节都不删**（preserve）。删除只在调用方显式传 strip 策略时发生，
 *   而调用方只有在用户在界面上确认过之后才会这么做。
 *   本模块同时提供只读盘点 `inspectRemovableEntries`，供界面"先告知、再让用户选"。
 */
import { readZipEntries, writeZipDeflate } from "../backup/ZipReader.mjs";
import { checkArchiveResolutions } from "../coros/CorosDeviceRegistry.mjs";

const PREVIEW_DIR = "watchface_800x800";
/** 预览目录名（分享页/定制页大图载体，不是设备分辨率）。 */
export const WATCHFACE_PREVIEW_DIR = PREVIEW_DIR;

/**
 * FX-151：从条目名列表里认出**设备分辨率**（如 "240x240"）。
 * · 一律排除 watchface_800x800 —— 它是预览载体，不能当成设备分辨率去匹配发布代表码；
 * · 多个设备目录时取最大边（与预览器/编辑器的口径一致）。
 * @param {string[]} entryNames
 * @returns {string|null}
 */
export function deviceResolutionOfEntries(entryNames = []) {
  const set = new Set();
  for (const n of entryNames || []) {
    const m = String(n).match(/^(watchface_(\d{3,4}x\d{3,4}))\//i);
    if (!m || m[1] === PREVIEW_DIR) continue;
    set.add(m[2].toLowerCase());
  }
  if (!set.size) return null;
  return [...set].sort((a, b) => Number(b.split("x")[0]) - Number(a.split("x")[0]))[0];
}

/** 收口策略：preserve = 原样保留（默认）；strip = 移除（必须经用户确认）。 */
export const SANITIZE_POLICY = { PRESERVE: "preserve", STRIP: "strip" };

function referencesOf(text) {
  const refs = new Set();
  for (const match of String(text ?? "").matchAll(/=([^\r\n;]+)/g)) {
    const ref = String(match[1]).trim().replace(/^\\+/, "");
    if (ref && !/[\\/]/.test(ref) && /\.(png|jpe?g)$/i.test(ref)) refs.add(ref);
  }
  return refs;
}

/** 取条目所属的主分辨率目录（非 800 预览），否则 null。 */
function mainResDir(name) {
  const m = String(name).match(/^(watchface_\d+x\d+)\/([^/]+)$/i);
  if (!m || m[1] === PREVIEW_DIR) return null;
  return { dir: m[1], file: m[2] };
}

/**
 * FX-121：只读盘点 —— 列出「按历史规则会被移除」的条目，**一个都不删**。
 *
 * 三类：
 *   aod      主分辨率目录的息屏配置 AODconfig.txt + 仅被它引用的根级素材（息屏专用）
 *   orphan   主分辨率目录根级、既不被 config.txt 也不被 AODconfig.txt 引用的图片
 *   recovery 官方可安装包里不存在的调试目录
 *
 * @param {Buffer|Uint8Array} bytes
 * @returns {{aod: object[], orphan: object[], recovery: object[], removable: string[]}}
 */
export function inspectRemovableEntries(bytes) {
  const entries = readZipEntries(bytes);
  const byName = new Map(entries.map((e) => [e.name, e]));
  const aod = [];
  const orphan = [];
  const recovery = [];

  for (const e of entries) if (/^recovery(?:\/|$)/i.test(e.name)) recovery.push({ name: e.name, kind: "recovery", reason: "官方可安装包不存在的调试目录" });

  // 主分辨率目录的息屏配置与其专用素材
  for (const e of entries) {
    const at = mainResDir(e.name);
    if (!at || !/^AODconfig\.txt$/i.test(at.file)) continue;
    const aodRefs = referencesOf(Buffer.from(e.data).toString("latin1"));
    const mainCfg = byName.get(`${at.dir}/config.txt`);
    const mainRefs = referencesOf(mainCfg ? Buffer.from(mainCfg.data).toString("latin1") : "");
    const assets = [];
    for (const ref of aodRefs) {
      // 只算 AOD 专用：主 config.txt 也引用的属于共享资源，永远不碰。
      if (!mainRefs.has(ref) && byName.has(`${at.dir}/${ref}`)) assets.push(`${at.dir}/${ref}`);
    }
    aod.push({ name: e.name, kind: "aod", dir: at.dir, assets, lines: Buffer.from(e.data).toString("latin1").split(/\r?\n/).length, reason: "息屏（AOD）显示配置及其专用素材" });
  }

  const aodOwned = new Set();
  for (const item of aod) { aodOwned.add(item.name); item.assets.forEach((a) => aodOwned.add(a)); }

  // 主分辨率根级「没有任何 config 提到」的图片
  for (const e of entries) {
    const at = mainResDir(e.name);
    if (!at || !/\.(png|jpe?g)$/i.test(at.file)) continue;
    if (aodOwned.has(e.name)) continue; // 已归到息屏专用，不重复报
    const cfg = byName.get(`${at.dir}/config.txt`);
    if (!cfg) continue; // 没有 config.txt 就无法判定，保守保留
    const text = Buffer.from(cfg.data).toString("latin1");
    if (!text.includes(at.file) && !text.includes(at.file.replace(/\//g, "\\"))) {
      orphan.push({ name: e.name, kind: "orphan", dir: at.dir, reason: "未被 config.txt 引用的根级图片" });
    }
  }

  const all = [...aod, ...aod.flatMap((i) => i.assets.map((name) => ({ name, kind: "aod-asset", dir: i.dir, reason: "仅息屏配置引用的素材" }))), ...orphan, ...recovery];
  const seen = new Set();
  const removable = [];
  for (const item of all) if (!seen.has(item.name)) { seen.add(item.name); removable.push(item); }
  return { aod, orphan, recovery, removable };
}

/**
 * 设备包收口（默认**不删**）。
 *
 * @param {Buffer|Uint8Array} bytes
 * @param {{aodPolicy?: string, orphanPolicy?: string, recoveryPolicy?: string}} [opts]
 *        每项 SANITIZE_POLICY.PRESERVE（默认）| SANITIZE_POLICY.STRIP。
 *        recovery 目录与息屏无关，但同样默认保留 —— 「未经用户确认不删除」是全局约束。
 * @returns {{bytes: Buffer, removed: string[], preserved: object[]}} 收口后的字节 / 实际删除 / 按策略保留下来的
 */
export function sanitizeDeviceArchive(bytes, opts = {}) {
  const { aodPolicy = SANITIZE_POLICY.PRESERVE, orphanPolicy = SANITIZE_POLICY.PRESERVE, recoveryPolicy = SANITIZE_POLICY.PRESERVE } = opts;
  const entries = readZipEntries(bytes);
  const report = inspectRemovableEntries(bytes);
  const aodNames = new Set();
  for (const item of report.aod) { aodNames.add(item.name); item.assets.forEach((a) => aodNames.add(a)); }
  const orphanNames = new Set(report.orphan.map((o) => o.name));
  const recoveryNames = new Set(report.recovery.map((r) => r.name));

  const remove = new Set();
  const preserved = [];
  const apply = (names, policy, kind) => {
    for (const name of names) {
      if (policy === SANITIZE_POLICY.STRIP) remove.add(name);
      else preserved.push({ name, kind });
    }
  };
  apply(recoveryNames, recoveryPolicy, "recovery");
  apply(aodNames, aodPolicy, "aod");
  apply(orphanNames, orphanPolicy, "orphan");

  if (!remove.size) return { bytes: Buffer.from(bytes), removed: [], preserved };
  const kept = entries.filter((e) => !remove.has(e.name)).map((e) => ({ name: e.name, data: Buffer.from(e.data) }));
  return { bytes: writeZipDeflate(kept), removed: [...remove].sort(), preserved };
}

/**
 * 给界面用的息屏元素说明（要求 3：必须变更时先明确告知 + 给出保留原样的备选方案）。
 *
 * @param {Buffer|Uint8Array} bytes
 * @returns {{hasAod: boolean, kept: boolean, summary: string, detail: string, options: object[]}}
 */
export function describeAodPreservation(bytes) {
  const { aod, orphan } = inspectRemovableEntries(bytes);
  if (!aod.length) return { hasAod: false, kept: true, summary: "", detail: "", options: [] };
  const dirs = aod.map((i) => `${i.dir}（AODconfig.txt ${i.lines} 行${i.assets.length ? ` + ${i.assets.length} 个息屏专用素材：${i.assets.map((a) => a.split("/").pop()).join("、")}` : ""}）`);
  return {
    hasAod: true,
    kept: true,
    summary: `已完整保留息屏显示：${dirs.join("；")}`,
    detail: [
      "本工具默认不再对归档做任何删除 —— 息屏配置（AODconfig.txt）与其专用素材已原样保留在你的表盘里。",
      "历史取证（240×240 对照组）曾发现：极少数老机型在**主分辨率目录**携带息屏配置时可能安装失败或显示异常。",
      "这是「可能」而非「必然」，因此现在默认保留；如你确实遇到安装失败，可在确认后选择移除。",
      orphan.length ? `另有 ${orphan.length} 个根级图片未被 config.txt 引用（${orphan.map((o) => o.name.split("/").pop()).join("、")}），同样按保留处理。` : "",
    ].filter(Boolean).join("\n"),
    options: [
      { id: "preserve", label: "保留原样（当前默认，推荐）", desc: "息屏元素一个不动，如安装失败再来处理。" },
      { id: "strip", label: "移除息屏元素", desc: "删除主分辨率目录的 AODconfig.txt 与仅它引用的素材 —— 不可恢复，仅在确认安装失败时使用。" },
    ],
  };
}

/**
 * FX-106b：发布前**安装性审计**（只读，不改包）。
 *
 * 目的：用户反馈「发布成功、也能装，但回到表盘主界面显示不支持/异常」。
 * 这类故障的共同特征是包**结构不自洽**（不是 COROS 接口的问题）：
 *   A. 包内没有目标机型所需的分辨率目录 → 手表直接判「不支持该设备」；
 *   B. 目标分辨率目录缺 config.txt（或为空）→ 装得上但渲染不出来；
 *   C. config.txt 引用了包里**不存在**的资源 → 装得上但元素缺失/显示异常；
 * A/B/C 任一命中都在发布前阻断，绝不能发出一个「能发布但不能正常用」的链接。
 *
 * D（根级孤儿图片）**只告警不阻断**：真实归档实测（tools/audit-installability.mjs，
 * 25 个归档 24 个目录）孤儿判定有 32 处命中，其中绝大多数是正常存在的
 * `watchface_customize.png`（预览图，规范 3.1 要求必须有）—— 阻断会大面积误杀。
 * FX-121：孤儿里若含息屏专用素材，告警会明确标注其来源，不再当作"待清理垃圾"。
 *
 * @returns {{ok:boolean, required:string|null, present:string[], problems:string[],
 *            warnings:string[], missingAssets:string[], orphanAssets:string[], aod: object[]}}
 */
export function auditDeviceArchive(bytes, firmwareType, options = {}) {
  const entries = readZipEntries(bytes);
  const byName = new Map(entries.map((e) => [e.name, e]));
  const present = [...new Set(entries.map((e) => String(e.name.match(/^(watchface_\d+x\d+)\//)?.[1] || "")).filter(Boolean))].sort();
  const compat = checkArchiveResolutions(firmwareType, present);
  const problems = [];
  const warnings = [];
  const missingAssets = [];
  const orphanAssets = [];
  const aod = inspectRemovableEntries(bytes).aod;

  // A. 分辨率目录
  if (compat?.ok === false) {
    problems.push(`缺少目标机型所需的分辨率目录：需要 watchface_${compat.required}，包内只有 ${present.join(", ") || "（无）"}`);
  }

  const targetDir = compat?.required ? `watchface_${compat.required}` : null;
  if (targetDir) {
    // B. config.txt
    const cfg = byName.get(`${targetDir}/config.txt`);
    if (!cfg) problems.push(`${targetDir}/ 缺少 config.txt（手表无法渲染表盘）`);
    const cfgText = cfg ? Buffer.from(cfg.data).toString("latin1") : "";
    if (cfg && cfgText.trim().length === 0 && options.allowEmptyConfig !== true) problems.push(`${targetDir}/config.txt 内容为空`);

    // C. 引用资源必须存在于目标分辨率目录内。只比较 basename 会把其他分辨率或
    // 子目录里的同名文件误认作当前目录资源，导致不完整包通过发布审计。
    const refs = referencesOf(cfgText);
    const targetEntryNames = new Set(entries
      .map((e) => String(e.name))
      .filter((name) => name.startsWith(`${targetDir}/`))
      .map((name) => name.slice(targetDir.length + 1).replace(/\\/g, "/")));
    for (const ref of refs) {
      const normalized = ref.replace(/\\/g, "/").replace(/^\.\//, "");
      if (!targetEntryNames.has(normalized)) missingAssets.push(ref);
    }
    if (missingAssets.length) {
      problems.push(`${targetDir}/config.txt 引用了包里不存在的资源：${missingAssets.sort().join("、")}`);
    }

    // D. 根级孤儿图片 —— 只告警不阻断（实测误伤率高，见函数注释）
    const aodAssets = new Set(aod.flatMap((i) => i.assets));
    for (const e of entries) {
      const m = e.name.match(/^(watchface_\d+x\d+)\/([^/]+)$/i);
      if (!m || m[1] !== targetDir) continue;
      const file = m[2];
      if (!/\.(png|jpe?g)$/i.test(file)) continue;
      if (/^watchface_customize\.png$/i.test(file)) continue; // 预览图，规范 3.1 要求存在
      if (aodAssets.has(e.name)) continue; // FX-121：息屏专用素材是正常元素，不算孤儿垃圾
      if (!refs.has(file)) orphanAssets.push(file);
    }
    if (orphanAssets.length) {
      warnings.push(`${targetDir}/ 根级存在未被 config.txt 引用的图片：${orphanAssets.sort().join("、")}`);
    }
  }

  return { ok: problems.length === 0, required: compat?.required ?? null, present, problems, warnings, missingAssets, orphanAssets, aod };
}

