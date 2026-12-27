import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Keyboard, Pressable as RNPressable, RefreshControl, ScrollView, StyleSheet, TextInput, View, useWindowDimensions} from 'react-native';
import {BlurView} from '@react-native-community/blur';
import {isIOS} from '../../design/platform';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import Animated, {useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import {colors, radius, shadow, space} from '../../design/tokens';
import {dur, motionMs} from '../../design/motion';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Icon, type IconName} from '../../ui/Icon';
import {useSafeNavigation as useNavigation} from '../../app/navigation/useSafeNavigation';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import type {RootStackParamList} from '../../app/navigation/types';
import {CardSkeleton} from '../../ui/CardSkeleton';
import {gridCardWidth} from '../../ui/cardGeometry';
import {LoadHelpActions} from '../../ui/LoadHelpActions';
import {EmptyState} from '../../ui/EmptyState';
import {Button} from '../../ui/Button';
import {Sheet} from '../../ui/Sheet';
import {DynamicBrand} from '../../ui/DynamicBrand';
import {TopBarBackdrop} from '../../ui/TopBarBackdrop';
import {useToast} from '../../ui/Toast';
import {openLoginPrompt} from '../../app/loginPrompt';
import {accountCall} from '../../web/account/client';
import {useSiteConfig} from '../../app/providers/SiteConfigProvider';
import {useAccount} from '../../app/providers/AccountProvider';
import {WATCH_TARGETS} from '../../domain/fixtures';
import {communityPublishAction} from '../../../../src/shared/CommunityPublish.mjs';
import {COMMUNITY_DISABLED_MESSAGE, COMMUNITY_TEMPORARILY_DISABLED} from '../../../../src/shared/CommunityAvailability.mjs';

const API = 'https://pyyl.club';
/* 2026-12-25 站长：App 社区从头来 —— 清空网页端旧数据，只展示此后在后台审核通过的新条目。 */
const APP_COMMUNITY_EPOCH = '2026-12-24T20:21:00.000Z';
function isAfterAppEpoch(it: any): boolean {
  const t = Date.parse(String(it?.createdAt ?? ''));
  return Number.isFinite(t) && t >= Date.parse(APP_COMMUNITY_EPOCH);
}
type Tab = 'wishes' | 'bugs' | 'suggestions';
type Filter = 'latest' | 'want' | 'unwant';

type Wish = {
  id: string;
  title: string;
  body: string;
  votes: number;
  createdAt: string;
  reviewStatus?: string;
  status?: string;
  statusLabel?: string;
  plan?: boolean;
};

type Entry = {
  id: string;
  title: string;
  body: string;
  votes: number;
  createdAt: string;
  status?: string;
  statusLabel?: string;
  plan?: boolean;
};

/* 2026-12-23：前端兜底同一把公开尺子 —— 后台接口万一漏出一条未审/未公开的，也不上屏。
   心愿只认 reviewStatus=approved；Bug 按现有公示口径（通过 + 已回应驳回）；建议只认 approved。 */
function isPublicCommunityItem(tab: Tab, it: any): boolean {
  const status = String(it?.status ?? '');
  if (tab === 'wishes') return String(it?.reviewStatus ?? '') === 'approved';
  if (tab === 'bugs') return status === 'approved' || status === 'rejected';
  return status === 'approved';
}

async function getJson(path: string): Promise<{status: number; body: any}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(API + path, {
      headers: {accept: 'application/json', 'X-App-Client': 'pyyl-app'},
      signal: controller.signal,
    });
    const body = await res.json().catch(() => ({}));
    return {status: res.status, body};
  } finally {
    clearTimeout(timer);
  }
}

function toEntry(it: any, i: number): Entry {
  const title = String(it?.title ?? it?.name ?? it?.content ?? it?.text ?? '未命名');
  const body = String(it?.body ?? it?.content ?? '');
  return {
    id: String(it?.id ?? it?.key ?? i),
    title,
    body: body && body !== title ? body : '',
    votes: Number(it?.votes ?? it?.up ?? 0) || 0,
    createdAt: String(it?.createdAt ?? ''),
    status: it?.status ? String(it.status) : '',
    statusLabel: it?.statusLabel ? String(it.statusLabel) : it?.plan ? '投票候选' : '',
    plan: it?.plan === true,
  };
}

const dateText = (iso: string) => {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const TABS: {id: Tab; label: string; icon: IconName}[] = [
  {id: 'wishes', label: '心愿', icon: 'heart'},
  {id: 'bugs', label: 'Bug', icon: 'info'},
  {id: 'suggestions', label: '建议', icon: 'text'},
];

const FILTERS: {id: Filter; label: string}[] = [
  {id: 'latest', label: '最新'},
  {id: 'want', label: '想要'},
  {id: 'unwant', label: '不想要'},
];

/* FX-2790（站长 2026-12-28）：社区功能暂时禁用 —— 点底栏「社区」只看到一层模糊遮罩 +
   一句「社区功能暂时未开放」，不再露出任何分类 tab / 列表 / 写入口。
   恢复时改 src/shared/CommunityAvailability.mjs 里的开关即可。 */
function CommunityLockedScreen() {
  const insets = useSafeAreaInsets();
  return (
    <View style={styles.root}>
      <TopBarBackdrop height={insets.top + 90} />
      <View style={styles.lockedWrap}>
        <View pointerEvents="none" style={styles.lockedBackdrop}>
          {isIOS ? (
            <BlurView
              pointerEvents="none"
              style={StyleSheet.absoluteFill}
              blurType="dark"
              blurAmount={22}
              reducedTransparencyFallbackColor="rgba(10,11,14,0.94)"
            />
          ) : (
            /* 安卓不使用不稳定的原生 BlurView：用半透明深色遮罩 + 柔化光斑模拟磨砂，
               稳定不白屏、不卡顿。 */
            <>
              <View style={[styles.lockedGlow, {top: '16%', left: '-12%', backgroundColor: 'rgba(255,255,255,0.07)'}]} />
              <View style={[styles.lockedGlow, {bottom: '12%', right: '-18%', backgroundColor: 'rgba(255,255,255,0.05)'}]} />
              <View style={styles.lockedScrim} />
            </>
          )}
          <View style={styles.lockedGhostTop} />
          <View style={styles.lockedGhostRow}>
            <View style={styles.lockedGhostCard} />
            <View style={styles.lockedGhostCard} />
          </View>
          <View style={styles.lockedScrim} />
        </View>
        <Text variant="headline" weight="700" align="center" style={styles.lockedText}>
          {COMMUNITY_DISABLED_MESSAGE}
        </Text>
      </View>
    </View>
  );
}

export function EngageScreen() {
  if (COMMUNITY_TEMPORARILY_DISABLED) return <CommunityLockedScreen />;
  return <EngageScreenLive />;
}

function EngageScreenLive() {
  const insets = useSafeAreaInsets();
  const nav = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const {width: windowWidth} = useWindowDimensions();
  const site = useSiteConfig();
  const account = useAccount();
  const toast = useToast();
  const [tab, setTab] = useState<Tab>('wishes');
  const [filter, setFilter] = useState<Filter>('latest');
  const [wishes, setWishes] = useState<Wish[]>([]);
  const [bugs, setBugs] = useState<Entry[]>([]);
  const [suggestions, setSuggestions] = useState<Entry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [closed, setClosed] = useState<Record<Tab, string>>({wishes: '', bugs: '', suggestions: ''});
  const [query, setQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  /* FX-2698：列表顺序来自快照；点赞只改票数，不立刻重排（下拉刷新 / 切换分类 / 切换排序 / 重进才重新拍快照）。 */
  const [sortEpoch, setSortEpoch] = useState(0);
  const [orderMap, setOrderMap] = useState<Record<string, {votes: number; createdAt: string}>>({});
  const rawListRef = useRef<Entry[]>([]);
  const voteBusyRef = useRef<Record<string, boolean>>({});
  const [writeVisible, setWriteVisible] = useState(false);
  const [writeTitle, setWriteTitle] = useState('');
  const [writeBody, setWriteBody] = useState('');
  const [sending, setSending] = useState(false);
  /* 2026-12-25：成功提示要等提交卡片自然落下去之后再由全局 Toast 显示，
     否则 Toast 在原生 Modal 下方被面板压住，用户看不到“提交成功”。 */
  const pendingSuccessRef = useRef('');
  const [myVotes, setMyVotes] = useState<Record<string, string>>({});
  const [device, setDevice] = useState(WATCH_TARGETS[0]?.label || 'PACE 4');

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    const results = await Promise.allSettled([
      getJson('/api/public/wishes'),
      getJson('/api/public/bugs'),
      getJson('/api/public/suggestions'),
    ]);
    const nextClosed: Record<Tab, string> = {wishes: '', bugs: '', suggestions: ''};
    const rejected: string[] = [];
    const apply = (r: PromiseSettledResult<{status: number; body: any}>, tab: Tab, setList: (v: any[]) => void) => {
      if (r.status === 'rejected') {
        rejected.push(r.reason instanceof Error ? r.reason.message : String(r.reason));
        return;
      }
      const {status, body} = r.value;
      /* 能力关闭 / 暂未开放 = 一个干净的“空”状态，不是整页 403。 */
      if (body?.disabled === true || status === 403) {
        nextClosed[tab] = String(body?.message || '这个功能目前暂未开放，请稍后再试。');
        setList([]);
        return;
      }
      if (status !== 200 || body?.ok === false) {
        rejected.push(String(body?.message || `服务端返回 ${status}`));
        return;
      }
      /* 只把已公开的条目放进列表（与网页端同一个公开口径）。 */
      const pub = (Array.isArray(body?.items) ? body.items : []).filter((it: any) => isPublicCommunityItem(tab, it));
      setList(pub.filter(isAfterAppEpoch));
    };
    apply(results[0], 'wishes', list => setWishes(list.map(toEntry)));
    apply(results[1], 'bugs', list => setBugs(list.map(toEntry)));
    apply(results[2], 'suggestions', list => setSuggestions(list.map(toEntry)));
    setClosed(nextClosed);
    /* 三个都失败才是整页错误；只要有一个能读，就按分页显示。 */
    if (rejected.length === 3) setError(rejected[0] || '请求失败');
    setLoading(false);
    /* 数据到齐后重新拍一次顺序快照；点赞本身不会走到这里。 */
    setSortEpoch(v => v + 1);
  }, []);

  const vote = async (kind: 'wish' | 'bug', id: string, dir: 'up' | 'down') => {
    if (!account.user) {
      openLoginPrompt('登录后才能点赞 / 投票');
      return;
    }
    /* FX-2698：同一目标在请求返回前不接受连点，避免乐观票数叠加 / 回滚错位。 */
    if (voteBusyRef.current[id]) return;
    voteBusyRef.current[id] = true;
    const prev = myVotes[id];
    const next = prev === dir ? 'cancel' : dir;
    const delta = next === 'cancel' ? -1 : prev ? 0 : 1;
    const adjust = (list: {id: string; votes: number}[]) =>
      list.map(x => (x.id === id ? {...x, votes: Math.max(0, x.votes + delta)} : x));
    /* 本地先加/减一：不等服务端、不整页重载，滚动位置也不会跳回顶部。 */
    if (kind === 'wish') setWishes(prevList => adjust(prevList) as typeof prevList);
    else setBugs(prevList => adjust(prevList) as typeof prevList);
    setMyVotes(map => ({...map, [id]: next === 'cancel' ? '' : next}));
    try {
      const path =
        kind === 'wish'
          ? `/api/account/wishes/${encodeURIComponent(id)}/support`
          : `/api/account/bugs/${encodeURIComponent(id)}/encounter`;
      const res = await accountCall('POST', path, {action: next});
      if (res.status !== 200 || res.body?.ok !== true) {
        throw new Error(String(res.body?.message || res.error || '操作失败'));
      }
    } catch (e) {
      /* 失败才回滚，并保留滚动位置。 */
      const revert = (list: {id: string; votes: number}[]) =>
        list.map(x => (x.id === id ? {...x, votes: Math.max(0, x.votes - delta)} : x));
      if (kind === 'wish') setWishes(prevList => revert(prevList) as typeof prevList);
      else setBugs(prevList => revert(prevList) as typeof prevList);
      setMyVotes(map => ({...map, [id]: prev ?? ''}));
      toast.show(e instanceof Error ? e.message : '操作失败', 'err');
    } finally {
      voteBusyRef.current[id] = false;
    }
  };

  useEffect(() => {
    void load();
  }, [load]);

  const rawList = tab === 'wishes' ? wishes : tab === 'bugs' ? bugs : suggestions;
  const q = query.trim().toLowerCase();
  const list = q
    ? rawList.filter(x => `${x.title} ${x.body}`.toLowerCase().includes(q))
    : rawList;
  rawListRef.current = rawList;
  /* 只在切分类 / 切排序 / 改筛选词 / 重新加载后拍顺序快照。 */
  useEffect(() => {
    const next: Record<string, {votes: number; createdAt: string}> = {};
    for (const item of rawListRef.current) {
      next[item.id] = {votes: item.votes, createdAt: item.createdAt};
    }
    setOrderMap(next);
  }, [tab, filter, query, sortEpoch]);
  const sorted = useMemo(() => {
    const arr = list.slice();
    const voteOf = (x: Entry) => orderMap[x.id]?.votes ?? x.votes;
    const createdOf = (x: Entry) => String(orderMap[x.id]?.createdAt ?? x.createdAt);
    if (filter === 'want') arr.sort((a, b) => voteOf(b) - voteOf(a) || createdOf(b).localeCompare(createdOf(a)));
    else if (filter === 'unwant') arr.sort((a, b) => voteOf(a) - voteOf(b) || createdOf(b).localeCompare(createdOf(a)));
    else arr.sort((a, b) => createdOf(b).localeCompare(createdOf(a)));
    return arr;
  }, [list, filter, orderMap]);

  /* FX-2172：社区一次最多 400 条（服务端上限），旧实现全量挂到 ScrollView 里，
     切 tab 会重建几百张卡 → 卡顿甚至 ANR。现在分批上屏，切 tab 回到顶部。 */
  const PAGE = 30;
  const [shown, setShown] = useState(PAGE);
  const scrollRef = useRef<ScrollView>(null);
  useEffect(() => {
    setShown(PAGE);
    scrollRef.current?.scrollTo({y: 0, animated: false});
  }, [tab, filter, query]);
  const visible = sorted.slice(0, shown);
  const more = Math.max(0, sorted.length - visible.length);
  /* 一处文案来源（协议 9）：右下角悬浮按钮、写稿标题、提交按钮共用共享映射。 */
  const action = communityPublishAction(tab);
  const actionText = action?.label || '提一条';
  const submitText = action?.submitLabel || '提交';
  const fabIcon: IconName = tab === 'wishes' ? 'heart' : tab === 'bugs' ? 'info' : 'pen';

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    void load(true).finally(() => setRefreshing(false));
  }, [load]);

  const terms = useMemo(() => {
    return wishes
      .slice()
      .sort((a, b) => b.votes - a.votes)
      .slice(0, 8)
      .map(w => ({word: w.title.length > 8 ? w.title.slice(0, 8) : w.title, n: w.votes}));
  }, [wishes]);

  const counts: Record<Tab, number> = {
    wishes: wishes.length,
    bugs: bugs.length,
    suggestions: suggestions.length,
  };

  /* 2026-12-15：其余 tab 页补上同款顶部渐进式模糊（与首页 / 市场同一形态：
     模糊层在滚动内容之上、顶栏之下；列表从顶栏下方起步、滚动时从模糊层下面穿过）。 */
  const headerH = 52 + 58 + space.s;
  const barHeight = insets.top + headerH;
  const cardWidth = gridCardWidth(windowWidth);

  return (
    <Animated.View style={styles.root}>
      <TopBarBackdrop height={barHeight} />
      <View style={[styles.header, styles.headerOverlay, {paddingTop: insets.top}]}>
        <View style={styles.topbar}>
          <DynamicBrand brand={site.brand} height={34} />
        </View>

        <View style={styles.tabs}>
        {TABS.map(t => {
          const on = tab === t.id;
          return (
            <Pressable
              key={t.id}
              onPress={() => {
                setTab(t.id);
              }}
              containerStyle={styles.tab}
              style={styles.tabInner}>
              <Icon name={t.icon} size={18} color={on ? 'accent' : 'muted'} />
              <Text
                variant="label"
                weight={on ? '700' : '600'}
                color={on ? 'accent' : 'muted'}
                numberOfLines={1}
                style={styles.tabText}>
                {t.label}
                {counts[t.id] ? ` ${counts[t.id]}` : ''}
              </Text>
              {on ? <View style={styles.tabLine} /> : null}
            </Pressable>
          );
        })}
        </View>
      </View>

      <ScrollView
        ref={scrollRef}
        style={styles.scroll}
        contentContainerStyle={{paddingTop: insets.top + headerH + space.s, paddingBottom: insets.bottom + 100, width: '100%'}}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor="transparent"
            colors={[colors.accent]}
            progressBackgroundColor={colors.panel}
          />
        }>
        {/* FX-2176：切 tab 立即换内容（不再让整块内容做 opacity/位移动画；
            数据没到时由上面的 Skeleton 负责）。 */}
        <View style={{width: '100%'}}>
        {loading ? (
          /* 与表盘页完全一致的 2×2 卡片骨架。 */
          <View style={styles.loadingGrid}>
            <View style={styles.skeletonRow}>
              <CardSkeleton width={cardWidth} />
              <CardSkeleton width={cardWidth} />
            </View>
            <View style={styles.skeletonRow}>
              <CardSkeleton width={cardWidth} />
              <CardSkeleton width={cardWidth} />
            </View>
          </View>
        ) : error ? (
          <View style={styles.slowWrap}>
            <View style={styles.slowIcon}>
              <Icon name="info" size={26} color="accent" />
            </View>
            <Text variant="headline" weight="700" align="center">
              服务器暂时有点忙
            </Text>
            <Text variant="secondary" color="muted" align="center" style={styles.slowText}>
              当前使用人数较多或服务器暂时有问题，内容没能加载出来。可以先到创作或设备页看看，稍后再回来刷新。
            </Text>
            <LoadHelpActions
              onCreate={() => nav.navigate('Tabs', {screen: 'Create'})}
              onDevice={() => nav.navigate('Tabs', {screen: 'Device'})}
              onRetry={() => void load()}
            />
          </View>
        ) : closed[tab] ? (
          <EmptyState title="暂未开放" body={closed[tab]} />
        ) : tab === 'wishes' ? (
          <>
            <View style={styles.card}>
              <Text variant="caption" weight="600" style={styles.cardTitle}>
                大家最常提的
              </Text>
              <View style={styles.terms}>
                {terms.length ? (
                  terms.map(t => (
                    <Pressable
                      key={t.word}
                      onPress={() => {
                        setQuery(t.word);
                        setFilter('latest');
                      }}
                      style={[styles.term, query === t.word && styles.termOn]}>
                      <Text variant="caption" weight="600" color={query === t.word ? 'accent' : 'text'}>
                        {t.word}
                      </Text>
                      <Text variant="label" color="muted2" style={styles.termCount}>
                        {t.n}
                      </Text>
                    </Pressable>
                  ))
                ) : (
                  <Text variant="label" color="muted2">
                    还没有足够的心愿词。
                  </Text>
                )}
              </View>
            </View>

            {query ? (
              <Pressable onPress={() => setQuery('')} style={styles.queryChip}>
                <Text variant="label" weight="600" color="accent">
                  筛选：{query} · 点这里清除
                </Text>
              </Pressable>
            ) : null}

            <View style={styles.filters}>
              {FILTERS.map(f => (
                <Pressable
                  key={f.id}
                  onPress={() => setFilter(f.id)}
                  style={[styles.filter, filter === f.id && styles.filterOn]}>
                  <Text variant="label" weight="600" color={filter === f.id ? 'accent' : 'muted'}>
                    {f.label}
                    {f.id === 'latest' ? ' ↓' : ''}
                  </Text>
                </Pressable>
              ))}
            </View>

            {sorted.length ? (
              visible.map(w => (
                <Pressable key={w.id} onPress={() => setWriteVisible(false)} scaleTo={0.99} style={styles.wishCard}>
                  <View style={styles.wishHead}>
                    <View style={styles.wishAvatar}>
                      <Text variant="caption" weight="700" color="accent">
                        {(w.title || '愿').slice(0, 1)}
                      </Text>
                    </View>
                    <View style={styles.wishMeta}>
                      <Text variant="caption" weight="600">
                        {w.title.length > 12 ? w.title.slice(0, 12) : w.title}
                      </Text>
                      <View style={styles.wishSub}>
                        <Text variant="label" color="muted2">
                          {dateText(w.createdAt)}
                        </Text>
                        {w.statusLabel ? (
                          <View style={styles.statusBadge}>
                            <Text variant="label" color="accent">
                              {w.statusLabel}
                            </Text>
                          </View>
                        ) : null}
                      </View>
                    </View>
                    <VoteButton
                      label="想要"
                      votes={w.votes}
                      active={myVotes[w.id] === 'up'}
                      onPress={() => void vote('wish', w.id, 'up')}
                    />
                  </View>
                  <Text variant="caption" style={styles.wishBody} numberOfLines={3}>
                    {w.body || w.title}
                  </Text>
                </Pressable>
              ))
            ) : (
              <EmptyState title="还没有心愿" body="点右下角提一条心愿。" />
            )}
            {more > 0 ? (
              <Button
                label={`加载更多（还有 ${more} 条）`}
                variant="ghost"
                full
                onPress={() => setShown(n => n + PAGE)}
                style={styles.gap}
              />
            ) : null}
          </>
        ) : (
          <View style={styles.list}>
            {sorted.length ? (
              visible.map(e => (
                <View key={e.id} style={styles.entryCard}>
                  <View style={styles.entryHead}>
                    <Text variant="secondary" weight="600" style={styles.entryTitle}>
                      {e.title}
                    </Text>
                    {/* 网页端「建议」本就没有顶踩；建议 id 也不是 Bug id，别再把它当 Bug 调 encounter
                        （服务端会回「这条 Bug 还没有公开」，看着像把未公开条目放出来了）。 */}
                    {tab === 'bugs' ? (
                      <VoteButton
                        label="顶"
                        votes={e.votes}
                        active={myVotes[e.id] === 'up'}
                        onPress={() => void vote('bug', e.id, 'up')}
                      />
                    ) : null}
                  </View>
                  {e.body ? (
                    <Text variant="caption" color="muted" style={styles.entryBody}>
                      {e.body}
                    </Text>
                  ) : null}
                  <Text variant="label" color="muted2" style={styles.entryDate}>
                    {dateText(e.createdAt)}
                  </Text>
                </View>
              ))
            ) : (
              <EmptyState title="还没有内容" body="等站长开放后，这里会出现大家一起提的东西。" />
            )}
            {more > 0 ? (
              <Button
                label={`加载更多（还有 ${more} 条）`}
                variant="ghost"
                full
                onPress={() => setShown(n => n + PAGE)}
                style={styles.gap}
              />
            ) : null}
          </View>
        )}
        </View>
      </ScrollView>

      {action && !closed[tab] ? (
        <Pressable
          onPress={() => {
            if (!account.user) {
              openLoginPrompt('登录后才能发布');
              return;
            }
            setWriteVisible(true);
          }}
          ripple
          containerStyle={[styles.fab, {bottom: insets.bottom + 92}]}
          style={styles.fabInner}
          accessibilityRole="button"
          accessibilityLabel={actionText}>
          <Icon name={fabIcon} size={18} color="onAccent" strokeWidth={2.1} />
          <Text variant="caption" weight="700" color="onAccent" style={styles.fabText}>
            {actionText}
          </Text>
        </Pressable>
      ) : null}

      <Sheet
        visible={writeVisible}
        onClose={() => {
          Keyboard.dismiss();
          setWriteVisible(false);
        }}
        onClosed={() => {
          const okText = pendingSuccessRef.current;
          pendingSuccessRef.current = '';
          if (okText) toast.show(okText, 'ok');
        }}
        heightRatio={0.6}>
        <View style={styles.writeBody}>
          <Text variant="headline" weight="700">
            {action?.sheetTitle || actionText}
          </Text>
          <Text variant="caption" color="muted" style={styles.writeHint}>
            {tab === 'wishes'
              ? '想要什么表盘、什么风格、什么联名，写清楚一点。'
              : tab === 'bugs'
              ? '哪个机型、复现步骤、看到的异常，写清楚一点。'
              : '对 App 或表盘社区的建议，写清楚一点。'}
          </Text>
          {tab === 'bugs' ? (
            <>
              <Text variant="label" color="muted2" style={styles.writeHint}>
                机型
              </Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={styles.deviceScroll}
                contentContainerStyle={styles.deviceRow}>
                {WATCH_TARGETS.slice(0, 8).map(t => (
                  <Pressable
                    key={t.id}
                    onPress={() => setDevice(t.label)}
                    style={[styles.deviceChip, device === t.label && styles.deviceChipOn]}>
                    <Text variant="label" weight="600" color={device === t.label ? 'accent' : 'muted'}>
                      {t.label}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>
            </>
          ) : null}
          <TextInput
            value={writeTitle}
            onChangeText={setWriteTitle}
            placeholder={action?.placeholder || '一句话标题'}
            placeholderTextColor={colors.muted2}
            style={styles.input}
          />
          <TextInput
            value={writeBody}
            onChangeText={setWriteBody}
            placeholder="具体描述（可选）"
            placeholderTextColor={colors.muted2}
            multiline
            style={[styles.input, styles.inputArea]}
          />
          <Button
            label={sending ? '提交中…' : submitText}
            loading={sending}
            disabled={!writeTitle.trim() || sending}
            full
            onPress={() => {
              setSending(true);
              const title = writeTitle.trim();
              const body = writeBody.trim();
              const path = action?.path || '/api/account/suggestions';
              const payload =
                tab === 'wishes'
                  ? {title, body}
                  : {content: `${title}${body ? `\n${body}` : ''}`, ...(tab === 'bugs' ? {device, source: 'site'} : {})};
              accountCall('POST', path, payload)
                .then(res => {
                  if ((res.status !== 200 && res.status !== 201) || res.body?.ok === false) {
                    throw new Error(String(res.body?.message || res.error || '提交失败'));
                  }
                  pendingSuccessRef.current = tab === 'wishes' ? '已提交，审核后公示' : '已提交，感谢反馈';
                  Keyboard.dismiss();
                  setWriteTitle('');
                  setWriteBody('');
                  setWriteVisible(false);
                  void load(true);
                })
                .catch(e => toast.show(e instanceof Error ? e.message : '提交失败', 'err'))
                .finally(() => setSending(false));
            }}
          />
        </View>
      </Sheet>
    </Animated.View>
  );
}

/**
 * 点赞按钮（FX-2698）：同轮廓双层心形淡入淡出（未赞空心次级色 / 已赞品牌色填充），
 * 180ms 过渡；不改边框宽度、不弹跳、不撑开布局，热区 ≥ 44。
 */
function VoteButton({
  label,
  votes,
  active,
  onPress,
}: {
  label: string;
  votes: number;
  active: boolean;
  onPress: () => void;
}) {
  const on = useSharedValue(active ? 1 : 0);
  useEffect(() => {
    try {
      on.value = withTiming(active ? 1 : 0, {duration: motionMs(dur.normal)});
    } catch {
      on.value = active ? 1 : 0;
    }
  }, [active, on]);
  const fillStyle = useAnimatedStyle(() => ({opacity: on.value}));
  return (
    <RNPressable
      onPress={onPress}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={`${label} ${votes}`}
      accessibilityState={{selected: active}}
      style={[styles.voteBtn, active && styles.voteOn]}>
      <View style={styles.voteIconWrap}>
        <Icon name="heart" size={18} color="muted2" strokeWidth={1.75} />
        <Animated.View pointerEvents="none" style={[styles.voteIconFill, fillStyle]}>
          <Icon name="heart" size={18} color="accent" strokeWidth={1.75} filled />
        </Animated.View>
      </View>
      <Text variant="label" weight="600" color={active ? 'accent' : 'muted'} style={styles.voteText}>
        {label} {votes}
      </Text>
    </RNPressable>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  lockedWrap: {flex: 1, alignItems: 'center', justifyContent: 'center'},
  lockedBackdrop: {...StyleSheet.absoluteFillObject, overflow: 'hidden'},
  lockedScrim: {...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(8,9,12,0.72)'},
  lockedGlow: {position: 'absolute', width: 320, height: 320, borderRadius: 160},
  lockedGhostTop: {position: 'absolute', top: 54, left: space.screenPadding, right: space.screenPadding, height: 58, borderRadius: radius.lg, backgroundColor: 'rgba(255,255,255,0.06)'},
  lockedGhostRow: {position: 'absolute', top: 128, left: space.screenPadding, right: space.screenPadding, flexDirection: 'row', gap: 12},
  lockedGhostCard: {flex: 1, height: 190, borderRadius: radius.xl, backgroundColor: 'rgba(255,255,255,0.055)'},
  lockedText: {fontSize: 18, letterSpacing: 0.5, paddingHorizontal: space.l},
  slowWrap: {paddingHorizontal: space.screenPadding, paddingTop: 72, alignItems: 'center'},
  slowIcon: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: space.l,
  },
  slowText: {marginTop: space.s, lineHeight: 21, maxWidth: 300},
  loadingGrid: {paddingHorizontal: space.screenPadding, paddingTop: space.l},
  skeletonRow: {flexDirection: 'row', gap: 8, marginBottom: 8},
  topbar: {
    height: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.screenPadding,
  },
  logo: {width: 108, height: 34},
  header: {backgroundColor: 'transparent'},
  headerOverlay: {position: 'absolute', left: 0, right: 0, top: 0, zIndex: 3},
  tabs: {
    flexDirection: 'row',
    alignItems: 'stretch',
    height: 58,
    paddingHorizontal: space.screenPadding,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
    marginTop: space.s,
  },
  tab: {flex: 1, height: 58},
  tabInner: {
    flex: 1,
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 6,
    paddingBottom: 8,
  },
  scroll: {flex: 1},
  tabLabelRow: {flexDirection: 'row', alignItems: 'center'},
  tabText: {marginTop: 4, includeFontPadding: false},
  tabCount: {marginLeft: 4},
  tabLine: {position: 'absolute', bottom: -1, height: 2.5, width: 28, borderRadius: 2, backgroundColor: colors.accent},
  card: {
    /* marginHorizontal 已经留出左右边距；不要再写 width:'100%'，否则会宽出屏幕。 */
    marginHorizontal: space.screenPadding,
    marginTop: space.m,
    backgroundColor: colors.panel,
    borderRadius: radius.xl,
    padding: space.l,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  cardTitle: {marginBottom: space.m},
  terms: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s},
  term: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.m,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.panel2,
  },
  termCount: {marginLeft: 5},
  termOn: {backgroundColor: colors.accentSoft, borderWidth: 1, borderColor: colors.accent},
  filters: {flexDirection: 'row', gap: space.s, paddingHorizontal: space.screenPadding, marginTop: space.m},
  queryChip: {
    alignSelf: 'flex-start',
    marginHorizontal: space.screenPadding,
    marginTop: space.m,
    paddingHorizontal: space.m,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.accentSoft,
  },
  filter: {
    paddingHorizontal: space.l,
    paddingVertical: 9,
    borderRadius: radius.md,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  filterOn: {borderColor: colors.accent},
  wishCard: {
    marginHorizontal: space.screenPadding,
    marginTop: space.m,
    backgroundColor: colors.panel,
    borderRadius: radius.xl,
    padding: space.l,
    ...shadow.sm,
  },
  wishHead: {flexDirection: 'row', alignItems: 'center'},
  wishAvatar: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentSoft,
    borderWidth: 1,
    borderColor: colors.accent,
  },
  wishMeta: {flex: 1, marginLeft: space.m},
  wishSub: {flexDirection: 'row', alignItems: 'center', marginTop: 2, gap: space.s},
  statusBadge: {paddingHorizontal: space.s, paddingVertical: 1, borderRadius: radius.pill, backgroundColor: colors.accentSoft},
  voteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 44,
    paddingHorizontal: space.m,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.panel2,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  voteIconWrap: {width: 18, height: 18, alignItems: 'center', justifyContent: 'center'},
  voteIconFill: {position: 'absolute', left: 0, top: 0, width: 18, height: 18, alignItems: 'center', justifyContent: 'center'},
  voteText: {marginLeft: 6},
  voteOn: {backgroundColor: colors.accentSoft, borderColor: colors.accent},
  wishBody: {marginTop: space.m, lineHeight: 20},
  list: {paddingHorizontal: space.screenPadding, paddingTop: space.m},
  entryCard: {backgroundColor: colors.panel, borderRadius: radius.lg, padding: space.l, marginBottom: space.s, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line},
  entryHead: {flexDirection: 'row', alignItems: 'flex-start', gap: space.s},
  entryTitle: {flex: 1},
  entryBody: {marginTop: space.s, lineHeight: 20},
  entryDate: {marginTop: space.s},
  pad: {padding: space.screenPadding},
  gap: {marginTop: space.m},
  fabInner: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center'},
  fab: {
    position: 'absolute',
    right: space.screenPadding,
    zIndex: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.l,
    minWidth: 128,
    height: 48,
    borderRadius: radius.lg,
    backgroundColor: colors.accent,
    ...shadow.float,
  },
  fabText: {marginLeft: 8},
  writeBody: {paddingHorizontal: space.xl, paddingTop: space.l, paddingBottom: space.xl},
  deviceRow: {gap: space.s, paddingVertical: space.s},
  deviceScroll: {flexGrow: 0, height: 52},
  deviceChip: {
    paddingHorizontal: space.m,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.panel2,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  deviceChipOn: {backgroundColor: colors.accentSoft, borderColor: colors.accent},
  writeHint: {marginTop: space.xs, marginBottom: space.m},
  input: {
    backgroundColor: colors.panel2,
    borderRadius: radius.md,
    paddingHorizontal: space.m,
    paddingVertical: space.m,
    color: colors.text,
    marginBottom: space.s,
  },
  inputArea: {minHeight: 100, textAlignVertical: 'top'},
});
