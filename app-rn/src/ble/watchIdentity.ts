/**
 * watchIdentity.ts —— 记住的手表身份（对齐 CorosLink `electron/watchIdentity.ts`）。
 *
 * 只用蓝牙 ID 判断「是不是上次那只表」不够：同名的手表、或手表轮换蓝牙地址后，
 * 都可能让旧 ID 失效/撞名。Link 的做法是第一次连接被手表接受后记住：
 *   · deviceId（蓝牙标识，Mac 是 UUID、Android 是 MAC）
 *   · deviceName（广播/设备名）
 *   · serialNumber（Device Information 0x2A25 读到的序列号）
 *   · modelNumber（机型号，便于排查）
 * 下次连接：
 *   · ID 相同：直接连；
 *   · 同名但 ID 不同：连接后读序列号，必须和记住的序列号一致（地址轮换）才接受并更新 ID；
 *   · 其它不同设备 / 序列号对不上：拒绝签名与发数据，等用户明确点「仍然连接」。
 *
 * 这里只做纯函数校验，供 knownDevices / connection / 测试共用。
 */

export type RememberedIdentity = {
  id: string;
  name?: string;
  serialNumber?: string;
  modelNumber?: string;
};

/** 蓝牙 ID 归一化：去空白并转大写（Android MAC 大写；iOS UUID 同样大写，仅用于比较）。 */
export function normalizeIdentity(value: unknown): string {
  const text = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return text.length > 0 && text.length <= 128 ? text : '';
}

export function sameIdentity(a: unknown, b: unknown): boolean {
  const left = normalizeIdentity(a);
  return Boolean(left) && left === normalizeIdentity(b);
}

/** 序列号归一化：与 Link 同口径，太短（<4）或全是同一个字符的占位值不算有效序列号。 */
export function normalizeSerial(value: unknown): string {
  if (typeof value !== 'string') return '';
  const text = value.trim().toUpperCase();
  if (text.length < 4 || text.length > 128) return '';
  if (/^(.)\1*$/.test(text)) return '';
  return text;
}

export function sameSerial(a: unknown, b: unknown): boolean {
  const left = normalizeSerial(a);
  return Boolean(left) && left === normalizeSerial(b);
}

export function normalizeModelNumber(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, 80) : '';
}

export type IdentityDecision =
  | {action: 'connect'; expectedId: string; remember: true}
  | {action: 'connect-rotated'; expectedId: string; expectedSerial: string; remember: true}
  | {action: 'connect-new'; remember: true}
  | {action: 'connect-confirmed'; remember: true}
  | {action: 'refuse'; rememberedId: string; rememberedName: string; reason: 'different-device' | 'unverified-same-name'};

/**
 * 连接前决定该怎么对待这只表（与 Link `identityToExpect` 同口径）：
 *   · 没有记住任何表 → 首次连接，连上后记住；
 *   · 用户明确 confirmIdentity（「仍然连接」）→ 放行，连上后把记住身份更新为这只；
 *   · 点的是同 ID 的记住手表（remembered[0]）→ 直接连；
 *   · 同名 + 有记住序列号 → 允许尝试（蓝牙地址可能轮换），连上后必须校验序列号；
 *   · 其它不同设备 / 同名但没有序列号可校验 → 拒绝，等用户确认。
 */
export function decideIdentity(
  remembered: RememberedIdentity[],
  candidate: {id?: string; name?: string},
  confirmIdentity = false,
): IdentityDecision {
  const candidateId = normalizeIdentity(candidate.id);
  const candidateName = String(candidate.name || '').trim();
  const pinned = remembered[0] ?? null;
  if (!pinned) return {action: 'connect-new', remember: true};
  if (confirmIdentity) return {action: 'connect-confirmed', remember: true};
  if (candidateId && sameIdentity(pinned.id, candidateId)) {
    return {action: 'connect', expectedId: normalizeIdentity(pinned.id), remember: true};
  }
  /* Link 只记住一只「上次连接的手表」（pinned = remembered[0]）：
     历史里更早的其它表也算「不同设备」，要用户明确确认「仍然连接」后才会替换记住对象。 */
  const sameNamed = candidateName
    ? remembered.find(item => item.name && item.name.trim() === candidateName) ?? null
    : null;
  const expectedSerial = normalizeSerial(sameNamed?.serialNumber);
  if (sameNamed && expectedSerial) {
    return {
      action: 'connect-rotated',
      expectedId: normalizeIdentity(sameNamed.id),
      expectedSerial,
      remember: true,
    };
  }
  return {
    action: 'refuse',
    rememberedId: normalizeIdentity(pinned.id),
    rememberedName: pinned.name || '',
    reason: sameNamed ? 'unverified-same-name' : 'different-device',
  };
}

/** 地址轮换候选在连上后校验：序列号必须与记住的一致（读不到 = 不通过）。 */
export function rotatedSerialMatches(expectedSerial: unknown, connectedSerial: unknown): boolean {
  return sameSerial(expectedSerial, connectedSerial);
}
