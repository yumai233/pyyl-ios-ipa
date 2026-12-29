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
import {listKnownDevices, rememberDevice, forgetDevice, type KnownDevice} from './knownDevices';
import {listBondedDevices, unpairBondedDevice} from './bonded';
import {decideIdentity, normalizeIdentity, normalizeSerial, rotatedSerialMatches} from './watchIdentity';
import {forgetDeviceSlotFaces} from '../data/local/slotFaces';
import {isCorosLoginRequiredError} from './protocol';
import {logRuntime} from '../app/diagnostics/runtimeLog';

/** FX-2801：SystemBind 认证整体超时，避免连接页永远停在「正在连接…」。 */
const AUTH_TIMEOUT_MS = 60_000;

function withAuthTimeout<T>(task: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      reject(new Error(`账号认证超时（${Math.round(ms / 1000)} 秒）：手表没有完成账号认证`));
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
  if (/引擎舱|WebView|EngineHost/i.test(raw)) {
    return `没连上${label}：本机认证引擎还没准备好或加载失败。请检查网络后重试；如果还不行，重启 App 再连。`;
  }
  if (/COROS_LOGIN|AUTH_REQUIRED|没登录|没有登录|需要先登录|未登录/i.test(raw)) {
    return `连接${label}需要先登录高驰账号（手表绑定认证）。请登录绑定这只手表的高驰账号，再重试。`;
  }
  /* 0xA5 没回应/挑战超时先于「认证」兜底：文案里带「认证挑战」，以前会被误做成「绑定了另一个账号」。 */
  if (/没有返回.*挑战|没有回应认证结果|A5\s*超时/i.test(raw)) {
    return `没连上${label}：手表没有回应账号认证（0xA5 超时）。可能没开机、离手机太远，或正被另一台手机/高驰 App 占用。请把手表放在手机旁边，退出高驰 App、关掉另一台手机的蓝牙，再点「重试上次的手表」；如果还不行，点「扫描附近手表」重新找。`;
  }
  if (/另一个高驰账号|绑定的是另一个|otherAccount/i.test(raw)) {
    return `${label}绑定了另一个高驰账号，没有通过高驰账号认证。请登录那只表绑定的账号；如果刚换过账号，先打开高驰 App 连一次这只表，再回来重试。`;
  }
  /* 2026-12-26：以前这里把诊断串里的「无密钥 / key 0000」当成失败原因，而 describeBindReply
     无论真实原因是什么都会带这两个字样 ⇒ 所有认证拒绝都被误报成「手表里还没有保存账号密钥」。
     现在只按真正的原因文案匹配（与 CorosLink 0.1.76 的 BIND_MESSAGES 一一对应）。 */
  if (/不一致|key\s*mismatch|密钥.*不同/i.test(raw)) {
    /* FX-2802：把两个密钥编号写进提示：手表里绑定的是哪个账号的密钥（D03E）一目了然，
       避免每次都被误当成软件连不上；这两个值来自真实 SystemBind challenge 与当前登录账号私钥。 */
    const ids = raw.match(/手表绑定密钥\s*([0-9A-F]{4})[，,]\s*当前账号密钥\s*([0-9A-F]{4}|未知)/i);
    const detail = ids ? `（这只手表绑定的密钥编号 ${ids[1].toUpperCase()}，当前登录账号的密钥编号 ${ids[2].toUpperCase()}）` : '';
    return `${label}里保存的账号密钥和当前登录账号不一致${detail}。请改用绑定这只表的高驰账号登录；如果这只表确实要换绑当前账号，请先在官方高驰 App 里解绑或恢复出厂，再用官方 App 重新绑定这只表，然后回来重试。`;
  }
  if (/拒绝了当前账号密钥|清除了它|signatureRejected/i.test(raw)) {
    return `${label}拒绝了当前账号密钥并清除了它。请先用高驰 App 连接一次这只手表，再回来重新登录高驰账号并重试。`;
  }
  if (/超时或已失效|challengeExpired|nonceMismatch/i.test(raw)) {
    return `没连上${label}：这次账号认证挑战已超时或失效。请把手表放在手机旁边，稍等两秒再重新连接。`;
  }
  if (/需要更新\s*COROS\s*账号密钥|reason\s+11\b|noKey/i.test(raw)) {
    return `${label}还没有保存高驰账号密钥，或需要更新账号密钥。请先用高驰 App 连接一次这只表，再回来重新登录高驰账号并重试。`;
  }
  if (/拒绝认证|不接受|拒绝了这个账号|signature|rejected|过期|失效|需要更新/i.test(raw)) {
    return `${label}没有接受这次高驰账号认证：请先用高驰 App 连接一次这只表，确认登录的是绑定这只表的高驰账号，再回来重试。`;
  }
  if (/AUTH_FAILED|认证/i.test(raw)) {
    return `${label}没有通过高驰账号认证。请确认手机里登录的是绑定这只手表的高驰账号；如果刚换过账号，先打开高驰 App 连一次这只表，再回来重试。`;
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

/** FX-2712（对齐 C-LINK）：每轮扫描固定 8 秒，只认实时广播的 COROS 设备。 */
const SCAN_WINDOW_MS = 8_000;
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
  /** FX-2712：本轮扫描实时广播结果（按 deviceId 去重，只存本轮的 COROS 设备）。 */
  private scanDevices = new Map<string, ScannedDevice>();
  private scanFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSilentAt = 0;
  /** FX-2813：连接/扫描互斥令牌 —— 开始扫描或手动断开会让正在进行的连接立刻作废，防止两套 BLE 操作并发卡死。 */
  private connectSeq = 0;
  /* FX-2813：诊断用 — 最近一轮扫描的完整现场（不截到 UI 的 40 条）。 */
  private lastScanMeta: {
    startedAt: number;
    stoppedAt: number;
    stopReason: string;
    systemDevices: Array<{id: string; name: string; bonded: boolean; connected: boolean}>;
    discovered: ScannedDevice[];
    error: string;
  } = {startedAt: 0, stoppedAt: 0, stopReason: '', systemDevices: [], discovered: [], error: ''};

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
    /* FX-2712：等权限期间如果用户刚「忘记这只表」，这里绝不能又把旧的闭包设备自动连回来。 */
    if (!this.snapshot.known.some(k => normalizeIdentity(k.id) === normalizeIdentity(last.id))) return null;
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
      /* 启动时的自动连接可能还挂着（connectToDevice 最长 60 秒，对齐 C-LINK connect deadline）：扫描前先取消它，
         否则原生层会把新的 scan 请求丢掉。 */
      void bleSession.transport.disconnect().catch(() => {});
    }

    const sortScanned = (rows: ScannedDevice[]) => rows
      .slice()
      .sort((a, b) => {
        /* C-LINK `bl2.f()`：系统已经连着的表先列出（不再广播），其余按信号强度排序。 */
        const connected = Number(Boolean(b.connected)) - Number(Boolean(a.connected));
        if (connected !== 0) return connected;
        return (b.rssi ?? -999) - (a.rssi ?? -999);
      })
      .slice(0, 40);

    if (this.scanFlushTimer) {
      clearTimeout(this.scanFlushTimer);
      this.scanFlushTimer = null;
    }
    this.pendingScanDevices = [];
    this.scanDevices.clear();
    /* 2026-12-23（站长：C-LINK 能直接连到，我们死活扫不到；完全改一样）：
       C-LINK `cl2.f()` 在 startScan 之前先枚举系统 GATT 已连接的设备并立刻放进列表，
       这些表被系统/官方 App 连着时不再广播，只靠广播永远找不到。 */
    const systemDevices = await listBondedDevices().catch(() => []);
    const scanStartedAt = Date.now();
    this.lastScanMeta = {
      startedAt: scanStartedAt,
      stoppedAt: 0,
      stopReason: '',
      systemDevices: systemDevices.map(d => ({id: d.id, name: d.name || '', bonded: true, connected: Boolean(d.connected)})),
      discovered: [],
      error: '',
    };
    logRuntime('ble', 'scan-start', {
      seq: this.connectSeq,
      windowMs: SCAN_WINDOW_MS,
      systemDevices: systemDevices.length,
      systemConnected: systemDevices.filter(d => d.connected).length,
      systemNames: systemDevices.map(d => d.name || d.id).slice(0, 30),
    });
    const seenScanIds = new Set<string>();
    for (const d of systemDevices) {
      if (!d.connected) continue;
      if (!/coros/i.test(String(d.name || ''))) continue;
      this.scanDevices.set(d.id, {
        id: d.id,
        name: d.name || d.id,
        rssi: null,
        coros: true,
        bonded: true,
        connected: true,
      });
    }
    try {
      bleSession.transport.stopScan();
    } catch {}
    this.patch({
      scanning: true,
      scanElapsed: false,
      devices: sortScanned([...this.scanDevices.values()]),
      error: '',
      identityMismatch: null,
    });
    try {
      bleSession.transport.scan(
        d => {
          /* 2026-12-23（对齐 C-LINK）：名字包含 COROS 即收；系统已连接的设备保留
             bonded/connected 标记，扫描到同一只时只更新 RSSI，不从列表里弄丢。 */
          if (!this.snapshot.scanning) return;
          const name = String(d.name || '').trim();
          if (!/coros/i.test(name)) return;
          if (!seenScanIds.has(d.id)) {
            seenScanIds.add(d.id);
            logRuntime('ble', 'scan-found', {
              id: d.id,
              name,
              rssi: d.rssi,
              connected: Boolean(d.connected),
              bonded: Boolean(d.bonded),
              elapsedMs: Date.now() - scanStartedAt,
            });
          }
          const prev = this.scanDevices.get(d.id);
          const row: ScannedDevice = {
            ...d,
            name,
            coros: true,
            bonded: prev?.bonded ?? d.bonded,
            connected: prev?.connected ?? d.connected,
          };
          this.scanDevices.set(d.id, row);
          this.lastScanMeta.discovered = [...this.scanDevices.values()];
          this.pendingScanDevices.push(row);
          if (this.scanFlushTimer) return;
          this.scanFlushTimer = setTimeout(() => {
            this.scanFlushTimer = null;
            if (!this.snapshot.scanning) return;
            const ordered = sortScanned([...this.scanDevices.values()]);
            this.pendingScanDevices = [];
            this.patch({devices: ordered});
          }, 180);
        },
        msg => {
          if (this.scanTimer) clearTimeout(this.scanTimer);
          this.scanTimer = null;
          this.lastScanMeta.error = String(msg || '');
          this.lastScanMeta.stoppedAt = Date.now();
          this.lastScanMeta.stopReason = 'error';
          logRuntime('ble', 'scan-error', {
            message: String(msg || ''),
            elapsedMs: Date.now() - scanStartedAt,
            found: this.scanDevices.size,
          });
          this.patch({scanning: false, scanElapsed: true, error: msg});
        },
      );
    } catch (e) {
      const message = e instanceof Error ? e.message : '扫描失败（请确认蓝牙已打开）';
      this.lastScanMeta.error = message;
      this.lastScanMeta.stoppedAt = Date.now();
      this.lastScanMeta.stopReason = 'throw';
      logRuntime('ble', 'scan-throw', {message, elapsedMs: Date.now() - scanStartedAt});
      this.patch({
        scanning: false,
        scanElapsed: true,
        error: message,
      });
      return true;
    }

    if (this.scanTimer) clearTimeout(this.scanTimer);
    this.scanTimer = setTimeout(() => {
      this.scanTimer = null;
      this.stopScan({elapsed: true});
    }, SCAN_WINDOW_MS);
    void this.refreshKnown();
    return true;
  }

  stopScan({elapsed = false}: {elapsed?: boolean} = {}): void {
    const wasScanning = this.snapshot.scanning || Boolean(this.scanTimer);
    if (this.scanTimer) clearTimeout(this.scanTimer);
    this.scanTimer = null;
    if (this.scanFlushTimer) {
      clearTimeout(this.scanFlushTimer);
      this.scanFlushTimer = null;
    }
    try {
      bleSession.transport.stopScan();
    } catch {}
    if (wasScanning) {
      const now = Date.now();
      this.lastScanMeta.stoppedAt = now;
      this.lastScanMeta.stopReason = elapsed ? 'window-timeout' : 'manual';
      this.lastScanMeta.discovered = [...this.scanDevices.values()];
      logRuntime('ble', 'scan-stop', {
        reason: elapsed ? 'window-timeout' : 'manual',
        found: this.scanDevices.size,
        elapsedMs: this.lastScanMeta.startedAt ? now - this.lastScanMeta.startedAt : 0,
        devices: [...this.scanDevices.values()].map(d => ({
          id: d.id, name: d.name, rssi: d.rssi, connected: Boolean(d.connected), bonded: Boolean(d.bonded),
        })).slice(0, 50),
      });
    }
    const finalDevices = elapsed
      ? [...this.scanDevices.values()]
          .slice()
          .sort((a, b) => {
            const connected = Number(Boolean(b.connected)) - Number(Boolean(a.connected));
            if (connected !== 0) return connected;
            return (b.rssi ?? -999) - (a.rssi ?? -999);
          })
          .slice(0, 40)
      : undefined;
    this.pendingScanDevices = [];
    this.patch({
      scanning: false,
      scanElapsed: elapsed || this.snapshot.scanElapsed,
      ...(finalDevices ? {devices: finalDevices} : null),
    });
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
    const startedAt = Date.now();
    const label = device.name || device.id;
    logRuntime('ble', 'connect-start', {seq, mode, id: device.id, name: label});
    this.stopScan();
    this.patch({
      connectingId: device.id,
      error: '',
      ...(mode === 'user' ? {identityMismatch: null} : null),
    });
    try {
      const known = await this.refreshKnown();
      if (stale()) {
        logRuntime('ble', 'connect-stale', {seq, stage: 'after-refreshKnown'});
        return null;
      }
      logRuntime('ble', 'connect-known-checked', {seq, knownCount: known.length});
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

      logRuntime('ble', 'connect-transport-call', {seq, id: device.id});
      const info = await bleSession.connect(device.id, device.name);
      logRuntime('ble', 'connect-transport-returned', {seq, elapsedMs: Date.now() - startedAt, ok: Boolean(info), connectedId: info?.id || ''});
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
      /* 对齐 Link：身份校验通过后立即做 SystemBind（不再自动写时钟/时间制），再保持这条已认证会话。
         没登录高驰账号时保持物理连接（界面会引导登录，登录后同一连接可继续认证）；
         认证被表拒绝（密钥/账号不对）则立即断链，不留半认证状态。 */
      try {
        logRuntime('ble', 'connect-auth-call', {seq, elapsedMs: Date.now() - startedAt});
        await withAuthTimeout(bleSession.authenticateNow(), AUTH_TIMEOUT_MS);
        logRuntime('ble', 'connect-auth-returned', {seq, elapsedMs: Date.now() - startedAt});
      } catch (authError) {
        if (stale()) {
          await bleSession.disconnect().catch(() => {});
          return null;
        }
        const needLogin = isCorosLoginRequiredError(authError);
        logRuntime('ble', 'connect-auth-error', {
          seq,
          elapsedMs: Date.now() - startedAt,
          needLogin,
          error: String((authError as {message?: unknown})?.message || authError),
        });
        if (!needLogin) {
          await bleSession.disconnect().catch(() => {});
          const friendly = friendlyConnectError(authError, info.name || ('name' in device ? device.name : ''));
          logRuntime('ble', 'connect-failed', {seq, stage: 'auth', elapsedMs: Date.now() - startedAt, error: friendly, raw: String((authError as {message?: unknown})?.message || authError)});
          this.patch({
            connectingId: null,
            connected: null,
            identityMismatch: null,
            error: friendly,
          });
          return null;
        }
      }
      if (stale()) {
        await bleSession.disconnect().catch(() => {});
        return null;
      }
      this.patch({connectingId: null, connected: info, identityMismatch: null, error: ''});
      logRuntime('ble', 'connect-success', {seq, elapsedMs: Date.now() - startedAt, id: info.id, name: info.name});
      return info;
    } catch (e) {
      if (stale()) {
        logRuntime('ble', 'connect-stale', {seq, stage: 'error', elapsedMs: Date.now() - startedAt});
        return null;
      }
      const friendly = friendlyConnectError(e, 'name' in device ? device.name : '');
      logRuntime('ble', 'connect-failed', {
        seq,
        stage: 'transport',
        elapsedMs: Date.now() - startedAt,
        error: friendly,
        raw: String((e as {message?: unknown})?.message || e),
      });
      this.patch({
        connectingId: null,
        ...(mode === 'user' ? {identityMismatch: null} : null),
        error: friendly,
      });
      return null;
    }
  }

  /** FX-2801 / FX-2813：诊断导出用（连接排队/记住手表/错误/完整扫描现场等，不含凭据）。 */
  getDiagnostics(): Record<string, unknown> {
    const s = this.snapshot;
    const scanDevices = [...this.scanDevices.values()].map(d => ({
      id: d.id, name: d.name, rssi: d.rssi, connected: Boolean(d.connected), bonded: Boolean(d.bonded),
    }));
    return {
      scanning: s.scanning,
      scanElapsed: s.scanElapsed,
      scanWindowMs: SCAN_WINDOW_MS,
      connectingId: s.connectingId,
      autoConnecting: s.autoConnecting,
      permissionDenied: s.permissionDenied,
      error: s.error,
      identityMismatch: s.identityMismatch,
      connected: s.connected
        ? {
          id: s.connected.id,
          name: s.connected.name,
          battery: s.connected.battery,
          connectedAt: s.connected.connectedAt,
          target: s.connected.target || null,
          magic: s.connected.magic || '',
          resolvedBy: s.connected.resolvedBy || '',
          info: s.connected.info || null,
        }
        : null,
      known: s.known.map(k => ({id: k.id, name: k.name, modelNumber: k.modelNumber || '', serialNumber: k.serialNumber || ''})),
      knownTotal: s.known.length,
      devices: s.devices.slice(0, 200).map(d => ({id: d.id, name: d.name, rssi: d.rssi, connected: Boolean(d.connected), bonded: Boolean(d.bonded)})),
      devicesTotal: s.devices.length,
      connectSeq: this.connectSeq,
      lastSilentAt: this.lastSilentAt,
      lastScan: {
        startedAt: this.lastScanMeta.startedAt,
        stoppedAt: this.lastScanMeta.stoppedAt,
        stopReason: this.lastScanMeta.stopReason,
        error: this.lastScanMeta.error,
        systemDevices: this.lastScanMeta.systemDevices,
        discoveredCount: Math.max(scanDevices.length, this.lastScanMeta.discovered.length),
        discovered: (scanDevices.length ? scanDevices : this.lastScanMeta.discovered.map(d => ({
          id: d.id, name: d.name, rssi: d.rssi, connected: Boolean(d.connected), bonded: Boolean(d.bonded),
        }))).slice(0, 200),
      },
    };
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

  /**
   * FX-2712：真正的「停止连接」。
   *   · 作废 connectSeq（正在等待的 connect() 回来会看到 stale()，不写 error/不弹失败）；
   *   · 清 connectingId / connected / identityMismatch / error；
   *   · stopScan + transport.cancelConnect()（cancelDeviceConnection 打断 connectToDevice 最长 60s 等待）
   *     + bleSession.disconnect() 清会话；无论原生回调多晚回来，stale 门闸都会丢弃它。
   */
  cancelConnect(): void {
    logRuntime('ble', 'connect-cancel', {seq: this.connectSeq, connectingId: this.snapshot.connectingId || ''});
    this.connectSeq += 1;
    this.lastSilentAt = Date.now();
    try {
      this.stopScan();
    } catch {}
    if (this.scanFlushTimer) {
      clearTimeout(this.scanFlushTimer);
      this.scanFlushTimer = null;
    }
    this.pendingScanDevices = [];
    this.scanDevices.clear();
    this.patch({
      connectingId: null,
      autoConnecting: false,
      identityMismatch: null,
      error: '',
      connected: null,
    });
    try {
      void bleSession.transport.cancelConnect().catch(() => {});
    } catch {}
    void bleSession.disconnect().catch(() => {});
  }

  /**
   * FX-2712：统一的「忘记这只手表」入口 —— 不只是删 known 一条：
   *   取消连接/扫描 → 清 known（按 id + 归一化 serial）→ 清 conn.devices / identityMismatch / error / connected
   *   → 清 slotFaces 缓存 → Android 尽力 removeBond（失败不影响本地遗忘）。
   */
  async forgetWatch(id: string, serial?: string): Promise<void> {
    const rawId = String(id || '').trim();
    const normId = normalizeIdentity(rawId);
    const normSerial = normalizeSerial(serial || '');
    const matches = (devId?: string, devSerial?: string) => {
      const di = normalizeIdentity(devId || '');
      return Boolean(
        (normId && di && di === normId) ||
        (normSerial && normalizeSerial(devSerial || '') === normSerial),
      );
    };
    this.connectSeq += 1;
    this.lastSilentAt = Date.now();
    try {
      this.stopScan();
    } catch {}
    if (this.scanFlushTimer) {
      clearTimeout(this.scanFlushTimer);
      this.scanFlushTimer = null;
    }
    this.pendingScanDevices = [];
    this.scanDevices.clear();
    const snap = this.snapshot;
    const matchedKnown = snap.known.filter(k => matches(k.id, k.serialNumber));
    const matchedDevices = snap.devices.filter(d => matches(d.id));
    const ids = new Set<string>();
    if (rawId) ids.add(rawId);
    for (const k of matchedKnown) ids.add(k.id);
    for (const d of matchedDevices) ids.add(d.id);
    if (snap.connectingId && matches(snap.connectingId)) ids.add(snap.connectingId);
    if (snap.connected && matches(snap.connected.id, snap.connected.info?.serialNumber)) ids.add(snap.connected.id);
    /* 先同步内存态：设备页/连接面板/扫描列表点完立即消失。 */
    this.patch({
      devices: snap.devices.filter(d => !matches(d.id)),
      known: snap.known.filter(k => !matches(k.id, k.serialNumber)),
      connectingId: null,
      autoConnecting: false,
      identityMismatch: null,
      error: '',
      connected: null,
    });
    if (snap.connected || snap.connectingId || bleSession.connected || bleSession.transport.isConnected) {
      try {
        void bleSession.transport.cancelConnect().catch(() => {});
      } catch {}
      await bleSession.disconnect().catch(() => {});
    }
    const nextKnown = await forgetDevice(rawId, serial).catch(() => [] as KnownDevice[]);
    this.patch({known: nextKnown});
    await forgetDeviceSlotFaces([...ids]).catch(() => {});
    /* Android：尽力尝试系统解除配对（隐藏 API 反射，失败静默）；iOS 无公开解绑 API，不调用。 */
    for (const one of ids) {
      if (!/^[0-9A-F:]{17}$/i.test(one)) continue;
      void unpairBondedDevice(one).catch(() => {});
    }
  }

  async disconnect(): Promise<void> {
    logRuntime('ble', 'connect-disconnect', {
      seq: this.connectSeq,
      connectingId: this.snapshot.connectingId || '',
      connectedId: this.snapshot.connected?.id || '',
      transportConnected: bleSession.transport.isConnected,
    });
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
