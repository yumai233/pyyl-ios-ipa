/* ============================================================
   EditorImportReuse —— FX-1663：同一款表盘重复点「编辑」不再重新导入
   ------------------------------------------------------------
   站长 2026-11-27 现场：短时间内连着点不同表盘的「编辑」，很快就被限流挡住。
   根因之一是每点一次都重新走 `/api/editor/import-watchface`（下载 / 解析 / 建新稿），
   同一个表盘点两次也一样 —— 既慢，又白占额度。

   口径：
     · 导入稿在自己的顶层记 `sourceWatchfaceId`（服务端回执里的 watchfaceId）；
     · 再次点同一款表盘的「编辑」，直接打开这份已有草稿（本地、零网络、零额度）；
     · 想真的重新导入一份，链接后加 `&fresh=1`，或在草稿列表里删掉旧稿。

   这里是纯函数（浏览器与 Node 共用，可单测），不碰存储、不碰 DOM。
   ============================================================ */

/**
 * 找出「从这款表盘还原过」的草稿。
 * @param {Array<object>} drafts 本机草稿列表
 * @param {string} watchfaceId 服务端回执里的 watchfaceId
 * @returns {object|null}
 */
export function reusableImportDraft(drafts, watchfaceId) {
  const key = String(watchfaceId || "").trim();
  if (!key) return null;
  const list = Array.isArray(drafts) ? drafts : [];
  return list.find((draft) => draft
    && typeof draft === "object"
    && typeof draft.sourceWatchfaceId === "string"
    && draft.sourceWatchfaceId.trim() === key) || null;
}

/** `?fresh=1` = 明确要一份新的导入稿（不复用旧草稿）。 */
export function wantsFreshImport(value) {
  return String(value || "").trim() === "1";
}
