/**
 * panels/BackgroundStep.tsx —— 向导「选壁纸」步骤（FX-2168 / FX-2178）。
 *
 * 站长 2026-12-11：「为什么要有那么多渐变预设？背景默认就黑色，要不然就从相册选照片；
 * 选完照片要能像网页一样拖动位置。」
 * 这里只保留：纯色（默认黑）+ 相册照片；拖动/缩放由向导预览上的手势完成。
 */
import React from 'react';
import {Image, StyleSheet, View} from 'react-native';
import {launchImageLibrary} from 'react-native-image-picker';
import {colors, radius, space} from '../../../design/tokens';
import type {EditorDesign} from '../../../domain/types';
import {Text} from '../../../ui/Text';
import {Pressable} from '../../../ui/Pressable';
import {Button} from '../../../ui/Button';
import {Slider} from '../../../ui/Slider';
import {photoDataUrl} from './photoData';

const SOLID = ['#000000', '#1A1A1A', '#2F3A3F', '#FBF8F2', '#FFFFFF', '#F7E8D6'];

export function BackgroundStep({
  design,
  patch,
}: {
  design: EditorDesign;
  patch: (patch: Partial<EditorDesign>) => void;
}) {
  const hasPhoto = Boolean(design.backgroundImage);
  const active = design.palette?.[0] || '#000000';

  const useSolid = (color: string) => {
    patch({
      palette: [color, color],
      backgroundImage: undefined,
      backgroundGradient: {enabled: false, from: color, to: color, angle: 135, type: 'linear'},
    });
  };

  const pickPhoto = () => {
    void launchImageLibrary({mediaType: 'photo', includeBase64: true, maxWidth: 1600, maxHeight: 1600}, res => {
      const asset = res.assets?.[0];
      void photoDataUrl(asset).then(data => {
        if (!data) return;
        patch({
          backgroundImage: data,
          backgroundZoom: 1,
          backgroundX: 0,
          backgroundY: 0,
        });
      });
    });
  };

  return (
    <View style={styles.root}>
      <Text variant="caption" color="muted" style={styles.hint}>
        {hasPhoto ? '照片优先显示；想换回纯色请先移除照片。' : '默认黑色。也可以选一个纯色，或从相册选照片（选完可以在表盘上拖动）。'}
      </Text>

      {/* 站长 2026-12-12：有照片时颜色不再出现（照片优先展示）；移除照片后颜色才回来。 */}
      {hasPhoto ? null : (
        <>
          <Text variant="label" weight="700" style={styles.section}>
            颜色
          </Text>
          <View style={styles.solidRow}>
            {SOLID.map(color => {
              const on = active.toLowerCase() === color.toLowerCase();
              return (
                <Pressable
                  key={color}
                  onPress={() => useSolid(color)}
                  accessibilityLabel={`纯色 ${color}`}
                  style={[styles.solidDot, {backgroundColor: color}, on && styles.solidDotOn]}
                />
              );
            })}
          </View>
        </>
      )}

      <Text variant="label" weight="700" style={styles.section}>
        照片
      </Text>
      {hasPhoto ? (
        <View style={styles.photoBox}>
          <Image source={{uri: design.backgroundImage}} style={styles.photo} resizeMode="cover" />
          <View style={styles.photoSide}>
            <Text variant="label" color="muted2">
              在表盘上拖动照片；缩放 {(design.backgroundZoom ?? 1).toFixed(2)}×
            </Text>
            <Slider
              value={design.backgroundZoom ?? 1}
              min={1}
              max={2.25}
              step={0.05}
              onLive={v => patch({backgroundZoom: v})}
              onCommit={v => patch({backgroundZoom: v})}
              accessibilityLabel="照片缩放"
            />
            <Button label="换一张" variant="secondary" size="small" onPress={pickPhoto} />
            <Button label="移除照片" variant="ghost" size="small" onPress={() => patch({backgroundImage: undefined})} />
          </View>
        </View>
      ) : (
        <Button label="从相册选照片" variant="secondary" full onPress={pickPhoto} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {paddingHorizontal: 12, paddingTop: space.s, gap: space.s},
  hint: {lineHeight: 20},
  section: {marginTop: space.m},
  solidRow: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s},
  solidDot: {width: 40, height: 40, borderRadius: 20, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line},
  solidDotOn: {borderColor: colors.accent, borderWidth: 2},
  photoBox: {flexDirection: 'row', gap: space.m, alignItems: 'flex-start'},
  photo: {width: 120, height: 120, borderRadius: radius.md, backgroundColor: colors.panel2},
  photoSide: {flex: 1, gap: space.s},
});
