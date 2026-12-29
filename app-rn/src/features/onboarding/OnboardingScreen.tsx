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
import React, {useEffect, useRef, useState} from 'react';
import {Modal, ScrollView, StatusBar, StyleSheet, TextInput, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, radius, space} from '../../design/tokens';
import {auth, COROS_LOGIN_REGIONS, type CorosRegion} from '../../ble/auth';
import {useWatchConnection} from '../../ble/useWatchConnection';
import {Text} from '../../ui/Text';
import {Button} from '../../ui/Button';
import {Icon} from '../../ui/Icon';
import {Pressable} from '../../ui/Pressable';
import {WatchConnectSheet} from '../../components/WatchConnectSheet';
import {requestEngineHost} from '../../engine/host/mount';
import {shareFullDiagnostics} from '../../app/diagnostics/share';
import {logRuntime, maskAccount} from '../../app/diagnostics/runtimeLog';


export function OnboardingScreen({onDone}: {onDone: () => void}) {
  const insets = useSafeAreaInsets();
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
  const iconTapTimesRef = useRef<number[]>([]);
  const sharingRef = useRef(false);

  const topPad = Math.max(insets.top, StatusBar.currentHeight ?? 0);

  /* 2026-12-28：登录页一进来就预热引擎舱（隐藏 WebView），用户输完账号密码时引擎通常已就绪，
     不再等点击登录才开始加载。失败原因会记入运行日志，供顶部图标点 5 下分享诊断。 */
  useEffect(() => {
    logRuntime('onboarding', 'screen-mount', {alreadyLoggedIn: auth.isLoggedIn()});
    requestEngineHost();
  }, []);

  /* 隐藏入口：连续点顶部图标 5 下（4 秒内）→ 调起系统分享，把登录失败原因、引擎舱状态、
     手机型号/系统/WebView 版本、最近运行日志打包成 TXT 分享给站长排查。界面不提示、不弹窗。 */
  const handleIconPress = () => {
    try {
      const now = Date.now();
      const taps = iconTapTimesRef.current.filter(t => now - t < 4000);
      taps.push(now);
      iconTapTimesRef.current = taps;
      if (taps.length < 5) return;
      iconTapTimesRef.current = [];
      if (sharingRef.current) return;
      sharingRef.current = true;
      logRuntime('onboarding', 'diagnostics-share-triggered', {taps: 5});
      void shareFullDiagnostics('onboarding-login-icon-5tap')
        .then(res => {
          logRuntime('onboarding', 'diagnostics-share-result', {
            ok: res.ok,
            method: res.method,
            error: res.error || '',
            textLength: res.textLength ?? 0,
          });
        })
        .catch(e => {
          logRuntime('onboarding', 'diagnostics-share-error', {
            error: String((e as Error)?.message || e),
          });
        })
        .finally(() => {
          sharingRef.current = false;
        });
    } catch {
      /* 诊断入口失败不影响登录 */
    }
  };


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
    logRuntime('onboarding', 'submit-login', {
      account: maskAccount(account),
      region,
      engineWarm: true,
    });
    try {
      await auth.login(account, password, region);
      setPassword('');
      setReady(true);
    } catch (e) {
      const msg = e instanceof Error ? e.message : '登录失败';
      logRuntime('onboarding', 'login-error-shown', {message: msg});
      setError(msg);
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
        <Pressable
          onPress={handleIconPress}
          containerStyle={styles.keyCircle}
          style={styles.keyCircleInner}
          accessibilityRole="image"
          accessibilityLabel="登录图标"
          accessibilityHint={undefined}>
          <Icon name={ready ? 'check' : 'lock'} size={38} color={colors.accent} strokeWidth={2.2} />
        </Pressable>

        <Text variant="title" weight="700" align="center" style={styles.title}>
          {ready ? '连接手表' : '登录高驰'}
        </Text>
        <Text variant="caption" color="muted" align="center" style={styles.subtitle}>
          {ready
            ? '现在把手表连上：之后装表盘都走蓝牙；以后打开 App 会自动连回这只表，连不上时在设备页或装机页点一下就能重连。'
            : '用与手表配对的高驰账号登录；手表认证密钥只保存在本机，下次打开自动恢复，密码不保存。'}
        </Text>

        {ready ? (
          /* FX-2709：连接成功不再跳到旧的「手表密钥已就绪」页 —— 放大居中的手表
             连同「大功告成 / 进入软件」一起留在连接悬浮页里。这里只留连接前的入口；
             如果已经连上而悬浮页被关掉，就给一个「进入软件」按钮。 */
          <View style={styles.connectCard}>
            <View style={styles.connectIcon}>
              <Icon name={conn.connected ? 'check' : 'bluetooth'} size={conn.connected ? 34 : 30} color={colors.accent} strokeWidth={conn.connected ? 2.6 : undefined} />
            </View>
            <Text variant="secondary" weight="700" align="center">
              {conn.connected ? `已连接 · ${conn.connected.target?.label || conn.connected.name}` : conn.connectingId ? '正在连接…' : '把手机和手表放在一起'}
            </Text>
            <Text variant="caption" color="muted" align="center" style={styles.connectHint}>
              {conn.connected ? '手表已经连上，可以进入软件了。' : '点下面的按钮就能找到附近的手表。'}
            </Text>
            {conn.error && !conn.connected ? (
              <Text variant="label" color="err" align="center" style={styles.connectError}>
                {conn.error}
              </Text>
            ) : null}
            <Button
              label={conn.connected ? '进入软件' : '查找我的手表'}
              full
              onPress={() => (conn.connected ? onDone() : setScanVisible(true))}
            />
            {conn.connected ? null : <Button label="先逛逛" variant="ghost" size="small" onPress={onDone} />}
          </View>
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
      {/* 账号冲突确认：紧凑居中卡片，按钮并排、下方不再留一大片空白。 */}
      <Modal
        visible={confirmOpen}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setConfirmOpen(false)}>
        <View style={styles.confirmMask}>
          <Pressable
            containerStyle={StyleSheet.absoluteFill}
            onPress={() => setConfirmOpen(false)}
            accessibilityLabel="关闭登录确认"
          />
          <View style={styles.confirmCard} accessibilityViewIsModal>
            <View style={styles.confirmHead}>
              <View style={styles.confirmIcon}>
                <Icon name="profile" size={18} color="accent" />
              </View>
              <Text variant="secondary" weight="700" style={styles.confirmTitle}>
                你的账号可能已在别处登录
              </Text>
            </View>
            <Text variant="caption" color="muted" style={styles.confirmText}>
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
        </View>
      </Modal>

      <WatchConnectSheet
        visible={scanVisible}
        scanOnOpen
        inline
        onClose={() => setScanVisible(false)}
        connectedStay={{
          title: '大功告成',
          subtitle: '手表已经连上，可以进入软件了',
          buttonLabel: '进入软件',
          onPress: () => {
            setScanVisible(false);
            onDone();
          },
        }}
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
    backgroundColor: colors.accentSoft,
    marginTop: space.s,
  },
  keyCircleInner: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 48,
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
  confirmMask: {
    flex: 1,
    backgroundColor: 'rgba(20,14,10,0.42)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.xxl,
  },
  confirmCard: {
    width: '100%',
    maxWidth: 340,
    backgroundColor: colors.panel,
    borderRadius: radius.xl,
    padding: space.l,
    gap: space.m,
  },
  confirmHead: {flexDirection: 'row', alignItems: 'center', gap: space.s},
  confirmIcon: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmTitle: {flex: 1, minWidth: 0, lineHeight: 21},
  confirmText: {lineHeight: 20},
  confirmActions: {flexDirection: 'row', gap: space.s, marginTop: space.xs},
  confirmActionCell: {flex: 1, minWidth: 0},
});
