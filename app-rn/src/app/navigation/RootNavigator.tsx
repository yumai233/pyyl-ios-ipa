import React from 'react';
import {Modal, Platform, Pressable as RNPressable, StyleSheet, useWindowDimensions, View} from 'react-native';
import {useIsFocused, useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import {distance, dur, easing, motionMs} from '../../design/motion';
import {shape} from '../../design/platform';
import {createNativeStackNavigator} from '@react-navigation/native-stack';
import {createBottomTabNavigator, type BottomTabBarProps} from '@react-navigation/bottom-tabs';
import Svg, {Path} from 'react-native-svg';
import {colors, shadow, space} from '../../design/tokens';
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
    <Animated.View style={[{flex: 1}, settled ? null : anim]}>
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

/** 中间「创作」：点开是一整屏的「想从哪开始」，不是直接跳进草稿页。 */
function CreateLaunchModal({visible, onClose}: {visible: boolean; onClose: () => void}) {
  const nav = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();
  const {width, height} = useWindowDimensions();
  const p = useSharedValue(0);
  const [mounted, setMounted] = React.useState(visible);

  React.useEffect(() => {
    if (visible) {
      setMounted(true);
      p.value = 0;
      p.value = withTiming(1, {duration: motionMs(dur.transition), easing: easing.decel});
    } else if (mounted) {
      p.value = withTiming(0, {duration: motionMs(dur.detail), easing: easing.exit}, finished => {
        if (finished) runOnJS(setMounted)(false);
      });
    }
  }, [visible, mounted, p]);

  /* 底栏中间那颗圆钮 → 圆形色块原地放大铺满整屏（不是淡入一个白底弹层）。 */
  const scaleTo = (2 * Math.hypot(width / 2, height)) / 56;
  const blobStyle = useAnimatedStyle(() => ({
    transform: [{scale: Math.max(0, p.value * scaleTo)}],
  }));
  const contentStyle = useAnimatedStyle(() => ({
    opacity: Math.min(1, Math.max(0, (p.value - 0.3) / 0.55)),
    transform: [{translateY: (1 - p.value) * 18}],
  }));
  const closeFabStyle = useAnimatedStyle(() => ({
    opacity: Math.min(1, p.value * 1.8),
    transform: [{scale: 0.8 + 0.2 * p.value}],
  }));
  const go = (fn: () => void) => {
    onClose();
    setTimeout(fn, 240);
  };

  const rows: {title: string; desc: string; icon: IconName; onPress: () => void}[] = [
    {
      title: '从空白开始',
      desc: '一页一页跟着走，走完就有一块表盘。',
      icon: 'clock',
      onPress: () => go(() => nav.navigate('Wizard')),
    },
    {
      title: '完整编辑器',
      desc: '所有元素自己摆，适合有经验的人。',
      icon: 'sliders',
      onPress: () => go(() => nav.navigate('EditorPro')),
    },
    {
      title: '草稿与模板',
      desc: '继续之前的草稿，或从模板开始。',
      icon: 'folder',
      onPress: () => go(() => nav.navigate('Tabs', {screen: 'Create'})),
    },
  ];

  return (
    <Modal transparent visible={mounted} animationType="none" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.launchStage}>
        <Animated.View
          pointerEvents="none"
          style={[styles.launchBlob, {top: height - insets.bottom - 70, left: width / 2 - 29}, blobStyle]}
        />
        <Animated.View style={[styles.launchRoot, {paddingTop: insets.top + 12}, contentStyle]}>
          <View style={styles.launchHead}>
            <Icon name="plus" size={26} color="accent" />
            <View style={styles.launchTitleWrap}>
              <Text variant="headline" weight="700" align="center">
                开始创作
              </Text>
              <Text variant="caption" color="muted" align="center" style={styles.launchSub}>
                想从哪里开始？
              </Text>
            </View>
          </View>

          <View style={styles.launchList}>
            {rows.map(row => (
              <Pressable key={row.title} onPress={row.onPress} style={styles.launchRow} scaleTo={0.98}>
                <View style={styles.launchIcon}>
                  <Icon name={row.icon} size={22} color="accent" />
                </View>
                <View style={styles.launchMeta}>
                  <Text variant="secondary" weight="700">
                    {row.title}
                  </Text>
                  <Text variant="label" color="muted2">
                    {row.desc}
                  </Text>
                </View>
                <Icon name="chevronRight" size={18} color="muted2" />
              </Pressable>
            ))}
          </View>

          {/* 关闭：就是原来那颗「+」——同一个位置、同一个尺寸，点开后在原位变成叉。 */}
          <Animated.View
            style={[styles.launchClose, {bottom: insets.bottom + 12, left: width / 2 - 29}, closeFabStyle]}>
            <Pressable
              onPress={onClose}
              accessibilityLabel="关闭"
              scaleTo={0.9}
              containerStyle={styles.launchCloseHit}
              style={styles.launchCloseIcon}>
              {/* + 与 × 是同一个路径转 45°：progress 由 p 驱动，正好接上「点开—关闭」的动画 */}
              <PlusCloseIcon progress={p} size={26} color={colors.accent} />
            </Pressable>
          </Animated.View>
        </Animated.View>
      </View>
    </Modal>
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
          <TabMorphIcon name={meta.icon} color={focused ? colors.accent : colors.muted2} focused={focused} size={22} />
        </View>
        <Text variant="label" weight="700" color={focused ? 'accent' : 'muted2'} numberOfLines={1} style={styles.floatLabel} align="center">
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
            blurType="light"
            blurAmount={30}
            blurRadius={24}
            downsampleFactor={5}
            overlayColor="rgba(255,255,255,0.08)"
            reducedTransparencyFallbackColor={colors.surface}
          />
          <View pointerEvents="none" style={styles.glassTint} />
          <View pointerEvents="none" style={styles.glassRim} />

          <View style={styles.barRow}>
            {tabs.slice(0, 2).map(renderTab)}
            <View style={styles.centerGap} />
            {tabs.slice(2).map(renderTab)}
          </View>

          <Pressable onPress={onOpenCreate} containerStyle={styles.centerFab} scaleTo={0.9} accessibilityLabel="创作">
            <PlusCloseIcon progress={launchProgress} size={24} color={colors.accent} />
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
      <CreateLaunchModal visible={launch} onClose={() => setLaunch(false)} />
    </>
  );
}

export function RootNavigator({appVersion}: {appVersion: string}) {
  return (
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
        options={{animation: 'fade', animationDuration: 200}}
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
  );
}

const styles = StyleSheet.create({
  root: {flex: 1},
  floatWrap: {position: 'absolute', left: 0, right: 0, bottom: 0, alignItems: 'center'},

  floatShadow: {
    borderRadius: 32,
    backgroundColor: 'transparent',
    shadowColor: '#5B4633',
    shadowOpacity: 0.16,
    shadowRadius: 22,
    shadowOffset: {width: 0, height: 10},
    elevation: 0,
  },
  floatBarSolid: {backgroundColor: 'rgba(255,255,255,0.22)', borderColor: 'rgba(255,255,255,0.62)', elevation: 8},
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
  glassRim: {
    position: 'absolute',
    left: 14,
    right: 14,
    top: 1,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255,255,255,0.9)',
    borderRadius: 1,
  },
  barRow: {flexDirection: 'row', alignItems: 'center', height: FLOATING_BAR_HEIGHT},
  floatItem: {flex: 1, height: FLOATING_BAR_HEIGHT},
  floatInner: {flex: 1, alignItems: 'center', justifyContent: 'center'},
  floatIconBox: {height: 24, alignItems: 'center', justifyContent: 'center'},
  floatLabel: {fontSize: 10, lineHeight: 13, marginTop: 2, alignSelf: 'stretch'},
  centerGap: {width: 66},
  centerFab: {
    position: 'absolute',
    left: '50%',
    marginLeft: -22,
    top: (FLOATING_BAR_HEIGHT - 44) / 2,
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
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
  launchStage: {flex: 1, backgroundColor: colors.bg},
  launchBlob: {position: 'absolute', width: 58, height: 58, borderRadius: 29, backgroundColor: colors.accent},
  launchClose: {
    position: 'absolute',
    width: 58,
    height: 58,
    borderRadius: 29,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    ...shadow.card,
  },
  launchCloseHit: {width: 58, height: 58, borderRadius: 29},
  launchCloseIcon: {width: 58, height: 58, alignItems: 'center', justifyContent: 'center'},
  launchRoot: {
    flex: 1,
    backgroundColor: colors.bg,
    paddingHorizontal: space.screenPadding,
    paddingBottom: 96,
    justifyContent: 'center',
  },
  launchHead: {alignItems: 'center', marginBottom: space.xl},
  launchTitleWrap: {alignSelf: 'stretch', marginTop: space.m},
  launchTitleRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  launchTitle: {flex: 1},
  launchSub: {marginTop: 4},
  launchList: {gap: space.m},
  launchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.m,
    backgroundColor: colors.surface,
    borderRadius: shape.card,
    padding: 16,
    ...shadow.card,
  },
  launchIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  launchMeta: {flex: 1, minWidth: 0},
  centerItem: {justifyContent: 'center', paddingTop: 0, paddingBottom: 0},
  centerIcon: {marginTop: 0},
  tabLabel: {fontSize: 10.5, fontWeight: '600', marginTop: 3},
  studioIconHidden: {opacity: 0},
  studioIcon: {
    width: 50,
    height: 50,
    borderRadius: 25,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
