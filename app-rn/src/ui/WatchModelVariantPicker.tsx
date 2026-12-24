/**
 * WatchModelVariantPicker — FX-2688 手动选机模配色。
 *
 * 蓝牙只报硬件代号（不带颜色）；同型号在官方机模包里有多套颜色/外观变体。
 * 这个选择器只在当前型号有多套变体时出现，选中的代号由 deviceModelSelection 持久化，
 * DeviceScreen / InstallScreen / 扫描面板的 WatchModel 会自动跟着换。
 */
import React from 'react';
import {ScrollView, StyleSheet, View} from 'react-native';
import {colors, radius, space} from '../design/tokens';
import {Text} from './Text';
import {Pressable} from './Pressable';
import {
  baseDeviceModelCode,
  modelVariantsForCode,
  resolveDeviceModelCode,
  type DeviceModelLookup,
} from '../assets/deviceModels';
import {setSelectedDeviceModelVariant, useDeviceModelVariant} from '../assets/deviceModelSelection';

const VARIANT_SWITCH_ENABLED = false;

export function WatchModelVariantPicker(lookup: DeviceModelLookup) {
  /* 2026-12-24 站长：机模固定用智能检测结果，暂时关闭手动切换外观配色（组件保留备用）。 */
  if (!VARIANT_SWITCH_ENABLED) return null;
  const code = resolveDeviceModelCode(lookup);
  const family = baseDeviceModelCode(code);
  const variants = modelVariantsForCode(family);
  const selected = useDeviceModelVariant(family) || family;
  if (!family || variants.length <= 1) return null;
  return (
    <View style={styles.root}>
      <Text variant="label" color="muted2" style={styles.label}>
        外观配色
      </Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
        {variants.map(item => {
          const on = item.code === selected;
          return (
            <Pressable
              key={item.code}
              accessibilityRole="button"
              accessibilityState={{selected: on}}
              onPress={() => setSelectedDeviceModelVariant(family, item.code)}
              style={[styles.chip, on && styles.chipOn]}>
              <Text variant="label" weight={on ? '700' : '600'} color={on ? 'accent' : 'muted'}>
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {marginTop: space.s, alignItems: 'center'},
  label: {marginBottom: 4},
  row: {gap: 6, paddingHorizontal: 2},
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    backgroundColor: colors.panel2,
  },
  chipOn: {borderColor: colors.accent, backgroundColor: colors.accentSoft},
});
