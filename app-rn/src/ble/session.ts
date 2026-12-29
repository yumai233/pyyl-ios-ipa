/**
 * session.ts —— 全 App 共用的 BLE 连接。
 *
 * 为什么要有它：新手引导里连上的手表，进 App 后要能直接用来装表盘。
 * 如果每个页面各自 `new BleTransport()`，引导页一卸载连接就丢了。
 */
import {BleTransport, type WatchInfo} from './transport';
import {authenticateWatch} from './authFlow';
import {auth} from './auth';
import {resolveWatchModel, binMagicFor, type ResolvedWatch} from './models';
import type {WatchTarget} from '../domain/types';
import {logRuntime} from '../app/diagnostics/runtimeLog';

export type ConnectedWatch = {
  id: string;
  name: string;
  battery: number | null;
  connectedAt: number;
  info: WatchInfo | null;
  /** 通过设备名 / 型号串认出来的机型；认不出就是 null（不许猜）。 */
  target: WatchTarget | null;
  magic: string | null;
  resolvedBy: ResolvedWatch['source'] | null;
};

type Listener = () => void;

/** 连接整体超时（对齐 C-LINK `clink-ble` 的 connect deadline = 60s，含连接+发现服务+订阅）。 */
const CONNECT_TIMEOUT_MS = 60000;

function withTimeout<T>(task: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try {
        onTimeout();
      } catch {}
      reject(new Error(`连接超时（${Math.round(ms / 1000)} 秒）：这台设备可能不是高驰手表`));
    }, ms);
    task.then(
      value => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

class BleSession {
  readonly transport = new BleTransport();
  private info: ConnectedWatch | null = null;
  private listeners = new Set<Listener>();
  private sessionDiag = {
    connectCount: 0,
    authHandlerCalls: 0,
    authRestoreAttempts: 0,
    authOkCount: 0,
    authFailedCount: 0,
    authLastError: '',
    lostCount: 0,
    lastLostAt: 0,
    disconnectCount: 0,
    lastDisconnectAt: 0,
  };

  get connected(): ConnectedWatch | null {
    return this.info;
  }

  get target(): WatchTarget | null {
    return this.info?.target ?? null;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    this.listeners.forEach(fn => {
      try {
        fn();
      } catch {}
    });
  }

  async connect(id: string, fallbackName: string): Promise<ConnectedWatch> {
    const started = Date.now();
    logRuntime('ble', 'session-connect-start', {id, hasOld: Boolean(this.info || this.transport.isConnected)});
    /* 对齐 Link `engine.ts:196-197`：每次连接前先断开旧会话（同一时刻只保留一条连接）。 */
    if (this.info || this.transport.isConnected) {
      try {
        await this.transport.disconnect();
      } catch {
        /* 旧链已经断了 */
      }
      this.info = null;
      this.emit();
    }
    let watchInfo: WatchInfo;
    try {
      watchInfo = await withTimeout(this.transport.connect(id), CONNECT_TIMEOUT_MS, () => {
        logRuntime('ble', 'session-connect-timeout', {id, elapsedMs: Date.now() - started});
        void this.transport.disconnect().catch(() => {});
      });
    } catch (error) {
      logRuntime('ble', 'session-transport-failed', {
        id,
        elapsedMs: Date.now() - started,
        error: String((error as {message?: unknown})?.message || error),
      });
      throw error;
    }
    logRuntime('ble', 'session-transport-ok', {id, elapsedMs: Date.now() - started, name: watchInfo.deviceName || fallbackName});
    /* FX-2237w：连接只做连接。SystemBind（0xA5）会把时间/时区/单位/12-24 小时制一起带给手表，
       以前每次连上都做 ⇒ 只是连一下，表盘设置就可能被改。现在交给真正需要授权时
       （读槽位 / 装表盘）再懒执行，见 `transport.ensureAuthenticated()`。
       2026-12-15（站长）：「明明登录了还一直让我重新登录 / 登录完还说没登录」——
       以前只在**连接那一刻**已经登录才挂 authHandler（连接后登录 / restore 还没跑完就永远不认证）。
       现在永远挂：真正需要时先尝试用本机固化凭据恢复，恢复不了才要求用户登录。 */
    const tr = this.transport;
    tr.setAuthHandler(async () => {
      this.sessionDiag.authHandlerCalls += 1;
      const authStarted = Date.now();
      logRuntime('ble', 'session-auth-handler-start', {loggedIn: auth.isLoggedIn(), deviceName: watchInfo.deviceName || ''});
      try {
        if (!auth.isLoggedIn()) {
          this.sessionDiag.authRestoreAttempts += 1;
          logRuntime('ble', 'session-auth-restore-start', {});
          let restored = false;
          if (!auth.isLoggedIn()) await auth.restore().catch(() => false);
          restored = auth.isLoggedIn();
          if (restored) this.sessionDiag.authOkCount += 1;
          logRuntime('ble', 'session-auth-restore-done', {restored, elapsedMs: Date.now() - authStarted});
        }
        if (!auth.isLoggedIn()) throw new Error('COROS_LOGIN_REQUIRED');
        await authenticateWatch(tr, watchInfo.deviceName, () => {}, watchInfo.modelNumber);
        this.sessionDiag.authOkCount += 1;
        this.sessionDiag.authLastError = '';
        logRuntime('ble', 'session-auth-handler-ok', {elapsedMs: Date.now() - authStarted});
      } catch (error) {
        const message = String((error as {message?: unknown})?.message || error);
        this.sessionDiag.authFailedCount += 1;
        this.sessionDiag.authLastError = message.slice(0, 240);
        logRuntime('ble', 'session-auth-handler-error', {elapsedMs: Date.now() - authStarted, error: message});
        throw error;
      }
      /* 2026-12-26（用户反馈：工具把 24h 手表改成了 12h，要求「本来什么时间制就保持什么」）：
         不再在认证/装表后自动调用 syncClock。SYNC_TIME(0x8C) 的 payload[6] 会写 12/24 小时制标志，
         只要对手表 0xA7 开关字解析有任何偏差就会改写用户的时间制；26.12.26 加入自动对时后出现此反馈，
         因此这里彻底不写时钟/设置。连接、读槽位、装表、编辑器都不改手表时间制（与 C-Link 刻意不碰
         watch settings 一致）；syncClock 只保留为显式入口，且仍严格先读 0xA7 bit13 才写。 */
    });
    /* 2026-12-15（对齐 Link：传输失败后 Link 会断开链路）：装表失败/被手表断开时，
       同步层也要立刻把连接状态清掉，避免界面还显示已连接、用户接着往半截包上重试。 */
    tr.onLost = () => {
      this.sessionDiag.lostCount += 1;
      this.sessionDiag.lastLostAt = Date.now();
      logRuntime('ble', 'session-lost', {id, hadSession: this.info?.id === id});
      if (this.info?.id === id) {
        this.info = null;
        this.emit();
      }
    };
    /* 电量只是锦上添花：读不到不影响连接（以前这里会一起卡住）。FX-2801：整体最多等 6 秒。 */
    const batteryStarted = Date.now();
    const battery = await withTimeout(this.transport.readBattery().catch(() => null), 6000, () => {
      logRuntime('ble', 'session-read-battery-timeout', {id, elapsedMs: Date.now() - batteryStarted});
    })
      .catch(() => null);
    logRuntime('ble', 'session-read-battery-done', {id, battery, elapsedMs: Date.now() - batteryStarted});
    const resolved = resolveWatchModel(watchInfo.deviceName, watchInfo.modelNumber);
    this.info = {
      id,
      name: watchInfo.deviceName || fallbackName,
      battery,
      connectedAt: Date.now(),
      info: watchInfo,
      target: resolved?.target ?? null,
      magic: resolved ? binMagicFor(resolved.target) : null,
      resolvedBy: resolved?.source ?? null,
    };
    this.emit();
    logRuntime('ble', 'session-connect-done', {
      id,
      elapsedMs: Date.now() - started,
      model: resolved?.target?.id || '',
      resolvedBy: resolved?.source || '',
      battery,
    });
    return this.info;
  }

  /** 连接后立即认证（Link 连接流程：身份校验通过 → SystemBind → 对时 → 保持会话）。 */
  async authenticateNow(): Promise<void> {
    const started = Date.now();
    logRuntime('ble', 'session-auth-start', {});
    try {
      await this.transport.ensureAuthenticated();
      logRuntime('ble', 'session-auth-done', {elapsedMs: Date.now() - started});
    } catch (error) {
      logRuntime('ble', 'session-auth-failed', {
        elapsedMs: Date.now() - started,
        error: String((error as {message?: unknown})?.message || error),
      });
      throw error;
    }
  }

  setBattery(battery: number | null): void {
    if (!this.info) return;
    this.info = {...this.info, battery};
    this.emit();
  }

  async disconnect(): Promise<void> {
    const started = Date.now();
    const id = this.info?.id || '';
    logRuntime('ble', 'session-disconnect-start', {id, transportConnected: this.transport.isConnected});
    try {
      await this.transport.disconnect();
      logRuntime('ble', 'session-disconnect-done', {id, elapsedMs: Date.now() - started});
    } catch (error) {
      logRuntime('ble', 'session-disconnect-error', {
        id,
        elapsedMs: Date.now() - started,
        error: String((error as {message?: unknown})?.message || error),
      });
      throw error;
    } finally {
      this.sessionDiag.disconnectCount += 1;
      this.sessionDiag.lastDisconnectAt = Date.now();
      this.info = null;
      this.emit();
    }
  }

  /** FX-2813：诊断导出用 — 当前会话全量摘要（手表信息/解析结果/认证调用统计，不含凭据）。 */
  getDiagnostics(): Record<string, unknown> {
    const cur = this.info;
    return {
      connected: Boolean(cur),
      transportConnected: this.transport.isConnected,
      watch: cur ? {
        id: cur.id,
        name: cur.name,
        battery: cur.battery,
        connectedAt: cur.connectedAt,
        info: cur.info,
        target: cur.target,
        magic: cur.magic,
        resolvedBy: cur.resolvedBy,
      } : null,
      stats: {...this.sessionDiag},
    };
  }
}

export const bleSession = new BleSession();
