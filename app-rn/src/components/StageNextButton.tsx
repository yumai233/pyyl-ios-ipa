import React from 'react';
import {StyleSheet, View} from 'react-native';
import {colors, radius} from '../design/tokens';
import {Icon} from '../ui/Icon';
import {Pressable} from '../ui/Pressable';

/**
 * FX-2669（站长）：「表盘编辑器右下角那颗下一页按钮样式太难看了……单独绘一个按钮，
 * 悬浮在表盘上面，它不是真正表盘圆形的一部分，参考 Link 的风格来做，推翻现在的样式。」
 *
 * 两个编辑器（简易 Wizard / 完整 EditorPro）共用这一颗唯一实现：
 * 像 Link 的悬浮工具按钮一样，干净的小圆角表面 + 细描边 + 轻投影，浮在预览区右下角
 * （表盘圆形之外的方角上），不再画成静止手表上的拟真按键。
 * 旧的拟真表键三件套已从两个编辑器里一并删除。
 */
export function StageNextButton({onPress}: {onPress: () => void}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="下一页"
      onPress={onPress}
      hitSlop={8}
      containerStyle={styles.slot}
      style={styles.button}>
      <View style={styles.iconBox}>
        <Icon name="chevronRight" size={18} color="text" />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  /* 浮在预览方块右下角：与表壳/表盘圆形分离，不参与表盘绘制。 */
  slot: {
    position: 'absolute',
    right: 6,
    bottom: 6,
    zIndex: 12,
  },
  button: {
    width: 36,
    height: 36,
    alignSelf: 'center',
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    shadowColor: colors.ink,
    shadowOpacity: 0.18,
    shadowRadius: 6,
    shadowOffset: {width: 0, height: 3},
    elevation: 4,
  },
  iconBox: {alignItems: 'center', justifyContent: 'center'},
});

StageNextButton.displayName = 'StageNextButton';
