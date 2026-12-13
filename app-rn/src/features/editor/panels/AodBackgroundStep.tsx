import React from 'react';
import {StyleSheet, View} from 'react-native';
import {colors, radius, space} from '../../../design/tokens';
import type {EditorDesign} from '../../../domain/types';
import {Text} from '../../../ui/Text';
import {Pressable} from '../../../ui/Pressable';
import {Icon} from '../../../ui/Icon';

type Props = {
  design: EditorDesign;
  onChange: (patch: Partial<EditorDesign['aod']>) => void;
  mip: boolean;
};

/* 只给深色：AOD 下亮色壁纸/照片容易频闪、烧屏，也费电。 */
const DARK_WALLPAPERS: {color: string; label: string; hint: string}[] = [
  {color: '#000000', label: '纯黑', hint: '最推荐 · 最省电'},
  {color: '#050505', label: '近黑', hint: '纯黑略柔'},
  {color: '#0B1220', label: '夜蓝', hint: '深冷色'},
  {color: '#0E1A16', label: '深绿', hint: '深暖色'},
  {color: '#1A0D0D', label: '酒红', hint: '深红'},
  {color: '#141414', label: '深灰', hint: '低对比'},
];

export function AodBackgroundStep({design, onChange, mip}: Props) {
  const current = String(design.aod.backgroundColor || '#000000').toLowerCase();
  return (
    <View style={styles.root}>
      <View style={styles.warning}>
        <Icon name="info" size={18} color="warn" />
        <View style={styles.warningText}>
          <Text variant="caption" weight="700" color="warn">
            息屏建议用纯黑或深色壁纸
          </Text>
          <Text variant="label" color="muted" style={styles.warningBody}>
            亮色/照片壁纸在息屏下容易出现频闪、烧屏，也更费电。下面只列深色自带色。
          </Text>
        </View>
      </View>
      {mip ? (
        <Text variant="label" color="warn" style={styles.mip}>
          这台没有息屏，这一步会跳过。
        </Text>
      ) : null}
      <View style={styles.grid}>
        {DARK_WALLPAPERS.map(item => {
          const on = current === item.color.toLowerCase();
          return (
            <Pressable
              key={item.color}
              onPress={() => onChange({backgroundColor: item.color, mode: 'custom'})}
              scaleTo={0.97}
              accessibilityLabel={`息屏壁纸：${item.label}`}
              style={[styles.card, on && styles.cardOn]}>
              <View style={[styles.swatch, {backgroundColor: item.color}, on && styles.swatchOn]}>
                {on ? <Icon name="check" size={18} color="onAccent" /> : null}
              </View>
              <View style={styles.meta}>
                <Text variant="caption" weight="700" color={on ? 'accent' : 'text'}>
                  {item.label}
                </Text>
                <Text variant="label" color="muted2" numberOfLines={1}>
                  {item.hint}
                </Text>
              </View>
            </Pressable>
          );
        })}
      </View>
      <Text variant="label" color="muted2" style={styles.foot}>
        深色壁纸只是底色；息屏要显示的时间/步数/心率，在下一步添加。
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {paddingHorizontal: space.l, paddingTop: space.s},
  warning: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.s,
    padding: space.m,
    borderRadius: radius.md,
    backgroundColor: colors.accentSoft,
    marginBottom: space.m,
  },
  warningText: {flex: 1, minWidth: 0},
  warningBody: {marginTop: 3, lineHeight: 17},
  mip: {marginBottom: space.s},
  grid: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s},
  card: {
    flexBasis: '47%',
    flexGrow: 1,
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.m,
    padding: space.s,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line2,
    backgroundColor: colors.panel,
  },
  cardOn: {borderColor: colors.accent, backgroundColor: colors.accentSoft},
  swatch: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  swatchOn: {borderColor: colors.accent},
  meta: {flex: 1, minWidth: 0},
  foot: {marginTop: space.m, lineHeight: 17},
});
