/**
 * OfficialIconImage.tsx —— 官方图标缩略图（带登录态 + 并发限流 + 落盘缓存）
 *
 * FX-2663（站长：「点击官方图标还是没办法加载，全部都是空白」）：
 * 官方图标帧接口 `/api/editor/asset-library/file?...&for=editor` 要求会员登录（Bearer）。
 * 以前 App 直接用 `<Image source={{uri: 绝对地址}}>`，RN 原生图片请求不会带 Authorization 头
 * ⇒ 即使已登录也永远 401，整片格子全空白；点选时 `fetchOfficialIconBytes` 也是裸 fetch。
 * 现在统一走 `officialIconDisplayUri()`（accountGetImageUri 带 Bearer + 落 `file://` 缓存），
 * 再由本组件显示；加载失败格子显示占位符并把原因交给上层提示（不再无声空白）。
 *
 * FX-2682（站长：官方图标空白；服务器不好时该怎么显示）：
 *   · 加载中显示明确的转圈占位（不是一块空白）；
 *   · 失败显示「加载失败 + 点击重试」，重试只重拉这一格，不刷新整个列表；
 *   · 失败原因交给上层（可能汇总成顶部提示条）；错误回调每格只报一次。
 */
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {ActivityIndicator, Image, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle, type ImageStyle} from 'react-native';
import {officialIconDisplayUri, type OfficialIcon} from '../data/remote/iconLibrary';
import {colors} from '../design/tokens';

type Props = {
  asset: OfficialIcon;
  style?: StyleProp<ImageStyle | ViewStyle>;
  resizeMode?: 'contain' | 'cover' | 'stretch' | 'center' | 'repeat';
  onError?: (message: string) => void;
};

export function OfficialIconImage({asset, style, resizeMode = 'contain', onError}: Props) {
  const [uri, setUri] = useState('');
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const reportedRef = useRef(false);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useEffect(() => {
    let alive = true;
    setFailed(false);
    setLoading(true);
    setUri('');
    reportedRef.current = false;
    const report = (message: string) => {
      if (reportedRef.current) return;
      reportedRef.current = true;
      try { onErrorRef.current?.(message); } catch { /* 上层提示失败不影响格子 */ }
    };
    officialIconDisplayUri(asset)
      .then(next => {
        if (!alive) return;
        if (next) {
          setUri(next);
          setLoading(false);
        } else {
          setFailed(true);
          setLoading(false);
          report('官方图标加载失败，点击格子里的「重试」再试一次');
        }
      })
      .catch((error: unknown) => {
        if (!alive) return;
        setFailed(true);
        setLoading(false);
        report(String((error as Error)?.message || error || '官方图标加载失败'));
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset.id, asset.frames?.[0]?.file, attempt]);

  const retry = useCallback(() => {
    setFailed(false);
    setUri('');
    setLoading(true);
    setAttempt(v => v + 1);
  }, []);

  if (uri) {
    return <Image source={{uri}} style={style as StyleProp<ImageStyle>} resizeMode={resizeMode} />;
  }
  if (failed) {
    return (
      <Pressable
        onPress={retry}
        accessibilityRole="button"
        accessibilityLabel="重试加载官方图标"
        style={[styles.placeholder, styles.placeholderErr, style as StyleProp<ViewStyle>]}>
        <Text style={styles.failText}>加载失败</Text>
        <Text style={styles.retryText}>点此重试</Text>
      </Pressable>
    );
  }
  return (
    <View style={[styles.placeholder, style as StyleProp<ViewStyle>]}>
      {loading ? <ActivityIndicator size="small" color={colors.muted2} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  placeholder: {alignItems: 'center', justifyContent: 'center', backgroundColor: colors.panel2, borderRadius: 6},
  placeholderErr: {backgroundColor: colors.sand, paddingHorizontal: 2},
  failText: {fontSize: 9, fontWeight: '700', color: colors.muted2},
  retryText: {fontSize: 9, fontWeight: '700', color: colors.accent, marginTop: 1},
});
