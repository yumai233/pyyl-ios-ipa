import {useCallback, useEffect, useRef, useState} from 'react';
import type {Design} from '../../domain/types';
import type {MarketRepository} from '../../domain/repository';

type Params = {
  repo: MarketRepository;
  pageSize?: number;
  q?: string;
  groupId?: string;
  enabled?: boolean;
};

export type ListState = {
  items: Design[];
  total: number;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  reload: () => void;
  loadMore: () => void;
  hasMore: boolean;
};

const DEBOUNCE_MS = 300;

/** 分页 + 搜索（300ms 防抖）+ 错误/重试 的唯一列表逻辑。 */
export function useDesignList({repo, pageSize = 8, q, groupId, enabled = true}: Params): ListState {
  const [items, setItems] = useState<Design[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [debouncedQ, setDebouncedQ] = useState(q);
  const offset = useRef(0);
  const inFlight = useRef(false);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQ(q), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [q]);

  const load = useCallback(
    async (reset: boolean) => {
      if (!enabled || inFlight.current) return;
      inFlight.current = true;
      if (reset) {
        setLoading(true);
        setError(null);
      } else {
        setLoadingMore(true);
      }
      try {
        const res = await repo.listDesigns({
          offset: reset ? 0 : offset.current,
          limit: pageSize,
          q: debouncedQ?.trim() || undefined,
          groupId,
        });
        offset.current = (reset ? 0 : offset.current) + res.items.length;
        setTotal(res.total);
        setItems(prev => (reset ? res.items : [...prev, ...res.items]));
      } catch (e) {
        setError(e instanceof Error ? e.message : '请求失败');
        if (reset) setItems([]);
      } finally {
        inFlight.current = false;
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [repo, pageSize, debouncedQ, groupId, enabled],
  );

  useEffect(() => {
    if (!enabled) return;
    offset.current = 0;
    void load(true);
    // tick 用来手动重试
  }, [load, enabled, tick]);

  const reload = useCallback(() => {
    offset.current = 0;
    setTick(t => t + 1);
  }, []);

  const loadMore = useCallback(() => {
    if (loading || loadingMore || items.length >= total) return;
    void load(false);
  }, [load, loading, loadingMore, items.length, total]);

  return {
    items,
    total,
    loading,
    loadingMore,
    error,
    reload,
    loadMore,
    hasMore: items.length < total,
  };
}
