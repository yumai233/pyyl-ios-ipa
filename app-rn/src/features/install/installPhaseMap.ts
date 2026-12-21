/**
 * installPhaseMap.ts —— 把编译/传输层真实阶段映射到统一安装进度的加权区间（FX-2698）。
 * 只做阶段到权重的映射，不包含 UI 文案；普通界面永远只显示「安装中」。
 */
import type {InstallPhase} from '../../ble/transport';

/** 编译链内部的里程碑（来自 compileSimpleDesign/compileFullProject/engine bridge），按真实顺序给阶段内权重。 */
export function compileStageRatio(label: string, ratio?: number | null): number {
  if (typeof ratio === 'number' && ratio > 0) return Math.max(0, Math.min(1, ratio));
  const text = String(label || '');
  if (!text) return 0;
  if (/发送设计包到本地引擎/.test(text)) return 0.9;
  if (/发送到本地引擎/.test(text)) return 0.94;
  if (/打包设计包|打包/.test(text)) return 0.84;
  if (/烘焙静态层|烘焙/.test(text)) return 0.68;
  if (/生成字模|准备字模/.test(text)) return 0.46;
  if (/准备编译/.test(text)) return 0.24;
  if (/读取原表盘素材|素材/.test(text)) return 0.18;
  if (/生成设计稿/.test(text)) return 0.1;
  if (/准备设计稿|设计稿/.test(text)) return 0.04;
  if (/完成/.test(text)) return 0.98;
  return 0.5;
}

/** BLE 传输阶段映射：encode/auth/slot 属于「蓝牙连接准备」，transfer/verify 各自独立阶段。 */
export function transportPhaseToInstall(phase: InstallPhase): {
  phase: 'connect' | 'transfer' | 'verify';
  ratio: number;
  label: string;
} {
  switch (phase) {
    case 'encode':
      return {phase: 'connect', ratio: 0.2, label: phase};
    case 'auth':
      return {phase: 'connect', ratio: 0.42, label: phase};
    case 'slot':
      return {phase: 'connect', ratio: 0.68, label: phase};
    case 'transfer':
      return {phase: 'transfer', ratio: 0, label: phase};
    case 'verify':
    default:
      return {phase: 'verify', ratio: 0.45, label: phase};
  }
}
