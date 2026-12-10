import React, {createContext, useCallback, useContext, useEffect, useMemo, useRef, useState} from 'react';
import {StyleSheet, View} from 'react-native';
import Animated, {FadeInDown, FadeOutDown, useReducedMotion} from 'react-native-reanimated';
import {colors, radius, shadow, space} from '../design/tokens';
import {distance, easing, material, motionMs} from '../design/motion';
import {Pressable} from './Pressable';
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

const TONE_WEIGHT: Record<ToastTone, number> = {normal: 1, ok: 2, err: 3};
const TONE_MS: Record<ToastTone, number> = {normal: 1800, ok: 2400, err: 3200};

/**
 * Material 通知叠层：最多 3 条，按优先级（错误 > 成功 > 普通）叠在一起；
 * 点一下展开，再点收回。读屏用 aria-live（RN accessibilityLiveRegion）。
 */
export function ToastProvider({children}: {children: React.ReactNode}) {
  const reduceMotion = useReducedMotion();
  const [messages, setMessages] = useState<ToastMessage[]>([]);
  const [expanded, setExpanded] = useState(false);
  const seq = useRef(0);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const remove = useCallback((id: number) => {
    setMessages(prev => prev.filter(m => m.id !== id));
    const t = timers.current.get(id);
    if (t) clearTimeout(t);
    timers.current.delete(id);
  }, []);

  const show = useCallback((text: string, tone: ToastTone = 'normal') => {
    seq.current += 1;
    const id = seq.current;
    setMessages(prev => {
      const next = [...prev.filter(m => m.text !== text), {id, text, tone}];
      next.sort((a, b) => TONE_WEIGHT[b.tone] - TONE_WEIGHT[a.tone] || b.id - a.id);
      /* 只留 3 条；被挤掉的计时器一并清掉。 */
      for (const gone of next.slice(3)) {
        const t = timers.current.get(gone.id);
        if (t) clearTimeout(t);
        timers.current.delete(gone.id);
      }
      return next.slice(0, 3);
    });
    const timer = setTimeout(() => remove(id), TONE_MS[tone]);
    timers.current.set(id, timer);
  }, [remove]);

  useEffect(() => {
    const map = timers.current;
    return () => {
      for (const t of map.values()) clearTimeout(t);
      map.clear();
    };
  }, []);

  const api = useMemo(() => ({show}), [show]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      {messages.length ? (
        <View pointerEvents="box-none" style={styles.stack}>
          {messages.map((message, index) => {
            const toneStyle = message.tone === 'err' ? styles.err : message.tone === 'ok' ? styles.ok : null;
            return (
              <Pressable
                key={message.id}
                containerStyle={[styles.row, !expanded && index > 0 ? styles.overlap : null]}
                onPress={() => setExpanded(v => !v)}
                onHoverIn={() => setExpanded(true)}
                onHoverOut={() => setExpanded(false)}
                accessibilityRole="alert"
                accessibilityLiveRegion={message.tone === 'err' ? 'assertive' : 'polite'}>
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
                  style={[styles.toast, toneStyle]}>
                  <Text variant="caption" color={message.tone === 'normal' ? 'text' : 'onAccent'} weight="600">
                    {message.text}
                  </Text>
                </Animated.View>
              </Pressable>
            );
          })}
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
