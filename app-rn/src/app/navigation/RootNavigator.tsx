import React from 'react';
import {Platform, StyleSheet, View} from 'react-native';
import {useIsFocused} from '@react-navigation/native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import {dur, motionMs, spring} from '../../design/motion';
import {createNativeStackNavigator} from '@react-navigation/native-stack';
import {createBottomTabNavigator} from '@react-navigation/bottom-tabs';
import {colors} from '../../design/tokens';
import {Icon, type IconName} from '../../ui/Icon';
import type {RootStackParamList, TabParamList} from './types';
import {HomeScreen} from '../../features/market/HomeScreen';
import {MarketScreen} from '../../features/market/MarketScreen';
import {EngageScreen} from '../../features/engage/EngageScreen';
import {DetailScreen} from '../../features/detail/DetailScreen';
import {EditorScreen} from '../../features/editor/EditorScreen';
import {WizardScreen} from '../../features/editor/WizardScreen';
import {DeviceScreen} from '../../features/device/DeviceScreen';
import {BatteryScreen} from '../../features/device/BatteryScreen';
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
  Create: {label: '创作', icon: 'pen', studio: true},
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
  return (
    <Animated.View style={anim}>
      <Icon name={name} size={26} color={color} />
    </Animated.View>
  );
}

/** 切 tab：整页弹簧上浮 + 淡入；动画结束就把 transform/opacity 摘掉，滚动视图不受影响。 */
function TabScene({children}: {children: React.ReactNode}) {
  const focused = useIsFocused();
  const progress = useSharedValue(1);
  const [settled, setSettled] = React.useState(true);

  React.useEffect(() => {
    if (!focused) return;
    setSettled(false);
    progress.value = 0;
    progress.value = withSpring(1, spring, finished => {
      if (finished) runOnJS(setSettled)(true);
    });
  }, [focused, progress]);

  const anim = useAnimatedStyle(() => ({
    opacity: 0.35 + 0.65 * progress.value,
    transform: [
      {translateY: (1 - progress.value) * 10},
      {scale: 0.992 + 0.008 * progress.value},
    ],
  }));

  return <Animated.View style={[{flex: 1}, settled ? null : anim]}>{children}</Animated.View>;
}

const HomeTab = () => (
  <TabScene>
    <HomeScreen />
  </TabScene>
);
const DeviceTab = () => (
  <TabScene>
    <DeviceScreen asTab />
  </TabScene>
);
const EngageTab = () => (
  <TabScene>
    <EngageScreen />
  </TabScene>
);
const ProfileTab = () => (
  <TabScene>
    <ProfileScreen />
  </TabScene>
);
const CreateTab = () => (
  <TabScene>
    <CreateTabScreen />
  </TabScene>
);

function Tabs() {
  const insets = useSafeAreaInsets();
  return (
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
          tabBarLabelStyle: styles.tabLabel,
          tabBarItemStyle: styles.tabItem,
          /* 原生规范的底栏高度：iOS 49pt + 安全区，Android 58dp + 手势条；
             图标 24、标签 10.5、底部把安全区让出来（之前没有，所以显得又低又小）。 */
          tabBarStyle: [
            styles.tabBar,
            {
              height: (Platform.OS === 'ios' ? 58 : 66) + insets.bottom,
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
        }}
      />
      <Tab.Screen name="Device" component={DeviceTab} options={{title: '设备'}} />
      <Tab.Screen name="Profile" component={ProfileTab} options={{title: '我的'}} />
    </Tab.Navigator>
  );
}

export function RootNavigator({appVersion}: {appVersion: string}) {
  return (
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
          /* 详情：淡入 + 封面弹入（Q 弹），不再横滑；共享元素已去掉（返回时不再留残影）。 */
          animation: 'fade',
          animationDuration: 220,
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
      <Stack.Screen name="Device" component={DeviceScreen} />
      <Stack.Screen name="Battery" component={BatteryScreen} />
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
  );
}

const styles = StyleSheet.create({
  tabBar: {
    backgroundColor: colors.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
    elevation: 0,
    paddingTop: 6,
  },
  tabItem: {paddingVertical: 0},
  centerItem: {justifyContent: 'center', paddingTop: 0, paddingBottom: 0},
  centerIcon: {marginTop: 0},
  tabLabel: {fontSize: 10.5, fontWeight: '600', marginTop: 3},
  studioIcon: {
    width: 50,
    height: 50,
    borderRadius: 25,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: colors.accent,
    shadowOpacity: 0.35,
    shadowRadius: 8,
    shadowOffset: {width: 0, height: 3},
    elevation: 4,
  },
});
