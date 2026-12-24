/**
 * watchfaces/StarterPublish.mjs —— P17：`design + starter → WatchfaceBuildInput → buildArchive`（FX-2157）。
 *
 * ADR-001 §4.2 的唯一发布路径：
 *
 *   layers + design → adapter → WatchfaceBuildInput → buildArchive(starter, input) → 最终 ZIP
 *
 * 适配器怎么算出来的（这里的选择要说清楚，别冒充）：
 *   1. 用**现编译链**把设计稿解释成一份 COROS 包（`compileDesignPackageToCoros`，以 starter 当 base）；
 *   2. 把这份包与 starter 做**差分**：哪些配置键变了、哪些条目新增/替换；
 *   3. 差分结果就是 build input，喂给 `buildArchive` —— 输出沿用 starter 的条目与顺序；
 *   4. 双跑对账：把 generated（旧链）与 rebuilt（starter 链）逐条比对，输出可判读的报告。
 *
 * 为什么不在这一步重新实现"设计 → 模板键"的完整映射：那是 P17 的长期目标；
 * 这一步先把**发布出口**切到 starter 上，并用差分保证内容等价。等 §199 的双跑全绿，
 * 再把解释器换成原生映射、删掉旧编译链（ADR §8）。
 */
import { openStarter, buildArchive } from "./BuildArchive.mjs";
import { compileDesignPackageToCoros } from "./editor/DesignCorosCompile.mjs";
import { listZipEntries, readZipEntryBytes } from "../backup/ZipReader.mjs";

const CONFIG_PATH = /^watchface_\d+x\d+\/(?:AOD)?config\.txt$/i;

function parseConfig(text) {
  const map = new Map();
  for (const m of String(text).matchAll(/^\s*\[([^\]]+)\]\s*=([^\r\n]*)/gm)) map.set(m[1].trim(), m[2].trim());
  return map;
}

/** generated（现编译链产物）相对 starter 的差分 → build input。 */
export function buildInputFromGenerated({ generatedBytes, starter, previewPng = null } = {}) {
  const generatedEntries = listZipEntries(generatedBytes)
    .filter((e) => !String(e.name).endsWith("/"))
    .map((e) => ({ name: e.name, data: readZipEntryBytes(generatedBytes, e.name) }));

  const replace = {};
  const config = {};
  const added = [];
  let preview = previewPng;
  let background800 = null;

  for (const entry of generatedEntries) {
    const name = entry.name;
    if (name === "info.json") continue;

    if (CONFIG_PATH.test(name)) {
      const baseData = starter.byName.get(name);
      const baseMap = baseData ? parseConfig(baseData.toString("utf8")) : new Map();
      const genMap = parseConfig(entry.data.toString("utf8"));
      const patch = {};
      for (const [key, value] of genMap) {
        if (baseMap.get(key) !== value) patch[key] = value;
      }
      if (Object.keys(patch).length) config[name] = patch;
      continue;
    }

    if (/^watchface_800x800\/background\.png$/i.test(name)) {
      background800 = entry.data;
      continue;
    }
    if (name === "watchface_customize.png") {
      preview = preview || entry.data;
      continue;
    }

    const base = starter.byName.get(name);
    if (!base) added.push(name);
    if (!base || !base.equals(entry.data)) replace[name] = entry.data;
  }

  return {
    artwork: {
      ...(background800 ? { background: background800 } : {}),
      ...(preview ? { preview } : {}),
    },
    replace,
    config,
    info: {},
    _meta: { added, replaceCount: Object.keys(replace).length, configFiles: Object.keys(config).length },
  };
}

/** 双跑对账：条目/顺序/配置键值。verdict 用规则说话，不做“看起来差不多”。 */
export function dualRunReport({ starter, generatedBytes, rebuiltBytes }) {
  const rebuiltEntries = listZipEntries(rebuiltBytes).filter((e) => !String(e.name).endsWith("/")).map((e) => e.name);
  const generatedEntries = listZipEntries(generatedBytes).filter((e) => !String(e.name).endsWith("/")).map((e) => e.name);

  /* ① 顺序：rebuilt 必须以 starter 的条目顺序开头（新增的排后面） */
  const starterOrder = starter.order;
  const orderOk = starterOrder.every((name, i) => rebuiltEntries[i] === name);
  const firstMismatch = orderOk ? null : starterOrder.findIndex((name, i) => rebuiltEntries[i] !== name);

  /* ② 条目：生成包里的条目一条都不能少（info.json 单独比键，不在这条里） */
  const rebuiltSet = new Set(rebuiltEntries);
  const missing = generatedEntries.filter((n) => n !== "info.json" && !rebuiltSet.has(n));

  /* ③ 配置：生成包写出的每个键，rebuilt 的值必须一样；starter 额外继承的键单独列出 */
  const configs = [];
  for (const name of generatedEntries) {
    if (!CONFIG_PATH.test(name)) continue;
    const genMap = parseConfig(readZipEntryBytes(generatedBytes, name).toString("utf8"));
    const baseMap = starter.byName.has(name) ? parseConfig(starter.byName.get(name).toString("utf8")) : new Map();
    const reMap = rebuiltSet.has(name) ? parseConfig(readZipEntryBytes(rebuiltBytes, name).toString("utf8")) : new Map();
    const missingInRebuilt = [];
    const valueMismatch = [];
    const inherited = [];
    for (const [key, value] of genMap) {
      if (!reMap.has(key)) missingInRebuilt.push(key);
      else if (reMap.get(key) !== value) valueMismatch.push({ key, generated: value, rebuilt: reMap.get(key) });
    }
    for (const [key, value] of baseMap) {
      if (!genMap.has(key)) inherited.push({ key, value });
    }
    configs.push({ path: name, keys: genMap.size, missingInRebuilt, valueMismatch, inherited });
  }

  const ok = orderOk && missing.length === 0
    && configs.every((c) => c.missingInRebuilt.length === 0 && c.valueMismatch.length === 0);

  return {
    ok,
    orderOk,
    firstMismatch,
    entryCount: { starter: starter.entries.length, generated: generatedEntries.length, rebuilt: rebuiltEntries.length },
    missing,
    configs,
    added: rebuiltEntries.filter((n) => !starter.byName.has(n)),
  };
}

/**
 * 完整发布路径：设计稿 + starter → 最终 ZIP（starter 链）+ 双跑报告。
 * `compile` 可注入（测试用），默认就是现编译链。
 */
export function publishViaStarter({
  designZipBytes,
  starterBytes,
  srcTemplateId = "",
  name = "",
  watchfaceVersion = 0,
  language = "zh-CN",
  mName = "STANDARD",
  clearEmptyKeys = false,
  backgroundPng = null,
  background800Png = null,
  extraFileNames = null,
  sourceFileNames = null,
  compile = compileDesignPackageToCoros,
} = {}) {
  let starter = null;
  try { starter = openStarter(starterBytes); }
  catch (e) { return { ok: false, code: e?.code || "STARTER_INVALID", message: String(e?.message || e) }; }

  const templateId = String(srcTemplateId || starter.info?.o_template_id || "").trim();
  const compiled = compile({
    /* 2026-12-25 P0：Starter 发布产物用于上传高驰，保留 10MB 上传硬上限。 */
    enforceCorosUploadLimit: true,
    zipBytes: designZipBytes,
    srcTemplateId: templateId,
    baseZipBytes: starterBytes,
    name,
    watchfaceVersion,
    language,
    mName,
    clearEmptyKeys,
    backgroundPng,
    background800Png,
    extraFileNames,
    sourceFileNames,
  });
  if (!compiled?.ok) return compiled;

  /* 模板只覆盖它自己的分辨率树：跨机型必须走 conversion（ADR §4.1 第 3 条），
     这里明确拒绝，而不是悄悄产出一个缺目录的包。 */
  const generatedNames = listZipEntries(compiled.bytes).map((e) => e.name);
  const generatedLayouts = [...new Set(generatedNames
    .map((n) => (/(watchface_\d+x\d+)/.exec(n) || [])[1])
    .filter(Boolean))];
  const covered = generatedLayouts.every((root) => starter.layouts.includes(root));
  if (!covered) {
    const missingLayouts = generatedLayouts.filter((root) => !starter.layouts.includes(root));
    return {
      ok: false,
      code: "STARTER_LAYOUT_MISMATCH",
      message: `这份模板没有 ${missingLayouts.join("、")} 目录；跨机型发布要先走 conversion（把 800 母版转成目标机型）。`,
      missingLayouts,
    };
  }

  const input = buildInputFromGenerated({
    generatedBytes: compiled.bytes,
    starter,
    previewPng: background800Png || null,
  });
  const rebuilt = buildArchive({
    starter,
    artwork: input.artwork,
    replace: input.replace,
    config: input.config,
    info: input.info,
  });
  const report = dualRunReport({ starter, generatedBytes: compiled.bytes, rebuiltBytes: rebuilt.bytes });

  return {
    ok: true,
    bytes: rebuilt.bytes,
    sha256: rebuilt.sha256,
    report,
    input: input._meta,
    generated: { bytes: compiled.bytes, sha256: compiled.sha256 || "" },
  };
}
