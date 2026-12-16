import React from 'react';
import {BackHandler, StyleSheet, View} from 'react-native';
import Animated, {useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import {colors} from '../../design/tokens';
import {dur, easing, motionEnabled, motionMs} from '../../design/motion';
import {CreateTabScreen} from './CreateTabScreen';

/**
 * 创作中心浮层（点底栏加号打开）。
 *
 * 2026-12-14（站长：「点加号打开创作中心很卡顿，没有动画；点右上角关闭也卡」）：
 *   旧实现每次打开都**重新挂载整棵创作页**（关闭时 `setMounted(false)` 直接卸载），
 *   一屏草稿卡 + 多个抽屉在按下那一帧全部挂载/拆除 —— 用户看到的就是卡一下才出来，
 *   关闭时同样卡一下，中间的淡入动画也被挂载开销吃掉。
 *
 * 现在：
 *   · 首次挂载后**常驻**，关闭只做淡出（不再卸载整棵树）⇒ 第二次以后零挂载开销；
 *   · 启动后空闲 2.4s 预热挂载（把首次挂载的开销挪到用户还在看首页的时候）；
 *   · 打开/关闭只动 `opacity + translateY`（合成层，不触发布局）⇒ 有动画且不掉帧；
 *   · 隐藏时 `pointerEvents="none"`，不影响底下的 Tab 页。
 *
 * 单独一个文件：RootNavigator 保持零 reanimated（FX-2237bf 的纪律）。
 */
export function CreateOverlay({visible, onClose}: {visible: boolean; onClose: () => void}) {
  const [mounted, setMounted] = React.useState(false);
  const p = useSharedValue(0);

  React.useEffect(() => {
    if (visible) setMounted(true);
  }, [visible]);

  /* 预热：启动后空闲时先挂好，第一次点加号也是立即出现。 */
  React.useEffect(() => {
    if (mounted) return;
    const timer = setTimeout(() => setMounted(true), 2400);
    return () => clearTimeout(timer);
  }, [mounted]);

  React.useEffect(() => {
    if (!motionEnabled()) {
      p.value = visible ? 1 : 0;
      return;
    }
    p.value = withTiming(visible ? 1 : 0, {
      duration: motionMs(visible ? dur.normal : dur.fast),
      easing: visible ? easing.decel : easing.standard,
    });
  }, [visible, p]);

  const animStyle = useAnimatedStyle(() => {
    try {
      return {opacity: p.value, transform: [{translateY: (1 - p.value) * 10}]};
    } catch {
      return {};
    }
  });

  /* 没有 Modal，Android 返回键要自己拦截，否则会直接退出 App。 */
  const closeRef = React.useRef(onClose);
  closeRef.current = onClose;
  React.useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      closeRef.current();
      return true;
    });
    return () => sub.remove();
  }, [visible]);

  if (!mounted) return null;

  return (
    <Animated.View
      /* 隐藏时不参与合成（以前 opacity:0 仍把 TopBarBackdrop 的模糊层挂在
         所有 tab 上面，切页会多一层合成开销；display:none 保留常驻挂载，
         再次打开仍不需要重建草稿列表）。 */
      style={[styles.root, {display: visible ? 'flex' : 'none'}]}
      pointerEvents={visible ? 'auto' : 'none'}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}>
      {/* 2026-12-15（站长）：点加号会先看到一层灰色骨架 —— 根节点原来整体 opacity 0→1，
          底下首页的骨架卡会透出来。现在底色立即可见（不透明），只让内容淡入/上浮。 */}
      <View style={styles.bg} />
      <Animated.View style={[styles.content, animStyle]}>
        <CreateTabScreen embedded visible={visible} onClose={closeRef.current} />
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: {...StyleSheet.absoluteFillObject, zIndex: 60, elevation: 60},
  bg: {...StyleSheet.absoluteFillObject, backgroundColor: colors.bg},
  content: {...StyleSheet.absoluteFillObject, backgroundColor: colors.bg},
});
