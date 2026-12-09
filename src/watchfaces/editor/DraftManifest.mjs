/* ============================================================
   FX-1532 · 草稿 / 发布用的 manifest 构造与归一化（纯函数，浏览器 + Node 共用）
   ------------------------------------------------------------
   为什么要有这一份：校验器（DesignValidate）对 manifest 有硬要求 ——
   `format` / `formatVersion` / `id` / `name` / `master` 是必填，且不许出现白名单外的键。
   而编辑器里几条路径（导入、旧稿、模板包）以前各写半个 manifest：
   导入稿只有 `{ master, createdAt, updatedAt, srcTemplateId, model, importMeta }`
   ⇒ 发布时一次性报 16 处错误（站长 2026-11-25 实测：
   `manifest/format 必须是 "coros-watchface-design"`、`srcTemplateId / importMeta 未知键`）。

   规矩：
   1. **只在这里**写 manifest 的必填键（别处不许再手写一份）；
   2. `importMeta` 不是 manifest 的字段（它在 design 上），归一化时丢掉；
   3. `srcTemplateId` 是编辑器要用的（按源模板取字模），已进校验器白名单；
   4. 纯函数：不碰 document / 存储。
   ============================================================ */
import { DESIGN_FORMAT, DESIGN_FORMAT_VERSION, DESIGN_MASTER, DESIGN_THUMBNAIL_NAME } from "./DesignSchema.mjs";

const ID_RE = /^[A-Za-z0-9._-]{1,80}$/;

/** 生成/补齐一份合法 manifest。`extra` 里的键原样带上（由校验器白名单把关）。 */
export function draftManifest({
  id = "", name = "", model = null, createdAt = "", updatedAt = "",
  srcTemplateId = null, stats = null, extra = null,
} = {}) {
  const rawId = String(id || "");
  const mid = ID_RE.test(rawId) ? rawId : `d-${Date.now().toString(36)}`;
  return {
    format: DESIGN_FORMAT,
    formatVersion: DESIGN_FORMAT_VERSION,
    id: mid,
    name: String(name || "我的表盘").slice(0, 120),
    master: { width: DESIGN_MASTER.width, height: DESIGN_MASTER.height },
    ...(model ? { model: String(model) } : {}),
    ...(createdAt ? { createdAt: String(createdAt) } : {}),
    ...(updatedAt ? { updatedAt: String(updatedAt) } : {}),
    srcTemplateId: srcTemplateId ? String(srcTemplateId) : null,
    /* FX-1532：校验器把 author / thumbnail 也当必填（author 可空串，投稿时再补）。 */
    author: "",
    thumbnail: DESIGN_THUMBNAIL_NAME,
    stats: stats && typeof stats === "object" ? stats : { componentCount: 0, assetCount: 0 },
    ...(extra && typeof extra === "object" ? extra : {}),
  };
}

/** 发布前归一化：旧稿/导入稿缺必填键也修好；`importMeta` 从 manifest 里剔掉。 */
export function normalizePublishManifest(manifest, { id = "", name = "" } = {}) {
  const src = manifest && typeof manifest === "object" ? manifest : {};
  const { importMeta: _drop, ...rest } = src;
  const base = draftManifest({
    id: String(src.id || id || ""),
    name: String(src.name || name || "我的表盘"),
    model: src.model || null,
    createdAt: src.createdAt || "",
    updatedAt: src.updatedAt || "",
    srcTemplateId: src.srcTemplateId || null,
    stats: src.stats || null,
  });
  return {
    /* 其余（author / thumbnail / 未知键）原样带上：白名单仍然会拦真正不该有的键。 */
    ...rest,
    /* 必填键以归一化结果为准（旧稿里的错误值不许留下）。 */
    ...base,
    format: DESIGN_FORMAT,
    formatVersion: DESIGN_FORMAT_VERSION,
    stats: src.stats && typeof src.stats === "object" ? src.stats : base.stats,
  };
}
