/**
 * 分辨率组 + 发布代表码（FX-69）
 *
 * ## 为什么要这个模块
 * COROS 的「型号代码」有 19 个，但**分辨率只有 7 种**（218/240/260/280/390/416/466）。
 * 用户实测：**用同一分辨率组里任意一个代码发布的分享链接，同组机型都能安装**
 * （例如用 W331 发布的 240×240 链接，PACE 2 / PACE 3 / APEX 4 42mm 都能装上）。
 *
 * 因此分享链接的正确组织结构是：
 *   · **发布层**：每个分辨率只用一个「代表码」（canonical）发布 → 一个表盘只要 6 份，不是 18 份；
 *   · **展示层**：飞书表格的设备列仍然写真实机型名（PACE 2 / PACE 3 / APEX 4 42mm），
 *     但链接列共用同一条（这正是 FX-68「合并为同一链接」的语义）。
 *
 * ## 铁律
 *   1. 代表码**默认值有来源**（用户实测 + 用户提供的代号表），可被用户覆盖，但**绝不自动推断**；
 *   2. 分辨率未登记的设备不进任何组（单独「未登记分辨率」），绝不猜它属于哪组；
 *   3. 本模块只做「建议与查询」，**不替用户改发布行为**——是否用代表码由用户在界面上确认。
 */
import { DEVICE_REGISTRY, resolutionOf, deviceOf } from "./CorosDeviceRegistry.mjs";

/**
 * 默认发布代表码（每个分辨率一个）。
 * 选码依据（写清楚，便于复核）：
 *   - 240×240 → W331：用户实测用 W331 发布的链接，PACE 2 / PACE 3 / APEX 4 42mm 均可安装（2026-09-20 用户确认）
 *   - 260×260 → W541：APEX 4 46mm 在售主力，且与 APEX 2 Pro / NOMAD 同组
 *   - 280×280 → B19S：VERTIX 2S 为 2 代 revision，固件较新
 *   - 390×390 → W336 / 416×416 → W332 / 218×218 → B13：该分辨率下唯一或唯一在售机型
 *   - 466×466 → W337：PACE 4 Pro（FX-113 新增），该分辨率下目前唯一机型
 */
export const DEFAULT_PUBLISH_CANONICAL = {
  "218x218": "B13",
  "240x240": "W331",
  "260x260": "W541",
  "280x280": "B19S",
  "390x390": "W336",
  "416x416": "W332",
  "466x466": "W337",
};

/** 可被用户覆盖的当前代表码表（引用恒定，便于调用方持有） */
export const PUBLISH_CANONICAL = { ...DEFAULT_PUBLISH_CANONICAL };

/** 覆盖代表码（只接受「本分辨率组内确实存在的代码」；传 null/空 表示恢复默认）。 */
export function setPublishCanonical(map = {}) {
  const out = {};
  for (const [res, code] of Object.entries(map || {})) {
    const key = String(res || "").toLowerCase();
    if (!key) continue;
    const c = String(code || "").trim().toUpperCase();
    if (!c) { delete PUBLISH_CANONICAL[key]; continue; }
    if (resolutionOf(c) !== key) continue;               // 代码不属于该分辨率组 → 拒绝（不臆造）
    PUBLISH_CANONICAL[key] = c;
  }
  return { ...PUBLISH_CANONICAL };
}

export function getPublishCanonical() {
  return { ...PUBLISH_CANONICAL };
}

/** 某分辨率的代表码；没有则返回 null（调用方必须走「未设定」分支）。 */
export function publishCodeOf(resolution) {
  const key = String(resolution || "").toLowerCase();
  return PUBLISH_CANONICAL[key] || null;
}

/** 某机型代码所属分辨率组的代表码（用于「你其实不用单独发」的提示）。 */
export function canonicalCodeOf(code) {
  const res = resolutionOf(code);
  if (!res) return null;
  return publishCodeOf(res) || null;
}

/** 该代码是否就是本组的代表码。 */
export function isCanonicalFor(code) {
  const res = resolutionOf(code);
  if (!res) return false;
  return String(publishCodeOf(res) || "").toUpperCase() === String(code || "").trim().toUpperCase();
}

/**
 * 由注册表派生分辨率组。**未登记分辨率的机型不进组**（由调用方单独处理）。
 * @param {typeof DEVICE_REGISTRY} [registry]
 * @returns {{resolution:string, codes:string[], devices:string[], canonical:string|null}[]}
 */
export function resolutionGroupsFrom(registry = DEVICE_REGISTRY) {
  const byRes = new Map();
  for (const d of registry) {
    if (!d?.watchFace) continue;
    const res = String(d.resolution || "").toLowerCase();
    if (!res) continue;
    if (!byRes.has(res)) byRes.set(res, { resolution: res, codes: [], devices: [], canonical: publishCodeOf(res) });
    const g = byRes.get(res);
    if (!g.codes.includes(d.modelCode)) g.codes.push(d.modelCode);
    const name = d.displayName;
    if (name && !g.devices.includes(name)) g.devices.push(name);
  }
  const order = (r) => {
    const m = String(r).match(/^(\d+)x(\d+)$/);
    return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
  };
  return [...byRes.values()]
    .map((g) => ({ ...g, codes: g.codes.slice().sort(), devices: g.devices.slice().sort((a, b) => a.localeCompare(b, "zh")) }))
    .sort((a, b) => order(a.resolution) - order(b.resolution));
}

/** 当前生效的分辨率组（含代表码） */
export function resolutionGroups() {
  return resolutionGroupsFrom(DEVICE_REGISTRY);
}

/**
 * 给「修改型号 / 发布」用的一句话建议。
 * @returns {{resolution:string|null, canonical:string|null, canonicalName:string|null, isCanonical:boolean, siblings:string[], text:string}}
 */
export function canonicalAdviceOf(code) {
  const res = resolutionOf(code);
  const c = canonicalCodeOf(code);
  const dev = deviceOf(c);
  if (!res) {
    return { resolution: null, canonical: null, canonicalName: null, isCanonical: false, siblings: [], text: "该机型分辨率未登记，无法给出发布建议。" };
  }
  const g = resolutionGroupsFrom().find((x) => x.resolution === res);
  if (!c) {
    return { resolution: res, canonical: null, canonicalName: null, isCanonical: false, siblings: g?.devices || [], text: `${res} 组还没有设定发布代表码。` };
  }
  const isCanon = isCanonicalFor(code);
  const text = isCanon
    ? `${res} 组的发布代表码，一条链接覆盖：${(g?.devices || []).join(" / ")}`
    : `同分辨率机型可共用链接：建议改用代表码 ${dev?.displayName || c}（${c}）发布，一条链接覆盖 ${(g?.devices || []).join(" / ")}`;
  return { resolution: res, canonical: c, canonicalName: dev?.displayName || c, isCanonical: isCanon, siblings: g?.devices || [], text };
}
