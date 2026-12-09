/* ============================================================
   ImportBaseAttach —— 给草稿补一个「可以编译的底稿包」
   ------------------------------------------------------------
   FX-1660（2026-11-26，站长朋友报「切到 PACE Pro 发布，缺底稿素材」）。

   为什么需要这一步：
     · 发布必须有**目标机型**的底稿包（字模/图标/目录/config）；
     · 链接导入的草稿只带原机型的包；切到别的机型时，原包分辨率不对；
     · FX-1646 之前导入的旧稿甚至连原包都没留底；
     · 普通「开始创作」的草稿也可能本机没有任何同机型底稿。

   补包有两种合法来源，必须分开记：
     ① **原包**（origin）—— 和草稿血统同机型；补上后可直接当原包用；
     ② **目标机型包**（target）—— 用户手上没有原链接、但有一条目标机型的分享链接；
        它只作为「这次发布到 targetModel 的底稿」，**不改**草稿原来的血统。
   所以这里既可能写 origin 字段，也可能只写 `baseByModel[targetModel]`。
   发布侧优先用 `baseByModel[目标机型]`，没有才用原包并转分辨率。
   ============================================================ */

import { normalizeFirmware } from "./ImportProvenance.mjs";

export const BASE_LINK_MODEL_MISMATCH = "BASE_LINK_MODEL_MISMATCH";
export const BASE_LINK_NO_TEMPLATE = "BASE_LINK_NO_TEMPLATE";

const screenOf = (meta) => Number(meta?.sourceScreen || meta?.sourceConfig?.screen || 0) || 0;
const targetScreenOf = (model) => Number(String(model || "").split("x")[0]) || 0;

function mismatch(message) {
  return Object.assign(new Error(message), { code: BASE_LINK_MODEL_MISMATCH });
}

/** 只留「底稿包身份」，不要把整份 sourceConfig 抄进 baseByModel。 */
function identityOf(inc) {
  const out = {};
  if (String(inc.templateId || "").trim()) out.templateId = String(inc.templateId).trim();
  if (String(inc.firmwareType || "").trim()) out.firmwareType = String(inc.firmwareType).trim();
  const screen = screenOf(inc);
  if (screen) out.sourceScreen = screen;
  if (String(inc.sourceShareUrl || "").trim()) out.sourceShareUrl = String(inc.sourceShareUrl).trim();
  if (String(inc.sourceArchiveSha || "").trim()) out.sourceArchiveSha = String(inc.sourceArchiveSha).trim();
  return out;
}

/**
 * 把补回来的底稿包写进当前草稿的 importMeta。
 *
 * @param {object} current 当前 design.importMeta（可能是空对象 / 只有 baseByModel）
 * @param {object} incoming 服务端从分享链接解析出的 importMeta
 * @param {{ targetModel?: string }} [opts] 本次要发布到的机型（"416x416"）
 * @returns {object} 合并后的 importMeta（新对象）
 */
export function mergeImportBaseMeta(current, incoming, { targetModel = "" } = {}) {
  const cur = current && typeof current === "object" ? current : {};
  const inc = incoming && typeof incoming === "object" ? incoming : {};
  const templateId = String(inc.templateId || "").trim();
  if (!/^\d{1,20}$/.test(templateId)) {
    throw Object.assign(new Error("这条链接里没有可用的底稿模板编号。"), { code: BASE_LINK_NO_TEMPLATE });
  }

  const curFw = normalizeFirmware(cur.firmwareType || "");
  const incFw = normalizeFirmware(inc.firmwareType || "");
  const curScreen = screenOf(cur);
  const incScreen = screenOf(inc);
  const targetScreen = targetScreenOf(targetModel);
  const hasOrigin = Boolean(curFw || curScreen);

  /* 同一条链接相对**原包血统**算不算同机型：同屏优先，只有都没屏宽时才看固件串。 */
  const originMatch = hasOrigin && (
    (curScreen && incScreen) ? curScreen === incScreen
      : (curFw && incFw) ? curFw === incFw
        : false
  );
  /* 相对**本次目标机型**算不算同机型。 */
  const targetMatch = Boolean(targetScreen && incScreen && targetScreen === incScreen);

  if (hasOrigin && !originMatch && !targetMatch) {
    throw mismatch(
      incScreen
        ? `这条链接是 ${incScreen}px 的表盘；当前草稿原包是 ${curScreen || "未知"}px，目标机型是 ${targetScreen || "未指定"}px。请换一条原机型的、或目标机型的分享链接。`
        : "这条链接是另一款手表的表盘，和当前草稿/目标机型都不一致；请换一条同机型的分享链接。",
    );
  }
  /* 没有原血统时，这条链接就是「底稿包」本身：分辨率不同也没关系，
     发布侧会用 TargetZipBuilder 转成目标分辨率（放大超限时再明确拒绝）。 */

  const next = { ...cur };
  const identity = identityOf(inc);
  const targetKey = /^\d+x\d+$/.test(String(targetModel || "")) ? String(targetModel) : (incScreen ? `${incScreen}x${incScreen}` : "");

  /* 原包血统：同机型，或当前根本没有血统（这条链接就是它的底稿）。 */
  if (originMatch || !hasOrigin) {
    next.source = "coros-share-zip";
    next.templateId = templateId;
    if (String(inc.firmwareType || "").trim()) next.firmwareType = String(inc.firmwareType).trim();
    if (incScreen) next.sourceScreen = incScreen;
    if (identity.sourceShareUrl) next.sourceShareUrl = identity.sourceShareUrl;
    if (identity.sourceArchiveSha) next.sourceArchiveSha = identity.sourceArchiveSha;
    /* 保留当前稿子的基线；完全没有基线时才用原包这份补上。 */
    if (!cur.sourceConfig && inc.sourceConfig) next.sourceConfig = inc.sourceConfig;
    if (!Array.isArray(cur.unknownKeys) && Array.isArray(inc.unknownKeys)) next.unknownKeys = inc.unknownKeys;
  }

  /* 目标机型专用底稿：无论来源是原包还是目标包，发布到 targetKey 时优先用它。 */
  if (targetKey) {
    next.baseByModel = {
      ...(cur.baseByModel && typeof cur.baseByModel === "object" ? cur.baseByModel : {}),
      [targetKey]: identity,
    };
  }

  return next;
}
