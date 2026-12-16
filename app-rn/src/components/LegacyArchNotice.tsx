import React from 'react';
import {StyleSheet, View} from 'react-native';
import {colors, radius, space} from '../design/tokens';
import {Text} from '../ui/Text';

/** FX-2331：网页编辑器上传的旧表盘（老架构）详情提示文案；「请联系我」单独做橙色下划线链接。 */
export const LEGACY_ARCH_NOTICE_PREFIX =
  '这些表盘来自于老架构，可能会出现安装之后货不对板、比例奇怪等问题。如有发现请尝试使用其他表盘。如果硬是喜欢，';
export const LEGACY_ARCH_NOTICE_LINK = '请联系我';
export const LEGACY_ARCH_NOTICE_FULL = `${LEGACY_ARCH_NOTICE_PREFIX}${LEGACY_ARCH_NOTICE_LINK}。`;

export function LegacyArchNotice({onPressContact}: {onPressContact?: () => void}) {
  return (
    <View style={styles.box} accessibilityRole="summary" accessibilityLabel={LEGACY_ARCH_NOTICE_FULL}>
      <View style={styles.badge} aria-hidden>
        <Text variant="label" color="onAccent" weight="800" style={styles.badgeText}>
          !
        </Text>
      </View>
      <Text variant="caption" color="text" style={styles.text}>
        {LEGACY_ARCH_NOTICE_PREFIX}
        <Text
          variant="caption"
          color="accent"
          weight="700"
          accessibilityRole="link"
          onPress={onPressContact}
          style={styles.link}>
          {LEGACY_ARCH_NOTICE_LINK}
        </Text>
        。
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.s,
    marginTop: space.l,
    marginBottom: space.xs,
    paddingHorizontal: 14,
    paddingVertical: space.m,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.glow,
    backgroundColor: colors.accentSoft,
  },
  badge: {
    width: 18,
    height: 18,
    borderRadius: 9,
    marginTop: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accent,
  },
  badgeText: {fontSize: 12, lineHeight: 14},
  text: {flex: 1, minWidth: 0, fontSize: 13, lineHeight: 20},
  link: {color: colors.accent, textDecorationLine: 'underline', fontWeight: '700'},
});
