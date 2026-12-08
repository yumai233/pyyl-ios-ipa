import React from 'react';
import {ScrollView, StyleSheet, Text, View} from 'react-native';
import {colors, radius, space} from '../design/tokens';
import {Pressable} from '../ui/Pressable';
import {recordCrash} from './crashLog';

type Props = {children: React.ReactNode};
type State = {error: Error | null};

/**
 * 渲染期兜底：任何屏幕在渲染时抛异常，都退到一张「出错了 + 重试」的卡片，
 * 而不是白屏。错误同时写入 `diag:errors`，设置 → 诊断日志里能看到。
 */
export class ErrorBoundary extends React.Component<Props, State> {
  state: State = {error: null};

  static getDerivedStateFromError(error: Error): State {
    return {error};
  }

  componentDidCatch(error: Error): void {
    recordCrash('render', error);
  }

  render(): React.ReactNode {
    const {error} = this.state;
    if (!error) return this.props.children;
    return (
      <View style={styles.root}>
        <ScrollView contentContainerStyle={styles.card}>
          <Text style={styles.title}>这一页没能显示</Text>
          <Text style={styles.body}>已经记下这条错误，重新打开这一页通常就能继续。</Text>
          <Text style={styles.detail} numberOfLines={6}>
            {String(error.message || error)}
          </Text>
          <Pressable onPress={() => this.setState({error: null})} scaleTo={0.97} style={styles.btn}>
            <Text style={styles.btnText}>重试</Text>
          </Pressable>
        </ScrollView>
      </View>
    );
  }
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg, justifyContent: 'center'},
  card: {padding: space.screenPadding},
  title: {fontSize: 18, fontWeight: '700', color: colors.text},
  body: {marginTop: space.s, fontSize: 14, lineHeight: 20, color: colors.muted},
  detail: {
    marginTop: space.m,
    padding: space.m,
    borderRadius: radius.md,
    backgroundColor: colors.panel,
    color: colors.muted2,
    fontSize: 12,
    lineHeight: 17,
  },
  btn: {
    marginTop: space.l,
    alignSelf: 'flex-start',
    paddingHorizontal: space.l,
    paddingVertical: 10,
    borderRadius: radius.md,
    backgroundColor: colors.accent,
  },
  btnText: {color: colors.onAccent, fontWeight: '700'},
});
