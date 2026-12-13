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

/** data URL → 字节（官方字模帧都是 `data:image/png;base64,...`）。 */
function dataUrlBytes(uri: string): Uint8Array | null {
  const text = String(uri || '');
  const comma = text.indexOf(',');
  if (!text.startsWith('data:') || comma < 0) return null;
  try {
    return decodeBase64(text.slice(comma + 1));
  } catch {
    return null;
  }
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
    /* FX-2237bv：控件槽的官方图标也一起进包（id 与 designFromEditor 约定一致）。 */
    const icons = layer?.slotIcons ?? {};
    for (const [metric, spec] of Object.entries(icons as Record<string, {image?: string}>)) {
      const url = spec?.image;
      if (!url) continue;
      const iconBytes = await bytesOf(String(url));
      if (iconBytes && iconBytes.length) {
        extras.push({id: `sloticons:${String(layer.id ?? '')}:${metric}`, ext: 'png', bytes: iconBytes});
      }
    }
  }

  /* FX-2237：官方字模帧是编辑器内存里的 PNG（没有进 layers/entries）。
     不把它们放进包，`dropMissingFontRefs` 会清掉 fontId，服务端只能用模板字体重新排 ——
     用户看到「预览是这套字模、装上是另一套」。这里按包格式写 assets/fonts/<id>/. */
  const fontAssets: Array<{id: string; frames: Array<{name: string; bytes: Uint8Array}>}> = [];
  for (const layer of [...(design.layers ?? []), ...((design as any).aod?.layers ?? [])]) {
    const official = layer?.officialFont;
    const id = String(official?.id || '').trim();
    if (!id || fontAssets.some(item => item.id === id)) continue;
    const frames: Array<{name: string; bytes: Uint8Array}> = [];
    const list = Array.isArray(official?.frames) ? official.frames : [];
    list.forEach((frame: {dataUrl?: string}, index: number) => {
      const bytes = frame?.dataUrl ? dataUrlBytes(frame.dataUrl) : null;
      if (bytes && bytes.length) frames.push({name: `${String(index).padStart(2, '0')}.png`, bytes});
    });
    if (frames.length) fontAssets.push({id, frames});
  }

  const built = buildProjectPackage(
    {design: mapped.design, entries: [], name: options.name},
    {
      targetId: String(options.targetId ?? design.targetId),
      name: options.name,
      author: options.author ?? '',
      extraAssets: extras,
      fonts: fontAssets,
    },
  );
  if (!built.ok) return {ok: false, message: built.message || '打包失败', missing: built.missing};
  return {ok: true, zip: built.zip};
}
