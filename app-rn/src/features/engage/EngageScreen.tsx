import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {ScrollView, StyleSheet, TextInput, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import Animated, {useAnimatedScrollHandler, useSharedValue} from 'react-native-reanimated';
import {colors, radius, shadow, space} from '../../design/tokens';
import {chipPop} from '../../design/motion';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Icon, type IconName} from '../../ui/Icon';
import {Skeleton} from '../../ui/Skeleton';
import {EmptyState} from '../../ui/EmptyState';
import {ErrorState} from '../../ui/ErrorState';
import {Button} from '../../ui/Button';
import {Sheet} from '../../ui/Sheet';
import {DynamicBrand} from '../../ui/DynamicBrand';
import {TabPanel} from '../../ui/Motion';
import {RevealOnScroll} from '../../ui/RevealOnScroll';
import {usePopOnChange} from '../../ui/Motion';
import {hapticTap} from '../../design/platform';
import {useToast} from '../../ui/Toast';
import {accountCall} from '../../web/account/client';
import {useSiteConfig} from '../../app/providers/SiteConfigProvider';
import {useAccount} from '../../app/providers/AccountProvider';
import {WATCH_TARGETS} from '../../domain/fixtures';

const API = 'https://pyyl.club';
type Tab = 'wishes' | 'bugs' | 'suggestions';
type Filter = 'latest' | 'want' | 'unwant';

type Wish = {
  id: string;
  title: string;
  body: string;
  votes: number;
  createdAt: string;
  statusLabel?: string;
  plan?: boolean;
};

type Entry = {
  id: string;
  title: string;
  body: string;
  votes: number;
  createdAt: string;
  statusLabel?: string;
  plan?: boolean;
};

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

export function EngageScreen() {
  const insets = useSafeAreaInsets();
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
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [writeVisible, setWriteVisible] = useState(false);
  const [writeTitle, setWriteTitle] = useState('');
  const [writeBody, setWriteBody] = useState('');
  const [sending, setSending] = useState(false);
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
      setList(Array.isArray(body?.items) ? body.items : []);
    };
    apply(results[0], 'wishes', list => setWishes(list.map(toEntry)));
    apply(results[1], 'bugs', list => setBugs(list.map(toEntry)));
    apply(results[2], 'suggestions', list => setSuggestions(list.map(toEntry)));
    setClosed(nextClosed);
    /* 三个都失败才是整页错误；只要有一个能读，就按分页显示。 */
    if (rejected.length === 3) setError(rejected[0] || '请求失败');
    setLoading(false);
  }, []);

  const vote = async (kind: 'wish' | 'bug', id: string, dir: 'up' | 'down') => {
    if (!account.user) {
      toast.show('登录后才能点赞 / 投票', 'normal');
      return;
    }
    const prev = myVotes[id];
    const next = prev === dir ? 'cancel' : dir;
    const delta = next === 'cancel' ? -1 : prev ? 0 : 1;
    const adjust = (list: {id: string; votes: number}[]) =>
      list.map(x => (x.id === id ? {...x, votes: Math.max(0, x.votes + delta)} : x));
    /* 本地先加/减一：不等服务端、不整页重载，滚动位置也不会跳回顶部。 */
    if (kind === 'wish') setWishes(prevList => adjust(prevList) as typeof prevList);
    else setBugs(prevList => adjust(prevList) as typeof prevList);
    setMyVotes(map => ({...map, [id]: next === 'cancel' ? '' : next}));
    hapticTap();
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
  const sorted = useMemo(() => {
    const arr = list.slice();
    if (filter === 'want') arr.sort((a, b) => b.votes - a.votes);
    else if (filter === 'unwant') arr.sort((a, b) => a.votes - b.votes);
    else arr.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return arr;
  }, [list, filter]);

  /* 正文「淡入上移」用的滚动偏移。 */
  const scrollY = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler(e => {
    scrollY.value = e.contentOffset.y;
  });

  const ranking = useMemo(() => wishes.slice().sort((a, b) => b.votes - a.votes).slice(0, 3), [wishes]);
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

  return (
    <Animated.View style={[styles.root, {paddingTop: insets.top}]}>
      <View style={styles.header}>
        <View style={styles.topbar}>
          <DynamicBrand brand={site.brand} height={34} />
          <Pressable onPress={() => setSearchOpen(v => !v)} scaleTo={0.94} style={styles.searchBtn} accessibilityLabel="搜索">
            <Icon name="search" size={19} color="text" />
          </Pressable>
        </View>

        <View style={styles.tabs}>
        {TABS.map(t => {
          const on = tab === t.id;
          return (
            <Pressable
              key={t.id}
              onPress={() => {
                hapticTap();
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

      {searchOpen ? (
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="搜索心愿 / Bug / 建议"
          placeholderTextColor={colors.muted2}
          style={styles.searchInput}
        />
      ) : null}

      <Animated.ScrollView
        style={styles.scroll}
        contentContainerStyle={{paddingBottom: insets.bottom + 100, width: '100%'}}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        onScroll={onScroll}
        scrollEventThrottle={16}>
        <TabPanel activeKey={tab} style={{width: '100%'}}>
        {loading ? (
          <View style={styles.pad}>
            <Skeleton height={92} borderRadius={radius.xl} />
            <Skeleton height={160} style={styles.gap} borderRadius={radius.xl} />
            <Skeleton height={120} style={styles.gap} borderRadius={radius.xl} />
          </View>
        ) : error ? (
          <ErrorState reason={error} onRetry={() => void load()} />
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

            <View style={styles.card}>
              <View style={styles.rankHead}>
                <Text variant="caption" weight="600">
                  心愿排行
                </Text>
                <Text variant="label" color="muted2">
                  按「想要」票数 · 点一条跳过去
                </Text>
              </View>
              {ranking.map((w, i) => (
                <View key={w.id} style={[styles.rankRow, i === 0 && styles.rankFirst]}>
                  <View style={[styles.rankNum, i === 0 && styles.rankNumFirst]}>
                    <Text variant="label" weight="700" color={i === 0 ? 'onAccent' : 'muted'}>
                      {i + 1}
                    </Text>
                  </View>
                  <Text
                    variant="label"
                    weight={i === 0 ? '700' : '500'}
                    color={i === 0 ? 'onAccent' : 'text'}
                    numberOfLines={1}
                    style={styles.rankTitle}>
                    {w.title}
                  </Text>
                  {i === 0 ? (
                    <View style={styles.firstBadge}>
                      <Text variant="label" weight="700" color="onAccent">
                        当前第一
                      </Text>
                    </View>
                  ) : null}
                  <Text variant="label" weight="600" color={i === 0 ? 'onAccent' : 'muted'}>
                    {w.votes} 想要
                  </Text>
                </View>
              ))}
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
              sorted.map(w => (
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
                  <RevealOnScroll scrollY={scrollY}>
                    <Text variant="caption" style={styles.wishBody} numberOfLines={3}>
                      {w.body || w.title}
                    </Text>
                  </RevealOnScroll>
                </Pressable>
              ))
            ) : (
              <EmptyState title="还没有心愿" body="点右下角提一条心愿。" />
            )}
          </>
        ) : (
          <View style={styles.list}>
            {sorted.length ? (
              sorted.map(e => (
                <View key={e.id} style={styles.entryCard}>
                  <View style={styles.entryHead}>
                    <Text variant="secondary" weight="600" style={styles.entryTitle}>
                      {e.title}
                    </Text>
                    <VoteButton
                      label="顶"
                      votes={e.votes}
                      active={myVotes[e.id] === 'up'}
                      onPress={() => void vote('bug', e.id, 'up')}
                    />
                  </View>
                  {e.body ? (
                    <RevealOnScroll scrollY={scrollY}>
                      <Text variant="caption" color="muted" style={styles.entryBody}>
                        {e.body}
                      </Text>
                    </RevealOnScroll>
                  ) : null}
                  <Text variant="label" color="muted2" style={styles.entryDate}>
                    {dateText(e.createdAt)}
                  </Text>
                </View>
              ))
            ) : (
              <EmptyState title="还没有内容" body="等站长开放后，这里会出现大家一起提的东西。" />
            )}
          </View>
        )}
        </TabPanel>
      </Animated.ScrollView>

      <Pressable
        onPress={() => {
          hapticTap();
          setWriteVisible(true);
        }}
        scaleTo={0.95}
        containerStyle={[styles.fab, {bottom: insets.bottom + 92}]}
        style={styles.fabInner}
        accessibilityLabel={tab === 'wishes' ? '提一条心愿' : tab === 'bugs' ? '提一个 Bug' : '提一条建议'}>
        <Icon name="plus" size={18} color="onAccent" strokeWidth={2.2} />
        <Text variant="caption" weight="700" color="onAccent" style={styles.fabText}>
          {tab === 'wishes' ? '提一条心愿' : tab === 'bugs' ? '提一个 Bug' : '提一条建议'}
        </Text>
      </Pressable>

      <Sheet visible={writeVisible} onClose={() => setWriteVisible(false)} heightRatio={0.6}>
        <View style={styles.writeBody}>
          <Text variant="headline" weight="700">
            {tab === 'wishes' ? '提一条心愿' : tab === 'bugs' ? '提一个 Bug' : '提一条建议'}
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
            placeholder={tab === 'wishes' ? '一句话标题' : '一句话标题'}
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
            label={sending ? '提交中…' : tab === 'wishes' ? '提交心愿' : tab === 'bugs' ? '提交 Bug' : '提交建议'}
            loading={sending}
            disabled={!writeTitle.trim() || sending}
            full
            onPress={() => {
              setSending(true);
              const title = writeTitle.trim();
              const body = writeBody.trim();
              const path =
                tab === 'wishes' ? '/api/account/wishes' : tab === 'bugs' ? '/api/account/bugs' : '/api/account/suggestions';
              const payload =
                tab === 'wishes'
                  ? {title, body}
                  : {content: `${title}${body ? `\n${body}` : ''}`, ...(tab === 'bugs' ? {device, source: 'site'} : {})};
              accountCall('POST', path, payload)
                .then(res => {
                  if ((res.status !== 200 && res.status !== 201) || res.body?.ok === false) {
                    throw new Error(String(res.body?.message || res.error || '提交失败'));
                  }
                  toast.show(tab === 'wishes' ? '已提交，审核后公示' : '已提交，感谢反馈', 'ok');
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

/** 点赞按钮：按下缩放 + 数字弹一下（不重载页面、不回到顶部）。 */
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
  const pop = usePopOnChange(votes, chipPop);
  return (
    <Pressable onPress={onPress} scaleTo={0.9} style={[styles.voteBtn, active && styles.voteOn]}>
      <Icon name="heart" size={14} color="accent" filled={active} />
      <Animated.View style={pop}>
        <Text variant="label" weight="600" color="accent" style={styles.voteText}>
          {label} {votes}
        </Text>
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  topbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.screenPadding,
    paddingTop: space.m,
  },
  logo: {width: 108, height: 34},
  searchInput: {
    marginHorizontal: space.screenPadding,
    marginTop: space.s,
    height: 42,
    borderRadius: radius.md,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    paddingHorizontal: space.m,
    color: colors.text,
  },
  searchBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  header: {backgroundColor: colors.bg},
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
    width: '100%',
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
  rankHead: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: space.s},
  rankRow: {flexDirection: 'row', alignItems: 'center', paddingVertical: 9, paddingHorizontal: space.s, borderRadius: radius.pill},
  rankFirst: {backgroundColor: colors.accent},
  rankNum: {width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.panel2},
  rankNumFirst: {backgroundColor: 'rgba(255,255,255,0.22)'},
  rankTitle: {flex: 1, marginHorizontal: space.s},
  firstBadge: {
    paddingHorizontal: space.s,
    paddingVertical: 3,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(255,255,255,0.18)',
    marginRight: space.s,
  },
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
  voteBtn: {flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.m, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: colors.panel2},
  voteText: {marginLeft: 4},
  voteOn: {backgroundColor: colors.accentSoft, borderWidth: 1, borderColor: colors.accent},
  wishBody: {marginTop: space.m, lineHeight: 20},
  list: {paddingHorizontal: space.screenPadding, paddingTop: space.m},
  entryCard: {backgroundColor: colors.panel, borderRadius: radius.lg, padding: space.l, marginBottom: space.s, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line},
  entryHead: {flexDirection: 'row', alignItems: 'flex-start', gap: space.s},
  entryTitle: {flex: 1},
  entryBody: {marginTop: space.s, lineHeight: 20},
  entryDate: {marginTop: space.s},
  pad: {padding: space.screenPadding},
  gap: {marginTop: space.m},
  fabInner: {flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center'},
  fab: {
    position: 'absolute',
    right: space.screenPadding,
    zIndex: 10,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.l,
    height: 46,
    borderRadius: 23,
    backgroundColor: colors.accent,
    ...shadow.float,
  },
  fabText: {marginLeft: space.xs},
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
