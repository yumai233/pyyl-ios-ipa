/**
 * OfficialIconImage.tsx —— 官方图标缩略图（带登录态 + 并发限流 + 落盘缓存）
 *
 * FX-2663（站长：「点击官方图标还是没办法加载，全部都是空白」）：
 * 官方图标帧接口 `/api/editor/asset-library/file?...&for=editor` 要求会员登录（Bearer）。
 * 以前 App 直接用 `<Image source={{uri: 绝对地址}}>`，RN 原生图片请求不会带 Authorization 头
 * ⇒ 即使已登录也永远 401，整片格子全空白；点选时 `fetchOfficialIconBytes` 也是裸 fetch。
 * 现在统一走 `officialIconDisplayUri()`（`accountGetImageUri` 带 Bearer + 落 `file://` 缓存），
 * 再由本组件显示；加载失败格子显示占位符并把原因交给上层提示（不再无声空白）。
 */
import React, {useEffect, useState} from 'react';
import {Image, StyleSheet, Text, View, type StyleProp, type ViewStyle, type ImageStyle} from 'react-native';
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

  useEffect(() => {
    let alive = true;
    setFailed(false);
    setUri('');
    officialIconDisplayUri(asset)
      .then(next => {
        if (!alive) return;
        if (next) setUri(next);
        else {
          setFailed(true);
          onError?.('官方图标加载失败');
        }
      })
      .catch((error: unknown) => {
        if (!alive) return;
        setFailed(true);
        onError?.(String((error as Error)?.message || error || '官方图标加载失败'));
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset.id, asset.frames?.[0]?.file]);

  if (!uri) {
    return (
      <View style={[styles.placeholder, failed ? styles.placeholderErr : null, style as StyleProp<ViewStyle>]}>
        {failed ? <Text style={styles.failMark}>!</Text> : null}
      </View>
    );
  }
  return <Image source={{uri}} style={style as StyleProp<ImageStyle>} resizeMode={resizeMode} />;
}

const styles = StyleSheet.create({
  placeholder: {alignItems: 'center', justifyContent: 'center', backgroundColor: colors.panel2, borderRadius: 6},
  placeholderErr: {backgroundColor: colors.sand},
  failMark: {fontSize: 12, fontWeight: '800', color: colors.muted2},
});
