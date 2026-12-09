/**
 * IconGlyph.tsx — 表盘图标（Material / 开源 / 官方 PNG）的统一渲染
 *
 * 矢量画法与网页 `FaceIconCatalog` 同一份 paint：viewBox + paths。
 * 官方图标是真 PNG，走 `iconUri`，不使用本组件。
 */
import React from 'react';
import Svg, {Path} from 'react-native-svg';

export type IconPaint = {
  viewBox?: string;
  paths?: {d: string; mode?: string; strokeWidth?: number; fillRule?: string; linecap?: string; linejoin?: string; alpha?: number}[];
};

export function IconGlyph({paint, size, color}: {paint: IconPaint | null | undefined; size: number; color: string}) {
  if (!paint || !Array.isArray(paint.paths) || !paint.paths.length) return null;
  return (
    <Svg width={size} height={size} viewBox={paint.viewBox || '0 0 24 24'}>
      {paint.paths.map((path, index) => {
        const stroke = String(path.mode || '').includes('stroke');
        const fill = stroke ? 'none' : color;
        return (
          <Path
            key={`p${index}`}
            d={path.d}
            fill={fill}
            fillRule={(path.fillRule as any) || 'nonzero'}
            stroke={stroke ? color : undefined}
            strokeWidth={stroke ? Number(path.strokeWidth) || 1 : undefined}
            strokeLinecap={(path.linecap as any) || 'round'}
            strokeLinejoin={(path.linejoin as any) || 'round'}
            opacity={Number.isFinite(Number(path.alpha)) ? Number(path.alpha) : 1}
          />
        );
      })}
    </Svg>
  );
}
