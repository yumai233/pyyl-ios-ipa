/**
 * 记录模式全局覆盖层（只在开发者模式手动开启后出现）：
 *  · 不拦截任何业务触摸：根 View 仅在录制时挂 onTouch* 冒泡监听，子组件完全照常工作；
 *  · 红色光标 + 最近 4.5 秒手指轨迹（单指/双指/拖动/点击）；
 *  · 悬浮小球点开 → 开始录制 / 停止录制 / 导出日志 / 分享日志 / 关闭记录模式。
 */
import React, {useCallback, useEffect, useRef, useState, useSyncExternalStore} from 'react';
import {Alert, Pressable as RNPressable, StyleSheet, Text as RNText, View} from 'react-native';
import {Svg, Circle, Polyline} from 'react-native-svg';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, radius} from '../../design/tokens';
import {
  exportLastLogWithPicker,
  getRecorderState,
  pruneTrails,
  recorderTouchEnd,
  recorderTouchMove,
  recorderTouchStart,
  recorderTrails,
  setRecordModeEnabled,
  setRecorderMenuOpen,
  shareLastLog,
  startRecording,
  stopRecording,
  subscribeRecorder,
} from './recorder';

function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function RecordModeOverlay({children}: {children: React.ReactNode}) {
  const insets = useSafeAreaInsets();
  const state = useSyncExternalStore(subscribeRecorder, getRecorderState, getRecorderState);
  const rootRef = useRef<View>(null);
  const offsetRef = useRef({x: 0, y: 0});
  const [, setFrame] = useState(0);

  useEffect(() => {
    if (!state.recording) return undefined;
    let raf = 0;
    let last = 0;
    const tick = (t: number) => {
      if (t - last >= 33) {
        last = t;
        pruneTrails();
        setFrame(v => v + 1);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [state.recording]);

  const measureRoot = useCallback(() => {
    try {
      rootRef.current?.measureInWindow?.((x, y) => {
        if (Number.isFinite(x) && Number.isFinite(y)) offsetRef.current = {x, y};
      });
    } catch {
      /* 忽略 */
    }
  }, []);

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
    try {
      await exportLastLogWithPicker();
    } catch (error) {
      Alert.alert('导出日志失败', String((error as Error)?.message || error || '请重试'));
    }
  }, []);

  const onShare = useCallback(async () => {
    try {
      await shareLastLog();
    } catch (error) {
      Alert.alert('分享日志失败', String((error as Error)?.message || error || '请重试'));
    }
  }, []);

  const trails = state.recording ? recorderTrails() : [];
  const elapsed = state.recording ? Math.max(0, state.now - state.startedAt) : 0;
  const ballTop = Math.max(insets.top + 8, 10) + 64;
  const touchProps = state.recording
    ? {
        onTouchStart,
        onTouchMove,
        onTouchEnd,
        onTouchCancel,
      }
    : {};

  return (
    <View ref={rootRef} style={styles.root} onLayout={measureRoot} {...touchProps}>
      {children}

      {state.recording ? (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <Svg width="100%" height="100%" style={StyleSheet.absoluteFill}>
            {trails.map(stroke => {
              const pts = stroke.points;
              if (!pts.length) return null;
              const last = pts[pts.length - 1];
              const active = stroke.endedAt === 0;
              const age = active ? 0 : Date.now() - stroke.endedAt;
              const fade = active ? 1 : Math.max(0.15, 1 - age / 4500);
              const points = pts.map(p => `${p.x},${p.y}`).join(' ');
              return (
                <React.Fragment key={stroke.id}>
                  {pts.length > 1 ? (
                    <Polyline
                      points={points}
                      fill="none"
                      stroke="#FF2D2D"
                      strokeOpacity={0.72 * fade}
                      strokeWidth={3.2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  ) : null}
                  <Circle cx={last.x} cy={last.y} r={15} fill="#FF2D2D" fillOpacity={active ? 0.2 : 0.08 * fade} />
                  <Circle
                    cx={last.x}
                    cy={last.y}
                    r={7}
                    fill="#FF2D2D"
                    fillOpacity={active ? 0.95 : 0.45 * fade}
                    stroke="#FFFFFF"
                    strokeWidth={1.5}
                    strokeOpacity={active ? 0.95 : 0.5 * fade}
                  />
                </React.Fragment>
              );
            })}
          </Svg>
        </View>
      ) : null}

      {state.enabled ? (
        <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
          <RNPressable
            accessibilityRole="button"
            accessibilityLabel={state.recording ? '记录模式录制中，点击打开菜单' : '打开记录模式菜单'}
            onPress={() => setRecorderMenuOpen(!state.menuOpen)}
            style={[
              styles.ball,
              {top: ballTop, right: 10},
              state.recording ? styles.ballRec : null,
            ]}>
            <View style={[styles.ballInner, state.recording ? styles.ballInnerRec : null]} />
            <RNText style={styles.ballLabel}>{state.recording ? 'REC' : 'R'}</RNText>
          </RNPressable>

          {state.menuOpen ? (
            <View style={[styles.menu, {top: ballTop + 54, right: 10}]}>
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
                  style={[styles.menuBtn, styles.startBtn]}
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
                    <RNPressable style={[styles.smallBtn, {marginRight: 8}]} onPress={() => void onExport()}>
                      <RNText style={styles.smallBtnText}>导出日志</RNText>
                    </RNPressable>
                    <RNPressable style={styles.smallBtn} onPress={() => void onShare()}>
                      <RNText style={styles.smallBtnText}>分享日志</RNText>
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
    width: 46,
    height: 46,
    borderRadius: 23,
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
    width: 252,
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