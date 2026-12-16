/**
 * BinWarningTaxonomy —— 「编译警告到底是什么、该怎么处置」的**唯一分类表**（FX-433）。
 *
 * 为什么要有这个文件：FX-426 把「带警告的产物不得自动公开安装」做成了状态机闸门
 * （`ready_with_warnings` ⇒ 必须人工放行），但没有回答站长最需要的那句
 * **「这条警告意味着什么、我该不该批」**。于是后台只能显示「7 条警告」——
 * 数量是一片黑箱，站长既不敢批，也无法判断是不是我们的转换把图弄丢了。
 *
 * 分类的**唯一依据**是两条真实证据，不是经验也不是直觉：
 *   ① 材料包 `01-zip-to-bin调用链.md` §9.2「编译期警告（不中断）」逐条列出上游行为；
 *   ② 上游实现 `source/compiler/compiler.ts`（本项目 `clink/compiler.mjs`（CorosLink vendor）的对应实现）
 *      与 CorosLink `electron/corosCompiledWatchface.ts` 的对应注释。
 *
 * ⚠ 本文件**只做分类与文案**，绝不改编译结果 —— 它不参与任何一处编译/写盘路径。
 *   把某条警告"改成不是警告"来让状态变绿，是这个项目明令禁止的做法；
 *   这里做的是相反的事：把警告说清楚，然后交给站长显式放行。
 */

/** 处置类别（四类互不合并，与「状态机四态」是两回事）。 */
export const WARNING_KIND = Object.freeze({
  /** 上游明确写了「自动转换」的：项目侧有确定性的正确写法，但**必须人工确认后才动手**。 */
  AUTO_FIXABLE: "auto-fixable",
  /** 信息性：与 COROS 官方行为**完全一致**的取舍，不影响观感，看一眼即可。 */
  INFO: "info",
  /** 需站长审阅：产物在手表上会**缺一块画面**或可能出现乱码，值不值得接受由人判断。 */
  NEEDS_REVIEW: "needs-review",
  /** 阻断性：产物根本不可用（本分类表里目前为空 —— 这类由编译异常抛出，不是警告）。 */
  BLOCKING: "blocking",
});

export const WARNING_KIND_LABEL = Object.freeze({
  AUTO_FIXABLE: "可自动修复",
  INFO: "信息性",
  NEEDS_REVIEW: "需审阅",
  BLOCKING: "阻断性",
});

export const WARNING_KIND_ORDER = Object.freeze(["BLOCKING", "NEEDS_REVIEW", "AUTO_FIXABLE", "INFO"]);

/* ============================================================
   FX-437：问题类型 —— 「有警告」三个字说不清是什么问题
   ------------------------------------------------------------
   上面那套 `WARNING_KIND` 回答的是**怎么处置**（可自动修复 / 信息性 / 需审阅 / 阻断性），
   站长盯着后台看到的是 `w336 有警告`，仍然不知道**坏了什么东西**。
   所以这里再加一层 **问题类型**，直接把问题指名：
     全语言问题（多语言日期/星期素材缺失 ⇒ 切系统语言就错位，本项目的头号病因）
     母版有警告（问题出在源 ZIP / 母版，不是这一机型编译出来的）
     素材缺失 · 素材损坏 · 路径问题 · 超容量风险 · 信息问题 · 未分类问题
   ⚠ 这一层**仍然只做分类与文案**，不改编译结果、不改状态机、不降低任何严重度。
   ============================================================ */
export const PROBLEM_TYPE = Object.freeze({
  ALL_LANGUAGE: "all-language",
  MASTER: "master",
  ASSET_MISSING: "asset-missing",
  ASSET_CORRUPT: "asset-corrupt",
  PATH: "path",
  MIP_LIMIT: "mip-limit",
  INFO: "info",
  UNCLASSIFIED: "unclassified",
});

/**
 * 展示口径：chip 上直接写这一句，不再写「有警告」。
 * ⚠ 键是 `PROBLEM_TYPE` 的**取值**（"all-language"），不是常量名 —— 与 `PROBLEM_TYPE_ORDER`
 *   保持同一套键，否则 `PROBLEM_TYPE_LABEL[topProblem]` 会静默取到 undefined。
 */
export const PROBLEM_TYPE_LABEL = Object.freeze({
  "all-language": "全语言问题",
  master: "母版有警告",
  "asset-missing": "素材缺失",
  "asset-corrupt": "素材损坏",
  path: "路径问题",
  "mip-limit": "超容量风险",
  info: "信息问题",
  unclassified: "未分类问题",
});

/** 取「最主要问题」时的优先级：越靠前越该被站长先看到（未认出的排最前，保守）。 */
export const PROBLEM_TYPE_ORDER = Object.freeze([
  "unclassified", "mip-limit", "asset-corrupt", "all-language", "asset-missing", "path", "info",
]);

/**
 * 规则表。`match` 针对**上游原文**（英文，`compiler.ts` 里写死的模板），
 * 顺序即优先级（先匹配到的那条胜出）。
 *
 * ⚠ 文案里带**动态片段**（文件名 / 键名 / 型号 / 坐标），所以只能用正则匹配类型，
 *   不许按整串相等去判 —— 那会在换个作品名之后静默失效。
 */
const RULES = Object.freeze([
  {
    id: "path-forward-slash",
    kind: WARNING_KIND.AUTO_FIXABLE,
    /* 上游：`${value} uses "/"; write it as ${...}.`（compiler.ts:160） */
    match: / uses "\/"; write it as /,
    title: "config 里的图片路径用了正斜杠 `/`",
    detail: "COROS 只认反斜杠分隔的路径；写成 `/` 时该图**指向 0**（手表上是空白元素）。"
      + "上游文档把这条列为「记录 warning，自动转换」——修法是把这几个键的值改成反斜杠，"
      + "改完必须重新生成 BIN（`重新生成（忽略现有）`），旧产物不会自己变。",
    basis: "材料包 01 §9.2「路径用了\"/\" → 记录warning，自动转换」；compiler.ts:160；"
      + "CorosLink electron/corosCompiledWatchface.ts「A forward-slash nested path compiled to a blank element on the watch」",
  },
  {
    id: "path-case-mismatch",
    kind: WARNING_KIND.AUTO_FIXABLE,
    /* 上游：`${name} is missing; the archive has ${near} (paths are case-sensitive).`（compiler.ts:68） */
    match: / is missing; the archive has .+ \(paths are case-sensitive\)\.$/,
    title: "路径大小写与包内文件名不一致",
    detail: "包里有同名的图，只是大小写不同。路径**区分大小写**，所以现在指向 0。"
      + "文件已经在了，对齐大小写即可。",
    basis: "材料包 01 §9.2「路径大小写不匹配 → 记录warning，提示区分大小写」；compiler.ts:68",
  },
  {
    id: "image-unreadable",
    kind: WARNING_KIND.NEEDS_REVIEW,
    /* 上游：`${name} is not a readable PNG.`（compiler.ts:66） */
    match: / is not a readable PNG\.$/,
    title: "图在包里，但内容不是能读的 PNG",
    detail: "该图会被当成缺失（指向 0）⇒ 手表上这块是空的。"
      + "要修得回去看这张图本身（换一张真的 PNG），本项目**不做**自动替换。",
    basis: "材料包 01 §9.2「图片不可读 → 指针指向0，记录warning」；compiler.ts:66；"
      + "本项目 BinCompiler.mjs 在 ZIP 解析侧另加同义警告（后缀 .png 但内容不是 PNG）",
  },
  {
    id: "image-missing",
    kind: WARNING_KIND.NEEDS_REVIEW,
    /* 上游：`${name} is missing.`（compiler.ts:68 的 else 分支） */
    match: / is missing\.$/,
    title: "config 引用了包里没有的图",
    detail: "该图指向 0（与 COROS 官方行为一致）⇒ 手表上这块不显示。"
      + "常见于「多语言星期/月份字体只保留了其中一种」的表盘：config 里仍有"
      + "`english_week` / `de_week` 等键，但作者只打包了中文那一套。"
      + "要不要接受，取决于这款表盘是不是本来就只面向中文用户。",
    basis: "材料包 01 §9.2「图片缺失 → 指针指向0，记录warning」+ §6.1「缺失图片处理："
      + "指针指向0（和COROS官方行为一致），产生warning但不中断编译」；compiler.ts:68",
  },
  {
    id: "mip-block-over-64k",
    kind: WARNING_KIND.NEEDS_REVIEW,
    /* 上游：`${name} is too detailed for ${label} (over 64 KB in one element) and may show garbled on the watch.`（compiler.ts:74） */
    match: / is too detailed for .+ \(over \d+ KB in one element\) and may show garbled on the watch\.$/,
    title: "MIP 屏单块图超过 64KB，手表上可能显示乱码",
    detail: "MIP 机型用 u16 偏移索引数据，超界会绕回。观感问题只在真机上看得出来，"
      + "所以这条**必须**由人决定是否放行，不许自动通过。",
    basis: "材料包 01 §9.2「MIP块超64KB → 记录warning，可能显示乱码」；compiler.ts:74",
  },
  {
    id: "negative-coordinate",
    kind: WARNING_KIND.INFO,
    /* 上游：`${key} is ${value}, but COROS drops minus signs, so it lands at {x,y}.`（compiler.ts:166） */
    match: /, but COROS drops minus signs, so it lands at \{\d+,\d+\}\.$/,
    title: "坐标带负号，COROS 会丢掉负号",
    detail: "这不是我们编译器的取舍，而是 COROS 自己的解析行为：位置只取数字，"
      + "`{-5,10}` 会落到 `{5,10}`。产物与官方一致，**不需要改**。",
    basis: "材料包 01 §9.2（本条不在「不中断」清单里，属解析口径）；compiler.ts:166 注释「COROS keeps only the digits of {x,y}」",
  },
]);

/** 兜底：认不出的警告一律按「需审阅」处理 —— 宁可多让站长看一眼，不可静默放过。 */
const UNKNOWN = Object.freeze({
  id: "unclassified",
  kind: WARNING_KIND.NEEDS_REVIEW,
  title: "未登记类型的编译警告",
  detail: "本项目的警告分类表里没有这一条（多半是上游编译器升级后新增的文案）。"
    + "在补上依据之前，一律按「需审阅」处理，不许当成信息性自动放行。",
  basis: "保守兜底：无来源证据 ⇒ 不降低严重度",
});

/**
 * 规则 id → 默认问题类型。
 * 与规则表分开写，是为了让「每条规则都必须有问题类型」这件事可被单测断言
 * （`PROBLEM_BY_RULE` 的键集合必须覆盖全部 `RULES` 的 id，见 WARNING_RULE_COUNT 的自证用法）。
 */
export const PROBLEM_BY_RULE = Object.freeze({
  "path-forward-slash": PROBLEM_TYPE.PATH,
  "path-case-mismatch": PROBLEM_TYPE.PATH,
  "image-unreadable": PROBLEM_TYPE.ASSET_CORRUPT,
  "image-missing": PROBLEM_TYPE.ASSET_MISSING,
  "mip-block-over-64k": PROBLEM_TYPE.MIP_LIMIT,
  "negative-coordinate": PROBLEM_TYPE.INFO,
});

/** 语言前缀（COROS 的日期表按语言各存一份；短码与全名都认）。 */
/* 语言前缀：COROS 的键名既有语言名（german）也有国名（真实样本里就是 `germany_date_week_font`），
   两边都收；**必须卡边界**（前后是分隔符或串首串尾），否则 `green_day.png` 会被 `en` 误判成多语言素材。 */
const LANG_TOKEN_RE = /(^|[_\-\s/.])(english|chinese|german|germany|french|france|spanish|spain|italian|italy|portuguese|portugal|dutch|russian|russia|japanese|japan|korean|korea|zh|cn|en|de|fr|es|it|pt|nl|ru|ja|ko)([_\-\s/.]|$)/i;
/** 日期部件（星期 / 日 / 月 / 年）。 */
const DATE_PART_RE = /(date_week|date_month|date_day|date_year|week|month|day|year)/i;

/**
 * 这条缺失的素材是不是「多语言日期/星期」类。
 * 判据是**语言前缀 + 日期部件同时命中** —— 只认语言或只认日期部件都会误伤
 * （例如 `01_day.png`、`studio/…` 都不是多语言素材）。
 */
export function isLanguageDateAsset(name) {
  const s = String(name || "");
  return LANG_TOKEN_RE.test(s) && DATE_PART_RE.test(s);
}

/** 从警告原文里取出「说的是哪个东西」（去掉上游固定的后缀）。 */
export function subjectOf(text) {
  return String(text || "")
    .replace(/ is missing; the archive has .+ \(paths are case-sensitive\)\.$/, "")
    .replace(/ is not a readable PNG\.$/, "")
    .replace(/ is missing\.$/, "")
    .replace(/ is too detailed for .+$/, "")
    .replace(/ uses "\/"; write it as .+$/, "")
    .trim();
}

/**
 * 二级细化：素材缺失里有一大类其实是**全语言问题** ——
 * config 里还留着 `english_week` / `de_week` / `*_date_month_font` 这些多语言键，
 * 但作者只打包了其中一套字体目录。这就是「切系统语言日期错位」的真正病因，
 * 值得单独点名，而不是混在「素材缺失」里让人看不出来。
 */
function refineProblem(text, rule) {
  const base = PROBLEM_BY_RULE[rule.id] || PROBLEM_TYPE.UNCLASSIFIED;
  if (base === PROBLEM_TYPE.ASSET_MISSING && isLanguageDateAsset(subjectOf(text))) {
    return PROBLEM_TYPE.ALL_LANGUAGE;
  }
  return base;
}

/**
 * 给一条警告原文分类。
 * @param {string} text 编译器给出的警告原文（**不许改写**，改写了匹配就会静默失效）
 */
export function classifyWarning(text) {
  const s = String(text || "");
  for (const rule of RULES) {
    if (rule.match.test(s)) {
      const problem = refineProblem(s, rule);
      /* 全语言问题额外给一条**处置建议**：本项目有「全语言支持」按钮可以把它统一掉，
         与其让站长猜，不如在这里直接指路（仍然不替他做决定，只是告诉他有这条路）。 */
      const detail = problem === PROBLEM_TYPE.ALL_LANGUAGE
        ? `${rule.detail}｜**这是全语言问题**：可用「全语言支持」把基准语言的星期/日/月/年位置与字体统一到包内所有语言。`
        : rule.detail;
      return {
        text: s, id: rule.id, kind: rule.kind, label: WARNING_KIND_LABEL[rule.kind],
        problemType: problem, problemLabel: PROBLEM_TYPE_LABEL[problem] || "未分类问题",
        title: rule.title, detail, basis: rule.basis,
      };
    }
  }
  return {
    text: s, id: UNKNOWN.id, kind: UNKNOWN.kind, label: WARNING_KIND_LABEL[UNKNOWN.kind],
    problemType: PROBLEM_TYPE.UNCLASSIFIED, problemLabel: PROBLEM_TYPE_LABEL[PROBLEM_TYPE.UNCLASSIFIED],
    title: UNKNOWN.title, detail: UNKNOWN.detail, basis: UNKNOWN.basis,
  };
}

/**
 * 给一组警告分类并汇总。
 *
 * ⚠ 汇总口径与「状态机」严格分开：这里**不返回任何"能不能装"的布尔值**。
 *   能不能装只由 `BinArtifactStore.statusOf / isInstallable` 回答（红线③）。
 *
 * @returns {{items:Array, counts:Record<string,number>, worst:string, needsHuman:boolean, allInformational:boolean,
 *            problemCounts:Record<string,number>, topProblem:string, topProblemLabel:string}}
 */
export function classifyWarnings(list) {
  const items = (Array.isArray(list) ? list : []).map(classifyWarning);
  const counts = { BLOCKING: 0, NEEDS_REVIEW: 0, AUTO_FIXABLE: 0, INFO: 0 };
  for (const it of items) {
    const key = Object.keys(WARNING_KIND).find((k) => WARNING_KIND[k] === it.kind);
    counts[key] += 1;
  }
  const worst = WARNING_KIND_ORDER.find((k) => counts[k] > 0) || "";
  /* FX-437：按问题类型再数一遍，并挑出「最主要的问题」给 chip 用。
     一条警告可能同时是「素材缺失」和「全语言问题」，这里取**更该被看见**的那一个，
     所以按 PROBLEM_TYPE_ORDER 找第一个命中，而不是取数量最多的。 */
  const problemCounts = {};
  for (const it of items) {
    const p = it.problemType || PROBLEM_TYPE.UNCLASSIFIED;
    problemCounts[p] = (problemCounts[p] || 0) + 1;
  }
  const topProblem = PROBLEM_TYPE_ORDER.find((p) => (problemCounts[p] || 0) > 0) || "";
  return {
    items,
    counts,
    worst,
    needsHuman: items.length > 0,
    /* 「全部是信息性」是**唯一**可以说"不用管"的情形；其余一律要人看。 */
    allInformational: items.length > 0 && items.every((it) => it.kind === WARNING_KIND.INFO),
    problemCounts,
    topProblem,
    topProblemLabel: topProblem ? (PROBLEM_TYPE_LABEL[topProblem] || "未分类问题") : "",
  };
}

/** 已知规则条数（测试与后台文案共用的自证数字，避免"分类表是空的"却没人发现）。 */
export const WARNING_RULE_COUNT = RULES.length;
