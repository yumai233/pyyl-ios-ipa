import React from 'react';
import {Platform, Pressable as RNPressable, StyleSheet, useWindowDimensions, View} from 'react-native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {createNativeStackNavigator} from '@react-navigation/native-stack';
import {createBottomTabNavigator, type BottomTabBarProps} from '@react-navigation/bottom-tabs';
import {colors} from '../../design/tokens';
import {nav} from '../../design/platform';
import {ErrorBoundary} from '../../ui/ErrorBoundary';
import {setAppVersion} from '../appVersion';
import {setStatsAppVersion} from '../appStats';
import {Icon, type IconName} from '../../ui/Icon';
import {BlurView} from '@react-native-community/blur';
import {Pressable} from '../../ui/Pressable';
import {Text, textChildren} from '../../ui/Text';
import type {RootStackParamList, TabParamList} from './types';
import {HomeScreen} from '../../features/market/HomeScreen';
import {MarketScreen} from '../../features/market/MarketScreen';
import {EngageScreen} from '../../features/engage/EngageScreen';
import {DetailScreen} from '../../features/detail/DetailScreen';
import {TabFade} from '../../ui/TabFade';
import {TabIconBounce} from '../../ui/TabIconBounce';
import {AuthorScreen} from '../../features/author/AuthorScreen';
import {EditorProScreen} from '../../features/editor-pro/EditorProScreen';
import {LoginPromptHost} from '../LoginPromptHost';
import {CrashNotice} from '../CrashNotice';
import {WizardScreen} from '../../features/editor/WizardScreen';
import {DeviceScreen} from '../../features/device/DeviceScreen';
import {InstallScreen} from '../../features/install/InstallScreen';
import {ProfileScreen} from '../../features/profile/ProfileScreen';
import {CreateOverlay} from '../../features/create/CreateOverlay';
import {CreateTabScreen} from '../../features/create/CreateTabScreen';
import {DraftsScreen} from '../../features/drafts/DraftsScreen';
import {FavoritesScreen} from '../../features/profile/FavoritesScreen';
import {OfflineCenterScreen} from '../../features/profile/OfflineCenterScreen';
import {SettingsScreen} from '../../features/profile/SettingsScreen';
import {ThanksScreen} from '../../features/profile/ThanksScreen';
import {DiagnosticsScreen} from '../../features/profile/DiagnosticsScreen';
import {MeCenterScreen} from '../../features/profile/MeCenterScreen';
import {SessionsScreen} from '../../features/profile/SessionsScreen';
import {AuthorHomeScreen} from '../../features/profile/AuthorHomeScreen';
import {SubmissionsScreen} from '../../features/profile/SubmissionsScreen';
import {SubmissionDetailScreen} from '../../features/profile/SubmissionDetailScreen';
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
  const [tabPulse, setTabPulse] = React.useState(0);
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
      /* 2026-12-16（FX-2329）：原生 iOS TabBar 的按钮不整体缩放 ——
         改用 RNPressable（无 Reanimated 节点、无按压缩放），点下去立即选中；
         iOS 给一个系统 selection 触感，行为对齐 C-LINK 的 SwiftUI TabView。 */
      <RNPressable
        key={route.key}
        accessibilityRole="button"
        accessibilityLabel={meta.label}
        accessibilityState={{selected: focused}}
        onPress={() => {
          setTabPulse(v => v + 1);
          const event = navigation.emit({type: 'tabPress', target: route.key, canPreventDefault: true});
          if (!focused && !event.defaultPrevented) {
            navigation.navigate(route.name as never);
          }
        }}
        style={({pressed}) => [styles.barItem, pressed && styles.barItemPressed]}>
        <View style={styles.barItemInner}>
          <TabIconBounce focused={focused} pulse={tabPulse}>
            <View style={[styles.barIconRing, focused && styles.barIconRingOn, focused && glow && styles.barIconRingGlow]}>
              {focused && glow ? <View pointerEvents="none" style={styles.barGlowIos} /> : null}
              <Icon name={meta.icon} size={21} color={focused ? 'accent' : 'muted'} filled={focused} />
            </View>
          </TabIconBounce>
          <Text
            variant="label"
            weight={focused ? '800' : '600'}
            color={focused ? 'accent' : 'muted2'}
            numberOfLines={1}
            style={styles.barLabel}>
            {meta.label}
          </Text>
        </View>
      </RNPressable>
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

/* FX-2676（站长：点加号 / 创作中心卡死）：底栏导航器与加号浮层状态彻底拆开。
   以前 launch 状态放在 Tabs 里，点加号 setLaunch 会让 Tabs 重渲染 ⇒ Tab.Navigator 的
   tabBar / screenOptions 全部换新引用 ⇒ 所有常驻 tab 页跟着重渲染，首页大列表同步阻塞 JS 3~4 秒。
   现在 TabShell 用 React.memo + 稳定回调，launch 变化只渲染 CreateOverlay，不动任何 tab 页。 */
const TabShell = React.memo(function TabShell({initialTab, onOpenCreate}: {initialTab?: keyof TabParamList; onOpenCreate: () => void}) {
  return (
      <Tab.Navigator
        initialRouteName={initialTab}
        screenOptions={{
          headerShown: false,
          /* FX-2191：启动时一次性挂好，第一次点开不再现挂重页面。
             2026-12-16（FX-2329，对齐 C-LINK 原生 TabView）：
               · 不再 freezeOnBlur —— react-freeze 会在失焦时把子树挂起、再聚焦时重新恢复，
                 重列表第一次恢复就会掉一帧；原生 App 的 tab 视图一直活着，切页只是显示切换；
               · 后台页的生命周期动画（如 DynamicBrand/useIsFocused）本来就会停，不需要靠冻结省 CPU。 */
          lazy: false,
          freezeOnBlur: false,
        }}
        tabBar={props => <AppTabBar {...props} onOpenCreate={onOpenCreate} />}>
        <Tab.Screen name="Home" component={HomeTab} options={{title: '表盘'}} />
        <Tab.Screen name="Engage" component={EngageTab} options={{title: '社区'}} />
        <Tab.Screen
          name="Create"
          component={CreateTab}
          /* 2026-12-18（卡顿清理）：这是底栏不显示的隐藏 tab，只在编辑器返回时短暂落到它上面。
             离开就卸载（不再常驻第二份创作中心），回到首页时不会多挂一整套草稿列表/预览图。 */
          options={{title: '创作', lazy: true, unmountOnBlur: true}}
        />
        <Tab.Screen name="Device" component={DeviceTab} options={{title: '设备'}} />
        <Tab.Screen name="Profile" component={ProfileTab} options={{title: '我的'}} />
      </Tab.Navigator>
  );
});

function Tabs({initialTab}: {initialTab?: keyof TabParamList}) {
  const [launch, setLaunch] = React.useState(false);
  const openCreate = React.useCallback(() => setLaunch(true), []);
  const closeCreate = React.useCallback(() => setLaunch(false), []);
  return (
    <>
      <TabShell initialTab={initialTab} onOpenCreate={openCreate} />
      <CreateOverlay visible={launch} onClose={closeCreate} />
    </>
  );
}

/* FX-2676：Tabs 屏幕组件必须是模块级常量 —— 以前写成内联 render 回调，
   RootNavigator 因任何原因重渲染都会生成新组件类型，整棵底栏/首页被卸载重挂。 */
let rootInitialTab: keyof TabParamList | undefined;
function TabsScreen() {
  return <Tabs initialTab={rootInitialTab} />;
}

export function RootNavigator({appVersion, initialTab}: {appVersion: string; initialTab?: keyof TabParamList}) {
  currentAppVersion = appVersion;
  rootInitialTab = initialTab;
  setAppVersion(appVersion);
  setStatsAppVersion(appVersion);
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
      <Stack.Screen name="Tabs" component={TabsScreen} />
      <Stack.Screen
        name="Detail"
        component={DetailWithBoundary}
        options={{
          /* FX-2678（站长：安卓点开表盘/作者没有过渡动画）：Android 也走原生右滑推入，
             与 iOS 的 push 观感一致；不再用几乎看不出来的淡入。 */
          presentation: 'card',
          contentStyle: {backgroundColor: colors.bg},
          animation: Platform.OS === 'ios' ? 'default' : 'slide_from_right',
          animationDuration: Platform.OS === 'ios' ? 220 : 240,
          gestureEnabled: true,
        }}
      />
      <Stack.Screen
        name="Author"
        options={{
          /* FX-2678：作者页同样走右滑推入（Android 之前是淡入，像没动画）。 */
          presentation: 'card',
          contentStyle: {backgroundColor: colors.bg},
          animation: Platform.OS === 'ios' ? 'default' : 'slide_from_right',
          animationDuration: Platform.OS === 'ios' ? 220 : 240,
          gestureEnabled: true,
          gestureDirection: 'horizontal',
        }}
        component={AuthorScreen}
      />
      <Stack.Screen
        name="Market"
        component={MarketScreen}
        options={{
          /* iOS 用系统原生 push；Android 同样右滑推入。 */
          animation: Platform.OS === 'ios' ? 'default' : 'slide_from_right',
          animationDuration: Platform.OS === 'ios' ? 220 : 240,
          gestureEnabled: true,
          contentStyle: {backgroundColor: colors.bg},
        }}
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
      <Stack.Screen name="SubmissionDetail" component={SubmissionDetailScreen} />
      <Stack.Screen name="Collections" component={CollectionsScreen} />
      <Stack.Screen name="CollectionDetail" component={CollectionDetailScreen} />
      <Stack.Screen name="GroupDetail" component={GroupDetailScreen} />
      <Stack.Screen name="Register" component={RegisterScreen} />
      <Stack.Screen name="Forgot" component={ForgotScreen} />
      <Stack.Screen name="Settings" component={SettingsScreenWithVersion} />
      <Stack.Screen name="Thanks" component={ThanksScreen} />
      <Stack.Screen name="Diagnostics" component={DiagnosticsScreen} />
      </Stack.Navigator>
      {/* 2026-12-15（站长）：渐进式模糊不再挂在这层盖住所有顶栏（iOS 那一版不透明材质把顶栏盖成空白、
          安卓直接不渲染）；改由各主页面把顶栏悬浮在内容之上，模糊层放顶栏下面（见 HomeScreen/MarketScreen）。 */}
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
  barItemPressed: {opacity: 0.72},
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
