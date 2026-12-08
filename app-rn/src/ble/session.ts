/**
 * session.ts —— 全 App 共用的 BLE 连接。
 *
 * 为什么要有它：新手引导里连上的手表，进 App 后要能直接用来装表盘。
 * 如果每个页面各自 `new BleTransport()`，引导页一卸载连接就丢了。
 */
import {BleTransport, type WatchInfo} from './transport';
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
    const watchInfo = await this.transport.connect(id);
    const battery = await this.transport.readBattery();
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
