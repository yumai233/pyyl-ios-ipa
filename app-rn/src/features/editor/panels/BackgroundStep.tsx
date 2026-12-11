/**
 * panels/BackgroundStep.tsx —— 向导「选壁纸」步骤（FX-2168）。
 *
 * 站长 2026-12-11：「时间跟内容前一步不应该是选壁纸吗？为什么没有选壁纸这一步了？」
 * 之前 App 的向导把「壁纸」并进了第二步，导致第二步看起来像突然开始、背景也没了。
 *
 * 这里只做背景三件事：渐变 / 纯色 / 照片；值全部写进普通 design（backgroundGradient / palette / backgroundImage），
 * 与网页、编译链同一套字段。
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
import {WALLPAPER_COLORS, LAYER_COLORS} from '../wizard/createDesign';

const SOLID = ['#1A1A1A', '#2F3A3F', '#FBF8F2', '#F3EEE3', '#FFFFFF', '#F7E8D6'];

export function BackgroundStep({
  design,
  patch,
}: {
  design: EditorDesign;
  patch: (patch: Partial<EditorDesign>) => void;
}) {
  const hasPhoto = Boolean(design.backgroundImage);
  const gradient = design.backgroundGradient?.enabled === true;
  const from = design.backgroundGradient?.from || design.palette?.[0] || '#FBF8F2';
  const to = design.backgroundGradient?.to || design.palette?.[1] || '#EFE6D6';

  const useGradient = (c1: string, c2: string) => {
    patch({
      palette: [c1, c2],
      backgroundImage: undefined,
      backgroundGradient: {enabled: true, from: c1, to: c2, angle: 135, type: 'linear'},
    });
  };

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
      const b64 = asset?.base64;
      if (!b64) return;
      const mime = asset?.type || 'image/jpeg';
      patch({
        backgroundImage: `data:${mime};base64,${b64}`,
        backgroundZoom: 1,
        backgroundX: 0,
        backgroundY: 0,
      });
    });
  };

  return (
    <View style={styles.root}>
      <Text variant="caption" color="muted" style={styles.hint}>
        纯色、渐变或照片。选完以后所有步骤都会带着这张壁纸，随时可以回来换。
      </Text>

      <Text variant="label" weight="700" style={styles.section}>
        渐变
      </Text>
      <View style={styles.grid}>
        {WALLPAPER_COLORS.map(([c1, c2]) => {
          const on = !hasPhoto && gradient && from === c1 && to === c2;
          return (
            <Pressable
              key={`${c1}-${c2}`}
              onPress={() => useGradient(c1, c2)}
              accessibilityLabel={`渐变 ${c1} 到 ${c2}`}
              style={[styles.swatch, on && styles.swatchOn]}>
              <View style={[styles.swatchFill, {borderRadius: radius.md, overflow: 'hidden'}]}>
                <View style={{flex: 1, backgroundColor: c1}} />
                <View style={{flex: 1, backgroundColor: c2}} />
              </View>
            </Pressable>
          );
        })}
      </View>

      <Text variant="label" weight="700" style={styles.section}>
        纯色
      </Text>
      <View style={styles.solidRow}>
        {SOLID.map(color => {
          const on = !hasPhoto && !gradient && (design.palette?.[0] || '') === color;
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

      <Text variant="label" weight="700" style={styles.section}>
        照片
      </Text>
      {hasPhoto ? (
        <View style={styles.photoBox}>
          <Image source={{uri: design.backgroundImage}} style={styles.photo} resizeMode="cover" />
          <View style={styles.photoSide}>
            <Text variant="label" color="muted2">
              缩放 {(design.backgroundZoom ?? 1).toFixed(2)}×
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

      <Text variant="label" color="muted2" style={styles.tip}>
        {LAYER_COLORS.length} 种元素颜色在下一步（放上时间和内容）里用。
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {paddingTop: space.s, gap: space.s},
  hint: {lineHeight: 20},
  section: {marginTop: space.m},
  grid: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s},
  swatch: {
    width: '31%',
    aspectRatio: 1.4,
    padding: 3,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    backgroundColor: colors.panel,
  },
  swatchOn: {borderColor: colors.accent, borderWidth: 2},
  swatchFill: {flex: 1},
  solidRow: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s},
  solidDot: {width: 40, height: 40, borderRadius: 20, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line},
  solidDotOn: {borderColor: colors.accent, borderWidth: 2},
  photoBox: {flexDirection: 'row', gap: space.m, alignItems: 'flex-start'},
  photo: {width: 120, height: 120, borderRadius: radius.md, backgroundColor: colors.panel2},
  photoSide: {flex: 1, gap: space.s},
  tip: {marginTop: space.m},
});
