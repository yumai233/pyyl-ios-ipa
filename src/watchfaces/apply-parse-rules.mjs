/**
 * FX-248：解析规则应用器 —— 对**已有表盘 ZIP** 自动应用解析规则。
 * ---------------------------------------------------------------------------
 * 用户规则（2026-09-30）：
 *   "以后在解析的时候默认将 [background_icon]=recovered\group-XX\00.png 这行
 *    引入的这张 00.PNG 抠掉黑色背景成透明底，放到主目录（与 background.png 同层），
 *    并在 AODconfig 末尾加上 time_center_polygon_icon1/2 + time_center_pos={一半,一半}。"
 *
 * 本模块是纯函数：entries + readEntry → 新 ZIP 字节。编辑器「打开 / 导入」时
 * 惰性应用并持久化，保证解析/预览/保存都遵循同一套规则。
 */
import { writeZipDeflate, listZipEntries, readZipEntryBytes } from "../backup/ZipReader.mjs";
import { decodeConfigText, encodeConfigText, parseConfigLines, updateConfigValues } from "./EditorPack.mjs";
import { decodePng } from "./ThumbnailPng.mjs";
import { isBlackBacked, chromaKeyBlack, encodeCorosRgbaPng } from "../lib/coros-bin-recover.mjs";
import { currentParseRules, aodCenterPos, ruleLanguages } from "./parse-rules.mjs";

const RES_DIR = /^(watchface_\d+x\d+)\//;

/** 判断 background_icon 值是否为「恢复出来的单帧素材」引用（recovered\group-XX\00.png）。 */
/* FX-647（第二步）：**按次覆盖** backgroundIcon —— ZIP 导入时勾不勾、强度多大，
   只影响这一次转换，**不写回 parse-rules.json**（机型规则是长期设置）。
   探测（detectParseRuleNeeds）与执行（applyParseRulesToArchive）共用同一个解析入口，
   物理上不可能分叉；默认 null ⇒ 行为与改动前逐字节一致。 */
let bgOverride = null;
export function setBgMatteOverride(o) { bgOverride = o && typeof o === "object" ? o : null; }
export function bgMatteOverride() { return bgOverride ? { ...bgOverride } : null; }
/** FX-647：从请求 query 读「这次导入的抠图设置」并在同步执行后还原。
 *  bgMatte=1/0（不传=用机型规则）、bgThreshold=8..60、bgFeather=0..2。
 *  只影响这一次调用：try/finally 保证异常也不会把覆盖留给下一个请求。 */
/** FX-647：把 ZIP 里「会被抠的那张图」抽出来给前端做前后对比预览。
 *  只返回 background_icon 指向的 recovered/group-NN/00.png；找不到就空数组（前端不显示预览）。 */
export function extractBgCandidates(bytes) {
  const out = [];
  const names = listZipEntries(bytes).map((e) => e.name);
  const dirs = [...new Set(names.map((n) => (RES_DIR.exec(n) || [])[1]).filter(Boolean))];
  for (const dir of dirs) {
    const cfgName = `${dir}/config.txt`;
    if (!names.includes(cfgName)) continue;
    const cfg = readZipEntryBytes(bytes, cfgName);
    if (!cfg) continue;
    const { values } = parseConfigLines(decodeConfigText(cfg).text);
    const ref = values.get("background_icon");
    if (!ref || !isRecoveredIconRef(ref)) continue;
    const name = `${dir}/${String(ref).replace(/\\/g, "/")}`;
    const png = readZipEntryBytes(bytes, name);
    const dec = png ? decodePng(png) : null;
    if (!dec) continue;
    out.push({ dir, path: name, width: dec.width, height: dec.height,
      dataUrl: "data:image/png;base64," + Buffer.from(png).toString("base64") });
    break; // 预览只需要一张
  }
  return out;
}

export function withBgMatteFromQuery(url, fn) {
  const sp = url && url.searchParams ? url.searchParams : null;
  const prev = bgOverride;
  if (sp && (sp.get("bgMatte") === "0" || sp.get("bgMatte") === "1")) {
    bgOverride = {
      enabled: sp.get("bgMatte") === "1",
      blackThreshold: Math.min(60, Math.max(8, Number(sp.get("bgThreshold")) || 24)),
      edgeFeather: Math.min(2, Math.max(0, Number(sp.get("bgFeather")) || 0)),
    };
  }
  try { return fn(); } finally { bgOverride = prev; }
}

function effectiveRules(rulesArg) {
  const base = rulesArg || currentParseRules();
  if (!bgOverride) return base;
  return { ...base, backgroundIcon: { ...(base.backgroundIcon || {}), ...bgOverride } };
}

export function isRecoveredIconRef(value) {
  const v = String(value ?? "").trim();
  return /^recovered[\\/]group-\d{1,2}[\\/]00\.png$/i.test(v);
}

/** 探测某归档是否需要应用解析规则（纯函数，不写盘）。 */
/* FX-647：与 applyParseRulesToArchive 对齐，加第三参 rulesArg ——
   ZIP 导入时按次覆盖 backgroundIcon（勾选/强度/羽化），不写回机型规则文件。
   两个函数必须用**同一份** rules，否则“探测说会抠、实际没抠”（或反之）。 */
export function detectParseRuleNeeds(entries, readEntry, rulesArg = null) {
  const files = (entries || []).map((e) => (typeof e === "string" ? { name: e } : e)).filter((e) => e?.name && !e.name.endsWith("/"));
  const dirs = [...new Set(files.map((e) => (RES_DIR.exec(e.name) || [])[1]).filter(Boolean))];
  const out = { backgroundCut: false, aodInject: false, dirs: [] };
  const rules = effectiveRules(rulesArg);
  for (const dir of dirs) {
    const cfgRaw = files.find((f) => f.name === `${dir}/config.txt`);
    if (!cfgRaw) continue;
    const cfgBytes = readEntry(cfgRaw.name);
    if (!cfgBytes) continue;
    const { text } = decodeConfigText(cfgBytes);
    const { values } = parseConfigLines(text);   // values 是 Map
    const bgRef = values.get("background_icon");
    let hasCut = false;
    if (rules.backgroundIcon.enabled !== false && isRecoveredIconRef(bgRef)) {
      const png = readEntry(`${dir}/${String(bgRef).replace(/\\/g, "/")}`);
      const decoded = png ? decodePng(png) : null;
      if (decoded && isBlackBacked(decoded.rgba, decoded.width, decoded.height, Number(rules.backgroundIcon.blackThreshold ?? 24))) {
        hasCut = true;
      }
    }
    const aodRaw = files.find((f) => f.name === `${dir}/AODconfig.txt`);
    let hasAod = false;
    if (aodRaw) {
      const aodBytes = readEntry(aodRaw.name);
      if (aodBytes) {
        const av = parseConfigLines(decodeConfigText(aodBytes).text).values;
        if (rules.aodInject.enabled !== false && hasCut && !av.has(rules.aodInject.centerPosKey)) hasAod = true;
      }
    }
    if (hasCut || hasAod) {
      out.dirs.push(dir);
      if (hasCut) out.backgroundCut = true;
      if (hasAod) out.aodInject = true;
    }
  }
  return out;
}

/**
 * FX-248：date/week 全语言补全 —— 坏包（config 缺 week/部分语言 date 键）按英文种子补齐。
 * 语义：week/month/day 键对（font/rect）在所有语言族与英文同步；无任何 week 时用 date_day 兜底。
 * 返回 null = 无需改动；否则返回新的 config 文本。
 */
export function repairDateWeekConfig(configText, codec = null, rulesArg = null) {
  const rules = effectiveRules(rulesArg);
  if (rules.dateWeek?.syncAllLanguages === false) return null;
  const LANGS = ruleLanguages();
  const { values } = parseConfigLines(configText);
  const seedOf = (kind) => {
    for (const lang of LANGS) {
      const f = values.get(`${lang}_date_${kind}_font`);
      const r = values.get(`${lang}_date_${kind}_rect`);
      if (f && r) return { font: f, rect: r };
    }
    return null;
  };
  const weekSeed = seedOf("week") || seedOf("day");
  const daySeed = seedOf("day");
  const monthSeed = seedOf("month") || daySeed;
  const updates = {};
  if (weekSeed) for (const lang of LANGS) {
    if (!values.has(`${lang}_date_week_font`)) updates[`${lang}_date_week_font`] = weekSeed.font;
    if (!values.has(`${lang}_date_week_rect`)) updates[`${lang}_date_week_rect`] = weekSeed.rect;
  }
  if (daySeed) for (const lang of LANGS) {
    if (!values.has(`${lang}_date_day_font`)) updates[`${lang}_date_day_font`] = daySeed.font;
    if (!values.has(`${lang}_date_day_rect`)) updates[`${lang}_date_day_rect`] = daySeed.rect;
  }
  if (monthSeed) for (const lang of LANGS) {
    if (!values.has(`${lang}_date_month_font`)) updates[`${lang}_date_month_font`] = monthSeed.font;
    if (!values.has(`${lang}_date_month_rect`)) updates[`${lang}_date_month_rect`] = monthSeed.rect;
  }
  if (!Object.keys(updates).length) return null;
  const next = updateConfigValues(configText, updates);
  return encodeConfigText(next.text, codec);
}

/**
 * 对 ZIP 字节应用解析规则。返回 { zip, changed:[], notes:[] }。
 * 只处理检测到的情况（抠图 + AOD 注入），绝不改动无关条目。
 */
export function applyParseRulesToArchive(bytes, rulesArg = null) {
  const rules = effectiveRules(rulesArg);
  const files = [];
  const seen = new Set();
  /* 需要随机读 → 先整体展开（表盘包通常 <10MB） */
  {
    const entries = listZipEntries(bytes);
    for (const e of entries) {
      if (e.name.endsWith("/") || seen.has(e.name)) continue;
      seen.add(e.name);
      files.push({ name: e.name, data: readZipEntryBytes(bytes, e.name) });
    }
  }
  const notes = [];
  const changed = [];
  const fileMap = new Map(files.map((f) => [f.name, f.data]));
  const dirs = [...new Set(files.map((f) => (RES_DIR.exec(f.name) || [])[1]).filter(Boolean))];

  for (const dir of dirs) {
    const dims = RES_DIR.exec(files.find((f) => f.name.startsWith(dir))?.name || "");
    const w = Number(dims?.[2] || 390);
    const h = Number(dims?.[3] || w);
    const cfgName = `${dir}/config.txt`;
    const aodName = `${dir}/AODconfig.txt`;
    const cfgBytes = fileMap.get(cfgName);
    let cutOut = null, outFile = "00.png", bgRef = "";
    if (cfgBytes) {
      const { text, codec } = decodeConfigText(cfgBytes);
      const { values } = parseConfigLines(text);   // values 是 Map
      bgRef = String(values.get("background_icon") || "").trim();
      if (rules.backgroundIcon.enabled !== false && isRecoveredIconRef(bgRef)) {
        const srcPath = `${dir}/${bgRef.replace(/\\/g, "/")}`;
        const png = fileMap.get(srcPath);
        const decoded = png ? decodePng(png) : null;
        if (decoded && isBlackBacked(decoded.rgba, decoded.width, decoded.height, Number(rules.backgroundIcon.blackThreshold ?? 24))) {
          const cut = chromaKeyBlack(decoded.rgba, decoded.width, decoded.height,
            Number(rules.backgroundIcon.blackThreshold ?? 24), Number(rules.backgroundIcon.edgeFeather ?? 1));
          outFile = String(rules.backgroundIcon.outFile || "00.png");
          cutOut = encodeCorosRgbaPng(decoded.width, decoded.height, cut);
          /* 主目录生成透明底图（与 background.png 同层） */
          if (!fileMap.has(`${dir}/${outFile}`)) {
            fileMap.set(`${dir}/${outFile}`, cutOut);
            changed.push(`${dir}/${outFile}`);
          }
          /* background_icon 改为指向主目录透明图（bg_color 黑底 + 透明主体 = 原视觉，去掉黑块） */
          if (values.get("background_icon") !== outFile) {
            const next = updateConfigValues(text, { background_icon: outFile });
            fileMap.set(cfgName, encodeConfigText(next.text, codec));
            changed.push(`${cfgName}:background_icon→${outFile}`);
          }
          notes.push(`${dir}：background_icon ${bgRef} → 已抠黑底，主目录生成 ${outFile}`);
        }
      }
    }
    /* FX-248：date/week 全语言补全（坏包 config 缺 week/部分语言 date 键时按英文种子同步） */
    if (cfgBytes && rules.dateWeek?.syncAllLanguages !== false) {
      try {
        const { text: t2, codec: c2 } = decodeConfigText(cfgBytes);
        const repaired = repairDateWeekConfig(t2, c2);
        if (repaired && repaired !== t2) {
          fileMap.set(cfgName, repaired);
          changed.push(`${cfgName}:date/week 全语言补全`);
          notes.push(`${dir}：config 按英文种子补全全语言 date/week 键`);
        }
      } catch (dwErr) { console.warn("[parse-rules] dateWeek repair failed:", dwErr?.message || dwErr); }
    }
    /* AOD 注入：只有「已抠出透明图」且 AODconfig 还没有 time_center_pos 时才追加 */
    const aodBytes = fileMap.get(aodName);
    if (aodBytes && cutOut && rules.aodInject.enabled !== false) {
      const { text, codec } = decodeConfigText(aodBytes);
      const av = parseConfigLines(text).values;   // values 是 Map
      if (!av.has(rules.aodInject.centerPosKey)) {
        const keys = rules.aodInject.keys || ["time_center_polygon_icon1", "time_center_polygon_icon2"];
        const ref = rules.aodInject.refFile || outFile;
        const center = aodCenterPos(w, h);
        const add = keys.map((k) => `[${k}]=${ref}`).join("\n") + `\n[${rules.aodInject.centerPosKey}]={${center.x},${center.y}}\n`;
        fileMap.set(aodName, encodeConfigText(text.replace(/\s*$/, "\n") + add, codec));
        changed.push(`${aodName}:+${keys.length}行 AOD 指针中心注入`);
        notes.push(`${dir}：AODconfig 末尾注入 time_center_polygon_icon1/2 + ${rules.aodInject.centerPosKey}={${center.x},${center.y}}`);
      }
    }
  }
  const outFiles = [...fileMap.entries()].map(([name, data]) => ({ name, data }));
  return { zip: writeZipDeflate(outFiles), changed, notes };
}