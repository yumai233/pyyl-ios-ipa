/**
 * FX-2177：把会话 UA 变成用户看得懂的设备名。
 * 新 App 会带品牌/型号；旧登录只有 okhttp，只能归成「手机 App（旧登录）」。
 */
export function deviceLabelOf(raw: unknown): string {
  const ua = String(raw || '');
  const app = ua.match(/PyylApp[^()]*\(([^)]*)\)/i);
  if (app) {
    const parts = app[1].split(';').map(part => part.trim()).filter(Boolean);
    return parts[parts.length - 1] || parts[0] || '手机 App';
  }
  if (/okhttp/i.test(ua)) return '手机 App（旧登录）';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) return 'Android 手机';
  if (/Windows/i.test(ua)) return 'Windows 电脑';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac';
  return '其他设备';
}
