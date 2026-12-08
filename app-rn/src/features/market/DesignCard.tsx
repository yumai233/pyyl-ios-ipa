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

/** 市场/首页共用卡片：圆形封面 + 名称 + 简介 + 点赞数（网页用户端同形）。 */
export function DesignCard({design, width, index = 0, favorite = false, rank, onPress, onToggleFavorite}: Props) {
  const likes = design.stats?.likes ?? 0;
  const coverSize = Math.max(90, width - space.l * 2);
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
        <View style={styles.coverWrap}>
          <Cover
            coverUrl={design.coverUrl}
            palette={design.palette}
            seed={design.id}
            size={coverSize}
            rounded
          />
        </View>
        <Text variant="secondary" weight="600" align="center" numberOfLines={1} style={styles.name}>
          {design.name}
        </Text>
        <View style={styles.bottomRow}>
          <Text variant="label" color="muted2" numberOfLines={1} style={styles.summary}>
            {design.summary || design.author || ''}
          </Text>
          <Pressable onPress={onToggleFavorite} scaleTo={0.9} style={styles.like} accessibilityLabel="收藏">
            <Icon name="heart" size={15} color={favorite ? 'accent' : 'muted2'} filled={favorite} />
            <Text variant="label" color={favorite ? 'accent' : 'muted2'} style={styles.likeText}>
              {likes}
            </Text>
          </Pressable>
        </View>
      </Pressable>
    </FadeUp>
  );
}

const styles = StyleSheet.create({
  wrap: {
    backgroundColor: colors.panel,
    borderRadius: radius.xl,
    padding: space.m,
    ...shadow.sm,
  },
  coverWrap: {alignItems: 'center', justifyContent: 'center'},
  rank: {
    position: 'absolute',
    top: space.s,
    left: space.s,
    zIndex: 2,
    minWidth: 24,
    height: 24,
    borderRadius: 12,
    paddingHorizontal: 6,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  name: {marginTop: space.m},
  bottomRow: {
    marginTop: space.xs,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.s,
  },
  summary: {flex: 1},
  like: {flexDirection: 'row', alignItems: 'center'},
  likeText: {marginLeft: 3},
});
