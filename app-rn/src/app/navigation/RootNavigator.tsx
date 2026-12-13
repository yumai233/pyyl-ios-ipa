import React from 'react';
import {BackHandler, Platform, StyleSheet, useWindowDimensions, View} from 'react-native';
import {useNavigation, useNavigationState} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import {easing, motionMs} from '../../design/motion';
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
function CreateLaunchOverlay({visible, onClose, origin}: {visible: boolean; onClose: () => void; origin?: {x: number; y: number} | null}) {
  const insets = useSafeAreaInsets();
  const {width, height} = useWindowDimensions();
  const reduceMotion = useReducedMotion();
  const progress = useSharedValue(0);
  const [mounted, setMounted] = React.useState(visible);
  const [ready, setReady] = React.useState(false);

  React.useEffect(() => {
    if (!visible) return;
    setMounted(true);
    setReady(true);
    progress.value = 0;
    progress.value = reduceMotion ? 1 : withTiming(1, {duration: motionMs(200), easing: easing.decel});
  }, [visible, progress, reduceMotion]);

  /* FX-2188（站长 2026-12-11：「橙色小球点对于加号有点偏右，永远没放对」）：
     以前这里用 `width / 2`（屏幕中心）去摆，加号却在胶囊里；只要有 1px 布局差
     就会看起来"点偏右、加号偏左"。现在直接用加号自己 `measureInWindow` 的中心，
     测不到才退回屏幕中心。 */
  const centerX = origin?.x ?? width / 2;
  const centerY = origin?.y ?? (height - insets.bottom - 8 - FLOATING_BAR_HEIGHT / 2);

  const bloomStyle = useAnimatedStyle(() => ({
    opacity: 1 - Math.max(0, Math.min(1, (progress.value - 0.4) / 0.6)),
    transform: [{scale: 1 + progress.value * 2.6}],
  }));
  const backdropStyle = useAnimatedStyle(() => ({opacity: progress.value}));
  const contentStyle = useAnimatedStyle(() => ({
    opacity: Math.max(0, Math.min(1, progress.value * 1.8)),
    transform: [{scale: 0.985 + 0.015 * progress.value}],
  }));

  const close = React.useCallback(() => {
    if (reduceMotion) {
      setMounted(false);
      setReady(false);
      onClose();
      return;
    }
    /* FX-2237t：安卓上 withTiming 的完成回调偶尔不回来，overlay 会半透明挂在首页上，
       看起来就是「创作中心的草稿卡鬼影盖住首页」。加一个 320ms 兜底强制卸载。 */
    const fallback = setTimeout(() => {
      setMounted(false);
      setReady(false);
      onClose();
    }, 320);
    progress.value = withTiming(0, {duration: motionMs(160), easing: easing.decel}, finished => {
      if (finished) {
        clearTimeout(fallback);
        runOnJS(setMounted)(false);
        runOnJS(setReady)(false);
        runOnJS(onClose)();
      }
    });
  }, [progress, onClose, reduceMotion]);

  /* 父级直接把 visible 设回 false（没走 close）时，也要卸载，不能留一层半透明内容。 */
  React.useEffect(() => {
    if (visible || !mounted) return;
    setMounted(false);
    setReady(false);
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
      <Animated.View style={[StyleSheet.absoluteFill, styles.revealBg, backdropStyle]} />
      {!reduceMotion ? (
        <Animated.View
          pointerEvents="none"
          style={[styles.revealBloom, {left: centerX - 26, top: centerY - 26}, bloomStyle]}
        />
      ) : null}
      {ready ? (
        <Animated.View style={[StyleSheet.absoluteFill, styles.revealContent, contentStyle]}>
          <CreateTabScreen embedded onClose={close} />
        </Animated.View>
      ) : null}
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
function BackdropParallax({children}: {children: React.ReactNode}) {
  const routeName = useNavigationState(state => String(state?.routes?.[state.index]?.name ?? 'Tabs'));
  const shift = useSharedValue(0);
  React.useEffect(() => {
    if (Platform.OS !== 'android') return;
    shift.value = withTiming(routeName === 'Tabs' ? 0 : -20, {
      duration: motionMs(220),
      easing: easing.decel,
    });
  }, [routeName, shift]);
  const style = useAnimatedStyle(() => ({transform: [{translateX: shift.value}]}));
  return <Animated.View style={[{flex: 1}, style]}>{children}</Animated.View>;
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
           * FX-2204（站长 2026-12-12）：「点表盘不要再从下往上弹；要视差转场 ——
           * 详情页从右侧推进来，后面那层慢慢往左带一下，两帧有明确前后分层。」
           *
           * iOS：用系统原生 push（UINavigationController 自带这层视差），不写任何平台组件；
           * Android：系统 slide_from_right 只推新页，后层不动，所以由 BackdropParallax
           * 在同一个动画时长里把底下的 Tabs 平移到 -20px，形成前后分层。
           */
          presentation: 'card',
          contentStyle: {backgroundColor: colors.bg},
          animation: Platform.OS === 'ios' ? 'default' : 'slide_from_right',
          animationDuration: Platform.OS === 'ios' ? 260 : 220,
          gestureEnabled: true,
          gestureDirection: 'horizontal',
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
        component={withEditorBoundary(WizardScreen)}
        options={{presentation: 'fullScreenModal', animation: 'slide_from_bottom'}}
      />
      <Stack.Screen
        name="EditorPro"
        component={withEditorBoundary(EditorProScreen)}
        options={{presentation: 'fullScreenModal', animation: 'slide_from_bottom'}}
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
      <Stack.Screen name="Settings">{() => <SettingsScreen version={appVersion} />}</Stack.Screen>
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
  revealBloom: {
    position: 'absolute',
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: colors.accent,
  },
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
