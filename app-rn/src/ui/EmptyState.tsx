import React from 'react';
import Svg, {Circle, Path} from 'react-native-svg';
import {colors, space} from '../design/tokens';
import {Button} from './Button';
import {Text} from './Text';
import {View, StyleSheet} from 'react-native';

type Props = {
  title: string;
  body?: string;
  actionLabel?: string;
  onAction?: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
  /** 插图只画表盘轮廓，不引入图片资源。 */
  variant?: 'empty' | 'search' | 'offline';
};

/** 空态：文案必须由调用方分别给，不许三种共用一句（PROMPT 05）。 */
export function EmptyState({
  title,
  body,
  actionLabel,
  onAction,
  secondaryLabel,
  onSecondary,
  variant = 'empty',
}: Props) {
  return (
    <View style={styles.wrap} accessibilityRole="summary">
      <DialIllustration variant={variant} />
      <Text variant="headline" align="center" style={styles.title}>
        {title}
      </Text>
      {body ? (
        <Text variant="caption" color="muted" align="center" style={styles.body}>
          {body}
        </Text>
      ) : null}
      {actionLabel && onAction ? (
        <Button label={actionLabel} onPress={onAction} style={styles.primary} />
      ) : null}
      {secondaryLabel && onSecondary ? (
        <Button
          label={secondaryLabel}
          onPress={onSecondary}
          variant="ghost"
          size="small"
          style={styles.secondary}
        />
      ) : null}
    </View>
  );
}

export function DialIllustration({variant = 'empty'}: {variant?: 'empty' | 'search' | 'offline'}) {
  return (
    <Svg width={120} height={120} viewBox="0 0 120 120" style={styles.art}>
      <Circle cx={60} cy={60} r={44} stroke={colors.muted2} strokeWidth={1.5} fill="none" />
      <Circle
        cx={60}
        cy={60}
        r={34}
        stroke={colors.muted2}
        strokeWidth={1}
        strokeDasharray="3 6"
        fill="none"
        opacity={0.7}
      />
      {variant === 'search' ? (
        <>
          <Circle cx={56} cy={56} r={16} stroke={colors.muted2} strokeWidth={2} fill="none" />
          <Path d="M68 68l14 14" stroke={colors.muted2} strokeWidth={2} strokeLinecap="round" />
        </>
      ) : variant === 'offline' ? (
        <>
          <Path d="M40 56h40" stroke={colors.muted2} strokeWidth={1.5} strokeLinecap="round" />
          <Path d="M46 64h28" stroke={colors.muted2} strokeWidth={1.5} strokeLinecap="round" opacity={0.6} />
          <Path d="M44 44l32 32" stroke={colors.muted2} strokeWidth={2} strokeLinecap="round" opacity={0.6} />
        </>
      ) : (
        <>
          <Path d="M60 60V44" stroke={colors.muted2} strokeWidth={2} strokeLinecap="round" />
          <Path d="M60 60l10 6" stroke={colors.muted2} strokeWidth={2} strokeLinecap="round" />
          <Circle cx={60} cy={60} r={3} fill={colors.muted2} />
        </>
      )}
    </Svg>
  );
}

const styles = StyleSheet.create({
  wrap: {alignItems: 'center', paddingVertical: space.xxxl, paddingHorizontal: space.xl},
  art: {marginBottom: space.xl},
  title: {marginBottom: space.s},
  body: {maxWidth: 280, marginBottom: space.xl},
  primary: {minWidth: 160, marginBottom: space.s},
  secondary: {minWidth: 120},
});
