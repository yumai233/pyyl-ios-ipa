/**
 * OnboardingScreen —— 首次设置：登录高驰（拿手表密钥）→ 当场连手表 → 进首页。
 *
 * 站长 2026-12-12：
 *   · 第一步标题叫「登录高驰」，不要再叫「手表密钥」；
 *   · 地区三张卡太小，看不清点哪个 ⇒ 改成整行大卡；
 *   · 「账号可能已在别处登录」保留，但**不许提名任何竞品**；
 *   · 拿到密钥后就在这一屏连接手表（现场扫描 + 连接），连上直接去首页；
 *   · 连接过程不许教用户「去手表设置里配对」——直接就能连。
 */
import React, {useState} from 'react';
import {ScrollView, StatusBar, StyleSheet, TextInput, View, useWindowDimensions} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, radius, space} from '../../design/tokens';
import {auth, COROS_LOGIN_REGIONS, type CorosRegion} from '../../ble/auth';
import {useWatchConnection} from '../../ble/useWatchConnection';
import {Text} from '../../ui/Text';
import {Button} from '../../ui/Button';
import {Icon} from '../../ui/Icon';
import {Pressable} from '../../ui/Pressable';
import {Sheet} from '../../ui/Sheet';
import {WatchConnectSheet} from '../../components/WatchConnectSheet';


export function OnboardingScreen({onDone}: {onDone: () => void}) {
  const insets = useSafeAreaInsets();
  const {height: windowHeight} = useWindowDimensions();
  const conn = useWatchConnection();
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [region, setRegion] = useState<CorosRegion>('cn');
  const [showPassword, setShowPassword] = useState(false);
  const [logging, setLogging] = useState(false);
  const [error, setError] = useState('');
  /* 提交前先说明「会让另一个设备上的会话退出」，让用户自己决定。 */
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [scanVisible, setScanVisible] = useState(false);
  const [ready, setReady] = useState(auth.isLoggedIn());

  const topPad = Math.max(insets.top, StatusBar.currentHeight ?? 0);


  const startLogin = () => {
    if (logging) return;
    if (!account.trim() || !password) {
      setError('请输入高驰账号（邮箱）与密码');
      return;
    }
    setError('');
    setConfirmOpen(true);
  };

  const submitLogin = async () => {
    setConfirmOpen(false);
    setLogging(true);
    setError('');
    try {
      await auth.login(account, password, region);
      setPassword('');
      setReady(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : '登录失败');
    } finally {
      setLogging(false);
    }
  };

  return (
    <View style={[styles.root, {paddingTop: topPad}]}>
      <View style={styles.topbar}>
        <Text variant="headline" weight="700">
          引力表盘
        </Text>
        <View style={styles.step}>
          <Text variant="label" color="muted">
            {ready ? '首次设置 · 连接手表' : '首次设置 · 登录高驰'}
          </Text>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={[styles.body, {paddingBottom: insets.bottom + 28}]}
        showsVerticalScrollIndicator={false}>
        <View style={styles.keyCircle}>
          <Icon name={ready ? 'check' : 'lock'} size={38} color={colors.accent} strokeWidth={2.2} />
        </View>

        <Text variant="title" weight="700" align="center" style={styles.title}>
          {ready ? '手表密钥已就绪' : '登录高驰'}
        </Text>
        <Text variant="caption" color="muted" align="center" style={styles.subtitle}>
          {ready
            ? '现在把手表连上：之后装表盘都走蓝牙；以后打开 App 会自动连回这只表，连不上时在设备页或装机页点一下就能重连。'
            : '用与手表配对的高驰账号登录；手表认证密钥只保存在本机，下次打开自动恢复，密码不保存。'}
        </Text>

        {ready ? (
          conn.connected ? (
            /* 站长 2026-12-12：连上不自动跳，给一个「大功告成」，让用户自己点进去。 */
            <View style={styles.connectCard}>
              <View style={styles.connectIcon}>
                <Icon name="check" size={34} color={colors.accent} strokeWidth={2.6} />
              </View>
              <Text variant="title" weight="700" align="center">
                大功告成
              </Text>
              <Text variant="caption" color="muted" align="center" style={styles.connectHint}>
                {conn.connected.target?.label || conn.connected.name} 已经连上。
                以后在设备页或装机页点一下「连接上次的手表」就能连回，登录也不会掉。
              </Text>
              <Button label="进入软件" full onPress={onDone} />
            </View>
          ) : (
            <View style={styles.connectCard}>
              <View style={styles.connectIcon}>
                <Icon name="bluetooth" size={30} color={colors.accent} />
              </View>
              <Text variant="secondary" weight="700" align="center">
                {conn.connectingId ? '正在连接…' : '把手机和手表放在一起'}
              </Text>
              <Text variant="caption" color="muted" align="center" style={styles.connectHint}>
                点下面的按钮就能找到附近的手表。
              </Text>
              {conn.error ? (
                <Text variant="label" color="err" align="center" style={styles.connectError}>
                  {conn.error}
                </Text>
              ) : null}
              <Button label="查找我的手表" full onPress={() => setScanVisible(true)} />
              <Button label="先逛逛" variant="ghost" size="small" onPress={onDone} />
            </View>
          )
        ) : (
          <View style={styles.card}>
            <View style={styles.field}>
              <Icon name="profile" size={18} color={colors.muted2} />
              <TextInput
                value={account}
                onChangeText={v => {
                  setAccount(v);
                  setError('');
                }}
                placeholder="高驰账号（邮箱或手机号）"
                placeholderTextColor={colors.muted2}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                style={styles.input}
              />
            </View>
            <View style={styles.field}>
              <Icon name="lock" size={18} color={colors.muted2} />
              <TextInput
                value={password}
                onChangeText={v => {
                  setPassword(v);
                  setError('');
                }}
                placeholder="密码"
                placeholderTextColor={colors.muted2}
                secureTextEntry={!showPassword}
                style={styles.input}
              />
              <Pressable
                onPress={() => setShowPassword(v => !v)}
                scaleTo={0.9}
                accessibilityLabel={showPassword ? '隐藏密码' : '显示密码'}
                style={styles.eye}>
                <Icon name={showPassword ? 'eyeOff' : 'eye'} size={18} color={colors.muted2} />
              </Pressable>
            </View>

            <View style={styles.regions}>
              {COROS_LOGIN_REGIONS.map(item => {
                const on = region === item.id;
                return (
                  <Pressable
                    key={item.id}
                    onPress={() => setRegion(item.id)}
                    scaleTo={0.97}
                    accessibilityLabel={`地区：${item.label}`}
                    accessibilityState={{selected: on}}
                    /* FX-2237ap：三个地区按钮等宽铺满一行，左右与上面的输入框对齐。
                       Pressable 的 `style` 落在内层，外层容器不吃 flex —— 必须给 containerStyle。 */
                    containerStyle={styles.regionCell}
                    style={[styles.regionRow, on && styles.regionRowOn]}>
                    <Text variant="secondary" weight={on ? '700' : '600'} color={on ? 'accent' : 'text'}>
                      {item.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {error ? (
              <Text variant="label" color="err" style={styles.error}>
                {error}
              </Text>
            ) : null}

            <Button
              label={logging ? '正在登录…' : '登录高驰'}
              full
              loading={logging}
              disabled={logging}
              onPress={startLogin}
            />
            <Text variant="label" color="muted2" align="center" style={styles.footnote}>
              密码只发给高驰，我们不保存；登录后也不会保留账号密码。
            </Text>
          </View>
        )}
      </ScrollView>

      {/* 站长 2026-12-12：不许提名任何竞品，只说「另一个设备」。
          FX-2692：固定 0.34 高度在小屏/有底部安全区的手机上会把「取消」裁到屏幕外；
          现在按内容高度 + 底部安全区实时算高度比例，去掉无意义的拖拽把手，按钮改为等宽一行。 */}
      <Sheet
        visible={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        heightRatio={Math.max(0.3, Math.min(0.72, (252 + insets.bottom) / Math.max(1, windowHeight)))}
        grabber={false}
        expandable={false}>
        <View style={[styles.confirm, {paddingBottom: insets.bottom + space.l}]}>
          <Text variant="secondary" weight="700" align="center">
            你的账号可能已在别处登录
          </Text>
          <Text variant="caption" color="muted" align="center" style={styles.confirmText}>
            继续登录会让另一个设备上的登录退出，之后可以在那边重新登录。
          </Text>
          <View style={styles.confirmActions}>
            <View style={styles.confirmActionCell}>
              <Button label="取消" variant="secondary" full onPress={() => setConfirmOpen(false)} />
            </View>
            <View style={styles.confirmActionCell}>
              <Button label="继续登录" full onPress={() => void submitLogin()} />
            </View>
          </View>
        </View>
      </Sheet>

      <WatchConnectSheet
        visible={scanVisible}
        scanOnOpen
        inline
        onClose={() => setScanVisible(false)}
        onConnected={() => setScanVisible(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  topbar: {
    height: 44,
    paddingHorizontal: space.screenPadding,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  step: {backgroundColor: colors.panel2, borderRadius: radius.pill, paddingHorizontal: space.m, paddingVertical: 4},
  body: {paddingHorizontal: space.screenPadding, paddingTop: 0},
  keyCircle: {
    width: 96,
    height: 96,
    borderRadius: 48,
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentSoft,
    marginTop: space.s,
  },
  title: {marginTop: space.m},
  subtitle: {marginTop: space.s, paddingHorizontal: space.m, lineHeight: 20},
  card: {
    marginTop: space.l,
    padding: space.l,
    borderRadius: radius.lg,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    gap: space.s,
  },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 48,
    borderRadius: radius.md,
    paddingHorizontal: space.m,
    backgroundColor: colors.panel2,
  },
  input: {flex: 1, marginLeft: space.s, color: colors.text, padding: 0},
  eye: {padding: space.xs},
  regions: {flexDirection: 'row', gap: space.s},
  /* 外层容器负责三等分（Pressable 的 style 只作用于内层）。 */
  regionCell: {flex: 1},
  regionRow: {
    height: 52,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    borderWidth: 1,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
  },
  regionRowOn: {borderColor: colors.accent, backgroundColor: colors.accentSoft},
  connectError: {lineHeight: 19, marginTop: space.xs, marginBottom: space.xs},
  error: {marginTop: -space.xs},
  footnote: {marginTop: space.xs},
  connectCard: {
    marginTop: space.l,
    padding: space.l,
    borderRadius: radius.lg,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    gap: space.s,
  },
  connectIcon: {alignSelf: 'center', marginBottom: space.xs},
  connectHint: {lineHeight: 20, marginBottom: space.xs},
  confirm: {paddingHorizontal: space.l, paddingTop: space.m, gap: space.m},
  confirmText: {lineHeight: 20},
  confirmActions: {flexDirection: 'row', gap: space.s, marginTop: space.xs},
  confirmActionCell: {flex: 1, minWidth: 0},
});
