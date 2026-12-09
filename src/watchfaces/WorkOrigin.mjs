/* ============================================================
   FX-1673 — 作品管理「本机上传 / 用户投稿」分流（纯函数）
   ------------------------------------------------------------
   站长 2026-11-27：
     「本地的作品管理只显示我在本地投稿、自己上传的表盘；
       云端那边的作品管理只显示用户他们自己投稿上传的表盘。两者完全拆开。」

   判据只用**库里已有的证据**：`developer_uploads.import_watchface_id`
   （或旧语义的 `watchface_id`）指向的 watchface。命中 = 用户投稿；
   没有证据的历史作品不猜，仍按管理员自己上传处理（协议 4 第 5 条）。
   ============================================================ */

/** @param {string[]} rowIds 作品成员 watchface id
 *  @param {Set<string>|string[]} submittedFaceIds 投稿导入过的 watchface id
 *  @returns {"submission"|"admin"} */
export function classifyWorkOrigin(rowIds, submittedFaceIds) {
  const ids = submittedFaceIds instanceof Set ? submittedFaceIds : new Set(submittedFaceIds || []);
  const hit = (Array.isArray(rowIds) ? rowIds : []).some((id) => ids.has(String(id)));
  return hit ? "submission" : "admin";
}

/** scope: "" | "all" = 全部；"admin" = 本机上传；"submission" = 用户投稿。 */
export function scopeWorks(works, scope) {
  const list = Array.isArray(works) ? works : [];
  if (scope === "submission") return list.filter((w) => w?.origin === "submission");
  if (scope === "admin") return list.filter((w) => w?.origin === "admin");
  return list;
}
