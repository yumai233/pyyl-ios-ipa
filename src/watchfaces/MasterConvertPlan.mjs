/**
 * FX-477：全机型转换前的「母版体检 + 转换计划」（纯函数，可单测）。
 *
 * ## 工单（2026-10-17）要求的链路
 *   拖入 ZIP → 母版检测 → （有偏差时必须明确勾选修正）→ 全机型转换 → 自动归入同一个作品文件夹。
 *   重点是：**母版本身可能已有图像尺寸偏差** —— 必须在转换前发现，且绝不先用问题母版转换
 *   各机型；勾选修正后，所有机型转换必须以**修正后的母版**为唯一输入。
 *
 * ## 不新造规则的纪律（本模块最重要的一段）
 *   · 主图判定 / 辅助图排除 / 800 预览目录排除 / recovered/ 还原位图排除 —— 全部来自
 *     `ZipScanService.scanZipEntries`（fx472 口径，fx59 判定）；
 *   · 「可以安全微调」的界限 **不是这里拍的新数字**，而是 `WatchfaceConvert.planImage`
 *     自己的修正容差 `nearScreenTolerance(target)` —— 修正是靠既有转换链
 *     （`TargetZipBuilder.buildTargetZip` 源=目标）做的，判什么"它修得动"就必须同它一致：
 *     容差内（如 391×390 对 390×390）= 修正版母版能钉成精确分辨率 = 可勾选修正；
 *     超容差的满屏疑点（如 300×390、800×800）= 需人工处理，**绝不能悄悄拉伸**。
 *   · 目标机型集合 = `ResolutionGroups` 注册表里**已设定发布代表码**的分辨率
 *     （沿用「绝不自动推断」铁律；未设定代表码的分辨率如实列为跳过）。
 *
 * ## 三条硬边界（与 fx472 同款，调用方绕不过去）
 *   · **只读**：只吃 entries（readZipEntries 产物），不写文件、不重打包；
 *   · **不触网**：没有任何 fetch / 发布 / 续链 / BIN 编译；
 *   · **不替管理员勾选**：这里最多给出 `state: "improvable"`（必须勾选修正），
 *     勾不勾永远由管理员本人决定（未勾选 ⇒ 调用方不得进入转换）。
 */
import { nearScreenTolerance } from "./WatchfaceConvert.mjs";
import { scanZipEntries } from "./ZipScanService.mjs";
import { resolutionGroupsFrom } from "../coros/ResolutionGroups.mjs";

/** 母版目录结论的三态（互斥，取最坏）：
 *  ok = 无偏差可直接转换；improvable = 有容差内小偏差，**必须勾选修正**才能转换；
 *  blocked = 超容差/无法解析/无主图/目录冲突 —— 阻止自动转换，列待人工处理项。 */
export const MASTER_STATES = Object.freeze({ ok: "ok", improvable: "improvable", blocked: "blocked" });

/**
 * 单个 `watchface_WxH/` 目录的分类（纯函数）。
 * scanZipEntries 的 issues（kind: size-minor / size-major / unparsable / no-main-image）
 * 在这里按 planImage 的容差再分两桶 —— **分桶不改变"合格与否"**（既有口径 1px 也不算合格），
 * 只决定"这次能不能自动修"。
 *
 * @param {{dir:string, expected:{width:number,height:number}, issues:Array}} dir
 * @returns {{state:"ok"|"improvable"|"blocked", deviations:Array, manual:Array, expected}}
 */
export function classifyScanDirectory(dir) {
  const expected = dir?.expected || null;
  const side = Number(expected?.width) || 0;
  const tol = side > 0 ? nearScreenTolerance(side) : 0;
  const deviations = [];
  const manual = [];
  for (const issue of dir?.issues || []) {
    if (issue.kind === "size-minor" || issue.kind === "size-major") {
      const dev = Number(issue.deviation ?? Infinity);
      /* 修正后尺寸 = 目录标称尺寸（修正版母版把满屏图钉成精确 W×H）。 */
      const base = {
        kind: issue.kind,
        path: issue.path,
        actual: issue.actual,
        expected,
        fixSize: { width: expected.width, height: expected.height },
        deviation: dev,
        tolerance: tol,
      };
      if (side > 0 && dev <= tol) deviations.push(base);
      else manual.push({ ...base, kind: "size-over-tolerance" });
    } else {
      /* unparsable / no-main-image：不是尺寸数字问题，直接进人工桶。
         ⚠ 绝不猜 —— 图片读不出尺寸或一张主图都没有时，"修"没有定义。 */
      manual.push({
        kind: issue.kind,
        path: issue.path || dir?.dir,
        expected,
        fixSize: expected ? { width: expected.width, height: expected.height } : null,
      });
    }
  }
  const state = manual.length ? "blocked" : deviations.length ? "improvable" : "ok";
  return { state, deviations, manual, expected };
}

/**
 * 全量计划：entries → 母版目录选定 + 分类 + 目标机型清单。
 *
 * @param {object} args
 * @param {{name:string,data:Buffer}[]} args.entries        readZipEntries 产物（已含数据）
 * @param {string|null} [args.masterResolution=null]        显式指定的母版分辨率（"390x390"）；
 *                                     空则要求包内**恰好一个**（非 800 预览的）设备目录，否则 blocked。
 * @returns {{
 *   state:"ok"|"improvable"|"blocked",
 *   masterDir:string|null, expected:{width,height}|null,
 *   deviations:Array, manual:Array, notices:Array,
 *   blockers:{code:string,message:string}[],
 *   targets:{resolution:string, canonical:string}[],
 *   skipped:{resolution:string, reason:string}[],
 *   directories:Array, summary:object, ruleVersion:string,
 * }}
 */
export function planMasterConversion({ entries = [], masterResolution = null, groupOf = null } = {}) {
  const scan = scanZipEntries(entries);
  const dirs = scan.directories || [];
  const want = String(masterResolution || "").toLowerCase();

  const blockers = [];
  let masterDir = null;
  if (want) {
    const hit = dirs.find((d) => d.dir === `watchface_${want}`);
    if (!hit) {
      const have = dirs.map((d) => d.dir).join("、") || "（无）";
      blockers.push({ code: "MASTER_DIR_MISSING", message: `指定的母版目录 watchface_${want} 不存在（实际有：${have}）。` });
    } else masterDir = hit;
  } else if (dirs.length === 1) {
    masterDir = dirs[0];
  } else if (dirs.length === 0) {
    blockers.push({ code: "MASTER_DIR_MISSING", message: "归档里没有任何可作转换源的设备分辨率目录（watchface_800x800 是分享页预览目录，不作源）。" });
  } else {
    blockers.push({
      code: "MASTER_RESOLUTION_AMBIGUOUS",
      message: `归档里有 ${dirs.length} 个设备分辨率目录（${dirs.map((d) => d.dir).join("、")}），请先选择目标固件（或直接指定母版分辨率）再转换。`,
    });
  }

  const deviations = [];
  const manual = [];
  const notices = [];
  let classified = null;
  for (const d of dirs) {
    if (d === masterDir) { classified = classifyScanDirectory(d); continue; }
    /* 非母版目录的疑点：不参与本次转换（目标产物只带目标目录 + 800 预览 + 根文件），
       但如实列出 —— 绝不因为"不影响产物"就假装没看见。 */
    if ((d.state || "ok") !== "ok" && d != null) {
      notices.push({
        dir: d.dir,
        state: d.state,
        stateLabel: d.stateLabel,
        issueCount: (d.issues || []).length,
        issues: (d.issues || []).slice(0, 8),
      });
    }
  }
  if (classified) { deviations.push(...classified.deviations); manual.push(...classified.manual); }

  const state = blockers.length || manual.length ? MASTER_STATES.blocked : deviations.length ? MASTER_STATES.improvable : MASTER_STATES.ok;

  /* 目标机型：注册表里已设定发布代表码的分辨率，排除母版自身。 */
  const targets = [];
  const skipped = [];
  for (const g of resolutionGroupsFrom()) {
    if (g.resolution === want) continue;
    if (!g.canonical) { skipped.push({ resolution: g.resolution, reason: "该分辨率未设定发布代表码（沿用「绝不自动推断」铁律），已跳过" }); continue; }
    targets.push({ resolution: g.resolution, canonical: g.canonical });
  }

  return {
    state,
    masterDir: masterDir?.dir || null,
    expected: classified?.expected || masterDir?.expected || null,
    /* FX-486：**源分辨率兼容组**与候选清单 —— 让"自动选中"有据可查、有歧义时能选。
       groupOf 由调用方注入（ResolutionGroups.resolutionGroupsFrom），本模块不硬编码映射。 */
    sourceGroup: masterDir ? groupInfoOf(String(masterDir.dir).replace(/^watchface_/i, ""), groupOf) : null,
    candidates: dirs.map((d) => ({
      dir: d.dir,
      resolution: String(d.dir).replace(/^watchface_/i, ""),
      state: d.state || "ok",
      group: groupInfoOf(String(d.dir).replace(/^watchface_/i, ""), groupOf),
    })),
    deviations,
    manual,
    notices,
    blockers,
    targets,
    skipped,
    /* 原样透传扫描-result 供界面显示（含 stateLabel 文案 —— 文案只由服务端/模块下发）。 */
    directories: dirs,
    summary: scan.summary,
    ruleVersion: scan.ruleVersion,
  };
}

/** 把一个分辨率映射到注册表里的组（机型码 / 兼容机型 / 发布代表码）。查不到如实返回 null。 */
function groupInfoOf(resolution, groupOf) {
  if (typeof groupOf !== "function") return null;
  const g = groupOf(String(resolution || "").toLowerCase());
  if (!g) return null;
  return {
    resolution: String(g.resolution || resolution),
    codes: Array.isArray(g.codes) ? g.codes : [],
    devices: Array.isArray(g.devices) ? g.devices : [],
    canonical: g.canonical || null,
  };
}

/* ============================================================
   P54：转换前后「保留 / 重建」说明（纯函数）
   ------------------------------------------------------------
   依据 TargetZipBuilder.buildTargetZip 的真实行为（不是另拍口径）：
     · **保留**：root 文件（info.json / watchface_customize.png 等）、800 预览目录、
       母版目标目录里的 config.txt **键值原样**（只按目标分辨率重写坐标类值，规则在 builder）；
     · **重建**：目标分辨率目录里的图片（按比例重采样 + 硬上限）、缺的目标目录；
     · **不带**：母版里其它机型目录（目标产物只带目标目录 + 800 预览 + root）。
   源项目不动：buildTargetZip 只读入参 zipBytes，不写回。
   ============================================================ */
export function describeConversion({ source = "", target = "", imageCount = 0, configCount = 0, warnings = [] } = {}) {
  const src = String(source || "?");
  const dst = String(target || "?");
  const preserved = [
    "root 文件（info.json / watchface_customize.png 等）原样",
    `${dst} 目录的 config.txt 键值（坐标类值按目标分辨率重写，键名不变）`,
    "800×800 预览目录原样",
  ];
  const rebuilt = [
    `${dst} 目录的图片（共 ${Number(imageCount) || 0} 张，按 ${src}→${dst} 比例重采样）`,
    configCount ? `config.txt 里 ${Number(configCount) || 0} 处几何/字号（按比例换算）` : "config.txt 的几何/字号（按比例换算）",
  ];
  const dropped = [`母版里除 ${src} 外的其它机型目录（目标产物只带 ${dst} + 800 预览 + root）`];
  const text = [
    `从 ${src} 转到 ${dst}：`,
    `· 保留：${preserved.join("；")}`,
    `· 重建：${rebuilt.join("；")}`,
    `· 不带：${dropped.join("；")}`,
    ...(Array.isArray(warnings) && warnings.length ? [`· 提醒：${warnings.slice(0, 4).join("；")}`] : []),
    "· 源项目不动：转换只读母版字节，产物是新文件。",
  ].join("\n");
  return { source: src, target: dst, preserved, rebuilt, dropped, warnings: [...(warnings || [])], text };
}
