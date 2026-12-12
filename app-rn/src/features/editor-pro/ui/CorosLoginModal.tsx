/**
 * CorosLoginModal.tsx — 绑定「自己的高驰账号」（不是引力号）
 *
 * 密码只在本次请求里用一次，提交后立刻清空 state；App 不落盘。
 * 绑定成功后，官方模板/官方表盘会优先用这个用户自己的会话（服务端按用户隔离）。
 */
import React, {useState} from 'react';
import {ActivityIndicator, Modal, StyleSheet, TextInput, View} from 'react-native';
import {colors, radius, space} from '../../../design/tokens';
import {Pressable} from '../../../ui/Pressable';
import {Text} from '../../../ui/Text';
import {corosUserLogin} from '../../../data/remote/corosAccount';

const REGIONS: {id: string; label: string}[] = [
  {id: 'cn', label: '中国'},
  {id: 'us', label: '国际'},
  {id: 'eu', label: '欧洲'},
];

export function CorosLoginModal({
  visible,
  onClose,
  onBound,
}: {
  visible: boolean;
  onClose: () => void;
  onBound?: () => void;
}) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [region, setRegion] = useState('cn');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    if (busy) return;
    if (!email.trim() || !password) {
      setError('请输入高驰账号（邮箱）与密码。');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await corosUserLogin(email.trim(), password, region);
      setPassword('');
      if (!result.ok) {
        setError(result.message || '高驰登录失败');
        return;
      }
      setEmail('');
      onBound?.();
      onClose();
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.mask}>
        <View style={styles.card}>
          <Text variant="headline" weight="800">绑定我的高驰账号</Text>
          <Text variant="label" color="muted2" style={styles.hint}>
            官方模板 / 官方表盘会用**你自己的高驰账号**查询；密码只用一次，不保存在 App 里。
          </Text>
          <TextInput
            style={styles.input}
            value={email}
            onChangeText={setEmail}
            placeholder="高驰账号（邮箱）"
            placeholderTextColor={colors.tertiary}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="email-address"
          />
          <TextInput
            style={styles.input}
            value={password}
            onChangeText={setPassword}
            placeholder="密码"
            placeholderTextColor={colors.tertiary}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
          />
          <View style={styles.regions}>
            {REGIONS.map(item => (
              <Pressable
                key={item.id}
                onPress={() => setRegion(item.id)}
                style={[styles.region, region === item.id && styles.regionOn]}>
                <Text variant="caption" weight={region === item.id ? '800' : '600'} color={region === item.id ? 'accent' : 'muted'} style={{textAlign: 'center'}}>
                  {item.label}
                </Text>
              </Pressable>
            ))}
          </View>
          {error ? <Text variant="label" color="err">{error}</Text> : null}
          <View style={styles.actions}>
            <Pressable onPress={onClose} style={styles.cancel}>
              <Text variant="caption" weight="700">取消</Text>
            </Pressable>
            <Pressable onPress={() => void submit()} style={styles.submit} disabled={busy}>
              {busy ? <ActivityIndicator color={colors.onAccent} /> : <Text variant="caption" weight="800" color="onAccent">登录并绑定</Text>}
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  mask: {flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', alignItems: 'center', justifyContent: 'center', padding: space.l},
  card: {width: '100%', maxWidth: 420, backgroundColor: colors.panel, borderRadius: radius.xl, padding: space.l, gap: 10},
  hint: {lineHeight: 17},
  input: {
    minHeight: 42,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line,
    paddingHorizontal: space.m,
    color: colors.text,
    backgroundColor: colors.bg,
  },
  regions: {flexDirection: 'row', gap: 8},
  /* FX-2227：中国 / 欧洲 / 全球 三个按钮等宽排一行（以前由文字撑开，宽窄不一）。 */
  region: {flex: 1, alignItems: 'center', paddingHorizontal: 12, paddingVertical: 8, borderRadius: radius.pill, backgroundColor: colors.sand},
  regionOn: {backgroundColor: colors.accentPill},
  actions: {flexDirection: 'row', justifyContent: 'flex-end', gap: 10, paddingTop: 4},
  cancel: {paddingHorizontal: 16, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.sand},
  submit: {minWidth: 120, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.accent},
});
