import React from 'react';
import {BackHandler, Platform, StyleSheet, useWindowDimensions, View} from 'react-native';
import {useNavigation, useNavigationState} from '@react-navigation/native';
import Animated, {useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import {easing, motionMs} from '../../design/motion';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {createNativeStackNavigator} from '@react-navigation/native-stack';
import {createBottomTabNavigator, type BottomTabBarProps} from '@react-navigation/bottom-tabs';
import {colors} from '../../design/tokens';
import {ErrorBoundary} from '../../ui/ErrorBoundary';
import {Icon, type IconName} from '../../ui/Icon';
import {MorphIcon} from '../../ui/MorphIcon';
import {BlurView} from '@react-native-community/blur';
import {Pressable} from '../../ui/Pressable';
import {Text, textChildren} from '../../ui/Text';
import type {RootStackParamList, TabParamList} from './types';
import {HomeScreen} from '../../features/market/HomeScreen';
import {MarketScreen} from '../../features/market/MarketScreen';
import {EngageScreen} from '../../features/engage/EngageScreen';
import {DetailScreen} from '../../features/detail/DetailScreen';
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
  return <View style={{flex: 1, backgroundColor: colors.bg}}>{children}</View>;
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
 * 点底栏加号：创作中心直接全屏盖上（不再做橙色圆扩散动画）。
 *
 * FX-2237bf（站长 2026-12-13）：崩溃堆栈终于指明——
 * `TypeError: Object is not a function`，发生在 **RootNavigator 里一个跑在帧回调上的 worklet**。
 * 这个文件里只有这个浮层和 `BackdropParallax` 用动画线程，而它们纯属装饰。
 * 装饰性动画换来一个会把 App 打死的 worklet 不值得 ⇒ 全部改回普通 View，文件里零 worklet。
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
        <CreateTabScreen embedded onClose={close} />
      </View>
    </View>
  );
}

const FLOATING_BAR_HEIGHT = 62;
const FLOATING_BAR_GAP = 10;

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
  const fabBottom = ios ? Math.max(insets.bottom - 28, 4) : 13;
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
            <View style={[styles.barIconRing, focused && styles.barIconRingOn]}>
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
             FX-2191 为了安卓不花屏去掉了 BlurView；这里只给 iOS 加回来，安卓仍用原来的胶底，
             避免重新引入安卓白块/花屏。模糊层不接触摸，内容仍在它上面。 */
          <BlurView
            pointerEvents="none"
            style={StyleSheet.absoluteFill}
            blurType="thinMaterialLight"
            blurAmount={22}
            reducedTransparencyFallbackColor="rgba(255,255,255,0.9)"
          />
        ) : null}
        {tabs.slice(0, 2).map(renderTab)}
        <View style={styles.barGap} />
        {tabs.slice(2).map(renderTab)}
      </View>
      <View pointerEvents="box-none" style={[styles.barFabSlot, ios && {bottom: fabBottom}]}>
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
 * FX-2204：Android 的原生 push 不会让后一层跟着动。这里在「详情页压栈」时把 Tabs 整体
 * 左移 20px（与 push 同一个时长），形成 iOS 那种前后分层；出栈时回到 0。
 * iOS 不需要这段（系统 push 自带视差），所以只在 Android 上跑动画 —— 仍然是同一个组件。
 */
/**
 * FX-2204 的「Tabs 整体左移 20px」视差：**已移除**（FX-2237bf）。
 *
 * 它靠一个跑在 UI 线程上的 worklet 每帧改 `translateX`；崩溃堆栈正指向
 * `RootNavigator` 里的 worklet 抛 `TypeError: Object is not a function`。
 * 这是纯装饰（仅安卓、推进详情/编辑器时那 20px），不值得为它冒原生崩溃的险。
 */
/**
 * FX-2204 / FX-2237bt：推进详情页时的「视差」——让下面的 Tabs 往左退 20px，
 * 上面的卡片盖住下面一层（站长 2026-12-13：「希望是视差卡片，上面的层盖住下面的层」）。
 *
 * 安全边界（FX-2237bf 的教训）：这里**只**做两件事 ——
 *   · JS 线程把共享值 `shift` 用 `withTiming(..., easing)` 推向目标值（**不传完成回调**）；
 *   · worklet 里只读这个共享值算 transform（不调用任何 JS 函数、不碰 setTimeout/clearTimeout）。
 * 之前那次原生崩溃是「withTiming 的完成回调在 UI 线程里调了 clearTimeout」，与这里无关。
 */
function BackdropParallax({children}: {children: React.ReactNode}) {
  const routeName = useNavigationState(state => String(state?.routes?.[state.index]?.name ?? 'Tabs'));
  const shift = useSharedValue(0);
  React.useEffect(() => {
    if (Platform.OS !== 'android') return;
    shift.value = withTiming(routeName === 'Tabs' ? 0 : -22, {
      duration: motionMs(240),
      easing: easing.decel,
    });
  }, [routeName, shift]);
  const style = useAnimatedStyle(() => ({transform: [{translateX: shift.value}]}));
  return <Animated.View style={[styles.parallaxRoot, style]}>{children}</Animated.View>;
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
        {() => (
          <BackdropParallax>
            <Tabs initialTab={initialTab} />
          </BackdropParallax>
        )}
      </Stack.Screen>
      <Stack.Screen
        name="Detail"
        component={DetailScreen}
        options={{
          /*
           * FX-2237bx（站长 2026-12-13）：「首页进详情页要视差遮罩，不要整屏左右平移」。
           * 改成**透明模态 + 自己做卡片进入动画**（在 DetailScreen 里：scale 0.96→1、
           * 上浮 26px、底下一层遮罩；返回时先收回再 pop）：
           *   · 底下的列表保持可见（并配合 BackdropParallax 后退 22px）；
           *   · 详情页是一张盖上去的圆角卡片（顶部 22px 圆角 + 投影）。
           */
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
    borderColor: 'rgba(255,255,255,0.9)',
    overflow: 'hidden',
    shadowOpacity: 0,
    elevation: 0,
  },
  /* iOS：半透明白 + 系统材质模糊（BlurView 在最底层，不接触摸）。 */
  barPillIos: {backgroundColor: 'rgba(255,255,255,0.42)'},
  barItem: {flex: 1, height: FLOATING_BAR_HEIGHT},
  barItemInner: {flex: 1, alignItems: 'center', justifyContent: 'center', paddingTop: 4},
  barIconRing: {
    width: 34, height: 34, borderRadius: 17,
    alignItems: 'center', justifyContent: 'center', backgroundColor: 'transparent',
  },
  barIconRingOn: {backgroundColor: colors.accentSoft},
  barLabel: {fontSize: 10, lineHeight: 13, marginTop: 1, alignSelf: 'stretch', textAlign: 'center'},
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
  parallaxRoot: {flex: 1},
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
  tabBar: {
    backgroundColor: colors.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
    elevation: 0,
    paddingTop: 6,
  },
  tabItem: {paddingVertical: 0, justifyContent: 'center'},
  tabPressed: {opacity: 0.72},
  navPill: {
    width: 64,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  navPillOn: {backgroundColor: colors.accentSoft},
  /* 底栏上那颗跟着 tab 滑动的胶囊（只安卓显示）。 */
  indicatorBg: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: colors.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
  },
  indicator: {
    position: 'absolute',
    top: 10,
    width: 64,
    height: 32,
    borderRadius: 16,
    backgroundColor: colors.accentPill,
  },
  centerBtn: {flex: 1, alignItems: 'center', justifyContent: 'center'},
});

AppTabBar.displayName = 'AppTabBar';
