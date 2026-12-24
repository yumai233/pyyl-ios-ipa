import React, {createContext, useCallback, useContext, useEffect, useMemo, useRef, useState} from 'react';
import {AppState} from 'react-native';
import type {Design} from '../../domain/types';
import type {DataSourceKind, MarketRepository} from '../../domain/repository';
import {RemoteMarketRepository, API_BASE} from '../../data/remote/RemoteMarketRepository';
import {readCacheAny, writeCache} from '../../data/local/cache';

type Ctx = {
  repo: MarketRepository;
  kind: DataSourceKind;
  /** 示例数据（Mock / fixtures）必须让用户看得见。 */
  isExample: boolean;
  offline: boolean;
  booting: boolean;
  lastSyncAt: number | null;
  refreshSource: () => Promise<void>;
  noteOnline: () => void;
  firstPage: Design[];
  setFirstPage: (items: Design[]) => void;
};

const DataSourceContext = createContext<Ctx | null>(null);

/* v2：只缓存后台 BIN 表盘；旧版本缓存里可能有示例数据，不能再用。 */
const CACHE_KEY = 'market:first-page:v2-bin';
const PROBE_TIMEOUT = 5000;

async function probeOnce(): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT);
  try {
    const res = await fetch(`${API_BASE}/api/public/catalog?limit=1`, {
      method: 'GET',
      headers: {Accept: 'application/json'},
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 启动探测重试一次：手机刚冷启动时首个请求经常被 DNS / 省电策略拖过 5 秒，
 * 只探一次会把「有网」误判成「离线」，而且整轮都停在离线页。
 */
async function probeOnline(): Promise<boolean> {
  if (await probeOnce()) return true;
  await new Promise<void>(r => setTimeout(r, 800));
  return probeOnce();
}

/**
 * 启动时决定数据源（PROMPT 02 的判断顺序）：
 * __DEV__ / 无网 → 先读缓存，缓存空用 fixtures；有网 → Remote，失败回落缓存，再失败回落 fixtures。
 */
export function DataSourceProvider({children}: {children: React.ReactNode}) {
  const remote = useMemo(() => new RemoteMarketRepository(), []);
  const [kind, setKind] = useState<DataSourceKind>('remote');
  const [offline, setOffline] = useState(false);
  const [booting, setBooting] = useState(true);
  const [firstPage, setFirstPage] = useState<Design[]>([]);
  const [lastSyncAt, setLastSyncAt] = useState<number | null>(null);
  const mounted = useRef(true);

  const boot = useCallback(async () => {
    setBooting(true);
    const cached = await readCacheAny<Design[]>(CACHE_KEY);

    const online = await probeOnline();
    if (!mounted.current) return;
    if (!online) {
      setKind(cached ? 'cache' : 'remote');
      setOffline(true);
      setFirstPage(cached?.value ?? []);
      setLastSyncAt(cached?.at ?? null);
      setBooting(false);
      return;
    }

    setOffline(false);
    try {
      const page = await remote.listDesigns({offset: 0, limit: 12});
      if (!mounted.current) return;
      setKind('remote');
      setFirstPage(page.items);
      setLastSyncAt(Date.now());
      await writeCache(CACHE_KEY, page.items);
    } catch {
      setKind(cached ? 'cache' : 'remote');
      setFirstPage(cached?.value ?? []);
      setLastSyncAt(cached?.at ?? null);
    } finally {
      if (mounted.current) setBooting(false);
    }
  }, [remote]);

  useEffect(() => {
    mounted.current = true;
    void boot();
    return () => {
      mounted.current = false;
    };
  }, [boot]);

  const refreshSource = useCallback(async () => {
    remote.clearCache();
    await boot();
  }, [boot, remote]);

  /* 启动探测两次都失败（冷启动网络/DNS 慢）时 offline 会保持到下次 boot；
     任何一次真实网络请求成功、或 App 回到前台重新探测成功，都应立即解除离线态。 */
  const noteOnline = useCallback(() => {
    if (mounted.current) setOffline(false);
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state !== 'active') return;
      void probeOnline().then(online => {
        if (mounted.current && online) setOffline(false);
      });
    });
    return () => sub.remove();
  }, []);

  const value = useMemo<Ctx>(
    () => ({
      repo: remote,
      kind,
      isExample: false,
      offline,
      booting,
      lastSyncAt,
      refreshSource,
      noteOnline,
      firstPage,
      setFirstPage,
    }),
    [remote, kind, offline, booting, lastSyncAt, refreshSource, noteOnline, firstPage],
  );

  return <DataSourceContext.Provider value={value}>{children}</DataSourceContext.Provider>;
}

export function useDataSource(): Ctx {
  const ctx = useContext(DataSourceContext);
  if (!ctx) throw new Error('useDataSource 必须在 DataSourceProvider 内使用');
  return ctx;
}
