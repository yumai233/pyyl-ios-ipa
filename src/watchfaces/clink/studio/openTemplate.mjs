/* ============================================================
   studio/openTemplate — 从 starter 打开一个模板项目（P21）
   ------------------------------------------------------------
   输入是 starter 的条目（`{name, data}`，浏览器/Node 通用；用 TextDecoder 读文本）。
   产出：
     · `template`: 有哪些布局、每布局的 config 文本、sourceTemplateId、是否带 AOD；
     · `design`: `createDesignState()` + 从模板 config 推导的初始样式/开关。
   只做「读模板 + 建初始状态」，不做渲染、不改 config（编辑在 edits.mjs）。

   C-LINK 的对应行为：打开模板时从 config 读出时间/日期/可选槽，作为编辑器图层。
   ============================================================ */
import { createDesignState, CONTROL_TYPES, TIME_PARTS, DATE_PARTS } from "./designState.mjs";

const decoder = new TextDecoder("utf-8");

function textOf(entries, name) {
  const hit = (entries || []).find((e) => e.name === name);
  return hit ? decoder.decode(hit.data) : null;
}

function parseConfig(text) {
  const out = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = line.match(/^\s*\[([^\]]+)\]\s*=(.*)$/);
    if (m) out[m[1].trim()] = m[2].trim();
  }
  return out;
}

/** 模板里时间/日期/可选槽的「有位置」的键，决定编辑器列出哪些固件图层。 */
export function layersFromConfig(config) {
  const time = TIME_PARTS.filter((part) =>
    Object.keys(config).some((k) => new RegExp(`^time_${part}(_high|_low)?_(pos|rect)$`).test(k)));
  const date = DATE_PARTS.filter((part) =>
    Object.keys(config).some((k) => new RegExp(`^[a-z_]+_date_${part}_(rect|font)$`).test(k)));
  const control = CONTROL_TYPES.filter((type) =>
    Object.keys(config).some((k) => k === `control_${type}_rect` || k === `control_${type}_icon`));
  return { time, date, control };
}

/**
 * @param {{entries: Array<{name:string,data:Uint8Array|Buffer}>}} args
 */
export function openTemplateFromEntries({ entries } = {}) {
  if (!Array.isArray(entries) || !entries.length) throw new Error("openTemplate: 需要 starter 的条目");
  const names = entries.map((e) => e.name);
  const infoText = textOf(entries, "info.json");
  let info = {};
  try { info = infoText ? JSON.parse(infoText) : {}; } catch { info = {}; }

  const layouts = [];
  for (const name of names) {
    const m = name.match(/^(watchface_(\d{3,4})x\2)\/config\.txt$/);
    if (m) {
      const raw = textOf(entries, name);
      const rawAod = textOf(entries, `${m[1]}/AODconfig.txt`);
      /* FX-2722（R-05）：对齐官方 template.ts:216 —— 空 config / AODconfig 条目不可读，拒绝打开。 */
      if (raw != null && raw.length === 0) throw new Error(`The template config at ${name} is unreadable.`);
      if (rawAod != null && rawAod.length === 0) throw new Error(`The template config at ${m[1]}/AODconfig.txt is unreadable.`);
      layouts.push({ dir: m[1], screen: Number(m[2]), config: parseConfig(raw) });
    }
  }
  if (!layouts.length) throw new Error("openTemplate: starter 里没有 watchface_*x*/config.txt");

  const primary = layouts.find((l) => l.screen !== 800) || layouts[0];
  const aodText = textOf(entries, `${primary.dir}/AODconfig.txt`);
  const derived = layersFromConfig(primary.config);

  const design = createDesignState({
    sourceLayouts: layouts.map(({dir,screen,config}) => ({
      dir,screen,config,aod:parseConfig(textOf(entries, dir + '/AODconfig.txt'))
    })),
    /* C-LINK 初次打开模板时样式表为空：有图层 ≠ 用户已经改过样式。
       否则 before/after 会把未编辑字模也重写，首次改色还会丢掉应有坐标差量。 */
    timeStyles: {},
    dateStyles: {},
    controlComplicationEnabled: Object.fromEntries(derived.control.map((type) => [type, true])),
    modeDesigns: { aod: { components: aodText ? [] : [] } },
  });

  return {
    design,
    template: {
      sourceTemplateId: String(info.o_template_id ?? ""),
      o_wf_ver: Number(info.o_wf_ver ?? 0),
      layouts: layouts.map(({ dir, screen }) => ({ dir, screen })),
      primaryScreen: primary.screen,
      hasAod: aodText !== null,
      layers: derived,
    },
  };
}
