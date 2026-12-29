/**
 * transport.ts —— ble-plx 传输层（第二轮：与网页 ble-transport.js **同一套协议**）。
 *
 * 与网页版逐段对应：
 *   controlExchange → 分帧写控制通道 + MessageDecoder 收通知
 *   readSlots       → opcode 0x96 读槽位（10 槽补齐）
 *   sendBlock       → 21B 头 + ready ACK + bulk 分帧 + complete ACK
 *   syncWatchface   → encodeWatchfaceFile → 认证 → 槽位 → 4096/块 → 8×500ms 验证
 *
 * 扫描**只认 COROS**（网页 requestDevice 用的是 namePrefix: "COROS"）。
 */
import {NativeModules, Platform} from 'react-native';
import {BleManager, ConnectionPriority, ScanMode, type Device, type Subscription} from 'react-native-ble-plx';
import {decodeBase64, encodeBase64} from '../data/local/base64';
import {
  CHAR_AUX_NOTIFY,
  CHAR_BATTERY,
  CHAR_BULK_NOTIFY,
  CHAR_BULK_WRITE,
  CHAR_CONTROL_NOTIFY,
  CHAR_CONTROL_WRITE,
  CHAR_DEVICE_NAME,
  CHAR_MODEL_NUMBER,
  COROS_EPOCH,
  FILE_INDEX,
  MessageDecoder,
  frameMessage,
  OPCODE_AUTH,
  OPCODE_SETTINGS_GET,
  OPCODE_SYNC_TIME,
  OPCODE_WATCHFACE_INVENTORY,
  bytesToHex,
  SERVICE_AUX,
  SERVICE_BULK,
  SERVICE_CONTROL,
  encodeSyncTime,
  hour12FromSwitchWord,
  settingsSwitchWord,
  sum8,
} from './protocol';
import {
  EMPTY_SLOT,
  INSTALL_VERIFICATION,
  assertWatchfaceForInstall,
  buildInstallPlan,
  chooseInstallSlot,
  decodeSlotsForModel,
} from '../../../src/watchfaces/editor/InstallHandoff.mjs';
import {assertWatchfaceBin} from '../engine/bridge';
import {friendlyScanError, scanAdvertisedName} from './scanMatch';
import {resolveWatchModel, watchSupportsClockFormat} from './models';
import {logRuntime} from '../app/diagnostics/runtimeLog';

export type ScannedDevice = {id: string; name: string; rssi: number | null; coros?: boolean; /** FX-2226：系统已配对 */ bonded?: boolean; /** 2026-12-23：系统 GATT 已连接（C-LINK 会先列出，无需广播） */ connected?: boolean};

type NativeBulkWriter = {
  writeCharacteristicBatch?: (deviceId: string, serviceUuid: string, characteristicUuid: string, framesBase64: string[]) => Promise<void>;
};
/** FX-2625：Android 原生整块写帧模块（Kotlin BleBulkModule，复用 ble-plx 已认证 GATT 连接）。 */
function nativeBulkWriter(): NativeBulkWriter | null {
  try {
    const mod = (NativeModules as Record<string, unknown>).BleBulk as NativeBulkWriter | undefined;
    return mod && typeof mod.writeCharacteristicBatch === 'function' ? mod : null;
  } catch {
    return null;
  }
}

export type InstallStage = 'prepare' | 'compile' | 'auth' | 'encode' | 'slot' | 'chunks' | 'verify';
export type InstallProgress = {stage: InstallStage; ratio: number; message: string};

export type WatchInfo = {
  deviceId: string;
  deviceName: string;
  modelNumber: string;
  firmwareRevision: string;
  softwareRevision: string;
  /* FX-2201：与 C-LINK 同口径的 Device Information 字段（读不到就是空串，界面不显示）。 */
  serialNumber: string;
  hardwareRevision: string;
  manufacturerName: string;
};

const SERVICE_DEVICE_INFO = '0000180a-0000-1000-8000-00805f9b34fb';
const SERVICE_GENERIC_ACCESS = '00001800-0000-1000-8000-00805f9b34fb';
/** 电量在标准 Battery Service 里，不在控制通道里（旧代码读错服务，所以一直读不到电量）。 */
const SERVICE_BATTERY = '0000180f-0000-1000-8000-00805f9b34fb';
const CHAR_FIRMWARE = '00002a26-0000-1000-8000-00805f9b34fb';
const CHAR_SOFTWARE = '00002a28-0000-1000-8000-00805f9b34fb';
/* Device Information 服务里的另外三件（C-LINK 也读这三条）。读不到 = 这台表没有，不报错。 */
const CHAR_SERIAL = '00002a25-0000-1000-8000-00805f9b34fb';
const CHAR_HARDWARE = '00002a27-0000-1000-8000-00805f9b34fb';
const CHAR_MANUFACTURER = '00002a29-0000-1000-8000-00805f9b34fb';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

/** ble-plx 的 State 值 → 用户能懂的一句话（别把 Unauthorized 说成「没打开」）。 */
const BLE_STATE_MESSAGE: Record<string, string> = {
  PoweredOff: '手机蓝牙没打开，打开后再点一次扫描',
  Unauthorized: '系统里还没允许本 App 使用蓝牙，请到「设置」里打开',
  Unsupported: '这台手机不支持蓝牙',
  Unknown: '蓝牙还在启动，请两秒后再点一次扫描',
  Resetting: '蓝牙正在重启，请两秒后再点一次扫描',
};

/* 第 16 轮（对齐 C-LINK v0.2.0-clink.12 `faces.ts` installFace / `watchSlots.ts`）：
     · 只接受当前手表机型对应的 BIN 魔数（认不出机型/错型号在写任何数据前拒绝）；
     · 每块 4096 字节：header → ready ACK（15s）→ 数据帧 → complete ACK（20s）；
     · 单块失败：最多补发 3 次（先静默 3s 等迟到回包；补发 6s 无应答即断链），成功过补发后继续；
     · 传完核对槽位 8 次 × 500ms；仍不对则整单补发一趟（refill）后再核对 8 次；
     · 任何失败/取消（已开始写块）都会关闭链路；再次安装重新读槽位。
     · 槽位只有 PACE Pro 允许 5→10 补齐，其他手表只用它实际报告的槽位。 */
const BLOCK = 4096;
const VERIFY_ATTEMPTS = 8;
const VERIFY_INTERVAL = 500;
/** FX-2677：8 次（约 4s）没等到槽位清单更新时，再给手表 8×250ms 的收尾窗口
 *  再决定是否整单补发 —— 避免「验证很久后又从头跑一遍」。 */
const VERIFY_GRACE_ATTEMPTS = 8;
const VERIFY_GRACE_INTERVAL = 250;
/** 手表拒绝码 2=busy / 0x14 / 0x2b / 0xfd=暂不接受：短退避重试同一块，不进入 3s+6s 长补发。 */
const TRANSIENT_REFUSALS = new Set([2, 0x14, 0x2b, 0xfd]);
const READY_TIMEOUT = 15000;
const BLOCK_DONE_TIMEOUT = 20000;
const RESEND_QUIET = 3000;
const RESEND_CAP = 6000;
const MAX_RESENDS = 3;
/** Link `min(data[4], maximumWriteValueLength, 240) - 3` 的 240 字节帧上限（3B 帧头）。 */
const MAX_FRAME_BYTES = 240;
/** 单帧写入的兜底超时：原生 BLE 回调偶发丢失时也不能让整次安装永远卡住。 */
const WRITE_TIMEOUT_MS = 4000;
const WRITE_ATTEMPTS = 2;

export type InstallPhase = 'auth' | 'encode' | 'slot' | 'transfer' | 'verify';

export type InstallTiming = {
  readyTimeoutMs: number;
  blockDoneTimeoutMs: number;
  verifyAttempts: number;
  verifyPauseMs: number;
  resendQuietMs: number;
  resendCapMs: number;
  maxResends: number;
};

export const DEFAULT_INSTALL_TIMING: InstallTiming = {
  readyTimeoutMs: READY_TIMEOUT,
  blockDoneTimeoutMs: BLOCK_DONE_TIMEOUT,
  /* FX-2678（站长：Link 没有最后那步校验）：默认传完即完成，不再 8×500ms 读槽位清单、
     更不会在“没确认”后整单补发重跑（那会让手表退回默认表盘/进度条重置）。显式传
     verifyAttempts 的测试/回放仍可走旧核对分支。 */
  verifyAttempts: 0,
  verifyPauseMs: VERIFY_INTERVAL,
  resendQuietMs: RESEND_QUIET,
  resendCapMs: RESEND_CAP,
  maxResends: MAX_RESENDS,
};

export type SyncWatchfaceResult = {
  slot: number;
  faceId: number;
  magic: string;
  /** inventory-id = 槽位清单已看到新 faceId；transfer-acknowledged = 重装同 faceId，只有传输回执。两者都不是「屏幕显示正确」的证明。 */
  verification: string;
  displayVerified: false;
  netPayloadBytes: number;
  fileBytes: number;
  blockCount: number;
  resends: number;
  refilledBlocks: number[];
};

export class BleTransportError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'BleTransportError';
    this.code = code;
  }
}

function isCorosName(name: string): boolean {
  return /^coros\b/i.test(name.trim()) || /\bcoros\b/i.test(name);
}

function blocksDone(ack: Uint8Array, fileIndex: number): boolean {
  const v2 = ack[2] & 0xff;
  return ack.length === 9 ? v2 === 1 && (ack[6] & 0xff) === 1 : v2 === 1 && (ack[4] & 0xff) === fileIndex;
}

export class BleTransport {
  private manager: BleManager | null = null;
  private device: Device | null = null;
  /** FX-2689：connectToDevice/discover 还在进行时的设备 id，disconnect 可以取消它（扫描前解并发）。 */
  private connectingId: string | null = null;
  private notifySub: Subscription | null = null;
  private extraSubs: Subscription[] = [];
  private goneSub: Subscription | null = null;
  private queue: Uint8Array[] = [];
  private waiters: {accept?: (v: Uint8Array) => boolean; resolve: (v: Uint8Array | null) => void; reject?: (e: Error) => void; timer: ReturnType<typeof setTimeout>}[] = [];
  /** FX-2237w：SystemBind 只在真正需要时做一次；连接本身不写任何设置。 */
  private authHandler: (() => Promise<void>) | null = null;
  private authenticated = false;
  /** 同一时刻只允许一次认证 / 一次手表操作（Link `exclusively` + 去重任务同口径）。 */
  private authPromise: Promise<void> | null = null;
  private opChain: Promise<unknown> = Promise.resolve();
  /** FX-2775：后台切走时只有「没有认证/读写在进行」才安全断开蓝牙，避免打断装表。 */
  private activeOps = 0;
  get busy(): boolean {
    return this.activeOps > 0 || this.authPromise !== null;
  }
  /** FX-2801 / FX-2813：诊断导出用（只读、纯 JSON，不含密钥/原始认证数据）。 */
  getDiagnostics(): Record<string, unknown> {
    return {
      managerInitialized: Boolean(this.manager),
      managerState: this._lastManagerState || 'unknown',
      connectingId: this.connectingId,
      deviceId: this.device?.id || '',
      deviceName: this.device?.name || this.device?.localName || '',
      info: this.info || null,
      connected: Boolean(this.device),
      connectedAt: this.connectedAt,
      servicesSummary: this.servicesSummary,
      authenticated: this.authenticated,
      authPromisePending: Boolean(this.authPromise),
      activeOps: this.activeOps,
      queuedFrames: this.queue.length,
      pendingWaiters: this.waiters.length,
      scanning: this.scanning,
      scanStarted: this.scanStarted,
      maxWriteBytes: this.maxWriteBytes,
      linkPriority: this.linkPriority,
      hasAuthHandler: Boolean(this.authHandler),
      notifyStats: {
        frames: this.notifyFrames,
        errors: this.notifyErrors,
        lastAt: this.lastNotifyAt,
      },
      writeStats: {...this.writeStats},
      controlStats: {...this.controlStats},
      blockStats: {...this.blockStats},
      lastBattery: this.lastBattery,
      lastDisconnect: this.lastDisconnect,
    };
  }
  private connectedAt = 0;
  private servicesSummary: Array<{uuid: string; characteristics: Array<{uuid: string; isNotifiable?: boolean; isWritableWithoutResponse?: boolean; isWritableWithResponse?: boolean; isReadable?: boolean}>}> = [];
  private notifyFrames = 0;
  private notifyErrors = 0;
  private lastNotifyAt = 0;
  private writeStats = {controlWrites: 0, bulkWrites: 0, bulkNativeBatches: 0, bulkFallbackBatches: 0, writeErrors: 0, writeRetries: 0, lastWriteError: ''};
  private controlStats = {count: 0, errors: 0, timeouts: 0, lastOpcode: 0, lastRequestBytes: 0, lastFrames: 0, lastResponseBytes: 0, lastElapsedMs: 0, lastAt: 0, lastError: '', lastHeadHex: ''};
  private blockStats = {sent: 0, failed: 0, resendAttempts: 0, resendOk: 0, resendFailures: 0, refusals: 0, transientRefusals: 0, lastBlockElapsedMs: 0, lastBlockBytes: 0, lastFrameCount: 0, lastPayloadSize: 0, lastError: ''};
  private lastBattery: {at: number; service: string; value: number | null; error: string} = {at: 0, service: '', value: null, error: ''};
  private lastDisconnect: {at: number; id: string; reason: string; error: string; code: string; hadDevice: boolean} = {at: 0, id: '', reason: '', error: '', code: '', hadDevice: false};
  private _lastManagerState = '';
  /** 诊断用：读取已有 BLE 管理器的电源状态；未初始化时返回 unknown（不主动创建，避免触发系统蓝牙授权弹窗）。 */
  async getManagerState(): Promise<string> {
    if (!this.manager) return 'unknown(not_initialized)';
    try {
      const state = String(await this.manager.state());
      this._lastManagerState = state;
      return state;
    } catch {
      return 'unknown(error)';
    }
  }
  /** 2026-12-18：最近一次申请「高连接优先级」的结果（high / failed / unknown），埋点用。 */
  private linkPriority: 'high' | 'failed' | 'unknown' = 'unknown';
  /**
   * 控制通道单帧可写上限（对齐官方 App/FX-2198 老壳：`min(240, mtu - 3)`）。
   * 认证第二包 293 字节按这个上限分帧；以前固定写 240 字节，MTU 没协商到 243 以上时第二包直接写失败，
   * 表现成「认证失败/绑定另一个账号」。
   */
  private maxWriteBytes = 20;
  /** 链路被主动关闭/断开时通知会话层把 connected 状态清掉。 */
  onLost?: () => void;
  info: WatchInfo | null = null;
  scanning = false;

  constructor(manager?: BleManager) {
    this.manager = manager ?? null;
  }

  /** 由会话层注入「用当前账号做 SystemBind」；连接时不执行。 */
  setAuthHandler(handler: (() => Promise<void>) | null): void {
    this.authHandler = handler;
    this.authenticated = false;
    this.authPromise = null;
  }

  /** 所有会读写手表通知/槽位/块的操作都排队执行（对齐 Link `WatchSession.exclusively`）。 */
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    this.activeOps += 1;
    const run = this.opChain.then(work, work).finally(() => {
      this.activeOps = Math.max(0, this.activeOps - 1);
    });
    this.opChain = run.then(() => undefined, () => undefined);
    return run;
  }

  /** 真正要用到授权能力（读槽位 / 装表盘）前才做，且每个连接最多一次；并发调用共用同一个 Promise。 */
  async ensureAuthenticated(): Promise<void> {
    if (this.authenticated || !this.authHandler) return;
    if (!this.authPromise) {
      const handler = this.authHandler;
      const run = (async () => {
        await handler();
        this.authenticated = true;
      })();
      this.authPromise = run;
      run.finally(() => {
        if (this.authPromise === run) this.authPromise = null;
      }).catch(() => {});
    }
    await this.authPromise;
  }

  /** 第一次用时才创建原生 BleManager（避免 App 启动/无权限时碰原生层）。 */
  private mgr(): BleManager {
    if (!this.manager) this.manager = new BleManager();
    return this.manager;
  }

  get isConnected(): boolean {
    return Boolean(this.device);
  }

  private scanToken = 0;
  private scanStarted = false;

  /**
   * 2026-12-23（站长要求完全对齐 C-LINK）：C-LINK `cl2.java` 直接用
   * BluetoothLeScanner.startScan(null, {scanMode: LOW_LATENCY, callbackType: ALL_MATCHES}, cb)，
   * 不加 650/1600ms 人为延迟、不强制 legacy 广播，名字从 rawScanRecord 0x08/0x09 取，
   * 只要包含 "COROS" 就收（不再限定必须以 COROS 开头）。
   */
  scan(onDevice: (d: ScannedDevice) => void, onError: (message: string) => void): void {
    const token = ++this.scanToken;
    const scanStartedAt = Date.now();
    this.scanStarted = false;
    this.scanning = true;
    logRuntime('ble', 'transport-scan-start', {token, managerState: this._lastManagerState || 'unknown', platform: Platform.OS});

    /* 不管上一次 scan 是成功还是报错，都先让原生层 dispose 旧订阅。
       只在“开始过”时才 stop 会漏掉“报错但订阅还在”的情况，反复重扫会泄漏原生订阅。 */
    try {
      void this.mgr().stopDeviceScan().catch(() => {});
    } catch {
      /* 原生层已经停了 */
    }

    const start = async () => {
      if (token !== this.scanToken || !this.scanning) return;
      try {
        /* iOS 26：null 会穿过 Fabric interop 变成 nil 参数（ble-plx #1278 的崩溃路径），
           空数组 = 扫全部，语义完全一致。
           参数对齐 C-LINK `ScanSettings`：LOW_LATENCY(2) + CALLBACK_TYPE_ALL_MATCHES(1)，
           并关闭 ble-plx 默认的 legacyScan，否则部分新广播包会被原生过滤掉。 */
        const starting = this.mgr().startDeviceScan(
          [],
          {allowDuplicates: true, scanMode: ScanMode.LowLatency, callbackType: 1, legacyScan: false} as any,
          (error, device) => {
          if (token !== this.scanToken) return;
          if (error) {
            this.scanning = false;
            this.scanStarted = false;
            logRuntime('ble', 'transport-scan-error', {token, elapsedMs: Date.now() - scanStartedAt, error: String(error.message || '')});
            onError(friendlyScanError(error.message));
            return;
          }
          if (!device) return;
          /* FX-2712 的「只认实时广播」保留；识别方式改成 C-LINK 同款：
             rawScanRecord(0x08/0x09) 优先，名字包含 COROS 即可。 */
          const name = scanAdvertisedName((device as any).rawScanRecord, [
            (device as any).localName,
            (device as any).advertisementName,
            device.name,
          ]);
          if (!name) return;
          try {
            onDevice({
              id: device.id,
              name,
              rssi: typeof device.rssi === 'number' ? device.rssi : null,
              coros: true,
            });
          } catch {
            /* UI 已卸载：吞掉，绝不让异常穿回原生回调 */
          }
        });
        this.scanStarted = true;
        // ble-plx 3.x 的 startDeviceScan 返回 Promise；不接 rejection 会被当成未处理异常。
        await starting.catch(e => {
          if (token !== this.scanToken) return;
          this.scanning = false;
          this.scanStarted = false;
          logRuntime('ble', 'transport-scan-error', {token, elapsedMs: Date.now() - scanStartedAt, error: String(e instanceof Error ? e.message : e)});
          onError(friendlyScanError(e instanceof Error ? e.message : String(e)));
        });
      } catch (e) {
        this.scanning = false;
        this.scanStarted = false;
        logRuntime('ble', 'transport-scan-error', {token, elapsedMs: Date.now() - scanStartedAt, error: String(e instanceof Error ? e.message : e)});
        onError(friendlyScanError(e instanceof Error ? e.message : String(e)));
      }
    };

    /* 蓝牙状态不是一下子就有的：iOS 新建 CBCentralManager 的前几拍是 Unknown，
       Android 也要等 Adapter 服务绑定。原来只读一次 state()，读到 Unknown
       就报「蓝牙未打开」—— 这就是「明明开了蓝牙却扫不了」的根因。
       改成等第一个确定状态（PoweredOn / PoweredOff / Unauthorized / Unsupported），
       超过 5 秒才按「还在初始化」处理。 */
    const mgr = this.mgr();
    let settled = false;
    let off: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (state: string) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        off?.();
      } catch {
        /* 已移除 */
      }
      if (token !== this.scanToken || !this.scanning) return;
      if (state === 'PoweredOn') {
        void start();
        return;
      }
      this.scanning = false;
      this.scanStarted = false;
      logRuntime('ble', 'transport-scan-state-failed', {token, state, elapsedMs: Date.now() - scanStartedAt});
      onError(BLE_STATE_MESSAGE[state] || '蓝牙状态异常，请再点一次扫描');
    };

    timer = setTimeout(() => finish('Unknown'), 5000);
    try {
      const sub = mgr.onStateChange((s) => {
        if (s && s !== 'Unknown' && s !== 'Resetting') finish(String(s));
      }, true);
      /* onStateChange(…, true) 会同步回调当前状态：那一刻 off 还没赋值，
         已经结束时必须自己把订阅摘掉，否则每扫一次漏一个监听。 */
      if (settled) sub.remove();
      else off = () => sub.remove();
    } catch {
      /* 老版本没有 onStateChange：退回一次性 state() */
      void mgr
        .state()
        .then((s) => finish(String(s || 'Unknown')))
        .catch(() => finish('Unknown'));
    }
  }

  stopScan(): void {
    const wasScanning = this.scanning || this.scanStarted;
    this.scanToken += 1;
    this.scanning = false;
    this.scanStarted = false;
    if (wasScanning) logRuntime('ble', 'transport-scan-stop', {token: this.scanToken});
    /* 无条件 dispose：原生 scan 可能在上一次报错后仍持有订阅。 */
    try {
      void this.mgr().stopDeviceScan().catch(() => {});
    } catch {
      /* 已经停了 */
    }
  }

  get isScanning(): boolean {
    return this.scanning;
  }

  /** 埋点用：链路参数现在是「高优先级已生效 / 申请失败 / 没试过」。 */
  get connectionProfile(): {priority: 'high' | 'failed' | 'unknown'} {
    return {priority: this.linkPriority};
  }

  async connect(id: string): Promise<WatchInfo> {
    const connectStarted = Date.now();
    this.stopScan();
    this.connectingId = id;
    logRuntime('ble', 'transport-connect-start', {id});
    try {
      const device = await this.mgr().connectToDevice(id, {timeout: 60000});
      logRuntime('ble', 'transport-gatt-connected', {id, elapsedMs: Date.now() - connectStarted});
      if (this.connectingId !== id) {
        await this.mgr().cancelDeviceConnection(id).catch(() => {});
        this.connectingId = null;
        logRuntime('ble', 'transport-connect-cancelled', {id, stage: 'after-gatt'});
        throw new BleTransportError('BLE_CONNECT_CANCELLED', '连接已取消。');
      }
      /* 顺序与原生 App 一致：先发现服务，再要 MTU（反过来的话部分机型会把 MTU 协商吞掉）。 */
      await device.discoverAllServicesAndCharacteristics();
      logRuntime('ble', 'transport-services-discovered', {id, elapsedMs: Date.now() - connectStarted});
      try {
        const services = await device.services();
        const summary: Array<{uuid: string; characteristics: Array<{uuid: string; isNotifiable?: boolean; isWritableWithoutResponse?: boolean; isWritableWithResponse?: boolean; isReadable?: boolean}>}> = [];
        for (const svc of services) {
          const chars = await svc.characteristics().catch(() => []);
          summary.push({
            uuid: svc.uuid,
            characteristics: chars.map(c => {
              const raw = c as any;
              return {
                uuid: c.uuid,
                isNotifiable: Boolean(raw.isNotifiable),
                isWritableWithoutResponse: Boolean(raw.isWritableWithoutResponse),
                isWritableWithResponse: Boolean(raw.isWritableWithResponse),
                isReadable: Boolean(raw.isReadable),
              };
            }),
          });
        }
        this.servicesSummary = summary;
        logRuntime('ble', 'transport-services-detail', {id, serviceCount: summary.length, services: summary});
      } catch (e) {
        logRuntime('ble', 'transport-services-detail-error', {id, error: String((e as {message?: unknown})?.message || e)});
      }
      /* FX-2210：尽量要更大的 MTU（失败就维持默认，不影响连接）。 */
      this.maxWriteBytes = 20;
      const withMtu = await device.requestMTU(517).catch(() => device);
      const negotiatedMtu = Number((withMtu as unknown as {mtu?: number | null})?.mtu ?? 0);
      if (Number.isFinite(negotiatedMtu) && negotiatedMtu >= 23) {
        this.maxWriteBytes = Math.max(20, Math.min(240, Math.floor(negotiatedMtu) - 3));
      }
      logRuntime('ble', 'transport-mtu-negotiated', {id, mtu: negotiatedMtu, maxWriteBytes: this.maxWriteBytes, elapsedMs: Date.now() - connectStarted});
      if (this.connectingId !== id) {
        await this.mgr().cancelDeviceConnection(id).catch(() => {});
        this.connectingId = null;
        throw new BleTransportError('BLE_CONNECT_CANCELLED', '连接已取消。');
      }
      this.connectingId = null;
      this.device = device;
      this.connectedAt = Date.now();
      this.authenticated = false;
      this.authPromise = null;
      /* FX-2210：装表盘时提高 Android 连接优先级（更短的连接间隔 ⇒ 传得更快）；失败忽略。 */
      if (Platform.OS === 'android') {
        await device.requestConnectionPriority(ConnectionPriority.High)
          .then(() => {
            this.linkPriority = 'high';
          })
          .catch(() => {
            this.linkPriority = 'failed';
          });
        logRuntime('ble', 'transport-priority-done', {id, linkPriority: this.linkPriority, elapsedMs: Date.now() - connectStarted});
      }

      this.notifySub?.remove();
      this.notifySub = device.monitorCharacteristicForService(
        SERVICE_CONTROL,
        CHAR_CONTROL_NOTIFY,
        (error, characteristic) => {
          if (error) {
            this.notifyErrors += 1;
            if (this.notifyErrors <= 5 || this.notifyErrors % 20 === 0) {
              logRuntime('ble', 'transport-notify-error', {id, count: this.notifyErrors, error: String((error as {message?: unknown})?.message || error)});
            }
            return;
          }
          if (!characteristic?.value) return;
          this.notifyFrames += 1;
          this.lastNotifyAt = Date.now();
          const frame = decodeBase64(characteristic.value);
          this.queue.push(frame);
          this.flush();
        },
      );
      this.goneSub?.remove();
      this.goneSub = device.onDisconnected((error) => {
        const errAny = error as unknown as {message?: unknown; code?: unknown; reason?: unknown} | null;
        const hadDevice = Boolean(this.device);
        this.lastDisconnect = {
          at: Date.now(),
          id: device.id,
          reason: error ? 'link-lost-with-error' : 'disconnected',
          error: String(errAny?.message || error || ''),
          code: String(errAny?.code ?? errAny?.reason ?? ''),
          hadDevice,
        };
        logRuntime('ble', 'transport-disconnected', {
          id: device.id,
          hadDevice,
          error: this.lastDisconnect.error,
          code: this.lastDisconnect.code,
          notifyFrames: this.notifyFrames,
          queue: this.queue.length,
          pendingWaiters: this.waiters.length,
        });
        this.device = null;
        this.info = null;
        this.connectedAt = 0;
        this.queue = [];
        this.authenticated = false;
        this.authPromise = null;
        this.maxWriteBytes = 20;
        /* 第 16 轮：断线时立刻叫醒正在等 ACK / 槽位响应的请求，让上层区分「断线」而不是干等 15~20s 超时。 */
        this.failPending(new BleTransportError('BLE_NOT_CONNECTED', '手表已断开。'));
        try {
          this.onLost?.();
        } catch {
          /* 回调失败不影响清理 */
        }
      });

      /* 原生 App 会同时订阅 控制 / 数据 / 辅助 三个通知通道（缺一个，某些机型上手表就不发某些应答）。
         我们只把控制通道的数据喂给解码器，另外两个订阅着但忽略内容。 */
      this.extraSubs.forEach(s => {
        try {
          s.remove();
        } catch {
          /* 已移除 */
        }
      });
      this.extraSubs = [];
      for (const [service, char] of [
        [SERVICE_BULK, CHAR_BULK_NOTIFY],
        [SERVICE_AUX, CHAR_AUX_NOTIFY],
      ] as const) {
        try {
          this.extraSubs.push(device.monitorCharacteristicForService(service, char, () => {}));
        } catch {
          /* 这台表没有这个通道 */
        }
      }

      const read = async (service: string, char: string): Promise<string> => {
        try {
          const c = await device.readCharacteristicForService(service, char);
          if (!c.value) return '';
          const bytes = decodeBase64(c.value);
          let s = '';
          for (let i = 0; i < bytes.length; i++) {
            const b = bytes[i];
            if (b === 0) break;
            s += String.fromCharCode(b);
          }
          return s.trim();
        } catch {
          return '';
        }
      };

      logRuntime('ble', 'transport-info-read-start', {id, elapsedMs: Date.now() - connectStarted});
      this.info = {
        deviceId: id,
        deviceName: (await read(SERVICE_GENERIC_ACCESS, CHAR_DEVICE_NAME)) || (device.localName ?? '') || (device.name ?? ''),
        modelNumber: await read(SERVICE_DEVICE_INFO, CHAR_MODEL_NUMBER),
        firmwareRevision: await read(SERVICE_DEVICE_INFO, CHAR_FIRMWARE),
        softwareRevision: await read(SERVICE_DEVICE_INFO, CHAR_SOFTWARE),
        serialNumber: await read(SERVICE_DEVICE_INFO, CHAR_SERIAL),
        hardwareRevision: await read(SERVICE_DEVICE_INFO, CHAR_HARDWARE),
        manufacturerName: await read(SERVICE_DEVICE_INFO, CHAR_MANUFACTURER),
      };
      logRuntime('ble', 'transport-info-read-done', {id, elapsedMs: Date.now() - connectStarted, info: this.info});
      logRuntime('ble', 'transport-connect-done', {
        id,
        name: this.info.deviceName,
        modelNumber: this.info.modelNumber,
        serialNumber: this.info.serialNumber ? 'present' : '',
        elapsedMs: Date.now() - connectStarted,
      });
      return this.info;
    } catch (error) {
      if (this.connectingId === id) this.connectingId = null;
      logRuntime('ble', 'transport-connect-error', {
        id,
        elapsedMs: Date.now() - connectStarted,
        error: String((error as {message?: unknown})?.message || error),
        code: String((error as {code?: unknown})?.code || ''),
      });
      throw error;
    }
  }

  /** FX-2712：显式取消正在连接/已连接的设备（作废 connectingId 并让原生 cancelDeviceConnection 打断等待）。 */
  cancelConnect(): Promise<void> {
    return this.disconnect();
  }

  async disconnect(): Promise<void> {
    const started = Date.now();
    const targetId = this.device?.id || this.connectingId || '';
    logRuntime('ble', 'transport-disconnect-start', {
      id: targetId,
      connected: Boolean(this.device),
      connectingId: this.connectingId || '',
      pendingWaiters: this.waiters.length,
    });
    this.notifySub?.remove();
    this.extraSubs.forEach(s => {
      try {
        s.remove();
      } catch {
        /* 已移除 */
      }
    });
    this.extraSubs = [];
    this.goneSub?.remove();
    this.notifySub = null;
    this.goneSub = null;
    this.queue = [];
    this.failPending(new BleTransportError('BLE_NOT_CONNECTED', '手表已断开。'));
    this.info = null;
    this.connectedAt = 0;
    this.authenticated = false;
    this.authPromise = null;
    this.maxWriteBytes = 20;
    const device = this.device;
    const pendingId = this.connectingId;
    this.device = null;
    this.connectingId = null;
    const idToCancel = device ? device.id : pendingId;
    let timedOut = false;
    if (idToCancel) {
      /* FX-2801：原生 cancelDeviceConnection 在个别机型上会一直不回；最多等 800ms，不能把断开/取消连接拖死。 */
      let raceTimedOut = false;
      await Promise.race([
        this.mgr().cancelDeviceConnection(idToCancel).catch(() => {}),
        sleep(800).then(() => {
          raceTimedOut = true;
        }),
      ]);
      timedOut = raceTimedOut;
      if (timedOut) logRuntime('ble', 'transport-disconnect-timeout', {id: idToCancel, elapsedMs: Date.now() - started});
    }
    this.lastDisconnect = {
      at: Date.now(),
      id: idToCancel || '',
      reason: timedOut ? 'cancel-timeout' : 'manual-disconnect',
      error: '',
      code: '',
      hadDevice: Boolean(device),
    };
    logRuntime('ble', 'transport-disconnect-done', {id: idToCancel || '', elapsedMs: Date.now() - started, timedOut});
  }

  /** 装表失败（已开始写块）后按 Link 的做法关闭链路，避免半截数据留在手表上被当正常表盘。 */
  private async closeAfterFailedTransfer(): Promise<void> {
    try {
      await this.disconnect();
    } catch {
      /* 已经断开 */
    }
    try {
      this.onLost?.();
    } catch {
      /* 状态同步失败不遮住原错误 */
    }
  }

  async readBattery(): Promise<number | null> {
    const device = this.device;
    if (!device) return null;
    /* FX-2801：电量只是锦上添花，单次读特征最多等 2.5 秒；readCharacteristicForService 在部分机型上可能永不回。 */
    const readOne = (service: string): Promise<number | null> =>
      new Promise<number | null>(resolve => {
        let settled = false;
        const finish = (value: number | null, why?: string) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (why) logRuntime('ble', 'battery-read-timeout-or-error', {service, why});
          resolve(value);
        };
        const timer = setTimeout(() => finish(null, 'timeout-2500ms'), 2500);
        device
          .readCharacteristicForService(service, CHAR_BATTERY)
          .then(c => {
            const value = c.value ? decodeBase64(c.value) : null;
            finish(value && value.length ? value[0] & 0xff : null);
          })
          .catch(e => finish(null, String((e as {message?: unknown})?.message || e)));
      });
    for (const service of [SERVICE_BATTERY, SERVICE_CONTROL]) {
      const value = await readOne(service);
      if (value !== null) {
        this.lastBattery = {at: Date.now(), service, value, error: ''};
        logRuntime('ble', 'battery-read-done', {service, value});
        return value;
      }
    }
    this.lastBattery = {at: Date.now(), service: 'none', value: null, error: 'both-services-empty-or-error'};
    logRuntime('ble', 'battery-read-failed', {services: [SERVICE_BATTERY, SERVICE_CONTROL]});
    return null;
  }

  /* ---------------- 通知等待 ---------------- */
  private flush(): void {
    for (let w = 0; w < this.waiters.length; w++) {
      const waiter = this.waiters[w];
      for (let i = 0; i < this.queue.length; i++) {
        const v = this.queue[i];
        if (waiter.accept && !waiter.accept(v)) continue;
        this.queue.splice(i, 1);
        this.waiters.splice(w, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(v);
        w -= 1;
        break;
      }
    }
  }

  private failPending(error: Error): void {
    const pending = this.waiters.splice(0);
    for (const waiter of pending) {
      clearTimeout(waiter.timer);
      try {
        waiter.reject?.(error);
      } catch {
        /* 单个等待者失败不影响其他等待者 */
      }
    }
  }

  private take(timeoutMs: number, accept?: (v: Uint8Array) => boolean): Promise<Uint8Array | null> {
    for (let i = 0; i < this.queue.length; i++) {
      const v = this.queue[i];
      if (accept && !accept(v)) continue;
      this.queue.splice(i, 1);
      return Promise.resolve(v);
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        accept,
        resolve,
        reject,
        timer: setTimeout(() => {
          const k = this.waiters.indexOf(waiter);
          if (k >= 0) this.waiters.splice(k, 1);
          resolve(null);
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  /** 单次原生写（不重试）；定时器成功/失败都清理，避免上千帧留下几千个悬空定时器。 */
  private startWrite(char: string, service: string, data: Uint8Array, timeoutMs = WRITE_TIMEOUT_MS): Promise<void> {
    if (!this.device) return Promise.reject(new BleTransportError('BLE_NOT_CONNECTED', '手表已断开。'));
    const write = this.device.writeCharacteristicWithoutResponseForService(service, char, encodeBase64(data));
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('蓝牙写入没有回应')), Math.max(1, timeoutMs));
    });
    return Promise.race([write, timeout]).then(
      () => {
        if (timer) clearTimeout(timer);
        if (char === CHAR_BULK_WRITE) this.writeStats.bulkWrites += 1;
        else this.writeStats.controlWrites += 1;
      },
      e => { if (timer) clearTimeout(timer); throw e; },
    );
  }

  private async write(char: string, service: string, data: Uint8Array): Promise<void> {
    if (!this.device) throw new BleTransportError('BLE_NOT_CONNECTED', '手表已断开。');
    let last: unknown = null;
    for (let i = 0; i < WRITE_ATTEMPTS; i++) {
      try {
        await this.startWrite(char, service, data);
        return;
      } catch (e) {
        last = e;
        if (i + 1 < WRITE_ATTEMPTS) {
          this.writeStats.writeRetries += 1;
          await sleep(10);
        }
      }
    }
    this.writeStats.writeErrors += 1;
    this.writeStats.lastWriteError = String((last as {message?: unknown})?.message || last);
    logRuntime('ble', 'write-failed', {
      channel: service === SERVICE_CONTROL ? 'control' : 'bulk',
      bytes: data.length,
      attempts: WRITE_ATTEMPTS,
      error: this.writeStats.lastWriteError,
    });
    throw new BleTransportError('BLE_WRITE_FAILED', `往${service === SERVICE_CONTROL ? '控制' : '数据'}通道写入失败：${last instanceof Error ? last.message : String(last)}`);
  }

  /**
   * 2026-12-16（提速，对齐 C-LINK 原生批量写语义）：一整块的数据帧（约 18 帧）一次性交给
   * ble-plx 原生队列（Android RxAndroidBle / iOS CoreBluetooth 本身按 GATT 操作串行排队），
   * 不再「每帧 await 一次 JS bridge 往返」。ble-plx 原生队列按调用顺序执行，帧顺序不变；
   * 若底层不支持并发排队（单帧直接 rejected），再用原来的顺序 write(2 次重试) 兜底。
   */
  private async writeFrames(char: string, service: string, frames: Uint8Array[]): Promise<void> {
    if (!this.device) throw new BleTransportError('BLE_NOT_CONNECTED', '手表已断开。');
    if (frames.length <= 1) {
      for (const frame of frames) await this.write(char, service, frame);
      return;
    }
    /* FX-2625 / FX-2628：Android Kotlin / iOS ObjC 原生一次调用写完整块（在 ble-plx 已认证连接上
       连续写帧，对齐 Link 原生灌帧）；一块只在 JS↔原生之间走一次。模块/旧连接不可用时
       （统一返回 BULK_UNAVAILABLE）回退 JS 批量队列。 */
    {
      const bulk = nativeBulkWriter();
      const deviceId = String(this.device?.id || '');
      if (bulk?.writeCharacteristicBatch && deviceId) {
        try {
          const totalTimeout = Math.max(WRITE_TIMEOUT_MS, frames.length * 750 + 2000);
          const operation = Promise.resolve(bulk.writeCharacteristicBatch!(
            deviceId,
            service,
            char,
            frames.map(frame => encodeBase64(frame)),
          ));
          let timer: ReturnType<typeof setTimeout> | null = null;
          const timeout = new Promise<never>((_, fail) => {
            timer = setTimeout(() => {
              const error = new Error('原生批量写入超时') as Error & {code?: string};
              error.code = 'BLE_WRITE_FAILED';
              fail(error);
            }, totalTimeout);
          });
          try {
            await Promise.race([operation, timeout]);
            this.writeStats.bulkNativeBatches += 1;
            this.writeStats.bulkWrites += frames.length;
          } finally {
            if (timer) clearTimeout(timer);
          }
          return;
        } catch (e) {
          const code = String((e as {code?: string} | null)?.code || '');
          if (code !== 'BULK_UNAVAILABLE') {
            this.writeStats.writeErrors += 1;
            this.writeStats.lastWriteError = String((e as {message?: unknown})?.message || e);
            logRuntime('ble', 'write-bulk-native-error', {
              frames: frames.length,
              bytes: frames.reduce((n, f) => n + f.length, 0),
              error: this.writeStats.lastWriteError,
              code,
            });
            throw new BleTransportError('BLE_WRITE_FAILED', `原生批量写入数据通道失败：${e instanceof Error ? e.message : String(e)}`);
          }
        }
      }
    }
    this.writeStats.bulkFallbackBatches += 1;
    const settled = await Promise.allSettled(frames.map(frame => this.startWrite(char, service, frame)));
    const failed: number[] = [];
    settled.forEach((result, index) => {
      if (result.status === 'rejected') failed.push(index);
    });
    if (failed.length) {
      logRuntime('ble', 'write-bulk-fallback', {
        frames: frames.length,
        failedFrames: failed.length,
        fallback: 'sequential-retry',
      });
    }
    for (const index of failed) await this.write(char, service, frames[index]);
  }

  /* ---------------- 控制通道 ---------------- */
  /**
   * FX-2778（照 C-LINK native/ble/src/worker.rs `exchange()/control_exchange()`）：
   *   · 整次请求共用同一个 15s deadline（写帧也在这个预算里）；
   *   · 控制帧逐帧只写一次，失败立即报错，绝不自动重发 —— 重发会把手表已经处理的
   *     0xA5 初始包/签名包再写一遍，产生第二个 challenge 或第二个最终应答；前一个迟到时
   *     会被当成本次结果（status 5 → 误报「需要更新账号密钥 / 没有保存密钥」）；
   *   · 收帧只认 opcode 相同的控制通知（MessageDecoder.push 自动忽略其它 opcode）。
   */
  async controlExchange(payload: Uint8Array, opcode: number, maximum = 20, timeoutMs = 15000): Promise<Uint8Array | null> {
    if (!this.device) throw new BleTransportError('BLE_NOT_CONNECTED', '手表已断开。');
    const started = Date.now();
    const opcodeHex = `0x${(opcode & 0xff).toString(16).padStart(2, '0').toUpperCase()}`;
    const frameMax = Math.max(3, Math.min(maximum, this.maxWriteBytes));
    const frames = frameMessage(opcode, payload, frameMax);
    this.controlStats.count += 1;
    this.controlStats.lastOpcode = opcode & 0xff;
    this.controlStats.lastRequestBytes = payload.length;
    this.controlStats.lastFrames = frames.length;
    const finishLog = (res: Uint8Array | null, errorText = '') => {
      const elapsedMs = Date.now() - started;
      const timedOut = !errorText && !res;
      this.controlStats.lastElapsedMs = elapsedMs;
      this.controlStats.lastResponseBytes = res ? res.length : -1;
      this.controlStats.lastAt = Date.now();
      this.controlStats.lastError = errorText;
      this.controlStats.lastHeadHex = res && opcode !== OPCODE_AUTH ? bytesToHex(res.subarray(0, Math.min(res.length, 16))) : '';
      if (errorText) this.controlStats.errors += 1;
      if (timedOut) this.controlStats.timeouts += 1;
      logRuntime('ble', 'control-exchange', {
        opcode: opcodeHex,
        reqBytes: payload.length,
        frames: frames.length,
        frameMax,
        maxWriteBytes: this.maxWriteBytes,
        elapsedMs,
        respBytes: res ? res.length : -1,
        timedOut,
        error: errorText,
        reqHeadHex: opcode === OPCODE_AUTH ? '' : bytesToHex(payload.subarray(0, Math.min(payload.length, 12))),
        respHeadHex: this.controlStats.lastHeadHex,
      });
    };
    try {
      const deadline = Date.now() + timeoutMs;
      this.queue = [];
      for (const frame of frames) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          finishLog(null);
          return null;
        }
        try {
          await this.startWrite(CHAR_CONTROL_WRITE, SERVICE_CONTROL, frame, remaining);
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          this.writeStats.writeErrors += 1;
          this.writeStats.lastWriteError = message;
          const err = new BleTransportError('BLE_WRITE_FAILED', `往控制通道写入失败：${message}`);
          finishLog(null, message);
          throw err;
        }
      }
      const decoder = new MessageDecoder(opcode, timeoutMs);
      for (;;) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          finishLog(null);
          return null;
        }
        const frame = await this.take(remaining);
        if (!frame) {
          finishLog(null);
          return null;
        }
        const done = decoder.push(frame);
        if (done === false) {
          finishLog(null, 'decoder-rejected');
          return null;
        }
        if (done) {
          finishLog(done);
          return done;
        }
      }
    } catch (e) {
      if (!(e instanceof BleTransportError)) finishLog(null, String((e as {message?: unknown})?.message || e));
      throw e;
    }
  }

  /** 2026-12-18（提速）：连接优先级在认证/读槽位这些 GATT 往返里会被部分机型打回默认（Balanced）。
     云端埋点实测单帧 ≈15.1ms（1.22MB 装 81s ≈ 15KB/s），正好是「一个 15ms 连接间隔只发出一个 237B 包」的
     形状 —— 说明连上时申请过的 HIGH 到真正灌数据时已经不生效了。对齐 Link「每趟操作自己把链路调好」的口径：
     真正开始写数据前再申请一次 HIGH，并把结果记下来给埋点，别再静默吞掉。 */
  private async ensureFastLink(): Promise<void> {
    if (Platform.OS !== 'android' || !this.device) return;
    try {
      await this.device.requestConnectionPriority(ConnectionPriority.High);
      this.linkPriority = 'high';
    } catch {
      this.linkPriority = 'failed';
    }
  }

  /** SystemBind（0xA5）：challenge → 外部签名 → 响应校验（严格 17 字节，Link 同口径）。 */
  async authenticate(sign: (base: Uint8Array, challenge: Uint8Array) => Promise<Uint8Array>, profile: Uint8Array): Promise<void> {
    const first = initialPayload(profile);
    const challenge = await this.controlExchange(first, OPCODE_AUTH, 20, 15000);
    if (!challenge || challenge.length !== 17) {
      throw new BleTransportError('BLE_AUTH_NO_CHALLENGE', '手表没有返回有效的认证挑战值（应为 17 字节）。');
    }
    const signed = await sign(first, challenge);
    const resp = await this.controlExchange(signed, OPCODE_AUTH, 240, 15000);
    if (!resp || resp.length !== 17 || (resp[0] & 7) !== 1) {
      throw new BleTransportError('BLE_AUTH_FAILED', '手表拒绝了账号认证：请确认登录的是绑定这只手表的 COROS 账号；必要时先用高驰 App 连接一次这只表再重试。');
    }
  }

  /**
   * 对齐 C-Link 的 setWatchClock 口径（严格版）：
   * - 只对 C-Link 已核对过 0xA7 bit13 语义的 5 个机型尝试；其它/未知机型直接 false（不发 0x8C）；
   * - 必须先通过 0xA7 读到 setting 0 的开关字并解析成功，再按手表自己的 bit13（12 小时=1 / 24 小时=0）
   *   写 0x8C；读不到、空回复、截断或解析失败都返回 false，绝不使用手机 locale/系统 12 小时设置兜底；
   * - 失败只返回 false，不把已建立的连接弄断（best effort）。
   */
  async syncClock(): Promise<boolean> {
    if (!this.device) return false;
    const modelId = this.info ? resolveWatchModel(this.info.deviceName, this.info.modelNumber)?.target?.id : '';
    logRuntime('ble', 'sync-clock-start', {modelId: modelId || '', supported: watchSupportsClockFormat(modelId)});
    if (!watchSupportsClockFormat(modelId)) return false;
    try {
      return await this.exclusive(async () => {
        const reply = await this.controlExchange(new Uint8Array([0, 31]), OPCODE_SETTINGS_GET, 20, 8000);
        const hour12 = hour12FromSwitchWord(settingsSwitchWord(reply));
        logRuntime('ble', 'sync-clock-settings-read', {modelId, replyBytes: reply?.length ?? 0, switchWord: settingsSwitchWord(reply), hour12});
        if (hour12 === null) return false;
        const ack = await this.controlExchange(encodeSyncTime(new Date(), hour12), OPCODE_SYNC_TIME, 20, 8000);
        const ok = Boolean(ack && ack.length >= 1 && (ack[0] & 0xff) === 1);
        logRuntime('ble', 'sync-clock-result', {modelId, hour12, ackBytes: ack?.length ?? 0, ok});
        return ok;
      });
    } catch (e) {
      logRuntime('ble', 'sync-clock-error', {modelId, error: String((e as {message?: unknown})?.message || e)});
      return false;
    }
  }

  /** 读槽位（排队执行，认证失败会按 Link 的口径报错）。 */
  async readSlots(): Promise<number[]> {
    return this.exclusive(() => this.readSlotsNow());
  }

  private async readSlotsNow(): Promise<number[]> {
    /* 2026-12-15（站长）：读槽位前先做 SystemBind 认证（0xA5）。以前 DeviceScreen 直接调 readSlots，
       手表没认证就不回 0x96，界面却提示「还没绑定高驰」—— 其实账号早就登录了。
       认证流程会先尝试用本机固化凭据恢复登录；真的没登录才抛 BLE_AUTH_REQUIRED 让 UI 弹登录框。 */
    try {
      await this.ensureAuthenticated();
    } catch (e) {
      logRuntime('ble', 'read-slots-auth-error', {
        error: String((e as {message?: unknown})?.message || e),
        code: String((e as {code?: unknown})?.code || ''),
      });
      if (e instanceof BleTransportError) throw e;
      const msg = e instanceof Error ? e.message : String(e);
      const needLogin = /COROS_LOGIN|还没有登录|未登录|PROFILE/i.test(msg);
      throw new BleTransportError(
        needLogin ? 'BLE_AUTH_REQUIRED' : 'BLE_AUTH_FAILED',
        needLogin
          ? '读取手表槽位需要先登录高驰账号（登录一次后会永久保存在本机）。'
          : (/^手表/.test(msg) ? msg : `手表认证失败：${msg}`),
      );
    }
    /* FX-2193：10 秒没回应就明确报错。 */
    const res = await this.controlExchange(new Uint8Array([0]), OPCODE_WATCHFACE_INVENTORY, 20, 10000);
    if (!res) {
      logRuntime('ble', 'read-slots-timeout', {});
      throw new BleTransportError('BLE_SLOTS_FAILED', '手表没有回应槽位查询：请确认手表在表盘页、蓝牙已连接后重试。');
    }
    /* 第 16 轮（对齐 C-LINK watchSlots.ts parseFaceList）：只有 PACE Pro 允许 5→10 补齐；
       其他手表只用它实际报告的槽位，绝不把 5 槽硬凑成 10 槽导致往不存在的槽写。 */
    const modelId = this.info ? resolveWatchModel(this.info.deviceName, this.info.modelNumber)?.target?.id : '';
    try {
      const slots = decodeSlotsForModel(res, modelId).map(id => Number(id) >>> 0);
      logRuntime('ble', 'read-slots', {modelId: modelId || '', rawBytes: res.length, rawHeadHex: bytesToHex(res.subarray(0, Math.min(res.length, 24))), slots});
      return slots;
    } catch (e) {
      logRuntime('ble', 'read-slots-parse-retry', {modelId: modelId || '', rawBytes: res.length, error: String((e as {message?: unknown})?.message || e)});
      try {
        const slots = decodeSlotsForModel(res.subarray(1), modelId).map(id => Number(id) >>> 0);
        logRuntime('ble', 'read-slots', {modelId: modelId || '', rawBytes: res.length, retriedWithoutFirstByte: true, slots});
        return slots;
      } catch (e2) {
        logRuntime('ble', 'read-slots-parse-error', {modelId: modelId || '', rawBytes: res.length, error: String((e2 as {message?: unknown})?.message || e2)});
        throw e2;
      }
    }
  }

  private async waitAck(timeoutMs: number): Promise<Uint8Array | null> {
    return this.take(timeoutMs, v => (v[0] & 0xff) === 0x78);
  }

  /** 取消/超时都按 C-LINK 的 Cancelled 语义处理：取消失败归类为 cancelled，不等同于传输失败。 */
  private checkCancel(shouldCancel?: () => boolean): void {
    if (shouldCancel?.()) throw new BleTransportError('BLE_CANCELLED', '已取消发送。');
  }

  private async waitCancelable<T>(work: Promise<T>, shouldCancel?: () => boolean, pollMs = 25): Promise<T> {
    this.checkCancel(shouldCancel);
    if (!shouldCancel) return work;
    return new Promise<T>((resolve, reject) => {
      let done = false;
      const timer = setInterval(() => {
        if (done || !shouldCancel()) return;
        done = true;
        clearInterval(timer);
        reject(new BleTransportError('BLE_CANCELLED', '已取消发送。'));
      }, pollMs);
      work.then(
        value => {
          if (done) return;
          done = true;
          clearInterval(timer);
          resolve(value);
        },
        error => {
          if (done) return;
          done = true;
          clearInterval(timer);
          reject(error);
        },
      );
    });
  }

  private async pause(ms: number, shouldCancel?: () => boolean): Promise<void> {
    if (ms <= 0) {
      this.checkCancel(shouldCancel);
      return;
    }
    const end = Date.now() + ms;
    for (;;) {
      this.checkCancel(shouldCancel);
      const left = end - Date.now();
      if (left <= 0) return;
      await sleep(Math.min(left, 25));
    }
  }

  /** 单块一次发送：header → ready ACK → 数据帧 → complete ACK。 */
  private async sendBlockOnce(
    header: Uint8Array,
    block: Uint8Array,
    fileIndex = FILE_INDEX,
    shouldCancel?: () => boolean,
    timing: InstallTiming = DEFAULT_INSTALL_TIMING,
  ): Promise<void> {
    const started = Date.now();
    this.blockStats.sent += 1;
    this.blockStats.lastBlockBytes = block.length;
    this.blockStats.lastFrameCount = 0;
    this.blockStats.lastPayloadSize = 0;
    try {
      await this.sendBlockOnceRaw(header, block, fileIndex, shouldCancel, timing);
      this.blockStats.lastBlockElapsedMs = Date.now() - started;
      logRuntime('ble', 'block-sent', {
        bytes: block.length,
        frames: this.blockStats.lastFrameCount,
        payloadSize: this.blockStats.lastPayloadSize,
        elapsedMs: this.blockStats.lastBlockElapsedMs,
        fileIndex,
      });
    } catch (e) {
      const refusal = Number((e as {refusal?: number} | null)?.refusal);
      const hasRefusal = Number.isFinite(refusal);
      const transientRefusal = hasRefusal && TRANSIENT_REFUSALS.has(refusal);
      if (hasRefusal) this.blockStats.refusals += 1;
      if (transientRefusal) this.blockStats.transientRefusals += 1;
      this.blockStats.failed += 1;
      this.blockStats.lastBlockElapsedMs = Date.now() - started;
      this.blockStats.lastError = String((e as {message?: unknown})?.message || e);
      logRuntime('ble', 'block-failed', {
        bytes: block.length,
        frames: this.blockStats.lastFrameCount,
        payloadSize: this.blockStats.lastPayloadSize,
        fileIndex,
        elapsedMs: this.blockStats.lastBlockElapsedMs,
        code: String((e as {code?: unknown})?.code || ''),
        refusal: hasRefusal ? refusal : '',
        transientRefusal,
        error: this.blockStats.lastError,
      });
      throw e;
    }
  }

  private async sendBlockOnceRaw(
    header: Uint8Array,
    block: Uint8Array,
    fileIndex = FILE_INDEX,
    shouldCancel?: () => boolean,
    timing: InstallTiming = DEFAULT_INSTALL_TIMING,
  ): Promise<void> {
    this.queue = [];
    this.checkCancel(shouldCancel);
    await this.waitCancelable(this.write(CHAR_CONTROL_WRITE, SERVICE_CONTROL, header), shouldCancel);
    const ready = await this.waitCancelable(this.waitAck(timing.readyTimeoutMs), shouldCancel);
    if (!ready) throw new BleTransportError('BLE_ACK_TIMEOUT', '手表没有应答（等待 ready）。');
    const readyRefusal = refusalStatus(ready);
    if (readyRefusal !== null) throw refusalError(`手表拒绝了这一块（状态 0x${readyRefusal.toString(16).padStart(2, '0')}）。`, readyRefusal);
    if (ackProblem(ready)) throw new BleTransportError('BLE_ACK_BAD', `ready ACK 不合法：${ackProblem(ready)}`);
    if (blocksDone(ready, fileIndex)) return;
    if (ready.length !== 9) throw new BleTransportError('BLE_ACK_BAD', 'ready 阶段要求 9 字节 ACK。');
    const v2 = ready[2] & 0xff;
    const v4 = ready[4] & 0xff;
    const v6 = ready[6] & 0xff;
    if (!(v2 === 0 || v2 === 1) || v6 !== 1 || v4 < 20) {
      throw new BleTransportError('BLE_ACK_BAD', `ready ACK 参数不合法（v2=${v2},v4=${v4},v6=${v6}）`);
    }

    /* 与 Link `main.swift:634` 完全同口径：min(v4, maximumWriteValueLength, 240) - 3。
       以前漏掉最大写长度上限：MTU 协商不足 243 时仍按 240 切帧，写入偏大触发重试/超时 → 装表变慢甚至断链。 */
    const wireLimit = Math.max(20, Math.min(MAX_FRAME_BYTES, this.maxWriteBytes || MAX_FRAME_BYTES));
    const payloadSize = Math.max(17, Math.min(wireLimit, v4) - 3);
    const frameCount = Math.ceil(block.length / payloadSize);
    this.blockStats.lastPayloadSize = payloadSize;
    this.blockStats.lastFrameCount = frameCount;
    if (frameCount > 256) throw new BleTransportError('BLE_TOO_MANY_FRAMES', '块太大，帧数超过 256。');
    const frames: Uint8Array[] = [];
    for (let seq = 0; seq < frameCount; seq++) {
      const from = seq * payloadSize;
      const to = Math.min(from + payloadSize, block.length);
      const frame = new Uint8Array(3 + (to - from));
      frame[0] = 0x78;
      frame[1] = seq & 0xff;
      frame[2] = fileIndex;
      frame.set(block.subarray(from, to), 3);
      frames.push(frame);
    }
    this.checkCancel(shouldCancel);
    await this.waitCancelable(this.writeFrames(CHAR_BULK_WRITE, SERVICE_BULK, frames), shouldCancel);

    const done = await this.waitCancelable(this.waitAck(timing.blockDoneTimeoutMs), shouldCancel);
    if (!done) throw new BleTransportError('BLE_ACK_TIMEOUT', '手表没有确认这一块。');
    const doneRefusal = refusalStatus(done);
    if (doneRefusal !== null) throw refusalError(`手表拒绝了这一块（状态 0x${doneRefusal.toString(16).padStart(2, '0')}）。`, doneRefusal);
    const problem = ackProblem(done);
    if (problem) throw new BleTransportError('BLE_ACK_BAD', `complete ACK 不合法：${problem}`);
    if (!blocksDone(done, fileIndex)) throw new BleTransportError('BLE_BLOCK_REJECTED', '手表拒绝了这一块数据。');
  }

  /**
   * 对齐 C-LINK `resendAfterFailure`：先静默等 3s（让迟到的 ACK 落干净，避免后续应答错位），
   * 再补发同一块；6s 没有接受就断链。返回手表是否接受了补发。
   */
  private async resendAfterFailure(
    header: Uint8Array,
    block: Uint8Array,
    shouldCancel: (() => boolean) | undefined,
    timing: InstallTiming,
  ): Promise<boolean> {
    const started = Date.now();
    this.blockStats.resendAttempts += 1;
    logRuntime('ble', 'resend-start', {bytes: block.length, quietMs: timing.resendQuietMs, capMs: timing.resendCapMs});
    await this.pause(timing.resendQuietMs, shouldCancel);
    if (!this.isConnected) return false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let timedOut = false;
    /* FX-2675：cap 超时后不再断链，但必须让上一次补发尽快停下（否则它会继续等 ACK、抢走下一次重试的回包）。 */
    let abandoned = false;
    const guardCancel = () => abandoned || Boolean(shouldCancel?.());
    const cap = new Promise<boolean>(resolve => {
      timer = setTimeout(() => {
        timedOut = true;
        abandoned = true;
        resolve(false);
      }, timing.resendCapMs);
    });
    const sent = this.sendBlockOnce(header, block, FILE_INDEX, guardCancel, timing).then(
      () => true,
      error => {
        if (error instanceof BleTransportError && error.code === 'BLE_CANCELLED') return false;
        return false;
      },
    );
    let ok = false;
    try {
      ok = await Promise.race([sent, cap]);
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (timedOut) {
      this.blockStats.resendFailures += 1;
      logRuntime('ble', 'resend-done', {ok: false, timedOut: true, elapsedMs: Date.now() - started});
    }
    if (timedOut) return false;
    if (ok) this.blockStats.resendOk += 1;
    else this.blockStats.resendFailures += 1;
    logRuntime('ble', 'resend-done', {ok, timedOut: false, elapsedMs: Date.now() - started});
    return ok;
  }

  /** 完整安装（对齐 C-LINK .12 faces.ts installFace）：校验机型/BIN → 认证 → 槽位 → 分块+失败补发 → 8×核对/整单补发。 */
  async syncWatchface(
    binData: Uint8Array,
    cbs: {
      onPhase?: (s: string) => void;
      onStage?: (stage: InstallPhase) => void;
      onProgress?: (sent: number, total: number) => void;
      replaceSlot?: number | null;
      expectedFaceId?: number | null;
      replaceExisting?: boolean;
      /** 调用方刚读过的槽位：给了就不再自己读一遍（省一次 0x96 往返，装表开始更快）。 */
      knownSlots?: number[];
      shouldCancel?: () => boolean;
      timing?: Partial<InstallTiming>;
    } = {},
  ): Promise<SyncWatchfaceResult> {
    return this.exclusive(() => this.syncWatchfaceNow(binData, cbs));
  }

  private async syncWatchfaceNow(
    binData: Uint8Array,
    cbs: {
      onPhase?: (s: string) => void;
      onStage?: (stage: InstallPhase) => void;
      onProgress?: (sent: number, total: number) => void;
      replaceSlot?: number | null;
      expectedFaceId?: number | null;
      replaceExisting?: boolean;
      /** 调用方刚读过的槽位：给了就不再自己读一遍（省一次 0x96 往返，装表开始更快）。 */
      knownSlots?: number[];
      shouldCancel?: () => boolean;
      timing?: Partial<InstallTiming>;
    },
  ): Promise<SyncWatchfaceResult> {
    const onPhase = cbs.onPhase ?? (() => {});
    const onStage = cbs.onStage ?? (() => {});
    const onProgress = cbs.onProgress ?? (() => {});
    const shouldCancel = cbs.shouldCancel;
    const timing: InstallTiming = {...DEFAULT_INSTALL_TIMING, ...(cbs.timing || {})};
    if (!this.device) throw new BleTransportError('BLE_NOT_CONNECTED', '手表已断开。');
    this.checkCancel(shouldCancel);

    /* 2026-12-26（装表提速）：认证/槽位往返也走 HIGH 连接优先级；以前只在开始灌数据前申请，
       Android 在认证+读槽位这几百毫秒里仍是默认连接间隔。失败不影响流程（ensureFastLink 内部吞错）。 */
    await this.ensureFastLink();
    onStage('encode');
    onPhase('正在校验表盘文件…');
    /* 对齐 Link `requireInstallable`：先认机型，再核对 BIN 魔数/体积/CRC/布局头；
       认不出机型或错型号在认证/写任何数据之前拒绝（绝不"通用放行"）。 */
    const resolvedWatch = this.info ? resolveWatchModel(this.info.deviceName, this.info.modelNumber) : null;
    const installStarted = Date.now();
    logRuntime('ble', 'install-start', {
      binBytes: binData.length,
      watchInfo: this.info,
      resolvedWatch: resolvedWatch?.target || null,
      resolvedBy: resolvedWatch?.source || '',
      hasAuthHandler: Boolean(this.authHandler),
      authAlready: this.authenticated,
      timing,
    });
    try {
      assertWatchfaceForInstall(binData, resolvedWatch?.target);
    } catch (e) {
      const code = String((e as {code?: string})?.code || 'BLE_BIN_INVALID');
      logRuntime('ble', 'install-bin-rejected', {code, error: e instanceof Error ? e.message : String(e), elapsedMs: Date.now() - installStarted});
      throw e instanceof BleTransportError ? e : new BleTransportError(code, e instanceof Error ? e.message : String(e));
    }

    /* FX-2237w：只有真要装表盘时才做 SystemBind（它会把手表时间/时区/单位一起带过去）。
       连接后什么都不写，避免「只是连一下，表盘设置就被改了」。 */
    onStage('auth');
    onPhase('正在确认手表授权…');
    if (!this.authHandler) {
      throw new BleTransportError('BLE_AUTH_REQUIRED', '装表盘需要先登录高驰账号（手表绑定认证）。');
    }
    try {
      await this.ensureAuthenticated();
    } catch (e) {
      if (e instanceof BleTransportError) throw e;
      const msg = e instanceof Error ? e.message : String(e);
      const needLogin = /COROS_LOGIN|还没有登录|未登录|PROFILE/i.test(msg);
      throw new BleTransportError(
        needLogin ? 'BLE_AUTH_REQUIRED' : 'BLE_AUTH_FAILED',
        needLogin
          ? '装表盘需要先登录高驰账号（登录一次后会永久保存在本机）。'
          : (/^手表/.test(msg) ? msg : `手表认证失败：${msg}`),
      );
    }
    this.checkCancel(shouldCancel);

    onStage('slot');
    onPhase('正在读取手表槽位…');
    /* 2026-12-18：安装页在打开时已经读过槽位。这里再读一遍只是多一次 0x96 往返（带认证就是几百毫秒），
       调用方主动给了槽位就直接用；没给仍按原样读（其它入口行为不变）。 */
    const slots = cbs.knownSlots?.length ? cbs.knownSlots : await this.readSlotsNow();
    let chosen;
    try {
      chosen = chooseInstallSlot(slots, {
        replaceSlot: cbs.replaceSlot,
        expectedFaceId: cbs.expectedFaceId,
        replaceExisting: cbs.replaceExisting,
      });
    } catch (e) {
      const code = String((e as {code?: string})?.code || 'BLE_NO_SLOT');
      throw new BleTransportError(code, e instanceof Error ? e.message : String(e));
    }
    const slot = chosen.slot;
    logRuntime('ble', 'install-slot-chosen', {
      slot,
      slots,
      expectedFaceId: chosen.expectedFaceId,
      replaceSlot: cbs.replaceSlot ?? null,
      replaceExisting: Boolean(cbs.replaceExisting),
      usedKnownSlots: Boolean(cbs.knownSlots?.length),
      elapsedMs: Date.now() - installStarted,
    });

    let plan;
    try {
      plan = buildInstallPlan(binData, resolvedWatch?.target, slot);
    } catch (e) {
      const code = String((e as {code?: string})?.code || 'BLE_BIN_INVALID');
      logRuntime('ble', 'install-plan-error', {code, error: e instanceof Error ? e.message : String(e), elapsedMs: Date.now() - installStarted});
      throw new BleTransportError(code, e instanceof Error ? e.message : String(e));
    }
    logRuntime('ble', 'install-plan-ready', {
      slot,
      faceId: plan.faceId,
      magic: plan.magic,
      fileBytes: plan.fileBytes,
      netBytes: plan.netBytes,
      blockCount: plan.blockCount,
      elapsedMs: Date.now() - installStarted,
    });

    let started = false;
    try {
      started = true;
      /* 真正开始灌数据之前把链路参数再压一次（见 ensureFastLink 注释：连上时申请的 HIGH 常被后续往返打回默认）。 */
      await this.ensureFastLink();
      const transferred = await this.transferPass(plan, plan.faceId, chosen.expectedFaceId, onPhase, onStage, onProgress, shouldCancel, timing);
      logRuntime('ble', 'install-done', {
        slot,
        faceId: plan.faceId,
        fileBytes: plan.fileBytes,
        netBytes: plan.netBytes,
        blockCount: plan.blockCount,
        resends: transferred.resends,
        refilledBlocks: transferred.refilledBlocks,
        verification: transferred.verification,
        elapsedMs: Date.now() - installStarted,
      });
      return {
        slot,
        faceId: plan.faceId,
        magic: plan.magic,
        verification: transferred.verification,
        displayVerified: false,
        netPayloadBytes: plan.netBytes,
        fileBytes: plan.fileBytes,
        blockCount: plan.blockCount,
        resends: transferred.resends,
        refilledBlocks: transferred.refilledBlocks,
      };
    } catch (error) {
      logRuntime('ble', 'install-failed', {
        slot,
        faceId: plan.faceId,
        elapsedMs: Date.now() - installStarted,
        code: String((error as {code?: unknown})?.code || ''),
        refusal: (error as {refusal?: unknown})?.refusal ?? '',
        error: String((error as {message?: unknown})?.message || error),
      });
      /* Link 在装表开始后任何失败/取消都会关闭链路：半截块留在手表上会显示成旧表盘/花屏。 */
      if (started) await this.closeAfterFailedTransfer();
      throw error;
    }
  }

  /** 传输 + 核对（对齐 C-LINK .12：单块失败补发≤3 次；8×500ms 核对；不对则整单补发一趟再核对 8 次）。 */
  private async transferPass(
    plan: ReturnType<typeof buildInstallPlan>,
    faceId: number,
    expectedFaceId: number,
    onPhase: (s: string) => void,
    onStage: (stage: InstallPhase) => void,
    onProgress: (sent: number, total: number) => void,
    shouldCancel: (() => boolean) | undefined,
    timing: InstallTiming,
  ): Promise<{verification: string; resends: number; refilledBlocks: number[]}> {
    const file = plan.file;
    const slot = plan.slot;
    const passStarted = Date.now();
    const recovered: number[] = [];
    const refilledBlocks: number[] = [];
    let refilling = false;
    let offset = 0;
    logRuntime('ble', 'transfer-pass-start', {
      slot,
      faceId,
      expectedFaceId,
      fileBytes: file.length,
      netBytes: plan.netBytes,
      blockCount: plan.blocks.length,
      verifyAttempts: timing.verifyAttempts,
    });
    const finishPass = (verification: string, note: string) => {
      logRuntime('ble', 'transfer-pass-done', {
        slot,
        verification,
        note,
        refill: refilling,
        resends: recovered.length,
        refilledBlocks,
        elapsedMs: Date.now() - passStarted,
      });
      return {verification, resends: recovered.length, refilledBlocks};
    };
    for (;;) {
      while (offset < file.length) {
        this.checkCancel(shouldCancel);
        if (!this.isConnected) throw new BleTransportError('BLE_NOT_CONNECTED', '手表已断开，请重新连接后再安装。');
        onStage('transfer');
        onPhase('正在传输表盘数据…');
        const blockIndex = Math.floor(offset / BLOCK);
        const piece = plan.blocks[blockIndex];
        if (!piece || piece.offset !== offset) throw new BleTransportError('BLE_WRITE_FAILED', '传输计划分块不一致，已停止。');
        let blockAttempts = 0;
        for (;;) {
          try {
            await this.sendBlockOnce(piece.header, piece.block, FILE_INDEX, shouldCancel, timing);
            break;
          } catch (error) {
            if (
              error instanceof BleTransportError &&
              error.code === 'BLE_CANCELLED'
            ) {
              throw error;
            }
            /* FX-2675（站长：卡在某个进度后恢复同步应继续上传）：补发 cap 超时不再立刻断链；
               只要链路还在就继续重试同一块（最多 maxResends*2 轮），手表恢复应答后从当前 offset 继续。 */
            /* FX-2677：手表回「忙 / 暂不接受」时短退避重试同一块（几百毫秒），
               不再等 3s 静默 + 6s cap（站长实测卡在 4% 要等八九秒、手表还退回主界面）。 */
            const refusal = Number((error as {refusal?: number} | null)?.refusal);
            if (TRANSIENT_REFUSALS.has(refusal) && blockAttempts < 5) {
              blockAttempts += 1;
              await this.pause(Math.min(600, 80 * blockAttempts), shouldCancel);
              continue;
            }
            blockAttempts += 1;
            if (!this.isConnected) {
              logRuntime('ble', 'transfer-disconnected', {blockIndex, blockNumber: blockIndex + 1, refill: refilling, blockAttempts});
              throw error;
            }
            if (recovered.length >= timing.maxResends || blockAttempts > timing.maxResends * 2) {
              logRuntime('ble', 'transfer-resend-limit', {
                blockIndex,
                blockNumber: blockIndex + 1,
                refill: refilling,
                blockAttempts,
                recoveredCount: recovered.length,
                maxResends: timing.maxResends,
                code: String((error as {code?: unknown})?.code || ''),
                refusal: Number.isFinite(refusal) ? refusal : '',
              });
              throw error;
            }
            logRuntime('ble', 'transfer-resend', {
              blockIndex,
              blockNumber: blockIndex + 1,
              refill: refilling,
              blockAttempts,
              recoveredCount: recovered.length,
              maxResends: timing.maxResends,
              code: String((error as {code?: unknown})?.code || ''),
              refusal: Number.isFinite(refusal) ? refusal : '',
              error: String((error as {message?: unknown})?.message || error),
            });
            if (!(await this.resendAfterFailure(piece.header, piece.block, shouldCancel, timing))) {
              if (!this.isConnected) throw error;
              continue;
            }
            recovered.push(blockIndex + 1);
            logRuntime('ble', 'transfer-recovered', {blockIndex, blockNumber: blockIndex + 1, refill: refilling, recoveredCount: recovered.length});
            break;
          }
        }
        if (refilling) refilledBlocks.push(blockIndex + 1);
        offset += piece.length;
        onProgress(offset, file.length);
        if (blockIndex === 0 || (blockIndex + 1) % 10 === 0 || offset >= file.length) {
          logRuntime('ble', 'transfer-progress', {
            blockIndex,
            blockNumber: blockIndex + 1,
            totalBlocks: plan.blocks.length,
            sentBytes: offset,
            fileBytes: file.length,
            refill: refilling,
            elapsedMs: Date.now() - passStarted,
          });
        }
      }

      /* FX-2678（站长：Link 发送完就结束，没有“正在验证安装结果”和重跑一遍）：
         默认 verifyAttempts=0 直接返回传输完成；只有显式要求核对的回放/测试才走下面旧分支。 */
      if (timing.verifyAttempts > 0) {
      onStage('verify');
      onPhase('正在验证安装结果…');
      for (let check = 0; check < timing.verifyAttempts; check++) {
        this.checkCancel(shouldCancel);
        const ids = await this.waitCancelable(this.readSlotsNow(), shouldCancel);
        const matched = (ids[slot] >>> 0) === (faceId >>> 0);
        logRuntime('ble', 'verify-poll', {check: check + 1, max: timing.verifyAttempts, grace: false, slot, faceId, slotValue: ids[slot] ?? null, matched, slots: ids});
        if (matched) {
          return finishPass(expectedFaceId === faceId ? INSTALL_VERIFICATION.TRANSFER_ONLY : INSTALL_VERIFICATION.INVENTORY, 'verify-poll');
        }
        await this.pause(timing.verifyPauseMs, shouldCancel);
      }
      /* FX-2677：再给一个短收尾窗口（8×250ms）等手表把槽位清单写完，
         确认就正常返回，避免刚验证完就整单补发再跑一遍。 */
      if (!refilling && timing.verifyAttempts >= VERIFY_ATTEMPTS) {
        for (let extra = 0; extra < VERIFY_GRACE_ATTEMPTS; extra++) {
          await this.pause(VERIFY_GRACE_INTERVAL, shouldCancel);
          this.checkCancel(shouldCancel);
          const ids = await this.waitCancelable(this.readSlotsNow(), shouldCancel);
          const matched = (ids[slot] >>> 0) === (faceId >>> 0);
          logRuntime('ble', 'verify-poll', {check: extra + 1, max: VERIFY_GRACE_ATTEMPTS, grace: true, slot, faceId, slotValue: ids[slot] ?? null, matched, slots: ids});
          if (matched) {
            return finishPass(expectedFaceId === faceId ? INSTALL_VERIFICATION.TRANSFER_ONLY : INSTALL_VERIFICATION.INVENTORY, 'verify-grace');
          }
        }
      }
      if (refilling || !this.isConnected) {
        logRuntime('ble', 'verify-failed', {slot, faceId, refill: refilling, connected: this.isConnected});
        throw new BleTransportError(
          'BLE_NOT_CONFIRMED',
          `手表没有确认这个表盘装好了（${timing.verifyAttempts} 次核对没对上）。请确认手表停在表盘页后重试。`,
        );
      }
      /* 手表要收齐全部块才会在槽位清单里出现：整单再发一趟（手表只收缺的块），再核对 8 次。 */
      logRuntime('ble', 'transfer-refill-start', {slot, faceId, resends: recovered.length});
      refilling = true;
      offset = 0;
      onStage('transfer');
      onPhase('正在补发表盘数据…');
      continue;
      }
      logRuntime('ble', 'transfer-pass-done', {
        slot,
        verification: INSTALL_VERIFICATION.TRANSFER_ONLY,
        note: 'transfer-only',
        refill: refilling,
        resends: recovered.length,
        refilledBlocks,
        elapsedMs: Date.now() - passStarted,
      });
      return {
        verification: INSTALL_VERIFICATION.TRANSFER_ONLY,
        resends: recovered.length,
        refilledBlocks,
      };
    }
  }
}

export function normalizeSlots(ids: number[], modelId = 'pace-pro'): number[] {
  const list = ids.map(id => Number(id) >>> 0);
  if (modelId === 'pace-pro' && list.length === 5) return [...list, EMPTY_SLOT, EMPTY_SLOT, EMPTY_SLOT, EMPTY_SLOT, EMPTY_SLOT];
  return list;
}

/** 手表拒绝块传输时回 4 字节单状态帧 `78 00 XX XX`（Link worker 同口径）。 */
function refusalStatus(ack: Uint8Array): number | null {
  return ack && ack.length === 4 && (ack[1] & 0xff) === 0 && (ack[2] & 0xff) === (ack[3] & 0xff)
    ? (ack[2] & 0xff)
    : null;
}

function refusalError(message: string, refusal: number): BleTransportError {
  const error = new BleTransportError('BLE_BLOCK_REJECTED', message) as BleTransportError & {refusal?: number};
  error.refusal = refusal;
  return error;
}

function ackProblem(ack: Uint8Array): string {
  if (!ack || (ack.length !== 9 && ack.length !== 6)) return 'ACK 长度不是 9 或 6 字节';
  if ((ack[0] & 0xff) !== 0x78 || (ack[1] & 0xff) !== 0x00) return 'ACK 头部不对';
  if (sum8(ack, 2, ack.length - 1) !== (ack[ack.length - 1] & 0xff)) return 'ACK 校验和不通过';
  return '';
}

/**
 * bindProfile 之后补「当前时间」（SystemBind 0xA5 初始包）。
 *
 * FX-2778（完全对齐 C-LINK 0.2.0 `SystemBind.initialPayload`）：写
 * `Math.floor(Date.now()/1000) - COROS_EPOCH(1388534400)`，而不是完整 Unix 秒。
 * 手表把这 4 字节当时间同步；完整 Unix 秒会让表把时间当成 2040 年（FX-2237w 实测会
 * 触发 12/24 小时制异常），也可能让较老固件（PACE 2）直接拒绝这次 bind 并回非 challenge 应答。
 * 与 0x8C SYNC_TIME 的 encodeSyncTime 现在是同一基准（COROS 2014）。
 */
export function initialPayload(profile: Uint8Array): Uint8Array {
  const p = new Uint8Array(profile);
  const t = (Math.floor(Date.now() / 1000) - COROS_EPOCH) >>> 0;
  p[5] = t & 0xff;
  p[6] = (t >>> 8) & 0xff;
  p[7] = (t >>> 16) & 0xff;
  p[8] = (t >>> 24) & 0xff;
  return p;
}

/**
 * 兼容入口（DeviceScreen 用）：先过 BIN 安全阀，再走完整 sync。
 * 测试里的假 transport 没有 syncWatchface 时退化为逐块写入，只用于断言「非 BIN 不写」。
 */
export async function writeWatchface(
  transport: BleTransport,
  file: Uint8Array,
  slot: number,
  onProgress: (p: InstallProgress) => void,
): Promise<void> {
  assertWatchfaceBin(file);
  if (typeof (transport as unknown as {syncWatchface?: unknown}).syncWatchface === 'function') {
    await transport.syncWatchface(file, {
      replaceSlot: slot >= 0 ? slot : null,
      replaceExisting: true,
      onPhase: message =>
        onProgress({stage: 'prepare', ratio: 0.02, message}),
      onProgress: (sent, total) =>
        onProgress({stage: 'chunks', ratio: 0.1 + (sent / total) * 0.85, message: `写入 ${Math.min(100, Math.round((sent / total) * 100))}%`}),
    });
    onProgress({stage: 'verify', ratio: 1, message: '手表已确认槽位'});
    return;
  }
  // 仅测试用的退化路径
  let offset = 0;
  while (offset < file.length) {
    const block = file.subarray(offset, Math.min(offset + BLOCK, file.length));
    await (transport as unknown as {writeBulk: (b: Uint8Array) => Promise<void>}).writeBulk(block);
    offset += block.length;
  }
}

