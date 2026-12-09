/* ============================================================
   FX-1375：COROS App 唤起（编辑器发布结果复用用户端同一口径）
   ------------------------------------------------------------
   用户端 FX-304 的 buildSchemeUrl 在 src/user.html；编辑器不能把那段
   内联脚本再抄一遍。这里只保留**纯字符串规则**：
     https://watchface.coros.com/share?id=...&region=... 
       → gccomcoros796://sharepage.coros.com/app_link?...&id=...&region=...
   表盘 ID 必须按字符串处理（超 2^53 会丢精度，红线①）。
   ============================================================ */

export function parseShareTarget(shareUrl) {
  const s = String(shareUrl || "");
  const m = s.match(/[?&#]id=(\d+)/);
  if (!m) return null;
  const r = s.match(/[?&#]region=(\d+)/);
  return { id: m[1], region: r ? r[1] : "2" };
}

export function appSchemeUrl(shareUrl, al) {
  if (!al || al.enabled !== true) return "";
  const t = parseShareTarget(shareUrl);
  if (!t) return "";
  const region = /[?&#]region=\d+/.test(String(shareUrl || ""))
    ? t.region
    : String(al.defaultRegion || t.region || "2");
  return String(al.scheme || "gccomcoros796") + "://" + String(al.host || "sharepage.coros.com") + String(al.path || "/app_link")
    + "?link_type=" + encodeURIComponent(String(al.linkType == null ? "1" : al.linkType))
    + "&coros_path=" + encodeURIComponent(String(al.corosPath || "coros.share.watchFace"))
    + "&type=" + encodeURIComponent(String(al.type == null ? "2" : al.type))
    + "&id=" + encodeURIComponent(t.id)
    + "&region=" + encodeURIComponent(region);
}
