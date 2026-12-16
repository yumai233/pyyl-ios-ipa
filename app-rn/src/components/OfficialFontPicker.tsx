/**
 * OfficialFontPicker.tsx — 官方字模选择器（唯一一份 UI）
 *
 * 2026-12-14（站长，晚些改口）：「官方字模 / 官方字体一行放两个就差不多，三个太局促」；分类只留
 * 数字 / 星期 / 月份 + 收藏，别的内部视图开关不再露给用户。数据仍来自网页同一套接口：
 * `GET /api/editor/official-fonts`（kind / q / offset / limit / ids）。
 */
import React, {useCallback, useEffect, useState} from 'react';
import {ActivityIndicator, Image, ScrollView, StyleSheet, TextInput, View} from 'react-native';
import {Sheet} from '../ui/Sheet';
import {Text} from '../ui/Text';
import {Pressable} from '../ui/Pressable';
import {Button} from '../ui/Button';
import {colors, radius, space} from '../design/tokens';
import {listOfficialFonts, type OfficialFontItem} from '../data/remote/officialFonts';
import {WATCH_TARGETS} from '../domain/fixtures';
import {kv} from '../data/local/kv';
import {Icon} from '../ui/Icon';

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
};

const KINDS: {id: OfficialFontKind; label: string}[] = [
  {id: 'digits', label: '数字'},
  {id: 'week', label: '星期'},
  {id: 'month', label: '月份'},
];

const PAGE = 40;

function screenLabelOf(screen: number): string {
  const sc = Number(screen) || 0;
  const hits = WATCH_TARGETS.filter(item => item.screen === sc || item.width === sc);
  const names = [...new Set(hits.map(item => item.label))];
  if (!names.length) return `${sc}px`;
  return names.length > 1 ? `${names[0]} 等 · ${sc}` : `${names[0]} · ${sc}`;
}

export function OfficialFontPicker({
  visible,
  onClose,
  onPick,
  initialKind = 'digits',
  initialScreen,
  onLogin,
  onBindCoros,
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
  /* FX-2209：收藏（本机记住，和网页一样「收藏的排最前」）。 */
  const [favs, setFavs] = useState<string[]>([]);

  useEffect(() => {
    void kv.get<string[]>('official-fonts:fav').then(v => setFavs(Array.isArray(v) ? v : []));
  }, []);

  const toggleFav = async (id: string) => {
    const next = favs.includes(id) ? favs.filter(x => x !== id) : [...favs, id];
    setFavs(next);
    await kv.set('official-fonts:fav', next).catch(() => {});
  };

  const load = useCallback(
    async (nextOffset: number, reset: boolean) => {
      setLoading(true);
      setError('');
      setNeedLogin(false);
      const result = await listOfficialFonts({
        kind,
        role,
        screen,
        view,
        q: query.trim(),
        offset: nextOffset,
        limit: PAGE,
        ids: favOnly ? favs : undefined,
      });
      if (!result.ok) {
        if (reset) {
          setItems([]);
          setTotal(0);
          setHasMore(false);
        }
        setError(result.message);
        setNeedLogin(result.needLogin);
        setLoading(false);
        return;
      }
      setScreens(result.screens || []);
      setItems(prev => (reset ? result.items : [...prev, ...result.items]));
      setTotal(result.total);
      setHasMore(result.hasMore);
      setRoles(result.roles);
      setLoading(false);
    },
    [favOnly, favs, kind, query, role, screen, view],
  );

  /* 打开 / 切机型：默认回到当前设计的机型桶（与网页一致）。 */
  useEffect(() => {
    if (!visible) return;
    setScreen(Number(initialScreen) || 0);
  }, [visible, initialScreen]);

  /* 条件变化 ⇒ 从第一页重新读。 */
  useEffect(() => {
    if (!visible) return;
    setOffset(0);
    void load(0, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, kind, role, view, favOnly, screen]);

  /* 搜索防抖。 */
  useEffect(() => {
    if (!visible) return;
    const timer = setTimeout(() => {
      setOffset(0);
      void load(0, true);
    }, 260);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  /* 收藏变化（在「只看收藏」里取消收藏）⇒ 重读。 */
  useEffect(() => {
    if (!visible || !favOnly) return;
    setOffset(0);
    void load(0, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [favs.length]);

  /* 2026-12-15（站长）：「官方字模一列不是 4 个而是两个」——
     页面上的 items 已经按两列算宽（48.5%），但被直接铺进 flexWrap 容器时外层约束让
     一行溢出成 4 个。这里显式按每行 2 个分组，保证永远两列。 */
  const sortedFonts = [...items].sort((a, b) => Number(favs.includes(b.id)) - Number(favs.includes(a.id)));
  const fontRows: OfficialFontItem[][] = [];
  for (let i = 0; i < sortedFonts.length; i += 2) fontRows.push(sortedFonts.slice(i, i + 2));

  return (
    <Sheet visible={visible} onClose={onClose} heightRatio={0.88} expandable>
      <View style={styles.body}>
        <Text variant="headline" weight="800">官方字模</Text>

        {/* FX-2622：与网页官方字库同口径——按目标机型（屏幕宽度）切换桶，不把 390/466 的字模混排。 */}
        {screens.some(item => item.screen !== 800) ? (
          <View style={styles.modelRow}>
            <Text variant="label" weight="700" color="muted" style={styles.modelLabel}>机型</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.modelChips}>
              {[{screen: 0, count: 0}, ...screens.filter(item => item.screen !== 800)].map(item => {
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
          </View>
        ) : null}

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
              {onLogin ? (
                <Pressable onPress={onLogin} style={styles.chip}>
                  <Text variant="caption" weight="700">登录引力账号</Text>
                </Pressable>
              ) : null}
              {onBindCoros ? (
                <Pressable onPress={onBindCoros} style={styles.chip}>
                  <Text variant="caption" weight="700">绑定我的高驰账号</Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        ) : error ? (
          <Text variant="label" color="warn">{error}</Text>
        ) : items.length ? (
          <ScrollView contentContainerStyle={styles.grid} showsVerticalScrollIndicator={false}>
            {fontRows.map((row, rowIndex) => (
              <View key={rowIndex} style={styles.fontRow}>
                {row.map(font => (
                <Pressable
                  key={font.id}
                  onPress={async () => {
                    if (picking) return;
                    setPicking(font.id);
                    try {
                      await onPick(font);
                      onClose();
                    } finally {
                      setPicking('');
                    }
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
                onPress={() => {
                  const next = offset + PAGE;
                  setOffset(next);
                  void load(next, false);
                }}
              />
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

const styles = StyleSheet.create({
  body: {paddingHorizontal: space.l, paddingBottom: space.l, flex: 1},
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
  modelChips: {flexDirection: 'row', gap: 6, paddingRight: 4},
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
  grid: {flexDirection: 'column', gap: 10, paddingBottom: 24},
  fontRow: {flexDirection: 'row', justifyContent: 'space-between', width: '100%'},
  loadingRow: {flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 18},
  pickingRow: {flexDirection: 'row', alignItems: 'center', gap: 6, paddingTop: 2},
  card: {
    width: '48.5%',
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
});
