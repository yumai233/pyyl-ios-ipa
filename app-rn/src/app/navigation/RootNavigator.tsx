import React from 'react';
import {BackHandler, Platform, StyleSheet, useWindowDimensions, View} from 'react-native';
import {useIsFocused, useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import Animated, {
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import {distance, dur, easing, motionMs} from '../../design/motion';
import {createNativeStackNavigator} from '@react-navigation/native-stack';
import {createBottomTabNavigator, type BottomTabBarProps} from '@react-navigation/bottom-tabs';
import Svg, {Circle, Defs, Path, RadialGradient, Stop} from 'react-native-svg';
import {colors} from '../../design/tokens';
import {getTabBarTone, subscribeTabBarTone} from '../../design/barTone';
import {probeTabBarTone} from '../../design/barToneProbe';
import {ErrorBoundary} from '../../ui/ErrorBoundary';
import {KEYLINE_VIEWBOX, keylinePaintOf} from '../../ui/keyline-icons';
import {Icon, type IconName} from '../../ui/Icon';
import {MorphIcon} from '../../ui/MorphIcon';
import {Pressable} from '../../ui/Pressable';
import {Text} from '../../ui/Text';
import type {RootStackParamList, TabParamList} from './types';
import {HomeScreen} from '../../features/market/HomeScreen';
import {MarketScreen} from '../../features/market/MarketScreen';
import {EngageScreen} from '../../features/engage/EngageScreen';
import {DetailScreen} from '../../features/detail/DetailScreen';
import {EditorScreen} from '../../features/editor/EditorScreen';
import {EditorProScreen} from '../../features/editor-pro/EditorProScreen';
import {WizardScreen} from '../../features/editor/WizardScreen';
import {DeviceScreen} from '../../features/device/DeviceScreen';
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
 * 切 tab：按方向轻推 18px + 淡入（网页 `--view-rise` 同一口径：180ms 减速曲线，不过冲）。
 * 动画结束把 transform 摘掉，滚动视图不受影响。
 */
let lastTabIndex = 0;
function TabScene({children, index}: {children: React.ReactNode; index: number}) {
  const insets = useSafeAreaInsets();
  const focused = useIsFocused();
  const progress = useSharedValue(1);
  const dx = useSharedValue(0);
  const [settled, setSettled] = React.useState(true);
  const shotRef = React.useRef<React.ComponentRef<typeof Animated.View> | null>(null);

  /* 切到这一页后取一次底色，决定底栏深/浅（黑底自动反白）。只取一次，不跟滚动。 */
  React.useEffect(() => {
    if (!focused) return;
    const timer = setTimeout(() => {
      void probeTabBarTone(shotRef.current);
    }, 380);
    return () => clearTimeout(timer);
  }, [focused]);

  React.useEffect(() => {
    if (!focused) return;
    /* 从详情/其它栈页返回时 focused 也会变 true，但 tab 没变 —— 不要重放位移动画。 */
    if (index === lastTabIndex) return;
    const dir = index >= lastTabIndex ? 1 : -1;
    lastTabIndex = index;
    setSettled(false);
    progress.value = 0;
    dx.value = dir * distance.tab;
    progress.value = withTiming(1, {duration: motionMs(dur.normal), easing: easing.decel}, finished => {
      if (finished) runOnJS(setSettled)(true);
    });
    dx.value = withTiming(0, {duration: motionMs(dur.normal), easing: easing.decel});
  }, [focused, index, progress, dx]);

  const anim = useAnimatedStyle(() => ({
    opacity: 0.55 + 0.45 * progress.value,
    transform: [{translateX: dx.value}],
  }));

  return (
    <Animated.View ref={shotRef} collapsable={false} style={[{flex: 1}, settled ? null : anim]}>
      {children}
    </Animated.View>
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

/** 点底栏加号：橙色圆钮原地扩散成全屏创作中心（草稿就在下面）。 */
function CreateLaunchOverlay({visible, onClose}: {visible: boolean; onClose: () => void}) {
  const insets = useSafeAreaInsets();
  const {width, height} = useWindowDimensions();
  const reduceMotion = useReducedMotion();
  const progress = useSharedValue(0);
  const [mounted, setMounted] = React.useState(visible);
  const [showContent, setShowContent] = React.useState(false);

  React.useEffect(() => {
    if (!visible) return;
    setMounted(true);
    setShowContent(false);
    progress.value = 0;
    progress.value = reduceMotion
      ? 1
      : withTiming(1, {duration: motionMs(300), easing: easing.decel});
  }, [visible, progress, reduceMotion]);

  /* 内容等圆圈铺到一半再挂载：动画期间只跑一个 transform，不渲染整棵创作页。 */
  useAnimatedReaction(
    () => progress.value > 0.5,
    (ready, prev) => {
      if (ready && ready !== prev) runOnJS(setShowContent)(true);
    },
  );

  const centerY = height - insets.bottom - 8 - FLOATING_BAR_HEIGHT / 2;
  const diameter = 2 * (Math.hypot(width / 2, centerY) + 24);
  const startScale = 52 / diameter;

  const circleStyle = useAnimatedStyle(() => ({
    transform: [{scale: startScale + (1 - startScale) * progress.value}],
  }));
  const contentStyle = useAnimatedStyle(() => ({
    opacity: Math.max(0, Math.min(1, (progress.value - 0.62) / 0.38)),
  }));

  const close = React.useCallback(() => {
    if (reduceMotion) {
      setMounted(false);
      setShowContent(false);
      onClose();
      return;
    }
    setShowContent(false);
    progress.value = withTiming(0, {duration: motionMs(220), easing: easing.decel}, finished => {
      if (finished) {
        runOnJS(setMounted)(false);
        runOnJS(onClose)();
      }
    });
  }, [progress, onClose, reduceMotion]);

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
    <View style={styles.revealRoot} pointerEvents="auto">
      <Animated.View
        pointerEvents="none"
        renderToHardwareTextureAndroid
        shouldRasterizeIOS
        style={[
          styles.revealCircle,
          {
            width: diameter,
            height: diameter,
            borderRadius: diameter / 2,
            left: width / 2 - diameter / 2,
            top: centerY - diameter / 2,
          },
          circleStyle,
        ]}
      />
      {showContent || reduceMotion ? (
        <Animated.View style={[StyleSheet.absoluteFill, styles.revealContent, contentStyle]}>
          <CreateTabScreen embedded onClose={close} />
        </Animated.View>
      ) : null}
    </View>
  );
}

const FLOATING_BAR_HEIGHT = 62;
const FLOATING_BAR_GAP = 10;

/** 底栏图标：描边 ↔ 填充（Keyline stroke / fill，交叉淡化 + 轻微弹性缩放）。 */
/** 加号 → 叉：Keyline plus 同一条路径转 45°，和其他图标同一描边风格。 */
function PlusCloseIcon({progress, size, color}: {progress: {value: number}; size: number; color: string}) {
  const paint = keylinePaintOf('plus', false);
  const style = useAnimatedStyle(() => ({transform: [{rotate: `${progress.value * 45}deg`}]}));
  if (!paint) return null;
  return (
    <Animated.View style={[{width: size, height: size}, style]}>
      <Svg width={size} height={size} viewBox={KEYLINE_VIEWBOX}>
        <Path d={paint.d} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
      </Svg>
    </Animated.View>
  );
}

function TabMorphIcon({name, color, focused, size = 23}: {name: IconName; color: string; focused: boolean; size?: number}) {
  const progress = useSharedValue(focused ? 1 : 0);
  React.useEffect(() => {
    progress.value = withSpring(focused ? 1 : 0, {damping: 16, stiffness: 190, mass: 0.6});
  }, [focused, progress]);
  const key = name === 'dots' ? 'more' : name;
  const strokePaint = keylinePaintOf(key, false);
  const fillPaint = keylinePaintOf(key, true);
  const strokeStyle = useAnimatedStyle(() => ({opacity: 1 - progress.value}));
  const fillStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{scale: 0.82 + 0.18 * progress.value}],
  }));
  if (!strokePaint || !fillPaint) {
    return <Icon name={name} size={size} color={color} filled={focused} />;
  }
  return (
    <View style={{width: size, height: size}}>
      <Animated.View style={[StyleSheet.absoluteFill, strokeStyle]}>
        <Svg width={size} height={size} viewBox={KEYLINE_VIEWBOX}>
          <Path d={strokePaint.d} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
        </Svg>
      </Animated.View>
      <Animated.View style={[StyleSheet.absoluteFill, fillStyle]}>
        <Svg width={size} height={size} viewBox={KEYLINE_VIEWBOX}>
          <Path d={fillPaint.d} fill={color} fillRule={(fillPaint.fillRule as any) || 'nonzero'} />
        </Svg>
      </Animated.View>
    </View>
  );
}

/** 悬浮底栏：左右/底部留边；iOS 液态玻璃（BlurView），Android 半透明玻璃兜底。 */
function FloatingTabBar({
  state,
  navigation,
  onOpenCreate,
  launchProgress,
}: BottomTabBarProps & {onOpenCreate: () => void; launchProgress: {value: number}}) {
  const insets = useSafeAreaInsets();
  const {width} = useWindowDimensions();
  const barWidth = Math.min(width - 32, 520);
  /* iOS 才加载 BlurView；Android 包不链它（见 react-native.config.js）。 */
  const BlurView = require('@react-native-community/blur').BlurView;
  const tone = React.useSyncExternalStore(subscribeTabBarTone, getTabBarTone, getTabBarTone);
  const dark = tone === 'dark';
  const inkIdle = dark ? 'rgba(255,255,255,0.76)' : colors.muted2;
  const inkOn = dark ? '#FFFFFF' : colors.accent;
  const tabs = state.routes.filter(route => !TAB_META[route.name as keyof TabParamList].studio);

  const renderTab = (route: (typeof state.routes)[number]) => {
    const index = state.routes.indexOf(route);
    const meta = TAB_META[route.name as keyof TabParamList];
    const focused = state.index === index;
    return (
      <Pressable
        key={route.key}
        onPress={() => {
          const event = navigation.emit({type: 'tabPress', target: route.key, canPreventDefault: true});
          if (!focused && !event.defaultPrevented) navigation.navigate(route.name as never);
        }}
        containerStyle={styles.floatItem}
        style={styles.floatInner}
        accessibilityLabel={meta.label}>
        <View style={styles.floatIconBox}>
          {/* 站长：选中的 Tab 在图标后面加**橙色光晕**（径向渐变，中心浓、边缘透明）；
              加号那颗圆钮不加光。 */}
          {focused ? (
            <View pointerEvents="none" style={styles.iconHalo}>
              <Svg width={52} height={52}>
                <Defs>
                  <RadialGradient id="tabHalo" cx="50%" cy="50%" r="50%">
                    <Stop offset="0%" stopColor={colors.accent} stopOpacity={dark ? 0.55 : 0.42} />
                    <Stop offset="55%" stopColor={colors.accent} stopOpacity={dark ? 0.22 : 0.16} />
                    <Stop offset="100%" stopColor={colors.accent} stopOpacity={0} />
                  </RadialGradient>
                </Defs>
                <Circle cx={26} cy={26} r={26} fill="url(#tabHalo)" />
              </Svg>
            </View>
          ) : null}
          <TabMorphIcon name={meta.icon} color={focused ? inkOn : inkIdle} focused={focused} size={22} />
        </View>
        <Text
          variant="label"
          weight="700"
          color="text"
          numberOfLines={1}
          style={[styles.floatLabel, {color: focused ? inkOn : inkIdle}]}
          align="center">
          {meta.label}
        </Text>
      </Pressable>
    );
  };

  return (
    <View pointerEvents="box-none" style={[styles.floatWrap, {paddingBottom: insets.bottom + 8}]}>
      <View style={[styles.floatShadow, {width: barWidth}]}>
        <View style={[styles.floatBar, Platform.OS !== 'ios' && styles.floatBarSolid]}>
          <BlurView
            style={StyleSheet.absoluteFill}
            blurType={dark ? 'dark' : 'light'}
            blurAmount={30}
            blurRadius={24}
            downsampleFactor={5}
            overlayColor={dark ? 'rgba(0,0,0,0.22)' : 'rgba(255,255,255,0.08)'}
            reducedTransparencyFallbackColor={dark ? 'rgba(20,20,20,0.9)' : colors.surface}
          />
          <View pointerEvents="none" style={[styles.glassTint, dark && styles.glassTintDark]} />
          <View pointerEvents="none" style={[styles.glassRim, dark && styles.glassRimDark]} />

          <View style={styles.barRow}>
            {tabs.slice(0, 2).map(renderTab)}
            <View style={styles.centerGap} />
            {tabs.slice(2).map(renderTab)}
          </View>
        </View>
        {/* 圆钮挂在胶囊容器里、按胶囊宽度算中点：屏幕宽度和胶囊宽度不一致时也不会偏。 */}
        <View pointerEvents="box-none" style={styles.centerSlot}>
          <Pressable onPress={onOpenCreate} containerStyle={styles.centerFab} scaleTo={0.9} accessibilityLabel="创作">
            <PlusCloseIcon progress={launchProgress} size={24} color={colors.onAccent} />
          </Pressable>
        </View>
      </View>
    </View>
  );
}

function Tabs() {
  const [launch, setLaunch] = React.useState(false);
  /* 中间「+」在打开创作层时原地转 45° 变成「×」——同一个画面元素。 */
  const launchP = useSharedValue(0);
  React.useEffect(() => {
    launchP.value = withTiming(launch ? 1 : 0, {duration: motionMs(dur.detail), easing: easing.standard});
  }, [launch, launchP]);
  return (
    <>
      <Tab.Navigator
        screenOptions={{
          headerShown: false,
          lazy: true,
          freezeOnBlur: true,
        }}
        tabBar={props => (
          <FloatingTabBar {...props} onOpenCreate={() => setLaunch(true)} launchProgress={launchP} />
        )}>
        <Tab.Screen name="Home" component={HomeTab} options={{title: '表盘'}} />
        <Tab.Screen name="Engage" component={EngageTab} options={{title: '社区'}} />
        <Tab.Screen name="Create" component={CreateTab} options={{title: '创作'}} />
        <Tab.Screen name="Device" component={DeviceTab} options={{title: '设备'}} />
        <Tab.Screen name="Profile" component={ProfileTab} options={{title: '我的'}} />
      </Tab.Navigator>
      <CreateLaunchOverlay visible={launch} onClose={() => setLaunch(false)} />
    </>
  );
}

export function RootNavigator({appVersion}: {appVersion: string}) {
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
      <Stack.Screen name="Tabs" component={Tabs} />
      <Stack.Screen
        name="Detail"
        component={DetailScreen}
        options={{
          /*
           * iOS：直接用系统原生 push（UIKit 官方转场 + 侧滑返回），不自绘。
           * Android：透明页 + 自绘封面补间（Android 没有等价的官方组件）。
           */
          presentation: Platform.OS === 'ios' ? 'card' : 'transparentModal',
          contentStyle: {backgroundColor: Platform.OS === 'ios' ? colors.bg : 'transparent'},
          animation: Platform.OS === 'ios' ? 'default' : 'none',
          gestureEnabled: Platform.OS === 'ios',
        }}
      />
      <Stack.Screen
        name="Market"
        component={MarketScreen}
        options={{animation: 'fade', animationDuration: 240, gestureEnabled: true, contentStyle: {backgroundColor: colors.bg}}}
      />
      <Stack.Screen
        name="Wizard"
        component={WizardScreen}
        options={{presentation: 'fullScreenModal', animation: 'slide_from_bottom'}}
      />
      <Stack.Screen
        name="Editor"
        component={EditorScreen}
        options={{presentation: 'fullScreenModal', animation: 'slide_from_bottom'}}
      />
      <Stack.Screen
        name="EditorPro"
        component={EditorProScreen}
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
      </View>
    </ErrorBoundary>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1},
  floatWrap: {position: 'absolute', left: 0, right: 0, bottom: 0, alignItems: 'center'},

  floatShadow: {
    borderRadius: 32,
    backgroundColor: 'transparent',
    /* 站长 2026-12-10：不要光晕。胶囊的阴影会在橙色圆钮后面投出一圈光，
       选中项更明显 —— 直接去掉，只留胶囊自己的 1px 高光边。 */
    shadowOpacity: 0,
    shadowRadius: 0,
    shadowOffset: {width: 0, height: 0},
    elevation: 0,
  },
  /* 不再给玻璃条加 elevation：Android 会在橙色圆钮后面投出一圈阴影，看起来像光晕。 */
  floatBarSolid: {backgroundColor: 'rgba(255,255,255,0.22)', borderColor: 'rgba(255,255,255,0.62)', elevation: 0},
  floatBar: {
    height: FLOATING_BAR_HEIGHT,
    borderRadius: FLOATING_BAR_HEIGHT / 2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.72)',
    overflow: 'hidden',
    justifyContent: 'center',
  },
  glassTint: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  glassTintDark: {backgroundColor: 'rgba(0,0,0,0.30)'},
  glassRim: {
    position: 'absolute',
    left: 14,
    right: 14,
    top: 1,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255,255,255,0.9)',
    borderRadius: 1,
  },
  glassRimDark: {backgroundColor: 'rgba(255,255,255,0.28)'},
  barRow: {flexDirection: 'row', alignItems: 'center', height: FLOATING_BAR_HEIGHT},
  floatItem: {flex: 1, height: FLOATING_BAR_HEIGHT},
  floatInner: {flex: 1, alignItems: 'center', justifyContent: 'center'},
  floatIconBox: {height: 24, alignItems: 'center', justifyContent: 'center'},
  /* 选中 Tab 的光晕：52px 径向渐变（中心橙、边缘全透明），不吃布局。 */
  iconHalo: {
    position: 'absolute',
    width: 52,
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
  },
  floatLabel: {fontSize: 10, lineHeight: 13, marginTop: 2, alignSelf: 'stretch'},
  centerGap: {width: 66},
  centerSlot: {
    position: 'absolute',
    top: (FLOATING_BAR_HEIGHT - 52) / 2,
    left: 0,
    right: 0,
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
  },
  revealRoot: {...StyleSheet.absoluteFillObject, zIndex: 60, elevation: 60},
  revealCircle: {position: 'absolute', backgroundColor: colors.accent},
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
