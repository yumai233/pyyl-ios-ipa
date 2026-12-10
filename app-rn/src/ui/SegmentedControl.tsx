import React from 'react';
import {StyleSheet, View, type StyleProp, type ViewStyle} from 'react-native';
import {isAndroid} from '../design/platform';
import {colors, radius, shadow, space} from '../design/tokens';
import {Pressable} from './Pressable';
import {Icon, type IconName} from './Icon';
import {Text} from './Text';

export type SegmentItem<T extends string> = {
  id: T;
  label: string;
  icon?: IconName;
};

/**
 * 二级筛选的唯一形态（站长 2026-12-10）：
 * 「全部表盘 → 推荐最新 / 最多点赞 / 最多安装 / 最近更新」那一条就是标准，
 * 排行榜、优质作者以及以后所有二级筛选都必须用它，不许再各画一套。
 */
export function SegmentedControl<T extends string>({
  items,
  value,
  onChange,
  style,
}: {
  items: readonly SegmentItem<T>[];
  value: T;
  onChange: (id: T) => void;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.bar, style]}>
      <View style={styles.pill}>
        {items.map(item => {
          const on = item.id === value;
          return (
            <Pressable
              key={item.id}
              onPress={() => onChange(item.id)}
              scaleTo={0.97}
              style={[styles.item, on && styles.itemOn]}>
              {item.icon ? (
                <Icon name={item.icon} size={13} color={on ? 'ink' : 'tertiary'} />
              ) : null}
              <Text
                variant="label"
                weight={on ? '700' : '500'}
                color={on ? 'ink' : 'secondary'}
                style={item.icon ? styles.text : undefined}>
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const chrome = isAndroid
  ? ({borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line} as const)
  : shadow.card;

const styles = StyleSheet.create({
  bar: {paddingHorizontal: space.screenPadding, paddingTop: space.m, paddingBottom: space.s},
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surface,
    borderRadius: radius.pill,
    padding: 4,
    ...chrome,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: radius.pill,
  },
  itemOn: {backgroundColor: colors.sand},
  text: {marginLeft: 4},
});
