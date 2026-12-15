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
import {Platform} from 'react-native';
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
  FILE_INDEX,
  MessageDecoder,
  OPCODE_AUTH,
  OPCODE_WATCHFACE_INVENTORY,
  SERVICE_AUX,
  SERVICE_BULK,
  SERVICE_CONTROL,
  decodeInventory,
  encodeBlockHeader,
  encodeWatchfaceFile,
  findEmptySlot,
  frameMessage,
  sum8,
} from './protocol';
import {assertWatchfaceBin} from '../engine/bridge';
import {friendlyScanError, isCorosDevice} from './scanMatch';

export type ScannedDevice = {id: string; name: string; rssi: number | null; coros?: boolean; /** FX-2226：系统已配对（不广播，靠配对表拿到） */ bonded?: boolean};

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

/* FX-2237e（站长 2026-12-12 截图「块大小不合法：8192」）：
   FX-2213 把这一行改成 8192，但协议层的 `BLOCK_BYTES` 还是 4096，
   `encodeBlockHeader()` 在发送前就把 8192 拒了（错误甚至不是 BleTransportError，
   所以下面的 4KB 回退根本来不及执行）。
   现在协议层允许到 8192，但**传输层默认回到 4096**：4KB 是手表已知可用的块，
   8KB 从未真正发出过（就是这次被拦下的），等真机验证通过再打开。 */
const BLOCK = 4096;
const BLOCK_FALLBACK = 4096;
const VERIFY_ATTEMPTS = 8;
const VERIFY_INTERVAL = 500;
/* FX-2237x：装表盘偶发「停在一个百分比」的应急机制。
   C-LINK 的做法是单块失败就整单失败；站长要求必须装进去，所以这里：
     · 单块 ACK 超时/被拒 ⇒ 同块最多重发 3 次（先短等，别一卡就 20 秒）；
     · 还是不行 ⇒ 断开重连、重新授权，从第 0 块整单重来（最多 3 趟）；
     · 重连后先看槽位：如果表盘其实已经写进去了，直接算成功。 */
const BLOCK_ATTEMPTS = 3;
/* 2026-12-15（站长）：「Link 一次性就装成功，我们核对两次后还要 12 次核对。」——
   Link（网页 ble-transport）只传一趟、核对 8 次；这里以前失败后还会整单重连重传 3 趟，
   看起来就是「反复核对、最后仍失败」。现在与 Link 同口径：只传一趟。 */
const TRANSFER_PASSES = 1;
const READY_TIMEOUT = 10000;
const BLOCK_DONE_TIMEOUT = 15000;
const RETRY_DELAY = 400;
/** 这些错误重连后整单重来有意义；槽位满/包本身不合法/认证被拒就不重试。 */
const RETRYABLE_TRANSFER_CODES = new Set([
  'BLE_ACK_TIMEOUT',
  'BLE_ACK_BAD',
  'BLE_BLOCK_REJECTED',
  'BLE_BLOCK_RETRY_EXHAUSTED',
  'BLE_WRITE_FAILED',
  'BLE_NOT_CONNECTED',
  'BLE_SLOTS_FAILED',
  'BLE_NOT_CONFIRMED',
]);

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
  private notifySub: Subscription | null = null;
  private extraSubs: Subscription[] = [];
  private goneSub: Subscription | null = null;
  private queue: Uint8Array[] = [];
  private waiters: {accept?: (v: Uint8Array) => boolean; resolve: (v: Uint8Array | null) => void; timer: ReturnType<typeof setTimeout>}[] = [];
  /** FX-2237w：SystemBind 只在真正需要时做一次；连接本身不写任何设置。 */
  private authHandler: (() => Promise<void>) | null = null;
  private authenticated = false;
  /** FX-2237x：装表盘卡死时用来断开重连（不把上次的设备 id 丢掉）。 */
  private lastConnectId: string | null = null;
  info: WatchInfo | null = null;
  scanning = false;

  constructor(manager?: BleManager) {
    this.manager = manager ?? null;
  }

  /** 由会话层注入「用当前账号做 SystemBind」；连接时不执行。 */
  setAuthHandler(handler: (() => Promise<void>) | null): void {
    this.authHandler = handler;
    this.authenticated = false;
  }

  /** 真正要用到授权能力（读槽位 / 装表盘）前才做，且每个连接最多一次。 */
  async ensureAuthenticated(): Promise<void> {
    if (this.authenticated || !this.authHandler) return;
    await this.authHandler();
    this.authenticated = true;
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
  private lastScanAt = 0;

  /** 只扫 COROS：网页端 `requestDevice({namePrefix:"COROS"})` 的等价物。 */
  /**
   * 扫描：网页端 requestDevice 用的是
   *   filters: [{ services: [SERVICE_CONTROL, SERVICE_BULK] }]
   * 所以手表**必须**按服务 UUID 认，不能只看名字 —— Android 上很多 BLE 外设
   * 的 localName 在扫描阶段是 null，只看名字会一台都扫不到。
   *
   * 重扫的坑：Android 同一时刻只允许一个 scan；在旧 scan 还没停干净时再 start
   * 会在原生层抛错（release 包直接闪退）。这里先 stop → 等 250ms → 再 start，
   * 并用 token 丢弃旧回调。
   */
  scan(onDevice: (d: ScannedDevice) => void, onError: (message: string) => void): void {
    const token = ++this.scanToken;
    this.scanStarted = false;
    this.scanning = true;

    /* 不管上一次 scan 是成功还是报错，都先让原生层 dispose 旧订阅。
       只在“开始过”时才 stop 会漏掉“报错但订阅还在”的情况，反复重扫会泄漏原生订阅。 */
    try {
      void this.mgr().stopDeviceScan().catch(() => {});
    } catch {
      /* 原生层已经停了 */
    }

    const start = async () => {
      // Android 扫描有频率限制（30 秒内最多 5 次）；重扫太密会直接 SCAN_FAILED。
      const wait = Math.max(650, 1600 - (Date.now() - this.lastScanAt));
      await sleep(wait);
      if (token !== this.scanToken || !this.scanning) return;
      this.lastScanAt = Date.now();
      try {
        /* iOS 26：null 会穿过 Fabric interop 变成 nil 参数（ble-plx #1278 的崩溃路径），
           空数组 = 扫全部，语义完全一致。 */
        const starting = this.mgr().startDeviceScan([], {allowDuplicates: false, scanMode: ScanMode.LowLatency}, (error, device) => {
          if (token !== this.scanToken) return;
          if (error) {
            this.scanning = false;
            this.scanStarted = false;
            onError(friendlyScanError(error.message));
            return;
          }
          if (!device) return;
          const name = (device.localName || device.name || '').trim();
          /* 不再只放行 COROS：先按名字/服务 UUID 认，但所有有名字的设备都交给 UI，
             UI 把 COROS 排最前并打标 —— 否则一旦广播里没有服务 UUID，
             用户会看到「一台设备都扫不出来」，连下一步都进不去。 */
          try {
            onDevice({
              id: device.id,
              name: name || '未命名设备',
              rssi: device.rssi ?? null,
              coros: isCorosDevice(name, device.serviceUUIDs),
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
          onError(friendlyScanError(e instanceof Error ? e.message : String(e)));
        });
      } catch (e) {
        this.scanning = false;
        this.scanStarted = false;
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
    this.scanToken += 1;
    this.scanning = false;
    this.scanStarted = false;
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

  async connect(id: string): Promise<WatchInfo> {
    this.stopScan();
    this.lastConnectId = id;
    const device = await this.mgr().connectToDevice(id, {timeout: 15000});
    /* 顺序与原生 App 一致：先发现服务，再要 MTU（反过来的话部分机型会把 MTU 协商吞掉）。 */
    await device.discoverAllServicesAndCharacteristics();
    /* FX-2210：尽量要更大的 MTU（失败就维持默认，不影响连接）。 */
    await device.requestMTU(517).catch(() => {});
    this.device = device;
    this.authenticated = false;
    /* FX-2210：装表盘时提高 Android 连接优先级（更短的连接间隔 ⇒ 传得更快）；失败忽略。 */
    if (Platform.OS === 'android') {
      await device.requestConnectionPriority(ConnectionPriority.High).catch(() => null);
    }

    this.notifySub?.remove();
    this.notifySub = device.monitorCharacteristicForService(
      SERVICE_CONTROL,
      CHAR_CONTROL_NOTIFY,
      (error, characteristic) => {
        if (error || !characteristic?.value) return;
        const frame = decodeBase64(characteristic.value);
        this.queue.push(frame);
        this.flush();
      },
    );
    this.goneSub?.remove();
    this.goneSub = device.onDisconnected(() => {
      this.device = null;
      this.info = null;
      this.queue = [];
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
    return this.info;
  }

  async disconnect(): Promise<void> {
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
    this.info = null;
    const device = this.device;
    this.device = null;
    if (device) await this.mgr().cancelDeviceConnection(device.id).catch(() => {});
  }

  async readBattery(): Promise<number | null> {
    if (!this.device) return null;
    for (const service of [SERVICE_BATTERY, SERVICE_CONTROL]) {
      try {
        const c = await this.device.readCharacteristicForService(service, CHAR_BATTERY);
        if (!c.value) continue;
        const bytes = decodeBase64(c.value);
        if (bytes.length) return bytes[0] & 0xff;
      } catch {
        /* 这个服务上没有电量特征：试下一个 */
      }
    }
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

  private take(timeoutMs: number, accept?: (v: Uint8Array) => boolean): Promise<Uint8Array | null> {
    for (let i = 0; i < this.queue.length; i++) {
      const v = this.queue[i];
      if (accept && !accept(v)) continue;
      this.queue.splice(i, 1);
      return Promise.resolve(v);
    }
    return new Promise(resolve => {
      const waiter = {
        accept,
        resolve,
        timer: setTimeout(() => {
          const k = this.waiters.indexOf(waiter);
          if (k >= 0) this.waiters.splice(k, 1);
          resolve(null);
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  private async write(char: string, service: string, data: Uint8Array): Promise<void> {
    if (!this.device) throw new BleTransportError('BLE_NOT_CONNECTED', '手表已断开。');
    let last: unknown = null;
    for (let i = 0; i < 20; i++) {
      try {
        await this.device.writeCharacteristicWithoutResponseForService(service, char, encodeBase64(data));
        return;
      } catch (e) {
        last = e;
        await sleep(5);
      }
    }
    throw new BleTransportError('BLE_WRITE_FAILED', `往${service === SERVICE_CONTROL ? '控制' : '数据'}通道写入失败：${last instanceof Error ? last.message : String(last)}`);
  }

  /* ---------------- 控制通道 ---------------- */
  async controlExchange(payload: Uint8Array, opcode: number, maximum = 20, timeoutMs = 15000): Promise<Uint8Array | null> {
    if (!this.device) throw new BleTransportError('BLE_NOT_CONNECTED', '手表已断开。');
    const frames = frameMessage(opcode, payload, maximum);
    this.queue = [];
    for (const frame of frames) {
      await this.write(CHAR_CONTROL_WRITE, SERVICE_CONTROL, frame);
      await sleep(30);
    }
    const decoder = new MessageDecoder(opcode, timeoutMs);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const frame = await this.take(Math.max(1, deadline - Date.now()));
      if (!frame) break;
      const done = decoder.push(frame);
      if (done === false) return null;
      if (done) return done;
    }
    return null;
  }

  /** SystemBind（0xA5）：challenge → 外部签名 → 响应校验。 */
  async authenticate(sign: (base: Uint8Array, challenge: Uint8Array) => Promise<Uint8Array>, profile: Uint8Array): Promise<void> {
    const first = initialPayload(profile);
    const challenge = await this.controlExchange(first, OPCODE_AUTH, 20, 15000);
    if (!challenge) throw new BleTransportError('BLE_AUTH_NO_CHALLENGE', '手表没有返回认证挑战值。');
    const signed = await sign(first, challenge);
    const resp = await this.controlExchange(signed, OPCODE_AUTH, 237, 15000);
    if (!resp || (resp[0] & 7) !== 1) {
      throw new BleTransportError('BLE_AUTH_FAILED', '手表没有通过账号认证（请确认登录的是手表绑定的那个 COROS 账号）。');
    }
  }

  async readSlots(): Promise<number[]> {
    /* 2026-12-15（站长）：读槽位前先做 SystemBind 认证（0xA5）。以前 DeviceScreen 直接调 readSlots，
       手表没认证就不回 0x96，界面却提示「还没绑定高驰」—— 其实账号早就登录了。
       认证流程会先尝试用本机固化凭据恢复登录；真的没登录才抛 BLE_AUTH_REQUIRED 让 UI 弹登录框。 */
    try {
      await this.ensureAuthenticated();
    } catch (e) {
      if (e instanceof BleTransportError) throw e;
      const msg = e instanceof Error ? e.message : String(e);
      throw new BleTransportError(
        /COROS_LOGIN|还没有登录|未登录|PROFILE/i.test(msg) ? 'BLE_AUTH_REQUIRED' : 'BLE_AUTH_FAILED',
        /COROS_LOGIN|还没有登录|未登录|PROFILE/i.test(msg)
          ? '读取手表槽位需要先登录高驰账号（登录一次后会永久保存在本机）。'
          : `手表认证失败：${msg}`,
      );
    }
    /* FX-2193：10 秒没回应就明确报错。 */
    const res = await this.controlExchange(new Uint8Array([0]), OPCODE_WATCHFACE_INVENTORY, 20, 10000);
    if (!res) throw new BleTransportError('BLE_SLOTS_FAILED', '手表没有回应槽位查询：请确认手表在表盘页、蓝牙已连接后重试。');
    try {
      return normalizeSlots(decodeInventory(res));
    } catch {
      return normalizeSlots(decodeInventory(res.subarray(1)));
    }
  }

  private async waitAck(timeoutMs: number): Promise<Uint8Array | null> {
    return this.take(timeoutMs, v => (v[0] & 0xff) === 0x78);
  }

  /** 单块一次发送（失败由 `sendBlock` 决定是否重发）。 */
  private async sendBlockOnce(header: Uint8Array, block: Uint8Array, fileIndex = FILE_INDEX, frameDelayMs = 0): Promise<void> {
    this.queue = [];
    await this.write(CHAR_CONTROL_WRITE, SERVICE_CONTROL, header);
    const ready = await this.waitAck(READY_TIMEOUT);
    if (!ready) throw new BleTransportError('BLE_ACK_TIMEOUT', '手表没有应答（等待 ready）。');
    if (ackProblem(ready)) throw new BleTransportError('BLE_ACK_BAD', `ready ACK 不合法：${ackProblem(ready)}`);
    if (blocksDone(ready, fileIndex)) return;
    if (ready.length !== 9) throw new BleTransportError('BLE_ACK_BAD', 'ready 阶段要求 9 字节 ACK。');
    const v2 = ready[2] & 0xff;
    const v4 = ready[4] & 0xff;
    const v6 = ready[6] & 0xff;
    if (!(v2 === 0 || v2 === 1) || v6 !== 1 || v4 < 20) {
      throw new BleTransportError('BLE_ACK_BAD', `ready ACK 参数不合法（v2=${v2},v4=${v4},v6=${v6}）`);
    }

    /* FX-2210：以前不管手表说多少都砍到 240 → 每块 18 帧。现在用满手表自己给的 v4（上限 512）。 */
    let payloadSize = Math.max(17, Math.min(512, v4) - 3);
    for (let attempt = 0; ; attempt++) {
      const frameCount = Math.ceil(block.length / payloadSize);
      if (frameCount > 256) throw new BleTransportError('BLE_TOO_MANY_FRAMES', '块太大，帧数超过 256。');
      try {
        for (let seq = 0; seq < frameCount; seq++) {
          const from = seq * payloadSize;
          const to = Math.min(from + payloadSize, block.length);
          const frame = new Uint8Array(3 + (to - from));
          frame[0] = 0x78;
          frame[1] = seq & 0xff;
          frame[2] = fileIndex;
          frame.set(block.subarray(from, to), 3);
          await this.write(CHAR_BULK_WRITE, SERVICE_BULK, frame);
          /* FX-2237x：官方 watchface 工具每帧 sleep(3ms)；我们之前为提速去掉了，
             部分固件因此偶发丢帧 ⇒ 整块 ACK 永远不来（就是“卡在一个百分比”）。
             首轮仍然 0ms，重发时才补 3ms，兼顾速度与稳定。 */
          if (frameDelayMs > 0) await sleep(frameDelayMs);
        }
        break;
      } catch (e) {
        if (attempt >= 3) {
          throw new BleTransportError('BLE_WRITE_FAILED', `数据写入手表失败：${e instanceof Error ? e.message : String(e)}`);
        }
        payloadSize = Math.max(17, Math.floor(payloadSize / 2));
        await sleep(50);
      }
    }

    const done = await this.waitAck(BLOCK_DONE_TIMEOUT);
    if (!done) throw new BleTransportError('BLE_ACK_TIMEOUT', '手表没有确认这一块。');
    const problem = ackProblem(done);
    if (problem) throw new BleTransportError('BLE_ACK_BAD', `complete ACK 不合法：${problem}`);
    if (!blocksDone(done, fileIndex)) throw new BleTransportError('BLE_BLOCK_REJECTED', '手表拒绝了这一块数据。');
  }

  /**
   * 单块带重发的发送入口。站长 2026-12-13：「卡在一个百分比就失败、必须点重新安装」——
   * 现在遇到 ACK 超时/被拒，**同块**先自动重发，最多 `BLOCK_ATTEMPTS` 次。
   */
  private async sendBlock(
    header: Uint8Array,
    block: Uint8Array,
    fileIndex = FILE_INDEX,
    onRetry?: (attempt: number, reason: string) => void,
    baseDelayMs = 0,
  ): Promise<void> {
    let last: unknown = null;
    for (let attempt = 1; attempt <= BLOCK_ATTEMPTS; attempt++) {
      try {
        /* 首轮默认全速；重发 / 整单重来时每帧补 3ms（与官方工具一致），减少丢帧。 */
        const delay = attempt === 1 ? baseDelayMs : 3;
        await this.sendBlockOnce(header, block, fileIndex, delay);
        return;
      } catch (e) {
        last = e;
        const code = e instanceof BleTransportError ? e.code : '';
        /* 帧数超过 256 是包本身的问题，重发也没用。 */
        if (code === 'BLE_TOO_MANY_FRAMES') throw e;
        if (attempt < BLOCK_ATTEMPTS) {
          onRetry?.(attempt, e instanceof Error ? e.message : String(e));
          await sleep(RETRY_DELAY);
        }
      }
    }
    throw last instanceof Error
      ? last
      : new BleTransportError('BLE_BLOCK_RETRY_EXHAUSTED', '这一块反复重试仍然没有成功。');
  }

  /** 装表盘卡死时的应急：断开、等一拍、连回同一台手表（授权由下一次 ensureAuthenticated 重做）。 */
  private async recoverConnection(): Promise<void> {
    const id = this.lastConnectId;
    if (!id) throw new BleTransportError('BLE_NOT_CONNECTED', '手表已断开，且没有可重连的设备。');
    try {
      await this.disconnect();
    } catch {
      /* 已经断了 */
    }
    await sleep(600);
    await this.connect(id);
  }

  /** 完整安装：encode → 槽位 → 4096 分块 → 8 次核对。 */
  async syncWatchface(
    binData: Uint8Array,
    cbs: {onPhase?: (s: string) => void; onProgress?: (sent: number, total: number) => void; replaceSlot?: number | null} = {},
  ): Promise<{slot: number; faceId: number; magic: string}> {
    const onPhase = cbs.onPhase ?? (() => {});
    const onProgress = cbs.onProgress ?? (() => {});
    if (!this.device) throw new BleTransportError('BLE_NOT_CONNECTED', '手表已断开。');

    /* FX-2237w：只有真要装表盘时才做 SystemBind（它会把手表时间/时区/单位一起带过去）。
       连接后什么都不写，避免「只是连一下，表盘设置就被改了」。 */
    onPhase('正在确认手表授权…');
    if (!this.authHandler) {
      throw new BleTransportError('BLE_AUTH_REQUIRED', '装表盘需要先登录高驰账号（手表绑定认证）。');
    }
    await this.ensureAuthenticated();

    onPhase('正在校验表盘文件…');
    const encoded = encodeWatchfaceFile(binData);
    const file = encoded.file;

    onPhase('正在读取手表槽位…');
    const slots = await this.readSlots();
    let slot = -1;
    if (Number.isInteger(cbs.replaceSlot) && (cbs.replaceSlot ?? -1) >= 0) slot = cbs.replaceSlot as number;
    else slot = findEmptySlot(slots);
    if (slot < 0 || slot >= slots.length) throw new BleTransportError('BLE_NO_SLOT', '手表上已经没有空槽位了。');

    /* FX-2237x：整单最多重来 3 趟（等价于用户点「重新安装」），每趟之间断开重连一次。
       上一趟可能其实已经写进去了：重连后先查槽位，命中就直接算成功。 */
    let lastError: unknown = null;
    for (let pass = 1; pass <= TRANSFER_PASSES; pass++) {
      try {
        await this.transferPass(file, slot, encoded, onPhase, onProgress, pass > 1);
        return {slot, faceId: encoded.faceId, magic: encoded.magic};
      } catch (error) {
        lastError = error;
        const code = error instanceof BleTransportError ? error.code : '';
        if (!RETRYABLE_TRANSFER_CODES.has(code) || pass >= TRANSFER_PASSES) break;
        onPhase(`传输卡住了，正在重连并整单重试（${pass}/${TRANSFER_PASSES - 1}）…`);
        try {
          await this.recoverConnection();
          await this.ensureAuthenticated();
          const now = await this.readSlots().catch(() => [] as number[]);
          if (Number.isInteger(slot) && (now[slot] >>> 0) === (encoded.faceId >>> 0)) {
            onProgress(file.length, file.length);
            return {slot, faceId: encoded.faceId, magic: encoded.magic};
          }
        } catch {
          /* 重连失败：让下一趟再试一次；下一趟开始前还会 ensureAuthenticated */
        }
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new BleTransportError('BLE_NOT_CONFIRMED', '表盘没有装成功。');
  }

  /** 一趟完整传输：逐块发送 + 装完核对。失败由 `syncWatchface` 决定是否重连整单重来。 */
  private async transferPass(
    file: Uint8Array,
    slot: number,
    encoded: {faceId: number; magic: string},
    onPhase: (s: string) => void,
    onProgress: (sent: number, total: number) => void,
    safeMode = false,
  ): Promise<void> {
    const totalBlocks = Math.ceil(file.length / BLOCK);
    onPhase('正在传输表盘数据…');
    let offset = 0;
    let blockSize = BLOCK;
    while (offset < file.length) {
      const to = Math.min(offset + blockSize, file.length);
      const block = file.subarray(offset, to);
      const blockNo = Math.floor(offset / BLOCK) + 1;
      try {
        await this.sendBlock(
          encodeBlockHeader(block, offset, file.length, slot),
          block,
          FILE_INDEX,
          (attempt, reason) => {
            onPhase(`第 ${blockNo}/${totalBlocks} 块没收到确认，正在重发（${attempt}/${BLOCK_ATTEMPTS}）：${reason}`);
          },
          safeMode ? 3 : 0,
        );
      } catch (e) {
        const code = e instanceof BleTransportError ? e.code : '';
        /* 手表不认 8KB 块（少数固件）⇒ 退回 4KB 重发这一块，其余都按 4KB。 */
        if (blockSize !== BLOCK_FALLBACK && (code === 'BLE_BLOCK_REJECTED' || code === 'BLE_ACK_BAD')) {
          blockSize = BLOCK_FALLBACK;
          continue;
        }
        throw e;
      }
      offset = to;
      onProgress(offset, file.length);
    }

    onPhase('正在验证安装结果…');
    for (let i = 0; i < VERIFY_ATTEMPTS; i++) {
      await sleep(i === 0 ? 250 : VERIFY_INTERVAL);
      const now = await this.readSlots();
      if ((now[slot] >>> 0) === (encoded.faceId >>> 0)) {
        return;
      }
    }
    throw new BleTransportError('BLE_NOT_CONFIRMED', `手表没有确认这个表盘装好了（${VERIFY_ATTEMPTS} 次核对都没对上）。`);
  }
}

export function normalizeSlots(ids: number[]): number[] {
  const list = ids.map(id => Number(id) >>> 0);
  if (list.length === 5) return [...list, 0xffffffff, 0xffffffff, 0xffffffff, 0xffffffff, 0xffffffff];
  return list;
}

function ackProblem(ack: Uint8Array): string {
  if (!ack || (ack.length !== 9 && ack.length !== 6)) return 'ACK 长度不是 9 或 6 字节';
  if ((ack[0] & 0xff) !== 0x78 || (ack[1] & 0xff) !== 0x00) return 'ACK 头部不对';
  if (sum8(ack, 2, ack.length - 1) !== (ack[ack.length - 1] & 0xff)) return 'ACK 校验和不通过';
  return '';
}

/** COROS 协议里所有“秒”都以 2014-01-01 为基准（C-LINK 的解析端会 +1388534400）。 */
export const COROS_EPOCH_BASE = 1388534400;

/**
 * bindProfile 之后补「当前时间 - 2014 基准」的秒数。
 *
 * FX-2237w：以前写的是**完整 Unix 秒**。官方 watchface 工具里也是完整 Unix，但 C-LINK
 * （站长实测从不改手表设置的那一套）发的是 `unix - 1388534400`，而且 C-LINK 的解析端
 * 明确 `+1388534400`。手表把这 4 字节当成「时间同步」：发完整 Unix ⇒ 时间/日期被写成
 * 很久以后，同时触发固件「同步后把 24 小时制改回 12 小时」的老问题。
 * 现在与 C-LINK 逐字节同口径（时间仍然是它解析端认可的那个基准）。
 */
export function initialPayload(profile: Uint8Array): Uint8Array {
  const p = new Uint8Array(profile);
  const t = (Math.floor(Date.now() / 1000) - COROS_EPOCH_BASE) >>> 0;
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

