/**
 * authFlow.ts —— SystemBind（0xA5）编排：challenge → 账号签名 → 响应校验。
 *
 * 2026-12-15（对齐 CorosLink 0.1.76 / C-LINK 的 `corosBleAuth` + `authenticateSystem`）：
 *   · challenge 必须是干净的 17 字节、状态位=5、flags 低 3 位=5；不再猜 18/20 字节切片
 *     （切错 nonce 去签名，手表会拒绝认证，甚至清掉它自己保存的账号密钥）；
 *   · 官方高驰 App `CorosAccountAuth.authenticatedPayload`（反编译 496-515 行）只校验
 *     challenge 17 字节、status=5、flags 低 3 位=5，随后直接签名，从不拿字节 7-8 做签名前拒绝；
 *     CorosLink 的 keyId 比对只保留为日志 / `recordWatchKeyCheck` 诊断记录，绝不改变是否发送签名
 *     （由手表验签并返回真正原因）；
 *   · 认证响应必须是 17 字节且 byte0&7=1；不是就按 Link 的口径把状态/原因/16 进制响应说清。
 */
import {BleTransport, initialPayload} from './transport';
import {auth} from './auth';
import {resolveWatchModel} from './models';
import {OPCODE_AUTH, bytesToHex} from './protocol';
import {logRuntime} from '../app/diagnostics/runtimeLog';

const BIND_STATUS = {success: 1, otherAccount: 2, authFailed: 5} as const;
const BIND_REASON = {challengeExpired: 1, otherAccount: 3, signatureRejected: 4, nonceMismatch: 9, noKey: 11} as const;

const BIND_MESSAGES = {
  keyUpdate: '这只手表需要更新 COROS 账号密钥：请先用高驰 App 连接一次这只表，再回来重新登录并重试。',
  keyMismatch: '手表里保存的账号密钥和当前登录账号不一致。请重新登录这只表绑定的高驰账号；如果仍不行，先用高驰 App 连接一次这只表再回来重试。',
  otherAccount: '这只手表绑定的是另一个高驰账号。请登录那只表绑定的账号，再重新连接装表。',
  timedOut: '认证挑战已超时或已失效。请把手表放在手机旁边，重新连接后再试。',
  keyRejected: '手表拒绝了当前账号密钥并清除了它。请先用高驰 App 连接一次这只手表，再回来重新登录并重试。',
  rejected: '请确认登录的是绑定这只手表的那个 COROS 账号；如果刚换过账号或密钥，先用高驰 App 连接一次这只手表再回来重试。',
};

function keyIdHex(value: number): string {
  return (value & 0xffff).toString(16).toUpperCase().padStart(4, '0');
}

/** 与 CorosLink `describeBindReply` 同口径（不含账号字节与 nonce）。 */
export function describeBindReply(reply: Uint8Array): string {
  if (!reply || reply.length !== 17) {
    const text = reply ? bytesToHex(reply, 16) : '';
    return `收到 ${reply ? reply.length : 0} 字节异常应答${text ? `（${text}）` : ''}，不是 17 字节正常应答`;
  }
  const status = reply[0] & 7;
  const flags = reply[9] & 0xff;
  const reason = reply[10] & 0xff;
  const keyId = (reply[7] & 0xff) | ((reply[8] & 0xff) << 8);
  return `status ${status} (0x${(reply[0] & 0xff).toString(16).padStart(2, '0')}), `
    + `flags 0x${flags.toString(16).padStart(2, '0')}（${flags & 1 ? '有密钥' : '无密钥'}, `
    + `auth ${(flags >> 1) & 1}, ${flags & 4 ? '含 challenge' : '无 challenge'}）, `
    + `key ${keyIdHex(keyId)}, reason ${reason}`;
}

/** 与 CorosLink `bindRefusalMessage` 同口径的中文原因。 */
export function bindRefusalMessage(reply: Uint8Array): string {
  if (!reply || reply.length !== 17) return BIND_MESSAGES.rejected;
  if ((reply[0] & 7) === BIND_STATUS.otherAccount) return BIND_MESSAGES.otherAccount;
  switch (reply[10]) {
    case BIND_REASON.otherAccount: return BIND_MESSAGES.otherAccount;
    case BIND_REASON.challengeExpired:
    case BIND_REASON.nonceMismatch: return BIND_MESSAGES.timedOut;
    case BIND_REASON.signatureRejected: return BIND_MESSAGES.keyRejected;
    case BIND_REASON.noKey: return BIND_MESSAGES.keyUpdate;
    default: return BIND_MESSAGES.rejected;
  }
}

export async function authenticateWatch(
  transport: BleTransport,
  deviceName: string,
  log: (line: string) => void,
  modelNumber = '',
): Promise<void> {
  const started = Date.now();
  logRuntime('ble', 'auth-flow-start', {deviceName, modelNumber});
  const profile = await auth.profile(deviceName);
  const first = initialPayload(profile);
  logRuntime('ble', 'auth-profile-built', {deviceName, payloadBytes: first.length, elapsedMs: Date.now() - started});
  log('SystemBind：发送 0xA5 初始包');
  const challenge = await transport.controlExchange(first, OPCODE_AUTH, 20, 15000);
  logRuntime('ble', 'auth-challenge', {
    deviceName,
    elapsedMs: Date.now() - started,
    bytes: challenge?.length ?? 0,
    reply: challenge ? describeBindReply(challenge) : 'none',
  });
  if (!challenge) throw new Error('手表没有返回认证挑战值（0xA5 超时）');
  log(`challenge：${bytesToHex(challenge, 32)}`);
  if (challenge.length === 17 && (challenge[0] & 7) === BIND_STATUS.otherAccount) {
    throw new Error(`手表拒绝认证：${describeBindReply(challenge)}。${BIND_MESSAGES.otherAccount}`);
  }
  if (challenge.length !== 17 || (challenge[0] & 7) !== BIND_STATUS.authFailed || (challenge[9] & 7) !== 5) {
    throw new Error(`手表拒绝认证：${describeBindReply(challenge)}。${BIND_MESSAGES.keyUpdate}`);
  }

  /* FX-2779（2026-12-27，严格照 CorosLink `CorosBleAccountAuth.authenticatedPayload` 159-164 行）：
     · 只有 pace-4 保证每次都上报 keyId：它的 challenge keyId=0000 表示手表没保存密钥 → 不签；
     · 任何机型只要 challenge keyId 非零且与当前账号密钥校验和不一致 → 不签名直接报密钥不一致；
     · 签名不符会让手表擦掉它自己保存的账号密钥（CorosLink 同文件 149-150 行注释）。
     FX-2710 曾对非 pace-4 放开这条拦截，手表被擦掉密钥后之后每次连接都回
     `flags 0x06（无密钥）/ reason 2`，装表反复失败；这里恢复 Link 的签名前拦截。 */
  const modelId = resolveWatchModel(deviceName, modelNumber)?.target.id || '';
  const reportsWatchKeyId = modelId === 'pace-4';
  const reportedKeyId = (challenge[7] & 0xff) | ((challenge[8] & 0xff) << 8);
  const reportedHex = keyIdHex(reportedKeyId);
  const ownHex = auth.keyIdHex();
  const ownKeyId = ownHex ? parseInt(ownHex, 16) : NaN;
  const candidates = typeof (auth as any).keyIdsHex === 'function' ? (auth as any).keyIdsHex() as string[] : (ownHex ? [ownHex] : []);
  const candidateMatch = reportedKeyId !== 0 && candidates.some(hex => hex && parseInt(hex, 16) === reportedKeyId);
  if (reportedKeyId === 0 && reportsWatchKeyId) {
    log(`challenge keyId 0000（pace-4 报告手表未保存账号密钥，拒绝签名）`);
    logRuntime('ble', 'key-check', {watch: deviceName, model: modelId, reported: reportedHex, own: ownHex || 'unknown', result: 'no-key'});
    void auth.recordWatchKeyCheck('mismatch', deviceName, reportedHex).catch(() => {});
    throw new Error(`手表拒绝认证：${describeBindReply(challenge)}。${BIND_MESSAGES.keyUpdate}`);
  }
  if (reportedKeyId !== 0 && (!Number.isFinite(ownKeyId) || reportedKeyId !== ownKeyId)) {
    if (!candidateMatch) {
      log(`challenge keyId ${reportedHex} 与本地 ${ownHex || '未知'} 不同（拒绝签名，避免手表擦除自己的账号密钥）`);
      logRuntime('ble', 'key-check', {watch: deviceName, model: modelId, reported: reportedHex, own: ownHex || 'unknown', result: 'mismatch'});
      void auth.recordWatchKeyCheck('mismatch', deviceName, reportedHex).catch(() => {});
      throw new Error(`手表拒绝认证：${describeBindReply(challenge)}。${BIND_MESSAGES.keyMismatch}（手表绑定密钥 ${reportedHex}，当前账号密钥 ${ownHex || '未知'}）`);
    }
    /* FX-2803：登录响应里另有和这只手表匹配的密钥（如 deviceList[] 里的表级密钥），
       由引擎 authenticatedPayload 选用同一 keyId 的备用私钥签名，不再误报不一致。 */
    log(`challenge keyId ${reportedHex} 命中登录响应里的备用密钥（主密钥 ${ownHex || '未知'}），改用备用密钥签名`);
    logRuntime('ble', 'key-check', {watch: deviceName, model: modelId, reported: reportedHex, own: ownHex || 'unknown', result: 'alt-key', candidates});
  } else if (reportedKeyId !== 0) log(`challenge keyId ${reportedHex} 与本地 ${ownHex} 一致，继续签名`);
  else log('challenge 未上报 keyId（0000），照常签名由手表验签');
  let signed: Uint8Array;
  try {
    signed = await auth.signBytes(first, challenge);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    if (/COROS_LOGIN_REQUIRED/.test(reason)) {
      throw new Error('装表盘需要先登录高驰账号（手表绑定认证）。');
    }
    throw new Error(`手表认证失败：${reason}`);
  }
  log(`签名成功（challenge ${challenge.length} 字节）`);
  logRuntime('ble', 'auth-signed', {deviceName, elapsedMs: Date.now() - started});

  const resp = await transport.controlExchange(signed, OPCODE_AUTH, 240, 15000);
  logRuntime('ble', 'auth-reply', {
    deviceName,
    elapsedMs: Date.now() - started,
    bytes: resp?.length ?? 0,
    reply: resp ? describeBindReply(resp) : 'none',
  });
  if (!resp) throw new Error('手表没有回应认证结果（0xA5 超时）');
  if (resp.length !== 17 || (resp[0] & 7) !== BIND_STATUS.success) {
    /* CorosLink：只有手表明确回 signatureRejected(4) 才记 rejected。 */
    if (resp.length === 17 && (resp[0] & 7) === BIND_STATUS.authFailed && resp[10] === BIND_REASON.signatureRejected) {
      void auth.recordWatchKeyCheck('rejected', deviceName).catch(() => {});
    }
    throw new Error(`手表拒绝认证：${describeBindReply(resp)}。${bindRefusalMessage(resp)}`);
  }
  void auth.recordWatchKeyCheck('ok', deviceName).catch(() => {});
  log('认证通过');
  logRuntime('ble', 'auth-flow-ok', {deviceName, elapsedMs: Date.now() - started});
}
