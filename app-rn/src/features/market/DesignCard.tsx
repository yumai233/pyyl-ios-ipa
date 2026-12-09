import React, {useRef} from 'react';
import {Platform, StyleSheet, View} from 'react-native';
import Animated, {useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import type {Design} from '../../domain/types';
import {colors, radius, shadow, space} from '../../design/tokens';
import {shape} from '../../design/platform';
import {Cover} from '../../ui/Cover';
import {Pressable} from '../../ui/Pressable';
import {playHeroOpen, setHeroFrame} from '../../ui/hero';
import {Text} from '../../ui/Text';
import {MorphIcon} from '../../ui/MorphIcon';
import {motionMs, dur} from '../../design/motion';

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
  const coverW = Math.max(90, width - 16);
  /* 封面按主流信息流的 5:6 竖版（小红书 / BeReal 一类），比正方形更有内容感；
     卡片高度写死：封面 + 固定两行文字（作者 / 名称各一行）。
     名称再长也只截断，不会把卡片撑高 —— 两列才能对齐（站长 2026-12-09）。 */
  const coverH = coverW; // 正圆：封面必须正方，5:6 会切掉圆的左右两边
  const cardHeight = coverH + 88;
  const thumbRef = useRef<View>(null);
  /* 收藏态：空心心 → 实心心，用同一个 MorphIcon 过渡（站长要的「图标到图标之间形变」）。 */
  const favP = useSharedValue(favorite ? 1 : 0);
  React.useEffect(() => {
    favP.value = withTiming(favorite ? 1 : 0, {duration: motionMs(dur.detail)});
  }, [favorite, favP]);
  const likeStyle = useAnimatedStyle(() => ({transform: [{scale: 0.92 + 0.08 * favP.value}]}));

  /* 先把封面在窗口里的位置记下来，再导航；详情挂载后由 HeroOverlay 从这块补间到头图圆。 */
  const press = () => {
    const node = thumbRef.current;
    if (!node) {
      onPress();
      return;
    }
    node.measureInWindow((x, y, w, h) => {
      if (w > 0 && h > 0) {
        const frame = {x, y, w, h, coverUrl: design.coverUrl, palette: design.palette, seed: design.id, at: Date.now()};
        setHeroFrame(frame);
        /* 先在当前页把封面展开，铺满屏幕后才导航（避免目标页自己缩放导致闪屏）。 */
        playHeroOpen(frame, onPress);
        return;
      }
      onPress();
    });
  };

  return (
    <Pressable
      onPress={press}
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

      <View ref={thumbRef} style={[styles.thumb, {width: coverW, height: coverH}]}>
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
          onPress={onToggleFavorite}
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

const cardChrome =
  Platform.OS === 'ios'
    ? shadow.card
    : ({borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line} as const);

const styles = StyleSheet.create({
  clip: {borderRadius: shape.card, overflow: 'hidden'},
  wrap: {
    backgroundColor: colors.surface,
    borderRadius: shape.card,
    paddingTop: 8,
    paddingHorizontal: 8,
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
