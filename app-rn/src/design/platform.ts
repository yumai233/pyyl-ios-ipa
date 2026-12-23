import {PermissionsAndroid, Platform} from 'react-native';
import {radius} from './tokens';

/**
 * platform.ts —— 平台差异的**唯一收口**。
 *
 * 站长 2026-12-14（视觉统一）：App 自绘内容两端必须长得一样；
 * 只保留「系统确有必要」的差异，并把它们集中说明在这里：
 *   · 安全区 / 状态栏 / 刘海 / 底部手势区；
 *   · 系统键盘、系统权限弹窗、系统选择器、原生返回手势；
 *   · RN 阴影的底层实现（iOS shadow* / Android elevation）；
 *   · 系统最低触控尺寸（M3 48dp / HIG 44pt，肉眼不可见）。
 *
 * ⚠ 以前这里按 M3 / HIG 把圆角和底栏高度分成两套（16/22、28/30、8/999…），
 * 结果同一个卡片在两端不一样。现在**形状只有一套**，数值直接引用 tokens 的 radius，
 * 页面里不许再按 Platform 写第二套圆角。
 */
export const isAndroid = Platform.OS === 'android';
export const isIOS = !isAndroid;
export const osVersion = String(Platform.Version ?? '');
/** Android 11 及以下：系统定位关着时 BLE 扫描不返回任何设备（业务差异，不是视觉）。 */
export const isOldAndroid = isAndroid && Number(Platform.Version) < 31;

/** 圆角角色：两端同一套（直接取 tokens.radius，改 token 等于改全站）。 */
export const shape = {
  card: radius.card,
  sheet: radius.xl,
  button: radius.pill,
  chip: radius.pill,
  field: radius.md,
} as const;

/** 底栏：两端同一高度与字号；底部安全区由调用方读 insets（唯一允许的差异）。 */
export const nav = {
  height: 62,
  icon: 21,
  label: 10,
  pillW: 34,
  pillH: 34,
  pillRadius: 17,
  padTop: 4,
  padBottom: 4,
} as const;

/** 触控最小面积：M3 48dp，HIG 44pt（不可见，仅决定 hitSlop/最小盒）。 */
export const minTouch = isAndroid ? 48 : 44;

/**
 * Android 9 及以下写公共相册/下载目录需要旧存储权限（Android 10+ 走 MediaStore 不需要）。
 * 返回是否已授权；iOS / 新 Android 直接 true。
 */
export async function requestLegacyStoragePermission(): Promise<boolean> {
  if (!isAndroid || Number(Platform.Version) >= 29) return true;
  try {
    const granted = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.WRITE_EXTERNAL_STORAGE);
    return granted === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}
