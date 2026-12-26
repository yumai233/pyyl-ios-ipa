/**
 * AccountLoginSheet —— 「登录引力号」卡片（全 App 唯一一份）。
 *
 * 站长 2026-12-12：
 *   「提示请登录引力号后使用，然后直接就把登录框弹出来，不要写太多界面，
 *    相当于把『我的』页那个登录卡片弹出来即可。」
 *
 * 视觉：居中卡片（不是底部抽屉），顶部一行「标题 + 叉」，提示语放在卡片**中间**（输入框上方），
 * 下面才是账号/密码与登录按钮 —— 整体竖直对齐。
 *
 * 2026-12-26：拆成两份壳、同一张卡片：
 *   · `AccountLoginCard` —— 纯卡片（不带原生 Modal），给底部抽屉（Sheet）内嵌用；
 *   · `AccountLoginSheet` —— 包一层原生 Modal，给根部 `LoginPromptHost` 用。
 *   原因：原生 Modal 不能叠着开（登录框闪一下不见 + 整页卡死）。
 */
import React, {useState} from 'react';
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
import {Button} from '../ui/Button';
import {HeaderPill} from '../ui/HeaderPill';
import {Pressable} from '../ui/Pressable';
import {useAccount} from '../app/providers/AccountProvider';
import {useSafeNavigation as useNavigation} from '../app/navigation/useSafeNavigation';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import type {RootStackParamList} from '../app/navigation/types';

/* 「注册账号 / 忘记密码」要先关掉登录卡片、等原生退场后再导航。
   定时器放模块级：卡片内嵌在抽屉里时，点下去卡片立刻卸载，组件内 cleanup 会把定时器清掉。 */
type NavLike = {navigate: (target: 'Register' | 'Forgot') => void};
let pendingNavTarget: 'Register' | 'Forgot' | null = null;
let pendingNavNav: NavLike | null = null;
let pendingNavTimer: ReturnType<typeof setTimeout> | null = null;

export function flushLoginNav(): void {
  if (pendingNavTimer) {
    clearTimeout(pendingNavTimer);
    pendingNavTimer = null;
  }
  const target = pendingNavTarget;
  const nav = pendingNavNav;
  pendingNavTarget = null;
  pendingNavNav = null;
  if (target && nav) {
    try {
      nav.navigate(target);
    } catch {
      /* 页面已不在也不影响 */
    }
  }
}

function scheduleLoginNav(nav: NavLike, target: 'Register' | 'Forgot'): void {
  pendingNavTarget = target;
  pendingNavNav = nav;
  if (pendingNavTimer) clearTimeout(pendingNavTimer);
  /* iOS 的 fade Modal 退场约 300ms；Android 没有 onDismiss 兜底，统一定时。 */
  pendingNavTimer = setTimeout(flushLoginNav, Platform.OS === 'ios' ? 360 : 260);
}

type CardProps = {
  onClose: () => void;
  /** 中间那句提示（默认「请登录引力号后使用」）。 */
  hint?: string;
  /** 登录成功后回调；不传就只关掉。 */
  onLoggedIn?: () => void;
};

export function AccountLoginCard({
  onClose,
  hint = '请登录引力号后使用',
  onLoggedIn,
}: CardProps) {
  const account = useAccount();
  const nav = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const [handle, setHandle] = useState('');
  const [password, setPassword] = useState('');
  const [logging, setLogging] = useState(false);
  const [error, setError] = useState('');

  const close = () => {
    setPassword('');
    setError('');
    onClose();
  };

  const goAfterClose = (target: 'Register' | 'Forgot') => {
    close();
    scheduleLoginNav(nav, target);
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
    <View style={styles.stage}>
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
    </View>
  );
}

type SheetProps = {
  visible: boolean;
  onClose: () => void;
  hint?: string;
  onLoggedIn?: () => void;
};

export function AccountLoginSheet({
  visible,
  onClose,
  hint = '请登录引力号后使用',
  onLoggedIn,
}: SheetProps) {
  return (
    <Modal transparent visible={visible} animationType="fade" onRequestClose={onClose} onDismiss={flushLoginNav}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.modalStage}>
        <AccountLoginCard hint={hint} onClose={onClose} onLoggedIn={onLoggedIn} />
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalStage: {flex: 1},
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