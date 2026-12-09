/* ============================================================
   R03 · 渲染缓存（素材 ImageBitmap LRU + 文本量测 LRU —— **同一个 LRU 实现**）
   ------------------------------------------------------------
   为什么两个缓存放一个文件：本仓库出过最多的一类事故是「同一能力两份实现」。
   LRU 只要写两遍，两遍的容量、逐出、close 语义必然分家 —— 而「逐出时到底 close 没 close」
   直接决定手机上内存是不是只涨不落（R03 验收 ⑤）。所以这里**只有一份 LRU**，
   素材缓存与量测缓存都是它的实例。

   内核纯度（宪法铁律 5）：本文件**不引用 document / window / navigator / OffscreenCanvas**。
   `createImageBitmap` 走 `globalThis` 探测（上游 `watchfaceBitmapCache.ts:13` 就是
   `typeof createImageBitmap !== "function"` 就返回 null），解码函数可注入
   ⇒ 同一份代码在浏览器里真解码、在 Node 尺子里用假 decode 断言逐出与 close。
   ============================================================ */

/**
 * 素材缓存容量上限（R03 验收 ⑤ 的判据数字）。
 * 出处：`CorosLink-0.1.68/src/watchfaces/watchfaceBitmapCache.ts:10`
 * `constructor(private readonly capacity = 48)`，注释 :6 自证它是"Bounded GPU-backed decode cache"。
 */
export const BITMAP_CACHE_CAPACITY = 48;

/**
 * 文本量测缓存容量。上游没有对应件（上游量测是 `WeakMap` 挂在字体对象上，
 * `watchfaceGlyphLayout.ts:4` —— 我们按 `(family,weight,style,size)` 做键，
 * 有确定的上限才好证明「连渲 60 帧不涨」）。
 */
export const METRICS_CACHE_CAPACITY = 96;

/**
 * 唯一的一份 LRU。`Map` 的插入序 = 使用序（命中后 delete+set 重申，与上游 :16-17 同法）。
 * @param {{capacity?:number, onEvict?:(value:any)=>void, name?:string}} [options]
 */
export function createLru({ capacity = BITMAP_CACHE_CAPACITY, onEvict, name = "lru" } = {}) {
  const limit = Math.max(1, Math.trunc(capacity));
  const entries = new Map();
  const stats = { name, hits: 0, misses: 0, loads: 0, failures: 0, evicted: 0, limit };

  const evict = () => {
    // 上游 :46-53：超上限就从最旧的一端逐出，并调用 close()。逐出必须有牙。
    while (entries.size > limit) {
      const oldest = entries.entries().next();
      if (oldest.done) break;
      const [key, value] = oldest.value;
      entries.delete(key);
      stats.evicted += 1;
      try { onEvict?.(value, key); } catch { /* 逐出钩子炸了不能把缓存本身带崩 */ }
    }
  };

  return {
    get size() { return entries.size; },
    get limit() { return limit; },
    keys() { return [...entries.keys()]; },
    has(key) { return entries.has(key); },
    get(key) {
      if (!entries.has(key)) { stats.misses += 1; return undefined; }
      const value = entries.get(key);
      entries.delete(key); entries.set(key, value);   // 重申为最新
      stats.hits += 1;
      return value;
    },
    /** 直接写入（调用方自己保证 value 合法）。返回 value 方便链式。 */
    set(key, value) {
      entries.delete(key); entries.set(key, value);
      evict();
      return value;
    },
    /**
     * 取值，没有就算。`compute` 返回 `null`/`undefined`/抛错 ⇒ **不缓存**
     * （对齐上游 :34-37 失败即 delete：负缓存会把「素材后来补上了」这种正常修复永久钉死）。
     * `compute` 允许是 async，但**本方法同步返回**，需要异步的调用方用 `rememberAsync`。
     */
    remember(key, compute) {
      const held = this.get(key);
      if (held !== undefined) return held;
      const value = compute();
      if (value === null || value === undefined) { stats.failures += 1; return undefined; }
      stats.loads += 1;
      return this.set(key, value);
    },
    /** 异步版。同一 key 的并发请求共用一个 promise（上游 :20-27 缓存的就是 promise）。 */
    async rememberAsync(key, compute) {
      const held = this.get(key);
      if (held !== undefined) return held;
      const pending = (async () => {
        const value = await compute();
        if (value === null || value === undefined) throw new Error("EMPTY");
        return value;
      })();
      entries.delete(key); entries.set(key, pending);
      evict();
      try {
        const value = await pending;
        // promise  fulfilled 后把槽位换成值本身，逐出时才能 close 到实体。
        entries.delete(key); entries.set(key, value);
        stats.loads += 1;
        evict();
        return value;
      } catch {
        if (entries.get(key) === pending) entries.delete(key);
        stats.failures += 1;
        return undefined;
      }
    },
    delete(key) {
      if (!entries.has(key)) return false;
      const value = entries.get(key);
      entries.delete(key);
      try { onEvict?.(value, key); } catch { /* 同上 */ }
      return true;
    },
    clear() {
      for (const [key, value] of entries) { try { onEvict?.(value, key); } catch { /* 同上 */ } }
      entries.clear();
    },
    stats() { return { ...stats, size: entries.size }; }
  };
}

/** 能不能用 `createImageBitmap`（没有就退回调用方自己给的 decode）。 */
export function hasImageBitmap(env = globalThis) {
  return typeof env?.createImageBitmap === "function";
}

/** 上游 :23-26 的解码选项，逐字照抄（premultiply 决定 alpha 混合的 correctness）。 */
export const IMAGE_BITMAP_OPTIONS = { premultiplyAlpha: "premultiply", colorSpaceConversion: "default" };

/**
 * 素材仓：`id → 可 drawImage 的东西`。**唯一带容量与 close 语义的素材入口**。
 *
 * `load(assetId)` 由外壳注入（浏览器侧从 design package 的 `assets/images/<id>.png` 取字节；
 * Node 尺子里返回假对象也能跑），`decode(bytes)` 默认走 `createImageBitmap`，没有就原样透传。
 *
 * 条目形状固定：`{ image, width, height, assetId }`。逐出与 `clear()` 都会
 * `image.close?.()`（上游 :52 `oldest[1].bitmap?.close()`）—— 这是验收 ⑤「无内存持续增长」的硬要求。
 */
export function createAssetStore({ load, decode, capacity = BITMAP_CACHE_CAPACITY } = {}) {
  const decodeBytes = decode || (async (bytes) => {
    if (!hasImageBitmap()) return bytes;           // Node 尺子：把 load 的返回值当 drawable 直接收下
    return globalThis.createImageBitmap(bytes, IMAGE_BITMAP_OPTIONS);
  });
  const cache = createLru({
    capacity,
    name: "assets",
    onEvict: (value) => { if (value && typeof value.image?.close === "function") value.image.close(); }
  });
  const sizes = new Map();   // 只在解码成功后记，失败不记（免得尺寸表先长）

  return {
    /** @returns {Promise<{image:any,width:number,height:number,assetId:string}|null>} */
    async get(assetId) {
      if (typeof assetId !== "string" || !assetId) return null;
      const held = cache.get(assetId);
      if (held) return held;
      return cache.rememberAsync(assetId, async () => {
        const bytes = typeof load === "function" ? await load(assetId) : null;
        if (!bytes) return null;
        const image = await decodeBytes(bytes);
        if (!image) return null;
        const width = image.width ?? image.naturalWidth ?? 0;
        const height = image.height ?? image.naturalHeight ?? 0;
        if (!(width > 0) || !(height > 0)) return null;
        sizes.set(assetId, { width, height });
        return { image, width, height, assetId };
      });
    },
    size: () => cache.size,
    keys: () => cache.keys(),
    clear: () => { cache.clear(); sizes.clear(); },
    stats: () => ({ ...cache.stats(), decoded: sizes.size })
  };
}

/**
 * 文本量测缓存（整族量测的结果按 `(family,weight,style,size)` 复用）。
 * R03 §2.7 原话是「数字精灵按 (type, style) 缓存，不要每次重画」——
 * 本轮预览走 `fillText` 不生成精灵，需要复用的是**量测**，所以这里缓存的是量测结果。
 * 偏差与代价写在 `docs/R03-STATUS.md`。
 */
export function createMetricsCache({ capacity = METRICS_CACHE_CAPACITY } = {}) {
  return createLru({ capacity, name: "metrics" });
}

/** 量测缓存的键。**唯一来源** —— 写两遍键格式必然一份带 size 一份不带。 */
export function metricsKey({ fontFamily = "", fontWeight = 400, fontStyle = "normal", fontSize = 0 }) {
  return `${fontFamily || "-"}|${fontWeight}|${fontStyle}|${Math.round(fontSize * 1000) / 1000}`;
}
