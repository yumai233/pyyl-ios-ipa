/**
 * 分享完整诊断日志：
 *  1. 生成完整 TXT（设备/网络/权限/已安装 App/当前表盘/崩溃/退出记录等全部包含）；
 *  2. 优先把 TXT 文件交给系统分享面板（原生 shareFile；Android 落 Download/PyylWatchface，iOS 走文件 URL）；
 *  3. 原生不可用 / 失败时再退回 RN Share：iOS 发文件 URL，Android 发文本（超长时截断并提示文件路径）。
 * 不联网、不上传，是否发送完全由用户在系统分享面板选择。
 */
import {NativeModules, Share} from 'react-native';
import RNFS from 'react-native-fs';
import {formatBeijingTime} from '../beijingTime';
import {isAndroid} from '../../design/platform';
import {buildDiagnosticsText} from './report';

export type ShareDiagnosticsResult = {
  ok: boolean;
  method: 'file' | 'text' | 'none';
  path?: string;
  error?: string;
  textLength?: number;
};

type NativeShareBridge = {
  shareFile?: (sourcePath: string, displayName: string) => Promise<unknown>;
};

function safeFileStamp(date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

async function writeReportFile(text: string): Promise<{path: string; name: string}> {
  const base = RNFS.DocumentDirectoryPath || RNFS.CachesDirectoryPath || RNFS.TemporaryDirectoryPath;
  if (!base) throw new Error('本机没有可用的文档目录');
  const dir = `${base}/pyyl-diagnostics`;
  const name = `pyyl-diagnostics-${safeFileStamp()}.txt`;
  const path = `${dir}/${name}`;
  try {
    if (!(await RNFS.exists(dir))) await RNFS.mkdir(dir);
  } catch {
    /* 目录已存在/创建失败时直接尝试写文件 */
  }
  await RNFS.writeFile(path, `${text}\n`, 'utf8');
  return {path, name};
}

export async function shareFullDiagnostics(trigger = 'diagnostics-screen'): Promise<ShareDiagnosticsResult> {
  let text = '';
  try {
    text = await buildDiagnosticsText(trigger);
  } catch (error) {
    return {
      ok: false,
      method: 'none',
      error: String((error as {message?: unknown})?.message || error || '生成诊断日志失败'),
    };
  }
  let file: {path: string; name: string} | null = null;
  let writeError = '';
  try {
    file = await writeReportFile(text);
  } catch (error) {
    writeError = String((error as {message?: unknown})?.message || error || '写入诊断文件失败');
  }

  if (file) {
    const native = (NativeModules as unknown as {PyylMediaExport?: NativeShareBridge}).PyylMediaExport;
    if (native && typeof native.shareFile === 'function') {
      try {
        /* 两端原生签名都是 (sourcePath, displayName)：Android 写 Download/PyylWatchface 并按扩展名选 MIME，iOS 用文件 URL 分享。 */
        await native.shareFile(file.path, file.name);
        return {ok: true, method: 'file', path: file.path, textLength: text.length};
      } catch (error) {
        writeError = `${writeError ? `${writeError}；` : ''}原生分享失败：${String((error as {message?: unknown})?.message || error)}`;
      }
    }
    try {
      if (!isAndroid) {
        await Share.share({title: `跑有引力 · 诊断日志 · ${formatBeijingTime(new Date())}`, url: `file://${file.path}`});
      } else {
        await Share.share({title: '跑有引力 · 诊断日志', message: text.slice(0, 18000)});
      }
      return {ok: true, method: !isAndroid ? 'file' : 'text', path: file.path, textLength: text.length};
    } catch (error) {
      return {
        ok: false,
        method: 'none',
        path: file.path,
        error: `${writeError ? `${writeError}；` : ''}${String((error as {message?: unknown})?.message || error)}`,
      };
    }
  }

  /* 连文件都没写成功：只能退回文本分享（尽量给出完整内容）。 */
  try {
    await Share.share({title: '跑有引力 · 诊断日志', message: text});
    return {ok: true, method: 'text', error: writeError || undefined, textLength: text.length};
  } catch (error) {
    return {ok: false, method: 'none', error: `${writeError ? `${writeError}；` : ''}${String((error as {message?: unknown})?.message || error)}`};
  }
}