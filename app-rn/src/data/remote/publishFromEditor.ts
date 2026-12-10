/**
 * publishFromEditor.ts —— 把 App 编辑器模型打成可上架的设计包（FX-2161）。
 *
 * 与 `editor-core/package.mjs` 的 `buildProjectPackage` 同一个打包入口（不另写一套 ZIP），
 * 这里只多做两件事：
 *   · `designFromEditor` 把 EditorDesign 映射成 R01 design.json（服务端只认这个）；
 *   · 把 data: / file: 的图片读成字节，按 `assets/images/<id>.png` 入包。
 */
import RNFS from 'react-native-fs';
import {buildProjectPackage} from '../../editor-core/package.mjs';
import {designJsonFromEditor} from '../../editor-core/designFromEditor.mjs';
import {decodeBase64} from '../local/base64';

function filePathOf(uri: string): string {
  return decodeURI(String(uri || '').replace(/^file:\/\//, ''));
}

async function bytesOf(uri: string): Promise<Uint8Array | null> {
  const text = String(uri || '');
  if (!text) return null;
  try {
    if (text.startsWith('data:')) {
      const comma = text.indexOf(',');
      if (comma < 0) return null;
      return decodeBase64(text.slice(comma + 1));
    }
    if (text.startsWith('file://') || text.startsWith('/')) {
      const base64 = await RNFS.readFile(filePathOf(text), 'base64');
      return decodeBase64(base64);
    }
  } catch {
    return null;
  }
  return null;
}

export type PackageFromEditorResult = {
  ok: boolean;
  zip?: Uint8Array;
  message?: string;
  missing?: string[];
};

export async function buildPackageFromEditor(
  design: Record<string, any>,
  options: {name: string; author?: string; targetId?: string},
): Promise<PackageFromEditorResult> {
  const mapped = designJsonFromEditor(design, {
    name: options.name,
    author: options.author ?? '',
    targetId: options.targetId ?? design.targetId,
  });
  if (!mapped.ok || !mapped.design) return {ok: false, message: mapped.message || '设计为空'};

  const extras: {id: string; ext: string; bytes: Uint8Array}[] = [];
  if (mapped.backgroundAsset) {
    const bytes = await bytesOf(String(design.backgroundImage || ''));
    if (bytes && bytes.length) extras.push({id: 'bgphoto', ext: 'png', bytes});
  }
  for (const layer of design.layers ?? []) {
    const id = layer?.imageId;
    const source = layer?.imageData || layer?.localUri;
    if (!id || !source) continue;
    const bytes = await bytesOf(String(source));
    if (bytes && bytes.length) extras.push({id: String(id), ext: 'png', bytes});
  }

  const built = buildProjectPackage(
    {design: mapped.design, entries: [], name: options.name},
    {
      targetId: String(options.targetId ?? design.targetId),
      name: options.name,
      author: options.author ?? '',
      extraAssets: extras,
    },
  );
  if (!built.ok) return {ok: false, message: built.message || '打包失败', missing: built.missing};
  return {ok: true, zip: built.zip};
}
