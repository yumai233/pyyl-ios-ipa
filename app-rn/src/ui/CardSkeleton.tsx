/**
 * CardSkeleton.tsx — 骨架卡与真实卡片同形（站长 2026-12-09：骨架跟成品不一样）
 *
 * 真实卡片（DesignCard）：白卡 22 圆角 → 正方封面（正圆）→ 作者行 → 名称 → 收藏
 * 骨架必须同样三段，宽度/高度由调用方给，避免加载态“一张大色块”。
 */
import React from 'react';
import {StyleSheet, View} from 'react-native';
import {colors, radius, space} from '../design/tokens';
import {shape} from '../design/platform';
import {Skeleton} from './Skeleton';

export function CardSkeleton({width, compact = false}: {width: number; compact?: boolean}) {
  const cover = Math.max(90, width - 16);
  return (
    <View style={[styles.card, {width}]}>
      <Skeleton width={cover} height={cover} style={{borderRadius: cover / 2}} />
      <View style={styles.footer}>
        <View style={styles.footerText}>
          <Skeleton width={Math.round(width * 0.34)} height={9} />
          <Skeleton width={Math.round(width * 0.74)} height={14} style={{marginTop: 6}} />
        </View>
        {compact ? null : <Skeleton width={42} height={12} borderRadius={999} />}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: shape.card,
    paddingTop: space.s,
    paddingHorizontal: space.s,
    paddingBottom: space.s,
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  footer: {width: '100%', paddingHorizontal: 10, paddingTop: 10, paddingBottom: 12, flexDirection: 'row', alignItems: 'center', gap: 8},
  footerText: {flex: 1, minWidth: 0},
});
