import React from 'react';
import {BackHandler, Platform, StyleSheet, useWindowDimensions, View} from 'react-native';
import {useNavigation, useNavigationState} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {createNativeStackNavigator} from '@react-navigation/native-stack';
import {createBottomTabNavigator, type BottomTabBarProps} from '@react-navigation/bottom-tabs';
import {colors} from '../../design/tokens';
import {nav} from '../../design/platform';
import {ErrorBoundary} from '../../ui/ErrorBoundary';
import {Icon, type IconName} from '../../ui/Icon';
import {BlurView} from '@react-native-community/blur';
import {Pressable} from '../../ui/Pressable';
import {Text, textChildren} from '../../ui/Text';
import {TopProgressiveBlur} from '../../ui/TopProgressiveBlur';
import type {RootStackParamList, TabParamList} from './types';
import {HomeScreen} from '../../features/market/HomeScreen';
import {MarketScreen} from '../../features/market/MarketScreen';
import {EngageScreen} from '../../features/engage/EngageScreen';
import {DetailScreen} from '../../features/detail/DetailScreen';
import {TabFade} from '../../ui/TabFade';
import {EnterFade} from '../../ui/EnterFade';
import {AuthorScreen} from '../../features/author/AuthorScreen';
import {EditorProScreen} from '../../features/editor-pro/EditorProScreen';
import {LoginPromptHost} from '../LoginPromptHost';
import {CrashNotice} from '../CrashNotice';
import {WizardScreen} from '../../features/editor/WizardScreen';
import {DeviceScreen} from '../../features/device/DeviceScreen';
import {InstallScreen} from '../../features/install/InstallScreen';
import {ProfileScreen} from '../../features/profile/ProfileScreen';
import {CreateTabScreen} from '../../features/create/CreateTabScreen';
import {DraftsScreen} from '../../features/drafts/DraftsScreen';
import {FavoritesScreen} from '../../features/profile/FavoritesScreen';
import {OfflineCenterScreen} from '../../features/profile/OfflineCenterScreen';
import {SettingsScreen} from '../../features/profile/SettingsScreen';
import {DiagnosticsScreen} from '../../features/profile/DiagnosticsScreen';
import {MeCenterScreen} from '../../features/profile/MeCenterScreen';
import {SessionsScreen} from '../../features/profile/SessionsScreen';
import {AuthorHomeScreen} from '../../features/profile/AuthorHomeScreen';
import {SubmissionsScreen} from '../../features/profile/SubmissionsScreen';
import {CollectionsScreen} from '../../features/profile/CollectionsScreen';
import {CollectionDetailScreen} from '../../features/profile/CollectionDetailScreen';
import {GroupDetailScreen} from '../../features/profile/GroupDetailScreen';
import {RegisterScreen, ForgotScreen} from '../../features/profile/AuthScreens';

const Stack = createNativeStackNavigator<RootStackParamList>();
const Tab = createBottomTabNavigator<TabParamList>();

/** 用系统 tab 形态（iOS UITabBar / Android BottomNavigationView 的视觉惯例），不再自绘悬浮胶囊。 */
const TAB_META: Record<keyof TabParamList, {label: string; icon: IconName; studio?: boolean}> = {
  Home: {label: '表盘', icon: 'dial'},
  Device: {label: '设备', icon: 'device'},
  Engage: {label: '社区', icon: 'compass'},
  Profile: {label: '我的', icon: 'profile'},
  Create: {label: '创作', icon: 'plus', studio: true},
};

/**
 * 切 tab：只做**轻量淡入**（FX-2191：站长 2026-12-11「切页仍然卡顿」）。
 * 以前是 translateX + opacity 双动画：整屏列表每帧都要重排/重绘，中低端机必卡。
 * 现在只改 opacity（合成层，不触发布局），并把各 tab 改成一启动就挂载（`lazy: false`），
 * 首帧挂载的开销不再落在"点下去的那一帧"。
 */
function TabScene({children}: {children: React.ReactNode; index: number}) {
  /* FX-2237t：不透明底 + 不做整屏透明度动画。
     以前切 tab 时整屏 opacity 从 0.72 起，底下另一页会透出来；
     安卓上动画偶尔停住，就变成「首页上盖着创作中心草稿卡」的鬼影。 */
  return (
    <View style={{flex: 1, backgroundColor: colors.bg}}>
      <TabFade>{children}</TabFade>
    </View>
  );
}

const HomeTab = () => (
  <TabScene index={0}>
    <HomeScreen />
  </TabScene>
);
const EngageTab = () => (
  <TabScene index={1}>
    <EngageScreen />
  </TabScene>
);
const CreateTab = () => (
  <TabScene index={2}>
    <CreateTabScreen />
  </TabScene>
);
const DeviceTab = () => (
  <TabScene index={3}>
    <DeviceScreen asTab />
  </TabScene>
);
const ProfileTab = () => (
  <TabScene index={4}>
    <ProfileScreen />
  </TabScene>
);

/**
 * 点底栏加号：橙色圆钮先轻弹一下，创作中心随即淡入。
 *
 * FX-2180：旧实现把一个**覆盖全屏**的橙色圆做 scale（`diameter` 是屏幕对角线的两倍），
 * 还开了硬件纹理；同时内容要等动画过半才挂载 ⇒
 * 大幅纹理 + 挂载整棵创作页一起卡，用户看到的就是「停在橙色圆很久才进界面」。
 * 现在只动一个 52px 的小圆（不生成大纹理），内容**立刻挂载**、200ms 淡入。
 */
/**
 * 点底栏加号：创作中心直接全屏盖上；进入时只在内容层做轻量淡入。
 */
function CreateLaunchOverlay({visible, onClose}: {visible: boolean; onClose: () => void; origin?: {x: number; y: number} | null}) {
  const [mounted, setMounted] = React.useState(visible);

  React.useEffect(() => {
    if (visible) setMounted(true);
  }, [visible]);

  const close = React.useCallback(() => {
    setMounted(false);
    onClose();
  }, [onClose]);

  /* 父级直接把 visible 设回 false（没走 close）时，也要卸载，不能留一层半透明内容。 */
  React.useEffect(() => {
    if (visible || !mounted) return;
    setMounted(false);
  }, [visible, mounted]);

  /* 没有 Modal，Android 返回键要自己拦截，否则会直接退出 App。 */
  const closeRef = React.useRef(close);
  closeRef.current = close;
  React.useEffect(() => {
    if (!mounted) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      closeRef.current();
      return true;
    });
    return () => sub.remove();
  }, [mounted]);

  if (!mounted) return null;

  return (
    <View style={styles.revealRoot} pointerEvents={visible ? 'auto' : 'none'}>
      <View style={[StyleSheet.absoluteFill, styles.revealBg]} />
      <View style={[StyleSheet.absoluteFill, styles.revealContent]}>
        <EnterFade>
          <CreateTabScreen embedded onClose={close} />
        </EnterFade>
      </View>
    </View>
  );
}

const FLOATING_BAR_HEIGHT = nav.height;

/**
 * 底栏（FX-2191：站长 2026-12-11「字都是乱的 + 切页卡顿」）。
 *
 * 只做最简单的事：一个胶囊 + 4 个 tab + 中间圆钮。
 * 不用 BlurView / 不用 worklet / 不用 SVG 光晕 —— 那些在安卓上会花屏、也会拖慢切页。
 */
function AppTabBar({state, navigation, onOpenCreate}: BottomTabBarProps & {onOpenCreate: () => void}) {
  const insets = useSafeAreaInsets();
  const {width} = useWindowDimensions();
  const barWidth = Math.min(width - 32, 520);
  /* FX-2237i：iOS 底部安全区比安卓大，再叠 +8 会把胶囊推得太高；这里只保留一部分安全区。 */
  const ios = Platform.OS === 'ios';
  const barBottom = ios ? Math.max(insets.bottom - 16, 8) : insets.bottom + 8;
  /* 2026-12-14（站长 3.42.163）：iPhone 上加号与四个 tab 明显错位 —— 圆钮的底边必须跟着胶囊走。
     胶囊中心 = barBottom + FLOATING_BAR_HEIGHT / 2；圆钮 52 高 ⇒ 底边 = 中心 - 26 = barBottom + 5。
     以前 iOS 用 `insets.bottom - 28` 当圆钮底边，比胶囊中心低了十几像素，这就是偏移的来源。 */
  const fabBottom = barBottom + (FLOATING_BAR_HEIGHT - 52) / 2;
  /* iPhone 选中态要一层弥散光；Android 保持实色（FX-2191：安卓阴影/模糊会糊成白块）。 */
  const glow = ios;
  const tabs = state.routes.filter(route => !TAB_META[route.name as keyof TabParamList].studio);
  const currentKey = state.routes[state.index]?.key;

  const renderTab = (route: (typeof state.routes)[number]) => {
    const meta = TAB_META[route.name as keyof TabParamList];
    const focused = currentKey === route.key;
    return (
      <Pressable
        key={route.key}
        accessibilityRole="button"
        accessibilityLabel={meta.label}
        accessibilityState={{selected: focused}}
        onPress={() => {
          const event = navigation.emit({type: 'tabPress', target: route.key, canPreventDefault: true});
          if (!focused && !event.defaultPrevented) navigation.navigate(route.name as never);
        }}
        containerStyle={styles.barItem}
        style={styles.barItemInner}>
        {textChildren(
          <>
            <View style={[styles.barIconRing, focused && styles.barIconRingOn, focused && glow && styles.barIconRingGlow]}>
              {focused && glow ? <View pointerEvents="none" style={styles.barGlowIos} /> : null}
              <Icon name={meta.icon} size={21} color={focused ? 'accent' : 'muted'} filled={focused} />
            </View>
            <Text
              variant="label"
              weight={focused ? '800' : '600'}
              color={focused ? 'accent' : 'muted2'}
              numberOfLines={1}
              style={styles.barLabel}>
              {meta.label}
            </Text>
          </>,
        )}
      </Pressable>
    );
  };

  return (
    <View pointerEvents="box-none" style={[styles.barWrap, {paddingBottom: barBottom}]}>
      <View
        style={[
          styles.barPill,
          {width: barWidth},
          Platform.OS === 'ios' && styles.barPillIos,
        ]}>
        {Platform.OS === 'ios' ? (
          /* FX-2237d（站长 2026-12-12）：「iOS 底部悬浮 tab 栏后面的模糊似乎已经没有了」。
             这是**有平台原因**的材质差异：iOS 用系统材质模糊，Android 保持实色胶底
             （FX-2191 实测安卓 BlurView 会白块/花屏）。形状、高度、图标、字号两端一致。*/
          <BlurView
            pointerEvents="none"
            style={StyleSheet.absoluteFill}
            blurType="chromeMaterialLight"
            blurAmount={18}
            reducedTransparencyFallbackColor="rgba(255,255,255,0.9)"
          />
        ) : null}
        {tabs.slice(0, 2).map(renderTab)}
        <View style={styles.barGap} />
        {tabs.slice(2).map(renderTab)}
      </View>
      <View pointerEvents="box-none" style={[styles.barFabSlot, {bottom: fabBottom}]}>
        {textChildren(
          <Pressable
            onPress={onOpenCreate}
            containerStyle={styles.centerFab}
            style={styles.centerFabInner}
            accessibilityLabel="创作">
            <Icon name="plus" size={26} color="onAccent" strokeWidth={2.2} />
          </Pressable>,
        )}
      </View>
    </View>
  );
}

/**
 * FX-2237au：给两个编辑器各包一层 ErrorBoundary ——
 * 渲染崩了也不会整页死掉，能看到错误并「返回上一层」，同时写进崩溃日志。
 */
function withEditorBoundary(Component: React.ComponentType<any>) {
  return function EditorWithBoundary(props: any) {
    return (
      <ErrorBoundary
        onBack={() => {
          if (props?.navigation?.canGoBack?.()) props.navigation.goBack();
        }}>
        <Component {...props} />
      </ErrorBoundary>
    );
  };
}

/**
 * FX-2237be：包好的编辑器组件必须是**模块级常量**。
 *
 * 以前写成 `component={withEditorBoundary(WizardScreen)}` —— 每次 RootNavigator 重渲染都会
 * 生成一个**新的组件类型**，React 会把整屏卸载再挂载。编辑器挂上之后，只要有个 Provider
 * （账号 / 站点配置）迟到更新一次，页面就被重挂一次 —— 在原生栈里就是「页面闪一下就没了」，
 * 而且 JS 层什么都看不到（原生重建过程中出错）。
 */
const WizardWithBoundary = withEditorBoundary(WizardScreen);
const DetailWithBoundary = withEditorBoundary(DetailScreen);
const EditorProWithBoundary = withEditorBoundary(EditorProScreen);

/* 设置页要显示版本号：用模块级变量 + 稳定组件，避免内联渲染函数
   每次渲染都换一个组件类型（同上，会导致整屏重挂）。 */
let currentAppVersion = '';
function SettingsScreenWithVersion() {
  return <SettingsScreen version={currentAppVersion} />;
}

function Tabs({initialTab}: {initialTab?: keyof TabParamList}) {  const [launch, setLaunch] = React.useState(false);
  return (
    <>
      <Tab.Navigator
        initialRouteName={initialTab}
        screenOptions={{
          headerShown: false,
          /* FX-2191：以前 lazy 让每个 tab 第一次点开才挂载，那一帧就是主要的卡顿来源；
             现在启动时一次性挂好（freezeOnBlur 保证后台不重渲），切页只做轻量淡入。 */
          lazy: false,
          freezeOnBlur: true,
        }}
        tabBar={props => <AppTabBar {...props} onOpenCreate={() => setLaunch(true)} />}>
        <Tab.Screen name="Home" component={HomeTab} options={{title: '表盘'}} />
        <Tab.Screen name="Engage" component={EngageTab} options={{title: '社区'}} />
        <Tab.Screen name="Create" component={CreateTab} options={{title: '创作', lazy: true}} />
        <Tab.Screen name="Device" component={DeviceTab} options={{title: '设备'}} />
        <Tab.Screen name="Profile" component={ProfileTab} options={{title: '我的'}} />
      </Tab.Navigator>
      <CreateLaunchOverlay visible={launch} onClose={() => setLaunch(false)} />
    </>
  );
}

export function RootNavigator({appVersion, initialTab}: {appVersion: string; initialTab?: keyof TabParamList}) {
  currentAppVersion = appVersion;
  return (
    <ErrorBoundary>
      <View style={styles.root}>
      <Stack.Navigator
        screenOptions={{
          headerShown: false,
          /* 转场交给系统：iOS 用原生 push（右滑），Android 用系统的「淡入上浮」，
             不再两端都硬塞 slide_from_right。 */
          animation: Platform.OS === 'ios' ? 'default' : 'fade_from_bottom',
          animationDuration: Platform.OS === 'ios' ? 220 : 180,
          gestureEnabled: true,
          contentStyle: {backgroundColor: colors.bg},
        }}>
      <Stack.Screen name="Tabs">
        {() => <Tabs initialTab={initialTab} />}
      </Stack.Screen>
      <Stack.Screen
        name="Detail"
        component={DetailWithBoundary}
        options={{
          /* FX-2237cm：透明模态不播放系统整页转场；DetailScreen 只让卡片封面从来源位置飞入，
             页面内容轻淡入。无来源矩形（收藏/作者入口）时退化为普通淡入。 */
          presentation: 'transparentModal',
          contentStyle: {backgroundColor: 'transparent'},
          animation: 'none',
          gestureEnabled: false,
        }}
      />
      <Stack.Screen
        name="Author"
        options={{
          presentation: 'card',
          contentStyle: {backgroundColor: colors.bg},
          animation: Platform.OS === 'ios' ? 'default' : 'slide_from_right',
          gestureEnabled: true,
          gestureDirection: 'horizontal',
        }}
        component={AuthorScreen}
      />
      <Stack.Screen
        name="Market"
        component={MarketScreen}
        options={{animation: 'fade', animationDuration: 240, gestureEnabled: true, contentStyle: {backgroundColor: colors.bg}}}
      />
      <Stack.Screen
        name="Wizard"
        component={WizardWithBoundary}
        options={{presentation: 'card', animation: 'slide_from_bottom'}}
      />
      <Stack.Screen
        name="EditorPro"
        component={EditorProWithBoundary}
        options={{presentation: 'card', animation: 'slide_from_bottom'}}
      />
      <Stack.Screen
        name="Install"
        component={InstallScreen}
        options={{presentation: 'fullScreenModal', animation: 'slide_from_bottom'}}
      />
      <Stack.Screen name="Device" component={DeviceScreen} />
      <Stack.Screen name="Drafts" component={DraftsScreen} />
      <Stack.Screen name="Favorites" component={FavoritesScreen} />
      <Stack.Screen name="OfflineCenter" component={OfflineCenterScreen} />
      <Stack.Screen name="MeCenter" component={MeCenterScreen} />
      <Stack.Screen name="Sessions" component={SessionsScreen} />
      <Stack.Screen name="AuthorHome" component={AuthorHomeScreen} />
      <Stack.Screen name="Submissions" component={SubmissionsScreen} />
      <Stack.Screen name="Collections" component={CollectionsScreen} />
      <Stack.Screen name="CollectionDetail" component={CollectionDetailScreen} />
      <Stack.Screen name="GroupDetail" component={GroupDetailScreen} />
      <Stack.Screen name="Register" component={RegisterScreen} />
      <Stack.Screen name="Forgot" component={ForgotScreen} />
      <Stack.Screen name="Settings" component={SettingsScreenWithVersion} />
      <Stack.Screen name="Diagnostics" component={DiagnosticsScreen} />
      </Stack.Navigator>
      {/* 2026-12-14（站长）：整个界面最上面一层「渐进式模糊」（iOS；安卓不渲染）。 */}
      <TopProgressiveBlur />
      {/* FX-2237an：登录卡片必须挂在 NavigationContainer **里面**（它自己要用 useNavigation 去注册/找回密码）。
          以前挂在 App 根部，iOS 上一弹就崩「Couldn't find a navigation object」。 */}
      <LoginPromptHost />
      {/* FX-2237au：上次闪退的话，进来就把日志摆出来（只读本机）。 */}
      <CrashNotice />
      </View>
    </ErrorBoundary>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1},
  /* FX-2191：底栏 = 一个胶囊（半透明白）+ 4 个 tab + 中间圆钮；不用模糊/SVG 光晕。 */
  barWrap: {position: 'absolute', left: 0, right: 0, bottom: 0, alignItems: 'center'},
  barPill: {
    height: FLOATING_BAR_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: FLOATING_BAR_HEIGHT / 2,
    backgroundColor: 'rgba(255,255,255,0.86)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    overflow: 'hidden',
    shadowOpacity: 0,
    elevation: 0,
  },
  /* iOS：系统材质模糊（与 Android 实色胶底是**有平台原因**的材质差异）。
     2026-12-14：换成系统 tab bar 同族的 `chromeMaterialLight`，并把底色压到几乎透明，
     让「原生的那种模糊」真正露出来（以前 thinMaterial + 0.42 白底，看起来像一块灰玻璃）。 */
  barPillIos: {backgroundColor: 'rgba(255,255,255,0.16)'},
  barItem: {flex: 1, height: FLOATING_BAR_HEIGHT},
  /* 2026-12-14：图标与文字整体上移 3px（以前 paddingTop 4 把它们压得偏低，加号看着更歪）。 */
  barItemInner: {flex: 1, alignItems: 'center', justifyContent: 'center', paddingTop: 0, paddingBottom: 6},
  barIconRing: {
    width: nav.pillW, height: nav.pillH, borderRadius: nav.pillRadius,
    alignItems: 'center', justifyContent: 'center', backgroundColor: 'transparent',
  },
  barIconRingOn: {backgroundColor: colors.accentSoft},
  /* iPhone 选中态：弥散光（iOS 的 shadow 天然是柔和光晕）。 */
  barIconRingGlow: {
    backgroundColor: 'rgba(255,106,46,0.16)',
    shadowColor: '#FF5A1F',
    shadowOpacity: 0.55,
    shadowRadius: 10,
    shadowOffset: {width: 0, height: 0},
  },
  barGlowIos: {
    position: 'absolute',
    width: 54,
    height: 54,
    borderRadius: 27,
    backgroundColor: 'rgba(255,106,46,0.10)',
  },
  barLabel: {fontSize: nav.label, lineHeight: 13, marginTop: 1, alignSelf: 'stretch', textAlign: 'center'},
  barGap: {width: 66},
  barFabSlot: {
    position: 'absolute',
    left: '50%',
    marginLeft: -26,
    bottom: 8 + 5,
    width: 52,
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerFabInner: {alignItems: 'center', justifyContent: 'center'},
  revealRoot: {...StyleSheet.absoluteFillObject, zIndex: 60, elevation: 60},
  revealBg: {backgroundColor: colors.bg},
  revealContent: {backgroundColor: colors.bg},
  centerFab: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: colors.accent,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    /* 圆钮自己也不投阴影：之前 Android elevation / iOS shadow 会在玻璃上糊一圈光。 */
    shadowOpacity: 0,
    shadowRadius: 0,
    shadowOffset: {width: 0, height: 0},
    elevation: 0,
  },
});

AppTabBar.displayName = 'AppTabBar';
