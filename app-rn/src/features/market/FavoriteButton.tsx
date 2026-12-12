import React from 'react';
import {StyleSheet} from 'react-native';
import Animated, {useAnimatedStyle, useSharedValue} from 'react-native-reanimated';
import {colors, radius, shadow} from '../../design/tokens';
import {likePop} from '../../design/motion';
import {Icon} from '../../ui/Icon';
import {Pressable} from '../../ui/Pressable';
import {hapticLight, hapticSuccess} from '../../ui/haptics';
import {Confetti} from '../onboarding/Confetti';

type Props = {
  active: boolean;
  onPress: () => void;
  size?: number;
  /** 卡片右上角用浅底，详情页头图上用白底。 */
  tone?: 'card' | 'onImage';
};

/** 收藏按钮：点击 withSequence(1→1.25→1) spring，与市场卡同款。 */
export function FavoriteButton({active, onPress, size = 32, tone = 'card'}: Props) {
  const scale = useSharedValue(1);
  const anim = useAnimatedStyle(() => ({transform: [{scale: scale.value}]}));
  const [burst, setBurst] = React.useState(false);
  const press = React.useCallback(() => {
    if (active) {
      hapticLight();
    } else {
      hapticSuccess();
      setBurst(true);
      setTimeout(() => setBurst(false), 900);
    }
    scale.value = likePop();
    onPress();
  }, [active, onPress, scale]);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={active ? '取消收藏' : '收藏'}
      accessibilityState={{selected: active}}
      onPress={press}
      scaleTo={0.9}
      style={[
        styles.base,
        {width: size, height: size, borderRadius: size / 2},
        tone === 'onImage' ? styles.onImage : styles.card,
      ]}>
      {burst ? (
        <Animated.View pointerEvents="none" style={styles.confetti}>
          <Confetti size={96} />
        </Animated.View>
      ) : null}
      <Animated.View style={anim}>
        <Icon
          name="heart"
          size={Math.round(size * 0.5)}
          color={active ? 'accent' : 'muted2'}
          filled={active}
        />
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {alignItems: 'center', justifyContent: 'center'},
  confetti: {...StyleSheet.absoluteFillObject, zIndex: 5},
  card: {backgroundColor: colors.panel},
  onImage: {...shadow.sm, backgroundColor: colors.panel, borderRadius: radius.pill},
});
