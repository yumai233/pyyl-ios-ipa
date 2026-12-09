import React from 'react';
import {Modal, Platform, Pressable as RNPressable, StyleSheet, useWindowDimensions, View} from 'react-native';
import {useIsFocused, useNavigation, useNavigationState} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import {distance, dur, easing, motionMs, spring} from '../../design/motion';
import {isAndroid, nav as navMetrics, shape} from '../../design/platform';
import {createNativeStackNavigator} from '@react-navigation/native-stack';
import {createBottomTabNavigator} from '@react-navigation/bottom-tabs';
import {colors, shadow, space} from '../../design/tokens';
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

function TabIcon({name, color, focused, studio}: {name: IconName; color: string; focused: boolean; studio?: boolean}) {
  const scale = useSharedValue(1);
  React.useEffect(() => {
    if (!focused) {
      scale.value = withSpring(1, spring);
      return;
    }
    /* 选中时弹一下再回位（主流的底栏都是这个手感，不是硬切）。 */
    scale.value = withSequence(withSpring(1.16, spring), withSpring(1, spring));
  }, [focused, scale]);
  const anim = useAnimatedStyle(() => ({transform: [{scale: scale.value}]}));
  if (studio) {
    /* 中间那颗「创作」：主流做法 = 无标签的圆形主按钮，比其它图标醒目但不越出底栏。 */
    return (
      <Animated.View style={[styles.studioIcon, anim]}>
        <Icon name={name} size={24} color={colors.onAccent} />
      </Animated.View>
    );
  }
  if (isAndroid) {
    /* Material 3：选中指示器由底栏上那颗滑动的胶囊负责，这里只换颜色。 */
    return (
      <Animated.View style={anim}>
        <Icon name={name} size={navMetrics.icon} color={focused ? colors.accent : color} />
      </Animated.View>
    );
  }
  return (
    <Animated.View style={anim}>
      <Icon name={name} size={navMetrics.icon} color={color} />
    </Animated.View>
  );
}

/**
 * 切 tab：按方向轻推 18px + 淡入（网页 `--view-rise` 同一口径：180ms 减速曲线，不过冲）。
 * 动画结束把 transform 摘掉，滚动视图不受影响。
 */
let lastTabIndex = 0;
function TabScene({children, index}: {children: React.ReactNode; index: number}) {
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

  return <Animated.View style={[{flex: 1}, settled ? null : anim]}>{children}</Animated.View>;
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

/** 底栏的滑动指示器：一颗胶囊跟着当前 tab 走（Material 3 的做法）。 */
function TabIndicator() {
  const raw = useNavigationState(s => s);
  /* tabBarBackground 里拿到的可能是根 Stack 状态（routes 里只有 Tabs 一项），
     那样算出来的 x 会在屏幕外 —— 这里先剥到 tab 自己的 state。 */
  const state = React.useMemo(() => {
    const anyState = raw as unknown as {
      index?: number;
      routes?: {name?: string; state?: unknown}[];
    };
    const current = anyState.routes?.[anyState.index ?? 0];
    if (current?.name === 'Tabs' && current.state) {
      return current.state as typeof raw;
    }
    return raw;
  }, [raw]);
  const {width} = useWindowDimensions();
  const x = useSharedValue(0);
  const tabW = width / Math.max(1, state.routes.length);
  const target = state.index * tabW + (tabW - navMetrics.pillW) / 2;
  const first = React.useRef(true);

  React.useEffect(() => {
    if (first.current) {
      first.current = false;
      x.value = target;
      return;
    }
    x.value = withTiming(target, {duration: motionMs(dur.accent), easing: easing.decel});
  }, [target, x]);

  const anim = useAnimatedStyle(() => ({transform: [{translateX: x.value}]}));
  if (!isAndroid) return null;
  return (
    <>
      {/* 用了 tabBarBackground 之后库会把底栏背景设成透明，这里自己铺一层实底。 */}
      <View style={styles.indicatorBg} />
      <Animated.View pointerEvents="none" style={[styles.indicator, anim]} />
    </>
  );
}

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
          style={[styles.launchBlob, {top: height - insets.bottom - 76, left: width / 2 - 29}, blobStyle]}
        />
        <Animated.View style={[styles.launchRoot, {paddingTop: insets.top + 12}, contentStyle]}>
          <View style={styles.launchHead}>
            <View style={styles.studioIcon}>
              <Icon name="plus" size={26} color={colors.onAccent} />
            </View>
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
            style={[styles.launchClose, {bottom: insets.bottom + 18, left: width / 2 - 29}, closeFabStyle]}>
            <Pressable
              onPress={onClose}
              accessibilityLabel="关闭"
              scaleTo={0.9}
              containerStyle={styles.launchCloseHit}
              style={styles.launchCloseIcon}>
              {/* + 与 × 是同一个路径转 45°：progress 由 p 驱动，正好接上「点开—关闭」的动画 */}
              <MorphIcon from="plus" to="close" progress={p} size={26} color={colors.onAccent} />
            </Pressable>
          </Animated.View>
        </Animated.View>
      </View>
    </Modal>
  );
}

function Tabs() {
  const insets = useSafeAreaInsets();
  const [launch, setLaunch] = React.useState(false);
  /* 中间那颗「+」在打开创作层时原地转 45° 变成「×」——同一个画面元素，不是换一个图标。 */
  const launchP = useSharedValue(0);
  React.useEffect(() => {
    launchP.value = withTiming(launch ? 1 : 0, {duration: motionMs(dur.detail), easing: easing.standard});
  }, [launch, launchP]);
  return (
    <>
    <Tab.Navigator
      screenOptions={({route}) => {
        const meta = TAB_META[route.name as keyof TabParamList];
        return {
          headerShown: false,
          lazy: true,
          freezeOnBlur: true,
          tabBarHideOnKeyboard: true,
          tabBarActiveTintColor: colors.accent,
          tabBarInactiveTintColor: colors.muted2,
          tabBarLabelStyle: [styles.tabLabel, {fontSize: navMetrics.label}],
          tabBarItemStyle: styles.tabItem,
          tabBarButton: props => {
            const {style, children, ...rest} = props;
            return (
              <RNPressable
                {...rest}
                android_ripple={{color: 'rgba(138,100,80,0.16)', borderless: false, foreground: false}}
                style={({pressed}) => [style as never, pressed ? styles.tabPressed : null]}>
                {children}
              </RNPressable>
            );
          },
          tabBarBackground: () => <TabIndicator />,
          tabBarStyle: [
            styles.tabBar,
            {
              height: navMetrics.height + insets.bottom,
              paddingTop: navMetrics.padTop,
              paddingBottom: insets.bottom,
            },
          ],
          tabBarLabel: meta.label,
          tabBarIcon: ({color, focused}) => (
            <TabIcon name={meta.icon} color={color} focused={focused} studio={meta.studio} />
          ),
        };
      }}>
      <Tab.Screen name="Home" component={HomeTab} options={{title: '表盘'}} />
      <Tab.Screen name="Engage" component={EngageTab} options={{title: '社区'}} />
      <Tab.Screen
        name="Create"
        component={CreateTab}
        options={{
          title: '创作',
          tabBarLabel: () => null,
          tabBarItemStyle: styles.centerItem,
          tabBarIconStyle: styles.centerIcon,
          tabBarButton: () => (
            <Pressable onPress={() => setLaunch(true)} style={styles.centerBtn} scaleTo={0.9} ripple accessibilityLabel="创作">
              <View style={[styles.studioIcon, launch && styles.studioIconHidden]}>
                <MorphIcon from="plus" to="close" progress={launchP} size={26} color={colors.onAccent} />
              </View>
            </Pressable>
          ),
        }}
      />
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
           * 详情：展开/收回完全由页面自己画（从卡片矩形长到全屏）。
           * 原生转场必须关掉，否则会和这一层叠成「先淡一下、再长出来」的双动画；
           * iOS 的侧滑返回也关掉（Android 硬件返回由页面里 closeDetail 接管）。
           */
          animation: 'none',
          gestureEnabled: false,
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
    backgroundColor: colors.accent,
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
