/**
 * 记录模式全局覆盖层（只在开发者模式手动开启后出现）：
 *  · 不拦截任何业务触摸：Android 由原生 dispatchTouchEvent 旁路采集，iOS/兜底走根 View 冒泡；
 *  · 红色光标跟住每一根手指（单指/双指/拖动把手/滑杆/滑动都不丢点），触点以圆点留在屏幕上，
 *    不再画折线；抬手后圆点保留 4.5 秒淡出；
 *  · 悬浮小球可自由拖动，靠边自动夹紧；点一下打开菜单；
 *  · 菜单：开始录制 / 停止录制并保存 / 导出日志 / 分享日志 / 关闭记录模式。
 */
import React, {useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import {
  Alert,
  DeviceEventEmitter,
  PanResponder,
  Pressable as RNPressable,
  StyleSheet,
  Text as RNText,
  useWindowDimensions,
  View,
} from 'react-native';
import {Svg, Circle} from 'react-native-svg';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, radius} from '../../design/tokens';
import {
  exportLastLogWithPicker,
  getRecorderState,
  hasNativeTouchRecorder,
  pollNativeTouches,
  pruneTrails,
  recorderCursors,
  recorderNativeTouch,
  recorderTouchEnd,
  recorderTouchMove,
  recorderTouchStart,
  recorderTrails,
  setRecordModeEnabled,
  setRecorderMenuOpen,
  setRecorderRootOffset,
  shareLastLog,
  startRecording,
  stopRecording,
  subscribeRecorder,
} from './recorder';

const BALL = 46;
const MENU_W = 252;

function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function RecordModeOverlay({children}: {children: React.ReactNode}) {
  const insets = useSafeAreaInsets();
  const {width: winW, height: winH} = useWindowDimensions();
  const state = useSyncExternalStore(subscribeRecorder, getRecorderState, getRecorderState);
  const rootRef = useRef<View>(null);
  const offsetRef = useRef({x: 0, y: 0});
  const [, setFrame] = useState(0);
  const [ballPos, setBallPos] = useState<{x: number; y: number} | null>(null);
  const [menuH, setMenuH] = useState(340);
  const [busy, setBusy] = useState<'' | 'export' | 'share'>('');
  const nativeTouch = hasNativeTouchRecorder();

  const bounds = useMemo(() => {
    const minX = 4;
    const maxX = Math.max(minX, winW - BALL - 4);
    const minY = insets.top + 4;
    const maxY = Math.max(minY, winH - insets.bottom - BALL - 4);
    return {minX, maxX, minY, maxY};
  }, [insets.bottom, insets.top, winH, winW]);

  const pos = ballPos ?? {
    x: bounds.maxX - 6,
    y: clamp(insets.top + 72, bounds.minY, bounds.maxY),
  };
  const posRef = useRef(pos);
  posRef.current = pos;
  const boundsRef = useRef(bounds);
  boundsRef.current = bounds;
  const dragRef = useRef({x: pos.x, y: pos.y, moved: false});

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        dragRef.current = {x: posRef.current.x, y: posRef.current.y, moved: false};
      },
      onPanResponderMove: (_evt, g) => {
        if (Math.abs(g.dx) + Math.abs(g.dy) > 3) dragRef.current.moved = true;
        const b = boundsRef.current;
        setBallPos({
          x: clamp(dragRef.current.x + g.dx, b.minX, b.maxX),
          y: clamp(dragRef.current.y + g.dy, b.minY, b.maxY),
        });
      },
      onPanResponderRelease: () => {
        if (!dragRef.current.moved) {
          setRecorderMenuOpen(!getRecorderState().menuOpen);
        }
      },
      onPanResponderTerminate: () => {},
    }),
  ).current;

  useEffect(() => {
    if (ballPos) setBallPos({x: clamp(ballPos.x, bounds.minX, bounds.maxX), y: clamp(ballPos.y, bounds.minY, bounds.maxY)});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bounds.minX, bounds.maxX, bounds.minY, bounds.maxY]);

  const measureRoot = useCallback(() => {
    try {
      rootRef.current?.measureInWindow?.((x, y) => {
        if (Number.isFinite(x) && Number.isFinite(y)) {
          offsetRef.current = {x, y};
          /* FX-2762：根视图窗口偏移同步给记录器坐标换算（只在这里量一次 dp，不再与物理像素混算）。 */
          setRecorderRootOffset({x, y});
        }
      });
    } catch {
      /* 忽略 */
    }
  }, []);

  useEffect(() => {
    if (!state.recording) return undefined;
    /* 录制刚开始时再量一次根视图偏移，保证会话元数据里的坐标系与当前方向/安全区一致。 */
    measureRoot();
    let raf = 0;
    let last = 0;
    const tick = (t: number) => {
      if (t - last >= 33) {
        last = t;
        if (nativeTouch) pollNativeTouches(offsetRef.current);
        pruneTrails();
        setFrame(v => v + 1);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [state.recording, measureRoot, nativeTouch]);

  useEffect(() => {
    if (!nativeTouch) return undefined;
    const sub = DeviceEventEmitter.addListener('PyylTouchRecorder', payload => {
      recorderNativeTouch(payload, offsetRef.current);
    });
    return () => sub.remove();
  }, [nativeTouch]);

  const onTouchStart = useCallback((e: any) => {
    recorderTouchStart(e?.nativeEvent || {}, offsetRef.current);
  }, []);
  const onTouchMove = useCallback((e: any) => {
    recorderTouchMove(e?.nativeEvent || {}, offsetRef.current);
  }, []);
  const onTouchEnd = useCallback((e: any) => {
    recorderTouchEnd(e?.nativeEvent || {}, offsetRef.current, false);
  }, []);
  const onTouchCancel = useCallback((e: any) => {
    recorderTouchEnd(e?.nativeEvent || {}, offsetRef.current, true);
  }, []);

  const onStop = useCallback(async () => {
    try {
      await stopRecording();
    } catch (error) {
      Alert.alert('保存日志失败', String((error as Error)?.message || error || '请重试'));
    }
  }, []);

  const onExport = useCallback(async () => {
    if (busy) return;
    setBusy('export');
    try {
      await exportLastLogWithPicker();
    } catch (error) {
      Alert.alert('导出日志失败', String((error as Error)?.message || error || '请重试'));
    } finally {
      setBusy('');
    }
  }, [busy]);

  const onShare = useCallback(async () => {
    if (busy) return;
    setBusy('share');
    try {
      await shareLastLog();
    } catch (error) {
      Alert.alert('分享日志失败', String((error as Error)?.message || error || '请重试'));
    } finally {
      setBusy('');
    }
  }, [busy]);

  const trails = state.recording ? recorderTrails() : [];
  const cursors = state.recording ? recorderCursors() : [];
  const elapsed = state.recording ? Math.max(0, state.now - state.startedAt) : 0;
  const now = Date.now();
  const useJsTouch = state.recording && !nativeTouch;
  const touchProps = useJsTouch
    ? {
        onTouchStart,
        onTouchMove,
        onTouchEnd,
        onTouchCancel,
      }
    : {};

  const menuLeft = clamp(pos.x + BALL - MENU_W, 8, Math.max(8, winW - MENU_W - 8));
  const belowTop = pos.y + BALL + 8;
  const menuTop =
    belowTop + menuH > winH - insets.bottom - 8
      ? Math.max(insets.top + 8, pos.y - menuH - 8)
      : belowTop;

  return (
    <View ref={rootRef} style={styles.root} onLayout={measureRoot} {...touchProps}>
      {children}

      {state.recording ? (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <Svg width="100%" height="100%" style={StyleSheet.absoluteFill}>
            {trails.map(stroke => {
              const pts = stroke.points;
              if (!pts.length) return null;
              const active = stroke.endedAt === 0;
              const age = active ? 0 : now - stroke.endedAt;
              const fade = active ? 1 : Math.max(0.08, 1 - age / 4500);
              const lastIdx = pts.length - 1;
              return (
                <React.Fragment key={stroke.id}>
                  {pts.map((p, idx) => {
                    const isLast = idx === lastIdx;
                    return (
                      <Circle
                        key={`${stroke.id}-${idx}`}
                        cx={p.x}
                        cy={p.y}
                        r={isLast ? 5.5 : 3}
                        fill="#FF2D2D"
                        fillOpacity={(isLast ? 0.92 : 0.55) * fade}
                      />
                    );
                  })}
                  {!active && pts[lastIdx] ? (
                    <Circle
                      cx={pts[lastIdx].x}
                      cy={pts[lastIdx].y}
                      r={16}
                      fill="#FF2D2D"
                      fillOpacity={0.1 * fade}
                    />
                  ) : null}
                </React.Fragment>
              );
            })}
            {cursors.map(c => (
              <React.Fragment key={`cursor-${c.id}`}>
                <Circle cx={c.x} cy={c.y} r={22} fill="#FF2D2D" fillOpacity={0.2} />
                <Circle
                  cx={c.x}
                  cy={c.y}
                  r={11}
                  fill="#FF2D2D"
                  fillOpacity={0.96}
                  stroke="#FFFFFF"
                  strokeWidth={2}
                  strokeOpacity={0.96}
                />
              </React.Fragment>
            ))}
          </Svg>
        </View>
      ) : null}

      {state.enabled ? (
        <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
          <View
            {...panResponder.panHandlers}
            accessibilityRole="button"
            accessibilityLabel={state.recording ? '记录模式录制中，可拖动，点击打开菜单' : '记录模式悬浮球，可拖动，点击打开菜单'}
            style={[
              styles.ball,
              {left: pos.x, top: pos.y},
              state.recording ? styles.ballRec : null,
            ]}>
            <View style={[styles.ballInner, state.recording ? styles.ballInnerRec : null]} />
            <RNText style={styles.ballLabel}>{state.recording ? 'REC' : 'R'}</RNText>
          </View>

          {state.menuOpen ? (
            <View
              style={[styles.menu, {left: menuLeft, top: menuTop}]}
              onLayout={e => {
                const h = Math.round(e.nativeEvent.layout.height);
                if (h > 0 && Math.abs(h - menuH) > 2) setMenuH(h);
              }}>
              <View style={styles.menuHeader}>
                <RNText style={styles.menuTitle}>记录模式</RNText>
                <RNText style={styles.menuStatus}>
                  {state.recording
                    ? `● 录制中 ${clock(elapsed)} · ${state.eventCount} 条`
                    : state.saving
                      ? '正在保存日志…'
                      : '点「开始录制」后显示红色手指轨迹'}
                </RNText>
              </View>

              {state.recording ? (
                <RNPressable style={[styles.menuBtn, styles.stopBtn]} onPress={() => void onStop()}>
                  <RNText style={styles.stopBtnText}>停止录制并保存日志</RNText>
                </RNPressable>
              ) : (
                <RNPressable
                  style={[styles.menuBtn, styles.startBtn, state.saving ? styles.btnDisabled : null]}
                  disabled={state.saving}
                  onPress={() => startRecording()}>
                  <RNText style={styles.startBtnText}>开始录制</RNText>
                </RNPressable>
              )}

              {state.lastLog && !state.recording ? (
                <>
                  <RNText style={styles.lastTitle} numberOfLines={1}>
                    最近：{state.lastLog.name}
                  </RNText>
                  <RNText style={styles.lastMeta} numberOfLines={2}>
                    {clock(state.lastLog.durationMs)} · {state.lastLog.eventCount} 条 ·{' '}
                    {state.lastLog.location}
                  </RNText>
                  <View style={styles.row}>
                    <RNPressable
                      style={[styles.smallBtn, {marginRight: 8}, busy ? styles.btnDisabled : null]}
                      disabled={!!busy}
                      onPress={() => void onExport()}>
                      <RNText style={styles.smallBtnText}>{busy === 'export' ? '导出中…' : '导出日志'}</RNText>
                    </RNPressable>
                    <RNPressable
                      style={[styles.smallBtn, busy ? styles.btnDisabled : null]}
                      disabled={!!busy}
                      onPress={() => void onShare()}>
                      <RNText style={styles.smallBtnText}>{busy === 'share' ? '打开分享…' : '分享日志'}</RNText>
                    </RNPressable>
                  </View>
                </>
              ) : null}

              <RNPressable
                style={styles.closeRow}
                onPress={() => {
                  void setRecordModeEnabled(false);
                }}>
                <RNText style={styles.closeText}>关闭记录模式</RNText>
              </RNPressable>
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1},
  ball: {
    position: 'absolute',
    width: BALL,
    height: BALL,
    borderRadius: BALL / 2,
    backgroundColor: 'rgba(17,24,39,0.88)',
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 8,
    shadowColor: '#000',
    shadowOpacity: 0.28,
    shadowRadius: 8,
    shadowOffset: {width: 0, height: 3},
    zIndex: 200000,
  },
  ballRec: {backgroundColor: '#D91F26'},
  ballInner: {
    position: 'absolute',
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: '#FFB020',
    top: 8,
    right: 9,
  },
  ballInnerRec: {backgroundColor: '#FFFFFF'},
  ballLabel: {color: '#FFFFFF', fontSize: 11, fontWeight: '800', letterSpacing: 0.4},
  menu: {
    position: 'absolute',
    width: MENU_W,
    borderRadius: radius.lg,
    backgroundColor: '#FFFFFF',
    padding: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    elevation: 14,
    shadowColor: '#000',
    shadowOpacity: 0.22,
    shadowRadius: 14,
    shadowOffset: {width: 0, height: 6},
    zIndex: 200001,
  },
  menuHeader: {marginBottom: 10},
  menuTitle: {fontSize: 15, fontWeight: '800', color: colors.text},
  menuStatus: {fontSize: 11, lineHeight: 16, color: colors.muted2, marginTop: 3},
  menuBtn: {height: 40, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center'},
  startBtn: {backgroundColor: colors.accent},
  startBtnText: {color: '#FFFFFF', fontSize: 13, fontWeight: '800'},
  stopBtn: {backgroundColor: '#D91F26'},
  stopBtnText: {color: '#FFFFFF', fontSize: 13, fontWeight: '800'},
  btnDisabled: {opacity: 0.55},
  lastTitle: {marginTop: 10, fontSize: 12, fontWeight: '700', color: colors.text},
  lastMeta: {marginTop: 2, fontSize: 10, lineHeight: 14, color: colors.muted2},
  row: {flexDirection: 'row', marginTop: 8},
  smallBtn: {
    flex: 1,
    height: 34,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.bg,
  },
  smallBtnText: {fontSize: 12, fontWeight: '700', color: colors.text},
  closeRow: {marginTop: 10, height: 30, alignItems: 'center', justifyContent: 'center'},
  closeText: {fontSize: 11, color: colors.muted2},
});