/**
 * FX-122：自检规则目录（数据驱动）。
 *
 * 新增表盘类型 / 规格 / 规则 = 往 `RULE_CATALOG` 里加一个对象，**主流程零改动**。
 * 每条规则的取证来源写在 `source` 字段 —— 规则必须有出处，不是拍脑袋定的。
 *
 * check(ctx) 返回 Finding 草稿数组：
 *   { path, field?, line?, message, howToFix?, fix? }
 * ruleId / severity / category / title 由引擎补齐（severity 可被配置覆盖）。
 *
 * fix = { kind:"auto"|"manual", fixId, label, params }
 *   auto 的 fixId 在 SelfCheckFixes.mjs 实现；manual 只给 howToFix 文案。
 */
import { looksLikeImage } from "../shared/ImageSize.mjs";

const ZIP_MAX_BYTES = 512 * 1024 * 1024;
const MANUAL_RESIZE = "打开「机型适配」选择目标机型重跑一次转换（图片缩放必须在浏览器 Canvas 完成，服务端不做图像运算）";

/** 解析值里的坐标 / 矩形，返回超出屏幕的坐标分量描述 */
function coordsOutOfScreen(value, size) {
  if (!size || !value) return null;
  const str = String(value);
  const rect = str.match(/\{(-?\d+),(-?\d+),(-?\d+),(-?\d+)/);
  const pos = str.match(/^\{(-?\d+),(-?\d+)\}$/);
  if (rect) {
    const n = rect.slice(1, 5).map(Number);
    const bad = [];
    if (n[0] > size.w || n[2] > size.w) bad.push(`x=${Math.max(n[0], n[2])}`);
    if (n[1] > size.h || n[3] > size.h) bad.push(`y=${Math.max(n[1], n[3])}`);
    return bad.length ? `矩形 ${str} 超出屏幕 ${size.w}×${size.h}（${bad.join("、")}）` : null;
  }
  if (pos) {
    const [x, y] = [Number(pos[1]), Number(pos[2])];
    const bad = [];
    if (x > size.w) bad.push(`x=${x}`);
    if (y > size.h) bad.push(`y=${y}`);
    return bad.length ? `坐标 ${str} 超出屏幕 ${size.w}×${size.h}（${bad.join("、")}）` : null;
  }
  return null;
}

/** 主分辨率目录（自检的作用域）：目标机型目录若**包里真的存在**就用它，否则用包里第一个。
    ⚠ 不能用"目标机型目录"硬判 —— 目标目录缺失时（本身就是 RES_DIR_MISSING 的场景），
    拿它的边长去量包里现有目录的图，会把 390 的包按 240 判成满屏超限（实测踩过）。 */
function scopeDir(ctx) {
  if (ctx.targetDir && ctx.resDirs.includes(ctx.targetDir)) return ctx.targetDir;
  return ctx.resDirs[0] || ctx.targetDir || null;
}

/** 由目录名推导屏幕尺寸（正方形屏；非正方形返回 null，不猜） */
function sizeOfDir(dir) {
  const m = String(dir || "").match(/^watchface_(\d+)x(\d+)$/);
  if (!m) return null;
  return { w: Number(m[1]), h: Number(m[2]) };
}

export const DEFAULT_RULE_CONFIG = {
  version: 1,
  blockOnError: false,          // 默认不阻断发布（FX-121 契约：不替用户做不可恢复的决定）
  thresholds: { zipMaxBytes: ZIP_MAX_BYTES },
  rules: {},                    // { [ruleId]: { enabled?:boolean, severity?:"error"|"warn"|"info" } }
};

/** 合并用户配置与默认配置（纯函数） */
export function resolveRuleConfig(user) {
  const rules = {};
  for (const [id, v] of Object.entries(user?.rules || {})) {
    if (v && typeof v === "object") rules[id] = { enabled: v.enabled !== false, severity: v.severity || null };
  }
  return {
    version: 1,
    blockOnError: user?.blockOnError === true,
    thresholds: { ...DEFAULT_RULE_CONFIG.thresholds, ...(user?.thresholds || {}) },
    rules,
  };
}

export const RULE_CATALOG = [
  /* ---------------- 打包 ---------------- */
  {
    id: "ARCHIVE_ZIP_UNREADABLE", category: "打包", severity: "error", scope: "archive",
    title: "归档无法解析", source: "ZipReader",
    check: () => [],   // 引擎在解析失败时直接产出，这里保留条目以便配置与文档一致
  },
  {
    id: "ZIP_TOO_LARGE", category: "打包", severity: "error", scope: "archive",
    title: "归档体积超限", source: "server.mjs 上传上限 512MB",
    check: (ctx) => {
      const max = ZIP_MAX_BYTES;
      if (ctx.bytesLength <= max) return [];
      return [{
        path: "", pathLabel: "整个 ZIP",
        message: `归档 ${(ctx.bytesLength / 1048576).toFixed(1)}MB，超过 512MB 上传上限`,
        howToFix: "删掉未使用的分辨率目录或压缩素材后重新打包。",
      }];
    },
  },
  {
    id: "ZIP_METHOD_STORED", category: "打包", severity: "warn", scope: "archive",
    title: "打包方式与官方不同构（stored）", source: "FX-104 取证：官包 method=8 deflate",
    check: (ctx) => {
      /* 只查"压得动"的条目：小于 512B 的图片往往 deflate 后反而变大，
         zlib 会退回 stored —— 那是正常优化，不是不同构（否则小图标会大面积误报）。 */
      const stored = ctx.entries.filter((e) => e.method === 0 && (e.size || 0) >= 512 && /\.(png|jpe?g|txt|json)$/i.test(e.name));
      if (!stored.length) return [];
      return [{
        path: `${stored[0].name} 等 ${stored.length} 个条目`,
        message: `${stored.length} 个条目以 stored(0) 打包；COROS 官方与 CorosLink 产物都是 deflate(8)，不同构可能导致安装失败`,
        howToFix: "让本工具重新打包一次即可（repack 一律用 deflate）。",
        fix: { kind: "auto", fixId: "repack-deflate", label: "重新打包为 deflate" },
      }];
    },
  },
  {
    id: "ASSET_ENTRY_UNSAFE", category: "资源", severity: "error", scope: "archive",
    title: "包含不安全的条目路径", source: "repackArchive 过滤规则 / FX-21 路径白名单",
    check: (ctx) => {
      /* ⚠ 目录条目（以 / 结尾）是 ZIP 的正常结构，不是"不安全路径" —— 实测把它算进去
         会让每个由编辑器导出的 .dat/.zip 都误报一条。只报真正的危险项。 */
      const bad = ctx.entries.filter((e) => {
        const n = String(e.name || "");
        if (!n || n.endsWith("/")) return false;
        return n.startsWith("/") || n.includes("../") || n.includes("..\\");
      });
      if (!bad.length) return [];
      return [{
        path: bad.map((e) => e.name).slice(0, 5).join("、"),
        message: `包含 ${bad.length} 个不安全条目（空名 / 绝对路径 / 含 ..）`,
        howToFix: "这些条目不会被发布，但建议从源包里清掉再重新导出。",
        fix: { kind: "auto", fixId: "drop-unsafe-entries", label: "剔除不安全条目" },
      }];
    },
  },

  {
    /* 混淆/加密产物：内容本身读不懂（图片头部是随机数据、文件名是乱码）。
       实测若不拦，单个包会刷出 20 条"图片超屏 3.5 亿像素"这类纯噪音。
       只报一条总纲，并明确告诉用户"先复原再自检"。 */
    id: "ARCHIVE_OBFUSCATED", category: "打包", severity: "error", scope: "archive",
    title: "归档是混淆/加密产物，内容无法解析", source: "FX-62/75 混淆链路；server 的 CONVERT_OBFUSCATED_SOURCE 同口径",
    check: (ctx) => {
      const imgs = ctx.entries.filter((e) => /\.(png|jpe?g)$/i.test(e.name));
      if (imgs.length < 10) return [];
      let bad = 0;
      for (const e of imgs) if (!ctx.image(e.name)) bad += 1;
      if (!(bad >= 5 && bad / imgs.length > 0.1)) return [];
      return [{
        path: `${imgs.length} 张图片中 ${bad} 张无法解析`,
        message: `这个归档看起来已经过混淆/加密处理（${bad}/${imgs.length} 张图片头部不可读），无法做内容级自检`,
        howToFix: "先在「混淆工具」里复原成干净原包，再回到这里自检。混淆产物本身用于发布，不需要通过内容自检。",
      }];
    },
  },

  /* ---------------- info.json ---------------- */
  {
    id: "INFO_MISSING", category: "配置", severity: "error", scope: "archive",
    title: "缺少 info.json", source: "extractMetadata",
    check: (ctx) => (ctx.byName.has("info.json") ? [] : [{
      path: "info.json",
      message: "归档缺少 info.json 清单，无法发布",
      howToFix: "用表盘编辑器重新导出，或从原始表盘包里取回 info.json。",
    }]),
  },
  {
    id: "INFO_JSON_INVALID", category: "配置", severity: "error", scope: "archive",
    title: "info.json 不是合法 JSON", source: "extractMetadata",
    check: (ctx) => {
      const e = ctx.byName.get("info.json");
      if (!e) return [];
      try { JSON.parse(Buffer.from(e.data).toString("utf8")); return []; }
      catch (error) {
        return [{ path: "info.json", message: `info.json 解析失败：${error.message}`, howToFix: "修正 JSON 语法（常见是尾逗号或 BOM），或用表盘编辑器重新生成。" }];
      }
    },
  },
  {
    id: "INFO_TEMPLATE_ID_MISSING", category: "配置", severity: "error", scope: "archive",
    title: "缺少合法 o_template_id", source: "extractMetadata / FX-99",
    check: (ctx) => {
      const e = ctx.byName.get("info.json");
      if (!e) return [];
      let m = null;
      try { m = JSON.parse(Buffer.from(e.data).toString("utf8")); } catch { return []; }
      const id = m?.o_template_id ?? m?.oTemplateId ?? m?.src_template_id ?? m?.srcTemplateId;
      if (id != null && /^\d{1,20}$/.test(String(id).trim())) return [];
      return [{
        path: "info.json", field: "o_template_id",
        message: `info.json 的 o_template_id 缺失或非法（当前：${id == null ? "不存在" : String(id)}）`,
        howToFix: "需要回填源模板 ID：可从原分享链接或表盘库记录里取回，或让本工具用「源模板 ID 回退」修复。",
      }];
    },
  },
  {
    id: "INFO_DIY_VERSION_INVALID", category: "配置", severity: "error", scope: "archive",
    title: "o_diy_version 非法", source: "extractMetadata（必须 ≥1）",
    check: (ctx) => {
      const e = ctx.byName.get("info.json");
      if (!e) return [];
      let m = null;
      try { m = JSON.parse(Buffer.from(e.data).toString("utf8")); } catch { return []; }
      const v = Number(m?.o_diy_version ?? m?.oDiyVersion ?? 1);
      if (Number.isInteger(v) && v >= 1) return [];
      return [{
        path: "info.json", field: "o_diy_version",
        message: `o_diy_version = ${v}，规范要求 ≥1 的整数`,
        howToFix: "改为 1（DIY 表盘的标准值）。",
        fix: { kind: "auto", fixId: "set-diy-version", label: "改为 1", params: { value: 1 } },
      }];
    },
  },
  {
    id: "INFO_WF_VER_OUT_OF_RANGE", category: "配置", severity: "error", scope: "archive",
    title: "o_wf_ver 超出范围", source: "extractMetadata（0–999）",
    check: (ctx) => {
      const e = ctx.byName.get("info.json");
      if (!e) return [];
      let m = null;
      try { m = JSON.parse(Buffer.from(e.data).toString("utf8")); } catch { return []; }
      const v = Number(m?.o_wf_ver ?? m?.oWfVer ?? 0);
      if (Number.isInteger(v) && v >= 0 && v <= 999) return [];
      return [{
        path: "info.json", field: "o_wf_ver",
        message: `o_wf_ver = ${v}，超出 0–999 允许范围`,
        howToFix: "夹取到 0–999 范围内。",
        fix: { kind: "auto", fixId: "clamp-wf-ver", label: "夹取到合法范围", params: { value: Math.min(999, Math.max(0, Number.isFinite(v) ? Math.trunc(v) : 0)) } },
      }];
    },
  },

  /* ---------------- 预览 ---------------- */
  {
    id: "PREVIEW_MISSING", category: "预览", severity: "error", scope: "archive", skipWhenObfuscated: true,
    title: "缺少 watchface_customize.png", source: "规范 3.1（定制页预览图必需）",
    check: (ctx) => (ctx.byName.has("watchface_customize.png") ? [] : [{
      path: "watchface_customize.png",
      message: "缺少预览图 watchface_customize.png，分享页/定制页会没有图",
      howToFix: "在表盘编辑器里导出一张预览图放进 ZIP 根目录（通常等于主分辨率尺寸）。",
    }]),
  },
  /* ---------------- 分辨率 / 尺寸 ---------------- */
  {
    id: "RES_DIR_MISSING", category: "尺寸", severity: "error", scope: "archive",
    title: "缺少目标机型所需的分辨率目录", source: "FX-106b 自检 A / FX-68",
    check: (ctx) => {
      if (!ctx.firmwareType || ctx.compat?.ok !== false) return [];
      return [{
        path: `watchface_${ctx.compat.required}/`,
        message: `目标机型需要 watchface_${ctx.compat.required}，包内只有 ${ctx.resDirs.join("、") || "（无）"}`,
        howToFix: "用「机型适配 / 一键分辨率转换」把现有分辨率转换出目标目录。",
      }];
    },
  },
  {
    id: "RES_DIR_UNKNOWN", category: "尺寸", severity: "warn", scope: "archive",
    title: "机型分辨率未登记，无法做兼容性自检", source: "FX-69（分辨率未核实的条目不做错误判定）",
    check: (ctx) => {
      if (ctx.compat?.ok !== null || !ctx.firmwareType) return [];
      return [{
        path: "",
        message: `机型 ${ctx.firmwareType} 的分辨率未登记，无法判断目录是否匹配`,
        howToFix: "在设置里确认该机型的屏幕分辨率；或直接选择目标分辨率目录转换。",
      }];
    },
  },
  {
    id: "IMAGE_OVER_SCREEN", category: "尺寸", severity: "error", scope: "resdir", skipWhenObfuscated: true,
    title: "图片尺寸超过目标屏幕", source: "FX-112 铁律：任何图片任何一边不得超屏",
    check: (ctx) => {
      const dir = scopeDir(ctx);
      const size = sizeOfDir(dir);
      if (!dir || !size) return [];
      const cap = Math.max(size.w, size.h);
      const hits = [];
      for (const e of ctx.entries) {
        if (!e.name.startsWith(`${dir}/`) || !/\.(png|jpe?g)$/i.test(e.name)) continue;
        const img = ctx.image(e.name);
        if (!img) continue;
        const over = Math.max(img.width, img.height) - cap;
        if (over <= 0) continue;
        hits.push({ name: e.name, w: img.width, h: img.height, over });
      }
      if (!hits.length) return [];
      /* 同一个子目录里往往是整批精灵图一起超 1px（FX-112 的典型场景）——
         逐张报会在一个包里刷出 20 条一模一样的错误。按目录归并：≤3 张逐条列，>3 张合并成一条汇总。 */
      const groups = new Map();
      for (const h of hits) {
        const dirPath = h.name.slice(0, h.name.lastIndexOf("/") + 1);
        if (!groups.has(dirPath)) groups.set(dirPath, []);
        groups.get(dirPath).push(h);
      }
      const out = [];
      const single = (h) => ({
        path: h.name,
        message: `${h.w}×${h.h}：任一边不得超过 ${cap}（超过 ${h.over}px）`,
        howToFix: `等比收口到不超过 ${cap}×${cap}。${MANUAL_RESIZE}`,
        fix: { kind: "manual", label: "去机型适配重跑转换" },
      });
      for (const [dirPath, list] of groups) {
        if (list.length <= 3) { list.forEach((h) => out.push(single(h))); continue; }
        const worst = list.reduce((a, b) => (Math.max(b.w, b.h) > Math.max(a.w, a.h) ? b : a));
        out.push({
          path: `${dirPath}（${list.length} 张）`,
          message: `该目录有 ${list.length} 张图片超过 ${cap}：最大 ${worst.w}×${worst.h}（超出 ${worst.over}px）。示例：${list.slice(0, 3).map((x) => `${x.name.split("/").pop()} ${x.w}×${x.h}`).join("、")}`,
          howToFix: `把这些图片等比收口到不超过 ${cap}×${cap}。${MANUAL_RESIZE}`,
          fix: { kind: "manual", label: "去机型适配重跑转换" },
        });
      }
      return out.slice(0, 12);
    },
  },
  {
    id: "BG_SIZE_MISMATCH", category: "尺寸", severity: "warn", scope: "resdir", skipWhenObfuscated: true,
    title: "背景图尺寸不等于目标屏幕", source: "FX-112 / 同尺寸规范化修复",
    check: (ctx) => {
      const dir = scopeDir(ctx);
      const size = sizeOfDir(dir);
      if (!dir || !size) return [];
      const cfg = ctx.config(dir, "config.txt");
      if (!cfg) return [];
      const line = cfg.parsed.lines.find((l) => l.key === "background_icon");
      if (!line) return [];
      const ref = String(line.value).trim().replace(/\\/g, "/");
      const name = `${dir}/${ref}`;
      const img = ctx.image(name);
      if (!img || (img.width === size.w && img.height === size.h)) return [];
      return [{
        path: cfg.name, field: "background_icon", line: cfg.parsed.lines.indexOf(line) + 1,
        message: `背景图 ${ref} 实际 ${img.width}×${img.height}，应为 ${size.w}×${size.h}`,
        howToFix: `把背景图导出为 ${size.w}×${size.h}。${MANUAL_RESIZE}`,
        fix: { kind: "manual", label: "去机型适配重跑转换" },
      }];
    },
  },
  {
    id: "IMAGE_DECODE_FAILED", category: "资源", severity: "error", scope: "resdir", skipWhenObfuscated: true,
    title: "图片无法解析（可能损坏）", source: "FX-114 黑屏根因：素材加载失败不重绘",
    check: (ctx) => {
      const dir = scopeDir(ctx);
      if (!dir) return [];
      const hits = [];
      for (const e of ctx.entries) {
        if (!e.name.startsWith(`${dir}/`) || !looksLikeImage(e.name)) continue;
        if (!ctx.image(e.name)) hits.push(e.name);
      }
      if (!hits.length) return [];
      /* 同目录整批坏图合并成一条（实测一个包能刷出 20+ 条同因错误） */
      const groups = new Map();
      for (const n of hits) {
        const dirPath = n.slice(0, n.lastIndexOf("/") + 1);
        if (!groups.has(dirPath)) groups.set(dirPath, []);
        groups.get(dirPath).push(n);
      }
      const out = [];
      for (const [dirPath, list] of groups) {
        if (list.length <= 3) {
          list.forEach((n) => out.push({ path: n, message: "无法读取图片头部（文件损坏，或该文件其实不是 PNG/JPEG）", howToFix: "重新导出这张图；预览/实机遇到它会直接黑屏或元素缺失。" }));
        } else {
          out.push({
            path: `${dirPath}（${list.length} 张）`,
            message: `该目录有 ${list.length} 张图片无法解析。示例：${list.slice(0, 3).map((x) => x.split("/").pop()).join("、")}`,
            howToFix: "重新导出这些图片；若这些图来自第三方工具，请确认没有对素材做加密/改名处理。",
          });
        }
      }
      return out.slice(0, 8);
    },
  },
  {
    id: "IMAGE_FORMAT_UNSUPPORTED", category: "资源", severity: "warn", scope: "resdir", skipWhenObfuscated: true,
    title: "使用了官方不常见的图片格式", source: "FaceScene 素材口径（png/jpg/jpeg）",
    check: (ctx) => {
      const dir = scopeDir(ctx);
      if (!dir) return [];
      const out = [];
      for (const e of ctx.entries) {
        if (!e.name.startsWith(`${dir}/`) || /\.(png|jpe?g)$/i.test(e.name)) continue;
        if (/\.(webp|bmp|gif)$/i.test(e.name)) out.push({ path: e.name, message: "格式为 webp/bmp/gif，表盘固件通常只认 PNG/JPG", howToFix: "转成 PNG 后替换，并同步改 config 里的引用名。" });
        if (out.length >= 10) break;
      }
      return out;
    },
  },

  /* ---------------- config ---------------- */
  {
    id: "CONFIG_MISSING", category: "配置", severity: "error", scope: "resdir",
    title: "目标分辨率目录缺少 config.txt", source: "FX-106b 自检 B",
    check: (ctx) => {
      const dir = scopeDir(ctx);
      if (!dir || ctx.byName.has(`${dir}/config.txt`)) return [];
      return [{ path: `${dir}/config.txt`, message: `${dir}/ 缺少 config.txt，手表无法渲染表盘`, howToFix: "从同表盘的其它分辨率目录复制一份，再按目标尺寸缩放坐标（用「机型适配」完成）。" }];
    },
  },
  {
    id: "CONFIG_EMPTY", category: "配置", severity: "error", scope: "resdir",
    title: "config.txt 内容为空", source: "FX-106b 自检 B",
    check: (ctx) => {
      const dir = scopeDir(ctx);
      if (!dir) return [];
      const cfg = ctx.config(dir, "config.txt");
      if (!cfg || String(cfg.text).trim()) return [];
      return [{ path: `${dir}/config.txt`, message: "config.txt 是空文件", howToFix: "补回配置内容（可从原始包或表盘编辑器导出）。" }];
    },
  },
  {
    id: "CONFIG_ENCODING_AMBIGUOUS", category: "配置", severity: "warn", scope: "resdir", skipWhenObfuscated: true,
    title: "config 编码落到兜底，可能有乱码", source: "FX-83（官方 GBK / CorosLink UTF-8）",
    check: (ctx) => {
      const dir = scopeDir(ctx);
      if (!dir) return [];
      const out = [];
      for (const file of ctx.configFiles(dir)) {
        const cfg = ctx.config(dir, file);
        if (cfg?.codec === "latin1") out.push({ path: cfg.name, message: `${file} 既不是合法 UTF-8 也不是 GB18030，已按 latin1 兜底解析，中文可能乱码`, howToFix: "把配置另存为 UTF-8 或 GBK；修改请走表盘编辑器（字节层改写，不会二次转码）。" });
      }
      return out;
    },
  },
  {
    id: "ASSET_MISSING_REF", category: "资源", severity: "error", scope: "config", skipWhenObfuscated: true,
    title: "config 引用了包里不存在的资源", source: "FX-106b 自检 C / 真实归档",
    check: (ctx) => {
      const dir = scopeDir(ctx);
      if (!dir) return [];
      const out = [];
      for (const file of ctx.configFiles(dir)) {
        const cfg = ctx.config(dir, file);
        if (!cfg) continue;
        cfg.parsed.lines.forEach((line, i) => {
          if (!line.key) return;
          const v = String(line.value ?? "").trim().replace(/^\\+/, "");
          if (!v || !/\.(png|jpe?g)$/i.test(v)) return;   // 只检查图片引用
          if (ctx.refExists(dir, v)) return;
          out.push({
            path: cfg.name, field: line.key, line: i + 1,
            message: `第 ${i + 1} 行 [${line.key}]=${v}，但包里找不到这个资源`,
            howToFix: `把 ${v} 补进 ${dir}/ 目录，或者删掉这一行（删除后该元素不再显示）。`,
            fix: { kind: "auto", fixId: "drop-config-line", label: "删除该引用行", params: { dir, file, line: i + 1 } },
          });
        });
      }
      return out.slice(0, 30);
    },
  },
  {
    id: "COORD_OUT_OF_SCREEN", category: "配置", severity: "warn", scope: "config", skipWhenObfuscated: true,
    title: "坐标/矩形超出屏幕范围", source: "FX-86 CorosLink 语义对齐（元素落在屏幕外）",
    check: (ctx) => {
      const dir = scopeDir(ctx);
      const size = sizeOfDir(dir);
      if (!dir || !size) return [];
      const out = [];
      for (const file of ctx.configFiles(dir)) {
        const cfg = ctx.config(dir, file);
        if (!cfg) continue;
        cfg.parsed.lines.forEach((line, i) => {
          if (!line.key || !/(_pos|_rect)$/.test(line.key)) return;
          const bad = coordsOutOfScreen(line.value, size);
          if (!bad) return;
          out.push({ path: cfg.name, field: line.key, line: i + 1, message: `第 ${i + 1} 行 [${line.key}] ${bad}`, howToFix: `把这个坐标改回 ${size.w}×${size.h} 范围内（用表盘编辑器拖动定位最直观）。` });
        });
      }
      return out.slice(0, 20);
    },
  },

  /* ---------------- 兼容 / 息屏 ---------------- */
  {
    id: "ASSET_ORPHAN_ROOT", category: "资源", severity: "warn", scope: "resdir", skipWhenObfuscated: true,
    title: "主目录根级存在未被 config 引用的图片", source: "FX-105 取证 / FX-121 改为默认保留",
    check: (ctx) => {
      const report = ctx.removableReport();
      const dir = scopeDir(ctx);
      const list = report.orphan.filter((o) => !dir || o.dir === dir);
      if (!list.length) return [];
      return [{
        path: list.map((o) => o.name).slice(0, 5).join("、"),
        message: `${list.length} 个根级图片没有被 config.txt 引用（可能是息屏专用或历史残留）`,
        howToFix: "默认保留不动。若确认无用且担心老机型兼容性，可在确认后剔除。",
        fix: { kind: "auto", fixId: "strip-orphan", label: "剔除未引用图片", params: { names: list.map((o) => o.name) } },
      }];
    },
  },
  {
    id: "AOD_PRESENT", category: "兼容", severity: "info", scope: "resdir", skipWhenObfuscated: true,
    title: "携带息屏（AOD）配置", source: "FX-121：默认完整保留，不是错误",
    check: (ctx) => {
      const report = ctx.removableReport();
      if (!report.aod.length) return [];
      const a = report.aod[0];
      return [{
        path: a.name,
        message: `息屏显示已完整保留：${a.dir} 的 AODconfig.txt（${a.lines} 行）${a.assets.length ? ` + 专用素材 ${a.assets.map((x) => x.split("/").pop()).join("、")}` : ""}`,
        howToFix: "无需处理。仅当目标机型确实装不上时，再选择移除息屏元素。",
        fix: { kind: "auto", fixId: "strip-aod", label: "移除息屏元素（需确认）", params: { names: [a.name, ...a.assets] } },
      }];
    },
  },
  {
    id: "RECOVERY_DIR_PRESENT", category: "兼容", severity: "info", scope: "archive",
    title: "携带 recovery/ 调试目录", source: "FX-121：官方可安装包没有，默认保留",
    check: (ctx) => {
      const list = ctx.removableReport().recovery;
      if (!list.length) return [];
      return [{
        path: list.map((r) => r.name).slice(0, 5).join("、"),
        message: `包含 ${list.length} 个 recovery/ 调试条目（官方可安装包里没有）`,
        howToFix: "默认保留不动；仅当遇到安装问题时再移除。",
        fix: { kind: "auto", fixId: "strip-orphan", label: "移除调试目录", params: { names: list.map((r) => r.name) } },
      }];
    },
  },

  /* ---------------- 发布字段 ---------------- */
  {
    id: "NAME_TOO_LONG", category: "配置", severity: "error", scope: "archive",
    title: "表盘名称超过 100 字符", source: "规范 4.3（name 必须 1–100 字符）",
    /* ⚠ 只对**表盘库记录**判定。本地归档的 name 是文件名（含时间戳、UUID、.zip/.dat），
       拿它去比 100 字符上限纯属噪音（实测 17 条全是文件名）。 */
    check: (ctx) => {
      if (!ctx.watchface?.id) return [];
      const n = String(ctx.watchface.publishName || ctx.watchface.name || "");
      if (!n || n.length <= 100) return [];
      return [{
        path: "（表盘记录）", field: "name",
        message: `名称 ${n.length} 字符，超过 100 字符上限`,
        howToFix: "截断到 100 字符以内再发布。",
        fix: { kind: "auto", fixId: "truncate-name", label: "截断到 100 字符", params: { value: n.slice(0, 100) } },
      }];
    },
  },
  {
    /* 只查归档 info.json 里**显式写死**的 firmwareType。表盘库记录存裸码是内部格式，
       createLink 由发布链统一补前缀（FX-106 规范 5.2 已保证），不能拿它来告警。 */
    id: "FIRMWARE_PREFIX_MISSING", category: "配置", severity: "info", scope: "archive",
    title: "info.json 里的固件代码缺 COROS 前缀", source: "FX-106 规范 5.2（createLink 必须带前缀）",
    check: (ctx) => {
      const e = ctx.byName.get("info.json");
      if (!e) return [];
      let m = null;
      try { m = JSON.parse(Buffer.from(e.data).toString("utf8")); } catch { return []; }
      const fw = String(m?.firmwareType ?? m?.firmware_type ?? "").trim();
      if (!fw || fw.startsWith("COROS ")) return [];
      return [{
        path: "info.json", field: "firmwareType",
        message: `info.json 里的固件代码是裸码 ${fw}，createLink 需要 "COROS ${fw}"`,
        howToFix: "发布链会自动补前缀；若这份归档要直接给第三方用，建议写成带前缀的形式。",
      }];
    },
  },
];

export default RULE_CATALOG;

/**
 * 哪些规则产生的问题**可以程序化修复**（对应 SelfCheckFixes.mjs 里实现的 fixId）。
 * 放在这里而非逐条写 `fixable:true`，是为了让"可修清单"一眼可见、便于审查。
 */
export const FIXABLE_RULE_IDS = new Set([
  "ZIP_METHOD_STORED",         // repack-deflate
  "ASSET_ENTRY_UNSAFE",        // drop-unsafe-entries
  "INFO_DIY_VERSION_INVALID",  // set-diy-version
  "INFO_WF_VER_OUT_OF_RANGE",  // clamp-wf-ver
  "ASSET_MISSING_REF",         // drop-config-line
  "ASSET_ORPHAN_ROOT",         // strip-orphan（需确认）
  "AOD_PRESENT",               // strip-aod（需确认）
  "RECOVERY_DIR_PRESENT",      // strip-orphan（需确认）
  "NAME_TOO_LONG",             // truncate-name（改记录名，需确认）
]);
