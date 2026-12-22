/**
 * uiPrefs.ts —— 界面开关类的本机持久化偏好（默认值统一收在这里）。
 * FX-2711：完整编辑器默认隐藏，只有开发者模式里手动打开才出现。
 */
import {kv} from './kv';

export const SHOW_FULL_EDITOR_KEY = 'settings:showFullEditor';

export async function readShowFullEditor(): Promise<boolean> {
  try {
    return (await kv.get<boolean>(SHOW_FULL_EDITOR_KEY)) === true;
  } catch {
    return false;
  }
}

export async function writeShowFullEditor(next: boolean): Promise<void> {
  await kv.set(SHOW_FULL_EDITOR_KEY, next === true);
}