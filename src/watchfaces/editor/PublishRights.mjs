/* ============================================================
   PublishRights — CLINK-G17：发布权属（唯一判据）
   ------------------------------------------------------------
   Link（REF:144 / 180-181，D2）：
     「只能发布你自己做的：改编、图库表盘和 COROS 图标包不能发布。」
   本仓库的 origin 枚举（G15）：made / remix / import / gallery。
     可发布：origin === "made"
     不可发布：remix / import / gallery / 其它非 made；以及用了 COROS 图标包
       （design.iconSource 标记为 coros / coros-icons / official 时 fail closed）。

   ★ 与 ImportProvenance 分开：后者判「底稿能不能沿用」，不是「作者是不是你」。
     这里不 import ImportProvenance，也不复用它的结论。

   错误码：PUBLISH_NOT_YOURS；reason:
     REMIX_OF_OTHERS | GALLERY_FACE | IMPORTED_FACE | COROS_ICON_PACK |
     REPLACED_PARTS | NOT_MADE

   ★ 2026-11-29 站长改口径（只改改编这一档）：
     「改编的稿子一律不能发」把站长自己也堵死了（他改编完想上架，只拿到 REMIX_OF_OTHERS）。
     现在 remix 允许作者**显式声明**「我已改成自己的作品」后发布（`{ declaredOwn: true }`）：
       · 声明是唯一放行条件，默认没有 ⇒ 行为和以前一模一样（不声明仍然 REMIX_OF_OTHERS）；
       · 来源不丢：客户端照旧带 `derivedFrom`，服务端落一条 `usage_logs` 审计（feature=editor.publish/action=declared-own）；
       · import / gallery / COROS 图标包 **不适用**这条声明，仍然拒绝。
   ============================================================ */
import { designOriginOf, normalizeReplacedParts } from "./RemixModel.mjs";

export const PUBLISH_NOT_YOURS = "PUBLISH_NOT_YOURS";

/** Link 官方中文（G17 站长口径，REF:144 同义）。 */
export const PUBLISH_RIGHTS_MESSAGE = "仅限你自己制作的表盘：改编、图库表盘和 COROS 图标包无法发布";
/** 图标包那一档的半句（REF:180-181）。 */
export const PUBLISH_COROS_ICONS_MESSAGE = "这个表盘用的是 COROS 自家表盘里的图标，不属于你，不能发布。请在制作器里换成你自己的图标后再发布。";

const COROS_ICON_SOURCES = new Set(["coros", "coros-icons", "coros_icons", "official", "official-icons", "official_icons"]);

function isCorosIconSource(value) {
  return COROS_ICON_SOURCES.has(String(value || "").trim().toLowerCase());
}

function blocked(reason, message = PUBLISH_RIGHTS_MESSAGE) {
  return { ok: false, code: PUBLISH_NOT_YOURS, reason, message };
}

/**
 * 这份设计能不能发布。纯函数，不碰网络/数据库。
 * @param {object} design
 * @param {{declaredOwn?: boolean}} [options]
 *   declaredOwn=true 表示作者显式声明「我已把改编稿改成自己的作品」——只对 remix 生效。
 * @returns {{ok:true, declaredOwn?:boolean}|{ok:false,code:string,reason:string,message:string}}
 */
export function publishRightsOf(design, options = {}) {
  if (!design || typeof design !== "object" || Array.isArray(design)) {
    return blocked("NOT_MADE");
  }

  /* iconSource 是「这份稿用了哪套图标」的标记；COROS 官方包一律不可发布。 */
  const iconSource = design.iconSource ?? design.rights?.iconSource;
  if (isCorosIconSource(iconSource)) return blocked("COROS_ICON_PACK", PUBLISH_COROS_ICONS_MESSAGE);

  const origin = designOriginOf(design);
  if (origin !== "made") {
    /* 2026-11-29 站长口径：改编稿由作者勾「我已改成自己的作品」后可以发布。
       只放行 remix；import / gallery 仍然拒绝（那不是「我改的」，是别人给的包/图库稿）。 */
    if (origin === "remix" && options?.declaredOwn === true) return { ok: true, declaredOwn: true };
    if (origin === "remix") return blocked("REMIX_OF_OTHERS");
    if (origin === "gallery") return blocked("GALLERY_FACE");
    if (origin === "import") return blocked("IMPORTED_FACE");
    return blocked("NOT_MADE");
  }

  /* origin 丢了 but 有替换记录：说明它其实来自 Remix，fail closed。 */
  if (normalizeReplacedParts(design.replacedParts).length > 0) {
    return blocked("REPLACED_PARTS");
  }

  return { ok: true };
}
