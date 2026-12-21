/**
 * connection.ts —— 全 App 唯一的「找表 / 连表」入口（FX-2171）。
 *
 * 站长 2026-12-11：
 *   · 「打开默认自动连接上次已经连接过的手表，这个非常重要」；
 *   · 「设备页三个点 → 扫描附近手表，相当于断开蓝牙重新连接，这个软件就会卡住，
 *      下面不会弹出具体有哪些手表」；
 *   · 「所有连接的路径应该复用，逻辑应该复用，界面应该复用」。
 *
 * 于是把扫描/连接/记住设备从各页面里抽出来：
 *   · 只有这一份扫描状态与 12 秒计时；
 *   · 扫描前不再 **等待** 断连（旧实现里 `await bleSession.disconnect()` 一旦不回，
 *     扫描永远不会开始，界面就「卡住」）——断连放后台，扫描立刻开始；
 *   · 连接成功统一 `rememberDevice`；
 *   · FX-2667（站长：「App 打开后好像不会自己连手表，非得我手动；机制我希望和 Link 一样」）：
 *     **打开软件 / 回前台 / 进设备页自动静默连回上次那只手表**（bootstrap / connectSilently）——
 *     只用本机记住的 known[0]，只在已有蓝牙权限时尝试（不弹权限），身份不符直接失败不弹窗；
 *     失败不挡首屏，用户仍可点「连接上次的手表 / 查找其他手表」手动连。
 *   · 连接时先断旧链 → 身份校验（通过前绝不签名）→ SystemBind 认证 → 对时 → 保持一条会话；
 *     操作排队执行；传输失败由传输层关闭链路。
 *
 * UI 用 `WatchConnectSheet`（同一张面板：引导页 / 设备页 / 编辑器装机都能用）。
 */
import {bleSession, type ConnectedWatch} from './session';
import type {ScannedDevice} from './transport';
import {hasBlePermissions, requestBlePermissions} from './permissions';
import {listKnownDevices, rememberDevice, type KnownDevice} from './knownDevices';
import {listBondedDevices, isCorosLike} from './bonded';
import {decideIdentity, rotatedSerialMatches} from './watchIdentity';
import {isCorosLoginRequiredError} from './protocol';

/**
 * 2026-12-15（站长：「只显示英文超时，不说发生了什么、该怎么做」）：
 * 把 BLE 原始错误翻成用户能行动的中文。保留原始信息只放在句尾括号里，
 * 主要信息必须是「可能原因 + 下一步」。
 */
export function friendlyConnectError(error: unknown, deviceName = ''): string {
  const raw = error instanceof Error ? error.message : String(error || '');
  const label = deviceName ? `「${deviceName}」` : '这只手表';
  if (/permission|not authorized|denied|unauthor/i.test(raw)) {
    return `没有蓝牙权限，连不上${label}。请到系统设置里允许本 App 使用「附近设备/蓝牙」，再回来重试。`;
  }
  if (/powered off|bluetooth.*(off|disabled)|BLE.*off|state.*off/i.test(raw)) {
    return `手机蓝牙没打开，连不上${label}。请先打开手机蓝牙，再点「重试上次的手表」。`;
  }
  if (/COROS_LOGIN|AUTH_REQUIRED|没登录|需要先登录/i.test(raw)) {
    return `连接${label}需要先登录高驰账号（手表绑定认证）。请登录绑定这只手表的高驰账号，再重试。`;
  }
  if (/AUTH_FAILED|认证|key|账号不|different|otherAccount|rejected/i.test(raw)) {
    return `${label}没有通过高驰账号认证：它可能绑定了另一个高驰账号。请登录那只表绑定的账号；如果刚换过账号，先打开高驰 App 连一次这只表，再回来重试。`;
  }
  if (/超时|timeout|timed out/i.test(raw)) {
    return `没连上${label}：可能没开机、离手机太远，或正被另一台手机/高驰 App 占用。请把手表放在手机旁边，退出高驰 App、关掉另一台手机的蓝牙，再点「重试上次的手表」；如果还不行，点「扫描附近手表」重新找。`;
  }
  if (/not found|device not found|not connected|133|GATT|connection|connect failed|failed to connect/i.test(raw)) {
    return `系统找不到或连不上${label}：可能已经关机、离开范围，或蓝牙被别的设备占用。请确认手表已开机并在附近；还不行就扫描一次，确认它现在是否在广播。`;
  }
  return `没连上${label}：${raw || '蓝牙没有响应'}。请确认手表已开机、在手机旁边，并且没有被另一台手机/高驰 App 占用；再试一次或扫描附近手表。`;
}

/** 同名/换地址但身份对不上时，等用户点「仍然连接」的那只设备（对齐 Link refuseIdentity）。 */
export type WatchIdentityMismatch = {
  deviceId: string;
  deviceName: string;
  rememberedId: string;
  rememberedName: string;
};

export type ConnectionSnapshot = {
  scanning: boolean;
  /** 12 秒扫描窗口是否已经结束（决定空列表提示用哪一句）。 */
  scanElapsed: boolean;
  devices: ScannedDevice[];
  known: KnownDevice[];
  connectingId: string | null;
  permissionDenied: boolean;
  error: string;
  /** 启动时正在自动连上次那只表。 */
  autoConnecting: boolean;
  connected: ConnectedWatch | null;
  /** Link 同口径：刚发现一只身份对不上的表，未签名/未发数据，等用户确认「仍然连接」。 */
  identityMismatch: WatchIdentityMismatch | null;
};

type Listener = () => void;

const SCAN_WINDOW_MS = 12_000;
/** FX-2667：静默自动重连的冷却窗口（启动 / 回前台 / 进设备页不重复轰炸蓝牙）。 */
const SILENT_COOLDOWN_MS = 60_000;

class WatchConnection {
  private snapshot: ConnectionSnapshot = {
    scanning: false,
    scanElapsed: false,
    devices: [],
    known: [],
    connectingId: null,
    permissionDenied: false,
    error: '',
    autoConnecting: false,
    connected: null,
    identityMismatch: null,
  };
  private listeners = new Set<Listener>();
  private scanTimer: ReturnType<typeof setTimeout> | null = null;
  /* FX-2236：扫描结果批量刷新（每台设备一次 setState 会把扫描页卡死）。 */
  private pendingScanDevices: ScannedDevice[] = [];
  private scanFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private lastScanTap = 0;
  private lastSilentAt = 0;
  /** FX-2689：连接/扫描互斥令牌 —— 开始扫描或手动断开会让正在进行的连接立刻作废，防止两套 BLE 操作并发卡死。 */
  private connectSeq = 0;

  constructor() {
    bleSession.subscribe(() => this.patch({connected: bleSession.connected}));
  }

  getSnapshot = (): ConnectionSnapshot => this.snapshot;

  subscribe = (fn: Listener): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  private patch(next: Partial<ConnectionSnapshot>): void {
    this.snapshot = {...this.snapshot, ...next};
    this.listeners.forEach(fn => {
      try {
        fn();
      } catch {}
    });
  }

  /** 只读本机记住过的手表（纯本地存储，不触发扫描、不申请权限、不碰蓝牙）。 */
  async refreshKnown(): Promise<KnownDevice[]> {
    const known = await listKnownDevices().catch(() => [] as KnownDevice[]);
    this.patch({known});
    return known;
  }

  /**
   * FX-2667：启动时自动连回上次记住的手表（AppGate 在恢复登录 + refreshKnown 之后调用）。
   * 不申请权限、不弹窗、失败安静；启动时只尝试一次。
   */
  async bootstrap(): Promise<void> {
    const known = this.snapshot.known.length ? this.snapshot.known : await this.refreshKnown().catch(() => []);
    if (!known.length || bleSession.connected) return;
    await this.connectSilently();
  }

  /**
   * FX-2667：后台静默连回 known[0]（上次连接过的手表）。
   *   · 只在已有蓝牙权限且蓝牙空闲时尝试，不请求权限；
   *   · 冷却 60 秒（启动 / 回前台 / 进设备页都会调，避免重复发起）；
   *   · 身份校验不通过、超时都安静失败，保留手动连接入口。
   */
  async connectSilently(): Promise<ConnectedWatch | null> {
    if (bleSession.connected) return bleSession.connected;
    if (this.snapshot.connectingId || this.snapshot.autoConnecting) return null;
    const now = Date.now();
    if (now - this.lastSilentAt < SILENT_COOLDOWN_MS) return null;
    const known = this.snapshot.known.length ? this.snapshot.known : await this.refreshKnown().catch(() => []);
    const last = known[0];
    if (!last) return null;
    const allowed = await hasBlePermissions().catch(() => false);
    if (!allowed) return null;
    this.lastSilentAt = now;
    this.patch({autoConnecting: true, error: ''});
    try {
      return await this.connect({id: last.id, name: last.name || ''}, {mode: 'background'});
    } finally {
      this.patch({autoConnecting: false});
    }
  }

  /** 开始扫描。返回 false = 没有蓝牙权限。 */
  async startScan(): Promise<boolean> {
    if (this.snapshot.scanning) return true;
    const now = Date.now();
    if (now - this.lastScanTap < 500) return true;
    this.lastScanTap = now;

    const ok = await requestBlePermissions();
    this.patch({permissionDenied: !ok});
    if (!ok) return false;

    /* FX-2689：扫描/连接互斥。进设备页的静默自动连接可能还在飞，这里先把令牌作废并清掉
       connectingId/autoConnecting，再断开旧链 —— 否则 connectToDevice 和 startDeviceScan
       会同时压在原生 BLE 栈上，页面就像卡死一样。 */
    this.connectSeq += 1;
    this.patch({connectingId: null, autoConnecting: false});
    /* 已连接时手表不会广播：先断旧链，最多等一个短窗口再扫。
       旧实现完全不等（disconnect 与 scan 同时打在原生 BLE 栈上，部分机型会卡住整页）；
       现在有上限（900ms），正常断开几十毫秒就继续，超时也绝不把扫描拖死。 */
    if (bleSession.connected || bleSession.transport.isConnected || this.snapshot.connected) {
      this.patch({connected: null});
      await Promise.race([
        bleSession.disconnect().catch(() => {}),
        new Promise<void>(resolve => setTimeout(resolve, 900)),
      ]);
    } else {
      /* 启动时的自动连接可能还挂着（connectToDevice 最长 15 秒）：扫描前先取消它，
         否则原生层会把新的 scan 请求丢掉。 */
      void bleSession.transport.disconnect().catch(() => {});
    }

    try {
      bleSession.transport.stopScan();
    } catch {}
    this.patch({scanning: true, scanElapsed: false, devices: [], error: '', identityMismatch: null});
    try {
      bleSession.transport.scan(
        d => {
          if (this.snapshot.devices.some(x => x.id === d.id)) return;
          if (this.pendingScanDevices.some(x => x.id === d.id)) return;
          this.pendingScanDevices.push(d);
          if (this.scanFlushTimer) return;
          this.scanFlushTimer = setTimeout(() => {
            this.scanFlushTimer = null;
            const add = this.pendingScanDevices;
            this.pendingScanDevices = [];
            if (!add.length) return;
            const cur = this.snapshot;
            const merged = [...cur.devices, ...add.filter(x => !cur.devices.some(y => y.id === x.id))];
            this.patch({devices: merged});
          }, 180);
        },
        msg => {
          if (this.scanTimer) clearTimeout(this.scanTimer);
          this.scanTimer = null;
          this.patch({scanning: false, scanElapsed: true, error: msg});
        },
      );
    } catch (e) {
      this.patch({
        scanning: false,
        scanElapsed: true,
        error: e instanceof Error ? e.message : '扫描失败（请确认蓝牙已打开）',
      });
      return true;
    }

    /* FX-2226：已配对 / 正被高驰 App 连着的手表**不会广播**，扫描永远看不到。
       把系统配对表补进来（带 MAC，可直接连），与 Link / 朋友那款软件同一做法。 */
    void listBondedDevices().then(rows => {
      if (!this.snapshot.scanning) return;
      const cur = this.snapshot;
      const next = [...cur.devices];
      for (const d of rows) {
        /* FX-2237ap：以前「已配对 + 当前连着」一律标成高驰 —— 站长那里一串乱码
           蓝牙名（D3B8008236DC0002580700WP0）就混进了「只看高驰」。
           现在只有名字真的像高驰（PACE / APEX / VERTIX / NOMAD / DURA / COROS）才算高驰；
           其它已配对设备只在「显示全部」里出现。 */
        const coros = isCorosLike(d.name);
        if (!d.connected && !coros) continue;
        if (next.some(x => x.id === d.id)) continue;
        next.push({id: d.id, name: d.name || '已配对的手表', rssi: null, coros, bonded: true} as ScannedDevice);
      }
      /* FX-2232：附近设备可能上百个 —— 只看高驰优先，最多保留 40 条，避免列表卡死/闪退。 */
      const ordered = next.slice().sort((x, y) => {
        const bx = x.bonded || x.coros ? 1 : 0; const by = y.bonded || y.coros ? 1 : 0;
        if (bx !== by) return by - bx;
        return (y.rssi ?? -999) - (x.rssi ?? -999);
      }).slice(0, 40);
      if (ordered.length !== cur.devices.length || next.length !== cur.devices.length) this.patch({devices: ordered});
    }).catch(() => {});

    if (this.scanTimer) clearTimeout(this.scanTimer);
    this.scanTimer = setTimeout(() => {
      this.scanTimer = null;
      this.stopScan({elapsed: true});
    }, SCAN_WINDOW_MS);
    void this.refreshKnown();
    return true;
  }

  stopScan({elapsed = false}: {elapsed?: boolean} = {}): void {
    if (this.scanTimer) clearTimeout(this.scanTimer);
    this.scanTimer = null;
    try {
      bleSession.transport.stopScan();
    } catch {}
    this.patch({scanning: false, scanElapsed: elapsed || this.snapshot.scanElapsed});
  }

  /**
   * 连接一只表（对齐 CorosLink：先校验记住的蓝牙身份 + 序列号）。
   *   · 用户主动连接（设备页/面板）：身份不符时**不签名、不发数据**，断开并置 identityMismatch，
   *     由 UI 询问「仍然连接」；确认后 confirmIdentity=true 才放行并记住新身份；
   *   · 后台自动连接（bootstrap / connectSilently）：身份不符直接失败，不弹窗、不改记住身份；
   *   · 同名但 ID 变了（地址轮换）：连接后必须序列号一致才接受并把记住的 ID 更新成新的。
   */
  async connect(
    device: ScannedDevice | {id: string; name: string},
    options: {confirmIdentity?: boolean; mode?: 'user' | 'background'} = {},
  ): Promise<ConnectedWatch | null> {
    if (this.snapshot.connectingId) return null;
    const seq = ++this.connectSeq;
    const stale = () => seq !== this.connectSeq;
    const mode = options.mode ?? 'user';
    const confirm = options.confirmIdentity === true;
    this.stopScan();
    this.patch({
      connectingId: device.id,
      error: '',
      ...(mode === 'user' ? {identityMismatch: null} : null),
    });
    try {
      const known = await this.refreshKnown();
      if (stale()) return null;
      const decision = decideIdentity(known, device, confirm);
      if (decision.action === 'refuse') {
        const remembered = known.find(k => k.id === decision.rememberedId) ?? known[0];
        if (mode === 'background') {
          this.patch({
            connectingId: null,
            identityMismatch: null,
            error: '这只手表不像上次连接的手表（蓝牙身份不一致）；请到连接面板手动确认后再连。',
          });
        } else {
          this.patch({
            connectingId: null,
            error: '',
            identityMismatch: {
              deviceId: device.id,
              deviceName: device.name || '',
              rememberedId: decision.rememberedId,
              rememberedName: decision.rememberedName || remembered?.name || '',
            },
          });
        }
        return null;
      }

      const info = await bleSession.connect(device.id, device.name);
      if (stale()) {
        await bleSession.disconnect().catch(() => {});
        return null;
      }
      /* 地址轮换候选：必须序列号一致才算上次那只（Link pinnedSerial 同口径）。 */
      if (decision.action === 'connect-rotated' && !rotatedSerialMatches(decision.expectedSerial, info.info?.serialNumber)) {
        await bleSession.disconnect().catch(() => {});
        const remembered = known.find(k => k.id === decision.expectedId) ?? known[0];
        if (mode === 'background') {
          this.patch({
            connectingId: null,
            identityMismatch: null,
            error: '这只手表不像上次连接的手表（序列号不一致）；请到连接面板手动确认后再连。',
          });
        } else {
          this.patch({
            connectingId: null,
            error: '',
            identityMismatch: {
              deviceId: device.id,
              deviceName: device.name || '',
              rememberedId: decision.expectedId,
              rememberedName: remembered?.name || '',
            },
          });
        }
        return null;
      }

      /* 只有用户主动连接，或地址轮换确认成功时才记住/更新身份（Link rememberIdentity 同口径）。 */
      if (mode === 'user' || decision.action === 'connect-rotated') {
        await rememberDevice(device.id, info.name || device.name, {
          serialNumber: info.info?.serialNumber,
          modelNumber: info.info?.modelNumber,
        });
        await this.refreshKnown();
      }
      if (stale()) {
        await bleSession.disconnect().catch(() => {});
        return null;
      }
      /* 对齐 Link：身份校验通过后立即做 SystemBind + 对时，再保持这条已认证会话。
         没登录高驰账号时保持物理连接（界面会引导登录，登录后同一连接可继续认证）；
         认证被表拒绝（密钥/账号不对）则立即断链，不留半认证状态。 */
      try {
        await bleSession.authenticateNow();
      } catch (authError) {
        if (stale()) {
          await bleSession.disconnect().catch(() => {});
          return null;
        }
        const needLogin = isCorosLoginRequiredError(authError);
        if (!needLogin) {
          await bleSession.disconnect().catch(() => {});
          this.patch({
            connectingId: null,
            connected: null,
            identityMismatch: null,
            error: friendlyConnectError(authError, info.name || ('name' in device ? device.name : '')),
          });
          return null;
        }
      }
      if (stale()) {
        await bleSession.disconnect().catch(() => {});
        return null;
      }
      this.patch({connectingId: null, connected: info, identityMismatch: null, error: ''});
      return info;
    } catch (e) {
      if (stale()) return null;
      this.patch({
        connectingId: null,
        ...(mode === 'user' ? {identityMismatch: null} : null),
        error: friendlyConnectError(e, 'name' in device ? device.name : ''),
      });
      return null;
    }
  }

  /** 用户确认「仍然连接这只」：信任刚被拒绝的同名/新身份设备，并把它记成新的记住手表。 */
  async connectAnyway(): Promise<ConnectedWatch | null> {
    const mismatch = this.snapshot.identityMismatch;
    if (!mismatch) return null;
    return this.connect({id: mismatch.deviceId, name: mismatch.deviceName}, {confirmIdentity: true});
  }

  cancelIdentityMismatch(): void {
    this.patch({identityMismatch: null, error: ''});
  }

  async disconnect(): Promise<void> {
    this.stopScan();
    /* FX-2667：用户主动断开后进入冷却，避免马上被「回前台 / 进设备页」又自动连回来。
       FX-2689：同时作废正在进行的连接，避免连接结果回来后又把状态改回已连接。 */
    this.lastSilentAt = Date.now();
    this.connectSeq += 1;
    this.patch({connectingId: null, autoConnecting: false});
    try {
      await bleSession.disconnect();
    } finally {
      this.patch({connected: null});
    }
  }

}

export const watchConnection = new WatchConnection();
