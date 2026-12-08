import React from 'react';
import {StyleSheet, View} from 'react-native';
import type {Design} from '../../domain/types';
import {colors, radius, shadow, space} from '../../design/tokens';
import {enterDelay} from '../../design/motion';
import {Cover} from '../../ui/Cover';
import {FadeUp} from '../../ui/Motion';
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
 *   白卡（22 圆角、桃色光晕、无边框）→ 封面内缩 6pt → 黑色收藏胶囊咬在封面右上角
 *   → 灰色作者小行 → 加粗名称。颜色只由封面提供，界面本身只有奶油/白/可可/一点橙。
 */
export function DesignCard({design, width, index = 0, favorite = false, rank, onPress, onToggleFavorite}: Props) {
  const likes = design.stats?.likes ?? 0;
  /* 卡内左右各 6pt 内缩（DESIGN.md `thumb-inset`），封面再留 8pt 呼吸。 */
  const coverSize = Math.max(90, width - 28);
  return (
    <FadeUp delay={enterDelay(index)} style={{width}}>
      <Pressable
        onPress={onPress}
        scaleTo={0.985}
        style={styles.wrap}
        accessibilityLabel={`${design.name}${design.author ? ` · ${design.author}` : ''}`}>
        {rank ? (
          <View style={styles.rank}>
            <Text variant="label" weight="700" color="onAccent">
              {rank}
            </Text>
          </View>
        ) : null}

        <View style={[styles.thumb, {width: coverSize, height: coverSize}]}>
          <Cover
            coverUrl={design.coverUrl}
            palette={design.palette}
            seed={design.id}
            size={coverSize}
            rounded
          />
          <Pressable
            onPress={onToggleFavorite}
            scaleTo={0.9}
            style={styles.heartPill}
            accessibilityLabel={favorite ? '取消收藏' : '收藏'}>
            <Icon name="heart" size={11} color="onAccent" filled={favorite} />
            <Text variant="label" weight="700" color="onAccent" style={styles.heartText}>
              {likes}
            </Text>
          </Pressable>
        </View>

        <View style={styles.footer}>
          <Text variant="caption" color="secondary" numberOfLines={1}>
            {design.author || '未署名'}
          </Text>
          <Text variant="secondary" weight="700" color="ink" numberOfLines={1} style={styles.name}>
            {design.name}
          </Text>
        </View>
      </Pressable>
    </FadeUp>
  );
}

const styles = StyleSheet.create({
  wrap: {
    backgroundColor: colors.surface,
    borderRadius: radius.card,
    paddingTop: 6,
    paddingHorizontal: 6,
    ...shadow.card,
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
  /* 黑胶囊：咬住封面右上角（DESIGN.md 的 signature move）。 */
  heartPill: {
    position: 'absolute',
    top: -2,
    right: -6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    height: 22,
    paddingHorizontal: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.ink,
  },
  heartText: {lineHeight: 13},
  footer: {paddingHorizontal: 10, paddingTop: 10, paddingBottom: 12},
  name: {marginTop: 1},
});
