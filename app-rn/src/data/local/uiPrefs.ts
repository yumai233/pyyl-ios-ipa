/**
 * uiPrefs.ts —— 界面开关类的本机持久化偏好（默认值统一收在这里）。
 * FX-2711：完整编辑器默认隐藏，只有开发者模式里手动打开才出现。
 */
import {kv} from './kv';

export const SHOW_FULL_EDITOR_KEY = 'settings:showFullEditor';
export const ENABLE_REMIX_KEY = 'settings:enableRemix';
/* 2026-12-25 站长：早期版本 App 内表盘安装按钮默认灰色并引导去网页安装；开发者模式打开此开关后恢复 App 内安装。 */
export const ALLOW_APP_INSTALL_KEY = 'settings:allowAppInstall';
/* 2026-12-25：创作页「导入素材」默认隐藏，必须开发者模式里手动开启才显示。 */
export const SHOW_MATERIAL_IMPORT_KEY = 'settings:showMaterialImport';
/* FX-2807：安装完成后的打赏弹窗（默认关闭，必须在开发者模式里手动打开才会走这个流程）。 */
export const SHOW_AFTER_INSTALL_TIP_KEY = 'settings:showAfterInstallTip';

export async function readShowAfterInstallTip(): Promise<boolean> {
  try {
    return (await kv.get<boolean>(SHOW_AFTER_INSTALL_TIP_KEY)) === true;
  } catch {
    return false;
  }
}

export async function writeShowAfterInstallTip(next: boolean): Promise<void> {
  await kv.set(SHOW_AFTER_INSTALL_TIP_KEY, next === true);
}

export async function readShowMaterialImport(): Promise<boolean> {
  try {
    return (await kv.get<boolean>(SHOW_MATERIAL_IMPORT_KEY)) === true;
  } catch {
    return false;
  }
}

export async function writeShowMaterialImport(next: boolean): Promise<void> {
  await kv.set(SHOW_MATERIAL_IMPORT_KEY, next === true);
}

export async function readAllowAppInstall(): Promise<boolean> {
  try {
    return (await kv.get<boolean>(ALLOW_APP_INSTALL_KEY)) === true;
  } catch {
    return false;
  }
}

export async function writeAllowAppInstall(next: boolean): Promise<void> {
  await kv.set(ALLOW_APP_INSTALL_KEY, next === true);
}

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

/** 2026-12-25 P0：改编功能默认隐藏，只有开发者模式里手动打开才出现（与导入素材常显相反）。 */
export async function readEnableRemix(): Promise<boolean> {
  try {
    return (await kv.get<boolean>(ENABLE_REMIX_KEY)) === true;
  } catch {
    return false;
  }
}

export async function writeEnableRemix(next: boolean): Promise<void> {
  await kv.set(ENABLE_REMIX_KEY, next === true);
}