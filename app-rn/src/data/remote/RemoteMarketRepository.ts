import type {Design, DesignModel, DesignPackageInfo, DesignStats, MarketGroup} from '../../domain/types';
import type {ListParams, MarketRepository} from '../../domain/repository';
import {downloadBytesWithProgress} from '../local/downloadBytes';

export const API_BASE = 'https://pyyl.club';

/** FX-2678：安装次数公开聚合口（与首页排行榜同一份 /api/public/installcounts）。
 *  详情页/作者页共用同一份缓存，避免每次打开都重复请求。 */
let installCountsCache: {at: number; counts: Record<string, number>} | null = null;
let installCountsInflight: Promise<Record<string, number>> | null = null;
export async function fetchInstallCounts(force = false): Promise<Record<string, number>> {
  if (!force && installCountsCache && Date.now() - installCountsCache.at < 60_000) {
    return installCountsCache.counts;
  }
  if (!force && installCountsInflight) return installCountsInflight;
  const run: Promise<Record<string, number>> = (async () => {
    try {
      const res = await fetch(`${API_BASE}/api/public/installcounts`, {headers: {accept: 'application/json'}});
      if (!res.ok) throw new Error(`HTTP_${res.status}`);
      const body = (await res.json()) as Json;
      const raw = isObject(body?.counts) ? body.counts : {};
      const counts: Record<string, number> = {};
      for (const [key, value] of Object.entries(raw)) {
        const n = Number(value);
        if (key && Number.isFinite(n) && n > 0) counts[key] = n;
      }
      installCountsCache = {at: Date.now(), counts};
      return counts;
    } catch {
      return installCountsCache?.counts ?? {};
    } finally {
      installCountsInflight = null;
    }
  })();
  installCountsInflight = run;
  return run;
}

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

function pick(obj: Json, keys: string[]): unknown {
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null) return obj[k];
  }
  return undefined;
}

function str(v: unknown): string | undefined {
  if (typeof v === 'string' && v.trim()) return v.trim();
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return undefined;
}

function num(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) return Number(v);
  return undefined;
}

function bool(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v;
  if (v === 0 || v === 1) return Boolean(v);
  return undefined;
}

function paletteOf(v: unknown): [string, string] | undefined {
  if (Array.isArray(v) && v.length >= 2 && typeof v[0] === 'string' && typeof v[1] === 'string') {
    return [v[0], v[1]];
  }
  return undefined;
}

/** 在线 API 的 modelLabel（PACE 4 / VERTIX 2S…）→ App 内部 targetId。 */
const LABEL_TO_ID: Record<string, string> = {
  'PACE PRO': 'pace-pro',
  'PACE 4 PRO': 'pace-4-pro',
  'PACE 4': 'pace-4',
  'PACE 3': 'pace-3',
  NOMAD: 'nomad',
  'VERTIX 2': 'vertix-2',
  'VERTIX 2S': 'vertix-2s',
  'APEX 4': 'apex-4',
};

function targetIdOf(label: string, fallback = ''): string {
  return LABEL_TO_ID[label.toUpperCase()] ?? fallback;
}

function resolutionOf(text: unknown): {width: number; height: number} | null {
  const m = /^(\d{2,4})\s*[x×]\s*(\d{2,4})$/i.exec(String(text ?? '').trim());
  if (!m) return null;
  return {width: Number(m[1]), height: Number(m[2])};
}

/**
 * 容错归一化：缺字段不崩。
 * 线上真实字段：key / name / author / description / coverUrl / likeCount / memberCount /
 * modelCount / groupIds / models[{modelLabel, firmwareType, sharedResolution, installable}]。
 */
export function normalizeDesign(raw: unknown): Design | null {
  if (!isObject(raw)) return null;
  const id = str(pick(raw, ['id', 'designId', 'design_id', 'key']));
  const name = str(pick(raw, ['name', 'title', 'label']));
  if (!id || !name) return null;

  const stats: DesignStats = {};
  const nested = isObject(raw.stats) ? raw.stats : {};
  const likes = num(pick(raw, ['likeCount', 'likes'])) ?? num(nested.likes);
  const users = num(pick(raw, ['memberCount', 'users'])) ?? num(nested.users);
  const downloads = num(pick(raw, ['downloadCount', 'downloads'])) ?? num(nested.downloads);
  const installs = num(pick(raw, ['installCount', 'installs'])) ?? num(nested.installs);
  if (likes !== undefined) stats.likes = likes;
  if (users !== undefined) stats.users = users;
  if (downloads !== undefined) stats.downloads = downloads;
  if (installs !== undefined) stats.installs = installs;

  /* FX-2303：公开目录的「一作品多包」元数据（C-LINK 同形）。 */
  const packagesRaw = pick(raw, ['packages']);
  let packages: DesignPackageInfo[] | undefined;
  if (Array.isArray(packagesRaw)) {
    packages = packagesRaw.flatMap((p): DesignPackageInfo[] => {
      if (!isObject(p)) return [];
      const id = str(pick(p, ['id', 'packageId', 'package_id']));
      if (!id) return [];
      const pModelsRaw = pick(p, ['models']);
      const pModels = Array.isArray(pModelsRaw)
        ? pModelsRaw.flatMap(mm => {
            if (typeof mm === 'string') return [{targetId: mm}];
            if (!isObject(mm)) return [];
            const targetId = str(pick(mm, ['targetId', 'model', 'modelCode']));
            if (!targetId) return [];
            return [{
              targetId,
              label: str(pick(mm, ['label', 'modelLabel', 'name'])),
              modelCode: str(pick(mm, ['modelCode'])),
              firmwareType: str(pick(mm, ['firmwareType'])),
              resolution: str(pick(mm, ['resolution'])),
            }];
          })
        : undefined;
      return [{
        id,
        name: str(pick(p, ['name'])),
        format: str(pick(p, ['format'])),
        bytes: num(pick(p, ['bytes'])),
        sha256: str(pick(p, ['sha256'])),
        sourceResolution: str(pick(p, ['sourceResolution'])),
        models: pModels?.length ? pModels : undefined,
        createdAt: str(pick(p, ['createdAt'])),
      }];
    });
    if (!packages.length) packages = undefined;
  }

  const modelsRaw = pick(raw, ['models', 'targets']);
  let models: DesignModel[] | undefined;
  if (Array.isArray(modelsRaw)) {
    models = modelsRaw
      .map((m): DesignModel | null => {
        if (!isObject(m)) return null;
        const label = str(pick(m, ['modelLabel', 'label', 'name'])) ?? '';
        const firmware = str(pick(m, ['firmwareType', 'modelCode'])) ?? '';
        const res = resolutionOf(pick(m, ['sharedResolution', 'resolution']));
        const explicit = str(pick(m, ['targetId', 'model', 'id']));
        const targetId = targetIdOf(label, explicit ? targetIdOf(explicit, explicit.toLowerCase() === explicit ? explicit : '') : '');
        if (!targetId) return null;
        return {
          id: targetId,
          targetId,
          label: label || targetId,
          width: res?.width ?? 466,
          height: res?.height ?? 466,
          installable: bool(pick(m, ['installable'])) ?? true,
          hasAod: undefined,
        };
      })
      .filter((m): m is DesignModel => m !== null);
    // 同一款作品可能有多条同机型（共享机型），只留一条
    const seen = new Set<string>();
    models = models.filter(m => (seen.has(m.targetId) ? false : (seen.add(m.targetId), true)));
    if (!models.length) models = undefined;
  }
  /* 只有 packages 声明了机型时，也从包里推导 models（否则 App 详情拿不到机型列表）。 */
  if ((!models || !models.length) && packages?.length) {
    const derived: DesignModel[] = [];
    const seen = new Set<string>();
    for (const p of packages) {
      for (const m of p.models || []) {
        const id = String(m.targetId || '').toLowerCase();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const res = resolutionOf(m.resolution);
        derived.push({
          id,
          targetId: id,
          label: m.label || m.firmwareType || id,
          width: res?.width ?? 466,
          height: res?.height ?? 466,
          installable: true,
        });
      }
    }
    if (derived.length) models = derived;
  }

  const cover = str(pick(raw, ['coverUrl', 'cover', 'cover_url']));
  const coverUrl = cover && cover.startsWith('/') ? `${API_BASE}${cover}` : cover;
  const tags = pick(raw, ['tags']);
  const groups = pick(raw, ['groupIds', 'group_ids', 'groups']);
  const authorSlugsRaw = pick(raw, ['authorSlugs', 'author_slugs']);
  const authorsRaw = pick(raw, ['authors']);
  const authors: NonNullable<Design['authors']> | undefined = Array.isArray(authorsRaw)
    ? authorsRaw.flatMap(a => {
        if (!isObject(a)) return [];
        const name = str(pick(a, ['name', 'displayName']));
        if (!name) return [];
        return [
          {
            name,
            slug: str(pick(a, ['slug', 'handle'])),
            avatarUrl: str(pick(a, ['avatarUrl', 'avatar'])),
            verified: bool(pick(a, ['verified'])),
          },
        ];
      })
    : undefined;
  const packageBytes = num(pick(raw, ['packageBytes', 'package_bytes']));
  const binTargetsRaw = pick(raw, ['binTargets', 'targetIds']);
  const binTargets = Array.isArray(binTargetsRaw) ? binTargetsRaw.map(x => String(x)).filter(Boolean) : undefined;
  const rawMode = str(pick(raw, ['installMode', 'install_mode']));
  const installMode = rawMode === 'zip' || rawMode === 'legacy-bin' || rawMode === 'none' ? rawMode : undefined;
  /* FX-2331：老架构标记以服务端 legacyArch 为准；老缓存没有该字段时按 source/madeVia 兜底。 */
  const rawLegacyArch = bool(pick(raw, ['legacyArch', 'legacy_arch']));
  const rawSource = str(pick(raw, ['source', 'sourceKind']));
  const rawMadeVia = str(pick(raw, ['madeVia', 'made_via']));
  const legacyArch =
    rawLegacyArch !== undefined
      ? rawLegacyArch
      : rawSource || rawMadeVia
        ? rawSource !== 'binwork' || rawMadeVia !== 'app'
        : undefined;
  const rawNumId = pick(raw, ['numId', 'num_id', 'workId']);
  const numId = typeof rawNumId === 'number' && Number.isFinite(rawNumId)
    ? rawNumId
    : typeof rawNumId === 'string' && rawNumId.trim()
      ? rawNumId.trim()
      : undefined;

  return {
    id,
    key: str(pick(raw, ['key', 'slug'])),
    name,
    author: str(pick(raw, ['author', 'authorName', 'author_name'])) ?? '未署名',
    authorSlug: str(pick(raw, ['authorSlug', 'author_slug'])),
    authorSlugs: Array.isArray(authorSlugsRaw)
      ? authorSlugsRaw.map(x => String(x)).filter(Boolean)
      : undefined,
    authors,
    authorVerified: bool(pick(raw, ['authorVerified', 'author_verified'])),
    featured: bool(pick(raw, ['featured'])) ?? false,
    featuredAt: str(pick(raw, ['featuredAt', 'featured_at'])),
    coverUrl,
    animationUrl: str(pick(raw, ['animationUrl', 'animation_url'])),
    palette: paletteOf(raw.palette),
    summary: str(pick(raw, ['description', 'summary', 'intro'])),
    models,
    stats: Object.keys(stats).length ? stats : undefined,
    binTargets,
    tags: Array.isArray(tags) ? tags.filter((t): t is string => typeof t === 'string') : undefined,
    groupIds: Array.isArray(groups)
      ? groups.filter((t): t is string => typeof t === 'string')
      : typeof groups === 'string'
      ? [groups]
      : undefined,
    createdAt: str(pick(raw, ['createdAt', 'created_at'])),
    updatedAt: str(pick(raw, ['updatedAt', 'updated_at'])),
    listedAt: str(pick(raw, ['listedAt', 'listed_at'])),
    numId,
    hasPackage: packageBytes !== undefined ? packageBytes > 0 : bool(pick(raw, ['hasPackage'])),
    packageBytes,
    packageSha256: str(pick(raw, ['packageSha256', 'sha256'])),
    installMode,
    legacyArch,
    packages,
    hasPackages: bool(pick(raw, ['hasPackages'])) ?? Boolean(packages?.length),
  };
}

function itemsOf(json: unknown): {items: unknown[]; total?: number; groups?: unknown[]} {
  if (Array.isArray(json)) return {items: json};
  if (!isObject(json)) return {items: []};
  const container = isObject(json.data) ? json.data : json;
  const list = pick(container, ['items', 'designs', 'list', 'rows']);
  const total = num(pick(container, ['total', 'count', 'totalCount']));
  const groups = pick(container, ['groups', 'collections']);
  return {items: Array.isArray(list) ? list : [], total, groups: Array.isArray(groups) ? groups : undefined};
}

function groupOf(raw: unknown): MarketGroup | null {
  if (!isObject(raw)) return null;
  const id = str(pick(raw, ['id', 'groupId', 'slug']));
  const name = str(pick(raw, ['name', 'title']));
  if (!id || !name) return null;
  const keys = pick(raw, ['keys', 'designKeys', 'members']);
  return {
    id,
    name,
    coverUrl: str(pick(raw, ['coverUrl', 'cover'])),
    count: num(pick(raw, ['count', 'total'])) ?? (Array.isArray(keys) ? keys.length : 0),
    description: str(pick(raw, ['description', 'note'])),
    keys: Array.isArray(keys) ? keys.map(x => (typeof x === 'string' ? x : String((x as Json)?.key ?? ''))).filter(Boolean) : undefined,
  };
}

async function getJson(path: string, timeoutMs = 10000): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      headers: {Accept: 'application/json'},
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`服务端返回 ${res.status}`);
    return (await res.json()) as unknown;
  } finally {
    clearTimeout(timer);
  }
}

/** 真实数据源：pyyl.club。服务端只支持 limit/offset，搜索与合集筛选在本地做。 */
export class RemoteMarketRepository implements MarketRepository {
  private allCache: {at: number; items: Design[]} | null = null;
  private groupsCache: {at: number; items: MarketGroup[]} | null = null;

  /** 下拉刷新 / 后台上架后强制重取。 */
  clearCache(): void {
    this.allCache = null;
    this.groupsCache = null;
  }

  private async loadAll(): Promise<Design[]> {
    if (this.allCache && Date.now() - this.allCache.at < 60_000) return this.allCache.items;
    /* FX-2218：`/api/public/catalog` = 网站作品 ∪ App 工程的同一份目录，
       所以 App 上看到的就是网页上那些表盘（每条还带 installMode：zip / legacy-bin / none）。
       读不到再退回新后台的 BIN 作品清单，保证首页不白。 */
    let items: unknown[] = [];
    let groups: unknown[] = [];
    try {
      /* 唯一目录：云端 catalog（后台有什么，这里就有什么）。 */
      const json = await getJson('/api/public/catalog?limit=500&offset=0');
      const parsed = itemsOf(json);
      items = parsed.items;
      groups = parsed.groups ?? [];
    } catch {
      /* 旧接口保留一个版本做兼容，catalog 不可用时才回退。 */
      const json = await getJson('/api/public/bin-works?limit=500&offset=0');
      const parsed = itemsOf(json);
      items = parsed.items;
      groups = parsed.groups ?? [];
    }
    const out = items.map(normalizeDesign).filter((d): d is Design => d !== null);
    this.allCache = {at: Date.now(), items: out};
    this.groupsCache = {at: Date.now(), items: groups.map(groupOf).filter((g): g is MarketGroup => g !== null)};
    return out;
  }

  async listDesigns(p: ListParams): Promise<{items: Design[]; total: number}> {
    /* FX-2218：目录和服务端 `/api/public/catalog` 同一份（网站作品 ∪ App 工程）；
       安装口径见 docs/ZIP-FIRST-DISTRIBUTION.md —— 拉 ZIP、本机编译，BIN 不是默认产物。 */
    const all = await this.loadAll();
    const q = (p.q ?? '').trim().toLowerCase();
    const filtered = all.filter(d => {
      if (p.groupId && !(d.groupIds ?? []).includes(p.groupId)) return false;
      if (!q) return true;
      return (
        d.name.toLowerCase().includes(q) ||
        (d.author ?? '').toLowerCase().includes(q) ||
        (d.tags ?? []).some(t => t.toLowerCase().includes(q)) ||
        (d.numId !== undefined && String(d.numId) === q) ||
        String(d.key ?? '').toLowerCase().includes(q)
      );
    });
    return {items: filtered.slice(p.offset, p.offset + p.limit), total: filtered.length};
  }

  async getDesign(id: string, opts?: {fresh?: boolean}): Promise<Design | null> {
    /* FX-2172：详情先用已有目录**立刻**显示（哪怕缓存已过期），
       过期就后台刷新 —— 用户从瀑布流点进来不该等一次 500 条的整表重拉。 */
    const cached = this.allCache?.items.find(d => d.id === id || d.key === id);
    /* FX-2288（站长：App 与网页两端数据必须完全一致）：
       详情页带 fresh 打开时，按 key 向服务端同一份公开目录（designs ∪ binWorks）核一次当前状态：
       · 200 ⇒ 用最新元数据（上传时间/更新时间/ID 与网页同一份），并回写目录缓存；
       · 404 ⇒ 服务端说它已下架/不存在 ⇒ 从缓存剔除、App 也如实报没有（不再出现 App 能看、网页说已下架）；
       · 网络失败 ⇒ 回退本地缓存，不把断网误判成下架。 */
    if (opts?.fresh) {
      const probeKey = cached?.key || cached?.id || id;
      try {
        const res = await fetch(`${API_BASE}/api/public/catalog/work?key=${encodeURIComponent(probeKey)}`, {
          headers: {Accept: 'application/json'},
        });
        if (res.status === 404) {
          /* 2026-12-15（站长：瀑布流点进去全部「没有找到这款表盘」，网页却有）：
             `/catalog/work` 单条查不到（或云端还是旧版只查 binWorks）时，不能直接判死 ——
             再走**与瀑布流/网页同一份** `/api/public/catalog` 列表找一次；找到就用它。
             列表也确认没有（真下架）才从缓存剔除并返回 null；列表网络失败则保留缓存。 */
          let confirmedMissing = false;
          try {
            const listJson = await getJson('/api/public/catalog?limit=500&offset=0');
            const list = itemsOf(listJson).items.map(normalizeDesign).filter((d): d is Design => d !== null);
            const hit = list.find(d =>
              d.id === id || d.key === id || d.key === probeKey || d.id === probeKey,
            );
            if (hit) {
              this.allCache = {at: Date.now(), items: list};
              return hit;
            }
            confirmedMissing = true;
          } catch {
            /* 列表也拉不到：按网络失败处理，下面回退缓存，不误杀本地能看的表盘 */
          }
          if (confirmedMissing) {
            if (this.allCache) {
              this.allCache = {
                at: this.allCache.at,
                items: this.allCache.items.filter(d => d.id !== id && d.key !== id && d.key !== probeKey),
              };
            }
            return null;
          }
        } else if (res.ok) {
          const json = (await res.json()) as Json;
          const fresh = normalizeDesign(json?.item ?? json);
          if (fresh) {
            if (this.allCache) {
              const items = this.allCache.items;
              const hit = items.findIndex(d => d.id === id || d.key === id || d.id === fresh.id || (fresh.key && d.key === fresh.key));
              if (hit >= 0) items[hit] = fresh;
              else items.unshift(fresh);
            }
            return fresh;
          }
        }
      } catch {
        /* 断网/超时：继续用缓存（离线中心需要还能看已缓存内容） */
      }
    }
    if (cached) {
      if (Date.now() - (this.allCache?.at ?? 0) >= 60_000) void this.loadAll().catch(() => {});
      return cached;
    }
    const all = await this.loadAll();
    return all.find(d => d.id === id || d.key === id) ?? null;
  }

  async getGroups(): Promise<MarketGroup[]> {
    await this.loadAll();
    return this.groupsCache?.items ?? [];
  }

  /** 服务器设计包：/api/public/design-package?key=…（ZIP，本机按机型重编）。 */
  async getPackage(designId: string): Promise<ArrayBuffer | null> {
    const out = await downloadBytesWithProgress(
      `${API_BASE}/api/public/design-package?key=${encodeURIComponent(designId)}`,
      {label: '正在下载表盘…'},
    );
    if (!out.ok || !out.bytes) return null;
    return out.bytes.buffer.slice(out.bytes.byteOffset, out.bytes.byteOffset + out.bytes.byteLength) as ArrayBuffer;
  }
}
