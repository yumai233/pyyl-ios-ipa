/**
 * officialTemplates.ts — 官方模板 / 官方表盘（与网页端同一个服务端目录）
 *
 * 网页的「从模板开始」来自 `/api/editor/official-faces`（服务端用本站 COROS 会话查询官方目录），
 * 预览与导入同源代理，都需要登录会员：
 *   GET  /api/editor/official-faces?model=&catalog=editable|official
 *   GET  /api/editor/official-face-preview?model=&catalog=&key=
 *   POST /api/editor/official-face-import {model,catalog,key}
 *
 * 导入返回的是**内核 design** + 原始素材（sourceFiles 的 dataUrl），
 * 所以 App 侧可以直接落成工程条目，不需要 zlib 解析 ZIP。
 */
import {accountCall, accountGetImageUri} from '../../web/account/client';
import {entriesFromSourceFiles} from './officialEntries';
import {kv} from '../local/kv';

export type OfficialCatalog = 'editable' | 'official';

export type OfficialTemplate = {
  key: string;
  name: string;
  themeLabel: string;
  resolution: string | null;
  templateId: string | null;
  previewPath: string | null;
};

export type OfficialListResult =
  | {ok: true; items: OfficialTemplate[]; label: string; cached?: boolean}
  | {ok: false; code: string; message: string; needLogin: boolean};

export {entriesFromSourceFiles};

export async function listOfficialTemplates(
  model: string,
  catalog: OfficialCatalog = 'editable',
): Promise<OfficialListResult> {
  const cacheKey = `official:templates:${model}:${catalog}`;
  const res = await accountCall(
    'GET',
    `/api/editor/official-faces?model=${encodeURIComponent(model)}&catalog=${catalog}`,
    undefined,
    30000,
  );
  if (res.status !== 200 || res.body?.ok !== true) {
    /* 登录失效 / 断网：回到上一次缓存（C-LINK：目录先给，真要导入再要求登录）。 */
    const cached = await kv.get<{at: number; label: string; items: OfficialTemplate[]}>(cacheKey).catch(() => null);
    if (cached?.items?.length) {
      return {ok: true, items: cached.items, label: cached.label, cached: true};
    }
    return {
      ok: false,
      code: String(res.body?.code ?? `HTTP_${res.status}`),
      message: String(res.body?.message ?? '官方模板没读出来'),
      needLogin: res.status === 401 || res.status === 403,
    };
  }
  const items = Array.isArray(res.body.items) ? (res.body.items as Record<string, unknown>[]) : [];
  const result: OfficialListResult = {
    ok: true,
    label: String(res.body.label ?? ''),
    items: items.map(item => ({
      key: String(item.key ?? ''),
      name: String(item.name ?? '官方模板'),
      themeLabel: String(item.themeLabel ?? ''),
      resolution: item.resolution ? String(item.resolution) : null,
      templateId: item.templateId ? String(item.templateId) : null,
      previewPath: item.previewUrl ? String(item.previewUrl) : null,
    })),
  };
  await kv.set(cacheKey, {at: Date.now(), ...result}).catch(() => {});
  return result;
}

export async function previewOf(item: OfficialTemplate): Promise<string> {
  if (!item.previewPath) return '';
  /* FX-2237f：预览落成 file://（不再把 base64 放 state；横向列表几十张也不会爆内存）。 */
  return accountGetImageUri(item.previewPath);
}

export type OfficialImportResult =
  | {
      ok: true;
      name: string;
      design: Record<string, any>;
      entries: {path: string; data: Uint8Array}[];
      warnings: string[];
    }
  | {ok: false; code: string; message: string; needLogin: boolean};

export async function importOfficialTemplate(
  model: string,
  key: string,
  catalog: OfficialCatalog = 'editable',
): Promise<OfficialImportResult> {
  const res = await accountCall(
    'POST',
    '/api/editor/official-face-import',
    {model, catalog, key},
    180000,
  );
  if (res.status !== 200 || res.body?.ok !== true) {
    return {
      ok: false,
      code: String(res.body?.code ?? `HTTP_${res.status}`),
      message: String(res.body?.message ?? '官方模板没打开'),
      needLogin: res.status === 401 || res.status === 403,
    };
  }
  const design = (res.body.design ?? {}) as Record<string, any>;
  const meta = (res.body.meta ?? {}) as Record<string, any>;
  const size = Number(meta.sourceScreen) || 390;
  const dir = String(design.importMeta?.sourceDir || meta.sourceDir || `watchface_${size}x${size}`);
  const background = res.body.background as {dataUrl?: string} | null | undefined;
  const withBackground = background?.dataUrl
    ? {...design, background: {...(design.background ?? {}), dataUri: background.dataUrl}}
    : design;
  return {
    ok: true,
    name: String(res.body.name ?? '官方模板'),
    design: withBackground,
    entries: entriesFromSourceFiles(res.body.sourceFiles as any[], dir),
    warnings: Array.isArray(res.body.warnings) ? res.body.warnings.map(String) : [],
  };
}
