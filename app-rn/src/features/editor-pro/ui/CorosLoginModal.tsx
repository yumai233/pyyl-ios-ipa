/**
 * CorosLoginModal.tsx — 登录高驰账号（全 App 唯一入口，不是引力号）
 *
 * FX-2320（对齐 CorosLink 的连接/登录逻辑）：
 *   Link 的做法是**先登录高驰账号**，把 COROS 返回的手表认证私钥（login key）加密存在软件里；
 *   之后蓝牙连接时用这份密钥做 SystemBind（0xA5），所以读槽位/装表不需要每次再登。
 *   我们这个弹窗以前只调服务器的 `/api/coros/user/login`（官方模板目录用），
 *   **没有写本机 `auth.login` 的登录密钥** ⇒ 弹窗里登录完，BLE 仍认为没登录（读槽位报需要登录、
 *   详情页一直显示「登录后要求登录」）。
 *   现在统一为一次登录同时做两件事：
 *     ① `auth.login()`：本机引擎拿手表 RSA 密钥并固化到 `coros:credential`（重启自动恢复）；
 *     ② `auth.adoptBackend()`：把同一份 accessToken 交给服务器（官方模板/表盘目录同步用）。
 *   密码只用一次，提交后立刻清空 state；App 不保存密码。
 */
import React, {useState} from 'react';
import {ActivityIndicator, Modal, StyleSheet, TextInput, View} from 'react-native';
import {colors, radius, space} from '../../../design/tokens';
import {Pressable} from '../../../ui/Pressable';
import {Text} from '../../../ui/Text';
import {auth, type CorosRegion} from '../../../ble/auth';

const REGIONS: {id: CorosRegion; label: string}[] = [
  {id: 'cn', label: '中国'},
  {id: 'us', label: '国际'},
  {id: 'eu', label: '欧洲'},
];

export function CorosLoginPanel({
  onClose,
  onBound,
}: {
  onClose: () => void;
  onBound?: () => void;
}) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [region, setRegion] = useState<CorosRegion>('cn');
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
      /* ① 本机 COROS 登录：拿到手表认证私钥（持久保存在本机，重启自动恢复）——BLE 读槽位/装表靠它。 */
      await auth.login(email.trim(), password, region);
      /* ② 同一份 accessToken 同步给服务器（官方模板/官方表盘目录用）；没有引力号/网络失败不否定本机登录。 */
      await auth.adoptBackend().catch(() => false);
      setPassword('');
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
    <View style={styles.card}>
      <Text variant="headline" weight="800">登录高驰账号</Text>
      <Text variant="label" color="muted2" style={styles.hint}>
        用与手表配对的高驰账号登录：手表认证密钥会保存在本机（下次自动恢复，不用再登）；官方模板/官方表盘也用这个账号同步。密码只用一次，不保存在 App 里。切换账号会替换本机旧账号的密钥；退出只退云端会话，不删手表密钥。
      </Text>
      <TextInput
        style={styles.input}
        value={email}
        onChangeText={setEmail}
        placeholder="高驰账号（邮箱）"
        placeholderTextColor={colors.muted2}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="email-address"
      />
      <TextInput
        style={styles.input}
        value={password}
        onChangeText={setPassword}
        placeholder="密码"
        placeholderTextColor={colors.muted2}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
      />
      <View style={styles.regions}>
        {REGIONS.map(item => {
          const on = region === item.id;
          return (
            <Pressable
              key={item.id}
              onPress={() => setRegion(item.id)}
              accessibilityRole="button"
              accessibilityLabel={`地区：${item.label}`}
              accessibilityState={{selected: on}}
              /* FX-2774：Pressable 的 style 落内层，外层容器不吃 flex —— 必须给 containerStyle，
                 否则三个地区按钮会被 flex:1 压成没有文字的小条（登录弹窗「选择地区空白」）。 */
              containerStyle={styles.regionCell}
              style={[styles.region, on && styles.regionOn]}>
              <Text
                variant="secondary"
                weight={on ? '700' : '600'}
                color={on ? 'accent' : 'text'}
                style={styles.regionText}>
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {error ? <Text variant="label" color="err">{error}</Text> : null}
      <View style={styles.actions}>
        <Pressable onPress={onClose} style={styles.cancel}>
          <Text variant="caption" weight="700">取消</Text>
        </Pressable>
        <Pressable onPress={() => void submit()} style={styles.submit} disabled={busy}>
          {busy ? <ActivityIndicator color={colors.onAccent} /> : <Text variant="caption" weight="800" color="onAccent">登录高驰</Text>}
        </Pressable>
      </View>
    </View>
  );
}

export function CorosLoginModal({
  visible,
  onClose,
  onBound,
}: {
  visible: boolean;
  onClose: () => void;
  onBound?: () => void;
}) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.mask}>
        <CorosLoginPanel onClose={onClose} onBound={onBound} />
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
  /* FX-2774：flex 必须挂外层容器（Pressable 的 style 只作用于内层）。 */
  regionCell: {flex: 1},
  region: {
    minHeight: 40,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.sand,
  },
  regionOn: {backgroundColor: colors.accentPill},
  regionText: {textAlign: 'center', includeFontPadding: false},
  actions: {flexDirection: 'row', justifyContent: 'flex-end', gap: 10, paddingTop: 4},
  cancel: {paddingHorizontal: 16, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.sand},
  submit: {minWidth: 120, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.accent},
});
