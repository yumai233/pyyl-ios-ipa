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

const DEBOUNCE_MS = 250;

/**
 * 分页 + 搜索防抖（250ms）+ 错误/重试 的唯一列表逻辑。
 *
 * 2026-12-15（站长：搜索切换卡顿/结果不对）：以前用一个布尔闸门直接挡掉请求 ——
 * 搜索词/筛选一变，若上一单还在路上，新单被丢掉且不会补发（列表停在旧结果，
 * 看起来就是「切换很卡、搜了没反应」）。现在用请求序号丢弃过期响应：新搜索
 * 立即发；旧响应回来发现序号过期直接忽略；加载更多也不再阻塞新搜索。
 * 另外已经有列表时不闪骨架（避免每次输入都白屏一下）。
 */
export function useDesignList({repo, pageSize = 8, q, groupId, enabled = true}: Params): ListState {
  const [items, setItems] = useState<Design[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [debouncedQ, setDebouncedQ] = useState(q);
  const offset = useRef(0);
  const seq = useRef(0);
  const loadingMoreRef = useRef(false);
  const itemsRef = useRef<Design[]>([]);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQ(q), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [q]);

  const load = useCallback(
    async (reset: boolean) => {
      if (!enabled) return;
      if (!reset && loadingMoreRef.current) return;
      const mySeq = reset ? ++seq.current : seq.current;
      if (reset) {
        setError(null);
        /* 已有结果时不清空列表：输入/切词不再白屏闪骨架；首次加载才显示 loading。 */
        if (!itemsRef.current.length) setLoading(true);
        /* 2026-12-18：新一轮刷新/搜索开始时清掉上一轮「加载更多」的锁 ——
           旧代码里在途的 loadMore 回来发现序号过期，finally 不执行清理，loadingMoreRef 永远是 true，
           之后所有 loadMore 都被挡在门口（表现就是「加载更多点了没反应」）。 */
        loadingMoreRef.current = false;
        setLoadingMore(false);
      } else {
        loadingMoreRef.current = true;
        setLoadingMore(true);
      }
      try {
        const res = await repo.listDesigns({
          offset: reset ? 0 : offset.current,
          limit: pageSize,
          q: debouncedQ?.trim() || undefined,
          groupId,
        });
        /* 过期响应（期间又搜了新词 / 刷新）直接丢弃，不覆盖新结果。 */
        if (mySeq !== seq.current) return;
        offset.current = (reset ? 0 : offset.current) + res.items.length;
        setTotal(res.total);
        setItems(prev => (reset ? res.items : [...prev, ...res.items]));
      } catch (e) {
        if (mySeq !== seq.current) return;
        setError(e instanceof Error ? e.message : '加载失败');
        if (reset) {
          offset.current = 0;
          setItems([]);
        }
      } finally {
        if (mySeq === seq.current) {
          setLoading(false);
          setLoadingMore(false);
          loadingMoreRef.current = false;
        }
      }
    },
    [repo, pageSize, debouncedQ, groupId, enabled],
  );

  useEffect(() => {
    if (!enabled) return;
    offset.current = 0;
    void load(true);
    // tick 用来手动触发刷新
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
