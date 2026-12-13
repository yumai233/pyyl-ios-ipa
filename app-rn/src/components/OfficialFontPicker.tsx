/**
 * OfficialFontPicker.tsx — 官方字模选择器（唯一一份 UI）
 *
 * 站长 2026-12-14（网页截图 4）：
 *   「官方字库要有搜索、分类计数（时间 / 日期 / 电量 / 数据指标 / 控件 / 温度）、
 *    同款只留一套 / 按表盘展开、只看收藏、加载更多。」
 *
 * 数据来自网页同一套接口：`GET /api/editor/official-fonts`
 * （支持 kind / role / view / q / offset / limit / ids，服务端同时返回分类计数）。
 */
import React, {useCallback, useEffect, useState} from 'react';
import {Image, ScrollView, StyleSheet, TextInput, View} from 'react-native';
import {Sheet} from '../ui/Sheet';
import {Text} from '../ui/Text';
import {Pressable} from '../ui/Pressable';
import {Button} from '../ui/Button';
import {colors, radius, space} from '../design/tokens';
import {listOfficialFonts, type OfficialFontItem} from '../data/remote/officialFonts';
import {kv} from '../data/local/kv';
import {Icon} from '../ui/Icon';

export type OfficialFontKind = 'digits' | 'week' | 'month';

type Props = {
  visible: boolean;
  onClose: () => void;
  onPick: (item: OfficialFontItem) => void | Promise<void>;
  initialKind?: OfficialFontKind;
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

export function OfficialFontPicker({
  visible,
  onClose,
  onPick,
  initialKind = 'digits',
  onLogin,
  onBindCoros,
}: Props) {
  const [kind, setKind] = useState<OfficialFontKind>(initialKind);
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
      setItems(prev => (reset ? result.items : [...prev, ...result.items]));
      setTotal(result.total);
      setHasMore(result.hasMore);
      setRoles(result.roles);
      setLoading(false);
    },
    [favOnly, favs, kind, query, role, view],
  );

  /* 条件变化 ⇒ 从第一页重新读。 */
  useEffect(() => {
    if (!visible) return;
    setOffset(0);
    void load(0, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, kind, role, view, favOnly]);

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

  return (
    <Sheet visible={visible} onClose={onClose} heightRatio={0.88} expandable>
      <View style={styles.body}>
        <Text variant="headline" weight="800">官方字模</Text>
        <Text variant="caption" color="muted" style={styles.hint}>
          和网页端同一套字库：搜索 / 分类计数 / 同款只留一套 / 按表盘展开 / 只看收藏。同一套字模会按当前机型分辨率归一化。
        </Text>

        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="搜索名称 / 来源 / 目录"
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
        </View>

        {roles.length ? (
          <View style={styles.chipsWrap}>
            <Pressable onPress={() => setRole('')} style={[styles.chipSmall, !role && styles.chipSmallOn]}>
              <Text variant="label" weight="700" color={!role ? 'accent' : 'muted'}>全部 {total}</Text>
            </Pressable>
            {roles.map(item => (
              <Pressable
                key={item.id}
                onPress={() => setRole(item.id)}
                style={[styles.chipSmall, role === item.id && styles.chipSmallOn]}>
                <Text variant="label" weight="700" color={role === item.id ? 'accent' : 'text'}>
                  {item.label} {item.count}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null}

        <View style={styles.viewRow}>
          <Text variant="label" color="muted2">显示</Text>
          {[
            ['unique', '同款只留一套'],
            ['face', '按表盘展开'],
          ].map(([id, label]) => (
            <Pressable
              key={id}
              onPress={() => setView(id as 'unique' | 'face')}
              style={[styles.chipSmall, view === id && styles.chipSmallOn]}>
              <Text variant="label" weight="700" color={view === id ? 'accent' : 'text'}>{label}</Text>
            </Pressable>
          ))}
          <Pressable onPress={() => setFavOnly(v => !v)} style={[styles.chipSmall, favOnly && styles.chipSmallOn]}>
            <Icon name="star" size={12} color={favOnly ? 'accent' : 'muted'} filled={favOnly} />
            <Text variant="label" weight="700" color={favOnly ? 'accent' : 'muted'}>只看收藏 {favs.length || ''}</Text>
          </Pressable>
        </View>

        <Text variant="label" color="muted2" style={styles.sum}>
          {total} 套{role ? ` · ${roles.find(item => item.id === role)?.label ?? role}` : ''}
          {favOnly ? ' · 收藏' : ''}
          {view === 'face' ? ' · 按表盘展开' : ' · 同款只留一套'}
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
            {[...items]
              .sort((a, b) => Number(favs.includes(b.id)) - Number(favs.includes(a.id)))
              .map(font => (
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
                  <Text variant="label" weight="700" numberOfLines={1}>{font.name}</Text>
                  <Text variant="label" color="muted2" numberOfLines={1}>
                    {font.kindLabel || font.kind}{font.roleLabel ? ` · ${font.roleLabel}` : ''}
                  </Text>
                  {picking === font.id ? (
                    <View style={styles.pickingBox}>
                      <Text variant="label" color="accent">正在下载字模…</Text>
                      <View style={styles.pickingTrack}>
                        <View style={styles.pickingFill} />
                      </View>
                    </View>
                  ) : null}
                  <Pressable
                    onPress={() => void toggleFav(font.id)}
                    hitSlop={8}
                    accessibilityLabel={favs.includes(font.id) ? '取消收藏' : '收藏这套字模'}
                    style={styles.fav}>
                    <Icon name="star" size={14} color={favs.includes(font.id) ? 'accent' : 'muted2'} filled={favs.includes(font.id)} />
                  </Pressable>
                </Pressable>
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
          <Text variant="label" color="muted2">正在加载官方字模…</Text>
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
  chipsWrap: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 6},
  viewRow: {flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginBottom: 6},
  sum: {paddingBottom: 6},
  chip: {
    paddingHorizontal: space.m, paddingVertical: 7,
    borderRadius: radius.pill, backgroundColor: colors.panel2,
  },
  chipOn: {backgroundColor: colors.accent, },
  chipSmall: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingHorizontal: 10, paddingVertical: 6,
    borderRadius: radius.pill, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line,
  },
  chipSmallOn: {backgroundColor: colors.accentPill, borderColor: colors.accent},
  loginBox: {gap: 8, paddingVertical: 8},
  grid: {paddingBottom: 24, gap: 10},
  card: {
    padding: space.m, borderRadius: radius.lg, backgroundColor: colors.panel,
    borderWidth: 1, borderColor: colors.line, gap: 4,
  },
  cardOn: {borderColor: colors.accent, backgroundColor: colors.accentPill},
  previewRow: {flexDirection: 'row', gap: 6, alignItems: 'center', paddingBottom: 4},
  previewEmpty: {height: 40},
  previewGlyph: {width: 46, height: 46, borderRadius: 8, backgroundColor: colors.sand},
  pickingBox: {gap: 4, paddingTop: 4},
  pickingTrack: {height: 4, borderRadius: 2, backgroundColor: colors.panel2, overflow: 'hidden'},
  pickingFill: {height: 4, width: '42%', borderRadius: 2, backgroundColor: colors.accent, opacity: 0.7},
  fav: {position: 'absolute', right: 10, top: 10},
});
