import React from 'react';
import {StyleSheet, View} from 'react-native';
import type {Design} from '../../domain/types';
import {colors, radius} from '../../design/tokens';
import {shape} from '../../design/platform';
import {Cover} from '../../ui/Cover';
import {Pressable} from '../../ui/Pressable';
import {setDetailOrigin} from '../../ui/detailOrigin';
import {useEffect, useRef} from 'react';
import {Text} from '../../ui/Text';
import {Icon} from '../../ui/Icon';
import {CARD_CHROME, CARD_GEOMETRY, cardBoxHeight, coverSize} from '../../ui/cardGeometry';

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
  /* 2026-12-15（站长：快速滑动卡顿/白屏）：卡片不再为收藏态挂 Reanimated 节点与形变动画，
     直接用普通 Icon —— 列表里几十张卡同屏时每张省掉一套 sharedValue/Animated.View。 */
  const pressFavorite = React.useCallback(() => {
    onToggleFavorite();
  }, [onToggleFavorite]);

  /* FX-2237cm：点卡片时量一次封面在窗口里的矩形，交给详情页做「从卡片长到详情」的连续动画。
     FX-2670（站长：第一下可能卡住没反应，连点五六次后叠出五六页）：
       · 同一张卡 700ms 内只放行一次，连点不会排出一串回调；
       · measureInWindow 在安卓列表回收/首帧繁忙时可能很慢或丢回调 —— 最多等 160ms 就直接打开
         （没有起点矩形时详情页自己退化为普通淡入），第一下一定有反应；
       · 回调迟到（已兜底打开）或卡片已卸载时丢弃，不重复 onPress。 */
  const thumbRef = useRef<View | null>(null);
  const openRef = useRef(0);
  const openTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const aliveRef = useRef(true);
  useEffect(
    () => () => {
      aliveRef.current = false;
      if (openTimer.current) {
        clearTimeout(openTimer.current);
        openTimer.current = null;
      }
    },
    [],
  );
  const openCard = React.useCallback(() => {
    const now = Date.now();
    if (now - openRef.current < 700) return;
    openRef.current = now;
    let fired = false;
    const fire = (rect?: {x: number; y: number; w: number; h: number}) => {
      if (fired || !aliveRef.current) return;
      fired = true;
      if (openTimer.current) {
        clearTimeout(openTimer.current);
        openTimer.current = null;
      }
      if (rect) {
        setDetailOrigin({...rect, coverUrl: design.coverUrl, palette: design.palette, seed: design.id});
      }
      onPress();
    };
    openTimer.current = setTimeout(() => fire(), 160);
    const node = thumbRef.current as unknown as {
      measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void;
    } | null;
    if (node?.measureInWindow) {
      node.measureInWindow((x, y, w, h) => fire({x, y, w, h}));
      return;
    }
    fire();
  }, [design.coverUrl, design.id, design.palette, onPress]);

  return (
    <Pressable
      onPress={openCard}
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
      {design.installMode === 'none' ? (
        <View pointerEvents="none" style={styles.waitBadge}>
          <Text variant="label" weight="700" color="onAccent">
            等待适配
          </Text>
        </View>
      ) : null}

      
      <View ref={thumbRef as any} collapsable={false} style={[styles.thumb, {width: coverW, height: coverH}]}>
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
          <Icon name="heart" size={15} color={favorite ? 'accent' : 'muted2'} />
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
  /* 后台还没有 ZIP/BIN 的作品：卡片上直接说「等待适配」，点进去详情也禁用安装。 */
  waitBadge: {
    position: 'absolute',
    top: 10,
    right: 10,
    zIndex: 2,
    height: 22,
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
