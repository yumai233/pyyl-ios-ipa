/**
 * OpenFontPicker.tsx —— 开源字体库（与网页 `showOpenFontLibrary` 同一套）
 *
 * 站长 2026-12-14（网页截图 3）：
 *   「换字体、换开源字体跟网页完全不一样，很多功能都缺失……网页还有收藏 / 最近使用 / 分类计数 / 分页。」
 *
 * 数据：`/api/editor/font-library`（manifest 给分类计数，列表支持 q/category/coverage/offset/limit）。
 * 收藏 / 最近使用只存本机（kv），不占服务器。
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {ActivityIndicator, ScrollView, StyleSheet, TextInput, View} from 'react-native';
import {Sheet, SheetLoginBridge, type SheetLoginRequest} from '../../../ui/Sheet';
import {Text} from '../../../ui/Text';
import {Pressable} from '../../../ui/Pressable';
import {Button} from '../../../ui/Button';
import {HeaderPill} from '../../../ui/HeaderPill';
import {Icon} from '../../../ui/Icon';
import {colors, radius, space} from '../../../design/tokens';
import {kv} from '../../../data/local/kv';
import {useAccount} from '../../../app/providers/AccountProvider';
import {openLoginPrompt} from '../../../app/loginPrompt';
import {fetchFontManifest, listFontPage, previewFontFamily, type FontEntry, type FontManifest} from '../../../data/local/fonts';
import {
  recommendOpenFonts,
  openFontRecommendReason,
  type FontRecommendContext,
} from '../../editor/wizard/fontRecommend';
import {newFontShuffleSeed} from '../../../../../src/watchfaces/editor/FontOrderShuffle.mjs';

const PAGE = 24;
const FAV_KEY = 'open-fonts:fav';
const RECENT_KEY = 'open-fonts:recent';
const SAMPLE = '10:08 跑有引力 Grun';

export function OpenFontPicker({
  visible,
  onClose,
  onPick,
  onPreview,
  progress,
  applying,
  recommendContext,
}: {
  visible: boolean;
  onClose: () => void;
  onPick: (font: FontEntry) => void | Promise<void>;
  onPreview?: (font: FontEntry) => void;
  /** 由调用方注入的下载进度（0–1）与正在应用的字体 id（和网页一样，进度就在卡片下面）。 */
  progress?: Record<string, number | null>;
  applying?: string;
  /** FX-2695：按当前背景 / 元素用途做轻量推荐（只看已加载的元数据，不额外下载、不猜风格）。 */
  recommendContext?: FontRecommendContext;
}) {
  /* FX-2711：开源字体只对已登录引力号的用户开放；未登录不拉目录、不显示列表。 */
  const account = useAccount();
  const locked = !account.user;
  /* 2026-12-26：登录卡片直接弹在当前抽屉里（不开第二个原生 Modal，避免弹出来马上消失 + 编辑器卡死）。 */
  const sheetLoginRef = useRef<SheetLoginRequest | null>(null);
  const onSheetLoginReady = useCallback((request: SheetLoginRequest) => {
    sheetLoginRef.current = request;
  }, []);
  const requestLogin = useCallback((hint: string) => {
    if (sheetLoginRef.current) {
      sheetLoginRef.current(hint);
      return;
    }
    openLoginPrompt(hint);
  }, []);
  const [manifest, setManifest] = useState<FontManifest | null>(null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [coverage, setCoverage] = useState('');
  const [offset, setOffset] = useState(0);
  const [total, setTotal] = useState(0);
  const [items, setItems] = useState<FontEntry[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [favs, setFavs] = useState<string[]>([]);
  const [recent, setRecent] = useState<string[]>([]);
  const [favMode, setFavMode] = useState(false);
  const [recentMode, setRecentMode] = useState(false);
  const [previewId, setPreviewId] = useState('');
  const [previewFont, setPreviewFont] = useState<FontEntry | null>(null);
  const [recoPool, setRecoPool] = useState<FontEntry[]>([]);
  /* FX-2714：每次打开弹窗生成一个新 seed；同一次打开里翻页顺序稳定。 */
  const shuffleSeedRef = useRef('');

  useEffect(() => {
    if (!visible || locked) return;
    shuffleSeedRef.current = newFontShuffleSeed();
    void kv.get<string[]>(FAV_KEY).then(value => setFavs(Array.isArray(value) ? value.map(String) : []));
    void kv.get<string[]>(RECENT_KEY).then(value => setRecent(Array.isArray(value) ? value.map(String) : []));
    void fetchFontManifest().then(setManifest).catch(() => {});
  }, [visible, locked]);

  const saveFavs = (next: string[]) => {
    setFavs(next);
    void kv.set(FAV_KEY, next).catch(() => {});
  };
  const toggleFav = (id: string) => {
    saveFavs(favs.includes(id) ? favs.filter(item => item !== id) : [...favs, id]);
  };
  const pushRecent = (id: string) => {
    const next = [id, ...recent.filter(item => item !== id)].slice(0, 12);
    setRecent(next);
    void kv.set(RECENT_KEY, next).catch(() => {});
  };

  const load = useCallback(
    async (nextOffset: number, mode: {fav?: boolean; recent?: boolean} = {}) => {
      setBusy(true);
      setError('');
      try {
        if (mode.fav || mode.recent) {
          const ids = mode.fav ? favs : recent;
          if (!ids.length) {
            setItems([]);
            setTotal(0);
            setHasMore(false);
            return;
          }
          const found = await Promise.all(
            ids.slice(0, 60).map(async id => {
              const page = await listFontPage({q: id, offset: 0, limit: 1});
              return page.families.find(font => font.id === id) ?? null;
            }),
          );
          const list = found.filter((font): font is FontEntry => Boolean(font));
          setItems(list);
          setTotal(list.length);
          setHasMore(false);
          return;
        }
        const page = await listFontPage({q: query.trim(), category, coverage, offset: nextOffset, limit: PAGE, seed: shuffleSeedRef.current});
        if (
          nextOffset === 0
          && !mode.fav
          && !mode.recent
          && !query.trim()
          && !category
          && !coverage
        ) {
          /* 推荐池只留第一页的 12 条元数据（不下载字体字节），下次打开仍按最新背景重排。 */
          setRecoPool(page.families.slice(0, 12));
        }
        setItems(current => (nextOffset === 0 ? page.families : [...current, ...page.families]));
        setTotal(page.total);
        setHasMore(page.hasMore);
      } catch (e) {
        setError(String((e as Error).message ?? e));
      } finally {
        setBusy(false);
      }
    },
    [category, coverage, favs, query, recent],
  );

  /* 打开 / 换条件 ⇒ 从第一页读。 */
  useEffect(() => {
    if (!visible || locked) return;
    setOffset(0);
    setPreviewId('');
    setPreviewFont(null);
    void load(0, {fav: favMode, recent: recentMode});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, category, coverage, favMode, recentMode]);

  /* 收藏集合变了（在「收藏」页里取消收藏）⇒ 重读。 */
  useEffect(() => {
    if (!visible || locked || !favMode) return;
    void load(0, {fav: true});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [favs.length]);

  /* 搜索防抖。 */
  useEffect(() => {
    if (!visible || locked) return;
    const timer = setTimeout(() => {
      setFavMode(false);
      setRecentMode(false);
      setOffset(0);
      void load(0);
    }, 260);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  const recoCtx = recommendContext || {tone: 'dark' as const};
  const reco = useMemo(
    () => recommendOpenFonts(recoPool, recoCtx, 3),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [recoPool, recoCtx.tone, recoCtx.needsCjk, recoCtx.hasPhoto, recoCtx.role],
  );
  const showReco = !favMode && !recentMode && !query.trim() && !category && !coverage && reco.length > 0;
  const recoReason = openFontRecommendReason(recoCtx);
  const catItems = useMemo(() => {
    const list = [{id: '', label: '全部', count: manifest?.total || total}];
    for (const item of manifest?.categories ?? []) list.push({id: item.id, label: item.id, count: item.count});
    return list;
  }, [manifest, total]);

  if (locked) {
    return (
      <Sheet visible={visible} onClose={onClose} heightRatio={0.44}>
        <SheetLoginBridge onReady={onSheetLoginReady} />
        <View style={styles.locked}>
          <View style={styles.lockedIcon}>
            <Icon name="lock" size={24} color="accent" />
          </View>
          <Text variant="headline" weight="800" align="center">
            登录后才能使用开源字体
          </Text>
          <Text variant="secondary" color="muted" align="center" style={styles.lockedDesc}>
            开源字体库只对已登录引力号的用户开放，请先登录后再来挑选字体。
          </Text>
          <Button
            label="去登录"
            full
            onPress={() => requestLogin('登录后才能使用开源字体')}
          />
          <Button label="取消" variant="ghost" full onPress={onClose} />
        </View>
      </Sheet>
    );
  }

  const setMode = (mode: '' | 'fav' | 'recent') => {
    setFavMode(mode === 'fav');
    setRecentMode(mode === 'recent');
    setOffset(0);
    // 模式变化由上面的 effect 触发加载。
  };

  return (
    <Sheet visible={visible} onClose={onClose} heightRatio={0.88} expandable>
      <SheetLoginBridge onReady={onSheetLoginReady} />
      <View style={styles.head}>
        <View style={{flex: 1}}>
          <Text variant="headline" weight="800">开源字体库</Text>
        </View>
      </View>

      <View style={styles.tools}>
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="搜索字体名称 / 中文名"
          placeholderTextColor={colors.muted2}
          style={styles.search}
          autoCapitalize="none"
          autoCorrect={false}
        />
      </View>
      <View style={styles.filterRow}>
        {[
          ['all', '全部'],
          ['fav', '收藏'],
          ['recent', '最近使用'],
        ].map(([id, label]) => {
          const on = id === 'fav' ? favMode : id === 'recent' ? recentMode : !favMode && !recentMode;
          return (
            <Pressable
              key={id}
              onPress={() => {
                if (id === 'all') {
                  setFavMode(false);
                  setRecentMode(false);
                  setCoverage('');
                  setCategory('');
                } else {
                  setMode(id as 'fav' | 'recent');
                }
              }}
              style={[styles.chip, on && styles.chipOn]}>
              <Text variant="label" weight="700" color={on ? 'accent' : 'text'}>
                {label}{id === 'fav' && favs.length ? ` ${favs.length}` : ''}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <Text variant="label" color="muted2" style={styles.sum}>
        {favMode ? `收藏 · ${total} 个字体` : recentMode ? `最近使用 · ${total} 个字体` : `${total} 个字体${category ? ` · ${category}` : ''}`}
      </Text>

      {previewFont ? (
        <View style={styles.previewCard}>
          <Text variant="caption" weight="700">{previewFont.nameZh || previewFont.family}</Text>
          <Text style={[styles.previewLine, {fontFamily: previewFontFamily(previewFont.family)}]}>{SAMPLE}</Text>
          <Pressable onPress={() => setPreviewFont(null)} style={styles.previewClose}>
            <Text variant="label" color="muted2">收起预览</Text>
          </Pressable>
        </View>
      ) : null}

      <ScrollView style={{flex: 1}} contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled">
        {showReco ? (
          <View style={styles.recoBox}>
            <Text variant="label" color="muted2" style={styles.recoHint}>
              智能推荐 · {recoReason}
            </Text>
            <View style={styles.recoRow}>
              {reco.map(({item: font}) => (
                <Pressable
                  key={`reco-${font.id}`}
                  containerStyle={styles.recoCellWrap}
                  onPress={() => {
                    if (applying) return;
                    pushRecent(font.id);
                    void onPick(font);
                  }}
                  style={styles.recoCell}
                  accessibilityRole="button"
                  accessibilityLabel={`推荐字体 ${font.nameZh || font.family}`}>
                  <Text variant="label" weight="700" numberOfLines={1}>
                    {font.nameZh || font.family}
                  </Text>
                  <Text variant="label" color="muted2" numberOfLines={1}>
                    {(font.categories || []).slice(0, 2).join(' / ') || (font.cjk ? '中文' : '拉丁')}
                  </Text>
                  <Text variant="label" weight="700" color="accent">
                    {applying === font.id ? '下载中…' : '使用'}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>
        ) : null}
        {items.map(font => {
          const name = font.nameZh && font.nameZh !== font.id ? `${font.nameZh} · ${font.id}` : font.id;
          const liked = favs.includes(font.id);
          return (
            <View key={font.id} style={styles.card}>
              <View style={styles.cardHead}>
                <Text variant="caption" weight="700" numberOfLines={1} style={{flex: 1}}>{name}</Text>
                <Pressable accessibilityLabel={liked ? '取消收藏' : '收藏'} onPress={() => toggleFav(font.id)} hitSlop={8}>
                  <Icon name="star" size={18} color={liked ? 'accent' : 'muted2'} filled={liked} />
                </Pressable>
              </View>
              <Text style={[styles.sample, {fontFamily: previewFontFamily(font.family)}]} numberOfLines={1}>{SAMPLE}</Text>
              {/* FX-2682（站长：预览/使用按钮被挤成很小的圆点）：
                  布局样式必须落在外层 containerStyle（Pressable 内层 style 拿不到 row 的 flex 宽度），
                  改成两颗等高 36px、等宽并排的圆角按钮；不再用 pill 把短文字压成小圆点。 */}
              <View style={styles.actions}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="预览字体"
                  containerStyle={styles.actionWrap}
                  onPress={() => {
                    setPreviewId(previewId === font.id ? '' : font.id);
                    setPreviewFont(previewId === font.id ? null : font);
                    onPreview?.(font);
                  }}
                  style={[styles.actionBtn, previewId === font.id && styles.actionBtnOn]}>
                  <Text variant="label" weight="700" color="accent">{previewId === font.id ? '收起' : '预览'}</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="使用这个字体"
                  disabled={Boolean(applying)}
                  containerStyle={styles.actionWrap}
                  onPress={() => {
                    pushRecent(font.id);
                    void onPick(font);
                  }}
                  style={[styles.actionBtn, styles.actionBtnPrimary, Boolean(applying) && styles.actionBtnDisabled]}>
                  <Text variant="label" weight="700" color="onAccent">{applying === font.id ? '下载中…' : '使用'}</Text>
                </Pressable>
              </View>
              {progress && progress[font.id] !== undefined ? (
                <View style={styles.progressBox}>
                  <View style={styles.progressTrack}>
                    <View style={[styles.progressFill, {width: `${Math.round((progress[font.id] ?? 0) * 100)}%`}]} />
                  </View>
                  <Text variant="label" color="muted2">
                    {applying === font.id ? `下载中 ${Math.round((progress[font.id] ?? 0) * 100)}%` : '准备中…'}
                  </Text>
                </View>
              ) : null}
            </View>
          );
        })}
        {!items.length && !busy ? (
          <Text variant="label" color="muted2" style={styles.empty}>
            {error ? `字体目录没读出来：${error}` : '没有匹配的字体。'}
          </Text>
        ) : null}
        {busy ? (
          <View style={styles.loadingRow}>
            <ActivityIndicator size="small" color={colors.accent} />
            <Text variant="label" color="muted2">正在读取字体库…</Text>
          </View>
        ) : null}
      </ScrollView>

      <View style={styles.foot}>
        <Text variant="label" color="muted2">
          {total ? `${Math.min(offset + 1, total)}–${Math.min(offset + PAGE, total)} / ${total}` : ''}
        </Text>
        <View style={styles.footActions}>
          {hasMore ? (
            <Button
              label={busy ? '加载中…' : '下一页'}
              variant="secondary"
              size="small"
              disabled={busy}
              onPress={() => {
                const next = offset + PAGE;
                setOffset(next);
                void load(next);
              }}
            />
          ) : null}
          <HeaderPill label="关闭" onPress={onClose} />
        </View>
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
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
  head: {flexDirection: 'row', alignItems: 'flex-start', gap: space.m, paddingHorizontal: space.l},
  tools: {paddingHorizontal: space.l, paddingTop: 6},
  search: {
    height: 42,
    borderRadius: radius.md,
    backgroundColor: colors.sand,
    paddingHorizontal: 12,
    color: colors.text,
    fontSize: 14,
  },
  filterRow: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: space.l, paddingTop: 8},
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.line,
  },
  chipOn: {backgroundColor: colors.accentPill, borderColor: colors.accent},
  chipFav: {backgroundColor: colors.accentPill, borderColor: colors.accent},
  sum: {paddingHorizontal: space.l, paddingTop: 8, paddingBottom: 2},
  previewCard: {marginHorizontal: space.l, marginTop: 6, padding: space.m, borderRadius: radius.lg, backgroundColor: colors.sand, gap: 4},
  previewLine: {fontSize: 22, color: colors.text},
  previewClose: {alignSelf: 'flex-end'},
  list: {flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 10, paddingHorizontal: space.l, paddingTop: 6, paddingBottom: 16},
  recoBox: {width: '100%', marginBottom: 4, padding: 8, borderRadius: radius.md, backgroundColor: colors.panel2, gap: 6},
  recoHint: {paddingHorizontal: 2},
  recoRow: {flexDirection: 'row', gap: 8},
  recoCellWrap: {flex: 1, minWidth: 0},
  recoCell: {padding: 8, borderRadius: radius.md, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line, gap: 2, minHeight: 64},
  card: {width: '48.5%', padding: 12, borderRadius: radius.lg, backgroundColor: colors.panel, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line, gap: 8},
  cardHead: {flexDirection: 'row', alignItems: 'center', gap: 6},
  sample: {fontSize: 18, lineHeight: 24, color: colors.text, paddingVertical: 4},
  actions: {flexDirection: 'row', alignItems: 'stretch', gap: 8},
  actionWrap: {flex: 1, minWidth: 0},
  actionBtn: {
    minHeight: 36,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: radius.md,
    backgroundColor: colors.sand,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  actionBtnOn: {borderColor: colors.accent, backgroundColor: colors.accentPill},
  actionBtnPrimary: {backgroundColor: colors.accent, borderColor: colors.accent},
  actionBtnDisabled: {opacity: 0.6},
  progressBox: {gap: 4, paddingTop: 4},
  progressTrack: {height: 4, borderRadius: 2, backgroundColor: colors.panel2, overflow: 'hidden'},
  progressFill: {height: 4, borderRadius: 2, backgroundColor: colors.accent, opacity: 0.7},
  empty: {paddingVertical: 16},
  loadingRow: {flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 16},
  foot: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: space.l, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line},
  footActions: {flexDirection: 'row', gap: 8},
});
