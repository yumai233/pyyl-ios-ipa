/**
 * FX-2813：编辑器反馈随包携带的诊断摘要。
 *
 * 服务端 `/api/account/bugs` 对 diagnostics JSON 的硬上限是 200000 字符（超限会被截成前缀，
 * 可能正好把排在尾部的蓝牙日志切掉）。这里在客户端先排好优先级并压到安全线内：
 *   1. 完整保留蓝牙状态机现场（ble 全字段：权限/配对设备/原生适配器/连接/会话/传输/认证/扫描）；
 *   2. 优先保留最新蓝牙运行日志（tag=ble），其次其它运行日志；
 *   3. 仍然超限时才压缩较早的日志和次要大字段，并写明 diagnosticsTrimmed。
 * 设置页「一键分享全部日志」不走这里，始终输出完整 TXT。
 */
import type {DiagnosticsBundle} from './format';

type AnyRecord = Record<string, any>;

export function slimDiagnosticsForFeedback(
  bundle: DiagnosticsBundle,
  editorFeedback: AnyRecord,
  maxChars = 185_000,
): AnyRecord {
  const logs: AnyRecord[] = Array.isArray(bundle.runtimeLogs) ? (bundle.runtimeLogs as AnyRecord[]) : [];
  const bleLogs = logs.filter(r => String(r?.tag || '') === 'ble');
  const otherLogs = logs.filter(r => String(r?.tag || '') !== 'ble');
  const sliceTail = <T,>(v: T[] | undefined, n: number): T[] => {
    if (!Array.isArray(v) || n <= 0) return [];
    return (v as T[]).slice(-n);
  };
  const ble = bundle.ble && typeof bundle.ble === 'object' ? {...(bundle.ble as AnyRecord)} : bundle.ble;
  const editorBase: AnyRecord = {...editorFeedback};

  const build = (otherN: number, bleN: number, compactLarge: boolean): AnyRecord => {
    const keptOther = sliceTail(otherLogs, otherN);
    const keptBle = sliceTail(bleLogs, bleN);
    const merged = [...keptOther, ...keptBle].sort((a, b) => Number(a?.seq || 0) - Number(b?.seq || 0));
    const next: AnyRecord = {
      ...(bundle as unknown as AnyRecord),
      crumbs: sliceTail(bundle.crumbs, compactLarge ? 60 : 120),
      crashes: sliceTail(bundle.crashes, compactLarge ? 12 : 30),
      exits: sliceTail(bundle.exits, compactLarge ? 12 : 30),
      javaCrash: typeof bundle.javaCrash === 'string' ? bundle.javaCrash.slice(0, compactLarge ? 4000 : 12_000) : bundle.javaCrash,
      drafts: Array.isArray(bundle.drafts) ? bundle.drafts.slice(0, compactLarge ? 6 : 20) : bundle.drafts,
      ble,
      editorFeedback: {
        ...editorBase,
        componentSummary: Array.isArray(editorBase.componentSummary)
          ? editorBase.componentSummary.slice(0, compactLarge ? 40 : 120)
          : editorBase.componentSummary,
        render: {
          ...(editorBase.render || {}),
          runtimeLogCountTotal: logs.length,
          runtimeLogCountBle: bleLogs.length,
          runtimeLogCountKept: merged.length,
        },
      },
      runtimeLogs: merged,
      diagnosticsTrimmed: {
        originalLogs: logs.length,
        originalBleLogs: bleLogs.length,
        keptLogs: merged.length,
        keptBleLogs: keptBle.length,
        keptOtherLogs: keptOther.length,
        compactLarge,
      },
    };
    if (compactLarge && ble && typeof ble === 'object') {
      const conn = (ble as AnyRecord).connection;
      if (conn && typeof conn === 'object') {
        const scan = (conn as AnyRecord).lastScan;
        if (scan && typeof scan === 'object') {
          const copy = {...(scan as AnyRecord)};
          if (Array.isArray(copy.discovered)) copy.discovered = copy.discovered.slice(-40);
          if (Array.isArray(copy.systemDevices)) copy.systemDevices = copy.systemDevices.slice(-40);
          (conn as AnyRecord).lastScan = copy;
        }
        if (Array.isArray((conn as AnyRecord).devices)) (conn as AnyRecord).devices = (conn as AnyRecord).devices.slice(0, 80);
        if (Array.isArray((conn as AnyRecord).known)) (conn as AnyRecord).known = (conn as AnyRecord).known.slice(0, 40);
      }
      if (Array.isArray((ble as AnyRecord).bondedAndGattDevices)) {
        (ble as AnyRecord).bondedAndGattDevices = (ble as AnyRecord).bondedAndGattDevices.slice(0, 80);
      }
    }
    return next;
  };
  const sizeOf = (value: AnyRecord): number => {
    try { return JSON.stringify(value).length; } catch { return Number.MAX_SAFE_INTEGER; }
  };

  for (const compactLarge of [false, true]) {
    const otherCandidates = [otherLogs.length, 120, 40, 10, 0];
    for (const otherN of otherCandidates) {
      if (otherN > otherLogs.length) continue;
      const candidate = build(otherN, bleLogs.length, compactLarge);
      if (sizeOf(candidate) <= maxChars) return candidate;
    }
    /* 其它日志已经全丢仍超限 ⇒ 按「保留最新蓝牙日志」的方向二分找能放下的最大条数。 */
    let lo = 0;
    let hi = bleLogs.length;
    let best = build(0, 0, compactLarge);
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      const candidate = build(0, mid, compactLarge);
      if (sizeOf(candidate) <= maxChars) {
        best = candidate;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (sizeOf(best) <= maxChars) return best;
  }
  return build(0, 0, true);
}
