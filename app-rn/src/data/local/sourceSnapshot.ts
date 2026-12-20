/**
 * sourceSnapshot.ts — 共用源包快照的 RNFS 落盘/回读入口。
 * 一个小草稿 id 一份目录，简易/完整编辑器共用；写失败显错且旧快照保留。
 */
import RNFS from 'react-native-fs';
import {PACKAGE_LIMITS} from '../../engine/packageFormat.mjs';
import {saveSnapshotFiles, loadSnapshotFiles} from './sourceSnapshotCore.mjs';

const ROOT = `${RNFS.DocumentDirectoryPath}/pyyl-sources`;

const io = {
  exists: (p: string) => RNFS.exists(p),
  mkdir: (p: string) => RNFS.mkdir(p),
  writeFile: (p: string, text: string, encoding: string) => RNFS.writeFile(p, text, encoding as any),
  readFile: (p: string, encoding: string) => RNFS.readFile(p, encoding as any),
  moveFile: (from: string, to: string) => RNFS.moveFile(from, to),
  unlink: (p: string) => RNFS.unlink(p),
};

async function ensureRoot(): Promise<void> {
  if (!(await RNFS.exists(ROOT))) await RNFS.mkdir(ROOT);
}

/** FX-2659：源包快照条目在磁盘上的原始字节文件（`entry-<i>.bin`）。
 *  简易编辑器直接引用它，避免再把 300+ 张素材图逐张 base64 → 再写一份 pyyl-assets；
 *  和 Link 一样只存一份源包素材，预览/编译按需读取。 */
export function sourceSnapshotEntryFileUri(id: string, index: number): string {
  return `file://${ROOT}/${encodeURIComponent(String(id))}/entry-${index}.bin`;
}

export async function saveSourceSnapshot(
  id: string,
  snapshot: {
    kind: string;
    manifest?: Record<string, unknown>;
    design?: Record<string, unknown>;
    entries: Array<{path?: string; name?: string; data: Uint8Array; method?: number; crc32?: number; compressedSize?: number}>;
  },
  options: {origin?: string; limits?: typeof PACKAGE_LIMITS} = {},
): Promise<Record<string, any>> {
  await ensureRoot();
  return saveSnapshotFiles(ROOT, id, snapshot as any, io, {
    origin: options.origin || (snapshot as any).origin || 'import',
    limits: options.limits || PACKAGE_LIMITS,
  }) as Promise<Record<string, any>>;
}

export async function loadSourceSnapshot(id: string): Promise<{
  id: string;
  kind: string;
  origin: string;
  manifest: Record<string, any>;
  design: Record<string, any>;
  entryIndex: Array<Record<string, any>>;
  entries: Array<{index: number; path: string; name: string; data: Uint8Array; method: number; size: number; crc32: number}>;
} | null> {
  try {
    if (!(await RNFS.exists(`${ROOT}/${encodeURIComponent(id)}/snapshot.json`))) return null;
    return await loadSnapshotFiles(ROOT, id, io) as any;
  } catch {
    return null;
  }
}