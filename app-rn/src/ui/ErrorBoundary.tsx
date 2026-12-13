/**
 * ErrorBoundary —— 渲染期异常兜底（FX-2166 / FX-2237au）。
 *
 * 站长 2026-12-11：「点击创作中心那些按钮很容易闪退」。RN release 里未捕获的渲染异常会直接关掉页面；
 * 这里把异常收住，显示可读信息 + 「重试」，至少能看见是哪一处出错。
 *
 * FX-2237au：顺便把渲染异常也写进崩溃日志（下次启动能看「上次闪退」）；
 * 可选 `onBack` —— 编辑器里出错时能直接回上一层，不用杀进程。
 *
 * 注意：它只能接渲染/生命周期异常，事件回调里的异常仍走全局 handler。
 */
import React from 'react';
import {StyleSheet, View} from 'react-native';
import {colors, radius, space} from '../design/tokens';
import {Text} from './Text';
import {Button} from './Button';
import {recordCrash} from '../app/crashLog';

type Props = {children: React.ReactNode; onBack?: () => void};
type State = {error: Error | null; componentStack: string};

export class ErrorBoundary extends React.Component<Props, State> {
  state: State = {error: null, componentStack: ''};

  static getDerivedStateFromError(error: Error): Partial<State> {
    return {error};
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    /* FX-2189：把**出错组件栈**也留下 —— 站长截图就能直接指到文件/行。
       （以前只有 message，定位「Text strings must be rendered…」只能靠猜。） */
    const stack = String(info?.componentStack || '');
    this.setState({componentStack: stack});
    recordCrash('render', {message: error?.message, stack: `${error?.stack || ''}\n${stack}`});
    console.error('[ErrorBoundary]', error?.message, error?.stack, stack);
  }

  render(): React.ReactNode {
    const {error, componentStack} = this.state;
    if (!error) return this.props.children;
    const detail = [String(error.message || error), componentStack.trim()].filter(Boolean).join('\n\n');
    return (
      <View style={styles.root}>
        <Text variant="headline" weight="700">
          这个页面出错了
        </Text>
        <Text variant="caption" color="muted" style={styles.message} numberOfLines={10}>
          {detail.slice(0, 900)}
        </Text>
        <Text variant="label" color="muted2" style={styles.note}>
          这段错误已记录到本机；下次打开 App 会弹「上次闪退」。
        </Text>
        <Button label="重试" onPress={() => this.setState({error: null, componentStack: ''})} />
        {this.props.onBack ? (
          <Button
            label="返回上一层"
            variant="secondary"
            onPress={() => {
              this.setState({error: null, componentStack: ''});
              this.props.onBack?.();
            }}
          />
        ) : null}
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
  note: {textAlign: 'center', lineHeight: 17},
});
