import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  AccessibilityInfo,
  Clipboard,
  findNodeHandle,
  KeyboardAvoidingView,
  Linking,
  Modal,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import Svg, {Path} from 'react-native-svg';
import {DEFAULT_FOLLOW_CONFIG, openFollowTarget} from '../../app/follow-links';
import Animated, {useAnimatedStyle, useReducedMotion, useSharedValue, withTiming} from 'react-native-reanimated';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useSafeNavigation as useNavigation} from '../../app/navigation/useSafeNavigation';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, shadow, space} from '../../design/tokens';
import {easing, material, motionMs} from '../../design/motion';
import {isIOS} from '../../design/platform';
import {Text} from '../../ui/Text';
import {Avatar} from '../../ui/Avatar';
import {Icon, type IconName} from '../../ui/Icon';
import {Pressable} from '../../ui/Pressable';
import {TopBarBackdrop} from '../../ui/TopBarBackdrop';
import {Button} from '../../ui/Button';
import {AccountLoginSheet} from '../../components/AccountLoginSheet';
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
  {key: 'Thanks', label: '致谢与贡献者', hint: '感谢让跑有引力更好的人', icon: 'heart'},
];

const CONTENT_ITEMS: MenuItem[] = [
  /* 2026-12-14：合集暂时不露出（站长：「暂时用不上」）；路由与数据保留，接回只需加一行。 */
  {key: 'Favorites', label: '我的收藏', hint: '账号里的收藏', icon: 'heart'},
  {key: 'OfflineCenter', label: '离线内容', hint: '已缓存表盘与待上传', icon: 'cloud'},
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
  /* Android 返回键 / Esc 同一件事；关闭后把焦点还给「登录」入口。 */
  const closeLogin = useCallback(() => {
    setLoginVisible(false);
    setTimeout(() => {
      const node = findNodeHandle(loginAnchor.current);
      if (node) AccessibilityInfo.setAccessibilityFocus(node);
    }, 320);
  }, []);

  const menuCard = (title: string, icon: IconName, items: MenuItem[]) => (    <View style={styles.card}>
      <View style={styles.cardHead}>
        <Icon name={icon} size={17} color="accent" />
        <Text variant="headline" weight="700" style={styles.cardTitle}>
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
            {/* FX-2177：去掉每行下面的注释，主标题直接放大。 */}
            <Text variant="secondary" weight="700">
              {item.label}
            </Text>
          </View>
          <Icon name="chevronRight" size={16} color="muted2" />
        </Pressable>
      ))}
    </View>
  );

  return (
    <Animated.View style={[{flex: 1}]}>
      <TopBarBackdrop height={insets.top + 52} />
      <View style={[styles.topbar, styles.topbarOverlay, {paddingTop: insets.top, height: insets.top + 52, marginBottom: 0}]}>
        <Text variant="headline" weight="700">
          个人中心
        </Text>
        <DynamicBrand brand={site.brand} height={34} />
      </View>
      <ScrollView
        style={styles.root}
        contentContainerStyle={{paddingTop: insets.top + space.l + 52 + space.l, paddingBottom: insets.bottom + 100}}
        showsVerticalScrollIndicator={false}>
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

        {/* FX-2709：「关注我们」卡片从设置移到「我的」最下方、备案号上方。
            按站长要求上面不放照片/二维码，只放一个微信图标。 */}
        <View style={styles.followCard}>
          <View style={styles.wechatIcon}>
            <Svg width={38} height={34} viewBox="0 0 576 512">
              <Path
                fill="#22C15E"
                d="M385.2 167.6c6.4 0 12.6.3 18.8.8C387.4 90.3 303.3 32 208 32 93.1 32 0 103.5 0 192c0 46.3 25.2 88.2 64.7 116.4L46.1 384.6l69.8-34.9c25.1 7.1 51.6 10.9 79.1 10.9 8.7 0 17.3-.4 25.8-1.1-5.4-18.6-8.3-38.2-8.3-58.3 0-99.3 81.4-133.6 173.7-133.6zM136 160c-13.3 0-24-10.7-24-24s10.7-24 24-24 24 10.7 24 24-10.7 24-24 24zm144 0c-13.3 0-24-10.7-24-24s10.7-24 24-24 24 10.7 24 24-10.7 24-24 24zm96 96c-88.4 0-160 57.3-160 128s71.6 128 160 128c18.8 0 36.8-2.7 53.6-7.6l50.4 28.3-13.4-46.6C516.9 455.3 576 419.2 576 384c0-70.7-71.6-128-160-128zm-56 88c-13.3 0-24-10.7-24-24s10.7-24 24-24 24 10.7 24 24-10.7 24-24 24zm112 0c-13.3 0-24-10.7-24-24s10.7-24 24-24 24 10.7 24 24-10.7 24-24 24z"
              />
            </Svg>
          </View>
          <Text variant="secondary" weight="700" align="center" style={styles.followTitle}>
            关注我们
          </Text>
          <Text variant="caption" color="muted" align="center" style={styles.followSub}>
            微信搜索公众号「{DEFAULT_FOLLOW_CONFIG.wechatName}」
          </Text>
          <View style={styles.followActions}>
            <Button label="打开微信" variant="secondary" size="small" onPress={() => void openFollowTarget('wechat', DEFAULT_FOLLOW_CONFIG)} />
            <Button
              label="复制公众号名"
              variant="ghost"
              size="small"
              onPress={() => {
                Clipboard.setString(DEFAULT_FOLLOW_CONFIG.wechatName);
                toast.show(`已复制公众号名「${DEFAULT_FOLLOW_CONFIG.wechatName}」`, 'ok');
              }}
            />
          </View>
        </View>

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

      <AccountLoginSheet
        visible={loginVisible}
        hint="用你的引力号登录：发布、投稿、同步收藏都靠它。"
        onClose={closeLogin}
        onLoggedIn={() => toast.show('已登录', 'ok')}
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  topbar: {
    height: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.screenPadding,
    marginBottom: space.l,
  },
  topbarOverlay: {position: 'absolute', left: 0, right: 0, top: 0, zIndex: 3, backgroundColor: 'transparent'},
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
  legal: {marginTop: space.xl, alignItems: 'center', paddingHorizontal: space.screenPadding},
  followCard: {
    marginHorizontal: space.screenPadding,
    marginTop: space.m,
    backgroundColor: colors.panel,
    borderRadius: radius.xl,
    padding: space.l,
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  wechatIcon: {width: 52, height: 52, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(34,193,94,0.10)'},
  followTitle: {marginTop: space.s},
  followSub: {marginTop: 4, lineHeight: 18},
  followActions: {flexDirection: 'row', gap: space.s, marginTop: space.m},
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
