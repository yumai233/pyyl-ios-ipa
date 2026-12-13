/**
 * cardGeometry.ts —— 市场卡片（DesignCard）与它的骨架（CardSkeleton）**共用同一份几何**。
 *
 * 站长 2026-12-13：
 *   「首页加载瀑布流那个卡片，后面的骨架图和实际最后填充之后的卡片完全对比不上。」
 *
 * 根因是这些数字原本写了两份：卡片里写 `cover + 88`，骨架里写 `8 + cover + 10 + 9 + 6 + 14 + 8`，
 * 于是骨架比真卡矮 21px、底部还多 8px 内边距 —— 数据一到就整行跳一下。
 *
 * 现在只留这一份：谁画卡片、谁画骨架都从这里取，改一个数字两边同时变。
 */

import {StyleSheet} from 'react-native';
import {colors, shadow} from '../design/tokens';

/**
 * 卡片外壳：**两端同一份** —— 1px 暖色描边 + 桃色柔光。
 * iOS 画 `shadow*`，Android 由 elevation 代劳（RN 的阴影实现差异，允许）；
 * 形状、描边、底色完全相同，骨架与真卡也共用这一份（否则 iOS 上骨架是平的、真卡带阴影）。
 */
export const CARD_CHROME = {
  ...shadow.card,
  borderWidth: StyleSheet.hairlineWidth,
  borderColor: colors.line,
} as const;

export const CARD_GEOMETRY = {
  /** 卡片自身左右内边距（封面内缩） */
  pad: 8,
  /** 封面比卡片窄多少（左右各 pad） */
  coverInset: 16,
  /** 封面倒角 = 半径（正圆表盘） */
  coverRadiusRatio: 0.5,

  /** 文字区：左右 10、上 10、下 12 —— 与卡片 footer 完全一致 */
  footerPadH: 10,
  footerPadTop: 10,
  footerPadBottom: 12,
  /** 作者行 / 名称行 / 名称最多几行（行高来自 typography：19 / 22） */
  captionLine: 19,
  nameLine: 22,
  nameLines: 2,
  nameGap: 1,
  /** 名称行外面预留的一点呼吸位（卡片里 `name: {marginTop: 1}`） */
  nameMarginTop: 1,

  /** 网格：左右留白与列间距（首页 / 市场同一套） */
  rowPadH: 12,
  rowGap: 8,
} as const;

/** 封面边长（正方，也就是圆的直径）。 */
export function coverSize(cardWidth: number): number {
  const g = CARD_GEOMETRY;
  return Math.max(90, Math.round(cardWidth) - g.coverInset);
}

/**
 * 卡片盒高。
 *
 * **始终按「名称两行」预留**：两列卡片高度必须一致（站长 2026-12-09），
 * 名字短的那张只是底部留白多一点，不会让整行高低不齐。
 * 以前这个数是 `cover + 88`，比实际需要少 6px —— 名字两行时最后一行会被切掉。
 */
export function cardBoxHeight(cardWidth: number): number {
  const g = CARD_GEOMETRY;
  return (
    g.pad +
    coverSize(cardWidth) +
    g.footerPadTop +
    g.captionLine +
    g.nameMarginTop +
    g.nameLine * g.nameLines +
    g.footerPadBottom
  );
}

/** 两列网格里一张卡片的宽度（与 `cardWidth` 的算法一起，只留这一处）。 */
export function gridCardWidth(
  containerWidth: number,
  rowPadH: number = CARD_GEOMETRY.rowPadH,
  gap: number = CARD_GEOMETRY.rowGap,
): number {
  return Math.floor((containerWidth - rowPadH * 2 - gap) / 2);
}
