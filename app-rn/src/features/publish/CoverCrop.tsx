/**
 * CoverCrop.tsx —— 发布封面的「方形框选」裁切
 *
 * 站长 2026-12-14（网页截图：「选择封面并裁切」——选完图会先让你框定要保留的区域）：
 *   App 侧用「方形取景框 + 拖动 / 缩放 + 截图」实现同一件事；结果是真裁出来的 PNG dataURL。
 */
import React, {useMemo, useRef, useState} from 'react';
import {Image, Modal, PanResponder, StyleSheet, View, useWindowDimensions} from 'react-native';
import Slider from '@react-native-community/slider';
import {captureRef} from 'react-native-view-shot';
import {colors, radius, space} from '../../design/tokens';
import {Text} from '../../ui/Text';
import {Button} from '../../ui/Button';
import {Pressable} from '../../ui/Pressable';

export function CoverCrop({uri, onCancel, onDone}: {uri: string; onCancel: () => void; onDone: (dataUrl: string) => void}) {
  const {width, height} = useWindowDimensions();
  const side = Math.max(220, Math.min(width - 48, height * 0.46));
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({x: 0, y: 0});
  const offsetRef = useRef(offset);
  offsetRef.current = offset;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const startRef = useRef({x: 0, y: 0});
  const shotRef = useRef<View | null>(null);
  const [busy, setBusy] = useState(false);

  const clamp = (value: number, limit: number) => Math.max(-limit, Math.min(limit, value));

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: () => {
          startRef.current = {x: offsetRef.current.x, y: offsetRef.current.y};
        },
        onPanResponderMove: (_, gesture) => {
          const limit = (side * zoomRef.current - side) / 2;
          setOffset({
            x: clamp(startRef.current.x + gesture.dx, limit),
            y: clamp(startRef.current.y + gesture.dy, limit),
          });
        },
      }),
    [side],
  );

  const confirm = async () => {
    if (!shotRef.current) return;
    try {
      setBusy(true);
      const base64 = await captureRef(shotRef as any, {format: 'png', quality: 1, result: 'base64'});
      onDone(`data:image/png;base64,${base64}`);
    } finally {
      setBusy(false);
    }
  };

  const imgSide = side * zoom;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onCancel}>
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <Text variant="body" weight="800">裁切封面</Text>
          <Text variant="label" color="muted2">拖动图片选位置，滑动放大；表盘是圆的，只保留中间这一块。</Text>
          <View
            ref={shotRef as any}
            collapsable={false}
            style={[styles.viewport, {width: side, height: side, borderRadius: side / 2}]}
            {...responder.panHandlers}>
            <Image
              source={{uri}}
              resizeMode="cover"
              style={{
                position: 'absolute',
                left: (side - imgSide) / 2 + offset.x,
                top: (side - imgSide) / 2 + offset.y,
                width: imgSide,
                height: imgSide,
              }}
            />
          </View>
          <View style={styles.zoomRow}>
            <Text variant="label" color="muted2">缩放</Text>
            <Slider
              style={{flex: 1}}
              minimumValue={1}
              maximumValue={3}
              step={0.05}
              value={zoom}
              onValueChange={value => {
                setZoom(value);
                const limit = (side * value - side) / 2;
                setOffset(current => ({x: clamp(current.x, limit), y: clamp(current.y, limit)}));
              }}
              minimumTrackTintColor={colors.accent}
              thumbTintColor={colors.accent}
            />
            <Text variant="label" color="muted2">{Math.round(zoom * 100)}%</Text>
          </View>
          <View style={styles.row}>
            <Button label="取消" variant="ghost" onPress={onCancel} />
            <Button label={busy ? '生成中…' : '用这块当封面'} onPress={() => void confirm()} loading={busy} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center', padding: space.l},
  card: {width: '100%', maxWidth: 460, gap: space.s, padding: space.l, borderRadius: radius.xl, backgroundColor: colors.panel},
  viewport: {alignSelf: 'center', overflow: 'hidden', backgroundColor: colors.sand, marginVertical: space.s},
  zoomRow: {flexDirection: 'row', alignItems: 'center', gap: 10},
  row: {flexDirection: 'row', justifyContent: 'flex-end', gap: space.s, paddingTop: 4},
});
