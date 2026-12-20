/**
 * StableImage / DecodedImage —— 画布帧「先解码、后换图」的单一实现（对齐 Link 不闪烁口径）。
 *
 * 背景：安卓 RN Image 换 `source.uri` 时会先清掉旧 drawable 再异步解码新图；
 * 拖动时「整帧 → 底图+切片 → 新整帧」每次换 URI 都会闪一下/空一帧。
 *   · StableImage：旧帧继续显示，新帧在隐藏层里解码完成（onLoad）后才同帧切过去；
 *   · DecodedImage：常驻隐藏预解码，只有 decoded === uri 且 active 才把 opacity 置 1。
 * 这样拖动开始/松手回整帧都不会出现空白帧，也不会把未解码的底图/切片露出来。
 */
import React, {useEffect, useRef, useState} from 'react';
import {Image, StyleSheet, View, type ImageProps, type ImageStyle, type StyleProp} from 'react-native';

type StableImageProps = {
  uri: string | null;
  style?: StyleProp<ImageStyle>;
  resizeMode?: ImageProps['resizeMode'];
  accessibilityLabel?: string;
  /** 当前真正上屏的 URI（新图 onLoad 之后才更新）。 */
  onShownUri?: (uri: string | null) => void;
};

export function StableImage({uri, style, resizeMode = 'contain', accessibilityLabel, onShownUri}: StableImageProps) {
  const [shownUri, setShownUri] = useState<string | null>(null);
  const latest = useRef<string | null>(uri);
  latest.current = uri;
  const pendingUri = uri && uri !== shownUri ? uri : null;

  useEffect(() => {
    if (!uri) setShownUri(null);
  }, [uri]);

  const cb = useRef(onShownUri);
  cb.current = onShownUri;
  useEffect(() => {
    cb.current?.(shownUri);
  }, [shownUri]);

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {/* FX-2657：必须给每张 Image 稳定 key（= URI）。
          以前两张 Image 都没有 key，新帧 onLoad 后 React 把第一张的 source A→B 原地改掉
          ⇒ 安卓 RN Image 换 source.uri 会先清空旧 drawable 再异步重解码 ⇒ 每次换帧都闪空一帧
          （第 8 步点「随机填充」/切时间/改样式都能看到闪一下）。
          有 key 之后，已在隐藏层解码好的 B 节点被原地复用（只换 opacity），A 节点卸载，
          不触发任何重新解码，整帧切换逐像素无缝。 */}
      {shownUri ? (
        <Image
          key={shownUri}
          source={{uri: shownUri}}
          style={[StyleSheet.absoluteFillObject, style]}
          resizeMode={resizeMode}
          fadeDuration={0}
          accessibilityLabel={accessibilityLabel}
        />
      ) : null}
      {pendingUri ? (
        <Image
          key={pendingUri}
          source={{uri: pendingUri}}
          style={[StyleSheet.absoluteFillObject, style, styles.hidden]}
          resizeMode={resizeMode}
          fadeDuration={0}
          importantForAccessibility="no"
          onLoad={() => {
            /* 只有它仍是当前请求的帧才上屏；更晚的请求已经换掉 pending 时丢弃旧回调。 */
            if (latest.current === pendingUri) setShownUri(pendingUri);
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
        source={{uri}}
        fadeDuration={0}
        resizeMode={resizeMode}
        accessibilityLabel={accessibilityLabel}
        onLoad={() => {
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
