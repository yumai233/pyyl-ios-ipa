import React from 'react';
import {Platform, StyleSheet, View} from 'react-native';
import Animated from 'react-native-reanimated';
import type {Design} from '../../domain/types';
import {colors, radius, shadow, space} from '../../design/tokens';
import {Cover} from '../../ui/Cover';
import {Pressable} from '../../ui/Pressable';
import {Text} from '../../ui/Text';
import {Icon} from '../../ui/Icon';

type Props = {
  design: Design;
  width: number;
  index?: number;
  favorite?: boolean;
  rank?: number;
  onPress: () => void;
  onToggleFavorite: () => void;
};

/**
 * 市场/首页共用卡片 —— Caramel Drawer：
 *   白卡（22 圆角）→ 封面内缩 → 黑色收藏胶囊咬在封面右上角 → 灰色作者小行 → 加粗名称。
 *
 * Android：用发丝线代替 elevation。RN 在 Android 上拿不到桃色阴影（elevation 只会画灰影），
 * 而且每张卡一层 elevation 在低端机上要额外合成一遍 —— 换成 1px 暖色描边，更平、更省、更像原生。
 *
 * 性能：这个组件被 FlatList 复用到滚动里，所以
 *   ① 不做入场动画（滚动时挂载的卡片不应该再跑位移/缩放）；
 *   ② `React.memo` + 只比业务字段，父级因为收藏/筛选重渲染时不会把所有可见卡都重画。
 */
function DesignCardImpl({design, width, index = 0, favorite = false, rank, onPress, onToggleFavorite}: Props) {
  void index;
  const likes = design.stats?.likes ?? 0;
  const coverSize = Math.max(90, width - 28);
  /* 卡片高度写死：封面 + 固定两行文字（作者 / 名称各一行）。
     名称再长也只截断，不会把卡片撑高 —— 两列才能对齐（站长 2026-12-09）。 */
  const cardHeight = coverSize + 70;
  return (
    <Pressable
      onPress={onPress}
      scaleTo={0.985}
      ripple
      containerStyle={styles.clip}
      style={[styles.wrap, {height: cardHeight}]}
      accessibilityLabel={`${design.name}${design.author ? ` · ${design.author}` : ''}`}>
      {rank ? (
        <View style={styles.rank}>
          <Text variant="label" weight="700" color="onAccent">
            {rank}
          </Text>
        </View>
      ) : null}

      <Animated.View
        sharedTransitionTag={`face-cover-${design.id}`}
        style={[styles.thumb, {width: coverSize, height: coverSize}]}>
        <Cover coverUrl={design.coverUrl} palette={design.palette} seed={design.id} size={coverSize} rounded />
      </Animated.View>

      <View style={styles.footer}>
        <View style={styles.footerText}>
          <Text variant="caption" color="secondary" numberOfLines={1}>
            {design.author || '未署名'}
          </Text>
          <Text variant="secondary" weight="700" color="ink" numberOfLines={1} style={styles.name}>
            {design.name}
          </Text>
        </View>
        <Pressable
          onPress={onToggleFavorite}
          scaleTo={0.9}
          hitSlop={10}
          style={styles.like}
          accessibilityLabel={favorite ? '取消收藏' : '收藏'}>
          <Icon name="heart" size={15} color={favorite ? 'accent' : 'muted2'} filled={favorite} />
          <Text variant="label" weight="600" color={favorite ? 'accent' : 'muted2'} style={styles.likeText}>
            {likes}
          </Text>
        </Pressable>
      </View>
    </Pressable>
  );
}

export const DesignCard = React.memo(
  DesignCardImpl,
  (a, b) =>
    a.design === b.design &&
    a.width === b.width &&
    a.favorite === b.favorite &&
    a.rank === b.rank &&
    a.index === b.index,
);

const cardChrome =
  Platform.OS === 'ios'
    ? shadow.card
    : ({borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line} as const);

const styles = StyleSheet.create({
  clip: {borderRadius: radius.card, overflow: 'hidden'},
  wrap: {
    backgroundColor: colors.surface,
    borderRadius: radius.card,
    paddingTop: 6,
    paddingHorizontal: 6,
    overflow: 'hidden',
    ...cardChrome,
  },
  thumb: {alignSelf: 'center', alignItems: 'center', justifyContent: 'center'},
  rank: {
    position: 'absolute',
    top: 10,
    left: 10,
    zIndex: 2,
    minWidth: 24,
    height: 24,
    borderRadius: radius.pill,
    paddingHorizontal: 8,
    backgroundColor: colors.cocoa,
    alignItems: 'center',
    justifyContent: 'center',
  },
  /* 收藏数放回卡片底部右侧（不悬浮在封面上）。 */
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingTop: 10,
    paddingBottom: 12,
  },
  footerText: {flex: 1, minWidth: 0},
  like: {flexDirection: 'row', alignItems: 'center', gap: 3},
  likeText: {},
  name: {marginTop: 1},
});
