import React, {useState} from 'react';
import {ScrollView, StyleSheet, TextInput, View} from 'react-native';
import {useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, radius, space} from '../../design/tokens';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Icon} from '../../ui/Icon';
import {Button} from '../../ui/Button';
import {useToast} from '../../ui/Toast';
import {accountCall} from '../../web/account/client';
import {useAccount} from '../../app/providers/AccountProvider';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** 原生注册（站点账号）。成功后尝试直接登录。 */
export function RegisterScreen() {
  const nav = useNavigation<Nav>();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const account = useAccount();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');

  const submit = async () => {
    setBusy(true);
    setFormError('');
    try {
      const res = await accountCall('POST', '/api/account/register', {
        email: email.trim(),
        displayName: name.trim() || undefined,
        password,
      });
      if (res.status !== 200 && res.status !== 201) {
        throw new Error(String(res.body?.message || '注册失败'));
      }
      toast.show(String(res.body?.message || '注册成功'), 'ok');
      try {
        await account.login(email.trim(), password);
        nav.goBack();
      } catch (e) {
        toast.show(e instanceof Error ? e.message : '请手动登录', 'normal');
      }
    } catch (e) {
      setFormError(e instanceof Error ? e.message : '注册失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()} accessibilityLabel="返回" scaleTo={0.9} style={styles.back}>
          <Icon name="back" size={20} color="text" />
        </Pressable>
        <Text variant="headline" weight="700">
          注册账号
        </Text>
        <View style={styles.back} />
      </View>
      <ScrollView contentContainerStyle={styles.body}>
        <Text variant="caption" color="muted" style={styles.hint}>
          注册后可以收藏、投稿和评论。用的是引力号，不是 COROS 账号。
        </Text>
        <Field label="邮箱" value={email} onChange={setEmail} placeholder="you@example.com" />
        <Field label="显示名（可选）" value={name} onChange={setName} placeholder="别人看到的名字" />
        <Field label="密码" value={password} onChange={setPassword} placeholder="至少 8 位" secure />
        {formError ? (
          <Text variant="label" color="err" style={styles.fieldError}>
            {formError}
          </Text>
        ) : null}
        <Button
          label={busy ? '正在注册…' : '注册'}
          loading={busy}
          disabled={!email.trim() || password.length < 8}
          onPress={() => void submit()}
          full
        />
        <Pressable onPress={() => nav.navigate('Forgot')} scaleTo={0.98} style={styles.link}>
          <Text variant="caption" color="accent">
            忘记密码？
          </Text>
        </Pressable>
      </ScrollView>
    </View>
  );
}

/** 原生找回密码（发重置链接到邮箱）。 */
export function ForgotScreen() {
  const nav = useNavigation<Nav>();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const [accountId, setAccountId] = useState('');
  const [busy, setBusy] = useState(false);

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()} accessibilityLabel="返回" scaleTo={0.9} style={styles.back}>
          <Icon name="back" size={20} color="text" />
        </Pressable>
        <Text variant="headline" weight="700">
          找回密码
        </Text>
        <View style={styles.back} />
      </View>
      <ScrollView contentContainerStyle={styles.body}>
        <Text variant="caption" color="muted" style={styles.hint}>
          填账号或邮箱；如果账号存在且留有邮箱，站点会发重置链接。没有邮箱的账号请联系站长。
        </Text>
        <Field label="账号或邮箱" value={accountId} onChange={setAccountId} placeholder="@handle 或邮箱" />
        <Button
          label={busy ? '提交中…' : '发送重置链接'}
          loading={busy}
          disabled={!accountId.trim()}
          onPress={() => {
            setBusy(true);
            accountCall('POST', '/api/account/forgot', {handle: accountId.trim(), email: accountId.trim()})
              .then(res => toast.show(String(res.body?.message || '如果账号存在，重置链接已发出'), 'ok'))
              .catch(e => toast.show(e instanceof Error ? e.message : '提交失败', 'err'))
              .finally(() => setBusy(false));
          }}
          full
        />
      </ScrollView>
    </View>
  );
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  secure,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  secure?: boolean;
}) {
  return (
    <View style={styles.field}>
      <Text variant="label" color="muted" style={styles.label}>
        {label}
      </Text>
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={colors.muted2}
        secureTextEntry={secure}
        autoCapitalize="none"
        /* iOS 26 的密码 AutoFill 会在 TextInput 上走 SafariServices，
           已知会在手势阶段抛 NSException 直接 abort（RN #54658）。
           这里按 OTP 处理 = 不弹密码填充/保存 UI，登录照常工作。 */
        textContentType={secure ? 'oneTimeCode' : 'none'}
        autoComplete={secure ? 'off' : 'off'}
        style={styles.input}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  header: {height: 52, flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.l},
  back: {width: 36, height: 36, alignItems: 'center', justifyContent: 'center'},
  body: {padding: space.screenPadding, gap: space.m},
  hint: {marginBottom: space.s, lineHeight: 20},
  fieldError: {marginTop: -space.s, marginBottom: space.m},
  field: {marginBottom: space.s},
  label: {marginBottom: space.xs},
  input: {
    height: 48,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    paddingHorizontal: space.l,
    color: colors.text,
    borderWidth: 1,
    borderColor: colors.line2,
  },
  link: {alignItems: 'center', paddingVertical: space.l},
});
