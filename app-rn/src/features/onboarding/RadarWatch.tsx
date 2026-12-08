import React, {useEffect} from 'react';
import {StyleSheet, View} from 'react-native';
import Svg, {Circle} from 'react-native-svg';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import {colors, radius, shadow, space} from '../../design/tokens';
import {CoverArt} from '../../ui/CoverArt';
import {Icon} from '../../ui/Icon';

const SIZE = 260;

function Ring({delay, active}: {delay: number; active: boolean}) {
  const progress = useSharedValue(0);

  useEffect(() => {
    if (active) {
      progress.value = 0;
      progress.value = withDelay(delay, withRepeat(withTiming(1, {duration: 2200, easing: Easing.out(Easing.ease)}), -1, false));
    } else {
      progress.value = 0;
    }
  }, [active, delay, progress]);

  const style = useAnimatedStyle(() => ({
    opacity: 0.34 * (1 - progress.value),
    transform: [{scale: 0.72 + progress.value * 1.35}],
  }));

  return <Animated.View pointerEvents="none" style={[styles.ring, style]} />;
}

function Sweep({active}: {active: boolean}) {
  const angle = useSharedValue(0);

  useEffect(() => {
    if (active) {
      angle.value = 0;
      angle.value = withRepeat(withTiming(360, {duration: 2400, easing: Easing.linear}), -1, false);
    } else {
      angle.value = 0;
    }
  }, [active, angle]);

  const style = useAnimatedStyle(() => ({transform: [{rotate: `${angle.value}deg`}]}));

  if (!active) return null;
  return (
    <Animated.View pointerEvents="none" style={[styles.sweep, style]}>
      <Svg width={228} height={228}>
        <Circle
          cx={114}
          cy={114}
          r={104}
          stroke={colors.accent}
          strokeWidth={2}
          strokeLinecap="round"
          strokeDasharray="70 900"
          fill="none"
          opacity={0.55}
        />
      </Svg>
    </Animated.View>
  );
}

/** 引导页的「手表在找手表」：三圈雷达 + 旋转扫描弧 + 表体。 */
export function RadarWatch({scanning, connected}: {scanning: boolean; connected: boolean}) {
  return (
    <View style={styles.root} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Ring delay={0} active={scanning} />
      <Ring delay={700} active={scanning} />
      <Ring delay={1400} active={scanning} />
      <Sweep active={scanning} />

      <View style={styles.strapTop} />
      <View style={styles.strapBottom} />
      <View style={styles.case}>
        <CoverArt palette={['#FBF8F2', '#EFE6D6']} seed="pyyl-onboarding" size={132} />
        {connected ? (
          <View style={styles.check}>
            <Icon name="check" size={18} color="onAccent" strokeWidth={2.6} />
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {width: SIZE, height: SIZE, alignItems: 'center', justifyContent: 'center'},
  ring: {
    position: 'absolute',
    width: 200,
    height: 200,
    borderRadius: 100,
    borderWidth: 1.5,
    borderColor: colors.accent,
  },
  sweep: {position: 'absolute', width: 228, height: 228},
  strapTop: {
    position: 'absolute',
    top: 2,
    width: 92,
    height: 62,
    borderTopLeftRadius: radius.md,
    borderTopRightRadius: radius.md,
    backgroundColor: colors.panel3,
  },
  strapBottom: {
    position: 'absolute',
    bottom: 2,
    width: 92,
    height: 62,
    borderBottomLeftRadius: radius.md,
    borderBottomRightRadius: radius.md,
    backgroundColor: colors.panel3,
  },
  case: {
    width: 168,
    height: 168,
    borderRadius: 84,
    backgroundColor: colors.panel,
    borderWidth: 1.5,
    borderColor: colors.heroRing,
    alignItems: 'center',
    justifyContent: 'center',
    ...shadow.float,
  },
  check: {
    position: 'absolute',
    right: 2,
    bottom: 2,
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: colors.ok,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 3,
    borderColor: colors.panel,
  },
});
