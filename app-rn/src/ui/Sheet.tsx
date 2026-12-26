import React, {createContext, useCallback, useContext, useEffect, useRef, useState} from 'react';
import {Modal, Pressable as RNPressable, StyleSheet, useWindowDimensions, View} from 'react-native';
import Animated, {runOnJS, useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import {Gesture, GestureDetector, GestureHandlerRootView} from 'react-native-gesture-handler';
import {colors, radius, space} from '../design/tokens';
import {shape} from '../design/platform';
import {distance, dur, easing, motionEnabled, motionMs} from '../design/motion';
import {textChildren} from './Text';
import {AccountLoginCard} from '../components/AccountLoginSheet';
import {DEFAULT_LOGIN_HINT, registerOpenSheet} from '../app/loginPrompt';

/**
 * 2026-12-26：抽屉内的「登录引力号」入口。
 * 原生 Modal 不能叠着开 —— 抽屉（也是原生 Modal）还开着时再弹全局登录 Modal 会互相吞掉，
 * 表现为「登录框弹出来马上消失，编辑器整个卡死」。
 * 所以抽屉里的选择器/面板要登录时，走这个上下文把登录卡片直接画在**当前抽屉**的覆盖层上。
 */
export type SheetLoginRequest = (hint?: string) => void;
export const SheetLoginContext = createContext<SheetLoginRequest | null>(null);
export function useSheetLogin(): SheetLoginRequest | null {
  return useContext(SheetLoginContext);
}
/** 渲染在 Sheet 的 children 里，把「当前抽屉内的登录入口」交给外层组件的按钮回调（如选择器的「去登录」）。 */
export function SheetLoginBridge({onReady}: {onReady: (request: SheetLoginRequest) => void}) {
  const request = useSheetLogin();
  useEffect(() => {
    if (request) onReady(request);
  }, [request, onReady]);
  return null;
}

type Props = {
  visible: boolean;
  onClose: () => void;
  /** FX-2661：退场动画结束、Modal 真正卸载后回调（调用方要在这之后导航，避免新屏被 dismiss 中的 Modal 吞掉）。 */
  onClosed?: () => void;
  children: React.ReactNode;
  /** 高度比例（0~1）。 */
  heightRatio?: number;
  /** 顶部是否显示拖拽把手。 */
  grabber?: boolean;
  /** 内容本身要滚动时（例如长列表）传 false：避免抽屉 Pan 抢走纵向滚动。 */
  panEnabled?: boolean;
  /** FX-2237cl（站长 2026-12-14）：像 Link 一样，抓住顶部横条往上一拉就变全屏。 */
  expandable?: boolean;
  /** 拉满后的高度比例（默认 0.96，留出状态栏）。 */
  expandedRatio?: number;
  /** FX-2692：全屏覆盖层（例如连接手表时弹出的高斯模糊/磨砂连接界面），渲染在抽屉与遮罩之上、Modal 根内。 */
  overlay?: React.ReactNode;
  /** 贴屏内渲染（不新开原生 Modal）：设备页 / 引导页里避免多个 Modal 切换时卡死整页。 */
  inline?: boolean;
};

/**
 * 底部抽屉（两端同一套自绘）。
 *
 * 2026-12-09 回退说明：3.22.2 曾在 iOS 上用系统 `pageSheet`，但系统的 pageSheet 是「接近全高」的，
 * 内容只有三行时也弹一整屏；而且**从抽屉里再开一个抽屉**（新建表盘 → 简易模式 → 模板库）
 * 时，第二个原生 Modal 会被第一个的 dismiss 吞掉 —— 表现就是「点了没反应」。
 * 所以退回自绘抽屉：高度可控、可拖拽关闭、层叠也稳。
 *
 * FX-2676（站长：点加号进创作中心卡死）：创作中心一次挂了 8 个默认关闭的 Sheet。
 * 以前每个 Sheet 无论开没开都会创建 Reanimated sharedValue / useAnimatedStyle / Gesture.Pan，
 * 再叠上 React 协调，打开浮层时 JS 线程被同步占住好几秒。
 * 现在外层 Sheet 只做「开关 + 卸载时机」，真正的手势/动画节点在 SheetHost 里，
 * 只有打开（或退场动画期间）才挂载 —— 关着的抽屉零开销。
 */
export function Sheet(props: Props) {
  const {visible, onClosed} = props;
  const [mounted, setMounted] = useState(visible);
  const wasVisibleRef = useRef(false);
  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;

  useEffect(() => {
    if (visible) {
      setMounted(true);
      wasVisibleRef.current = true;
      return;
    }
    if (!mounted) return;
    /* 退场兜底：动画回调在 Android 上偶尔不回来，最多 520ms 强制卸载。 */
    const timer = setTimeout(() => setMounted(false), 520);
    return () => clearTimeout(timer);
  }, [visible, mounted]);

  useEffect(() => {
    if (visible) {
      wasVisibleRef.current = true;
      return;
    }
    if (!wasVisibleRef.current || mounted) return;
    wasVisibleRef.current = false;
    try {
      onClosedRef.current?.();
    } catch {
      /* 回调失败不影响抽屉退场 */
    }
  }, [visible, mounted]);

  const hide = useCallback(() => setMounted(false), []);
  if (!visible && !mounted) return null;
  return <SheetHost {...props} onHidden={hide} />;
}

type HostProps = Props & {onHidden: () => void};

function SheetHost({
  visible,
  onClose,
  children,
  heightRatio = 0.5,
  grabber = true,
  panEnabled = true,
  expandable = true,
  expandedRatio = 0.96,
  overlay = null,
  inline = false,
  onHidden,
}: HostProps) {
  const {height} = useWindowDimensions();
  const sheetHeight = Math.round(height * heightRatio);
  const fullHeight = Math.max(sheetHeight, Math.min(Math.round(height * expandedRatio), height - 32));
  /* FX-2265（2026-12-14 真机闪退）：手势回调是 **UI 线程 worklet**，里面只能调用
     `'worklet'` 函数 / Math / runOnJS。`motionMs()` 是普通 JS（还要读模块级动效强度），
     在 worklet 里就是 `Object is not a function`，跨 JSI 直接 abort（诊断日志里的
     `SheetTsx5 → useAnimatedGesture → CppException`）。
     ⇒ 时长在这里（JS 线程）先算成数字常量，worklet 只读数字。 */
  const tNormal = motionMs(dur.normal);
  const tDetail = motionMs(dur.detail);
  const translateY = useSharedValue<number>(distance.sheet);
  const opacity = useSharedValue(0);
  const backdrop = useSharedValue(0);
  /* 可拉伸的「当前高度」：半屏 ↔ 全屏。 */
  const expandHeight = useSharedValue<number>(sheetHeight);
  const dragStart = useSharedValue<number>(sheetHeight);
  /* 2026-12-26：抽屉内登录卡片（不开第二个原生 Modal）。 */
  const [loginHint, setLoginHint] = useState<string | null>(null);
  const LOGIN_HINT_FALLBACK = '请登录引力号后使用';
  const requestSheetLogin = useCallback((hint?: string) => {
    const base = typeof DEFAULT_LOGIN_HINT === 'string' && DEFAULT_LOGIN_HINT ? DEFAULT_LOGIN_HINT : LOGIN_HINT_FALLBACK;
    setLoginHint(String(hint || '').trim() || base);
  }, []);
  useEffect(() => {
    if (!visible) setLoginHint(null);
  }, [visible]);
  /* 全局兜底：登记「还开着的原生抽屉」，openLoginPrompt 会先等它们关干净再弹登录 Modal。 */
  useEffect(() => {
    if (inline || typeof registerOpenSheet !== 'function') return;
    return registerOpenSheet(() => {
      try {
        onClose();
      } catch {
        /* 关闭失败交给超时兜底 */
      }
    });
  }, [inline, onClose]);

  /* FX-2680（iOS 真机闪退：RNGH → Reanimated worklet → Hermes abort）：
     worklet 里只做共享值读写 + `runOnJS(真函数)`；`withTiming` / `easing` / 收尾判断全部放回
     JS 线程（这几个回调）。每个 worklet 回调再包 try/catch —— 万一抛错也不会跨 JSI 带走进程。 */
  const settleExpand = useCallback((velocityY: number) => {
    const current = expandHeight.value;
    const mid = (sheetHeight + fullHeight) / 2;
    if (velocityY > 900 || current < sheetHeight * 0.82) {
      expandHeight.value = withTiming(sheetHeight, {duration: tNormal, easing: easing.decel});
      onClose();
      return;
    }
    const goFull = velocityY < -450 || (velocityY <= 450 && current > mid);
    expandHeight.value = withTiming(goFull ? fullHeight : sheetHeight, {
      duration: tDetail,
      easing: easing.spring,
    });
  }, [expandHeight, fullHeight, onClose, sheetHeight, tDetail, tNormal]);
  const toggleGrabExpand = useCallback(() => {
    const mid = (sheetHeight + fullHeight) / 2;
    const to = expandHeight.value > mid ? sheetHeight : fullHeight;
    expandHeight.value = withTiming(to, {duration: tDetail, easing: easing.spring});
  }, [expandHeight, fullHeight, sheetHeight, tDetail]);
  const settlePan = useCallback((translationY: number, velocityY: number) => {
    if (translationY > sheetHeight * 0.25 || velocityY > 900) {
      onClose();
      return;
    }
    translateY.value = withTiming(0, {duration: tDetail, easing: easing.spring});
  }, [onClose, sheetHeight, tDetail, translateY]);

  useEffect(() => {
    if (!motionEnabled()) {
      translateY.value = 0;
      opacity.value = 1;
      backdrop.value = 1;
      return;
    }
    if (visible) {
      translateY.value = distance.sheet;
      opacity.value = 0;
      backdrop.value = 0;
      backdrop.value = withTiming(1, {duration: motionMs(dur.normal), easing: easing.standard});
      translateY.value = withTiming(0, {duration: tDetail, easing: easing.spring});
      opacity.value = withTiming(1, {duration: motionMs(dur.detail), easing: easing.spring});
    } else {
      translateY.value = withTiming(distance.sheet, {duration: motionMs(dur.normal), easing: easing.decel});
      opacity.value = withTiming(0, {duration: motionMs(dur.normal), easing: easing.decel});
      backdrop.value = withTiming(0, {duration: motionMs(dur.normal), easing: easing.standard}, finished => {
        try {
          if (finished) runOnJS(onHidden)();
        } catch {}
      });
    }
  }, [visible, sheetHeight, translateY, opacity, backdrop, tNormal, tDetail, onHidden]);

  useEffect(() => {
    if (visible) expandHeight.value = sheetHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, sheetHeight]);

  /* FX-2237cl（2026-12-14 修）：抓顶部横条往上/下拉（半屏 ↔ 全屏）；点一下横条也能切换。
     ⚠ 真因：`Modal` 在 Android/iOS 上会把内容挂到**另一套原生视图树**，App 根部那个
     `GestureHandlerRootView` 管不到这里 —— 不在 Modal 内再包一层，横条手势根本不会触发，
     表现就是「怎么拉都没反应」（按钮能用，因为它走的是 Pressable 而不是 gesture-handler）。 */
  const expandPan = Gesture.Pan()
    .enabled(expandable)
    .activeOffsetY([-6, 6])
    .failOffsetX([-24, 24])
    .shouldCancelWhenOutside(false)
    .onBegin(() => {
      try {
        dragStart.value = expandHeight.value;
      } catch {}
    })
    .onUpdate(e => {
      try {
        const next = Math.max(sheetHeight, Math.min(fullHeight, dragStart.value - e.translationY));
        expandHeight.value = next;
      } catch {}
    })
    .onEnd(e => {
      try {
        runOnJS(settleExpand)(e.velocityY);
      } catch {}
    });

  /* 轻点横条 = 半屏 / 全屏切换（拖不动的人也能用；比只靠拖更不容易「看起来没反应」）。 */
  const grabTap = Gesture.Tap()
    .enabled(expandable)
    .maxDuration(320)
    .maxDistance(14)
    .onEnd((_e, success) => {
      try {
        if (success) runOnJS(toggleGrabExpand)();
      } catch {}
    });

  const grabGesture = Gesture.Race(expandPan, grabTap);

  /* FX-2681（站长：官方图标 / 官方字体 / 官方字模清单往下滑到一半滑不动、也看不到加载更多）：
     以前在整张抽屉上挂了一个空白区手势接管器（`blankPan`），移动超过 8px 就接管纵向手势 ——
     长列表滑到中段时手势被抽屉抢去，ScrollView 直接停住。抽屉的展开/收起已经有顶部整行
     48px 热区（expandPan + grabTap），列表区域的手势必须完整留给 ScrollView 自己。 */

  const pan = Gesture.Pan()
    .enabled(panEnabled && !expandable)
    .onUpdate(e => {
      try {
        translateY.value = Math.max(0, e.translationY);
      } catch {}
    })
    .onEnd(e => {
      try {
        runOnJS(settlePan)(e.translationY, e.velocityY);
      } catch {}
    });

  /* FX-2237aw：worklet 抛错会跨 JSI abort —— 兜住（出错就保持原位）。 */
  const animStyle = useAnimatedStyle(() => {
    try {
      return {height: expandHeight.value, transform: [{translateY: translateY.value}], opacity: opacity.value};
    } catch {
      return {};
    }
  });
  const backdropStyle = useAnimatedStyle(() => {
    try {
      return {opacity: backdrop.value};
    } catch {
      return {};
    }
  });

  const inner = (
    <SheetLoginContext.Provider value={requestSheetLogin}>
    {/* FX-2237ap：退场动画期间（或回调没回来时）也不许再吃触摸 —— 全屏 Modal 留在屏上
       会让整页「什么都点不了」，这是本仓库反复踩过的坑（FX-2179）。 */}
    <View style={styles.root} pointerEvents={visible ? 'auto' : 'none'}>
      <Animated.View style={[styles.backdrop, backdropStyle]}>
        <RNPressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="关闭面板" />
      </Animated.View>
      <GestureDetector gesture={pan}>
        <Animated.View style={[styles.sheet, animStyle]}>
          {grabber ? (
            expandable ? (
              <GestureDetector gesture={grabGesture}>
                <View
                  style={styles.grabberWrap}
                  hitSlop={{top: 14, bottom: 14, left: 0, right: 0}}
                  accessibilityRole="button"
                  accessibilityLabel="上拉全屏，下拉收起"
                  accessibilityHint="向上拖动空白处或横条可全屏，点一下也能切换">
                  <View style={styles.grabber} />
                </View>
              </GestureDetector>
            ) : (
              <View style={styles.grabber} />
            )
          ) : null}
          {textChildren(children)}
        </Animated.View>
      </GestureDetector>
      {overlay ? (
        <View pointerEvents="auto" style={styles.overlayHost}>
          {overlay}
        </View>
      ) : null}
      {loginHint ? (
        <View pointerEvents="auto" style={styles.loginHost}>
          <AccountLoginCard
            hint={loginHint}
            onClose={() => setLoginHint(null)}
            onLoggedIn={() => setLoginHint(null)}
          />
        </View>
      ) : null}
    </View>
    </SheetLoginContext.Provider>
  );

  /* FX-2695：设备页 / 引导页把连接面板直接渲染在页面根内（不再新开原生 Modal）。
     原因：这些页面同时挂着菜单 / 确认 Sheet 等多个 Modal，关闭动画期间再开第二个
     原生 Modal 会互相吞掉或残留一层看不见的全屏窗口，表现就是「点了查找手表后整页卡死」。
     inline 模式仍复用同一份动画 / 手势 / 布局，只是外壳从 Modal 换成绝对定位容器。 */
  if (inline) {
    return (
      <GestureHandlerRootView pointerEvents="box-none" style={styles.inlineHost}>
        {inner}
      </GestureHandlerRootView>
    );
  }

  return (
    <Modal visible transparent animationType="none" onRequestClose={onClose} statusBarTranslucent>
      {/* FX-2237cl（2026-12-14 修）：Modal 的内容不在 App 根视图树里，必须在这里再包一层
          GestureHandlerRootView，否则抽屉里的任何 gesture-handler 手势都不会触发。 */}
      <GestureHandlerRootView style={styles.modalRoot}>
        {inner}
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalRoot: {flex: 1},
  /* 2026-12-24 站长：贴屏内抽屉只用 zIndex 分层；不再加 elevation —— 部分 Android 机上
     高度 elevation 会把整块覆盖层投成一块透明矩形阴影，很多页面都能看到。 */
  inlineHost: {...StyleSheet.absoluteFillObject, zIndex: 80},
  root: {flex: 1, justifyContent: 'flex-end'},
  backdrop: {...StyleSheet.absoluteFillObject, backgroundColor: colors.overlay},
  overlayHost: {...StyleSheet.absoluteFillObject, zIndex: 30},
  /* 抽屉内登录卡片：盖在抽屉与 overlay 之上，仍在同一个原生 Modal 里。 */
  loginHost: {...StyleSheet.absoluteFillObject, zIndex: 40},
  sheet: {
    backgroundColor: colors.panel,
    borderTopLeftRadius: shape.sheet,
    borderTopRightRadius: shape.sheet,
    paddingTop: space.s,
    overflow: 'hidden',
  },
  grabber: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.line2,
  },
  /* FX-2237cl + 2026-12-15（站长热区）：整行整宽都是拖拽热区（48px 高），
     不必点中那根 4px 横条；向上推整块空白区域也能把半弹窗推到全屏。 */
  grabberWrap: {
    alignSelf: 'stretch',
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    marginTop: -space.s,
    marginBottom: 0,
  },
});

Sheet.displayName = 'AppSheet';
