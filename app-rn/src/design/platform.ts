import {Platform, Vibration} from 'react-native';

/**
 * 平台"皮肤"层（唯一允许大量 Platform 判断的地方之一）。
 *
 * 站长 2026-12-09：安卓尽量用 Material 3 的语言，iOS 尽量贴 HIG / 液态玻璃；
 * 功能与业务保持一份代码，差异只收在"形状 / 尺寸 / 组件实现"上。
 *
 * 这里只放**数值**，不放逻辑；组件读这些值，调用点不用关心平台。
 */
export const isAndroid = Platform.OS === 'android';
export const isIOS = !isAndroid;
/** Android 11 及以下：系统定位关着时 BLE 扫描不返回任何设备。 */
export const isOldAndroid = isAndroid && Number(Platform.Version) < 31;

/** 圆角：M3 是 8 / 12 / 16 / 28 阶梯；iOS 保持我们原来的 22 / 30。 */
export const shape = {
  card: isAndroid ? 16 : 22,
  sheet: isAndroid ? 28 : 30,
  button: isAndroid ? 24 : 18,
  chip: isAndroid ? 8 : 999,
  field: isAndroid ? 12 : 14,
} as const;

/** 底栏：M3 Navigation Bar 是 80dp + 胶囊指示器；iOS 用 58pt + 纯图标。 */
export const nav = isAndroid
  ? {height: 64, icon: 24, label: 11.5, pillW: 64, pillH: 32, pillRadius: 16, padTop: 6, padBottom: 6}
  : {height: 58, icon: 26, label: 10.5, pillW: 0, pillH: 0, pillRadius: 0, padTop: 6, padBottom: 0};

/** 触控最小面积：M3 48dp，HIG 44pt。 */
export const minTouch = isAndroid ? 48 : 44;

/**
 * 轻触反馈。
 * Android：12ms 短振（需要清单里的 VIBRATE 权限）。
 * iOS：公开 API 没有「轻触」档（Vibration 是 ~400ms 整段震动，太重），先不震；
 *      以后接原生 Taptic 模块再补。
 *
 * FX-2173：**必须 try/catch**。Vibration 是 void 原生调用，
 * 没有 VIBRATE 权限时在原生层抛 SecurityException，ErrorBoundary 接不住，
 * 表现就是点一下 tab 整个 App 闪退。
 */
export function hapticTap() {
  if (!isAndroid) return;
  try {
    Vibration.vibrate(12);
  } catch {
    /* 没权限 / 机型不支持：静默跳过，绝不能因为一次震动把 App 带崩 */
  }
}
