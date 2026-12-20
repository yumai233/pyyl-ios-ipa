/* ============================================================
   FX-1605 · 发布前的设计键修复（纯函数，浏览器 + Node 共用）
   ------------------------------------------------------------
   站长 2026-11-25 发布被拒：

     [] design/name: 未知顶层键
     [] design/layerOrder[0]: 必须是 component:<> / sprite:<> / backgroundElement:<> / nativeData:<>
     … 共 9 处

   两处都是**我们自己写出来的**，不是用户改坏的：
     · `ImportCorosPackage` 给 design 顶层塞了 `name`（schema 里名字在 manifest 上）；
     · 同一处把 `layerOrder` 写成裸 id（`c.id`），而 `layerOrder` 的键必须是 `<类>:<id>`。
   裸 id 还有个隐性后果：`withProjectedLayers` 用 `component:<id>` 去查 rank ⇒ 永远查不到，
   用户排好的层序在预览里其实没生效。

   所以这里做两件事，**幂等**：
     ① 去掉 design 顶层不属于 schema 的键（`name` 这种；名字的真源是 manifest.name）；
     ② 把 `layerOrder` 的裸 id 补成 `component:<id>`，指向已不存在的层就删掉，重复的去掉。
   ============================================================ */
import { DESIGN_KEYS, DESIGN_TOP_LEVEL_EXTRA_KEYS } from "./DesignValidate.mjs";

const LAYER_CLASSES = ["component", "sprite", "backgroundElement", "nativeData"];
const KEY_RE = /^(component|sprite|backgroundElement|nativeData):([A-Za-z0-9._-]{1,80})$/;

const isObj = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const idsOf = (list) => new Set((Array.isArray(list) ? list : []).map((item) => String(item?.id || "")).filter(Boolean));

/**
 * @param {object} design
 * @returns {{design:object, dropped:string[], orderFixed:number, orderDropped:number}}
 *   没有可修的时候**原样返回同一个对象**（调用方可以据此跳过写盘）。
 */
export function normalizeDesignForPublish(design) {
  if (!isObj(design)) return { design, dropped: [], orderFixed: 0, orderDropped: 0 };
  const dropped = [];
  let out = design;
  for (const key of Object.keys(design)) {
    if (DESIGN_KEYS.includes(key) || DESIGN_TOP_LEVEL_EXTRA_KEYS.includes(key)) continue;
    if (out === design) out = { ...design };
    delete out[key];
    dropped.push(key);
  }
  let orderFixed = 0;
  let orderDropped = 0;
  /* 2026-12-18（站长截图 MODE_COMPONENT_UNKNOWN_ID）：AOD 覆盖里只写 {id, visible:false}
     的墓碑如果对应的亮屏组件已经不存在，会在编译校验被拒。这里统一自愈掉孤儿覆盖；
     带 type+box 的 AOD 专属组件、以及 base 里确实存在的覆盖都保留。 */
  let aodOverridesDropped = 0;
  const aod = design.modeOverrides && typeof design.modeOverrides === 'object' ? design.modeOverrides.aod : null;
  if (aod && typeof aod === "object" && Array.isArray(aod.components)) {
    const baseIds = idsOf(design.components);
    const kept = aod.components.filter((item) => {
      if (!isObj(item)) return true;
      if (baseIds.has(String(item.id || ""))) return true;
      return typeof item.type === "string" && isObj(item.box);
    });
    if (kept.length !== aod.components.length) {
      aodOverridesDropped = aod.components.length - kept.length;
      if (out === design) out = { ...design };
      out.modeOverrides = { ...(design.modeOverrides || {}), aod: { ...aod, components: kept } };
    }
  }
  if (Array.isArray(design.layerOrder)) {
    const bank = {
      component: idsOf(design.components),
      sprite: idsOf(design.sprites),
      backgroundElement: idsOf(design.backgroundElements),
      nativeData: idsOf(design.nativeData),
    };
    const seen = new Set();
    const order = [];
    for (const raw of design.layerOrder) {
      const key = String(raw || "");
      if (!key) { orderDropped += 1; continue; }
      const typed = KEY_RE.exec(key);
      if (typed) {
        if (!bank[typed[1]]?.has(typed[2]) || seen.has(key)) { orderDropped += 1; continue; }
        seen.add(key);
        order.push(key);
        continue;
      }
      /* 裸 id：按「它属于哪一类层」补前缀；哪一类都不是 ⇒ 这条已经没意义了。 */
      const owner = LAYER_CLASSES.find((cls) => bank[cls].has(key));
      if (!owner) { orderDropped += 1; continue; }
      const next = `${owner}:${key}`;
      if (seen.has(next)) { orderDropped += 1; continue; }
      seen.add(next);
      order.push(next);
      orderFixed += 1;
    }
    if (orderFixed || orderDropped) {
      if (out === design) out = { ...design };
      out.layerOrder = order;
    }
  }
  return { design: out, dropped, orderFixed, orderDropped, aodOverridesDropped };
}
