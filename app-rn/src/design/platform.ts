import {Platform, Vibration} from 'react-native';
import {radius} from './tokens';

/**
 * platform.ts —— 平台差异的**唯一收口**。
 *
 * 站长 2026-12-14（视觉统一）：App 自绘内容两端必须长得一样；
 * 只保留「系统确有必要」的差异，并把它们集中说明在这里：
 *   · 安全区 / 状态栏 / 刘海 / 底部手势区；
 *   · 系统键盘、系统权限弹窗、系统选择器、原生返回手势；
 *   · Android 触摸波纹 vs iOS 触觉反馈；
 *   · RN 阴影的底层实现（iOS shadow* / Android elevation）；
 *   · 系统最低触控尺寸（M3 48dp / HIG 44pt，肉眼不可见）。
 *
 * ⚠ 以前这里按 M3 / HIG 把圆角和底栏高度分成两套（16/22、28/30、8/999…），
 * 结果同一个卡片在两端不一样。现在**形状只有一套**，数值直接引用 tokens 的 radius，
 * 页面里不许再按 Platform 写第二套圆角。
 */
export const isAndroid = Platform.OS === 'android';
export const isIOS = !isAndroid;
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
 * 轻触反馈。
 * Android：12ms 短振（需要清单里的 VIBRATE 权限）；
 * iOS：公开 API 没有「轻触」档（Vibration 是 ~400ms 整段，太重），这里不震，
 *      由共享 Pressable 的按压缩放反馈承担。
 * FX-2173：必须 try/catch —— 没有 VIBRATE 权限时原生层抛 SecurityException，
 * ErrorBoundary 接不住，表现就是点一下 tab 整个 App 闪退。
 */
export function hapticTap() {
  if (!isAndroid) return;
  try {
    Vibration.vibrate(12);
  } catch {
    /* 没权限 / 机型不支持：静默跳过，绝不能因为一次震动把 App 带崩 */
  }
}
