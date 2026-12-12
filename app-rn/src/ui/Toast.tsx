import React, {createContext, useCallback, useContext, useEffect, useMemo, useRef, useState} from 'react';
import {Platform, StyleSheet, ToastAndroid, View} from 'react-native';
import Animated, {FadeInDown, FadeOutDown, useReducedMotion} from 'react-native-reanimated';
import {colors, radius, shadow, space} from '../design/tokens';
import {distance, easing, material, motionMs} from '../design/motion';
import {Text} from './Text';

type ToastTone = 'normal' | 'ok' | 'err';

type ToastMessage = {id: number; text: string; tone: ToastTone};

type ToastApi = {
  show: (text: string, tone?: ToastTone) => void;
};

const ToastContext = createContext<ToastApi>({show: () => {}});

export function useToast(): ToastApi {
  return useContext(ToastContext);
}

const TONE_MS: Record<ToastTone, number> = {normal: 1800, ok: 2400, err: 3200};

/** 单条通知（还原：不做叠层、不按优先级排序、不展开）。 */
export function ToastProvider({children}: {children: React.ReactNode}) {
  const reduceMotion = useReducedMotion();
  const [message, setMessage] = useState<ToastMessage | null>(null);
  const seq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const show = useCallback((text: string, tone: ToastTone = 'normal') => {
    /* FX-2203：Android 走系统 Toast（底部、原生样式、不占 JS 树）；
       iOS 没有系统 toast，仍然用下面这一条自绘提示（同一个组件内的分支，不是第二套组件）。 */
    if (Platform.OS === 'android') {
      ToastAndroid.show(String(text || ''), tone === 'err' ? ToastAndroid.LONG : ToastAndroid.SHORT);
      return;
    }
    seq.current += 1;
    const id = seq.current;
    setMessage({id, text, tone});
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setMessage(current => (current && current.id === id ? null : current));
    }, TONE_MS[tone]);
  }, []);

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const api = useMemo(() => ({show}), [show]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      {message ? (
        <View pointerEvents="none" style={styles.stack}>
          <Animated.View
            entering={
              reduceMotion
                ? undefined
                : FadeInDown.withInitialValues({transform: [{translateY: distance.toast}]})
                    .duration(motionMs(material.notification))
                    .easing(easing.standard)
            }
            exiting={
              reduceMotion
                ? undefined
                : FadeOutDown.withInitialValues({transform: [{translateY: distance.toast}]})
                    .duration(motionMs(material.notification))
                    .easing(easing.standard)
            }
            accessibilityRole="alert"
            accessibilityLiveRegion={message.tone === 'err' ? 'assertive' : 'polite'}
            style={[styles.toast, message.tone === 'err' ? styles.err : message.tone === 'ok' ? styles.ok : null]}>
            <Text variant="caption" color={message.tone === 'normal' ? 'text' : 'onAccent'} weight="600">
              {message.text}
            </Text>
          </Animated.View>
        </View>
      ) : null}
    </ToastContext.Provider>
  );
}

const styles = StyleSheet.create({
  stack: {
    position: 'absolute',
    left: space.xl,
    right: space.xl,
    bottom: 96,
    alignItems: 'center',
  },
  row: {maxWidth: 420, alignSelf: 'center'},
  /* 叠层：收起时后面的通知压在第一条下面，只露出一条；点一下展开。 */
  overlap: {marginTop: -10},
  toast: {
    backgroundColor: colors.panel,
    borderColor: colors.line2,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: space.l,
    paddingVertical: space.m,
    borderRadius: radius.md,
    ...shadow.float,
  },
  ok: {backgroundColor: colors.ok},
  err: {backgroundColor: colors.err},
});
