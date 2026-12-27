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
const pending = new Map<string, Pending>();
const readyWaiters = new Set<() => void>();
const readyRejecters = new Map<() => void, (e: Error) => void>();
/* 2026-12-26：引擎页 ready 会汇报 bundle / hasAccount 是否真的就绪。
   以前无论 ready 里 bundle=false 都当就绪，随后登录就被甩一句
   「登录模块未加载：引擎脚本没有执行」；现在坏 ready 交给 EngineHost 自动重挂重试。 */
let engineReloadHandler: (() => void) | null = null;
let badReadyTries = 0;
let lastEngineReadyError = '';

export function setEngineReloadHandler(fn: (() => void) | null): void {
  engineReloadHandler = fn;
}

export function getLastEngineReadyError(): string {
  return lastEngineReadyError;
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
  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      readyWaiters.delete(done);
      readyRejecters.delete(done);
      resolve();
    };
    const fail = (e: Error) => {
      clearTimeout(timer);
      readyWaiters.delete(done);
      readyRejecters.delete(done);
      reject(e);
    };
    const timer = setTimeout(() => fail(new Error('引擎舱还在加载，请稍后再试')), timeoutMs);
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
  engineBusy = false;
  engineBackgroundPaused = false;
  engineForegroundQueue.length = 0;
  engineBackgroundQueue.length = 0;
  engineReloadHandler = null;
  badReadyTries = 0;
  lastEngineReadyError = '';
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
    `try{window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify({` +
    `type:'ready',bundle:!!(window.PyylEngine),` +
    `hasAccount:!!(window.PyylEngine&&window.PyylEngine.Account),` +
    `lastError:window.__pyylLastError}));}catch(_){}}})(); true;`,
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
       而且大 payload **不再**额外拼一份 `window.fn(全文)` 的 JS 字符串（省一整份几十 MB 拷贝）。 */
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

/** EngineHost 收到 postMessage 时调用；返回 true 表示这条消息属于引擎舱。 */
export function handleEngineMessage(raw: string): boolean {
  let msg: Record<string, unknown>;
  try {
    msg = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return false;
  }
  if (msg.type === 'ready') {
    /* 2026-12-26：只有 bundle 与 Account 都真正就绪才算 ready。
       以前只看 type=ready：engine 内联脚本一旦没执行/顶层抛错，ready 仍会来但 bundle=false，
       callEngine 立刻放行，登录随后报「登录模块未加载」。坏 ready 自动重挂 WebView 重试，
       等待中的登录/编译请求继续排队，用户无感。 */
    const bundleOk = msg.bundle !== false;
    const accountOk = msg.hasAccount !== false;
    if (!bundleOk || !accountOk) {
      const detail = String(msg.lastError || '').trim();
      lastEngineReadyError = detail || (!bundleOk ? '引擎脚本没有正常执行' : '登录模块为空');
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
