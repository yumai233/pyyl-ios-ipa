import RNFS from 'react-native-fs';
import {decodeBase64, encodeBase64} from './base64';

const DIR = `${RNFS.DocumentDirectoryPath}/packages`;

async function ensureDir(): Promise<void> {
  const exists = await RNFS.exists(DIR);
  if (!exists) await RNFS.mkdir(DIR);
}

function safeName(id: string): string {
  return id.replace(/[^a-zA-Z0-9._-]/g, '_');
}

export const files = {
  pathFor(id: string): string {
    return `${DIR}/${safeName(id)}.bin`;
  },

  async savePackage(id: string, bytes: Uint8Array): Promise<string> {
    await ensureDir();
    const path = this.pathFor(id);
    await RNFS.writeFile(path, encodeBase64(bytes), 'base64');
    return path;
  },

  async readPackage(id: string): Promise<Uint8Array | null> {
    const path = this.pathFor(id);
    if (!(await RNFS.exists(path))) return null;
    const b64 = await RNFS.readFile(path, 'base64');
    return decodeBase64(b64);
  },

  /** 只判断有没有下载过（不读整份 BIN；详情页首帧用它）。 */
  async hasPackage(id: string): Promise<boolean> {
    return RNFS.exists(this.pathFor(id));
  },

  async listPackages(): Promise<{id: string; path: string; bytes: number}[]> {
    if (!(await RNFS.exists(DIR))) return [];
    const names = await RNFS.readDir(DIR);
    return names
      .filter(f => f.isFile())
      .map(f => ({
        id: f.name.replace(/\.bin$/, ''),
        path: f.path,
        bytes: Number(f.size) || 0,
      }));
  },

  async storageUsage(): Promise<{files: number; bytes: number}> {
    const list = await this.listPackages();
    return {files: list.length, bytes: list.reduce((a, f) => a + f.bytes, 0)};
  },

  async removePackage(id: string): Promise<void> {
    const path = this.pathFor(id);
    if (await RNFS.exists(path)) await RNFS.unlink(path);
  },

  async clearPackages(): Promise<void> {
    if (await RNFS.exists(DIR)) await RNFS.unlink(DIR);
  },

  downloadsPath(name: string): string {
    // iOS 没有 DownloadDirectoryPath；退回 App 文档目录（导出仍可用，路径由 UI 显示）。
    const base =
      (RNFS as unknown as {DownloadDirectoryPath?: string}).DownloadDirectoryPath ??
      RNFS.DocumentDirectoryPath;
    return `${base}/${name}`;
  },

  async writeDownloads(name: string, bytes: Uint8Array): Promise<string> {
    const path = this.downloadsPath(name);
    await RNFS.writeFile(path, encodeBase64(bytes), 'base64');
    return path;
  },

  /** 把临时文件（如截图）复制到下载目录。 */
  async copyToDownloads(src: string, name: string): Promise<string> {
    const from = src.replace(/^file:\/\//, '');
    const to = this.downloadsPath(name);
    await RNFS.copyFile(from, to);
    return to;
  },
};
