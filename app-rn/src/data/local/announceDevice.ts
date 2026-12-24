import {kv} from '../../data/local/kv';

const DEVICE_KEY = 'announce:deviceId';

/** App 本地设备标识：未登录时也用于公告收件 / 已读回执。只在本地生成一次并持久化。 */
export async function getAnnounceDeviceId(): Promise<string> {
  try {
    const old = await kv.get<string>(DEVICE_KEY);
    if (old && /^[a-z0-9_-]{6,80}$/i.test(old)) return old;
  } catch { /* fall through */ }
  const next = `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  try { await kv.set(DEVICE_KEY, next); } catch { /* ignore */ }
  return next;
}