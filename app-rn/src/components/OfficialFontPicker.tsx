/**
 * OfficialFontPicker.tsx — 官方字模选择器（唯一一份 UI）
 *
 * 站长 2026-12-11：「点官方字库应该像网页端那样弹一个窗口，让我们选机型/样式，
 * 直接以字模的方式弄；简易编辑器、完整编辑器都要有同一个窗口。」
 *
 * 数据来自网页同一套接口：`GET /api/editor/official-fonts`（列表，带预览帧）。
 * 选中后才由调用方 `readOfficialFontFrames(id)` 取整帧并落到设计里。
 */
import React, {useEffect, useState} from 'react';
import {Image, ScrollView, StyleSheet, View} from 'react-native';
import {Sheet} from '../ui/Sheet';
import {Text} from '../ui/Text';
import {Pressable} from '../ui/Pressable';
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

export function OfficialFontPicker({
  visible,
  onClose,
  onPick,
  initialKind = 'digits',
  onLogin,
  onBindCoros,
}: Props) {
  const [kind, setKind] = useState<OfficialFontKind>(initialKind);
  const [items, setItems] = useState<OfficialFontItem[]>([]);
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

  useEffect(() => {
    if (!visible) return;
    let alive = true;
    setLoading(true);
    setError('');
    setNeedLogin(false);
    void listOfficialFonts({kind, role: kind === 'digits' ? 'time' : '', limit: 60})
      .then(result => {
        if (!alive) return;
        if (!result.ok) {
          setItems([]);
          setError(result.message);
          setNeedLogin(result.needLogin);
          return;
        }
        setItems(result.items);
      })
      .catch((e: unknown) => {
        if (alive) setError(String((e as Error)?.message ?? e));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [visible, kind]);

  return (
    <Sheet visible={visible} onClose={onClose} heightRatio={0.76}>
      <View style={styles.body}>
        <Text variant="headline" weight="800">官方字模</Text>
        <Text variant="caption" color="muted" style={styles.hint}>
          和网页端同一套字库：选类型再点一套，直接以字模（PNG 帧）用在表盘上。同一套字模会按当前机型分辨率归一化。
        </Text>

        <View style={styles.chips}>
          {KINDS.map(item => {
            const on = item.id === kind;
            return (
              <Pressable
                key={item.id}
                onPress={() => setKind(item.id)}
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

        {loading ? (
          <Text variant="label" color="muted2">正在加载官方字模…</Text>
        ) : needLogin ? (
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
                    {/* 与网页端同一份预览：展示 4 个字形（0/3/7/9），不再只给一个数字。 */}
                    {font.previews.slice(0, 4).map((src, index) => (
                      <Image
                        key={`${font.id}-${index}`}
                        source={{uri: src}}
                        style={styles.previewGlyph}
                        resizeMode="contain"
                      />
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
          </ScrollView>
        ) : (
          <Text variant="label" color="muted2">这个类型暂时没有官方字模。</Text>
        )}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  body: {paddingHorizontal: space.l, paddingBottom: space.l, flex: 1},
  hint: {marginTop: space.xs, marginBottom: space.m},
  chips: {flexDirection: 'row', gap: space.s, marginBottom: space.m},
  chip: {
    paddingHorizontal: space.m, paddingVertical: 7,
    borderRadius: radius.pill, backgroundColor: colors.panel2,
  },
  chipOn: {backgroundColor: colors.accent},
  loginBox: {paddingVertical: space.m},
  grid: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s, paddingBottom: space.xl},
  fav: {position: 'absolute', top: 4, right: 4, width: 26, height: 26, alignItems: 'center', justifyContent: 'center'},
  card: {
    width: '31%', minWidth: 96, padding: space.s, borderRadius: radius.md,
    backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line,
  },
  cardOn: {borderColor: colors.accent},
  previewRow: {
    width: '100%',
    height: 44,
    marginBottom: 6,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    overflow: 'hidden',
  },
  previewGlyph: {flex: 1, height: 40},
  previewEmpty: {backgroundColor: colors.sand, borderRadius: radius.sm},
  pickingBox: {marginTop: 4, gap: 4},
  pickingTrack: {height: 4, borderRadius: 2, backgroundColor: colors.panel2, overflow: 'hidden'},
  pickingFill: {height: 4, width: '45%', borderRadius: 2, backgroundColor: colors.accent, opacity: 0.7},
});
