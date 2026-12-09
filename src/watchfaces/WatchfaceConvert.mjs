/**
 * FX-71：一键分辨率转换（纯函数层，可单测）
 *
 * ## 从真实归档里读出来的事实（2026-09-20，本地 51 份归档 + 多分辨率样本实测）
 *
 * 1. 表盘 ZIP = `info.json` + `watchface_{W}x{H}/` + `watchface_800x800/`（预览）。
 *    分辨率目录里**没有任何布局引擎脚本**，布局 = `config.txt` 里的坐标 + 图片自身的像素。
 * 2. 同一张表盘的不同分辨率目录，**文件名清单几乎一致**（130/131 共有），差别在：
 *      · 每张图的像素尺寸按屏幕分辨率等比缩放；
 *      · `config.txt` 里所有 `{x,y}` / `{x0,y0,x1,y1,锚点}` 坐标按同一比例缩放；
 *      · 不随分辨率变的是：字体目录名（`46x72`）、颜色、id、开关位。
 * 3. `config.txt` 是 **GBK 中文注释**（按 UTF-8 读会乱码）。
 *    → 因此本模块一律按 **latin1（逐字节）** 处理，只替换数字，其余字节原样保留。
 *
 * ## 转换规则
 *   ratio = target / source
 *   · 图片：newSize = round(oldSize × ratio)；
 *           **满屏图**（宽高均 ≥ 源的 90%）强制为 target×target —— 这就是
 *           「源里混进 391×390，转换后必须变成 390×390」的兜底。
 *   · 坐标：round(v × ratio)，并 clamp 到 [0, target]（绝不越界）。
 *
 * ## 从参考实现 CorosLink 学到并落地的三点（2026-09-20 读源码确认）
 *   1. `AODconfig.txt` 是真实存在的第二份配置（息屏），坐标同样要缩放 —— 漏了产物就不能用；
 *   2. 弧线字段 `kcal_progress_arc` / `exercise_progress_arc` 是
 *      `{cx,cy,rx,ry,起始角,结束角,描边宽,开关}`，**角度与开关不是坐标，绝不能缩放**
 *      （规则见其 `scaleArcConfigValue`）；
 *   3. 导出前要跑「裁切 / 越界诊断」（见 `validateConvertedFiles`）。
 *
 * 依赖：`../shared/ImageSize.mjs`（零依赖 PNG/JPEG 尺寸解析）。
 *
 * ## 已知偏差（如实记录，不掩饰）
 *   COROS 自己的导出并不是单一取整规则（实测 240→260 同一份文件里既有 floor 也有 round，
 *   个别值还差 1px）。我们采用统一 round，与官方导出的**逐像素差异 ≤ 1~2px**；
 *   这对图标类元素无影响，而满屏图已强制精确，因此不会触发严格屏幕的兼容问题。
 */

import { imageSizeOf } from "../shared/ImageSize.mjs";

/** 满屏判定阈值：宽高都达到源的这个比例，才**疑似**是「贴着屏幕的整屏图」 */
export const FULLSCREEN_RATIO = 0.9;

/**
 * 自动修正的容差（相对目标边长的比例）。
 *
 * ## 为什么必须有这个容差（用户实测白屏后定下的规则）
 * 疑似满屏的图**不能一律强改成目标尺寸**：
 *   · 源里混进 391×390（差 1px）→ 这是**微偏移**，必须修正成 390×390（严格屏不接受差一像素）；
 *   · 源里有张 300×390 或 800×800 的图（差几十上百 px）→ **那是有道理的**，强改会毁画面。
 * 所以：只在「与目标屏幕的差 ≤ 容差」时才自动钉死，超出的**不动**，并列为「待人工确认」。
 */
export const NEAR_SCREEN_TOLERANCE_RATIO = 0.02;

/** 容差像素（至少 2px，保证 1~2px 的微偏移一定能被修掉） */
export function nearScreenTolerance(target) {
  return Math.max(2, Math.round((Number(target) || 0) * NEAR_SCREEN_TOLERANCE_RATIO));
}

/* ============================================================
   FX-112：硬性尺寸上限 —— 任何图片的任何一边都不得超过目标屏幕
   ------------------------------------------------------------
   用户的铁律（2026-09-22 实测 P3 时间/日期丢失后定下）：
     「任何的图片都不能够超过它本身的分辨率。如果说 P3 的分辨率是
       240×240，那么转换过程中就不能允许出现任何大于 240 的图片。
       如果说出现任何一个素材，比方说是 59×241，这就是绝对不会允许的，
       需要修正成 240，反正最大就是 240。」
   
   ## 真实故障（已复现）
   390×390 → 240×240 的产物里，**120/187 张图超过 240**，典型是
   `59×241`（数字精灵）与 `241×75`（图标）。根因是等比取整**会向上进位**：
     round(392 × 240/390) = round(241.23) = 241
   而源里的窄高精灵本就可能有单边 +1px（fx90 记录过 102×417 这类形状），
   加上 240 屏的**像素忍耐度极低**，多 1px 就越界 → 时间/日期等元素丢失。
   
   ## 为什么旧自检没拦住
   `validateConvertedFiles` 里有一条 `fullScreenLike`（宽高均 ≥ 90% 屏幕）
   的守卫，理由是「PACE Pro 的 102×417 数字精灵不是满屏图，不该按满屏拦截」。
   这条判断本身没错，但它只把**满屏图**当作越界候选，于是 59×241 这类
   **窄条精灵越界后完全无人过问**。本函数补上这个缺口。
   
   ## 规则
   1. 先把**猜测性**等比结果按「不超过目标」收口（ceil 会让它 +1，直接夹回去）；
   2. 已明确超过目标的（源本身单边就大于源屏幕）→ 目标对应边钉成 target；
   3. 结果任何一边 > target → 夹到 target（硬上限，无例外）。
   ============================================================ */

/** 单边硬上限：夹到 [1, target] */
export function capSide(v, target) {
  const T = Math.max(1, Number(target) || 0);
  const n = Math.round(Number(v) || 0);
  if (!Number.isFinite(n) || n <= 0) return 1;
  return Math.min(T, Math.max(1, n));
}

/**
 * 把一组图片尺寸收口到目标上限内（**纯函数**）。
 * @param {{width:number,height:number}} size 等比/钉死后的候选尺寸
 * @param {number} target 目标屏幕边长
 * @returns {{width:number,height:number,capped:boolean}}
 */
export function capToTarget(size, target) {
  const w = capSide(size?.width, target);
  const h = capSide(size?.height, target);
  const capped = w !== Math.round(Number(size?.width) || 0) || h !== Math.round(Number(size?.height) || 0);
  return { width: w, height: h, capped };
}

/**
 * 单张图的转换决策（**纯函数**，服务端 preflight 与新页面共用）。
 * @returns {{width:number,height:number,mode:"exact"|"scaled",reason:string,diff:number,needsConfirm:boolean}}
 *   mode=exact  → 钉死成 target×target（微偏移修正）
 *   mode=scaled → 等比结果
 *   needsConfirm → 疑似满屏但差得太多：**不自动改**，交给用户决定
 */
export function planImage(w, h, src, target) {
  const W = Number(w) || 0;
  const H = Number(h) || 0;
  /* FX-112：等比取整会**向上进位**（round(392×240/390)=241），而 240 屏忍耐度为 0。
     ⚠ 顺序很关键：先用**未夹取**的等比结果做 FX-73 的满屏判定 —— 夹取会把 800×800 变成
     240×240，diff 归零，让"差得太多不许强改"被误判成"微偏移该钉死"。硬上限是最后一道闸。 */
  const rawRw = Math.round(src > 0 ? (W * target) / src : W);
  const rawRh = Math.round(src > 0 ? (H * target) / src : H);
  const rw = capSide(rawRw, target);
  const rh = capSide(rawRh, target);
  const looksFull = src > 0 && W >= src * FULLSCREEN_RATIO && H >= src * FULLSCREEN_RATIO;
  if (!looksFull) {
    const over = W > src || H > src;   /* 源素材本身就单边超过源屏幕 → 目标不得超过 target */
    if (!over) return { width: rw, height: rh, mode: "scaled", reason: "", diff: 0, needsConfirm: false };
    return {
      width: rw, height: rh, mode: "scaled",
      reason: `源素材单边超过源屏幕（源 ${W}×${H} > ${src}）：已按硬上限收口到 ${rw}×${rh}`,
      diff: 0, needsConfirm: false,
    };
  }

  /* ⚠ 差异必须拿**等比结果**与目标比，不能拿源尺寸比：
     源里 391×390 在 390 屏上只差 1px，但换算到 240 屏后是 241×240 —— 仍只差 1px，该修正；
     而 360×390 换算到 240 后是 222×240（差 18px），那是有道理的，不该动。 */
  const diff = Math.max(Math.abs(rawRw - target), Math.abs(rawRh - target));
  const tol = nearScreenTolerance(target);
  if (diff <= tol) {
    return { width: target, height: target, mode: "exact", reason: `满屏图微偏移（源 ${W}×${H}，等比后 ${rawRw}×${rawRh}）→ 精确 ${target}×${target}`, diff, needsConfirm: false };
  }
  return {
    width: rw, height: rh, mode: "scaled",
    reason: `疑似满屏但等比后是 ${rawRw}×${rawRh}（与屏幕差 ${diff}px，源 ${W}×${H}）：**不自动强改**，可能是有道理的`,
    diff, needsConfirm: true,
  };
}

/** 体检：源归档能不能安全转换（白屏排查清单） */
export function auditArchiveShape({ entries = [], resolutions = [], hasObfMeta = false } = {}) {
  const problems = [];
  const notes = [];
  if (hasObfMeta) problems.push("源归档是**混淆产物**（根目录有 x.pf）：它的结构已被打乱，直接转换很可能做出打不开的包 —— 请先「复原」再转换。");
  const dirs = (resolutions || []).filter((r) => r !== "watchface_800x800");
  if (!dirs.length) problems.push("归档里没有任何分辨率目录（watchface_WxH），无法转换。");
  const names = new Set(entries.map((e) => e.name));
  for (const d of dirs) {
    if (!names.has(`${d}/config.txt`)) problems.push(`${d} 里没有 config.txt —— 缺少布局配置，手表会显示异常。`);
    const imgs = entries.filter((e) => e.name.startsWith(`${d}/`) && !e.name.endsWith("/"));
    if (!imgs.length) problems.push(`${d} 里没有任何文件。`);
    if (names.has(`${d}/AODconfig.txt`)) notes.push(`${d} 含息屏配置 AODconfig.txt（会一并缩放）`);
  }
  if (!names.has("info.json")) problems.push("归档根目录缺 info.json。");
  return { ok: problems.length === 0, problems, notes };
}

/**
 * 单张图片的目标尺寸。
 * @param {number} w 源宽 @param {number} h 源高
 * @param {number} src 源屏幕边长 @param {number} target 目标屏幕边长
 * @returns {{width:number, height:number, fullScreen:boolean}}
 */
export function targetSizeFor(w, h, src, target) {
  const p = planImage(w, h, src, target);
  return { width: p.width, height: p.height, fullScreen: p.mode === "exact", needsConfirm: p.needsConfirm, diff: p.diff };
}

const clamp = (v, max) => Math.max(0, Math.min(max, Math.round(v)));

/**
 * 坐标行缩放：**逐字节安全**（输入输出都按 latin1 视为单字节串）。
 * 只改动 `[key]={...}` 里的前导数字，锚点标记（hcenter|vcenter 等）与其它内容原样保留。
 * @param {string} text latin1 文本
 * @param {number} src @param {number} target
 * @returns {{text:string, changed:number}}
 */
/**
 * 弧线类字段：`{centerX,centerY,radiusX,radiusY,startAngle,endAngle,strokeWidth,flag}`
 *
 * ⚠ **不能整串等比缩放**：角度（第 5/6 个）与背景开关（第 8 个）是**语义值，不是坐标**。
 * 这条规则来自参考实现 CorosLink（`scaleArcConfigValue`）：
 *   坐标与半径 × scaleX/scaleY，角度原样，描边宽 × min(scaleX,scaleY)，flag 原样。
 * 不加这条的话，`{120,130,50,50,270,90,3,0}` 会被缩成角度也变、flag 从 0 变 1 —— 表盘直接画错。
 */
const ARC_CONFIG_KEYS = new Set(["kcal_progress_arc", "exercise_progress_arc"]);
/** 进度条（普通 rect，含方向尾巴）——按普通 rect 处理 */
const isArcKey = (key) => ARC_CONFIG_KEYS.has(String(key || "").trim().toLowerCase());

/**
 * 坐标行缩放：**逐字节安全**（输入输出都按 latin1 视为单字节串），**按行**处理。
 * 只改 `[key]={...}` 这一行的数字，注释、缩进、换行、锚点标记全部原样保留。
 * @param {string} text latin1 文本
 * @param {number} src @param {number} target
 * @returns {{text:string, changed:number}}
 */
export function scaleConfigText(text, src, target) {
  let changed = 0;
  const sx = src > 0 ? target / src : 1;
  const out = String(text ?? "").replace(
    /(^|\r?\n)([ \t]*\[([^\]]+)\][ \t]*=[ \t]*)\{([^}]*)\}/g,
    (all, lead, prefix, key, inner) => {
      const m = String(inner).match(/^(-?\d+(?:\s*,\s*-?\d+)*)([\s\S]*)$/);
      if (!m) return all;
      const nums = m[1].split(",").map((s) => Number(s.trim()));
      const tail = m[2] || "";
      let scaled;
      if (isArcKey(key) && nums.length >= 7) {
        /* 坐标/半径缩放，角度原样，描边按 min(sx,sy)，flag 原样 */
        scaled = nums.map((n, i) => {
          if (i === 4 || i === 5) return Math.round(n);            // 角度
          if (i === 6) return Math.max(1, Math.round(n * sx));     // 描边宽
          if (i === 7) return n;                                   // flag
          return Math.max(0, Math.min(target, Math.round(n * sx)));
        });
      } else {
        /* 位置 {x,y} 与矩形 {x0,y0,x1,y1}：全部是坐标，等比 + 夹取。
           用 (v*target)/src 而不是 v*(target/src)，避免浮点误差把 227.5 算成 227。 */
        scaled = nums.map((n) => clamp(src > 0 ? (n * target) / src : n, target));
      }
      if (scaled.every((v, i) => v === nums[i])) return all;
      changed += 1;
      return `${lead}${prefix}{${scaled.join(",")}${tail}}`;
    },
  );
  return { text: out, changed };
}

/** 该文件是不是配置文本（config.txt / AODconfig.txt，含嵌套路径） */
export function isConfigEntry(name) {
  return /(^|\/)(AOD)?config\.txt$/i.test(String(name || ""));
}

/**
 * 转换产物自检（参考实现 CorosLink 在导出前会跑「裁切 / 越界诊断」，思路一致）。
 * 目标机型的屏幕**不接受**超出尺寸的图，也不接受缺少满屏图 —— 这两条最容易让表盘装上去显示异常。
 * @param {{name:string, data:Buffer}[]} files 产物全部条目
 * @param {number} target 目标边长
 * @param {{allowOversized?: string[]}} [opts] allowOversized = 用户明确选择「原样保留」的条目名（FX-107b：不再拦）
 * @returns {{ok:boolean, warnings:string[], oversized:Array<{name:string,width:number,height:number}>,
 *            images:number, exactFullScreen:number, maxSize:string|null}}
 */
export function validateConvertedFiles(files, target, opts = {}) {
  const allow = new Set(opts.allowOversized ?? []);
  const warnings = [];
  let images = 0;
  let exactFullScreen = 0;
  let maxSide = 0;
  const oversized = [];
  const overLimit = [];   /* FX-112：任何一边 > target 的图（含窄条精灵），硬上限无例外 */
  for (const f of files || []) {
    if (!/\.(png|jpe?g)$/i.test(f.name)) continue;
    const size = imageSizeOf(f.data);
    if (!size?.width) continue;
    images += 1;
    maxSide = Math.max(maxSide, size.width, size.height);
    /*
     * 不是所有超过屏幕边长的图片都会被裁切：PACE Pro 的数字字形就是
     * 102×417 这类“窄而高”的精灵，布局引擎会按 config 中的矩形使用它，
     * 不能把它当成整张屏幕背景拦截。只有接近满屏的资源才有“超出屏幕即裁切”的
     * 语义；其它窄条、数字、图标允许单边超过屏幕。
     */
    const fullScreenLike =
      size.width >= target * FULLSCREEN_RATIO && size.height >= target * FULLSCREEN_RATIO;
    if (fullScreenLike && (size.width > target || size.height > target) && !allow.has(f.name)) {
      /* FX-107b：结构化返回（前端要拿它做可视化决策）；字符串 warnings 保留兼容。 */
      oversized.push({ name: f.name, width: size.width, height: size.height });
    }
    /*
     * FX-112：上面那条 `fullScreenLike` 守卫只拦**满屏图**，于是 59×241 / 241×75
     * 这类窄条精灵越界后完全无人过问 —— 这正是「P3 时间/日期丢失」的真实根因。
     * 下面这条是**硬上限**：只要任何一边 > target，无论形状，一律记录。
     */
    if ((size.width > target || size.height > target) && !allow.has(f.name)) {
      overLimit.push({ name: f.name, width: size.width, height: size.height });
    }
    if (size.width === target && size.height === target) exactFullScreen += 1;
  }
  if (oversized.length) {
    const listed = oversized.slice(0, 3).map((o) => `${o.name.split("/").pop()} ${o.width}×${o.height}`).join("、");
    warnings.push(`${oversized.length} 张图大于 ${target}×${target}（会被裁切）：${listed}${oversized.length > 3 ? " …" : ""}`);
  }
  /* FX-112：硬上限违规（含窄条精灵）—— 明确列出，供上层阻断或修正。 */
  if (overLimit.length) {
    const listed = overLimit.slice(0, 3).map((o) => `${o.name.split("/").pop()} ${o.width}×${o.height}`).join("、");
    const worst = overLimit.reduce((a, b) => (Math.max(b.width, b.height) > Math.max(a.width, a.height) ? b : a));
    warnings.push(`${overLimit.length} 张图的单边超过硬上限 ${target}（严格屏不接受，会导致元素丢失）：${listed}${overLimit.length > 3 ? " …" : ""}，最大 ${worst.width}×${worst.height}`);
  }
  if (images && !exactFullScreen) warnings.push(`没有一张正好 ${target}×${target} 的满屏图 —— 严格屏幕可能显示异常`);
  if (!images) warnings.push("产物里没有任何图片");

  /* 坐标越界检查 */
  for (const f of files || []) {
    if (!isConfigEntry(f.name)) continue;
    const text = Buffer.isBuffer(f.data) ? f.data.toString("latin1") : String(f.data ?? "");
    for (const m of text.matchAll(/\[([^\]]+)\][ \t]*=[ \t]*\{([^}]*)\}/g)) {
      const key = m[1];
      if (isArcKey(key)) continue;                      // 弧线含角度，不按坐标判越界
      const nums = (m[2].match(/^-?\d+(?:\s*,\s*-?\d+)*/)?.[0] || "").split(",").map(Number).filter(Number.isFinite);
      const bad = nums.filter((n) => n < 0 || n > target);
      if (bad.length) warnings.push(`${f.name} 的 [${key}] 有越界坐标：${bad.join(",")}（屏幕 ${target}）`);
    }
  }
  return {
    ok: warnings.length === 0,
    warnings: [...new Set(warnings)].slice(0, 6),
    oversized,
    overLimit,                       /* FX-112：任何一边 > target 的图（硬上限） */
    overLimitCount: overLimit.length,
    images, exactFullScreen, maxSide: maxSide || null,
  };
}

/** 从条目名里取分辨率目录（watchface_390x390/… → "390x390"） */
export function resDirOf(name) {
  return String(name || "").match(/^(watchface_(\d+)x(\d+))\//)?.slice(1, 4) ?? null;
}

/** 分辨率目录名 → 边长（正方形屏；非正方形返回 null，不猜） */
export function sizeOfResDir(dir) {
  const m = String(dir || "").match(/^watchface_(\d+)x(\d+)$/);
  if (!m) return null;
  return { w: Number(m[1]), h: Number(m[2]) };
}

/** 该归档里可用的分辨率（按边长升序） */
export function availableResolutions(entries = []) {
  const set = new Set();
  for (const e of entries) {
    const d = String(e?.name || "").match(/^(watchface_\d+x\d+)\//)?.[1];
    if (d && d !== "watchface_800x800") set.add(d);
  }
  return [...set].sort((a, b) => (sizeOfResDir(a)?.w || 0) - (sizeOfResDir(b)?.w || 0));
}

/**
 * 生成转换计划（哪些文件要缩放、缩放到多大）。
 * @param {{name:string,width:number,height:number}[]} images 源分辨率目录下的图片（含尺寸）
 * @param {number} src @param {number} target
 */
export function planConversion(images = [], src, target) {
  return (images || [])
    .filter((im) => im && im.width > 0 && im.height > 0)
    .map((im) => {
      const p = planImage(im.width, im.height, src, target);
      /* FX-112：`scaled` 候选同样夹到硬上限（ceil 只影响决策显示，不能泄漏到产物尺寸） */
      const scaled = {
        width: capSide(Math.round(src > 0 ? (im.width * target) / src : im.width), target),
        height: capSide(Math.round(src > 0 ? (im.height * target) / src : im.height), target),
      };
      return {
        path: im.name, name: im.name,
        from: { width: im.width, height: im.height },
        to: { width: p.width, height: p.height },
        mode: p.mode, diff: p.diff, needsConfirm: p.needsConfirm, reason: p.reason,
        exact: { width: target, height: target },
        scaled,
        capped: im.width > src || im.height > src || scaled.width !== Math.round(src > 0 ? (im.width * target) / src : im.width) || scaled.height !== Math.round(src > 0 ? (im.height * target) / src : im.height),
      };
    });
}
