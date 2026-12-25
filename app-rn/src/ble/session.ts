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

/** 连接整体超时：discoverServices 对非 COROS 设备会一直不返回（站长 2026-12-09「卡住」）。 */
const CONNECT_TIMEOUT_MS = 18000;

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
    const watchInfo = await withTimeout(this.transport.connect(id), CONNECT_TIMEOUT_MS, () => {
      void this.transport.disconnect().catch(() => {});
    });
    /* FX-2237w：连接只做连接。SystemBind（0xA5）会把时间/时区/单位/12-24 小时制一起带给手表，
       以前每次连上都做 ⇒ 只是连一下，表盘设置就可能被改。现在交给真正需要授权时
       （读槽位 / 装表盘）再懒执行，见 `transport.ensureAuthenticated()`。
       2026-12-15（站长）：「明明登录了还一直让我重新登录 / 登录完还说没登录」——
       以前只在**连接那一刻**已经登录才挂 authHandler（连接后登录 / restore 还没跑完就永远不认证）。
       现在永远挂：真正需要时先尝试用本机固化凭据恢复，恢复不了才要求用户登录。 */
    const tr = this.transport;
    tr.setAuthHandler(async () => {
      if (!auth.isLoggedIn()) await auth.restore().catch(() => false);
      if (!auth.isLoggedIn()) throw new Error('COROS_LOGIN_REQUIRED');
      await authenticateWatch(tr, watchInfo.deviceName, () => {}, watchInfo.modelNumber);
      /* 2026-12-26：对齐 CorosLink `setWatchClock`（corosNativeBleService.ts:728-758，注释明确
         “as the phone app does on every connection”）：SystemBind 成功后 best-effort 用 0x8C 对时。
         syncClock 只会对 C-Link 已核对机型且先从 0xA7 读到手表自己的 12/24 制式才写；读不到不发，
         失败不抛错、不阻塞读槽位/装表。不能 await 在 authHandler 里（否则装表前多等一轮），
         让它在独占队列里排在当前认证之后执行即可。此前 12-21 把自动对时删掉后，表快一年没校准过，
         用户表盘会出现「星期差一天（表内年份还是旧年）」这类 RTC 日期问题。 */
      void tr.syncClock().catch(() => {});
    });
    /* 2026-12-15（对齐 Link：传输失败后 Link 会断开链路）：装表失败/被手表断开时，
       同步层也要立刻把连接状态清掉，避免界面还显示已连接、用户接着往半截包上重试。 */
    tr.onLost = () => {
      if (this.info?.id === id) {
        this.info = null;
        this.emit();
      }
    };
    /* 电量只是锦上添花：读不到不影响连接（以前这里会一起卡住）。 */
    const battery = await this.transport.readBattery().catch(() => null);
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
    return this.info;
  }

  /** 连接后立即认证（Link 连接流程：身份校验通过 → SystemBind → 对时 → 保持会话）。 */
  async authenticateNow(): Promise<void> {
    await this.transport.ensureAuthenticated();
  }

  setBattery(battery: number | null): void {
    if (!this.info) return;
    this.info = {...this.info, battery};
    this.emit();
  }

  async disconnect(): Promise<void> {
    await this.transport.disconnect();
    this.info = null;
    this.emit();
  }
}

export const bleSession = new BleSession();
