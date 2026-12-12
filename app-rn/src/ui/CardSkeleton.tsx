/**
 * CardSkeleton.tsx —— 加载态的骨架，必须与 DesignCard **同形同高**。
 *
 * 站长 2026-12-13（第二次）：
 *   「首页加载瀑布流那个卡片扫光动画，后面的骨架图和实际表盘填充之后的卡片完全对比不上。」
 *
 * 上一版仍是「照着卡片抄数字」，抄漏了：高度少 21px、底部多 8px 内边距、去掉后整行会跳。
 * 现在几何只从 `cardGeometry.ts` 取 —— 封面直径、卡片盒高、文字区内外边距、行高全部与真卡同一份，
 * 骨架里的条块就摆在真卡文字将要出现的位置（作者 19 行、名称 22 行 × 2）。
 */
import React from 'react';
import {StyleSheet, View} from 'react-native';
import {colors, space} from '../design/tokens';
import {shape} from '../design/platform';
import {Skeleton} from './Skeleton';
import {CARD_CHROME, CARD_GEOMETRY, cardBoxHeight, coverSize} from './cardGeometry';

export function CardSkeleton({width, compact = false}: {width: number; compact?: boolean}) {
  const g = CARD_GEOMETRY;
  const cover = coverSize(width);
  /* 文字列真正的可用宽度：卡片内宽 - 文字区内边距 - 右侧收藏块（图标 + 数字 + 间距）。 */
  const likeW = compact ? 0 : 34 + space.s;
  const textW = Math.max(40, width - g.coverInset - g.footerPadH * 2 - likeW);
  return (
    <View style={[styles.card, {width, height: cardBoxHeight(width)}]}>
      <Skeleton width={cover} height={cover} borderRadius={cover * g.coverRadiusRatio} />
      <View style={styles.footer}>
        <View style={styles.footerText}>
          {/* 作者行：占满 caption 的 19px 行高，位置与真卡一致 */}
          <Skeleton width={Math.round(textW * 0.42)} height={11} />
          {/* 名称：两行（真卡是按两行预留高度的） */}
          <Skeleton
            width={Math.round(textW * 0.88)}
            height={13}
            style={{marginTop: g.nameMarginTop + 4}}
          />
          <Skeleton
            width={Math.round(textW * 0.52)}
            height={13}
            style={{marginTop: 8}}
          />
        </View>
        {compact ? null : <Skeleton width={34} height={14} borderRadius={999} />}
      </View>
    </View>
  );
}

const g = CARD_GEOMETRY;

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: shape.card,
    paddingTop: g.pad,
    paddingHorizontal: g.pad,
    overflow: 'hidden',
    alignItems: 'center',
    ...CARD_CHROME,
  },
  /* 与 DesignCard.footer 相同：flex 撑满剩余高度；文字列从 paddingTop 起排（同一条基线）。 */
  footer: {
    flex: 1,
    width: '100%',
    paddingHorizontal: g.footerPadH,
    paddingTop: g.footerPadTop,
    paddingBottom: g.footerPadBottom,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.s,
  },
  footerText: {flex: 1, minWidth: 0, alignSelf: 'stretch', justifyContent: 'flex-start'},
});
