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
 *   · 打开/关闭只动 `opacity + translateY`（合成层，不触发布局）⇒ 有动画且不掉帧；
 *   · 隐藏时 `pointerEvents="none"`，不影响底下的 Tab 页。
 *
 * 2026-12-18（站长：去过创作中心再回首页整体都卡）：
 *   去掉「启动 2.4 秒后预热挂载 + 永久常驻」——以前关掉浮层后整棵创作中心（草稿列表、
 *   模板库分页与预览图、各个抽屉的状态）一直挂在树里；从编辑器返回到创作中心 tab
 *   还会再多挂一份。现在只在打开时挂载，关闭淡出走完就整棵卸载（内存 / 订阅一起释放）。
 *
 * 单独一个文件：RootNavigator 保持零 reanimated（FX-2237bf 的纪律）。
 */
export function CreateOverlay({visible, onClose}: {visible: boolean; onClose: () => void}) {
  const [mounted, setMounted] = React.useState(false);
  /* FX-2676（站长：点加号/创作中心卡死）：先让浮层底色与动画当帧出现，内容下一拍再挂载；
     即使创作中心内容较重，点击也立刻有视觉响应，不会像整屏卡死。 */
  const [contentReady, setContentReady] = React.useState(false);
  const p = useSharedValue(0);

  React.useEffect(() => {
    if (visible) {
      setMounted(true);
      const timer = setTimeout(() => setContentReady(true), 0);
      return () => clearTimeout(timer);
    }
    setContentReady(false);
    if (!mounted) return;
    /* 关闭：等淡出走完再整棵卸载（不再常驻）。 */
    const timer = setTimeout(() => setMounted(false), motionEnabled() ? motionMs(dur.normal) + 80 : 0);
    return () => clearTimeout(timer);
  }, [visible, mounted]);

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
        {contentReady ? (
          <CreateTabScreen embedded visible={visible} onClose={closeRef.current} />
        ) : null}
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  /* 只用 zIndex 分层；Android 上给整屏浮层加高 elevation 会在部分机型投出透明矩形阴影。 */
  root: {...StyleSheet.absoluteFillObject, zIndex: 60},
  bg: {...StyleSheet.absoluteFillObject, backgroundColor: colors.bg},
  content: {...StyleSheet.absoluteFillObject, backgroundColor: colors.bg},
});
