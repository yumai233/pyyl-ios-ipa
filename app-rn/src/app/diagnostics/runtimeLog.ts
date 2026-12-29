/**
 * 登录 / 引擎舱 / 蓝牙连接运行日志（内存环形缓冲，最多 2000 条）。
 * 只给人看的诊断用：不联网、不上传；由用户主动在登录页点 5 下顶部图标 / 设置-诊断分享。
 * 任何写入/读取失败都静默忽略，绝不影响登录或引擎主流程。
 */
export type RuntimeLogEntry = {
  seq: number;
  at: string;
  t: number;
  tag: string;
  msg: string;
  data?: Record<string, unknown>;
};

const MAX_ENTRIES = 2000;
let seq = 0;
let entries: RuntimeLogEntry[] = [];

function safeData(data: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!data) return undefined;
  try {
    const json = JSON.stringify(data, (_k, v) => (typeof v === 'string' && v.length > 4000 ? `${v.slice(0, 4000)}…` : v));
    if (json.length > 12000) return {truncated: json.slice(0, 12000)};
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    try {
      return {raw: String(data).slice(0, 4000)};
    } catch {
      return undefined;
    }
  }
}

/** 记录一条运行日志；data 里绝不放密码、token、私钥。 */
export function logRuntime(tag: string, msg: string, data?: Record<string, unknown>): void {
  try {
    const now = Date.now();
    const entry: RuntimeLogEntry = {
      seq: (seq += 1),
      at: new Date(now).toISOString(),
      t: now,
      tag: String(tag || '').slice(0, 40),
      msg: String(msg == null ? '' : msg).slice(0, 4000),
      ...(data ? {data: safeData(data)} : null),
    };
    entries.push(entry);
    if (entries.length > MAX_ENTRIES) entries = entries.slice(entries.length - MAX_ENTRIES);
  } catch {
    /* 诊断失败不影响主流程 */
  }
}

export function getRuntimeLogs(tag?: string): RuntimeLogEntry[] {
  try {
    const filter = tag ? String(tag) : '';
    const out = filter ? entries.filter(e => e.tag === filter) : entries;
    return out.map(e => ({...e, ...(e.data ? {data: {...e.data}} : null)}));
  } catch {
    return [];
  }
}

export function clearRuntimeLogsForTests(): void {
  entries = [];
  seq = 0;
}

/** 账号脱敏：保留前 3 位 + 后 2 位，中间打星；邮箱保留首字符与域名。 */
export function maskAccount(account: string): string {
  const s = String(account || '').trim();
  if (!s) return '';
  if (s.includes('@')) {
    const [name, domain] = s.split('@');
    return `${name.slice(0, 1)}***@${domain || ''}`;
  }
  if (s.length <= 5) return `${s.slice(0, 1)}***`;
  return `${s.slice(0, 3)}****${s.slice(-2)}`;
}