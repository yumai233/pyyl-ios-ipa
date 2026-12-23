/**
 * mediaExport.ts — FX-2725：把导出的草稿 ZIP / 预览 PNG 存到手机里。
 *
 * 原生模块 PyylMediaExport：
 *   · Android：PNG 走 MediaStore 写入相册（Pictures/PyylWatchface），ZIP 写入下载
 *     （Download/PyylWatchface），Android 10+ 不需要存储权限；Android 9 及以下先申请存储权限。
 *   · iOS：PNG 存入系统相册（Photos），ZIP 存入 App 的 Documents/PyylExports，
 *     通过 Info.plist 的 UIFileSharingEnabled 在「文件」App 的「引力表盘」里可见。
 * 原生模块不可用（例如单测/旧包）时退回写入 App Documents/exports，不让功能崩。
 */
import {NativeModules} from 'react-native';
import RNFS from 'react-native-fs';
import {encodeBase64} from './base64';
import {isIOS, requestLegacyStoragePermission} from '../../design/platform';

function saveDocumentsNative(): ((options: Record<string, unknown>) => Promise<unknown>) | null {
  try {
    /* 延迟 require：单元测试/极老设备没有这个原生模块时，普通导出路径不受影响，只有调系统保存器时才报错。 */
    const picker = require('@react-native-documents/picker');
    return typeof picker?.saveDocuments === 'function' ? picker.saveDocuments : null;
  } catch {
    return null;
  }
}

export type SavedExport = {
  uri: string;
  path: string;
  name: string;
  location: string;
};

type NativeResult = {uri?: string; path?: string; name?: string; location?: string};
type MediaExportBridge = {
  saveImage?: (sourcePath: string, displayName: string) => Promise<NativeResult>;
  saveFile?: (sourcePath: string, displayName: string) => Promise<NativeResult>;
};

function bridge(): MediaExportBridge {
  return ((NativeModules as unknown as {PyylMediaExport?: MediaExportBridge})?.PyylMediaExport) || {};
}

function safeFileName(raw: string, fallback: string): string {
  const text = String(raw || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^\.+|\.+$/g, '')
    .trim()
    .slice(0, 96);
  return text || fallback;
}

function normalizeResult(result: NativeResult | undefined, name: string, fallbackLocation: string): SavedExport {
  const path = String(result?.path || result?.uri || '');
  return {
    uri: String(result?.uri || (path ? `file://${path}` : '')),
    path,
    name: String(result?.name || name),
    location: String(result?.location || fallbackLocation),
  };
}

async function ensureAndroidLegacyStoragePermission(): Promise<void> {
  const allowed = await requestLegacyStoragePermission();
  if (!allowed) throw new Error('没有存储权限，无法保存到手机。');
}

async function exportBytes(bytes: Uint8Array, rawName: string, kind: 'image' | 'file'): Promise<SavedExport> {
  if (!bytes?.length) throw new Error('没有可导出的内容。');
  const fallbackName = kind === 'image' ? 'preview.png' : 'watchface.zip';
  const name = safeFileName(rawName, fallbackName);
  await ensureAndroidLegacyStoragePermission();
  const tempDir = RNFS.CachesDirectoryPath || RNFS.TemporaryDirectoryPath || RNFS.DocumentDirectoryPath;
  if (!tempDir) throw new Error('本机没有可用的临时目录。');
  const tempPath = `${tempDir}/pyyl-export-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${name}`;
  await RNFS.writeFile(tempPath, encodeBase64(bytes), 'base64');
  try {
    const native = bridge();
    if (kind === 'image' && typeof native.saveImage === 'function') {
      const out = await native.saveImage(tempPath, name);
      return normalizeResult(out, name, '相册');
    }
    if (kind === 'file' && typeof native.saveFile === 'function') {
      const out = await native.saveFile(tempPath, name);
      return normalizeResult(
        out,
        name,
        isIOS ? '「文件」App › 我的 iPhone › 引力表盘 › PyylExports' : '下载',
      );
    }
    /* 原生模块不可用时退回 App 自己的导出目录，至少保证文件真的落盘。 */
    const outDir = `${RNFS.DocumentDirectoryPath}/exports`;
    if (!(await RNFS.exists(outDir))) await RNFS.mkdir(outDir);
    const dest = `${outDir}/${name}`;
    await RNFS.copyFile(tempPath, dest);
    return {
      uri: `file://${dest}`,
      path: dest,
      name,
      location: 'App 导出目录（exports）',
    };
  } finally {
    try {
      await RNFS.unlink(tempPath);
    } catch {
      /* 清临时文件失败不影响导出结果 */
    }
  }
}

/** 保存一张 PNG 预览图（亮屏/息屏）到手机相册。 */
export function savePngToPhone(bytes: Uint8Array, fileName: string): Promise<SavedExport> {
  return exportBytes(bytes, fileName, 'image');
}

/** 保存手表可读的草稿 ZIP 到手机下载/文件目录（兼容旧调用）。 */
export function saveZipToPhone(bytes: Uint8Array, fileName: string): Promise<SavedExport> {
  return exportBytes(bytes, fileName, 'file');
}

/**
 * 导出草稿 ZIP 时调用系统「保存到」界面，由用户选择保存位置。
 * Android 走 SAF（ACTION_CREATE_DOCUMENT），iOS 走 UIDocumentPicker 导出；不再静默写入下载目录。
 */
export async function saveZipWithPicker(bytes: Uint8Array, rawName: string): Promise<SavedExport> {
  if (!bytes?.length) throw new Error('没有可导出的内容。');
  const saveDocuments = saveDocumentsNative();
  if (!saveDocuments) throw new Error('系统保存选择器不可用，请稍后重试。');
  const name = safeFileName(rawName, 'watchface.zip');
  const tempDir = RNFS.CachesDirectoryPath || RNFS.TemporaryDirectoryPath || RNFS.DocumentDirectoryPath;
  if (!tempDir) throw new Error('本机没有可用的临时目录。');
  const tempPath = `${tempDir}/pyyl-export-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${name}`;
  await RNFS.writeFile(tempPath, encodeBase64(bytes), 'base64');
  try {
    const result = await saveDocuments({
      sourceUris: [`file://${tempPath}`],
      fileName: name,
      mimeType: 'application/zip',
      copy: true,
    });
    const first = Array.isArray(result) ? result[0] : (result as {uri?: string} | undefined);
    const uri = String(first?.uri || '');
    return {
      uri,
      path: uri.replace(/^file:\/\//, ''),
      name,
      location: '所选位置',
    };
  } finally {
    try {
      await RNFS.unlink(tempPath);
    } catch {
      /* 清理临时文件失败不影响导出结果 */
    }
  }
}