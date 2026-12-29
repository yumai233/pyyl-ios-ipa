/**
 * 完整诊断报告的纯文本排版（无 React Native 依赖，便于单测）。
 * 所有内容都来自本机；分享由用户主动触发。
 */
export type DiagnosticsBundle = {
  generatedAt: string;
  trigger?: string;
  appVersion?: string;
  platform?: string;
  nativeDevice?: unknown;
  fallbackDevice?: unknown;
  corosApp?: unknown;
  ble?: unknown;
  editor?: unknown;
  screen?: unknown;
  drafts?: unknown;
  crumbs?: string[];
  crashes?: Array<{
    at?: string;
    kind?: string;
    message?: string;
    stack?: string;
    route?: string;
    context?: unknown;
  }>;
  exits?: Array<{
    at?: number;
    agoSec?: number;
    reasonText?: string;
    description?: string;
    rssKb?: number;
    trace?: string;
  }>;
  javaCrash?: string;
  recorder?: unknown;
  runtime?: unknown;
  engine?: unknown;
  runtimeLogs?: unknown;
};

const KIND_LABEL: Record<string, string> = {
  error: 'JS 异常',
  promise: '未处理的 Promise',
  render: '渲染异常',
  stall: '界面卡死',
  native: '原生退出/崩溃',
};

function safeJson(value: unknown): string {
  if (value === undefined) return '（无）';
  try {
    return JSON.stringify(value, (_key, val) => {
      if (typeof val === 'string' && val.length > 20000) return `${val.slice(0, 20000)}…（已截断，原长 ${val.length}）`;
      return val;
    }, 2);
  } catch {
    try {
      return String(value);
    } catch {
      return '（无法序列化）';
    }
  }
}

function capText(text: unknown, max = 40000): string {
  const s = String(text ?? '');
  if (!s) return '（无）';
  return s.length > max ? `${s.slice(0, max)}\n…（已截断，原长 ${s.length}）` : s;
}

function section(title: string): string {
  return `\n==================== ${title} ====================\n`;
}

export function formatDiagnosticsReport(bundle: DiagnosticsBundle): string {
  const out: string[] = [];
  out.push('跑有引力 · 完整诊断日志');
  out.push('说明：本文件在本机生成，由用户主动分享；包含手机/系统、网络、蓝牙、权限、已安装 App、手表连接、当前编辑器表盘与最近崩溃记录，便于排查问题。');
  out.push(`生成时间（北京时间）：${bundle.generatedAt || '未知'}`);
  out.push(`触发入口：${bundle.trigger || 'diagnostics-screen'}`);
  out.push(`App 版本：${bundle.appVersion || '未知'}`);
  out.push(`平台：${bundle.platform || '未知'}`);

  out.push(section('一、当前状态概览（App / 设备 / 手表 / 已安装 App）'));
  out.push('【基础设备（JS 侧兜底）】');
  out.push(safeJson(bundle.fallbackDevice));
  out.push('\n【是否安装高驰官方 App / 相关 App】');
  out.push(safeJson(bundle.corosApp));
  out.push('\n【当前手表连接 / 蓝牙状态】');
  out.push(safeJson(bundle.ble));

  out.push(section('二、手机完整采集信息（原生：型号/系统/电量/存储/网络/蓝牙/定位/权限/已安装 App）'));
  out.push(safeJson(bundle.nativeDevice));

  out.push(section('三、当前页面 / 编辑器 / 正在制作的表盘'));
  out.push('【编辑器上下文】');
  out.push(safeJson(bundle.editor));
  out.push('\n【当前页面/安装上下文】');
  out.push(safeJson(bundle.screen));
  out.push('\n【近期草稿（最近 12 份）】');
  out.push(safeJson(bundle.drafts));

  out.push(section('四、最近走过的步骤（面包屑）'));
  if (bundle.crumbs && bundle.crumbs.length) out.push(capText(bundle.crumbs.join('\n'), 60000));
  else out.push('（无）');

  out.push(section(`五、系统记录的退出原因（${bundle.exits?.length || 0}）`));
  if (bundle.exits && bundle.exits.length) {
    out.push(
      bundle.exits
        .map((row, i) =>
          [
            `[${i + 1}] ${row.reasonText || 'UNKNOWN'} · at=${row.at ?? '?'} · agoSec=${row.agoSec ?? '?'} · rssKb=${row.rssKb ?? '?'}`,
            row.description ? `说明：${row.description}` : '',
            row.trace ? `---- 系统 trace ----\n${capText(row.trace, 40000)}` : '',
          ]
            .filter(Boolean)
            .join('\n'),
        )
        .join('\n\n'),
    );
  } else out.push('（无；iOS 不提供同类系统退出记录）');

  out.push(section('六、原生崩溃堆栈（Java / Android 崩溃文件）'));
  out.push(bundle.javaCrash ? capText(bundle.javaCrash, 60000) : '（无）');

  out.push(section(`七、JS 异常 / Promise / 渲染异常 / 卡死（${bundle.crashes?.length || 0}）`));
  if (bundle.crashes && bundle.crashes.length) {
    out.push(
      bundle.crashes
        .map((e, i) =>
          [
            `[${i + 1}] ${KIND_LABEL[e.kind || ''] || e.kind || '异常'} · ${e.at || '时间未知'}`,
            e.route ? `页面：${e.route}` : '',
            e.context ? `当时上下文：\n${safeJson(e.context)}` : '',
            `信息：${e.message || '（无消息）'}`,
            e.stack ? `---- 堆栈 ----\n${capText(e.stack, 30000)}` : '',
          ]
            .filter(Boolean)
            .join('\n'),
        )
        .join('\n\n'),
    );
  } else out.push('（无）');

  out.push(section('八、录制模式最近日志 / 其他运行状态'));
  out.push('【录制模式】');
  out.push(safeJson(bundle.recorder));
  out.push('\n【其他运行状态】');
  out.push(safeJson(bundle.runtime));

  const formatRuntimeLogRow = (row: unknown): string => {
    const r = (row || {}) as Record<string, unknown>;
    const data = r.data ? ` ${safeJson(r.data)}` : '';
    return `${String(r.at || '')} [${String(r.tag || '')}] ${String(r.msg || '')}${data}`;
  };
  const allLogs = Array.isArray(bundle.runtimeLogs) ? bundle.runtimeLogs : [];
  const bleLogs = allLogs.filter((row: unknown) => String(((row || {}) as Record<string, unknown>).tag || '') === 'ble');
  out.push(section(`九、蓝牙完整诊断与全链路运行日志（tag=ble，${bleLogs.length} 条，旧→新）`));
  out.push('【蓝牙权限 / 已配对与 GATT 已连设备 / 原生适配器 / 连接 / 会话 / 传输 / 认证状态机】');
  out.push(safeJson(bundle.ble));
  out.push('\n【蓝牙运行日志（完整保留，含扫描、发现、连接、认证、MTU/优先级、特征读写、控制通道码/长度/耗时、槽位、安装分块/ACK/补发/核对、断线）】');
  if (bleLogs.length) out.push(bleLogs.map(formatRuntimeLogRow).join('\n'));
  else out.push('（无蓝牙运行日志；可能尚未触发蓝牙操作，或日志已在重启后清空）');

  out.push(section(`十、引擎舱 / 高驰登录诊断（含全部运行日志，最多 2000 条）`));
  out.push('【引擎舱客户端状态】');
  out.push(safeJson(bundle.engine));
  out.push(`\n【全部运行日志（旧→新，共 ${allLogs.length} 条）】`);
  if (allLogs.length) {
    out.push(allLogs.map(formatRuntimeLogRow).join('\n'));
  } else {
    out.push('（无）');
  }

  out.push('\n—— 报告结束 ——');
  return out.join('\n');
}