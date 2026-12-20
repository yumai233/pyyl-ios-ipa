/**
 * projectPackage.ts — 发布前把工程打成 R01 设计包（App 侧唯一打包入口）
 *
 * 引擎没有 `build_package`（B-W15-01），但打包是浏览器可跑的纯函数
 * `DesignPackage.buildDesignPackage`；这里只补 App 特有的两件事：
 *   · 背景照片是 file:// URI，要读成字节；
 *   · 用户在本机加的图片同样是 file://，按 assets/images/<id>.png 入包。
 */
import RNFS from 'react-native-fs';
import {buildProjectPackage} from '../../editor-core/package.mjs';
import {decodeBase64} from '../../data/local/base64';
import {filePathOfUri, extOfUri, stableHash} from '../../../../src/watchfaces/editor/ResourceResolver.mjs';

function filePathOf(uri: string): string {
  return filePathOfUri(uri);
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
    if (text.startsWith('file://') || text.startsWith('/') || /^[A-Za-z]:[\\/]/.test(text)) {
      const base64 = await RNFS.readFile(filePathOf(text), 'base64');
      return decodeBase64(base64);
    }
  } catch {
    return null;
  }
  return null;
}

export type PackageResult = {
  ok: boolean;
  zip?: Uint8Array;
  entries?: string[];
  missing?: string[];
  message?: string;
};

export async function buildPublishZip(
  project: {design: Record<string, any>; entries?: {path: string; data: Uint8Array}[]; name?: string},
  options: {
    targetId: string;
    name?: string;
    author?: string;
    fonts?: {id: string; frames: {name: string; bytes: Uint8Array}[]}[];
    previewPng?: Uint8Array;
    extraFiles?: {name: string; bytes: Uint8Array}[];
    extraAssets?: {id: string; ext: string; bytes: Uint8Array}[];
  },
): Promise<PackageResult> {
  const extras: {id: string; ext: string; bytes: Uint8Array}[] = [];
  /* 同键同字节共享；同键异图用内容指纹稳定消歧，不再先写胜/静默丢图。 */
  const pushExtra = (id: string, uri: string, bytes: Uint8Array, extHint?: string) => {
    const key = String(id || '').trim();
    if (!key || !bytes.length) return;
    const ext = extHint || extOfUri(uri, 'png');
    const hash = stableHash(bytes);
    const same = extras.find(item => item.id === key);
    if (same) {
      if (same.bytes && stableHash(same.bytes) === hash) return;
      extras.push({id: `${key}__${hash.slice(0, 8)}`, ext, bytes});
      return;
    }
    extras.push({id: key, ext, bytes});
  };

  /* 背景照片：scene 用 background.dataUri，打包要变成 imageId + 图片条目。 */
  const background = project.design?.background;
  if (background && typeof background.dataUri === 'string') {
    const bytes = await bytesOf(background.dataUri);
    if (bytes && bytes.length) pushExtra('bgphoto', background.dataUri, bytes);
  }

  /* 本机图片层：binding.imageId 对应的 file:// 存在 style.localUri（App 侧扩展键）。 */
  for (const component of project.design?.components ?? []) {
    const localUri = component?.style?.localUri;
    const imageId = component?.binding?.imageId;
    if (!localUri || !imageId) continue;
    if (String(imageId) === 'bgphoto') continue;
    const bytes = await bytesOf(String(localUri));
    if (bytes && bytes.length) pushExtra(String(imageId), String(localUri), bytes);
  }

  for (const extra of options.extraAssets ?? []) {
    if (!extra || !extra.id || !extra.bytes || !extra.bytes.length) continue;
    pushExtra(String(extra.id), '', extra.bytes, String(extra.ext || 'png'));
  }
  return buildProjectPackage(project, {
    targetId: options.targetId,
    name: options.name ?? project.name,
    author: options.author ?? '',
    extraAssets: extras,
    fonts: options.fonts ?? [],
    ...(options.previewPng ? {previewPng: options.previewPng} : null),
    ...(options.extraFiles ? {extraFiles: options.extraFiles} : null),
  });
}
