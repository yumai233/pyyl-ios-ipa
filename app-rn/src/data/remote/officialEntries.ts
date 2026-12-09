/**
 * officialEntries.ts — 官方模板返回的素材（dataUrl）→ 工程条目（纯函数，无网络依赖）
 */
import {decodeBase64} from '../local/base64';

export function dataUrlBytes(dataUrl: string): Uint8Array {
  const text = String(dataUrl || '');
  const comma = text.indexOf(',');
  const base64 = comma >= 0 ? text.slice(comma + 1) : text;
  return decodeBase64(base64);
}

export function entriesFromSourceFiles(
  sourceFiles: {name?: string; dataUrl?: string}[] | null | undefined,
  dir: string,
): {path: string; data: Uint8Array}[] {
  const prefix = String(dir || 'watchface_390x390').replace(/\/+$/, '');
  const out: {path: string; data: Uint8Array}[] = [];
  for (const file of sourceFiles ?? []) {
    const name = String(file?.name || '').replace(/^\/+/, '');
    const dataUrl = String(file?.dataUrl || '');
    if (!name || !dataUrl) continue;
    const data = dataUrlBytes(dataUrl);
    if (!data.length) continue;
    out.push({path: `${prefix}/${name}`, data});
  }
  return out;
}
