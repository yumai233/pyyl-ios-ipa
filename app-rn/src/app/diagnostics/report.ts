/**
 * 采集本机全部诊断信息并排成一份 TXT。
 * 所有读取都独立 try/catch：任何一项失败只记错误说明，绝不影响报告生成或其他功能。
 */
import {AppState, Dimensions, I18nManager, Linking, NativeModules, PixelRatio, Platform} from 'react-native';
import {getAppVersion} from '../appVersion';
import {getCrashRoute, readCrashLog, type CrashEntry} from '../crashLog';
import {readCrumbs} from '../breadcrumb';
import {formatBeijingTime} from '../beijingTime';
import {getRecorderState} from '../recorder/recorder';
import {bleSession} from '../../ble/session';
import {watchConnection} from '../../ble/connection';
import {auth} from '../../ble/auth';
import {getBlePermissionDiagnostics} from '../../ble/permissions';
import {listBondedDevices} from '../../ble/bonded';
import {readExitInfo, readJavaCrashFile} from '../../data/local/exitInfo';
import {listDrafts} from '../../data/local/drafts';
import {getDiagSnapshot} from './context';
import {formatDiagnosticsReport, type DiagnosticsBundle} from './format';
import {isAndroid} from '../../design/platform';
import {getEngineHostDiagnostics} from '../../engine/host/client';
import {getRuntimeLogs} from './runtimeLog';

function errText(error: unknown): string {
  return String((error as {message?: unknown})?.message || error || '未知错误');
}

async function readNativeDeviceInfo(): Promise<unknown> {
  try {
    const bridge = (NativeModules as unknown as {PyylMediaExport?: {deviceInfo?: () => Promise<unknown>}}).PyylMediaExport;
    if (!bridge || typeof bridge.deviceInfo !== 'function') {
      return {available: false, note: '当前原生包没有提供设备信息采集方法（需更新 App）'};
    }
    const raw = await bridge.deviceInfo();
    if (typeof raw === 'string') {
      try {
        return JSON.parse(raw);
      } catch {
        return {raw: raw.slice(0, 4000)};
      }
    }
    return raw ?? {available: false, note: '原生设备信息为空'};
  } catch (error) {
    return {available: false, error: errText(error)};
  }
}

async function readCorosAppStatus(nativeDevice: unknown): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {};
  const native = nativeDevice && typeof nativeDevice === 'object' ? (nativeDevice as Record<string, unknown>) : {};
  if (native.apps && typeof native.apps === 'object') {
    Object.assign(result, native.apps as Record<string, unknown>);
  }
  if (!isAndroid) {
    /* iOS 不允许读取安装列表；只能测试 URL scheme 是否可唤起，不能当作「已安装」的铁证。 */
    try {
      const corosScheme = await Linking.canOpenURL('coros://').catch(() => false);
      result.iosCorosSchemeOpenable = corosScheme;
      result.corosInstalled = 'unknown';
      result.note = 'iOS 系统不提供已安装 App 列表；corosSchemeOpenable 仅表示系统能打开 coros://（不一定等于已安装高驰 App）。';
    } catch (error) {
      result.iosSchemeError = errText(error);
    }
  }
  return result;
}

function fallbackDeviceInfo(): Record<string, unknown> {
  const c = (Platform.constants as unknown as Record<string, unknown>) || {};
  let screenWin: unknown = null;
  let screenFull: unknown = null;
  try {
    const win = Dimensions.get('window');
    const scr = Dimensions.get('screen');
    screenWin = {width: win.width, height: win.height, scale: win.scale, fontScale: win.fontScale};
    screenFull = {width: scr.width, height: scr.height, scale: scr.scale, fontScale: scr.fontScale};
  } catch {
    /* 忽略 */
  }
  const hermes = typeof (globalThis as unknown as {HermesInternal?: unknown}).HermesInternal !== 'undefined';
  return {
    platform: isAndroid ? 'android' : 'ios',
    osVersion: String(Platform.Version ?? ''),
    brand: String(c.Brand ?? ''),
    manufacturer: String(c.Manufacturer ?? ''),
    model: String(c.Model ?? ''),
    deviceName: String(c.deviceName ?? ''),
    systemName: String(c.systemName ?? ''),
    systemVersion: String(c.systemVersion ?? ''),
    reactNativeVersion: c.reactNativeVersion ?? null,
    hermes,
    pixelRatio: safeNumber(PixelRatio.get()),
    window: screenWin,
    screen: screenFull,
    rtl: Boolean(I18nManager?.isRTL),
    appState: AppState?.currentState || 'unknown',
    now: new Date().toISOString(),
  };
}

function safeNumber(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

async function readBleState(nativeDevice: unknown): Promise<Record<string, unknown>> {
  const connected = bleSession.connected;
  let managerState = 'unknown';
  try {
    managerState = await bleSession.transport.getManagerState();
  } catch (error) {
    managerState = `unknown(${errText(error)})`;
  }
  const readPart = async <T,>(label: string, work: () => Promise<T> | T, fallback: T): Promise<T | {error: string; label: string}> => {
    try {
      return await work();
    } catch (error) {
      return {label, error: errText(error)};
    }
  };
  const permissions = await readPart('blePermissions', () => getBlePermissionDiagnostics(), {});
  const bondedDevices = await readPart('bondedDevices', async () => {
    const rows = await listBondedDevices();
    return rows.map(d => ({id: d.id, name: d.name || '', bonded: true, connected: Boolean(d.connected)}));
  }, []);
  let connection: unknown = null;
  try {
    connection = watchConnection.getDiagnostics();
  } catch (error) {
    connection = {error: errText(error)};
  }
  let transport: unknown = null;
  try {
    transport = bleSession.transport.getDiagnostics();
  } catch (error) {
    transport = {error: errText(error)};
  }
  let sessionDiag: unknown = null;
  try {
    sessionDiag = bleSession.getDiagnostics();
  } catch (error) {
    sessionDiag = {error: errText(error)};
  }
  let corosAuth: unknown = null;
  try {
    corosAuth = auth.getDiagnostics();
  } catch (error) {
    corosAuth = {error: errText(error)};
  }
  const native = nativeDevice && typeof nativeDevice === 'object' ? nativeDevice as Record<string, unknown> : {};
  let bleLogCount = -1;
  try {
    bleLogCount = getRuntimeLogs('ble').length;
  } catch {
    bleLogCount = -1;
  }
  return {
    managerState,
    transportConnected: Boolean(bleSession.transport.isConnected),
    busy: Boolean(bleSession.transport.busy),
    scanning: Boolean(bleSession.transport.scanning),
    /* FX-2813：完整蓝牙现场 —— 系统权限、已配对/GATT 已连设备、原生蓝牙能力、连接/会话/传输/认证状态机；蓝牙全量日志见 runtimeLogs(tag=ble)。 */
    blePermissions: permissions,
    bondedAndGattDevices: bondedDevices,
    bondedAndGattCount: Array.isArray(bondedDevices) ? bondedDevices.length : -1,
    nativeBluetooth: native.bluetooth ?? null,
    nativeLocation: native.location ?? null,
    nativeSettings: native.settings ?? null,
    connection,
    session: sessionDiag,
    transport,
    corosAuth,
    bleLogCount,
    connected: connected
      ? {
          id: connected.id,
          name: connected.name,
          battery: connected.battery,
          connectedAt: connected.connectedAt,
          connectedAtBeijing: formatBeijingTime(connected.connectedAt),
          target: connected.target || null,
          magic: connected.magic || null,
          resolvedBy: connected.resolvedBy || null,
          info: connected.info || null,
        }
      : null,
  };
}

async function readDraftSummary(): Promise<unknown> {
  try {
    const drafts = await listDrafts();
    return (Array.isArray(drafts) ? drafts : []).slice(0, 12).map(item => ({
      id: item.id,
      name: item.name,
      targetId: item.targetId,
      updatedAt: item.updatedAt,
      editorMode: item.editorMode || '',
      wizardStep: item.wizardStep || '',
      origin: item.origin || '',
      elements: item.elements ?? null,
      tooBig: item.tooBig === true,
      fileBackup: item.fileBackup === true,
    }));
  } catch (error) {
    return {error: errText(error)};
  }
}

export async function collectDiagnosticsBundle(trigger = 'diagnostics-screen'): Promise<DiagnosticsBundle> {
  const [nativeDevice, crumbs, crashes, exits, javaCrash, drafts] = await Promise.all([
    readNativeDeviceInfo(),
    readCrumbs().catch(error => [`读取面包屑失败：${errText(error)}`]),
    readCrashLog().catch(() => [] as CrashEntry[]),
    readExitInfo().catch(() => []),
    readJavaCrashFile().catch(() => ''),
    readDraftSummary(),
  ]);
  const snapshot = getDiagSnapshot();
  const ble = await readBleState(nativeDevice);
  const corosApp = await readCorosAppStatus(nativeDevice);
  let recorder: unknown = null;
  try {
    const rs = getRecorderState();
    recorder = {
      enabled: rs.enabled,
      recording: rs.recording,
      startedAt: rs.startedAt || null,
      eventCount: rs.eventCount,
      lastLog: rs.lastLog || null,
    };
  } catch (error) {
    recorder = {error: errText(error)};
  }
  return {
    generatedAt: formatBeijingTime(new Date()),
    trigger,
    appVersion: getAppVersion() || '未知',
    platform: `${isAndroid ? 'android' : 'ios'} ${String(Platform.Version ?? '')}`,
    nativeDevice,
    fallbackDevice: fallbackDeviceInfo(),
    corosApp,
    ble,
    editor: snapshot.editor || '（当前不在编辑器）',
    screen: snapshot.screen || '（无页面/安装上下文）',
    drafts,
    crumbs: Array.isArray(crumbs) ? crumbs : [],
    crashes: (Array.isArray(crashes) ? crashes : []).map(item => ({
      at: item.at,
      kind: item.kind,
      message: item.message,
      stack: item.stack,
      route: item.route,
      context: item.context,
    })),
    exits: (Array.isArray(exits) ? exits : []).map(row => ({
      at: row.at,
      agoSec: row.agoSec,
      reasonText: row.reasonText,
      description: row.description,
      rssKb: row.rssKb,
      trace: row.trace,
    })),
    javaCrash: javaCrash || '',
    recorder,
    runtime: {
      route: getCrashRoute() || '未知',
      appState: AppState?.currentState || 'unknown',
      snapshotCapturedAt: new Date().toISOString(),
    },
    engine: getEngineHostDiagnostics(),
    runtimeLogs: getRuntimeLogs(),
  };
}

export async function buildDiagnosticsText(trigger = 'diagnostics-screen'): Promise<string> {
  try {
    const bundle = await collectDiagnosticsBundle(trigger);
    return formatDiagnosticsReport(bundle);
  } catch (error) {
    return `跑有引力 · 完整诊断日志\n生成失败：${errText(error)}\n触发入口：${trigger}`;
  }
}