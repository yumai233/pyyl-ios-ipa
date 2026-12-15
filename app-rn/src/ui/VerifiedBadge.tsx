import React from 'react';
import {StyleSheet, View} from 'react-native';
import {colors, radius} from '../design/tokens';
import {Icon} from './Icon';
import {Text} from './Text';

/**
 * 认证徽标（2026-12-14，站长）。
 *
 * 「现在后面是一个勾……未来我希望像网页端那样显示一个认证的标识，比方说什么优质作者 / 认证作者。」
 * 网页（src/user.html 的 `auBadgeHtml`）就是「✓ + 认证说明」：说明来自后台「认证」时填写的那句话
 * （`verifiedNote`，≤ 40 字），没填就回退到「已认证作者」。这里用同一个口径，**不另造一套文案**。
 */
export function VerifiedBadge({note, label}: {note?: string; label?: string}) {
  const text = String(note || '').trim() || String(label || '').trim() || '已认证作者';
  return (
    <View style={styles.badge} accessibilityLabel={text}>
      <Icon name="check" size={10} color="ok" strokeWidth={2.8} />
      <Text variant="label" weight="700" color="ok" numberOfLines={1} style={styles.text}>
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    flexShrink: 0,
    maxWidth: 180,
    paddingHorizontal: 7,
    paddingVertical: 1,
    borderRadius: radius.pill,
    backgroundColor: colors.okSoft,
  },
  text: {flexShrink: 1},
});
