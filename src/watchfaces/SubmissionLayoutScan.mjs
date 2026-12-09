/* ============================================================
   FX-467：投稿 ZIP 的**机型识别**（只依据可验证的内容）
   ------------------------------------------------------------
   站长规则（2026-10-17）：
     · "扫描 ZIP 的真实目录、配置和图像尺寸，优先使用项目已有 ZIP 解析、设备注册表、
        ResolutionGroups、发布代表码和转换逻辑"；
     · "只依据可验证的内容判定分辨率；不能只看文件名、上传者填写值或单张封面猜机型"；
     · "对单一、已登记的分辨率组，自动显示识别结果、兼容机型和对应代表码；
        投稿作者不必重复手选同组中的某款实体设备"；
     · "若无法确定主 layout 或存在冲突，按已选规则阻止投稿并说明哪个目录/字段导致冲突"。

   改前的真实状态：投稿人必须从设备下拉里**自己挑一款实体机型**（`validateSubmission` 的
   `allowedFirmware` 白名单），挑不出就 `UNKNOWN_DEVICE` 被拒。没有任何地方去读 ZIP 里
   **真实存在的东西**。而 ZIP 里恰好有权威得多的证据：目录名 `watchface_<W>x<H>/`。

   本模块的三个证据源（按可靠度排序，全部来自包内字节）：
     ① **目录**：`watchface_<W>x<H>/` —— COROS 就是按它判断设备兼容性的（FX-68 的结论），
        最强证据；
     ② **元数据**：`corosWebTool.firmwareProfile`（解析器已实现，只认 `(COROS )?W\d{3}`）；
     ③ **图像尺寸**：`background.png` / `watchface.png` 等真实 PNG 头里的宽高 ——
        只在①②都缺时用来**提示**，绝不单独拿来定机型。
   "猜测"这条线画在这里：
     · 分辨率能唯一映射到**已登记的分辨率组** ⇒ 用它，并显示**兼容机型清单 + 发布代表码**；
     · 分辨率没登记 / 目录之间互相冲突 / 元数据与目录对不上 ⇒ **拒绝并指名道姓**，
       不猜机型、不错标成功、不用错误目标继续转换。
   ============================================================ */

import { resolutionGroupsFrom, publishCodeOf } from "../coros/ResolutionGroups.mjs";
import { parseCorosWatchfaceZip } from "../backup/CorosWatchfaceZipParser.mjs";

/** 只从**目录名**取分辨率（唯一判据；文件名/上传者填写值一律不看）。 */
export function resolutionsFromEntries(entries = []) {
  const out = new Map();   // "390x390" -> [entryName,...]
  for (const e of entries) {
    const name = String(e?.name || e || "");
    const m = /^watchface_(\d+x\d+)\//.exec(name);
    if (!m) continue;
    if (!out.has(m[1])) out.set(m[1], []);
    out.get(m[1]).push(name);
  }
  return out;
}

/** PNG 头里的真实宽高（IHDR 固定在第 16-24 字节）。认不出返回 null —— 绝不猜。 */
export function pngSizeOf(buf) {
  if (!buf || buf.length < 24) return null;
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i += 1) if (buf[i] !== sig[i]) return null;
  if (String.fromCharCode(buf[12], buf[13], buf[14], buf[15]) !== "IHDR") return null;
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20);
  return w > 0 && h > 0 ? { width: w, height: h } : null;
}

const RES_RE = /^(\d+)x(\d+)$/;

/**
 * 把一次投稿的 ZIP 扫成"可以给人看、也可以据以拒绝"的结构。
 * @param {Buffer} bytes 投稿 ZIP 的字节（**未解密**的原始包）
 * @param {Array<{name:string}>} entries 包内条目（调用方用既有 ZipReader 读出）
 * @param {{imageBytesOf?:(name:string)=>Buffer|null}} [opts] 取某个条目的字节（可选，用于图像尺寸）
 * @returns {{
 *   ok:boolean, code?:string, message?:string,
 *   resolutions:string[], group:object|null, representative:string,
 *   compat:string[], profileCode:string, evidence:object
 * }}
 */
export function scanSubmissionLayout(bytes, entries = [], opts = {}) {
  const byResAll = resolutionsFromEntries(entries);
  /* FX-1656（2026-11-26 真包实测：`watchface_390x390` + `watchface_800x800` 被判"两套分辨率"而拒）：
     800x800 是**设计母版层**（实测含 `studio/…/00.png` 源图与 `AODconfig.txt`），
     不是已登记机型（ResolutionGroups 里 800x800 不存在），COROS 每个包都带。
     它不参与"多套目标 layout"判定，但如实记进 evidence（studioDir）——
     发布链本来也只认非 800 的分辨率（见 server.mjs 的 `r !== "800x800"`）。
     以前不排除 ⇒ 任何正常表盘包都无法投稿/导入。 */
  const registeredRes = new Set(resolutionGroupsFrom().map((g) => String(g.resolution).toLowerCase()));
  const isStudioRes = (res) => String(res).toLowerCase() === "800x800" && !registeredRes.has("800x800");
  const studioDirs = [...byResAll].filter(([res]) => isStudioRes(res)).flatMap(([, dirs]) => dirs);
  const byRes = new Map([...byResAll].filter(([res]) => !isStudioRes(res)));
  const resolutions = [...byRes.keys()].sort();
  const dirNames = [...new Set([...byRes.values()].flat())].slice(0, 6);

  /* ② 元数据里的机型码（解析器只认可证实形状，认不出就是 UNKNOWN） */
  let profileCode = "";
  let metaName = "";
  try {
    const parsed = parseCorosWatchfaceZip(bytes);
    const fw = String(parsed?.watchface?.firmwareType || "");
    if (fw && fw !== "UNKNOWN") profileCode = fw;
    metaName = String(parsed?.watchface?.name || "");
  } catch { /* 解析失败不影响目录证据；下面按"目录优先"继续 */ }

  /* ③ 图像尺寸（只在缺目录证据时用于提示，不做判定依据） */
  let imageSize = null;
  if (typeof opts.imageBytesOf === "function") {
    for (const n of ["background.png", "watchface.png", "preview.png"]) {
      try { const b = opts.imageBytesOf(n); if (b) { imageSize = pngSizeOf(b); if (imageSize) break; } } catch { /* 换下一个 */ }
    }
  }

  const evidence = {
    directoryResolutions: resolutions,
    directoryExamples: dirNames,
    studioDir: studioDirs.length ? "watchface_800x800" : "",
    metadataCode: profileCode || "UNKNOWN",
    metadataName: metaName,
    imageSize,
  };

  const groups = resolutionGroupsFrom();
  const groupByRes = new Map(groups.map((g) => [String(g.resolution).toLowerCase(), g]));

  /* 冲突一：**多套 layout**。COROS 包按分辨率分目录；多个**已登记**分辨率目录同时存在，
     说明这不是一个"目标分辨率"的包，而是母包/混合包 ⇒ 不能替作者挑一个。 */
  if (resolutions.length === 0) {
    return {
      ok: false, code: "ARCHIVE_NO_RESOLUTION",
      message: "这个 ZIP 里没有任何 `watchface_<宽>x<高>/` 目录，无法判断目标机型。"
        + "请确认导出的是 COROS 表盘包（不是仅素材/只有 config 的半成品）。",
      resolutions, group: null, representative: "", compat: [], profileCode, evidence,
    };
  }
  if (resolutions.length > 1) {
    return {
      ok: false, code: "ARCHIVE_LAYOUT_CONFLICT",
      message: `这个 ZIP 里同时存在 ${resolutions.length} 套分辨率目录：${resolutions.join(" / ")}`
        + `（例如 ${dirNames.slice(0, 3).join("、")}）。`
        + "投稿必须是**单一目标分辨率**的包；多分辨率母包请先按机型导出，再来投稿。",
      resolutions, group: null, representative: "", compat: [], profileCode, evidence,
    };
  }

  const res = resolutions[0];
  const m = RES_RE.exec(res);
  if (!m) {
    return {
      ok: false, code: "ARCHIVE_RESOLUTION_MALFORMED",
      message: `目录名 \`watchface_${res}/\` 不是「宽x高」形状，无法解析分辨率。`,
      resolutions, group: null, representative: "", compat: [], profileCode, evidence,
    };
  }
  const group = groupByRes.get(res.toLowerCase()) || null;
  const representative = publishCodeOf(res.toLowerCase());

  /* 冲突二：**元数据与目录对不上**。两个都是可验证证据，互相矛盾时不许挑一个信 —— 
     那正是"用错误目标继续转换"的来源。 */
  if (profileCode && group) {
    const okCodes = new Set([group.canonical, ...(group.codes || [])].filter(Boolean).map((x) => String(x).toUpperCase()));
    const metaBare = String(profileCode).replace(/^COROS\s+/i, "").toUpperCase();
    if (okCodes.size && !okCodes.has(metaBare)) {
      return {
        ok: false, code: "ARCHIVE_DEVICE_MISMATCH",
        message: `包内元数据写的机型是 ${profileCode}，但目录是 ${res}（属于 ${groupLabelOf(group)} 分组：${(group.devices || []).join(" / ")}）。`
          + "两处证据冲突，不能替你选一个 —— 请重新导出后投稿。",
        resolutions, group: null, representative: "", compat: [], profileCode, evidence,
      };
    }
  }

  /* 分辨率**没登记**：不猜。这里如实说"没登记"，并把包内真实看到的尺寸一起报出来。 */
  if (!group || !representative) {
    const hint = imageSize ? `（包内图像实测 ${imageSize.width}×${imageSize.height}）` : "";
    return {
      ok: false, code: "RESOLUTION_NOT_REGISTERED",
      message: `分辨率 ${res} 不在项目登记的分辨率组里${hint}，无法映射到发布代表码。`
        + "需要先在设备注册表里登记这个分辨率（那是源码级的事），或改用已登记的机型包投稿。",
      resolutions, group: null, representative: "", compat: [], profileCode, evidence,
    };
  }

  return {
    ok: true,
    resolutions, group, representative,
    /* 兼容机型清单 = 该分辨率组的**全部实体机型** —— 作者不必猜是其中哪一款
       （代表码只用于发布/共用链接，不要求投稿人理解它）。 */
    compat: (group.devices || []).filter(Boolean),
    groupLabel: groupLabelOf(group),
    profileCode, evidence,
  };
}

/** 分组的中文说明（给投稿人看的那句话）——只由组内真实机型拼出来，不写死任何机型名。 */
export function groupLabelOf(group) {
  if (!group) return "";
  const n = (group.devices || []).length;
  return n ? `${group.resolution}（${n} 款兼容机型）` : String(group.resolution || "");
}
