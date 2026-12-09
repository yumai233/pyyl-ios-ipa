/* ============================================================
   DesignToBuildInput — P17：我们的设计 → C-LINK WatchfaceBuildInput
   ------------------------------------------------------------
   定位：**只读适配层**。不改用户可见流程，也不替换现有编译链；
   双跑/对账（tools/clink-dualrun.mjs）用它把同一份设计喂给新 build。

   映射（先做能 1:1 的部分，其余显式说明）：
     · backgroundDataUrl / previewDataUrl —— **调用方提供**（编辑器在页面上合成 800 图；
       服务端没有 canvas，不在这一层重画像素）；
     · configTextReplacements —— 每个布局用我们既有的 buildCorosConfig 生成，
       再与 starter 模板 merge；AOD 用 mode="aod" 单独生成；
     · assetReplacements —— 由调用方传入（模板精灵替换依赖 starter 的路径，编辑器知道）；
     · configOverrides —— 暂不生成（文本替换已覆盖；保持空数组，避免两套写键）；
     · stripBlankConfigKeys —— 跟设计走：默认 true（与现有发布一致）。

   为什么这样切：C-LINK 的 Studio 也是「页面合成 800 图 + 传 sprite/config」，不是让主进程重画。
   ============================================================ */
import { buildCorosConfig, mergeTemplateConfig } from "../editor/DesignCorosCompile.mjs";

/** 布局目录 → 屏幕尺寸。 */
function layoutsOf(entries) {
  const out = [];
  for (const entry of entries) {
    const m = String(entry.name || "").match(/^(watchface_(\d{3,4})x\2)\/(config|AODconfig)\.txt$/);
    if (m) out.push({ dir: m[1], screen: Number(m[2]), kind: m[3] === "AODconfig" ? "aod" : "normal" });
  }
  return out;
}

function textOf(entries, name) {
  const hit = entries.find((e) => e.name === name);
  return hit ? Buffer.from(hit.data).toString("utf8") : null;
}

/**
 * @param {object} args
 * @param {object} args.design          我们的设计（800 母版坐标）
 * @param {string} args.model           目标机型 id（给 build 的 watchModel）
 * @param {Array<{name:string,data:Buffer|Uint8Array}>} args.starterEntries  starter 的条目
 * @param {string} args.backgroundDataUrl 800 背景（data:image/png;base64,…）——调用方合成
 * @param {string} [args.previewDataUrl]  预览；缺省与背景相同（C-LINK 行为）
 * @param {Array} [args.assetReplacements] 模板精灵替换（调用方给路径与 dataUrl）
 * @param {boolean} [args.stripBlankConfigKeys=true]
 * @returns {{ input: object, stats: object }}
 */
export function designToBuildInput({
  design,
  model,
  starterEntries,
  backgroundDataUrl,
  previewDataUrl,
  assetReplacements = [],
  stripBlankConfigKeys = true,
} = {}) {
  if (!design || typeof design !== "object") throw new Error("designToBuildInput: 需要设计对象");
  if (!Array.isArray(starterEntries) || !starterEntries.length) throw new Error("designToBuildInput: 需要 starter 的条目");
  if (typeof backgroundDataUrl !== "string" || !backgroundDataUrl.startsWith("data:image/png;base64,")) {
    throw new Error("designToBuildInput: 需要 800 背景（data:image/png;base64,…）；服务端不重画像素");
  }

  const layouts = layoutsOf(starterEntries);
  if (!layouts.length) throw new Error("designToBuildInput: starter 里没有布局目录");

  const configTextReplacements = [];
  const stats = { layouts: 0, normalChanged: 0, aodChanged: 0, warnings: [] };
  for (const layout of layouts) {
    const path = `${layout.dir}/${layout.kind === "aod" ? "AODconfig" : "config"}.txt`;
    const template = textOf(starterEntries, path);
    if (template === null) continue;
    stats.layouts++;
    const generated = buildCorosConfig({ design, screen: layout.screen, mode: layout.kind === "aod" ? "aod" : "normal" });
    const merged = mergeTemplateConfig(template, generated.text, { screen: layout.screen });
    if (merged !== template) {
      configTextReplacements.push({ path, text: merged });
      if (layout.kind === "aod") stats.aodChanged++;
      else stats.normalChanged++;
    }
    for (const w of generated.warnings || []) stats.warnings.push(`${layout.dir}: ${w}`);
  }

  return {
    input: {
      backgroundDataUrl,
      ...(previewDataUrl ? { previewDataUrl } : {}),
      watchModel: model,
      assetReplacements,
      configTextReplacements,
      stripBlankConfigKeys,
    },
    stats,
  };
}
