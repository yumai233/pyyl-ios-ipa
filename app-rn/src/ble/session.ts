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
    const watchInfo = await withTimeout(this.transport.connect(id), CONNECT_TIMEOUT_MS, () => {
      void this.transport.disconnect().catch(() => {});
    });
    /* FX-2237w：连接只做连接。SystemBind（0xA5）会把时间/时区/单位/12-24 小时制一起带给手表，
       以前每次连上都做 ⇒ 只是连一下，表盘设置就可能被改。现在交给真正需要授权时
       （读槽位 / 装表盘）再懒执行，见 `transport.ensureAuthenticated()`。 */
    this.transport.setAuthHandler(
      auth.isLoggedIn()
        ? () => authenticateWatch(this.transport, watchInfo.deviceName, () => {})
        : null,
    );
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
