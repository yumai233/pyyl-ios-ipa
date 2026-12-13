import React from 'react';
import {StyleSheet, View} from 'react-native';
import Animated, {useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import type {Design} from '../../domain/types';
import {colors, radius} from '../../design/tokens';
import {shape} from '../../design/platform';
import {Cover} from '../../ui/Cover';
import {Pressable} from '../../ui/Pressable';
import {Text} from '../../ui/Text';
import {MorphIcon} from '../../ui/MorphIcon';
import {motionMs, dur} from '../../design/motion';
import {CARD_CHROME, CARD_GEOMETRY, cardBoxHeight, coverSize} from '../../ui/cardGeometry';
import {Confetti} from '../onboarding/Confetti';
import {hapticLight, hapticSuccess} from '../../ui/haptics';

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
  /* 封面 / 卡片高度都从 `cardGeometry` 取 —— 加载骨架 CardSkeleton 用的是同一份数字，
     数据回来时卡片不会比骨架矮一截、也不会把两行名称的最后一行切掉（FX-2237ak）。 */
  const coverW = coverSize(width);
  const coverH = coverW;
  const cardHeight = cardBoxHeight(width);
  /* 收藏态：空心心 → 实心心，用同一个 MorphIcon 过渡（站长要的「图标到图标之间形变」）。 */
  const favP = useSharedValue(favorite ? 1 : 0);
  React.useEffect(() => {
    favP.value = withTiming(favorite ? 1 : 0, {duration: motionMs(dur.detail)});
  }, [favorite, favP]);
  const likeStyle = useAnimatedStyle(() => {
    try {
      return {transform: [{scale: 0.92 + 0.08 * favP.value}]};
    } catch {
      return {};
    }
  });
  const [burst, setBurst] = React.useState(false);
  const pressFavorite = React.useCallback(() => {
    if (favorite) {
      hapticLight();
    } else {
      /* FX-2237ai：加收藏 = 成功触感 + 卡片上一小簇礼花；取消只轻震。 */
      hapticSuccess();
      setBurst(true);
      setTimeout(() => setBurst(false), 900);
    }
    onToggleFavorite();
  }, [favorite, onToggleFavorite]);

  /* FX-2172：点卡片直接导航（系统原生转场）。旧实现先量一次封面位置再 navigate，
     多一次 UI 线程往返，点下去会晚一拍才响应，看起来就是「闪一下」。 */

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

      {burst ? (
        <View pointerEvents="none" style={styles.confetti}>
          <Confetti size={120} />
        </View>
      ) : null}

      <View style={[styles.thumb, {width: coverW, height: coverH}]}>
        <Cover coverUrl={design.coverUrl} palette={design.palette} seed={design.id} size={coverW} height={coverH} rounded={coverW / 2} fit="cover" />
      </View>

      <View style={styles.footer}>
        <View style={styles.footerText}>
          <Text variant="caption" color="secondary" numberOfLines={1}>
            {design.author || '未署名'}
          </Text>
          <Text variant="secondary" weight="700" color="ink" numberOfLines={2} style={styles.name}>
            {design.name}
          </Text>
        </View>
        <Pressable
          onPress={pressFavorite}
          scaleTo={0.9}
          hitSlop={10}
          style={styles.like}
          accessibilityLabel={favorite ? '取消收藏' : '收藏'}>
          <Animated.View style={likeStyle}>
            <MorphIcon from="heart" to="heartFilled" progress={favP} size={15} color={favorite ? 'accent' : 'muted2'} />
          </Animated.View>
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

const g = CARD_GEOMETRY;

const styles = StyleSheet.create({
  confetti: {...StyleSheet.absoluteFillObject, zIndex: 4},
  clip: {borderRadius: shape.card, overflow: 'hidden'},
  wrap: {
    backgroundColor: colors.surface,
    borderRadius: shape.card,
    paddingTop: g.pad,
    paddingHorizontal: g.pad,
    overflow: 'hidden',
    ...CARD_CHROME,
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
  /* 收藏数放回卡片底部右侧（不悬浮在封面上）。
     文字区与骨架同一份几何：flex 撑满剩余高度，文字从 paddingTop 起排 ——
     骨架条块与真卡文字行完全同一条基线，名字一行/两行都不会错位；
     收藏块仍按行高居中（alignSelf: stretch 只作用于文字列）。 */
  footer: {
    flex: 1,
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: g.footerPadH,
    paddingTop: g.footerPadTop,
    paddingBottom: g.footerPadBottom,
  },
  footerText: {flex: 1, minWidth: 0, alignSelf: 'stretch', justifyContent: 'flex-start'},
  like: {flexDirection: 'row', alignItems: 'center', gap: 3},
  likeText: {},
  name: {marginTop: 1},
});
