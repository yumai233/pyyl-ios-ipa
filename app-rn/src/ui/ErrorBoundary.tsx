/**
 * ErrorBoundary —— 渲染期异常兜底（FX-2166）。
 *
 * 站长 2026-12-11：「点击创作中心那些按钮很容易闪退」。RN release 里未捕获的渲染异常会直接关掉页面；
 * 这里把异常收住，显示可读信息 + 「重试」，至少能看见是哪一处出错。
 *
 * 注意：它只能接渲染/生命周期异常，事件回调里的异常仍走全局 handler。
 */
import React from 'react';
import {StyleSheet, View} from 'react-native';
import {colors, radius, space} from '../design/tokens';
import {Text} from './Text';
import {Button} from './Button';

type Props = {children: React.ReactNode};
type State = {error: Error | null};

export class ErrorBoundary extends React.Component<Props, State> {
  state: State = {error: null};

  static getDerivedStateFromError(error: Error): State {
    return {error};
  }

  componentDidCatch(error: Error): void {
    /* 打一条日志，方便用 `adb logcat` / Xcode 控制台回捞。 */
    console.error('[ErrorBoundary]', error?.message, error?.stack);
  }

  render(): React.ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <View style={styles.root}>
        <Text variant="headline" weight="700">
          这个页面出错了
        </Text>
        <Text variant="caption" color="muted" style={styles.message} numberOfLines={6}>
          {String(this.state.error.message || this.state.error)}
        </Text>
        <Button label="重试" onPress={() => this.setState({error: null})} />
      </View>
    );
  }
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.xl,
    gap: space.m,
    backgroundColor: colors.bg,
  },
  message: {textAlign: 'center'},
});
