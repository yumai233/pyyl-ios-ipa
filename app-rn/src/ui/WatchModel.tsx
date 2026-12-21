/**
 * WatchModel —— 真实手表机模（机身 bg.webp + 中间屏孔里的表盘）。
 *
 * 所有展示手表外观的地方共用：扫描列表、连接放大动画、设备页、安装页。
 * 机模来自 COROS 官方 APK：bg 2040×2040（中间圆形透明屏孔，圆心约 1020,1019），
 * face 820×820（官方合成位置左上角 610,610）。这里按同一比例叠加，
 * 有真实表盘封面时把表盘裁圆后放进屏孔，没有就用机模自带的默认表盘。
 */
import React, {useEffect, useState} from 'react';
import {Image, StyleSheet, View, type ImageSourcePropType, type StyleProp, type ViewStyle} from 'react-native';
import {colors} from '../design/tokens';
import {DEVICE_MODEL_VISIBLE, baseDeviceModelCode, modelArtForCode, normalizeDeviceModelCode, resolveDeviceModelCode, type DeviceModelLookup} from '../assets/deviceModels';
import {useDeviceModelVariant} from '../assets/deviceModelSelection';
import {WatchIcon} from './WatchIcon';

const ART_CANVAS = 2040;
const FACE_OFFSET = 610;
const FACE_SIZE = 820;

type Props = DeviceModelLookup & {
  /** 要放进屏孔的已安装/待安装表盘封面；为空时显示机模默认 face.webp。 */
  faceUri?: string | null;
  /** 手动指定外观变体代号（不传则读本机手动选择；都没选显示基础款）。 */
  variant?: string | null;
  /** 正方形显示边长（px）。 */
  size: number;
  /** FX-2698：按机模 alpha 可见主体居中放大（连接页用：去掉官方图透明留白，不同型号视觉重量接近）。 */
  normalizeVisible?: boolean;
  style?: StyleProp<ViewStyle>;
  /** 网络封面加载失败时退回默认表盘，而不是留一个空白圆。 */
  onFaceError?: () => void;
  /** FX-2689：在表盘屏孔裁圆区域内叠加自定义内容（安装水流动画等），坐标以屏孔像素为准。 */
  renderFaceOverlay?: (face: {width: number; height: number}) => React.ReactNode;
};

export function WatchModel({
  modelCode,
  modelNumber,
  deviceName,
  targetHardware,
  faceUri,
  variant,
  size,
  style,
  normalizeVisible = false,
  onFaceError,
  renderFaceOverlay,
}: Props) {
  const [failedFaceUri, setFailedFaceUri] = useState<string | null>(null);
  useEffect(() => {
    setFailedFaceUri(null);
  }, [faceUri]);

  const resolvedCode = resolveDeviceModelCode({modelCode, modelNumber, deviceName, targetHardware});
  const family = baseDeviceModelCode(resolvedCode);
  const selectedVariant = useDeviceModelVariant(family);
  const art = modelArtForCode(resolvedCode, variant || selectedVariant || null);
  if (!art) {
    return (
      <View
        accessibilityLabel="机型待识别"
        style={[styles.fallback, {width: size, height: size, borderRadius: size / 2}, style]}>
        <WatchIcon size={Math.max(18, Math.round(size * 0.42))} color={colors.muted2} />
      </View>
    );
  }

  const visible = normalizeVisible ? (DEVICE_MODEL_VISIBLE[family] || DEVICE_MODEL_VISIBLE[normalizeDeviceModelCode(resolvedCode)]) : null;
  const innerSize = visible ? size * (0.94 / Math.max(visible.x1 - visible.x0, visible.y1 - visible.y0)) : size;
  const innerLeft = visible ? size / 2 - ((visible.x0 + visible.x1) / 2) * innerSize : 0;
  const innerTop = visible ? size / 2 - ((visible.y0 + visible.y1) / 2) * innerSize : 0;
  const faceBox = (innerSize * FACE_SIZE) / ART_CANVAS;
  const faceOffset = (innerSize * FACE_OFFSET) / ART_CANVAS;
  const faceSource: ImageSourcePropType =
    faceUri && failedFaceUri !== faceUri ? {uri: faceUri} : art.face;

  return (
    <View style={[{width: size, height: size}, style]} pointerEvents="none">
      <View
        style={{
          position: 'absolute',
          left: innerLeft,
          top: innerTop,
          width: innerSize,
          height: innerSize,
        }}>
      <View
        style={[
          styles.faceClip,
          {
            left: faceOffset,
            top: faceOffset,
            width: faceBox,
            height: faceBox,
            borderRadius: faceBox / 2,
          },
        ]}>
        <Image
          source={faceSource}
          style={styles.faceImage}
          resizeMode="cover"
          onError={() => {
            if (faceUri && failedFaceUri !== faceUri) setFailedFaceUri(faceUri);
            onFaceError?.();
          }}
        />
        {renderFaceOverlay ? (
          <View pointerEvents="none" style={StyleSheet.absoluteFill}>
            {renderFaceOverlay({width: faceBox, height: faceBox})}
          </View>
        ) : null}
      </View>
      <Image source={art.bg} style={[StyleSheet.absoluteFillObject, styles.body]} resizeMode="contain" />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  faceClip: {
    position: 'absolute',
    overflow: 'hidden',
    backgroundColor: colors.ink,
  },
  faceImage: {width: '100%', height: '100%'},
  body: {width: '100%', height: '100%'},
  fallback: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.panel2,
  },
});