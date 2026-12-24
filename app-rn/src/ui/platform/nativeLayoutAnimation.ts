/**
 * 原生 LayoutAnimation 的平台收口（平台差异只留在 platform 层）。
 * 2026-12-25：草稿删除 / 折叠时用系统原生 LayoutAnimation 自然收起，不再瞬间消失。
 */
import {LayoutAnimation, Platform, UIManager} from 'react-native';
import {dur} from '../../design/motion';

let inited = false;
export function ensureNativeLayoutAnimation(): void {
  if (inited || Platform.OS !== 'android') return;
  inited = true;
  try {
    const u = UIManager as unknown as {setLayoutAnimationEnabledExperimental?: (v: boolean) => void};
    if (typeof u.setLayoutAnimationEnabledExperimental === 'function') u.setLayoutAnimationEnabledExperimental(true);
  } catch {}
}

/** 下一帧布局变化（删项 / 折叠）走原生 easeInEaseOut，时长对齐设计 token。 */
export function animateNativeLayout(): void {
  ensureNativeLayoutAnimation();
  try {
    LayoutAnimation.configureNext({
      duration: dur.accent,
      create: {type: LayoutAnimation.Types.easeInEaseOut, property: LayoutAnimation.Properties.opacity},
      update: {type: LayoutAnimation.Types.easeInEaseOut},
      delete: {type: LayoutAnimation.Types.easeInEaseOut, property: LayoutAnimation.Properties.opacity},
    });
  } catch {}
}