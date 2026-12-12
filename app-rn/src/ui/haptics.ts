/**
 * haptics.ts —— 点赞 / 收藏的触感（唯一入口）
 *
 * 安卓：走原生 `PyylHaptics`，X 轴线性马达用 VibrationEffect 原语组合
 *   · light   = 很轻的 TICK
 *   · success = CLICK + TICK + THUD 三段（“点下去 → 落定”的手感）
 * iOS / 没有原生模块：退回系统 Vibration（轻震），不抛错、不挡主流程。
 */
import {NativeModules, Platform, Vibration} from 'react-native';

type HapticsNative = {
  light?: () => Promise<boolean>;
  success?: () => Promise<boolean>;
};

const native: HapticsNative | undefined = NativeModules.PyylHaptics;

export function hapticLight(): void {
  if (Platform.OS === 'android' && native?.light) {
    void native.light().catch(() => {});
    return;
  }
  try {
    Vibration.vibrate(10);
  } catch {
    /* 没有马达 */
  }
}

export function hapticSuccess(): void {
  if (Platform.OS === 'android' && native?.success) {
    void native.success().catch(() => {});
    return;
  }
  try {
    Vibration.vibrate(18);
  } catch {
    /* 没有马达 */
  }
}
