/**
 * client.ts —— RN ↔ 隐藏 WebView 引擎舱的请求代理。
 * 请求带 id；回复走 postMessage；超时统一报中文原因。
 */
export type EngineKind =
  | 'compile'
  | 'compilePackage'
  | 'compileWatchfaceArchive'
  | 'importWatchfaceArchive'
  | 'compileCover'
  | 'parsePackage'
  | 'readPackageEntries'
  | 'releasePackage'
  | 'registerFont'
  | 'login'
  | 'exportCredential'
  | 'restoreCredential'
  | 'forgetCredential'
  | 'clearSession'
  | 'forgetWatchKey'
  | 'sign'
  | 'bindProfile'
  | 'normalizeFont'
  | 'renderDesign'
  | 'renderFontAssets'
  | 'renderScaledPngs'
  | 'linkRender'
  | 'renderIcon'
  | 'extractImageColors';

type Pending = {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

let inject: ((js: string) => void) | null = null;
let hostReady = false;
let seq = 0;
/* FX-2762：引擎舱 WebView 每次重新就绪（重载/崩溃恢复）都换一个文档代数；
   bridge 用它作字体注册去重键的一部分，重载后不会误以为字体还在。 */
let engineEpoch = 0;
/* FX-2818（编辑器卡顿根治）：预览/拖动/改样式每次都把 300+ 张 base64 素材和全部字模帧原样
   JSON 序列化、分块注入 WebView（几十 MB），RN JS 线程 + WebView 每次都重新解析/解码。
   这里按「引擎文档代数」做素材去重：同一张 dataURL 第一次出现才带字节，之后只发短 token；
   引擎页按 token 持久缓存解码后的位图/字体/归一化字模（见 engine.html __pyylMediaImages）。 */
const MEDIA_TOKEN_PREFIX = 'pyylm:';
let mediaSeq = 0;
const mediaTokenByData = new Map<string, string>();
function resetMediaRegistry(): void {
  mediaTokenByData.clear();
  mediaSeq = 0;
}
function isInlineMediaDataUrl(value: unknown): value is string {
  return typeof value === 'string' && value.length > 16 && /^data:(?:image|font)\//i.test(value);
}
function tokenizeMediaString(raw: string): string {
  const hit = mediaTokenByData.get(raw);
  if (hit) return hit;
  const token = `${MEDIA_TOKEN_PREFIX}${engineEpoch}:${++mediaSeq}`;
  mediaTokenByData.set(raw, token);
  /* 首次出现：`token|dataURL`，引擎登记进缓存并解码；以后只发 token。 */
  return `${token}|${raw}`;
}
function compactMediaValue(value: unknown): unknown {
  if (isInlineMediaDataUrl(value)) return tokenizeMediaString(value);
  if (Array.isArray(value)) return value.map(item => compactMediaValue(item));
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.dataUrl === 'string' && isInlineMediaDataUrl(obj.dataUrl)) {
      return {...obj, dataUrl: tokenizeMediaString(obj.dataUrl)};
    }
    if (Array.isArray(obj.frames)) {
      return {...obj, frames: obj.frames.map(item => compactMediaValue(item))};
    }
  }
  return value;
}
/** 仅压缩 renderDesign 载荷里的媒体字段（引擎真正会解码的那些），design 结构原样保留。 */
export function compactRenderDesignMedia<T extends Record<string, unknown>>(payload: T): T {
  const out: Record<string, unknown> = {...payload};
  for (const key of ['assets', 'iconFrames', 'batteryFrames']) {
    const table = payload[key];
    if (!table || typeof table !== 'object' || Array.isArray(table)) continue;
    const next: Record<string, unknown> = {};
    for (const [id, value] of Object.entries(table as Record<string, unknown>)) next[id] = compactMediaValue(value);
    out[key] = next;
  }
  const official = payload.officialFonts;
  if (official && typeof official === 'object' && !Array.isArray(official)) {
    const next: Record<string, unknown> = {};
    for (const [id, entry] of Object.entries(official as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object') { next[id] = entry; continue; }
      const rec = entry as Record<string, unknown>;
      next[id] = Array.isArray(rec.images)
        ? {...rec, images: rec.images.map(item => (typeof item === 'string' ? compactMediaValue(item) : item))}
        : rec;
    }
    out.officialFonts = next;
  }
  const fonts = payload.fonts;
  if (fonts && typeof fonts === 'object' && !Array.isArray(fonts)) {
    const next: Record<string, unknown> = {};
    for (const [family, entry] of Object.entries(fonts as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object') { next[family] = entry; continue; }
      const rec = entry as Record<string, unknown>;
      next[family] = typeof rec.dataUrl === 'string' && isInlineMediaDataUrl(rec.dataUrl)
        ? {...rec, dataUrl: tokenizeMediaString(rec.dataUrl)}
        : rec;
    }
    out.fonts = next;
  }
  return out as T;
}
const pending = new Map<string, Pending>();
const readyWaiters = new Set<() => void>();
const readyRejecters = new Map<() => void, (e: Error) => void>();
/* 2026-12-26：引擎页 ready 会汇报 bundle / hasAccount 是否真的就绪。
   以前无论 ready 里 bundle=false 都当就绪，随后登录就被甩一句
   「登录模块未加载：引擎脚本没有执行」；现在坏 ready 交给 EngineHost 自动重挂重试。 */
let engineReloadHandler: (() => void) | null = null;
let badReadyTries = 0;
let lastEngineReadyError = '';
/* 2026-12-28：鸿蒙卓易通兜底——WebView 的 window.ReactNativeWebView（addJavascriptInterface）
   可能完全不存在；引擎页改用 pyyl-engine:// 隐藏 iframe 按分片发消息，EngineHost 在
   onShouldStartLoadWithRequest 里拦下 URL 交给这里拼回完整 JSON。 */
const NAV_MSG_PREFIX = 'pyyl-engine://m/';
const navChunks = new Map<string, {total: number; parts: string[]; got: number}>();

import {logRuntime} from '../../app/diagnostics/runtimeLog';

export function setEngineReloadHandler(fn: (() => void) | null): void {
  engineReloadHandler = fn;
}

export function getLastEngineReadyError(): string {
  return lastEngineReadyError;
}

/** 记录启动失败原因：等待中的 waitForEngineReady 超时时会把它带进错误文案（方便真机截图定位）。 */
export function setEngineBootError(reason: string): void {
  const text = String(reason || '').trim();
  if (text) {
    lastEngineReadyError = text;
    logRuntime('engine', 'boot-error', {reason: text});
  }
}

/** 立刻驳回正在等引擎就绪的请求，并带上真实失败原因（不再空等 30 秒）。 */
export function rejectEngineWaiters(reason: string): void {
  const text = String(reason || '').trim();
  if (text) lastEngineReadyError = text;
  const err = new Error(text ? `引擎加载失败：${text}` : '引擎舱加载失败，请稍后再试');
  const waiters = [...readyRejecters.values()];
  readyWaiters.clear();
  readyRejecters.clear();
  for (const fail of waiters) {
    try {
      fail(err);
    } catch {
      /* 单个等待者异常不影响其他等待者 */
    }
  }
  logRuntime('engine', 'waiters-rejected', {reason: text, waiters: waiters.length});
}

/** 真机 5 下分享诊断用：引擎舱客户端的当前状态快照（不含账号密码/token/私钥）。 */
export function getEngineHostDiagnostics(): Record<string, unknown> {
  return {
    hostReady,
    injectRegistered: Boolean(inject),
    engineEpoch,
    pendingCount: pending.size,
    readyWaiterCount: readyWaiters.size,
    badReadyTries,
    lastEngineReadyError,
    navChunkGroups: navChunks.size,
    engineBusy,
    foregroundQueue: engineForegroundQueue.length,
    backgroundQueue: engineBackgroundQueue.length,
    backgroundPaused: engineBackgroundPaused,
  };
}

export function registerEngineInject(fn: ((js: string) => void) | null): void {
  inject = fn;
  if (inject && hostReady) {
    for (const done of [...readyWaiters]) done();
    readyWaiters.clear();
  }
}

/** 引擎舱掉线 / 重载时，把挂起的请求立即驳回，不让它们干等到各自超时。 */
function failPending(reason: Error): void {
  for (const entry of pending.values()) {
    clearTimeout(entry.timer);
    entry.reject(reason);
  }
  pending.clear();
}

export function markEngineReady(ready: boolean): void {
  if (ready && !hostReady) engineEpoch += 1;
  if (!ready && hostReady) engineEpoch += 1;
  if (ready !== hostReady) resetMediaRegistry();
  hostReady = ready;
  if (ready && inject) {
    for (const done of [...readyWaiters]) done();
    readyWaiters.clear();
  } else if (!ready) {
    /* 加载失败或 WebView 重载：旧 pending 对应的请求已经失效，
       继续等到 60s 超时只会把调用方卡住（FX-2648 卡顿清理）。 */
    failPending(new Error('引擎舱加载失败，请稍后再试'));
  }
}

/** FX-2237h：引擎页是异步加载的；早到的渲染/编译请求等它就绪，而不是直接失败。
 *  2026-12-14：引擎舱改为按需挂载 —— 这里也负责在第一次请求时把它拉起来。 */
import {requestEngineHost} from './mount';

export function waitForEngineReady(timeoutMs = 8000): Promise<void> {
  if (hostReady && inject) return Promise.resolve();
  logRuntime('engine', 'wait-start', {timeoutMs, hostReady, inject: Boolean(inject), pending: pending.size});
  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      readyWaiters.delete(done);
      readyRejecters.delete(done);
      logRuntime('engine', 'wait-resolved', {hostReady, inject: Boolean(inject)});
      resolve();
    };
    const fail = (e: Error) => {
      clearTimeout(timer);
      readyWaiters.delete(done);
      readyRejecters.delete(done);
      logRuntime('engine', 'wait-rejected', {message: e.message});
      reject(e);
    };
    const timer = setTimeout(() => {
      const why = lastEngineReadyError.trim();
      const msg = why ? `引擎加载失败：${why}` : '引擎舱还在加载，请稍后再试';
      logRuntime('engine', 'wait-timeout', {timeoutMs, why, hostReady, inject: Boolean(inject)});
      fail(new Error(msg));
    }, timeoutMs);
    readyWaiters.add(done);
    readyRejecters.set(done, fail);
  });
}

export function isEngineReady(): boolean {
  return hostReady;
}

/** FX-2762：当前引擎 WebView 文档代数（重载/崩溃恢复后递增）。 */
export function getEngineEpoch(): number {
  return engineEpoch;
}

/** 仅测试用：清掉注入与挂起请求。 */
export function __resetEngineHostForTests(): void {
  pending.forEach(p => clearTimeout(p.timer));
  pending.clear();
  readyWaiters.clear();
  inject = null;
  hostReady = false;
  seq = 0;
  engineEpoch = 0;
  resetMediaRegistry();
  engineBusy = false;
  engineBackgroundPaused = false;
  engineForegroundQueue.length = 0;
  engineBackgroundQueue.length = 0;
  engineReloadHandler = null;
  badReadyTries = 0;
  lastEngineReadyError = '';
  navChunks.clear();
}

function nextId(): string {
  seq += 1;
  return `e${Date.now().toString(36)}-${seq}`;
}

const FN: Record<EngineKind, string> = {
  compile: '__pyylCompile',
  compilePackage: '__pyylCompilePackage',
  compileWatchfaceArchive: '__pyylCompileWatchfaceArchive',
  importWatchfaceArchive: '__pyylImportWatchfaceArchive',
  compileCover: '__pyylCompileCover',
  parsePackage: '__pyylParsePackage',
  readPackageEntries: '__pyylReadPackageEntries',
  releasePackage: '__pyylReleasePackage',
  registerFont: '__pyylRegisterFont',
  login: '__pyylLogin',
  exportCredential: '__pyylExportCredential',
  restoreCredential: '__pyylRestoreCredential',
  forgetCredential: '__pyylForgetCredential',
  clearSession: '__pyylClearSession',
  forgetWatchKey: '__pyylForgetWatchKey',
  sign: '__pyylSign',
  bindProfile: '__pyylBindProfile',
  normalizeFont: '__pyylNormalizeFont',
  renderDesign: '__pyylRenderDesign',
  renderFontAssets: '__pyylRenderFontAssets',
  renderScaledPngs: '__pyylRenderScaledPngs',
  linkRender: '__pyylLinkRender',
  renderIcon: '__pyylRenderIcon',
  extractImageColors: '__pyylExtractImageColors',
};

const INJECT_CHUNK_CHARS = 160000;
/** 大 payload（官方源稿的 base64 素材/字体/zip）一次性 evaluateJavascript 注入几十 MB 字符串，
 *  Android WebView 渲染进程容易 OOM/闪退；按块写入页面全局缓冲，最后统一执行。 */
export function injectEngineScript(send: (js: string) => void, js: string): void {
  if (js.length <= INJECT_CHUNK_CHARS) {
    send(js);
    return;
  }
  for (let i = 0; i < js.length; i += INJECT_CHUNK_CHARS) {
    const part = js.slice(i, i + INJECT_CHUNK_CHARS);
    send(i === 0
      ? `(window.__pyylInjectBuf=[]).push(${JSON.stringify(part)}); true;`
      : `window.__pyylInjectBuf.push(${JSON.stringify(part)}); true;`);
  }
  send("(function(){var s=window.__pyylInjectBuf.join('');window.__pyylInjectBuf=null;(0,eval)(s);})(); true;");
}

/**
 * Android WebView 启动引擎（2026-12-26）：
 * loadDataWithBaseURL 传 >1MB HTML 会撞 Binder 上限，页面直接加载失败 ⇒ 永远等不到 ready。
 * 改为先只加载极小的壳 HTML，再把 bundle + runtime 源码按 160KB 分块塞进页面缓冲，最后整体 eval。
 * 任何 eval 异常都立即回一条 ready(bundle:false,lastError) —— 不再干等 30 秒报「引擎舱还在加载」。
 */
export function bootEngineInPage(
  send: (js: string) => void,
  bundleJs: string,
  runtimeJs: string,
): void {
  const source = `${bundleJs}\n;\n${runtimeJs}`;
  const bufName = '__pyylEngineBootBuf';
  for (let i = 0; i < source.length; i += INJECT_CHUNK_CHARS) {
    const part = source.slice(i, i + INJECT_CHUNK_CHARS);
    send(i === 0
      ? `(window.${bufName}=[]).push(${JSON.stringify(part)}); true;`
      : `window.${bufName}.push(${JSON.stringify(part)}); true;`);
  }
  send(
    `(function(){var b=window.${bufName};window.${bufName}=null;` +
    `try{(0,eval)(b.join(''));}catch(e){window.__pyylLastError=String((e&&e.message)||e);` +
    `var m=JSON.stringify({type:'ready',bundle:!!(window.PyylEngine),` +
    `hasAccount:!!(window.PyylEngine&&window.PyylEngine.Account),` +
    `lastError:window.__pyylLastError,hasSubtle:!!(window.crypto&&window.crypto.subtle)});` +
    `var sent=false;try{if(window.ReactNativeWebView&&window.ReactNativeWebView.postMessage){` +
    `window.ReactNativeWebView.postMessage(JSON.stringify({type:'ready',bundle:!!(window.PyylEngine),` +
    `hasAccount:!!(window.PyylEngine&&window.PyylEngine.Account),lastError:window.__pyylLastError,` +
    `hasSubtle:!!(window.crypto&&window.crypto.subtle)}));sent=true;}}catch(_){}` +
    `if(!sent&&window.__pyylAndroidHost&&typeof window.__pyylNavPost==='function'){try{window.__pyylNavPost(m);}catch(_){}}` +
    `}})(); true;`,
  );
}

/**
 * 大 payload 专用注入：分块只传 **JSON 数据**，最后用 `JSON.parse` 还原再调用引擎函数。
 * 相比把几十 MB 的调用源码拼起来 `eval`，不再生成整段 JS AST，WebView 渲染进程峰值内存明显更低；
 * 每次调用使用独立的缓冲名，调用方（callEngine）也串行执行，绝不会把两次注入的块混在一起。
 */
export function injectEngineJson(
  send: (js: string) => void,
  fnName: string,
  id: string,
  json: string,
): void {
  const bufName = `__pyylInjectBuf_${String(id).replace(/[^A-Za-z0-9_]/g, '_')}`;
  for (let i = 0; i < json.length; i += INJECT_CHUNK_CHARS) {
    const part = json.slice(i, i + INJECT_CHUNK_CHARS);
    send(i === 0
      ? `(window.${bufName}=[]).push(${JSON.stringify(part)}); true;`
      : `window.${bufName}.push(${JSON.stringify(part)}); true;`);
  }
  send(
    `(function(){var b=window.${bufName};window.${bufName}=null;` +
    `var p=JSON.parse(b.join(''));p.id=${JSON.stringify(id)};` +
    `if(typeof window.${fnName}==='function')window.${fnName}(p);` +
    `})(); true;`,
  );
}

/* 引擎调用串行队列：一次只发一个 payload（含大块分块注入），避免两次调用共用缓冲/互相压垮 WebView。
 * 2026-12-26（站长：第 4 步改字体/字距/任何样式都要等十几秒才反应，息屏删除也卡）：
 * 根因是编辑器的拖动预热（最多 3 层 × 3 张）、控件槽其它页预取、息屏第 8 步预渲染都在**前台**队列里，
 * 每次改样式就排进十几张渲染，主预览只能排在它们后面。
 * 现在分两条道：
 *   · 前台（主预览 / 编译 / 登录 / 字体注册…）：永远优先；有前台排队时，尚未开始的**后台**任务全部取消；
 *   · 后台（预热、预取、预渲染）：只有在没有任何前台排队且引擎空闲时才启动；同 key 的旧后台任务被新任务顶掉；
 *     键盘弹出（正在输入文字）时整体暂停，避免渲染把输入法焦点抢走或占满 WebView。 */
type EngineJob = {
  run: () => Promise<Record<string, unknown>>;
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  background: boolean;
  backgroundKey: string;
};
let engineBusy = false;
let engineBackgroundPaused = false;
const engineForegroundQueue: EngineJob[] = [];
const engineBackgroundQueue: EngineJob[] = [];

function engineAbortError(code: string): Error {
  const err = new Error(code) as Error & {code?: string; backgroundAborted?: boolean};
  err.code = code;
  err.backgroundAborted = true;
  return err;
}

function cancelQueuedBackground(code: string): void {
  while (engineBackgroundQueue.length) {
    const job = engineBackgroundQueue.shift() as EngineJob;
    job.reject(engineAbortError(code));
  }
}

function pumpEngineQueue(): void {
  if (engineBusy) return;
  let job = engineForegroundQueue.shift();
  if (!job) {
    if (engineBackgroundPaused) return;
    job = engineBackgroundQueue.shift();
  }
  if (!job) return;
  engineBusy = true;
  void job.run().then(job.resolve, job.reject).finally(() => {
    engineBusy = false;
    pumpEngineQueue();
  });
}

function enqueueEngine(
  work: () => Promise<Record<string, unknown>>,
  opts: {background?: boolean; backgroundKey?: string} | undefined,
): Promise<Record<string, unknown>> {
  const background = opts?.background === true;
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    if (background) {
      if (engineBackgroundPaused) {
        reject(engineAbortError('ENGINE_BG_PAUSED'));
        return;
      }
      const key = String(opts?.backgroundKey || '');
      if (key) {
        for (let i = engineBackgroundQueue.length - 1; i >= 0; i--) {
          if (engineBackgroundQueue[i].backgroundKey === key) {
            const [stale] = engineBackgroundQueue.splice(i, 1);
            stale.reject(engineAbortError('ENGINE_BG_SUPERSEDED'));
          }
        }
      }
      engineBackgroundQueue.push({run: work, resolve, reject, background: true, backgroundKey: key});
    } else {
      /* 新前台任务到达：尚未开始的后台任务已无意义（旧设计稿/旧页），直接取消，只让当前正在跑的那一张收尾。 */
      cancelQueuedBackground('ENGINE_BG_PREEMPTED');
      engineForegroundQueue.push({run: work, resolve, reject, background: false, backgroundKey: ''});
    }
    pumpEngineQueue();
  });
}

/** 键盘弹出/文字输入期间调用：暂停后台渲染并取消排队中的后台任务（正在跑的那一张会自然结束）。 */
export function pauseEngineBackground(): void {
  engineBackgroundPaused = true;
  cancelQueuedBackground('ENGINE_BG_PAUSED');
}

/** 输入法收起后恢复后台渲染。 */
export function resumeEngineBackground(): void {
  engineBackgroundPaused = false;
  pumpEngineQueue();
}

/** 用户真的开始拖动：把同一预热 key 还在排队、尚未开始的后台渲染提升为前台（已发出的那一张只能自然结束）。 */
export function promoteEngineBackground(key: string): void {
  if (!key) return;
  let promoted = false;
  for (let i = 0; i < engineBackgroundQueue.length;) {
    const job = engineBackgroundQueue[i];
    if (job.backgroundKey === key) {
      engineBackgroundQueue.splice(i, 1);
      job.background = false;
      engineForegroundQueue.push(job);
      promoted = true;
    } else {
      i += 1;
    }
  }
  if (promoted) pumpEngineQueue();
}

export type EngineCallOptions = {background?: boolean; backgroundKey?: string};

/** 发一个请求；timeoutMs 到了就 reject（编译 90KB 级 BIN 本机约 1~3 秒，留 60 秒）。
 *  options.background=true 的请求走低优先级道，见上方队列说明。 */
export function callEngine(
  kind: EngineKind,
  payload: Record<string, unknown>,
  timeoutMs = 60000,
  options?: EngineCallOptions,
): Promise<Record<string, unknown>> {
  /* 第一次请求才挂隐藏引擎舱；首页/详情不再创建 WebView。
     首次挂载要走 https 加载 engine.html，给它最多 30s（慢网），而不是旧常驻模式下的 8s。
     所有调用在 JS 侧串行排队，保证大 payload 分块期间不会被另一次调用打断/覆盖缓冲。 */
  if (options?.background && engineBackgroundPaused) {
    return Promise.reject(engineAbortError('ENGINE_BG_PAUSED'));
  }
  requestEngineHost();
  return waitForEngineReady(Math.min(timeoutMs, 30000)).then(() => enqueueEngine(() => {
    const send = inject;
    if (!send) throw new Error('引擎舱还没挂上：请重启 App（EngineHost 未注册）');
    const id = nextId();
    const fnName = FN[kind];
    /* 引擎各入口都兼容「对象 / JSON 字符串」两种入参；这里只序列化一次。
       小 payload 直接调用；大 payload 走纯 JSON 分块 + JSON.parse，避免 eval 巨型脚本，
       而且大 payload **不再**额外拼一份 `window.fn(全文)` 的 JS 字符串（省一整份几十 MB 拷贝）。
       FX-2818：renderDesign 的图片/字模/字体 dataURL 先换成短 token（同一引擎代数内只首发一次），
       否则每次点选/改样式都要把几十 MB base64 重新 stringify + 分块注入 WebView。 */
    const wirePayload = kind === 'renderDesign' ? compactRenderDesignMedia(payload) : payload;
    payload = wirePayload;
    const json = JSON.stringify({...payload, id});

    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`引擎舱超时（${Math.round(timeoutMs / 1000)} 秒没有响应）`));
      }, timeoutMs);
      pending.set(id, {resolve, reject, timer});
      try {
        if (json.length <= INJECT_CHUNK_CHARS - 64) {
          injectEngineScript(send, `window.${fnName}(${json}); true;`);
        } else {
          injectEngineJson(send, fnName, id, json);
        }
      } catch (e) {
        clearTimeout(timer);
        pending.delete(id);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }, options));
}

const B64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
let b64UrlLut: Int16Array | null = null;

function decodeBase64UrlText(input: string): string {
  if (!b64UrlLut) {
    b64UrlLut = new Int16Array(128).fill(-1);
    for (let i = 0; i < B64URL_ALPHABET.length; i += 1) b64UrlLut[B64URL_ALPHABET.charCodeAt(i)] = i;
  }
  const lut = b64UrlLut;
  const bytes: number[] = [];
  let buf = 0;
  let bits = 0;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    const v = code < 128 ? lut[code] : -1;
    if (v < 0) continue;
    buf = ((buf << 6) | v) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buf >> bits) & 0xff);
    }
  }
  let out = '';
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i++];
    if (b < 0x80) out += String.fromCharCode(b);
    else if (b >= 0xc0 && b < 0xe0 && i < bytes.length) {
      out += String.fromCharCode(((b & 0x1f) << 6) | (bytes[i++] & 0x3f));
    } else if (b >= 0xe0 && b < 0xf0 && i + 1 < bytes.length) {
      const b2 = bytes[i++];
      const b3 = bytes[i++];
      out += String.fromCharCode(((b & 0x0f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f));
    } else if (b >= 0xf0 && i + 2 < bytes.length) {
      const b2 = bytes[i++];
      const b3 = bytes[i++];
      const b4 = bytes[i++];
      let cp = ((b & 0x07) << 18) | ((b2 & 0x3f) << 12) | ((b3 & 0x3f) << 6) | (b4 & 0x3f);
      cp -= 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    } else {
      out += String.fromCharCode(b);
    }
  }
  return out;
}

/**
 * 2026-12-28：处理引擎页走 pyyl-engine:// 隐藏 iframe 发来的消息（鸿蒙卓易通
 * window.ReactNativeWebView 不存在时的第二通道）。URL 形状：
 *   pyyl-engine://m/<消息id>/<第几片>/<总片数>/<base64url 分片>
 * 返回 true 表示该 URL 已被引擎舱消费（EngineHost 必须拦截，不允许真的导航）。
 */
export function handleEngineNavUrl(url: string): boolean {
  const raw = String(url || '');
  if (!raw.startsWith(NAV_MSG_PREFIX)) return false;
  const rest = raw.slice(NAV_MSG_PREFIX.length);
  const p1 = rest.indexOf('/');
  const p2 = p1 >= 0 ? rest.indexOf('/', p1 + 1) : -1;
  const p3 = p2 >= 0 ? rest.indexOf('/', p2 + 1) : -1;
  if (p1 <= 0 || p2 < 0 || p3 < 0) return true;
  const id = rest.slice(0, p1);
  const seq = Number(rest.slice(p1 + 1, p2));
  const total = Number(rest.slice(p2 + 1, p3));
  const chunk = rest.slice(p3 + 1);
  if (!id || !Number.isFinite(seq) || !Number.isFinite(total) || seq < 1 || total < 1 || seq > total) return true;
  let entry = navChunks.get(id);
  if (!entry || entry.total !== total) {
    entry = {total, parts: new Array<string>(total).fill(''), got: 0};
    navChunks.set(id, entry);
  }
  if (entry.parts[seq - 1]) return true;
  entry.parts[seq - 1] = chunk;
  entry.got += 1;
  if (entry.got < total) return true;
  navChunks.delete(id);
  const text = decodeBase64UrlText(entry.parts.join(''));
  logRuntime('engine', 'nav-message', {chunks: total, length: text.length});
  try {
    handleEngineMessage(text);
  } catch {
    /* 坏消息直接丢弃：不阻塞后续消息，等待超时/重连兜底 */
  }
  return true;
}

/** EngineHost 收到 postMessage 时调用；返回 true 表示这条消息属于引擎舱。 */
export function handleEngineMessage(raw: string): boolean {
  let msg: Record<string, unknown>;
  try {
    msg = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return false;
  }
  if (msg.type === 'ready') {
    /* 同一个文档里 runtime 结尾和启动失败兜底可能各发一次 ready，重复的忽略。 */
    if (hostReady) return true;
    logRuntime('engine', 'ready-message', {
      bundle: msg.bundle,
      hasAccount: msg.hasAccount,
      hasSubtle: msg.hasSubtle,
      lastError: msg.lastError,
    });
    /* 2026-12-26：只有 bundle 与 Account 都真正就绪才算 ready。
       以前只看 type=ready：engine 内联脚本一旦没执行/顶层抛错，ready 仍会来但 bundle=false，
       callEngine 立刻放行，登录随后报「登录模块未加载」。坏 ready 自动重挂 WebView 重试，
       等待中的登录/编译请求继续排队，用户无感。 */
    const bundleOk = msg.bundle !== false;
    const accountOk = msg.hasAccount !== false;
    const subtleOk = msg.hasSubtle !== false;
    if (!bundleOk || !accountOk || !subtleOk) {
      const detail = String(msg.lastError || '').trim();
      lastEngineReadyError = detail
        || (!bundleOk ? '引擎脚本没有正常执行'
          : !accountOk ? '登录模块为空'
            : 'WebCrypto 不可用（引擎页不是安全上下文）');
      logRuntime('engine', 'ready-invalid', {detail: lastEngineReadyError, tries: badReadyTries});
      if (engineReloadHandler && badReadyTries < 3) {
        badReadyTries += 1;
        engineReloadHandler();
        return true;
      }
      const err = new Error(`引擎初始化失败：${lastEngineReadyError}`);
      const waiters = [...readyRejecters.values()];
      readyWaiters.clear();
      readyRejecters.clear();
      for (const fail of waiters) fail(err);
      failPending(err);
      return true;
    }
    badReadyTries = 0;
    lastEngineReadyError = '';
    /* 页面 ready 必须同时唤醒 waitForEngineReady 的等待者（以前只置 hostReady，
       若 onLoadEnd 早于 ready 消息，首次调用要白等 30 秒超时）。 */
    markEngineReady(true);
    logRuntime('engine', 'ready-ok', {epoch: engineEpoch});
    return true;
  }
  if (msg.type !== 'result') return false;
  const id = String(msg.id ?? '');
  const entry = pending.get(id);
  if (!entry) return false;
  pending.delete(id);
  clearTimeout(entry.timer);
  if (msg.ok) entry.resolve(msg);
  else {
    const err = new Error(String(msg.message || '引擎返回失败')) as Error & {code?: string};
    if (msg.code) err.code = String(msg.code);
    entry.reject(err);
  }
  return true;
}
