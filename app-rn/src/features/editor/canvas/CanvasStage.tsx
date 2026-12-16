/**
 * CanvasStage —— 画布的安全外壳（FX-2237bb 引入，FX-2237bg 恢复自动挂载）
 *
 * FX-2237bb 时期为了「判断是不是画布把 App 弄崩」，这里做过一版手动开关
 * （点按钮才挂画布，还配了两条面包屑标记）。真正的崩溃原因已经查明并修掉
 * （创作中心浮层在 UI 线程调用 `clearTimeout`，见 `CHANGES/2026-12-13_fx2237bf-*`），
 * 所以那个开关已经没意义了 —— 恢复成**进页面就正常显示画布**。
 *
 * 保留的只有一件事：画布渲染抛 JS 异常时兜一层，别把整页拖死。
 */
import React from 'react';
import {StyleSheet, View, type StyleProp, type ViewStyle} from 'react-native';
import {colors, radius, space} from '../../../design/tokens';
import {Text} from '../../../ui/Text';
import {Icon} from '../../../ui/Icon';

type Props = {
  size: number;
  children: React.ReactNode;
  /** 圆角：默认按 size/2（圆形表盘）。 */
  round?: boolean;
  style?: StyleProp<ViewStyle>;
  /** 换步骤/换稿时重置错误兜底（FX-2319：不能让一次异常把后面所有步骤的画布永久判死）。 */
  resetKey?: string | number;
};

class CanvasBoundary extends React.Component<
  {children: React.ReactNode; resetKey?: string | number},
  {failed: boolean}
> {
  state = {failed: false};
  static getDerivedStateFromError() {
    return {failed: true};
  }
  componentDidUpdate(prevProps: {resetKey?: string | number}) {
    /* 只换步骤/换稿时清掉 failed；同一屏持续出错不会死循环重试。 */
    if (this.state.failed && prevProps.resetKey !== this.props.resetKey) {
      this.setState({failed: false});
    }
  }
  componentDidCatch(error: unknown) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const {mark} = require('../../../app/breadcrumb');
      mark(`canvas:error:${String((error as Error)?.message ?? error).slice(0, 80)}`);
    } catch {
      /* 面包屑失败不影响兜底 UI */
    }
  }
  render() {
    if (this.state.failed) {
      return (
        <View style={styles.fallback}>
          <Icon name="sliders" size={22} color="muted2" />
          <Text variant="caption" color="muted2" style={styles.centerText}>
            预览画布出了点问题，编辑面板照常可用
          </Text>
        </View>
      );
    }
    return this.props.children as React.ReactElement;
  }
}

export function CanvasStage({size, children, round = true, style, resetKey}: Props) {
  return (
    <View
      style={[
        {width: size, height: size, borderRadius: round ? size / 2 : radius.lg, overflow: 'hidden'},
        style,
      ]}>
      <CanvasBoundary resetKey={resetKey}>{children}</CanvasBoundary>
    </View>
  );
}

const styles = StyleSheet.create({
  fallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.s,
    backgroundColor: colors.panel2,
    paddingHorizontal: space.l,
  },
  centerText: {
    textAlign: 'center',
  },
});
