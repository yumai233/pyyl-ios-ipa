/* ============================================================
   OfficialStateFrames.mjs —— 「官方字段状态帧」用我们自己的素材库来填
   ------------------------------------------------------------
   上游 0.1.80 的这条能力：给数据字段按**状态顺序**填官方图
   （久坐：坐着 → 满了「!」→ 关闭；UV/AQI：等级 0…N）。
   我们不去搬人家的图（版权），改成**从本机官方归档构建的素材库**里取
   （`watchfaces/OfficialAssetLibrary.mjs`，索引里每条的 `key` 就是 config 键）。

   为什么要单独一层纯函数：
     · 「哪个库条目能填哪个字段」必须是**一份判据**（帧数必须够、屏幕要最接近）；
     · 设计稿里存的只是帧本身（`design.stateFrameFills`），预览与发布读的是
       **同一份** `templateFonts.icons.*` 形状 —— 所以填完之后，预览、
       发布、编译三条路走的还是原来那条通道，一个字节都不新造。
     · 纯函数：不读盘、不碰 DOM、不联网 ⇒ 可以逐条钉住。

   ⚠ 帧的**语义**（哪一帧对应哪个状态）我们没有文档证据，只有官方包里的
     文件名顺序（00/01/…）。所以界面只说「第 N 帧 / 等级 N」，不造「高温」「差」这类名字。
   ============================================================ */
import { STATE_FRAME_SETS, stateFrameSetOf } from "./StateFrames.mjs";

/** design 顶层键：用官方素材库填进来的状态帧（每类一串 PNG dataURL）。 */
export const STATE_FRAME_FILL_KEY = "stateFrameFills";

const DATA_URL_RE = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;

/** 能走这条通道的字段（= 有 `dirKey` 的状态帧集）。 */
export function stateFrameFillKinds() {
  return STATE_FRAME_SETS.map((set) => set.kind);
}

/**
 * 校验/归一一条填充。
 * @returns {{ok:true, frames:string[]} | {ok:false, code:string, message:string}}
 */
export function normalizeStateFrameFill(kind, frames) {
  const set = stateFrameSetOf(kind);
  if (!set) return { ok: false, code: "STATE_FILL_UNKNOWN_KIND", message: `不认识的字段：${kind}` };
  const list = Array.isArray(frames) ? frames : [];
  if (list.length !== set.frames) {
    return { ok: false, code: "STATE_FILL_FRAME_COUNT", message: `${set.label} 需要正好 ${set.frames} 帧（${set.framesLabel}），实际 ${list.length} 帧。` };
  }
  for (const frame of list) {
    if (typeof frame !== "string" || !DATA_URL_RE.test(frame)) {
      return { ok: false, code: "STATE_FILL_FRAME_INVALID", message: "每一帧都必须是 PNG dataURL。" };
    }
  }
  return { ok: true, frames: list.slice() };
}

/**
 * FX-1708：从**任意**素材索引里挑一组帧（云端图标包与本机资产库共用这一份判据）。
 * 规则：① key 必须等于 dirKey；② 帧数 ≥ needed；③ 目标分辨率优先 > 800 > 其它 > 没标屏幕；
 *       同档取帧数最多、面积最大的那套（最完整的一份官方美术）。
 * @returns {{ok:true, asset:object, dirKey:string} | null}
 */
export function pickFrameAsset(assets, { dirKey, frames = 1, screen = 0 } = {}) {
  const key = String(dirKey || "");
  const need = Math.max(1, Number(frames) || 1);
  if (!key) return null;
  const want = Number(screen) || 0;
  const list = Array.isArray(assets) ? assets : [];
  const candidates = list.filter((asset) => {
    if (!asset || String(asset.key || "") !== key) return false;
    const items = Array.isArray(asset.frames) ? asset.frames : [];
    return items.length >= need;
  });
  if (!candidates.length) return null;
  const rank = (asset) => {
    const screens = (Array.isArray(asset.screens) ? asset.screens : []).map(Number).filter(Number.isFinite);
    if (want && screens.includes(want)) return 0;
    if (screens.includes(800)) return 1;
    if (screens.length) return 2;
    return 3;
  };
  const sizeOf = (asset) => [Number(asset?.w ?? asset?.width) || 0, Number(asset?.h ?? asset?.height) || 0];
  const score = (asset) => {
    const count = Array.isArray(asset.frames) ? asset.frames.length : 0;
    const [w, h] = sizeOf(asset);
    return [count, w * h];
  };
  candidates.sort((a, b) => {
    const byRank = rank(a) - rank(b);
    if (byRank) return byRank;
    const [fa, aa] = score(a), [fb, ab] = score(b);
    if (fa !== fb) return fb - fa;
    if (aa !== ab) return ab - aa;
    return String(a.id || "").localeCompare(String(b.id || ""));
  });
  return { ok: true, asset: candidates[0], dirKey: key };
}

/**
 * 从素材库索引里挑一组填某个字段。
 * 规则（都是硬的，别放宽）：
 *   ① `key` 必须**等于**该字段的 `dirKey`（不按名字相似去猜）；
 *   ② 帧数 **≥** 该字段需要的帧数（多了按前 N 帧取，少了不许用）；
 *   ③ 屏幕优先：命中目标分辨率 > 800 预览 > 其它 > 没标屏幕。
 * @param {Array<{id?:string,key?:string,frames?:string[],screens?:number[],width?:number,height?:number}>} assets
 * @returns {{ok:true, asset:object, kind:string, dirKey:string} | {ok:false, code:string, message:string}}
 */
export function pickStateFrameAsset(assets, { kind, screen = 0 } = {}) {
  const set = stateFrameSetOf(kind);
  if (!set) return { ok: false, code: "STATE_FILL_UNKNOWN_KIND", message: `不认识的字段：${kind}` };
  if (!set.dirKey) return { ok: false, code: "STATE_FILL_NO_DIR", message: `${set.label} 没有帧目录键，不能按目录填。` };
  const hit = pickFrameAsset(assets, { dirKey: set.dirKey, frames: set.frames, screen });
  if (!hit) {
    return { ok: false, code: "STATE_FILL_NOT_FOUND", message: `官方素材库里没有 ${set.dirKey}（要 ${set.framesLabel}）的完整一套。` };
  }
  return { ok: true, asset: hit.asset, kind, dirKey: set.dirKey };
}

/**
 * 把 `design.stateFrameFills` 合进模板字模（预览/发布/编译共用的那一份形状）。
 * 只补**缺的**：模板自己有的帧一律优先（不覆盖官方原件）。
 * @param {object|null} templateFonts 会被就地修改；null 时返回 null
 * @param {object|null} fills `{ sedentary?: string[], uv?: string[], aqi?: string[] }`
 */
export function applyStateFrameFills(templateFonts, fills) {
  if (!templateFonts || !fills || typeof fills !== "object") return templateFonts;
  const icons = templateFonts.icons && typeof templateFonts.icons === "object" ? templateFonts.icons : (templateFonts.icons = {});
  const status = icons.status && typeof icons.status === "object" ? icons.status : (icons.status = {});
  const put = (kind, frames) => {
    const list = Array.isArray(frames) ? frames.filter((url) => typeof url === "string" && DATA_URL_RE.test(url)) : [];
    const set = stateFrameSetOf(kind);
    if (!set || list.length !== set.frames) return false;
    if (kind === "sedentary") {
      if (status.sedentary && Array.isArray(status.sedentary.frames) && status.sedentary.frames.length >= set.frames) return false;
      status.sedentary = { frames: list.slice(), source: "asset-library" };
      return true;
    }
    const iconKey = kind === "uv" ? "uvLevel" : "aqiLevel";
    const existing = icons[iconKey];
    if (existing && Array.isArray(existing.frames) && existing.frames.length >= set.frames) return false;
    icons[iconKey] = { frames: list.slice(), source: "asset-library" };
    return true;
  };
  let applied = 0;
  for (const kind of stateFrameFillKinds()) if (put(kind, fills[kind])) applied += 1;
  /* 只改 icons.*（与模板自带完全同形）；不往模板字模上挂任何新字段 ——
     多一个「已应用几条」的计数就多一份会过期的状态，界面自己去比 icons 就行。 */
  return { applied, templateFonts };
}
