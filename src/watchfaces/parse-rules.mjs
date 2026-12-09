/**
 * FX-248：解析规则（parse-rules）—— Web 端最底层解析/预览机制的**可配置化底座**。
 * ---------------------------------------------------------------------------
 * 背景（用户 2026-09-30 明确）：整个表盘解析与预览必须遵循一套"规则"，
 * 而且未来规则会更新，需要留接口供实时修改（按钮 / JSON），不要写死在代码里。
 *
 * 本模块管三件事：
 *   ① 默认规则（与恢复/预览代码的既定语义一致）
 *   ② 规则持久化（data-web/parse-rules.json，schema 校验）
 *   ③ 运行时读取（恢复器 / 预览 / 编辑器共用同一份规则）
 *
 * 规则项说明：
 *   backgroundIcon.enabled      —— 解析时把 `[background_icon]=recovered\group-XX\00.png`
 *                                   引用的黑底图**抠成透明底**并放到主目录（与 background.png 同层）
 *   backgroundIcon.outFile      —— 抠图输出文件名（主目录）
 *   backgroundIcon.blackThreshold —— RGB 各通道都 < 该值视为"黑"（抠掉的底色）
 *   backgroundIcon.edgeFeather  —— 边缘过渡系数（0~2，越大边缘越柔和）
 *   aodInject.enabled           —— AODconfig 末尾注入指针中心三行
 *   aodInject.refFile           —— 注入的图片引用（= 抠图输出文件）
 *   aodInject.centerPos         —— "auto" = 屏幕分辨率一半 {w/2,h/2}，或手写 "{x,y}"
 *   dateWeek.syncAllLanguages   —— week/month/day 引用**全语言同步**（中文/法文/日文…与英文一致）
 *   dateWeek.keepForeignKeys    —— 不删除任何语言族的 date/week 键（不再 KEEP_LANG 一刀切）
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";

export const PARSE_RULES_SCHEMA = "coros-parse-rules";

export const DEFAULT_PARSE_RULES = Object.freeze({
  schema: PARSE_RULES_SCHEMA,
  schemaVersion: 1,
  backgroundIcon: {
    enabled: true,
    outFile: "00.png",
    blackThreshold: 24,
    edgeFeather: 1,
  },
  aodInject: {
    enabled: true,
    keys: ["time_center_polygon_icon1", "time_center_polygon_icon2"],
    refFile: "00.png",
    centerPosKey: "time_center_pos",
    centerPos: "auto",
  },
  dateWeek: {
    syncAllLanguages: true,
    keepForeignKeys: true,
  },
});

const RULE_LANGUAGES = Object.freeze([
  "english", "chinese", "germany", "spanish", "french", "japanese",
  "thai", "polish", "chinese_tw", "portugal", "italian",
  "korean", "russian",   /* FX-324f：外部解析规则也要能命中韩语/俄语日期表 */
]);

/** 深合并 + 白名单过滤：外部 JSON 只能覆盖已知字段，杜绝注入未知键。 */
function sanitizeRules(input) {
  const src = input && typeof input === "object" ? input : {};
  const base = structuredClone(DEFAULT_PARSE_RULES);
  const pick = (obj, allow) => Object.fromEntries(
    allow.filter((k) => obj && typeof obj[k] === "object" && obj[k] !== null
      ? true : obj && obj[k] !== undefined).map((k) => [k, obj[k]])
  );
  for (const section of ["backgroundIcon", "aodInject", "dateWeek"]) {
    const allow = Object.keys(base[section]);
    for (const k of allow) {
      const v = src[section]?.[k];
      if (v === undefined) continue;
      if (k === "centerPos") base[section][k] = String(v);
      else if (typeof v === typeof base[section][k]) base[section][k] = v;
    }
  }
  return base;
}

/** 规则存储目录（默认 dataDir） */
let rulesFile = null;
export function setParseRulesFile(path) { rulesFile = path; }
function rulesPath() {
  return rulesFile || join(process.cwd(), "data-web", "parse-rules.json");
}

let activeRules = structuredClone(DEFAULT_PARSE_RULES);

/** 运行时替换规则（供恢复器/预览调用）；无效规则抛错。 */
export function setParseRules(rules) {
  if (!rules || rules.schema !== PARSE_RULES_SCHEMA) throw new TypeError("解析规则 schema 无效。");
  activeRules = sanitizeRules(rules);
  return activeRules;
}
export function currentParseRules() { return activeRules; }
export function resetParseRules() { activeRules = structuredClone(DEFAULT_PARSE_RULES); return activeRules; }

/** 从磁盘加载（不存在则写默认）；返回当前规则。 */
export function loadParseRules() {
  const p = rulesPath();
  try {
    if (existsSync(p)) {
      const raw = JSON.parse(readFileSync(p, "utf8"));
      if (raw && raw.schema === PARSE_RULES_SCHEMA) {
        activeRules = sanitizeRules(raw);
        return activeRules;
      }
    }
  } catch { /* 文件损坏/不可读 → 回退默认 */ }
  activeRules = structuredClone(DEFAULT_PARSE_RULES);
  saveParseRules(activeRules);
  return activeRules;
}

/** 持久化到磁盘。 */
export function saveParseRules(rules = activeRules) {
  const p = rulesPath();
  try { mkdirSync(dirname(p), { recursive: true }); } catch { /* 已存在 */ }
  writeFileSync(p, JSON.stringify(sanitizeRules(rules), null, 2), "utf8");
  activeRules = sanitizeRules(rules);
  return activeRules;
}

/** 编辑器/预览读取单条规则（带默认兜底）。 */
export function parseRule(section, key) {
  const v = activeRules?.[section]?.[key];
  return v === undefined ? DEFAULT_PARSE_RULES[section]?.[key] : v;
}

/** 全语言前缀清单（dateWeek.syncAllLanguages 用）。 */
export function ruleLanguages() { return [...RULE_LANGUAGES]; }

/** AOD 中心坐标：centerPos === "auto" → 取屏幕一半。 */
export function aodCenterPos(width, height) {
  const v = parseRule("aodInject", "centerPos");
  if (v && v !== "auto") {
    const m = /^\{\s*(-?\d+)\s*,\s*(-?\d+)\s*\}$/.exec(String(v).trim());
    if (m) return { x: Number(m[1]), y: Number(m[2]) };
  }
  return { x: Math.round(Number(width) / 2), y: Math.round(Number(height) / 2) };
}
