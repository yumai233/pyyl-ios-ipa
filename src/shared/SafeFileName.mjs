/* ============================================================
   FX-448：安全文件名 —— **全仓唯一出处**（服务端这一半）。

   站长原话（要点）：保存 / 转换 / 同步 / 下载 时出现**乱码、随机串或内部 ID 文件名**；
   文件名要**以真实作品名为主体**，保留中文和可读字符，用正确扩展名；
   只清理文件系统禁止字符与危险路径片段，**不许把合法名称转成乱码/拼音/随机串**；
   作品名缺失时用项目已有的有效名称来源，仍取不到就**提示补充名称**，
   不许静默回退到随机串或内部 ID；内部 ID/哈希只许用于索引。

   ---
   为什么必须只有一份：

   在本模块出现之前，同一句「过滤非法字符」被**抄了 20 多处**，而且抄出了分叉：
     · `replace(/[\\/:*?"<>|]/g, "_")`（server.mjs，下划线）
     · `replace(/[\\/:*?"<>|]/g, "")`（ZipSniff，直接删）
     · `replace(/[^\w.\-]+/g, "_")`（persistZip，**连中文一起打成下划线** ← 这就是「乱码」的来源）
     · `encodeURIComponent(name)` 塞进 `filename="..."`（**浏览器拿到 %E4%BD%9C… 这种串**）
   四份规则 → 四种结果，用户看到的就是「同一个表盘，四个地方四个名字」。

   ---
   两个必须分开看的东西（本模块刻意提供两个函数，不许互相顶替）：

     · `sanitizeFileName`  —— **磁盘 / 下载**用的文件名。清理非法字符，但**保留中文**。
     · `contentDisposition` —— HTTP 头。ASCII 回退 + RFC 5987 `filename*=UTF-8''`，
       浏览器才会显示中文（**绝不能**把 encodeURIComponent 的结果塞进 filename=）。

   ---
   ⚠ 前端**拿不到** `src/shared/`（FX-387 的教训：公网相对路径 404），
     所以浏览器那一半是 `src/web/components/safe-filename.js`。
     两半的规则必须一致 —— 判据在 `test/fx448-safe-filename.test.mjs`（同一批用例两边都跑）。
   ============================================================ */

/** 文件系统禁止字符（Windows 全集 + 控制字符）。"/" 与 "\" 是**路径片段**，一并清掉。 */
const ILLEGAL = /[\\/:*?"<>|\x00-\x1f\x7f]/g;
/** Windows 保留设备名 —— 撞上它整个目录打不开。 */
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
/** 这些不是「名字」，是上游某处 toString 出来的垃圾（ZipSniff §二十八 的既有口径）。 */
const GARBAGE = /^(undefined|null|nan|\[object object\]|\[object array\]|\[object window\]|false|true)$/i;

/** 默认上限：NTFS 单段 255，但整路径 260 更常先撞 ⇒ 主体压到 120，留出目录与扩展名的余量。 */
export const NAME_MAX = 120;

/**
 * 可读的时间戳（`20261016-153045`）。
 * 用来顶替 `Date.now()` 那种 13 位裸数字 —— 站长看到的「随机串文件名」有一半是它。
 */
export function stampText(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** 这个值算不算「有效名字」。空、纯空白、以及上面那串 toString 垃圾都算没有名字。 */
export function isGarbageName(value) {
  const s = String(value ?? "").trim();
  if (!s) return true;
  if (GARBAGE.test(s)) return true;
  /* 只剩标点/空白（例如 "---"、"/"）也叫没有名字：清完非法字符就什么都不剩。 */
  return !/[\p{L}\p{N}]/u.test(s);
}

/**
 * 把任意字符串变成**可安全落盘 / 可安全作为下载名**的文件名。
 *
 * 规则（逐条对着站长要求）：
 *   · 保留中文与一切可读字符（**绝不**转拼音、转码、转下划线）；
 *   · 非法字符换成**空格**再折迭 —— 删掉会让 "P2/P3" 变成 "P2P3"，人认不出来（OutputPaths 的同一条实测结论）；
 *   · 去掉开头的点（`..` 这类危险路径片段）与结尾的点/空格（Windows 会静默吃掉，留下"看着同名"的两个文件）；
 *   · 撞 Windows 保留名时前面垫下划线；
 *   · 压到 max 以内，压缩后再次修剪结尾的点与空格。
 *
 * @param {unknown} raw 原始名称
 * @param {{max?:number, fallback?:string, ext?:string}} [opts]
 *   fallback：**真的取不到名字时**才用的可读兜底（不传则返回空串，让调用方去提示用户 —— 这是首选）
 *   ext：要保留/补上的扩展名（如 ".zip"），大小写不敏感
 * @returns {string} 安全文件名（可能为空串 —— 表示「没有名字」，调用方必须显式处理）
 */
export function sanitizeFileName(raw, { max = NAME_MAX, fallback = "", ext = "" } = {}) {
  const wantExt = String(ext || "");
  let base = String(raw ?? "");
  /* extPart 默认就是要的扩展名：调用方传 ext 是「必须以此结尾」，不是「有就保留」。 */
  let extPart = wantExt;
  if (wantExt && base.toLowerCase().endsWith(wantExt.toLowerCase())) {
    extPart = base.slice(base.length - wantExt.length);
    base = base.slice(0, base.length - wantExt.length);
  }
  let s = base
    .replace(ILLEGAL, " ")        // 非法字符 → 空格（不是删除：保住词与词的边界）
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.\s]+/, "")       // 开头的点与空格：`..`、` .hidden`、`.. .. x` 全去干净，杜绝路径片段
    .replace(/[.\s]+$/g, "");     // 结尾的点与空格：Windows 会静默吃掉
  if (RESERVED.test(s)) s = `_${s}`;
  if (s.length > max) s = s.slice(0, max).replace(/[.\s]+$/g, "");
  /* 兜底必须过一遍清理，但**传空 fallback** —— 否则 fallback 也清空时会自己调自己（栈溢出）。 */
  if (!s) s = fallback ? sanitizeFileName(fallback, { max }) : "";
  return s ? `${s}${extPart}` : "";
}

/**
 * 从若干候选里挑**第一个真实可用的名字**。
 * 顺序即优先级：调用方按「最像作品名的来源」排在前面。
 * 全部不可用时返回空串 —— **调用方必须去提示用户**，不许自己编一个。
 */
export function pickRealName(...candidates) {
  for (const c of candidates) {
    if (isGarbageName(c)) continue;
    const s = sanitizeFileName(c);
    if (s) return s;
  }
  return "";
}

/**
 * HTTP `Content-Disposition` 的值 —— 中文能不能正确落盘，全看这一行。
 *
 * 浏览器的规矩（RFC 6266 / RFC 5987）：
 *   · `filename="..."` 只允许 ASCII，塞中文进去各家浏览器表现不一（有的乱码、有的截断）；
 *   · 中文必须走 `filename*=UTF-8''<percent-encoded>`，且 percent-encoding 里
 *     `!'()*` 这几个字符**必须**转义（`encodeURIComponent` 默认不转义它们，是常见坑）。
 * 两条都给 → 新浏览器用 `filename*`（拿到正确中文），老浏览器退回 ASCII 那份（拿到可读的替身）。
 *
 * @param {string} filename 想要的文件名（可含中文）
 * @param {{type?:string, fallback?:string}} [opts]
 * @returns {string} 形如 `attachment; filename="___-W336.zip"; filename*=UTF-8''%E5%A4%A7...`
 */
export function contentDisposition(filename, { type = "attachment", fallback = "download" } = {}) {
  const safe = sanitizeFileName(filename, { fallback }) || fallback;
  /* ASCII 回退段：只保留可打字的 ASCII，连续下划线折成一个，去掉首尾的 `-_. `。
     全是中文时这段会只剩 `_`，那样老浏览器会得到 `_.zip` 这种没有信息量的名字 ⇒
     退回可读的 `fallback`（调用方给的标签，如 `coros-watchface`）。 */
  const m = safe.match(/^(.*?)(\.[A-Za-z0-9]{1,8})?$/);
  const stem = m?.[1] || safe;
  const extPart = m?.[2] || "";
  let asciiStem = stem.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_")
    .replace(/_{2,}/g, "_").replace(/^[-_.\s]+|[-_.\s]+$/g, "");
  if (!/[A-Za-z0-9]/.test(asciiStem)) asciiStem = String(fallback).replace(/\.[A-Za-z0-9]{1,8}$/, "");
  const ascii = `${asciiStem}${extPart}`;
  const encoded = encodeURIComponent(safe).replace(/['()*!]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/**
 * 表盘产物文件名：`<作品名>-<机型码>.zip` / `<作品名>.bin`。
 * 站点既有口径就是「表盘名-机型码」（OutputPaths 注释：文件名仍用 ZipSniff.buildConvertFilename，
 * 早就是"表盘名-机型码.zip"）—— 本函数是那条口径的**唯一实现**，ZipSniff 与本模块共用。
 *
 * 名字全取不到时：**返回空串**，让调用方去问用户；只有调用方显式给了 `fallbackLabel`
 * 才用那个可读兜底（例如「未命名表盘」），**永远不返回随机串或内部 ID**。
 */
export function watchfaceFileName({ name, firmwareType, ext = ".zip", fallbackLabel = "", stamp = null } = {}) {
  const base = pickRealName(name) || (fallbackLabel ? pickRealName(fallbackLabel) : "");
  /* 机型码只保留字母数字（W336 / B19S / W521B），它本来就只由字母数字组成。 */
  const fw = String(firmwareType ?? "").replace(/[^A-Za-z0-9]/g, "");
  if (!base) {
    /* 连兜底标签都没有 ⇒ 用**可读**时间戳（`COROS表盘-20261016-153045.zip`）。
       它不是随机串、也不是内部 ID；调用方拿到后应当提示用户补名字。
       ⚠ 与 downloadArchive 的兜底共用一个形状，否则"同一个无名表盘、两条路径两个名字"。 */
    return sanitizeFileName(`COROS表盘-${stampText(stamp instanceof Date ? stamp : undefined)}${fw ? `-${fw}` : ""}`, { ext, fallback: `COROS表盘${ext}` });
  }
  return sanitizeFileName(`${base}${fw ? `-${fw}` : ""}`, { ext, fallback: `COROS${ext}` });
}
