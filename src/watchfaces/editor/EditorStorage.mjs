/* ============================================================
   EditorStorage —— FX-1213：草稿 / 素材的本机存储适配层
   ------------------------------------------------------------
   目的：localStorage 只有 ~5MB，草稿一多、图一大就写失败（以前只 toast）。
   现在：
     · 优先 IndexedDB（草稿 + 图片素材），localStorage 只做**兜底与镜像**；
     · `draftsRead()` / `draftsWrite()` 保持**同步**（壳层有几十处调用），
       实际落盘是异步的，`flush()` 可等待；
     · 首次启动把旧的 `fe.drafts.v2` 与 `fe.asset.*` 迁进 IDB，
       **原数据一个字节都不删**，另在 IDB 写一条 `backup:legacy` 只读备份；
     · 配额不足抛 `StorageQuotaError`（带人话文案），由壳层提示导出 JSON；
     · `exportBundle()` / `importBundle()` 是逃生口（纯 JSON，仍只在本机流转）。

   `backend` 只需四个异步方法（便于单测注入内存实现）：
     get(key) / put(key,value) / del(key) / keys(prefix)
   ============================================================ */

export const DB_NAME = "fe-editor-storage";
export const DB_VERSION = 1;
export const DRAFT_KEY = "fe.drafts.v2";
export const ASSET_PREFIX = "fe.asset.";
export const BACKUP_KEY = "backup:legacy";
export const EXPORT_FORMAT = "coros-editor-storage";
export const EXPORT_VERSION = 1;
/* FX-1256：大草稿 JSON 解析/序列化 Worker；失败退回同步 JSON，不阻断主流程。 */
export const STORAGE_WORKER_PATH = "/components/editor-storage-worker.js";

const ASSET_STORE_PREFIX = "asset:";

export class StorageQuotaError extends Error {
  constructor(message, cause, facts = {}) {
    super(message);
    this.name = "StorageQuotaError";
    this.cause = cause;
    this.scale = "quota";
    this.usage = Number.isFinite(Number(facts.usage)) ? Number(facts.usage) : null;
    this.quota = Number.isFinite(Number(facts.quota)) ? Number(facts.quota) : null;
  }
}

/* FX-1483（editor storage）：单图超过这个大小就不再静默入库，先让用户压缩/删除。 */
export const LARGE_ASSET_BYTES = 1.5 * 1024 * 1024;
/* 目标分辨率：表盘母版 800；图片素材最大保留到 800 的长边。 */
export const ASSET_MAX_EDGE = 800;

export function isWeChatUserAgent(ua = (typeof navigator !== "undefined" ? navigator.userAgent : "")) {
  return /MicroMessenger|WeChat/i.test(String(ua || ""));
}

export function formatBytes(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

/** dataURL 的字节数（base64 部分按 3/4 还原；估算用，不做解码）。 */
export function estimateDataUrlBytes(dataUrl) {
  const raw = String(dataUrl || "");
  const comma = raw.indexOf(",");
  const payload = comma >= 0 ? raw.slice(comma + 1) : raw;
  if (!payload) return 0;
  const padding = (payload.match(/=+$/) || [""])[0].length;
  return Math.max(0, Math.floor((payload.length * 3) / 4) - padding);
}

/** 纯函数：等比缩到长边 ≤ max（不放大）。 */
export function fitDimensions(width, height, max = ASSET_MAX_EDGE) {
  const w = Math.max(1, Number(width) || 0);
  const h = Math.max(1, Number(height) || 0);
  const limit = Math.max(1, Number(max) || ASSET_MAX_EDGE);
  const scale = Math.min(1, limit / Math.max(w, h));
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
    scale,
    shrunk: scale < 1,
    area: Math.max(1, Math.round(w * scale)) * Math.max(1, Math.round(h * scale)),
  };
}

export function quotaMessage(what = "数据", { usage = null, quota = null, ua = null } = {}) {
  const used = Number(usage);
  const limit = Number(quota);
  const numbers = Number.isFinite(used) && Number.isFinite(limit) && limit > 0
    ? `（已用 ${formatBytes(used)} / 上限 ${formatBytes(limit)}）`
    : "";
  const wechat = isWeChatUserAgent(ua === null ? undefined : ua)
    ? " 你现在在微信里打开：微信给网页的存储配额很小，换到系统浏览器再做表盘。"
    : "";
  return `本机存储空间不足：${what}没存下${numbers}。先删掉不用的草稿或大图，再试一次。${wechat}`;
}

/** 同步构造带真实数字的配额错误（数字由调用方先 estimate 好）。 */
export function buildQuotaError({ what = "数据", cause = null, usage = null, quota = null, ua = null } = {}) {
  return new StorageQuotaError(quotaMessage(what, { usage, quota, ua }), cause, { usage, quota });
}

/** 读 navigator.storage.estimate()；不支持时退回近似值（只用于文案，不当判据）。 */
export async function estimateStorageUsage({ storage = (typeof navigator !== "undefined" ? navigator.storage : null), local = (typeof localStorage !== "undefined" ? localStorage : null) } = {}) {
  try {
    if (storage && typeof storage.estimate === "function") {
      const est = await storage.estimate();
      const usage = Number(est?.usage);
      const quota = Number(est?.quota);
      if (Number.isFinite(usage) && Number.isFinite(quota) && quota > 0) return { usage, quota, measured: true };
    }
  } catch { /* 隐私模式 / 老浏览器 */ }
  let usage = 0;
  try {
    if (local) {
      for (let i = 0; i < Number(local.length || 0); i += 1) {
        const key = local.key(i);
        const val = key ? local.getItem(key) : "";
        usage += (String(key || "").length + String(val || "").length) * 2;
      }
    }
  } catch { /* 读不到就当 0 */ }
  return { usage, quota: 5 * 1024 * 1024, measured: false };
}

/** 写入前申请持久化（只申请一次；失败/不支持都静默，不阻断保存）。 */
let persistOnce = null;
export function persistStorage({ storage = (typeof navigator !== "undefined" ? navigator.storage : null) } = {}) {
  if (persistOnce) return persistOnce;
  persistOnce = (async () => {
    try {
      if (storage && typeof storage.persist === "function") return await storage.persist();
    } catch { /* ignore */ }
    return false;
  })();
  return persistOnce;
}


/** 各浏览器 / 内核的配额错误长得不一样，但都指向同一件事。 */
export function isQuotaError(error) {
  const name = String(error?.name || "");
  const code = Number(error?.code);
  return name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED" || code === 22 || code === 1014;
}

const isObj = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const clone = (value) => (typeof structuredClone === "function" ? structuredClone(value) : JSON.parse(JSON.stringify(value)));

/* FX-1256：大草稿的 JSON.parse / stringify 交给 Worker。Worker 不可用/超时/报错 ⇒ 同步 JSON 兜底。 */
const workerState = { worker: null, broken: false, seq: 0, pending: new Map() };

function ensureStorageWorker() {
  if (workerState.worker || workerState.broken) return workerState.worker;
  if (typeof Worker !== "function") { workerState.broken = true; return null; }
  try {
    const worker = new Worker(STORAGE_WORKER_PATH);
    worker.onmessage = (event) => {
      const data = event && event.data ? event.data : {};
      const pending = workerState.pending.get(data.id);
      if (!pending) return;
      workerState.pending.delete(data.id);
      if (data.ok) pending.resolve(data.value);
      else pending.reject(new Error(data.error || "STORAGE_WORKER_FAILED"));
    };
    worker.onerror = () => {
      workerState.broken = true;
      for (const pending of workerState.pending.values()) pending.reject(new Error("STORAGE_WORKER_ERROR"));
      workerState.pending.clear();
      try { worker.terminate(); } catch { /* ignore */ }
    };
    workerState.worker = worker;
    return worker;
  } catch {
    workerState.broken = true;
    return null;
  }
}

function workerCall(op, payload, timeoutMs = 10000) {
  const worker = ensureStorageWorker();
  if (!worker) return Promise.reject(new Error("STORAGE_WORKER_UNAVAILABLE"));
  const id = ++workerState.seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      workerState.pending.delete(id);
      workerState.broken = true;
      try { worker.terminate(); } catch { /* ignore */ }
      reject(new Error("STORAGE_WORKER_TIMEOUT"));
    }, timeoutMs);
    workerState.pending.set(id, {
      resolve: (value) => { clearTimeout(timer); resolve(value); },
      reject: (error) => { clearTimeout(timer); reject(error); },
    });
    try { worker.postMessage({ id, op, ...payload }); }
    catch (error) { clearTimeout(timer); workerState.pending.delete(id); reject(error); }
  });
}

async function parseJsonText(text) {
  const raw = String(text || "");
  if (!raw) return null;
  if (!workerState.broken) {
    try { return await workerCall("parse", { text: raw }); } catch { /* 同步兜底 */ }
  }
  return JSON.parse(raw);
}

async function stringifyJsonValue(value) {
  if (!workerState.broken) {
    try { return await workerCall("stringify", { value }); } catch { /* 同步兜底 */ }
  }
  return JSON.stringify(value);
}

function normalizeState(state) {
  const current = String(state?.current || "");
  const list = Array.isArray(state?.list) ? state.list.filter((row) => isObj(row) && typeof row.id === "string" && row.id) : [];
  return { current: list.some((row) => row.id === current) ? current : (list[0]?.id || ""), list };
}

async function parseState(raw) {
  try {
    const parsed = typeof raw === "string" ? await parseJsonText(raw) : raw;
    if (isObj(parsed) && Array.isArray(parsed.list)) return normalizeState(parsed);
  } catch { /* 坏数据当空 */ }
  return { current: "", list: [] };
}

/* ---------------- IndexedDB 后端（单 store：kv） ---------------- */

function openDatabase(factory, name, version) {
  return new Promise((resolve, reject) => {
    let request;
    try { request = factory.open(name, version); } catch (error) { reject(error); return; }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB 打不开"));
    request.onblocked = () => reject(new Error("IndexedDB 被其它标签页占用"));
  });
}

/** 真 IndexedDB 后端；浏览器不支持时返回 null（调用方自动退化 localStorage）。 */
export function createIndexedDbBackend(factory, { name = DB_NAME, version = DB_VERSION } = {}) {
  if (!factory || typeof factory.open !== "function") return null;
  let dbPromise = null;
  const db = () => {
    if (!dbPromise) {
      dbPromise = openDatabase(factory, name, version).then((handle) => {
        handle.onversionchange = () => { try { handle.close(); } catch { /* ignore */ } };
        return handle;
      }).catch((error) => { dbPromise = null; throw error; });
    }
    return dbPromise;
  };
  const run = async (mode, make) => {
    const handle = await db();
    const tx = handle.transaction("kv", mode);
    const store = tx.objectStore("kv");
    const result = await new Promise((resolve, reject) => {
      let request;
      try { request = make(store); } catch (error) { reject(error); return; }
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("IndexedDB 操作失败"));
    });
    await new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("IndexedDB 事务失败"));
      tx.onabort = () => reject(tx.error || new Error("IndexedDB 事务中止"));
    });
    return result;
  };
  return {
    async get(key) { return run("readonly", (store) => store.get(key)); },
    async put(key, value) { return run("readwrite", (store) => store.put(value, key)); },
    async del(key) { return run("readwrite", (store) => store.delete(key)); },
    async keys(prefix = "") {
      const all = await run("readonly", (store) => store.getAllKeys());
      return all.map((key) => String(key)).filter((key) => key.startsWith(prefix));
    },
  };
}

/** 单测 / 诊断用的内存后端（同样拥有四个方法）。 */
export function createMemoryBackend(seed = {}) {
  const data = new Map(Object.entries(seed));
  return {
    data,
    async get(key) { return data.has(key) ? data.get(key) : undefined; },
    async put(key, value) { data.set(key, value); },
    async del(key) { data.delete(key); },
    async keys(prefix = "") { return [...data.keys()].filter((key) => key.startsWith(prefix)); },
  };
}

/* ---------------- 适配层 ---------------- */

/**
 * @param {{
 *   backend?: object|null,
 *   local?: Storage|null,
 *   now?: () => Date,
 *   onError?: (error: Error) => void,
 * }} [options]
 */
export function createEditorStorage(options = {}) {
  const backend = options.backend || null;
  const local = options.local || null;
  const now = typeof options.now === "function" ? options.now : () => new Date();
  const onError = typeof options.onError === "function" ? options.onError : () => {};

  let mode = backend ? "idb" : "local";
  let state = { current: "", list: [] };
  let assetIds = new Set();
  const assetCache = new Map();
  let migrated = null;
  let backupAvailable = false;
  let ready = false;
  let chain = Promise.resolve();

  const localGet = (key) => {
    try { return local ? local.getItem(key) : null; } catch { return null; }
  };
  const localSet = (key, value) => {
    if (!local) throw new Error("没有 localStorage");
    local.setItem(key, value);
    return true;
  };
  const localKeys = (prefix) => {
    const out = [];
    try {
      if (!local) return out;
      /* 真实 Storage 用 length/key()（Object.keys 在部分封装里看不到数据键）。 */
      if (typeof local.key === "function" && Number.isFinite(Number(local.length))) {
        for (let index = 0; index < Number(local.length); index += 1) {
          const key = local.key(index);
          if (typeof key === "string" && key.startsWith(prefix)) out.push(key);
        }
        return out;
      }
      for (const key of Object.keys(local)) if (key.startsWith(prefix)) out.push(key);
    } catch { /* 隐私模式读不到 = 没有 */ }
    return out;
  };
  const localRemove = (key) => {
    try {
      if (!local) return false;
      local.removeItem(key);
      return true;
    } catch { return false; }
  };

  const rememberAssets = (keys) => {
    for (const key of keys) {
      if (key.startsWith(ASSET_STORE_PREFIX)) assetIds.add(key.slice(ASSET_STORE_PREFIX.length));
    }
  };

  async function init() {
    /* FX-1213：load the localStorage mirror first — it is also the fallback when IDB hangs.
       FX-1236：boot 对 init 有 6 秒上限；即使 IDB 永远不回调，draftsRead 也有镜像可读。 */
    state = await parseState(localGet(DRAFT_KEY));
    if (!backend) {
      mode = "local";
      rememberAssets(localKeys(ASSET_PREFIX).map((key) => ASSET_STORE_PREFIX + key.slice(ASSET_PREFIX.length)));
      ready = true;
      return storageInfo();
    }
    try {
      const raw = await backend.get("drafts");
      if (typeof raw === "string" && raw) {
        state = await parseState(raw);
        mode = "idb";
      } else {
        const legacyRaw = localGet(DRAFT_KEY);
        const legacyState = await parseState(legacyRaw);
        const legacyAssets = [];
        const hasLegacyDrafts = legacyRaw && legacyState.list.length > 0;
        if (hasLegacyDrafts) await backend.put("drafts", await stringifyJsonValue(legacyState));
        /* 素材即使没有草稿也要迁（草稿可能已被清、但图还留着）。 */
        for (const key of localKeys(ASSET_PREFIX)) {
          const id = key.slice(ASSET_PREFIX.length);
          const data = localGet(key);
          if (!id || typeof data !== "string") continue;
          await backend.put(ASSET_STORE_PREFIX + id, data);
          legacyAssets.push(id);
        }
        if (hasLegacyDrafts || legacyAssets.length) {
          try {
            await backend.put(BACKUP_KEY, JSON.stringify({
              at: now().toISOString(),
              drafts: legacyRaw || "",
              assets: legacyAssets,
            }));
          } catch { /* 备份写不进去不影响迁移 */ }
          migrated = { drafts: hasLegacyDrafts ? legacyState.list.length : 0, assets: legacyAssets.length };
        }
        state = hasLegacyDrafts ? legacyState : { current: "", list: [] };
        mode = "idb";
      }
      rememberAssets(await backend.keys(ASSET_STORE_PREFIX));
      try { backupAvailable = Boolean(await backend.get(BACKUP_KEY)); } catch { backupAvailable = false; }
      ready = true;
    } catch (error) {
      /* IDB 坏了 / 被禁用 / 打不开 → 全量退回 localStorage。 */
      mode = "local";
      state = await parseState(localGet(DRAFT_KEY));
      rememberAssets(localKeys(ASSET_PREFIX).map((key) => ASSET_STORE_PREFIX + key.slice(ASSET_PREFIX.length)));
      ready = true;
      onError(error instanceof Error ? error : new Error(String(error)));
    }
    return storageInfo();
  }

  function draftsRead() {
    return clone(state);
  }

  function flush() {
    chain = chain
      .then(async () => {
        const text = await stringifyJsonValue(state);
        try { localSet(DRAFT_KEY, text); } catch { /* 配额或隐私模式；IDB 主路径不受影响 */ }
        if (mode === "idb" && backend) await backend.put("drafts", text);
      })
      .catch((error) => { onError(error instanceof Error ? error : new Error(String(error))); });
    return chain;
  }

  function draftsWrite(next) {
    state = normalizeState(next);
    /* FX-1256：大草稿不在调用栈里同步 stringify；小草稿保留同步 localStorage 镜像，
       让旧工具/旧标签页与 fx1213 的“同步镜像”契约不变。 */
    const roughComponents = state.list.reduce((sum, row) => sum + (Array.isArray(row?.design?.components) ? row.design.components.length : 0), 0);
    if (state.list.length <= 5 && roughComponents <= 300) {
      try { localSet(DRAFT_KEY, JSON.stringify(state)); } catch { /* 配额或隐私模式 */ }
    }
    void flush();
    return draftsRead();
  }

  async function getAsset(id) {
    const key = String(id || "");
    if (!key) return null;
    if (assetCache.has(key)) return assetCache.get(key);
    let data = null;
    if (mode === "idb" && backend) {
      try { data = await backend.get(ASSET_STORE_PREFIX + key); } catch { data = null; }
    }
    if (typeof data !== "string" || !data) data = localGet(ASSET_PREFIX + key);
    if (typeof data === "string" && data) { assetCache.set(key, data); return data; }
    return null;
  }

  async function putAsset(id, data) {
    const key = String(id || "");
    const value = String(data || "");
    if (!key || !value) throw new Error("素材 id / 内容为空");
    /* FX-1483：写入前申请持久化（微信里尤其容易被系统回收）。 */
    await persistStorage();
    const valueBytes = estimateDataUrlBytes(value);
    const tooLargeForMirror = valueBytes > LARGE_ASSET_BYTES;
    let stored = false;
    if (mode === "idb" && backend) {
      try {
        await backend.put(ASSET_STORE_PREFIX + key, value);
        stored = true;
      } catch {
        /* IDB 写失败（配额 / 库被关）→ 下面统一尝试 localStorage 兜底 */
        stored = false;
      }
    }
    if (!stored) {
      /* FX-1483：大图绝不写 localStorage 镜像 —— 那是 5MB 配额的直接杀手。 */
      if (tooLargeForMirror) {
        const facts = await estimateStorageUsage({ local });
        throw buildQuotaError({ what: "这张大图", cause: null, usage: facts.usage, quota: facts.quota });
      }
      try {
        localSet(ASSET_PREFIX + key, value);
        stored = true;
      } catch (error) {
        const facts = await estimateStorageUsage({ local });
        throw buildQuotaError({ what: "这张图片", cause: error, usage: facts.usage, quota: facts.quota });
      }
    }
    assetCache.set(key, value);
    assetIds.add(key);
    return key;
  }

  function assetIdsOf() {
    return new Set(assetIds);
  }

  /** FX-1334：真正删掉一张本机图片（IDB 主副本 + localStorage 兜底副本 + 缓存）。
      草稿删除后，只有**不再被任何保留草稿引用**的图片才会走到这里。
      删除失败不抛异常：返回每一层的结果，调用方（界面）只负责告警，不许让删草稿失败。 */
  async function removeAsset(id) {
    const key = String(id || "");
    if (!key) return { id: key, removed: false, idb: false, local: false };
    let idb = false;
    /* 不管当前是 idb 还是 local 模式都尝试删 IDB：上一次 IDB 暂时打不开时留下的副本
       也要回收，否则下次初始化会“复活”。 */
    if (backend && typeof backend.del === "function") {
      try {
        await backend.del(ASSET_STORE_PREFIX + key);
        idb = true;
      } catch (error) {
        console.warn("[EditorStorage] 删除本机图片失败（IndexedDB）：", key, error?.message || error);
      }
    }
    const localOk = localRemove(ASSET_PREFIX + key);
    assetCache.delete(key);
    assetIds.delete(key);
    /* removed 只在「该层真的清掉」时才为 true：
       · 有 IDB 后端 ⇒ IDB 必须删成功；
       · 有 localStorage ⇒ 本层删除不能抛错。
       任何一层没清掉都返回 false，界面只 warn，不回滚删草稿。 */
    const idbOk = backend ? idb : true;
    const localLayerOk = local ? localOk : true;
    return { id: key, removed: idbOk && localLayerOk, idb, local: localOk };
  }

  async function exportBundle() {
    const assets = {};
    for (const id of [...assetIds]) {
      const data = await getAsset(id);
      if (typeof data === "string" && data) assets[id] = data;
    }
    return {
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      exportedAt: now().toISOString(),
      drafts: clone(state),
      assets,
    };
  }

  async function exportBundleText() {
    return stringifyJsonValue(await exportBundle());
  }

  /** FX-1255：导入前预览 —— 只读，不写任何东西；用于“同 id 跳过 / 不覆盖”的确认。 */
  async function previewImport(input) {
    let bundle = input;
    if (typeof input === "string") {
      try { bundle = await parseJsonText(input); } catch { throw new Error("导入失败：文件不是备份文件"); }
    }
    if (!isObj(bundle) || bundle.format !== EXPORT_FORMAT) throw new Error("导入失败：不是表盘编辑器的备份文件");
    if (!isObj(bundle.drafts) || !Array.isArray(bundle.drafts.list)) throw new Error("导入失败：缺少草稿列表");
    const existing = new Set(state.list.map((row) => row.id));
    const rows = bundle.drafts.list.filter((row) => isObj(row) && typeof row.id === "string" && row.id && isObj(row.design));
    const draftNew = rows.filter((row) => !existing.has(row.id));
    const assetEntries = isObj(bundle.assets)
      ? Object.entries(bundle.assets).filter(([id, data]) => typeof data === "string" && data && !assetIds.has(id))
      : [];
    return {
      drafts: { total: rows.length, add: draftNew.length, skip: rows.length - draftNew.length },
      assets: { total: isObj(bundle.assets) ? Object.keys(bundle.assets).length : 0, add: assetEntries.length, skip: (isObj(bundle.assets) ? Object.keys(bundle.assets).length : 0) - assetEntries.length },
      format: bundle.format,
      version: bundle.version,
      exportedAt: bundle.exportedAt || "",
    };
  }

  async function importBundle(input) {
    let bundle = input;
    if (typeof input === "string") {
      try { bundle = await parseJsonText(input); } catch { throw new Error("导入失败：文件不是备份文件"); }
    }
    if (!isObj(bundle) || bundle.format !== EXPORT_FORMAT) throw new Error("导入失败：不是表盘编辑器的备份文件");
    if (!isObj(bundle.drafts) || !Array.isArray(bundle.drafts.list)) throw new Error("导入失败：缺少草稿列表");
    const existing = new Set(state.list.map((row) => row.id));
    let addedDrafts = 0;
    let nextCurrent = state.current;
    for (const row of bundle.drafts.list) {
      if (!isObj(row) || typeof row.id !== "string" || !row.id || existing.has(row.id) || !isObj(row.design)) continue;
      state.list.push(clone(row));
      existing.add(row.id);
      addedDrafts += 1;
    }
    if (!nextCurrent && state.list.length) nextCurrent = state.list[0].id;
    let addedAssets = 0;
    if (isObj(bundle.assets)) {
      for (const [id, data] of Object.entries(bundle.assets)) {
        if (typeof data !== "string" || !data) continue;
        if (assetIds.has(id)) continue;
        await putAsset(id, data);
        addedAssets += 1;
      }
    }
    draftsWrite({ current: nextCurrent, list: state.list });
    await flush();
    return { drafts: addedDrafts, assets: addedAssets };
  }

  async function legacyBackup() {
    if (mode !== "idb" || !backend) return null;
    try {
      const raw = await backend.get(BACKUP_KEY);
      return raw ? await parseJsonText(raw) : null;
    } catch { return null; }
  }

  function storageInfo() {
    return {
      mode,
      ready,
      migrated,
      backup: backupAvailable,
      draftCount: state.list.length,
      assetCount: assetIds.size,
    };
  }

  return {
    init, draftsRead, draftsWrite, flush,
    getAsset, putAsset, removeAsset, assetIds: assetIdsOf,
    exportBundle, exportBundleText, previewImport, importBundle, legacyBackup, storageInfo,
  };
}

/* ============================================================
   P59：Studio AI 会话（按表盘存聊天 + 工具循环 + Stop/冲突/重读）
   ------------------------------------------------------------
   规则（与 C-LINK 的 AI tab 同口径）：
     · 聊天**按表盘**保存（key = watchfaceKey，不是全局一份）；
     · 每次 apply 命令 = **一步撤销**（由调用方一次 run 提交；这里只记账）；
     · 编辑器带 revision；AI 手里的 revision 过期 ⇒ CONFLICT，要求重读（不硬套）；
     · Stop：立刻停止循环；已记录的步骤保留，未执行的丢弃；
     · 模型/工具循环本身不在这里（接现有 AI）；这里只管会话状态机。
   ============================================================ */
export const AI_CHAT_VERSION = 1;

export function aiChatKey(watchfaceKey) {
  const key = String(watchfaceKey || "").trim();
  if (!key) throw new Error("aiChatKey 需要表盘 key");
  return "fe.ai.chat." + key;
}

/** 会话状态机（纯逻辑，storage 与 now 可注入）。 */
export function createStudioAiSession({ watchfaceKey, storage = null, now = () => Date.now() } = {}) {
  const key = aiChatKey(watchfaceKey);
  let state = { version: AI_CHAT_VERSION, watchfaceKey: String(watchfaceKey), messages: [], revision: null, stopped: false, updatedAt: now() };
  try {
    const raw = storage?.getItem?.(key);
    const saved = raw ? JSON.parse(raw) : null;
    if (saved && saved.version === AI_CHAT_VERSION && Array.isArray(saved.messages)) state = { ...state, ...saved, stopped: false };
  } catch { /* 隐私模式 / 坏 JSON：从空会话开始 */ }

  const persist = () => {
    state.updatedAt = now();
    try { storage?.setItem?.(key, JSON.stringify(state)); } catch { /* 写不进去不影响内存会话 */ }
    return state;
  };
  return {
    get state() { return state; },
    push(role, text, extra = {}) {
      const id = "m" + (state.messages.length + 1);
      state.messages.push({ id, role: String(role), text: String(text ?? ""), at: now(), ...extra });
      persist();
      return id;
    },
    syncRevision(revision) {
      state.revision = revision;
      persist();
    },
    canApply(revision) {
      if (state.stopped) return { ok: false, code: "AI_STOPPED", message: "已 Stop。" };
      if (state.revision === null || state.revision === undefined) return { ok: true, firstApply: true };
      if (String(revision) === String(state.revision)) return { ok: true };
      return { ok: false, code: "AI_CONFLICT", message: "revision 已过期（AI " + revision + " ≠ 编辑器 " + state.revision + "）：请重新读取文档再应用。" };
    },
    noteApply({ revision, commands = 0, label = "AI" } = {}) {
      const gate = this.canApply(revision);
      if (!gate.ok) return gate;
      if (revision !== undefined && revision !== null) state.revision = revision;
      state.messages.push({ id: "m" + (state.messages.length + 1), role: "tool", text: "apply " + (Number(commands) || 0) + " 条命令（一步撤销）：" + label, at: now(), tool: "apply_commands" });
      persist();
      return { ok: true, revision: state.revision };
    },
    stop() { state.stopped = true; persist(); return { ok: true, stopped: true }; },
    resume() { state.stopped = false; persist(); return { ok: true, stopped: false }; },
    clear() { state = { version: AI_CHAT_VERSION, watchfaceKey: String(watchfaceKey), messages: [], revision: null, stopped: false, updatedAt: now() }; persist(); return state; },
  };
}
