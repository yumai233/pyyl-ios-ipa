/* ============================================================
   ImportProvenance —— 「这份草稿是从哪份分享包导入的」
   ------------------------------------------------------------
   FX-1646（2026-11-26，站长报：链接导入后发布提示缺底稿素材）。

   `ImportCorosPackage` 会把原包的身份留在 `design.importMeta`：
     · templateId    —— info.json 的 o_template_id（**官方模板 ID，可能 > 2^53**，
                        解析时已按原文字符串化保全；见 ImportCorosPackage 注释）
     · firmwareType  —— 原包固件
     · sourceShareUrl / sourceArchiveSha —— FX-1646 新增：导入时的分享链接与本机留底 sha

   发布时只有**同固件**的导入才可以直接沿用它的模板与底稿：
   换机型发布时，模板 ID 与素材目录都不属于目标机型，必须回到按机型挑选的既有逻辑。

   单独成文件的理由（与 EditorSourceTemplate.mjs 同）：这条判定要被测试直接钉住，
   而不是靠“server.mjs 里出现过 importTrusted 这个词”。
   ============================================================ */

const TEMPLATE_ID = /^\d{1,20}$/;

export function normalizeFirmware(value) {
  return String(value || "").trim().replace(/^COROS\s+/i, "").toUpperCase();
}

/** 设计稿上的导入血统；不是导入稿就返回 null。 */
export function importMetaOf(design) {
  const meta = design && typeof design === "object" ? design.importMeta : null;
  return meta && typeof meta === "object" ? meta : null;
}

/**
 * 这份导入稿能否直接沿用原包的模板 / 底稿？
 * 条件：有合法十进制模板 ID，且**同固件或同分辨率**（任一方缺失时不阻拦 —— 那是旧稿，
 * 由 `sourceArchiveSha` / 分享链接兜底）。换机型发布时必须回到按机型挑选的既有逻辑。
 * @param {{ design?: object, targetFirmware?: string, targetScreen?: number }} input
 */
export function importTrustedFor({ design, targetFirmware = "", targetScreen = 0 } = {}) {
  const meta = importMetaOf(design);
  if (!meta) return false;
  const templateId = String(meta.templateId || "").trim();
  if (!TEMPLATE_ID.test(templateId)) return false;
  const from = normalizeFirmware(meta.firmwareType || "");
  const to = normalizeFirmware(targetFirmware);
  if (from && to) return from === to;
  /* 固件信息缺失（旧包 / 分享页没给）时，用源屏宽与目标屏宽兜底：同一块屏才允许沿用。 */
  const srcScreen = Number(meta.sourceScreen || meta.sourceConfig?.screen || 0) || 0;
  const want = Number(targetScreen) || 0;
  if (srcScreen && want) return srcScreen === want;
  return true;
}

/** 发布时沿用的模板 ID（不可信时返回空串）。 */
export function importTemplateIdOf({ design, targetFirmware = "", targetScreen = 0 } = {}) {
  return importTrustedFor({ design, targetFirmware, targetScreen })
    ? String(importMetaOf(design).templateId || "").trim()
    : "";
}

/** 这份稿子是不是“很早以前的导入”（有导入血统但没有留底信息 ⇒ 只能重新导入一次）。 */
export function isLegacyImportedDraft(design) {
  const meta = importMetaOf(design);
  if (!meta) return false;
  if (String(meta.source || "") !== "coros-share-zip") return false;
  return !String(meta.sourceArchiveSha || "").trim() && !String(meta.sourceShareUrl || "").trim();
}
