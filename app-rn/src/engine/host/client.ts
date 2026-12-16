/**
 * client.ts —— RN ↔ 隐藏 WebView 引擎舱的请求代理。
 * 请求带 id；回复走 postMessage；超时统一报中文原因。
 */
export type EngineKind =
  | 'compile'
  | 'compilePackage'
  | 'compileCover'
  | 'parsePackage'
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
const pending = new Map<string, Pending>();
const readyWaiters = new Set<() => void>();

export function registerEngineInject(fn: ((js: string) => void) | null): void {
  inject = fn;
  if (inject && hostReady) {
    for (const done of [...readyWaiters]) done();
    readyWaiters.clear();
  }
}

export function markEngineReady(ready: boolean): void {
  hostReady = ready;
  if (ready && inject) {
    for (const done of [...readyWaiters]) done();
    readyWaiters.clear();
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
      resolve();
    };
    const timer = setTimeout(() => {
      readyWaiters.delete(done);
      reject(new Error('引擎舱还在加载，请稍后再试'));
    }, timeoutMs);
    readyWaiters.add(done);
  });
}

export function isEngineReady(): boolean {
  return hostReady;
}

/** 仅测试用：清掉注入与挂起请求。 */
export function __resetEngineHostForTests(): void {
  pending.forEach(p => clearTimeout(p.timer));
  pending.clear();
  inject = null;
  hostReady = false;
  seq = 0;
}

function nextId(): string {
  seq += 1;
  return `e${Date.now().toString(36)}-${seq}`;
}

const FN: Record<EngineKind, string> = {
  compile: '__pyylCompile',
  compilePackage: '__pyylCompilePackage',
  compileCover: '__pyylCompileCover',
  parsePackage: '__pyylParsePackage',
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
  renderScaledPngs: '__pyylRenderScaledPngs',
  linkRender: '__pyylLinkRender',
  renderIcon: '__pyylRenderIcon',
  extractImageColors: '__pyylExtractImageColors',
};

/** 发一个请求；timeoutMs 到了就 reject（编译 90KB 级 BIN 本机约 1~3 秒，留 60 秒）。 */
export function callEngine(
  kind: EngineKind,
  payload: Record<string, unknown>,
  timeoutMs = 60000,
): Promise<Record<string, unknown>> {
  /* 第一次请求才挂隐藏引擎舱；首页/详情不再创建 WebView。
     首次挂载要走 https 加载 engine.html，给它最多 30s（慢网），而不是旧常驻模式下的 8s。 */
  requestEngineHost();
  return waitForEngineReady(Math.min(timeoutMs, 30000)).then(() => {
    const send = inject;
    if (!send) throw new Error('引擎舱还没挂上：请重启 App（EngineHost 未注册）');
    const id = nextId();
    const body = JSON.stringify({...payload, id});
    // 用字符串再包一层 JSON.stringify，避免 payload 里的引号破坏注入脚本。
    const js = `window.${FN[kind]}(${JSON.stringify(body)}); true;`;

    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`引擎舱超时（${Math.round(timeoutMs / 1000)} 秒没有响应）`));
      }, timeoutMs);
      pending.set(id, {resolve, reject, timer});
      try {
        send(js);
      } catch (e) {
        clearTimeout(timer);
        pending.delete(id);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  });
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
    hostReady = true;
    return true;
  }
  if (msg.type !== 'result') return false;
  const id = String(msg.id ?? '');
  const entry = pending.get(id);
  if (!entry) return false;
  pending.delete(id);
  clearTimeout(entry.timer);
  if (msg.ok) entry.resolve(msg);
  else entry.reject(new Error(String(msg.message || '引擎返回失败')));
  return true;
}
