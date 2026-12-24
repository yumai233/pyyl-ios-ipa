/**
 * AccountLoginSheet —— 「登录引力号」卡片（全 App 唯一一份）。
 *
 * 站长 2026-12-12：
 *   「提示请登录引力号后使用，然后直接就把登录框弹出来，不要写太多界面，
 *    相当于把『我的』页那个登录卡片弹出来即可。」
 *
 * 视觉：居中卡片（不是底部抽屉），顶部一行「标题 + 叉」，提示语放在卡片**中间**（输入框上方），
 * 下面才是账号/密码与登录按钮 —— 整体竖直对齐。
 */
import React, {useEffect, useRef, useState} from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import {colors, radius, shadow, space} from '../design/tokens';
import {Text} from '../ui/Text';
import {Icon} from '../ui/Icon';
import {Button} from '../ui/Button';
import {HeaderPill} from '../ui/HeaderPill';
import {Pressable} from '../ui/Pressable';
import {useAccount} from '../app/providers/AccountProvider';
import {useSafeNavigation as useNavigation} from '../app/navigation/useSafeNavigation';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import type {RootStackParamList} from '../app/navigation/types';

type Props = {
  visible: boolean;
  onClose: () => void;
  /** 中间那句提示（默认「请登录引力号后使用」）。 */
  hint?: string;
  /** 登录成功后回调；不传就只关掉。 */
  onLoggedIn?: () => void;
};

export function AccountLoginSheet({
  visible,
  onClose,
  hint = '请登录引力号后使用',
  onLoggedIn,
}: Props) {
  const account = useAccount();
  const nav = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const [handle, setHandle] = useState('');
  const [password, setPassword] = useState('');
  const [logging, setLogging] = useState(false);
  const [error, setError] = useState('');
  /* 2026-12-25：先关闭登录 Modal、等原生退场后再跳转，避免「注册账号 / 忘记密码」点了没反应
     （iOS 在 Modal 退场动画期间 push 全屏页会被吞掉，用户要拉下通知栏才看到注册页）。 */
  const pendingNavRef = useRef<'Register' | 'Forgot' | null>(null);
  const navTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flushPendingNav = () => {
    if (navTimerRef.current) {
      clearTimeout(navTimerRef.current);
      navTimerRef.current = null;
    }
    const target = pendingNavRef.current;
    pendingNavRef.current = null;
    if (target) nav.navigate(target);
  };

  useEffect(() => {
    return () => {
      if (navTimerRef.current) clearTimeout(navTimerRef.current);
    };
  }, []);

  const close = () => {
    setPassword('');
    setError('');
    onClose();
  };

  const goAfterClose = (target: 'Register' | 'Forgot') => {
    pendingNavRef.current = target;
    close();
    if (navTimerRef.current) clearTimeout(navTimerRef.current);
    /* iOS 的 fade Modal 退场约 300ms；Android 没有 onDismiss 兜底，统一定时。 */
    navTimerRef.current = setTimeout(flushPendingNav, Platform.OS === 'ios' ? 360 : 260);
  };

  const submit = () => {
    if (logging) return;
    setLogging(true);
    setError('');
    account
      .login(handle, password)
      .then(() => {
        setPassword('');
        onClose();
        onLoggedIn?.();
      })
      .catch(e => setError(e instanceof Error ? e.message : '登录失败'))
      .finally(() => setLogging(false));
  };

  return (
    <Modal transparent visible={visible} animationType="fade" onRequestClose={close} onDismiss={flushPendingNav}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.stage}>
        <Pressable containerStyle={StyleSheet.absoluteFill} onPress={close} />
        <View accessible accessibilityViewIsModal style={styles.card}>
          <View style={styles.head}>
            <View style={styles.headSide} />
            <Text variant="headline" weight="700" style={styles.title}>
              登录引力号
            </Text>
            <HeaderPill label="关闭" onPress={close} />
          </View>

          {/* 提示放中间：说明「为什么现在要登录」 */}
          <Text variant="caption" color="muted" align="center" style={styles.hint}>
            {hint}
          </Text>

          <TextInput
            value={handle}
            onChangeText={v => {
              setHandle(v);
              setError('');
            }}
            placeholder="账号或邮箱"
            placeholderTextColor={colors.muted2}
            autoCapitalize="none"
            autoCorrect={false}
            textContentType="none"
            autoComplete="off"
            style={styles.input}
          />
          <TextInput
            value={password}
            onChangeText={v => {
              setPassword(v);
              setError('');
            }}
            placeholder="密码"
            placeholderTextColor={colors.muted2}
            secureTextEntry
            textContentType="oneTimeCode"
            autoComplete="off"
            style={styles.input}
          />
          {error ? (
            <Text variant="label" color="err" style={styles.error}>
              {error}
            </Text>
          ) : null}
          <Button
            label={logging ? '正在登录…' : '登录'}
            loading={logging}
            disabled={!handle.trim() || !password || logging}
            onPress={submit}
            full
          />
          <View style={styles.links}>
            <Pressable
              onPress={() => goAfterClose('Register')}
              scaleTo={0.98}>
              <Text variant="caption" color="accent">
                注册账号
              </Text>
            </Pressable>
            <Pressable
              onPress={() => goAfterClose('Forgot')}
              scaleTo={0.98}>
              <Text variant="caption" color="muted">
                忘记密码
              </Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  stage: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.screenPadding,
    backgroundColor: 'rgba(23,19,17,0.32)',
  },
  card: {
    width: '100%',
    maxWidth: 420,
    borderRadius: radius.xl,
    backgroundColor: colors.surface,
    padding: space.l,
    gap: space.s,
    ...shadow.card,
  },
  head: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  headSide: {width: 56, height: 36, alignItems: 'center', justifyContent: 'center'},
  title: {flex: 1, textAlign: 'center'},
  closeCircle: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.panel2,
  },
  hint: {lineHeight: 20, paddingHorizontal: space.s, marginTop: space.xs},
  input: {
    height: 48,
    borderRadius: radius.md,
    paddingHorizontal: space.m,
    backgroundColor: colors.panel2,
    color: colors.text,
  },
  error: {marginTop: -space.xs},
  links: {flexDirection: 'row', justifyContent: 'space-between', marginTop: space.xs},
});
