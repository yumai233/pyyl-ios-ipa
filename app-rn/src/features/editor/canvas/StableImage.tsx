/**
 * StableImage / DecodedImage —— 画布帧「先解码、后换图」的单一实现（对齐 Link 不闪烁口径）。
 *
 * FX-2752：StableImage 的身份不再只比较 URI，而是 {uri, frameKey}：
 *   · frameKey 是这次渲染请求的 key/revision/quality 身份（URI 相同也不能假装新帧已上屏）；
 *   · 新图在隐藏层 onLoad 之后才原子替换 shown，并把真实上屏的 frameKey 报给上层；
 *   · 旧请求的 onLoad 晚到（URI 已变 / key 已变）一律丢弃，不污染新画面。
 */
import React, {useEffect, useRef, useState} from 'react';
import {Image, StyleSheet, View, type ImageProps, type ImageStyle, type StyleProp} from 'react-native';

export type ShownFrame = {uri: string; key: string | null};

type StableImageProps = {
  uri: string | null;
  /** 本帧的完整身份（预览 key/revision/quality）。缺省用 uri 自身。 */
  frameKey?: string | null;
  style?: StyleProp<ImageStyle>;
  resizeMode?: ImageProps['resizeMode'];
  accessibilityLabel?: string;
  /** 当前真正上屏的 URI（新图 onLoad 之后才更新）。 */
  onShownUri?: (uri: string | null) => void;
  /** 当前真正上屏的帧身份（含 frameKey）；settle 退出只认它，不比较 URI 猜测。 */
  onShownFrame?: (frame: ShownFrame | null) => void;
};

export function StableImage({
  uri,
  frameKey = null,
  style,
  resizeMode = 'contain',
  accessibilityLabel,
  onShownUri,
  onShownFrame,
}: StableImageProps) {
  const currentKey = frameKey ?? uri;
  const [shown, setShown] = useState<ShownFrame | null>(null);
  const latestUri = useRef<string | null>(uri);
  const latestKey = useRef<string | null>(currentKey);
  latestUri.current = uri;
  latestKey.current = currentKey;

  const shownUri = shown?.uri ?? null;
  const shownKeyMatches = !uri || (shown?.uri === uri && shown?.key === currentKey);
  /* 同一 URI 只换身份（缓存命中同一 dataUrl）：由 effect 原地更新身份，不再额外渲染一张
     同 URI 的隐藏解码图（否则两个兄弟 Image 会拿同一个 key）。 */
  const sameUriNewIdentity = Boolean(uri && shown?.uri === uri && shown?.key !== currentKey);
  const pending = uri && !shownKeyMatches && !sameUriNewIdentity ? {uri, key: currentKey} : null;

  useEffect(() => {
    if (!uri) {
      setShown(null);
      return;
    }
    /* 同一张图只换了身份（极端：缓存命中同一 dataUrl）：直接更新身份，不重挂载 Image。 */
    if (shown && shown.uri === uri && shown.key !== currentKey) {
      setShown({uri, key: currentKey});
    }
  }, [uri, currentKey, shown]);

  const cbUri = useRef(onShownUri);
  cbUri.current = onShownUri;
  const cbFrame = useRef(onShownFrame);
  cbFrame.current = onShownFrame;
  useEffect(() => {
    cbUri.current?.(shownUri);
    cbFrame.current?.(shown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownUri, shown?.key]);

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {/* FX-2657：每张 Image 用 URI 做稳定 key，新帧先隐藏解码，onLoad 后只切 opacity，避免安卓换 source 闪空。 */}
      {shown?.uri ? (
        <Image
          key={shown.uri}
          source={{uri: shown.uri}}
          style={[StyleSheet.absoluteFillObject, style]}
          resizeMode={resizeMode}
          fadeDuration={0}
          accessibilityLabel={accessibilityLabel}
        />
      ) : null}
      {pending ? (
        <Image
          key={pending.uri}
          source={{uri: pending.uri}}
          style={[StyleSheet.absoluteFillObject, style, styles.hidden]}
          resizeMode={resizeMode}
          fadeDuration={0}
          importantForAccessibility="no"
          onLoad={() => {
            /* 只有它仍是当前请求的 (uri, frameKey) 才上屏；迟到的旧 onLoad 一律丢弃。 */
            if (latestUri.current === pending.uri && latestKey.current === pending.key) {
              setShown({uri: pending.uri, key: pending.key});
            }
          }}
        />
      ) : null}
    </View>
  );
}

type DecodedImageProps = {
  uri: string | null;
  /** 只控制可见性；图片本身常驻挂载，提前解码。 */
  active: boolean;
  style?: StyleProp<ImageStyle>;
  resizeMode?: ImageProps['resizeMode'];
  accessibilityLabel?: string;
  onDecoded?: (uri: string | null) => void;
};

export function DecodedImage({uri, active, style, resizeMode = 'contain', accessibilityLabel, onDecoded}: DecodedImageProps) {
  const [decodedUri, setDecodedUri] = useState<string | null>(null);
  const latest = useRef<string | null>(uri);
  latest.current = uri;
  const cb = useRef(onDecoded);
  cb.current = onDecoded;

  useEffect(() => {
    if (!uri) {
      setDecodedUri(null);
      cb.current?.(null);
    }
  }, [uri]);

  const ready = Boolean(uri && decodedUri === uri);
  if (!uri) return null;
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Image
        key={uri}
        source={{uri}}
        fadeDuration={0}
        resizeMode={resizeMode}
        accessibilityLabel={accessibilityLabel}
        onLoad={() => {
          /* 旧 URI 的迟到 onLoad 不能覆盖新 URI 的解码状态。 */
          if (latest.current !== uri) return;
          setDecodedUri(uri);
          cb.current?.(uri);
        }}
        style={[StyleSheet.absoluteFillObject, style, {opacity: active && ready ? 1 : 0}]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  hidden: {opacity: 0},
});