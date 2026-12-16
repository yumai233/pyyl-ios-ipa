/* ============================================================
   FX-1673 / 2026-12-16 — 作品归属、上架三态与来源（纯函数）
   ------------------------------------------------------------
   2026-12-16 站长口径：
     归属三态必须区分开，不再把「我的投稿 / 本地投稿 / 用户投稿」耦合在一起：
       · mine  = 我的投稿：用站长（强森 Johnson，超级管理员 admin_role=super）
                 站内账号投稿的（developer_uploads.submitter_hash = u:<super 账号 id>，
                 或 App 发布记录 submitterId 属于 super 账号）；
       · local = 本地投稿：本地创作/导入/历史上传、没有用户投稿证据的作品；
       · user  = 用户投稿：其他用户在网页 / App 上自己投稿的。
     上架三态：
       · listed   = 至少一个成员行已上架（listedCount > 0）；
       · delisted = 当前 0 上架，但有「曾经上架/同步过」的证据
                    （designs.web_synced=1，或 App 工程 everListed=true）；
       · unlisted = 当前 0 上架且没有任何曾经上架证据（还没上架）。
   ============================================================ */

/** @param {string[]} rowIds 作品成员 watchface id
 *  @param {Set<string>|string[]} submittedFaceIds 投稿导入过的 watchface id（用户投稿）
 *  @param {Set<string>|string[]} [superFaceIds] 超级管理员账号投稿导入过的 watchface id
 *  @returns {"mine"|"local"|"user"} */
export function classifyWorkOrigin(rowIds, submittedFaceIds, superFaceIds = []) {
  const ids = Array.isArray(rowIds) ? rowIds : [];
  const sup = superFaceIds instanceof Set ? superFaceIds : new Set(superFaceIds || []);
  if (ids.some((id) => sup.has(String(id)))) return "mine";
  const submitted = submittedFaceIds instanceof Set ? submittedFaceIds : new Set(submittedFaceIds || []);
  if (ids.some((id) => submitted.has(String(id)))) return "user";
  return "local";
}

/** App / BIN 工程的归属：有 submitterId 且为 super 账号 = 我的投稿；其他账号 = 用户投稿；无记录 = 本地投稿。 */
export function classifyBinWorkOrigin({ submitterId = "", superAdminIds = [] } = {}) {
  const sid = String(submitterId || "").trim();
  if (!sid) return "local";
  const sup = superAdminIds instanceof Set ? superAdminIds : new Set(superAdminIds || []);
  return sup.has(sid) ? "mine" : "user";
}

/** 作品上架三态（listed / delisted / unlisted）。 */
export function classifyListedState({
  listedCount, listed, webSynced, everListed,
} = {}) {
  const lc = listedCount != null ? Number(listedCount) : (listed === true ? 1 : 0);
  if (Number(lc) > 0) return "listed";
  if (webSynced === true || everListed === true) return "delisted";
  return "unlisted";
}

/** 归属显示名（筛选与徽标共用这一份）。 */
export function originLabelOf(origin) {
  if (origin === "mine") return "我的投稿";
  if (origin === "user" || origin === "submission") return "用户投稿";
  if (origin === "admin") return "本地投稿";
  return "本地投稿";
}

/** 制作来源显示名（madeVia：app = App 制作；其余历史/网页端记网页端制作）。 */
export function madeViaLabelOf(madeVia) {
  return madeVia === "app" ? "App 制作" : "网页端制作";
}
