import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  AccessibilityInfo,
  findNodeHandle,
  KeyboardAvoidingView,
  Linking,
  Modal,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import Animated, {useAnimatedStyle, useReducedMotion, useSharedValue, withTiming} from 'react-native-reanimated';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, shadow, space} from '../../design/tokens';
import {easing, material, motionMs} from '../../design/motion';
import {isIOS} from '../../design/platform';
import {Text} from '../../ui/Text';
import {Avatar} from '../../ui/Avatar';
import {Icon, type IconName} from '../../ui/Icon';
import {Pressable} from '../../ui/Pressable';
import {Button} from '../../ui/Button';
import {Sheet} from '../../ui/Sheet';
import {useToast} from '../../ui/Toast';
import {DynamicBrand} from '../../ui/DynamicBrand';
import {useAccount} from '../../app/providers/AccountProvider';
import {useSiteConfig} from '../../app/providers/SiteConfigProvider';
import {useFavorites} from '../../app/providers/FavoritesProvider';
import contract from '../../shared/ui-contract';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;

type MenuItem = {
  key: keyof RootStackParamList;
  label: string;
  hint: string;
  icon: IconName;
  params?: Record<string, unknown>;
};

const CREATE_ITEMS: MenuItem[] = [
  {key: 'AuthorHome', label: '我的作者主页', hint: '别人点进你时看到的主页', icon: 'profile'},
  {key: 'Drafts', label: '管理我的表盘', hint: '上架、停用、删除', icon: 'dial'},
  {key: 'Submissions', label: '我的投稿', hint: '审核进度与结果', icon: 'download'},
];

const GENERAL_ITEMS: MenuItem[] = [
  {key: 'Settings', label: '设置', hint: '缓存、版本更新、关注我们', icon: 'settings'},
];

const CONTENT_ITEMS: MenuItem[] = [
  {key: 'Collections', label: '我的合集', hint: '你建的合集', icon: 'folder'},
  {key: 'Favorites', label: '云收藏', hint: '账号里的收藏', icon: 'heart'},
  {key: 'OfflineCenter', label: '离线内容', hint: '下载过的表盘', icon: 'cloud'},
  {key: 'Sessions', label: '登录设备', hint: '管理正在登录的手机', icon: 'lock'},
];

export function ProfileScreen() {
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const {favorites} = useFavorites();
  const account = useAccount();
  const site = useSiteConfig();
  const toast = useToast();
  const [loginVisible, setLoginVisible] = useState(false);
  const loginAnchor = useRef<View>(null);
  const reduceMotion = useReducedMotion();
  const dialogOpacity = useSharedValue(0);
  const dialogScale = useSharedValue<number>(material.dialogScale);
  useEffect(() => {
    if (loginVisible) {
      dialogOpacity.value = withTiming(1, {duration: motionMs(material.dialog), easing: easing.decel});
      dialogScale.value = withTiming(1, {duration: motionMs(material.dialog), easing: easing.decel});
    } else {
      dialogOpacity.value = 0;
      dialogScale.value = material.dialogScale;
    }
  }, [loginVisible, dialogOpacity, dialogScale]);
  const dialogStyle = useAnimatedStyle(() => ({
    opacity: reduceMotion ? 1 : dialogOpacity.value,
    transform: [{scale: reduceMotion ? 1 : dialogScale.value}],
  }));
  /* Android 返回键 / Esc 同一件事；关闭后把焦点还给「登录」入口。 */
  const closeLogin = useCallback(() => {
    setLoginVisible(false);
    setTimeout(() => {
      const node = findNodeHandle(loginAnchor.current);
      if (node) AccessibilityInfo.setAccessibilityFocus(node);
    }, 320);
  }, []);
  const [handle, setHandle] = useState('');
  const [password, setPassword] = useState('');
  const [logging, setLogging] = useState(false);
  const [loginError, setLoginError] = useState('');

  const menuCard = (title: string, icon: IconName, items: MenuItem[]) => (    <View style={styles.card}>
      <View style={styles.cardHead}>
        <Icon name={icon} size={17} color="accent" />
        <Text variant="secondary" weight="700" style={styles.cardTitle}>
          {title}
        </Text>
      </View>
      {items.map((item, i) => (
        <Pressable
          key={`${item.label}-${i}`}
          onPress={() => nav.navigate(item.key as never, item.params as never)}
          scaleTo={0.99}
          style={[styles.menuRow, i > 0 && styles.menuRowBorder]}>
          <View style={styles.menuIcon}>
            <Icon name={item.icon} size={19} color="accent" />
          </View>
          <View style={styles.menuMeta}>
            <Text variant="caption" weight="600">
              {item.label}
            </Text>
            <Text variant="label" color="muted2" style={styles.menuHint}>
              {item.hint}
            </Text>
          </View>
          <Icon name="chevronRight" size={16} color="muted2" />
        </Pressable>
      ))}
    </View>
  );

  return (
    <Animated.View style={[{flex: 1}]}>
      <ScrollView
        style={styles.root}
        contentContainerStyle={{paddingTop: insets.top + space.l, paddingBottom: insets.bottom + 100}}
        showsVerticalScrollIndicator={false}>
        <View style={styles.topbar}>
          <Text variant="headline" weight="700" style={styles.headline}>
            个人中心
          </Text>
          <DynamicBrand brand={site.brand} height={34} />
        </View>

        {account.user ? (
          <View style={styles.profileCard}>
            <Avatar name={account.user.displayName} size={64} uri={account.user.avatarUrl} />
            <View style={styles.profileMeta}>
              <Text variant="headline" weight="700" numberOfLines={1}>
                {account.user.displayName}
              </Text>
              <Text variant="caption" color="muted" style={styles.line}>
                @{account.user.handle}
              </Text>
              <Text variant="label" color="muted2" style={styles.line}>
                {account.user.regNo ? `第 ${account.user.regNo} 位注册` : ''}
              </Text>
            </View>
            <Pressable onPress={() => nav.navigate('MeCenter')} scaleTo={0.94} style={styles.settingsPill}>
              <Text variant="label" weight="600" color="muted">
                账号
              </Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.guestCard}>
            <View style={styles.guestHead}>
              <View style={styles.guestIcon}>
                <Icon name="profile" size={22} color="accent" />
              </View>
              <View style={styles.guestMeta}>
                <Text variant="secondary" weight="700">
                  登录后开始用表盘社区
                </Text>
                <Text variant="caption" color="muted" style={styles.line}>
                  用引力号登录，就能投稿、同步收藏、管理作者主页。
                </Text>
              </View>
            </View>
            <View style={styles.guestActions}>
              <View ref={loginAnchor} collapsable={false}>
                <Button label="登录" onPress={() => setLoginVisible(true)} style={styles.guestAction} />
              </View>
              <Button
                label="注册"
                variant="secondary"
                onPress={() => nav.navigate('Register')}
                style={styles.guestAction}
              />
            </View>
          </View>
        )}

        {account.user ? (
          <>
            {menuCard('创作中心', 'star', CREATE_ITEMS)}
            {menuCard('我的内容', 'heart', CONTENT_ITEMS)}


          </>
        ) : null}

        {menuCard('通用', 'settings', GENERAL_ITEMS)}

        {site.icp ? (
          <View style={styles.legal}>
            <Pressable
              onPress={() => void Linking.openURL(contract.LINKS.icp)}
              scaleTo={0.98}
              accessibilityLabel={`备案号 ${site.icp}，打开工信部备案查询`}>
              <Text variant="label" color="muted2" align="center">
                {site.icp}
              </Text>
            </Pressable>
          </View>
        ) : null}
      </ScrollView>

      <Modal transparent visible={loginVisible} animationType="none" onRequestClose={closeLogin}>
        <KeyboardAvoidingView
          behavior={isIOS ? 'padding' : 'height'}
          style={styles.loginStage}>
          <Pressable containerStyle={StyleSheet.absoluteFill} onPress={closeLogin} />
          <Animated.View accessible accessibilityViewIsModal style={[styles.loginCard, dialogStyle]}>
<View style={styles.loginBody}>
                <Text variant="headline" weight="700" style={styles.loginTitle}>
                  登录引力号
                </Text>
                <Text variant="caption" color="muted" style={styles.loginHint}>
                  用你的引力号登录。
                </Text>
                <TextInput
                  value={handle}
                  onChangeText={value => { setHandle(value); setLoginError(''); }}
                  placeholder="账号或邮箱"
                  placeholderTextColor={colors.muted2}
                  autoCapitalize="none"
                  textContentType="none"
                  autoComplete="off"
                  style={styles.input}
                />
                <TextInput
                  value={password}
                  onChangeText={value => { setPassword(value); setLoginError(''); }}
                  placeholder="密码"
                  placeholderTextColor={colors.muted2}
                  secureTextEntry
                  /* iOS 26 的密码 AutoFill 走 SafariServices，已知会在手势阶段崩（RN #54658）。 */
                  textContentType="oneTimeCode"
                  autoComplete="off"
                  style={styles.input}
                />
                {loginError ? (
                  <Text variant="label" color="err" style={styles.fieldError}>
                    {loginError}
                  </Text>
                ) : null}
                <Button
                  label={logging ? '正在登录…' : '登录'}
                  loading={logging}
                  disabled={!handle.trim() || !password}
                  onPress={() => {
                    setLogging(true);
                    account
                      .login(handle, password)
                      .then(u => {
                        closeLogin();
                        setPassword('');
                        setLoginError('');
                        toast.show(`已登录：${u.displayName}`, 'ok');
                      })
                      .catch(e => setLoginError(e instanceof Error ? e.message : '登录失败'))
                      .finally(() => setLogging(false));
                  }}
                  full
                />
                <View style={styles.authLinks}>
                  <Pressable
                    onPress={() => {
                      closeLogin();
                      nav.navigate('Register');
                    }}
                    scaleTo={0.98}>
                    <Text variant="caption" color="accent">
                      注册账号
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      closeLogin();
                      nav.navigate('Forgot');
                    }}
                    scaleTo={0.98}>
                    <Text variant="caption" color="muted">
                      忘记密码
                    </Text>
                  </Pressable>
                </View>
          </View>
          </Animated.View>
        </KeyboardAvoidingView>
      </Modal>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  topbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.screenPadding,
    marginBottom: space.l,
  },
  headline: {fontSize: 26},
  brandLogo: {width: 108, height: 34},
  profileCard: {
    marginHorizontal: space.screenPadding,
    marginBottom: space.m,
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: colors.panel,
    borderRadius: radius.xl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    padding: space.l,
  },
  profileMeta: {flex: 1, marginLeft: space.m},
  guestCard: {
    marginHorizontal: space.screenPadding,
    backgroundColor: colors.panel,
    borderRadius: radius.xl,
    padding: space.l,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  guestHead: {flexDirection: 'row', alignItems: 'flex-start'},
  guestIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentSoft,
  },
  guestMeta: {flex: 1, marginLeft: space.m},
  guestActions: {flexDirection: 'row', gap: space.s, marginTop: space.l},
  guestAction: {flex: 1},
  line: {marginTop: 1},
  settingsPill: {
    paddingHorizontal: space.m,
    paddingVertical: 6,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line2,
  },
  deviceRow: {
    marginHorizontal: space.screenPadding,
    marginTop: space.m,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.panel,
    borderRadius: radius.xl,
    padding: space.m,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  card: {
    marginHorizontal: space.screenPadding,
    marginTop: space.m,
    backgroundColor: colors.panel,
    borderRadius: radius.xl,
    padding: space.l,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  cardHead: {flexDirection: 'row', alignItems: 'center', marginBottom: space.m},
  cardTitle: {marginLeft: space.s},
  menuRow: {flexDirection: 'row', alignItems: 'center', paddingVertical: space.m},
  menuRowBorder: {borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line},
  menuIcon: {
    width: 38,
    height: 38,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentSoft,
  },
  menuMeta: {flex: 1, marginLeft: space.m},
  menuHint: {marginTop: 2},
  countRow: {paddingHorizontal: space.screenPadding, paddingTop: space.l, alignItems: 'center'},
  legal: {marginTop: space.xxl, alignItems: 'center', paddingHorizontal: space.screenPadding},
  loginStage: {flex: 1, backgroundColor: 'rgba(31,24,18,0.38)', alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.xl},
  loginCard: {width: '100%', maxWidth: 420, backgroundColor: colors.surface, borderRadius: radius.xl, padding: space.xl, ...shadow.card},
  loginBody: {paddingHorizontal: space.xl, paddingTop: space.l, paddingBottom: space.xl},
  loginTitle: {marginBottom: space.xs},
  loginHint: {marginBottom: space.m},
  fieldError: {marginTop: -space.xs, marginBottom: space.s},
  input: {
    height: 46,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    paddingHorizontal: space.m,
    color: colors.text,
    marginBottom: space.s,
  },
  authLinks: {flexDirection: 'row', justifyContent: 'space-between', marginTop: space.m},
});
