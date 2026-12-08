import React, {createContext, useCallback, useContext, useMemo, useRef, useState} from 'react';
import {StyleSheet, View} from 'react-native';
import Animated, {FadeInDown, FadeOutDown} from 'react-native-reanimated';
import {colors, radius, shadow, space} from '../design/tokens';
import {distance, dur, easing, motionMs} from '../design/motion';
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

/** 全站唯一 Toast：底部一句短话，1.8s 自动消失。 */
export function ToastProvider({children}: {children: React.ReactNode}) {
  const [message, setMessage] = useState<ToastMessage | null>(null);
  const seq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const show = useCallback((text: string, tone: ToastTone = 'normal') => {
    seq.current += 1;
    const id = seq.current;
    setMessage({id, text, tone});
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setMessage(cur => (cur?.id === id ? null : cur)), 1800);
  }, []);

  const api = useMemo(() => ({show}), [show]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      {message ? (
        <Animated.View
          key={message.id}
          entering={FadeInDown.withInitialValues({transform: [{translateY: distance.toast}]})
            .duration(motionMs(dur.normal))
            .easing(easing.standard)}
          exiting={FadeOutDown.withInitialValues({transform: [{translateY: distance.toast}]})
            .duration(motionMs(dur.normal))
            .easing(easing.standard)}
          pointerEvents="none"
          style={styles.wrap}>
          <View style={[styles.toast, message.tone === 'err' && styles.err, message.tone === 'ok' && styles.ok]}>
            <Text variant="caption" color={message.tone === 'normal' ? 'text' : 'onAccent'} weight="600">
              {message.text}
            </Text>
          </View>
        </Animated.View>
      ) : null}
    </ToastContext.Provider>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: space.xl,
    right: space.xl,
    bottom: 96,
    alignItems: 'center',
  },
  toast: {
    backgroundColor: colors.panel,
    borderColor: colors.line2,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: space.l,
    paddingVertical: space.m,
    borderRadius: radius.md,
    ...shadow.float,
    maxWidth: 420,
  },
  ok: {backgroundColor: colors.ok},
  err: {backgroundColor: colors.err},
});
