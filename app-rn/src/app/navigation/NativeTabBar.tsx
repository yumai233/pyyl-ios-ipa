/**
 * NativeTabBar.tsx — iOS 原生 UITabBar 底栏（FX-2700）。
 *
 * iOS 不再使用 RN 自绘胶囊 + 自绘模糊层：由 `PyylNativeTabBar` 原生视图直接承载
 * UIKit 的 `UITabBar`（系统选中动画 / 系统材质，iOS 26 上由系统提供 Liquid Glass），
 * 图标使用仓库现有 Tabler 图标转换的单色模板图片（TabDial/TabCompass/...）。
 * 中间「创作」项只通知 JS 打开创作浮层，不切换当前选中栏目，业务状态仍由
 * React Navigation 的 bottom-tabs 管理；Android 完全保留原 AppTabBar。
 */
import React, {useCallback, useMemo} from 'react';
import {StyleSheet, requireNativeComponent, View, type ViewStyle} from 'react-native';
import type {BottomTabBarProps} from '@react-navigation/bottom-tabs';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors} from '../../design/tokens';
import {isIOS} from '../../design/platform';
import type {TabParamList} from './types';

type NativeTabItem = {key: keyof TabParamList; label: string; asset: string};

type NativeTabBarProps = {
  items: NativeTabItem[];
  selectedKey: string;
  accentColor?: string;
  mutedColor?: string;
  onSelect?: (event: {nativeEvent: {key: string}}) => void;
  style?: ViewStyle;
};

const NATIVE_TAB_ITEMS: NativeTabItem[] = [
  {key: 'Home', label: '表盘', asset: 'TabDial'},
  {key: 'Engage', label: '社区', asset: 'TabCompass'},
  {key: 'Create', label: '创作', asset: 'TabPlus'},
  {key: 'Device', label: '设备', asset: 'TabDevice'},
  {key: 'Profile', label: '我的', asset: 'TabProfile'},
];

/** 与 iOS 原生 view manager（PyylNativeTabBar）同名；旧架构下 RCT_EXPORT_MODULE 直接注册。 */
const NativeTabBarView = isIOS
    ? requireNativeComponent<NativeTabBarProps>('PyylNativeTabBar')
    : null;

/** iOS 原生 tab bar 高度：49pt 系统内容区 + 底部安全区（由系统 UITabBar 自己画材质）。 */
export const NATIVE_TAB_BAR_CONTENT_HEIGHT = 49;

export function IosNativeTabBar({
  state,
  navigation,
  onOpenCreate,
}: Pick<BottomTabBarProps, 'state' | 'navigation'> & {onOpenCreate: () => void}) {
  const insets = useSafeAreaInsets();
  const selectedKey = String(state.routes[state.index]?.name || 'Home');

  const handleSelect = useCallback(
    (event: {nativeEvent: {key: string}}) => {
      const key = String(event?.nativeEvent?.key || '');
      if (!key) return;
      if (key === 'Create') {
        onOpenCreate();
        return;
      }
      const route = state.routes.find(item => item.name === key);
      if (!route) return;
      const tabEvent = navigation.emit({
        type: 'tabPress',
        target: route.key,
        canPreventDefault: true,
      });
      if (!tabEvent.defaultPrevented) {
        navigation.navigate(route.name as never);
      }
    },
    [navigation, onOpenCreate, state.routes],
  );

  const items = useMemo(() => NATIVE_TAB_ITEMS, []);
  if (!NativeTabBarView) return null;

  return (
    <View
      pointerEvents="box-none"
      style={[styles.host, {height: NATIVE_TAB_BAR_CONTENT_HEIGHT + insets.bottom}]}>
      <NativeTabBarView
        style={StyleSheet.absoluteFill as ViewStyle}
        items={items}
        selectedKey={selectedKey}
        accentColor={colors.accent}
        mutedColor={colors.muted2}
        onSelect={handleSelect}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  host: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 20,
    elevation: 20,
  },
});

IosNativeTabBar.displayName = 'IosNativeTabBar';
