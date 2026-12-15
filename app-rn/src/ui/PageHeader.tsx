import React from 'react';
import {StyleSheet, View} from 'react-native';
import {colors, space} from '../design/tokens';
import {BackButton} from './BackButton';
import {Text} from './Text';
import {textChildren} from './Text';

type Props = {
  title: string;
  /** 不给就不显示返回键（例如「设备」作为 Tab 时）。 */
  onBack?: () => void;
  /** 右侧最多放一颗 36–40 的图标按钮；不放就留同宽占位，保证标题永远居中。 */
  right?: React.ReactNode;
  backLabel?: string;
  onDark?: boolean;
  accessibilityLabel?: string;
};

/**
 * 全站唯一的页面顶栏（2026-12-14 统一）。
 *
 * 以前每个页面各写一份 `height: 52 + BackButton + Text + 占位`，其中一处用 title(28)、
 * 一处用 56 高、一处的返回占位 40 —— 同一层级在不同页面字号和基线都不一样。
 * 现在标题**绝对居中**（左右各 72 的槽），字号固定 headline，返回键固定 36 高胶囊。
 */
export function PageHeader({title, onBack, right, backLabel, onDark, accessibilityLabel}: Props) {
  return (
    <View style={styles.header} accessibilityRole="header" accessibilityLabel={accessibilityLabel ?? title}>
      <View style={styles.side}>{onBack ? <BackButton onPress={onBack} label={backLabel} onDark={onDark} /> : null}</View>
      <View pointerEvents="none" style={styles.center}>
        <Text variant="headline" weight="700" align="center" numberOfLines={1} style={styles.title}>
          {title}
        </Text>
      </View>
      <View style={[styles.side, styles.right]}>{textChildren(right)}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    height: 52,
    flexDirection: 'row',
    alignItems: 'center',
    /* 2026-12-14（站长：「分享 / 刷新按钮放在正中央，挡住作者主页的字」）：
       `center` 是绝对定位、不占流，左右两个 72 槽在 flex 行里会**挨在一起**，
       右侧那颗「分享 / 刷新」因此落在标题旁边 —— 看起来就是"在正中央"。
       两槽必须被推到两端。 */
    justifyContent: 'space-between',
    paddingHorizontal: space.l,
    backgroundColor: colors.bg,
  },
  side: {width: 72, flexDirection: 'row', alignItems: 'center'},
  right: {justifyContent: 'flex-end'},
  center: {
    position: 'absolute',
    left: 72,
    right: 72,
    top: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {maxWidth: '100%'},
});

PageHeader.displayName = 'AppPageHeader';
