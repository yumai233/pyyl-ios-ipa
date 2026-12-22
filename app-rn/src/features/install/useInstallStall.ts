/**
 * useInstallStall.ts —— 安装 / 编译进度停滞判据（FX-2702）。
 *
 * 用户看到的只是「某个数字卡住了」：只要当前整数百分比在阈值内没有变化，
 * 就进入 stalled 状态，由界面用动效和「仍在安装中，请不要退出」提示还在努力。
 * 真实阶段名仍不进普通界面；这只影响提示，不伪造进度。
 */
import {useEffect, useRef, useState} from 'react';

export const INSTALL_STALL_MS = 6000;

/** 纯函数：从上次百分比变化时间开始算，超过阈值即判定停滞（便于单测）。 */
export function isInstallStalled(lastChangeAt: number, now: number, thresholdMs = INSTALL_STALL_MS): boolean {
  if (!Number.isFinite(lastChangeAt) || lastChangeAt <= 0) return false;
  return Math.max(0, Number(now) - lastChangeAt) >= thresholdMs;
}

/**
 * 进度停滞 hook：active 为 false（未在运行/已完成/失败）时永远返回 false；
 * active 开始或 percent 变化时重新计时；同一个整数百分比停留超过 thresholdMs 返回 true。
 */
export function useInstallStall(active: boolean, percent: number, thresholdMs = INSTALL_STALL_MS): boolean {
  const [stalled, setStalled] = useState(false);
  const lastRef = useRef<{percent: number; at: number}>({percent, at: 0});
  const wasActive = useRef(false);

  useEffect(() => {
    if (!active) {
      wasActive.current = false;
      lastRef.current = {percent, at: 0};
      setStalled(false);
      return;
    }
    if (!wasActive.current || lastRef.current.percent !== percent) {
      wasActive.current = true;
      lastRef.current = {percent, at: Date.now()};
      setStalled(false);
    }
    /* FX-2706：即使百分比一整段都不变，也要持续轮询；以前在「首次启动/百分比变化」分支
       return 了，定时器根本没挂上，卡在某个数字时永远等不到停滞提示。 */
    const check = () => {
      setStalled(isInstallStalled(lastRef.current.at, Date.now(), thresholdMs));
    };
    check();
    const timer = setInterval(check, 500);
    return () => clearInterval(timer);
  }, [active, percent, thresholdMs]);

  return stalled;
}
