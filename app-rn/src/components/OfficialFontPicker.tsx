/**
 * OfficialFontPicker.tsx — 官方字模选择器（唯一一份 UI）
 *
 * 2026-12-14（站长，晚些改口）：「官方字模 / 官方字体一行放两个就差不多，三个太局促」；分类只留
 * 数字 / 星期 / 月份 + 收藏，别的内部视图开关不再露给用户。数据仍来自网页同一套接口：
 * `GET /api/editor/official-fonts`（kind / q / offset / limit / ids）。
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {ActivityIndicator, Image, ScrollView, StyleSheet, TextInput, View} from 'react-native';
import {Sheet, SheetLoginBridge, type SheetLoginRequest} from '../ui/Sheet';
import {Text} from '../ui/Text';
import {Pressable} from '../ui/Pressable';
import {Button} from '../ui/Button';
import {colors, radius, space} from '../design/tokens';
import {listOfficialFonts, type OfficialFontItem} from '../data/remote/officialFonts';
import {WATCH_TARGETS} from '../domain/fixtures';
import {kv} from '../data/local/kv';
import {Icon} from '../ui/Icon';
import {useAccount} from '../app/providers/AccountProvider';
import {openLoginPrompt} from '../app/loginPrompt';
import {
  recommendOfficialFonts,
  officialFontRecommendReason,
  type FontRecommendContext,
} from '../features/editor/wizard/fontRecommend';
import {newFontShuffleSeed} from '../../../src/watchfaces/editor/FontOrderShuffle.mjs';

export type OfficialFontKind = 'digits' | 'week' | 'month';

type Props = {
  visible: boolean;
  onClose: () => void;
  onPick: (item: OfficialFontItem) => void | Promise<void>;
  initialKind?: OfficialFontKind;
  /** 当前设计的目标机型屏宽（390/416/466…）；官方字库按机型切换，缺省显示全部。 */
  initialScreen?: number;
  /** 需要登录时的提示动作（跳「我的」/ 绑定高驰）。 */
  onLogin?: () => void;
  onBindCoros?: () => void;
  /** FX-2695：按当前背景 / 元素用途做轻量推荐（只看已有元数据，不额外下载、不猜风格）。 */
  recommendContext?: FontRecommendContext;
};

const KINDS: {id: OfficialFontKind; label: string}[] = [
  {id: 'digits', label: '数字'},
  {id: 'week', label: '星期'},
  {id: 'month', label: '月份'},
];

/* FX-2663：一页 20 套（服务端 thumb=64 小预览，响应几十 KB）；旧 40 套×4 张原尺寸预览
   单次 1.5MB，手机网络超时后一直转圈并报「官方字体没读出来」。 */
const PAGE = 20;

function screenLabelOf(screen: number): string {
  const sc = Number(screen) || 0;
  const hits = WATCH_TARGETS.filter(item => item.screen === sc || item.width === sc);
  const names = [...new Set(hits.map(item => item.label))];
  if (!names.length) return `${sc}px`;
  return names.length > 1 ? `${names[0]} 等 · ${sc}` : `${names[0]} · ${sc}`;
}

/* 2026-12-17（FX-2630）：机型条要列出全部目标机型，不再只显示服务端恰好有字模桶的那一档
   （之前官方字体包只有 390，界面就只剩「PACE 4」）。服务端没有专属桶的机型由「全部」字模
   按目标字号缩放，同样可用。 */
const MODEL_OPTIONS: {screen: number; label: string}[] = (() => {
  const seen = new Set<number>();
  const out: {screen: number; label: string}[] = [];
  for (const item of WATCH_TARGETS) {
    const sc = Number(item.screen) || Number(item.width) || 0;
    if (!sc || sc === 800 || seen.has(sc)) continue;
    seen.add(sc);
    out.push({screen: sc, label: screenLabelOf(sc)});
  }
  return out;
})();

export function OfficialFontPicker({
  visible,
  onClose,
  onPick,
  initialKind = 'digits',
  initialScreen,
  onLogin,
  onBindCoros,
  recommendContext,
}: Props) {
  const [kind, setKind] = useState<OfficialFontKind>(initialKind);
  const [screen, setScreen] = useState<number>(Number(initialScreen) || 0);
  const [screens, setScreens] = useState<{screen: number; count: number}[]>([]);
  const [query, setQuery] = useState('');
  const [role, setRole] = useState('');
  const [view, setView] = useState<'unique' | 'face'>('unique');
  const [favOnly, setFavOnly] = useState(false);
  const [offset, setOffset] = useState(0);
  const [items, setItems] = useState<OfficialFontItem[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [roles, setRoles] = useState<{id: string; label: string; count: number}[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [needLogin, setNeedLogin] = useState(false);
  const [picking, setPicking] = useState('');
  /* 2026-12-26：官方字模同样「必须登录引力号才能用」——未登录本地先挡，不再先发请求等 401。 */
  const account = useAccount();
  const locked = !account.user;
  const sheetLoginRef = useRef<SheetLoginRequest | null>(null);
  const onSheetLoginReady = useCallback((request: SheetLoginRequest) => {
    sheetLoginRef.current = request;
  }, []);
  const requestLogin = useCallback((hint: string) => {
    /* 优先就在当前抽屉里弹登录卡片（不开第二个原生 Modal）；特殊场景再退回全局。 */
    if (sheetLoginRef.current) {
      sheetLoginRef.current(hint);
      return;
    }
    if (onLogin) {
      onLogin();
      return;
    }
    openLoginPrompt(hint);
  }, [onLogin]);
  /* FX-2209：收藏（本机记住，和网页一样「收藏的排最前」）。 */
  const [favs, setFavs] = useState<string[]>([]);
  /* FX-SECURITY-P1（9.5）：上次使用 —— 按类别记住最近一次选用的官方字模（其他元素也能看到）。 */
  const [lastUsed, setLastUsed] = useState<OfficialFontItem | null>(null);
  /* 服务端 screens 桶到达前先请求「全部」；之后只有确实存在该机型的专属桶才传 screen 过滤。 */
  const screensRef = useRef<{screen: number; count: number}[]>([]);
  const loadSeq = useRef(0);
  /* FX-2681：列表滚动自动补页 —— 用 ref 防同一帧内多次 onScroll 重复发请求。 */
  const loadingRef = useRef(false);
  const prevQueryRef = useRef(query);
  /* FX-2714：每次打开弹窗生成一个新 seed（同一次打开翻页保持不变），服务端按 seed 全量乱序。 */
  const shuffleSeedRef = useRef('');
  const modelOptions = MODEL_OPTIONS;
  const hasOwnBucket = screen === 0 || screens.some(item => item.screen === screen);

  useEffect(() => {
    void kv.get<string[]>('official-fonts:fav').then(v => setFavs(Array.isArray(v) ? v : []));
  }, []);

  /* FX-2665：每次打开按当前元素需要的类别回到对应分类（以前 duration 留在上次点的「星期/月份」，
     给时间/步数选了星期字模 → 种类不匹配，预览正常、表上退回内置小字模）。 */
  useEffect(() => {
    if (!visible) return;
    setKind(initialKind);
    setRole('');
  }, [visible, initialKind]);

  /* FX-SECURITY-P1（9.5）：读取当前类别「上次使用」的官方字模。 */
  useEffect(() => {
    if (!visible) return;
    let alive = true;
    void kv
      .get<Record<string, OfficialFontItem>>('official-fonts:last-used')
      .then(map => {
        if (!alive) return;
        const item = map && typeof map === 'object' ? map[kind] : null;
        setLastUsed(item && item.id ? item : null);
      })
      .catch(() => { if (alive) setLastUsed(null); });
    return () => { alive = false; };
  }, [visible, kind]);

  const rememberLastUsed = async (font: OfficialFontItem) => {
    try {
      const map = (await kv.get<Record<string, OfficialFontItem>>('official-fonts:last-used').catch(() => null)) || {};
      const snapshot: OfficialFontItem = {
        ...font,
        previews: Array.isArray(font.previews) ? font.previews.slice(0, 4) : font.previews,
      };
      const next = {...(map && typeof map === 'object' ? map : {}), [kind]: snapshot};
      await kv.set('official-fonts:last-used', next).catch(() => {});
      setLastUsed(snapshot);
    } catch { /* 记住上次使用失败不影响选择 */ }
  };

  const toggleFav = async (id: string) => {
    const next = favs.includes(id) ? favs.filter(x => x !== id) : [...favs, id];
    setFavs(next);
    await kv.set('official-fonts:fav', next).catch(() => {});
  };

  const load = useCallback(async (nextOffset: number, reset: boolean): Promise<void> => {
    if (locked) return;
    const seq = ++loadSeq.current;
    loadingRef.current = true;
    setLoading(true);
    setError('');
    setNeedLogin(false);
    try {
      let queryScreen = screen > 0 && screensRef.current.some(item => item.screen === screen) ? screen : 0;
      const request = (screenArg: number) =>
        listOfficialFonts({
          kind,
          role,
          screen: screenArg,
          view,
          q: query.trim(),
          offset: nextOffset,
          limit: PAGE,
          thumb: true,
          ids: favOnly ? favs : undefined,
          seed: shuffleSeedRef.current,
        });
      let result = await request(queryScreen);
      if (seq !== loadSeq.current) return;
      /* 首次打开时还不知道服务端有哪些机型桶：先按「全部」探测；若当前设计机型确有专属桶，
         再补一次带 screen 的请求（避免 Pace 4 这类有 390 桶的机型打开时变成全部混排）。 */
      if (result.ok && reset && queryScreen === 0 && screen > 0) {
        const buckets = result.screens || [];
        screensRef.current = buckets;
        setScreens(buckets);
        if (buckets.some(item => item.screen === screen)) {
          queryScreen = screen;
          result = await request(queryScreen);
          if (seq !== loadSeq.current) return;
        }
      }
      if (!result.ok) {
        if (reset) {
          setItems([]);
          setTotal(0);
          setHasMore(false);
        }
        setError(result.message);
        setNeedLogin(result.needLogin);
        loadingRef.current = false;
        setLoading(false);
        return;
      }
      const loaded = result;
      screensRef.current = loaded.screens || [];
      setScreens(loaded.screens || []);
      setItems(prev => (reset ? loaded.items : [...prev, ...loaded.items]));
      setTotal(loaded.total);
      setHasMore(loaded.hasMore);
      setRoles(loaded.roles);
      loadingRef.current = false;
      setLoading(false);
    } catch (e) {
      if (seq !== loadSeq.current) return;
      if (reset) {
        setItems([]);
        setTotal(0);
        setHasMore(false);
      }
      setError(String((e as Error)?.message || '官方字体没读出来'));
      loadingRef.current = false;
      setLoading(false);
    }
  }, [favOnly, favs, kind, locked, query, role, screen, view]);

  /* FX-2681：滚动到接近底部自动加载下一页（不再只能靠底部按钮；按钮仍保留兜底）。 */
  const loadMore = useCallback(() => {
    if (loadingRef.current || !hasMore) return;
    const next = offset + PAGE;
    setOffset(next);
    void load(next, false);
  }, [hasMore, load, offset]);

  const onListScroll = useCallback((event: {nativeEvent: {contentOffset: {y: number}; layoutMeasurement: {height: number}; contentSize: {height: number}}}) => {
    const {contentOffset, layoutMeasurement, contentSize} = event.nativeEvent || ({} as any);
    if (!contentOffset || !layoutMeasurement || !contentSize) return;
    if (contentOffset.y + layoutMeasurement.height >= contentSize.height - 160) loadMore();
  }, [loadMore]);

  /* 打开 / 切机型：默认回到当前设计的机型桶（与网页一致）。 */
  useEffect(() => {
    if (!visible) return;
    /* FX-2714：每次打开官方字库彻底换一次顺序（推荐区单独计算，不受影响）。 */
    shuffleSeedRef.current = newFontShuffleSeed();
    setScreen(Number(initialScreen) || 0);
  }, [visible, initialScreen]);

  /* 未登录：清空列表状态，等登录成功（locked 变 false）后上面的 effect 自动重新拉取。 */
  useEffect(() => {
    if (!locked) return;
    loadSeq.current += 1;
    loadingRef.current = false;
    setLoading(false);
    setError('');
    setNeedLogin(false);
    setItems([]);
    setTotal(0);
    setHasMore(false);
  }, [locked]);

  /* 条件变化 ⇒ 从第一页重新读。 */
  useEffect(() => {
    if (!visible || locked) return;
    setOffset(0);
    void load(0, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, kind, role, view, favOnly, screen, locked]);

  /* 搜索防抖：只有关键词真的变了才重读；刚打开弹窗那次由上面「条件变化」统一发一次请求
     （以前 visible=true 时这里也会再发一次，两笔大响应并发把手机拖超时）。 */
  useEffect(() => {
    if (!visible || locked) return;
    if (query === prevQueryRef.current) return;
    prevQueryRef.current = query;
    const timer = setTimeout(() => {
      setOffset(0);
      void load(0, true);
    }, 260);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, visible, locked]);

  /* 收藏变化（在「只看收藏」里取消收藏）⇒ 重读。 */
  useEffect(() => {
    if (!visible || locked || !favOnly) return;
    setOffset(0);
    void load(0, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [favs.length]);

  /* 2026-12-15（站长）：「官方字模一列不是 4 个而是两个」——
     页面上的 items 已经按两列算宽（48.5%），但被直接铺进 flexWrap 容器时外层约束让
     一行溢出成 4 个。这里显式按每行 2 个分组，保证永远两列。 */
  /* FX-2714：列表由服务端按 seed 全量乱序；不再按收藏把固定几套顶到最前（星标照常显示）。 */
  const sortedFonts = items;
  const fontRows: OfficialFontItem[][] = [];
  for (let i = 0; i < sortedFonts.length; i += 2) fontRows.push(sortedFonts.slice(i, i + 2));
  const recoCtx = useMemo(
    () => ({...(recommendContext || {tone: 'dark' as const}), officialKind: kind}),
    [recommendContext, kind],
  );
  const reco = useMemo(
    () => (favOnly || query.trim() ? [] : recommendOfficialFonts(items, recoCtx, 3)),
    [favOnly, items, query, recoCtx],
  );
  const recoReason = reco.length ? officialFontRecommendReason(recoCtx) : '';
  const pickOfficial = async (font: OfficialFontItem) => {
    if (locked) {
      requestLogin('官方字模需要登录引力号');
      return;
    }
    if (picking) return;
    setPicking(font.id);
    try {
      await onPick(font);
      await rememberLastUsed(font);
      onClose();
    } finally {
      setPicking('');
    }
  };

  /* 2026-12-26：官方字模同样必须登录引力号才能使用（和开源字体一致，未登录直接显示登录门禁）。 */
  if (locked) {
    return (
      <Sheet visible={visible} onClose={onClose} heightRatio={0.44}>
        <SheetLoginBridge onReady={onSheetLoginReady} />
        <View style={styles.locked}>
          <View style={styles.lockedIcon}>
            <Icon name="lock" size={24} color="accent" />
          </View>
          <Text variant="headline" weight="800" align="center">
            登录后才能使用官方字模
          </Text>
          <Text variant="secondary" color="muted" align="center" style={styles.lockedDesc}>
            官方字模库只对已登录引力号的用户开放，请先登录后再来挑选字模。
          </Text>
          <Button
            label="去登录"
            full
            onPress={() => requestLogin('官方字模需要登录引力号')}
          />
          <Button label="取消" variant="ghost" full onPress={onClose} />
        </View>
      </Sheet>
    );
  }

  return (
    <Sheet visible={visible} onClose={onClose} heightRatio={0.88} expandable>
      <SheetLoginBridge onReady={onSheetLoginReady} />
      <View style={styles.body}>
        <Text variant="headline" weight="800">官方字模</Text>

        {/* FX-2630：机型条列出全部目标机型；有专属字模桶的按屏过滤，没有的回落全部（仍按目标字号缩放）。 */}
        <View style={styles.modelRow}>
          <Text variant="label" weight="700" color="muted" style={styles.modelLabel}>机型</Text>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.modelScroll}
            contentContainerStyle={styles.modelChips}>
            {[{screen: 0, label: '全部'}, ...modelOptions].map(item => {
              const on = item.screen === screen;
              return (
                <Pressable
                  key={`model-${item.screen}`}
                  onPress={() => setScreen(item.screen)}
                  style={[styles.chip, on && styles.chipOn]}
                  accessibilityRole="button"
                  accessibilityState={{selected: on}}>
                  <Text variant="caption" weight={on ? '800' : '600'} color={on ? 'onAccent' : 'text'}>
                    {item.screen ? screenLabelOf(item.screen) : '全部'}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
          {screen > 0 && screens.length > 0 && !hasOwnBucket ? (
            <Text variant="label" color="muted2" style={styles.modelHint}>
              这个机型暂时没有专属字模，已显示全部（会按当前机型字号缩放）。
            </Text>
          ) : null}
        </View>

        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="搜索名称 / 来源"
          placeholderTextColor={colors.muted2}
          style={styles.search}
          autoCapitalize="none"
          autoCorrect={false}
        />

        <View style={styles.chips}>
          {KINDS.map(item => {
            const on = item.id === kind;
            return (
              <Pressable
                key={item.id}
                onPress={() => {
                  setKind(item.id);
                  setRole('');
                }}
                style={[styles.chip, on && styles.chipOn]}
                accessibilityRole="button"
                accessibilityState={{selected: on}}>
                <Text variant="caption" weight={on ? '800' : '600'} color={on ? 'onAccent' : 'text'}>
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
          <Pressable onPress={() => setFavOnly(v => !v)} style={[styles.chip, favOnly && styles.chipOn]}>
            <Icon name="star" size={12} color={favOnly ? 'onAccent' : 'muted'} filled={favOnly} />
            <Text variant="caption" weight={favOnly ? '800' : '600'} color={favOnly ? 'onAccent' : 'text'}>
              收藏{favs.length ? ` ${favs.length}` : ''}
            </Text>
          </Pressable>
        </View>

        <Text variant="label" color="muted2" style={styles.sum}>
          {total} 套
          {favOnly ? ' · 收藏' : ''}
        </Text>

        {needLogin ? (
          <View style={styles.loginBox}>
            <Text variant="label" color="muted2">官方字模需要登录「引力号」并绑定高驰账号。</Text>
            <View style={styles.chips}>
              <Pressable onPress={() => requestLogin('官方字模需要登录引力号')} style={styles.chip}>
                <Text variant="caption" weight="700">登录引力账号</Text>
              </Pressable>
              {onBindCoros ? (
                <Pressable onPress={onBindCoros} style={styles.chip}>
                  <Text variant="caption" weight="700">绑定我的高驰账号</Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        ) : error ? (
          <View style={styles.loginBox}>
            <Text variant="label" color="warn">{error}</Text>
            <View style={styles.chips}>
              <Pressable onPress={() => void load(0, true)} style={styles.chip}>
                <Text variant="caption" weight="700">重试</Text>
              </Pressable>
            </View>
          </View>
        ) : items.length ? (
          <ScrollView
            style={styles.list}
            contentContainerStyle={styles.grid}
            showsVerticalScrollIndicator={false}
            scrollEventThrottle={100}
            onScroll={onListScroll}>
            {lastUsed ? (
              <View style={styles.recoBox} accessibilityLabel="上次使用的官方字模">
                <Text variant="label" color="muted2" style={styles.recoHint}>
                  上次使用 · 其他元素最近选用的字模
                </Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.recoRow}>
                  <FontMiniCard
                    font={lastUsed}
                    favorited={favs.includes(lastUsed.id)}
                    onPress={() => void pickOfficial(lastUsed)}
                    onToggleFav={() => void toggleFav(lastUsed.id)}
                    accessibilityPrefix="上次使用字模"
                  />
                </ScrollView>
              </View>
            ) : null}
            {reco.length ? (
              <View style={styles.recoBox}>
                <Text variant="label" color="muted2" style={styles.recoHint}>
                  智能推荐 · {recoReason}
                </Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.recoRow}>
                  {reco.map(({item: font}) => (
                    <FontMiniCard
                      key={`reco-${font.id}`}
                      font={font}
                      favorited={favs.includes(font.id)}
                      onPress={() => void pickOfficial(font)}
                      onToggleFav={() => void toggleFav(font.id)}
                      accessibilityPrefix="推荐字模"
                    />
                  ))}
                </ScrollView>
              </View>
            ) : null}
            {fontRows.map((row, rowIndex) => (
              <View key={rowIndex} style={styles.fontRow}>
                {row.map(font => (
                <Pressable
                  key={font.id}
                  containerStyle={styles.cardWrap}
                  onPress={async () => {
                    await pickOfficial(font);
                  }}
                  style={[styles.card, picking === font.id && styles.cardOn]}>
                  {font.previews && font.previews.length ? (
                    <View style={styles.previewRow}>
                      {font.previews.slice(0, 4).map((src, index) => (
                        <Image key={`${font.id}-${index}`} source={{uri: src}} style={styles.previewGlyph} resizeMode="contain" />
                      ))}
                    </View>
                  ) : (
                    <View style={[styles.previewRow, styles.previewEmpty]} />
                  )}
                  <View style={styles.cardFoot}>
                    <Text variant="label" weight="700" numberOfLines={1} style={styles.cardName}>
                      {font.name || font.roleLabel || font.id}
                    </Text>
                    <Pressable
                      onPress={() => void toggleFav(font.id)}
                      hitSlop={10}
                      accessibilityLabel={favs.includes(font.id) ? '取消收藏' : '收藏这套字模'}>
                      <Icon name="star" size={14} color={favs.includes(font.id) ? 'accent' : 'muted2'} filled={favs.includes(font.id)} />
                    </Pressable>
                  </View>
                  <Text variant="label" color="muted2" numberOfLines={1}>
                    {font.kindLabel || font.kind}
                  </Text>
                  {picking === font.id ? (
                    <View style={styles.pickingRow}>
                      <ActivityIndicator size="small" color={colors.accent} />
                      <Text variant="label" color="accent">下载中…</Text>
                    </View>
                  ) : null}
                </Pressable>
                ))}
              </View>
            ))}
            {hasMore ? (
              <Button
                label={loading ? '加载中…' : '加载更多'}
                variant="secondary"
                disabled={loading}
                onPress={loadMore}
              />
            ) : items.length > PAGE ? (
              <Text variant="label" color="muted2" align="center">已加载全部</Text>
            ) : null}
          </ScrollView>
        ) : loading ? (
          <View style={styles.loadingRow}>
            <ActivityIndicator size="small" color={colors.accent} />
            <Text variant="label" color="muted2">正在加载官方字模…</Text>
          </View>
        ) : (
          <Text variant="label" color="muted2">没有匹配的官方字模。</Text>
        )}
      </View>
    </Sheet>
  );
}

/* FX-SECURITY-P1（9.5）：智能推荐 / 上次使用共用的小卡片，带一键收藏星标（两区都可收藏）。 */
function FontMiniCard({
  font,
  favorited,
  onPress,
  onToggleFav,
  accessibilityPrefix,
}: {
  font: OfficialFontItem;
  favorited: boolean;
  onPress: () => void;
  onToggleFav: () => void;
  accessibilityPrefix: string;
}) {
  return (
    <View style={styles.recoCard}>
      <Pressable
        onPress={onPress}
        style={styles.recoMain}
        accessibilityRole="button"
        accessibilityLabel={`${accessibilityPrefix} ${font.name || font.roleLabel || font.id}`}>
        {font.previews && font.previews.length ? (
          <View style={styles.recoPreviewRow}>
            {font.previews.slice(0, 3).map((src, index) => (
              <Image key={`mini-${font.id}-${index}`} source={{uri: src}} style={styles.recoGlyph} resizeMode="contain" />
            ))}
          </View>
        ) : null}
        <Text variant="label" weight="700" numberOfLines={1}>
          {font.name || font.roleLabel || font.id}
        </Text>
        <Text variant="label" color="muted2" numberOfLines={1}>
          {font.kindLabel || font.kind}
        </Text>
      </Pressable>
      <Pressable
        onPress={onToggleFav}
        hitSlop={10}
        style={styles.recoFavBtn}
        accessibilityRole="button"
        accessibilityLabel={favorited ? '取消收藏这套字模' : '收藏这套字模 (一键收藏)'}>
        <Icon name="star" size={15} color={favorited ? 'accent' : 'muted2'} filled={favorited} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  body: {paddingHorizontal: space.l, paddingBottom: space.l, flex: 1},
  locked: {paddingHorizontal: space.xl, paddingTop: space.xl, alignItems: 'center', gap: space.m},
  lockedIcon: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lockedDesc: {lineHeight: 21, marginBottom: space.s, maxWidth: 300},
  hint: {marginTop: space.xs, marginBottom: space.m, lineHeight: 18},
  search: {
    height: 42,
    borderRadius: radius.md,
    backgroundColor: colors.sand,
    paddingHorizontal: 12,
    color: colors.text,
    fontSize: 14,
    marginBottom: 8,
  },
  chips: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s, marginBottom: space.s},
  modelRow: {marginBottom: 6},
  modelLabel: {marginBottom: 4},
  modelScroll: {flexGrow: 0, flexShrink: 0},
  modelChips: {flexDirection: 'row', alignItems: 'center', gap: 6, paddingRight: 4},
  modelHint: {marginTop: 4, lineHeight: 16},
  chipsWrap: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 6},
  viewRow: {flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginBottom: 6},
  sum: {paddingBottom: 6},
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.panel2,
  },
  chipOn: {backgroundColor: colors.accent, },
  chipSmall: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingHorizontal: 10, paddingVertical: 6,
    borderRadius: radius.pill, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line,
  },
  chipSmallOn: {backgroundColor: colors.accentPill, borderColor: colors.accent},
  loginBox: {gap: 8, paddingVertical: 8},
  list: {flex: 1},
  grid: {flexDirection: 'column', gap: 10, paddingBottom: 24},
  fontRow: {flexDirection: 'row', gap: 8, width: '100%'},
  loadingRow: {flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 18},
  pickingRow: {flexDirection: 'row', alignItems: 'center', gap: 6, paddingTop: 2},
  /* FX-2630：百分比宽度/布局必须落在外层 containerStyle；ui/Pressable 的 style 在内层，
     写在内层会按外层未定的宽度算出两条竖条卡片。 */
  cardWrap: {width: '48.5%'},
  card: {
    padding: 8,
    borderRadius: radius.md,
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.line,
    gap: 2,
  },
  cardOn: {borderColor: colors.accent, backgroundColor: colors.accentPill},
  cardFoot: {flexDirection: 'row', alignItems: 'center', gap: 4},
  cardName: {flex: 1, minWidth: 0},
  previewRow: {flexDirection: 'row', gap: 3, alignItems: 'center', justifyContent: 'center', paddingBottom: 2, width: '100%'},
  previewEmpty: {height: 34},
  previewGlyph: {flex: 1, height: 34, borderRadius: 6, backgroundColor: colors.sand},
  pickingBox: {gap: 4, paddingTop: 4},
  pickingTrack: {height: 4, borderRadius: 2, backgroundColor: colors.panel2, overflow: 'hidden'},
  pickingFill: {height: 4, width: '42%', borderRadius: 2, backgroundColor: colors.accent, opacity: 0.7},
  /* FX-2695：轻量智能推荐（横向卡片，复用列表已加载的小预览）。 */
  recoBox: {marginBottom: 8, paddingVertical: 8, paddingHorizontal: 8, borderRadius: radius.md, backgroundColor: colors.panel2, gap: 6},
  recoHint: {paddingHorizontal: 2},
  recoRow: {flexDirection: 'row', alignItems: 'stretch', gap: 8, paddingRight: 6},
  recoCard: {width: 118, padding: 7, paddingRight: 28, borderRadius: radius.md, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line, gap: 2, position: 'relative'},
  recoMain: {gap: 2},
  recoFavBtn: {position: 'absolute', top: 4, right: 4, width: 26, height: 26, alignItems: 'center', justifyContent: 'center', zIndex: 2},
  recoPreviewRow: {flexDirection: 'row', gap: 2, alignItems: 'center', justifyContent: 'center', paddingBottom: 2},
  recoGlyph: {flex: 1, height: 30, borderRadius: 5, backgroundColor: colors.sand},
});
