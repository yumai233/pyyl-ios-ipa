/**
 * authFlow.ts —— SystemBind（0xA5）编排：challenge → 账号签名 → 响应校验。
 *
 * 为什么要单独一层：真机上 challenge 偶尔不是「干净 17 字节」（有的固件前面多一个
 * 序号/状态字节）。网页在浏览器里拿到的形状没这个问题；App 侧把候选形状都试一遍，
 * 失败时把 challenge 的十六进制打出来，照实报错，不猜也不假装成功。
 */
import {BleTransport, initialPayload} from './transport';
import {auth} from './auth';
import {OPCODE_AUTH, bytesToHex} from './protocol';

function candidates(challenge: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  const push = (b: Uint8Array) => {
    if (b.length === 17 && !out.some(x => x.every((v, i) => v === b[i]))) out.push(b);
  };
  push(challenge);
  if (challenge.length > 17) push(challenge.subarray(challenge.length - 17));
  if (challenge.length > 17) push(challenge.subarray(0, 17));
  if (challenge.length === 18) push(challenge.subarray(1, 18));
  if (challenge.length === 20) push(challenge.subarray(3, 20));
  return out;
}

export async function authenticateWatch(
  transport: BleTransport,
  deviceName: string,
  log: (line: string) => void,
): Promise<void> {
  const profile = await auth.profile(deviceName);
  const first = initialPayload(profile);
  log('SystemBind：发送 0xA5 初始包');
  const challenge = await transport.controlExchange(first, OPCODE_AUTH, 20, 15000);
  if (!challenge) throw new Error('手表没有返回认证挑战值（0xA5 超时）');
  log(`challenge：${bytesToHex(challenge, 32)}`);

  const options = candidates(challenge);
  let signed: Uint8Array | null = null;
  let lastError: unknown = null;
  for (const option of options) {
    try {
      signed = await auth.signBytes(first, option);
      log(`签名成功（challenge ${option.length} 字节）`);
      break;
    } catch (e) {
      lastError = e;
    }
  }
  if (!signed) {
    const reason = lastError instanceof Error ? lastError.message : String(lastError);
    throw new Error(`手表返回的认证挑战值不合预期（${bytesToHex(challenge, 32)}）：${reason}`);
  }

  const resp = await transport.controlExchange(signed, OPCODE_AUTH, 237, 15000);
  if (!resp) throw new Error('手表没有回应认证结果（0xA5 超时）');
  if ((resp[0] & 7) !== 1) {
    throw new Error(`手表拒绝认证（响应 ${bytesToHex(resp, 16)}）。确认登录的是手表绑定的那个 COROS 账号`);
  }
  log('认证通过');
}
