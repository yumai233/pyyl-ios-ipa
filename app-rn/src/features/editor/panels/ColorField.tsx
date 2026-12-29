import React, {useState} from 'react';
import {StyleSheet, TextInput, View} from 'react-native';
import {colors, radius, space} from '../../../design/tokens';
import {Text} from '../../../ui/Text';
import {Pressable} from '../../../ui/Pressable';
import {Sheet} from '../../../ui/Sheet';
import {Button} from '../../../ui/Button';

const SWATCHES = [
  '#000000', '#1A1A1A', '#2F3A3F', '#5C7367', '#6E675C', '#90897C',
  '#FFFFFF', '#FBF8F2', '#EFE6D6', '#F3EEE3', '#E2D7C2', '#C9BFA8',
  '#FF5A1F', '#FF8A4D', '#F2A65A', '#FDC711', '#FFD9A8', '#F7E8D6',
  '#B3261E', '#E9704A', '#F6DCD3', '#1F7A4D', '#7FA58F', '#E8F0EA',
  '#0B5FFF', '#3E7BFA', '#A9C3CB', '#EAF0F2', '#8A5A00', '#B08900',
  '#7C3AED', '#C4B5FD', '#FF2D55', '#FFB3C1', '#00C2A8', '#B8F2E6',
];

/** 全站唯一的颜色入口：36 色板 + hex 输入（网页用系统取色器，RN 没有，这里给等价能力）。 */
export function ColorField({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string;
  value?: string;
  onChange: (hex: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value || '#FFFFFF');
  const current = value || '#FFFFFF';
  const confirmDraft = () => {
    const raw = String(draft || '').trim();
    const hex = raw.startsWith('#') ? raw : `#${raw}`;
    if (/^#[0-9a-f]{6}$/i.test(hex)) {
      onChange(hex.toUpperCase());
      setOpen(false);
    }
  };

  return (
    <View style={styles.row}>
      <Text variant="caption" style={styles.label}>
        {label}
      </Text>
      <Pressable
        onPress={() => {
          if (disabled) return;
          setDraft(current);
          setOpen(true);
        }}
        scaleTo={0.97}
        accessibilityLabel={`${label} ${current}`}
        style={[styles.preview, disabled && styles.disabled]}>
        <View style={[styles.dot, {backgroundColor: current}]} />
        <Text variant="label" color="muted2">
          {current.toUpperCase()}
        </Text>
      </Pressable>

      <Sheet visible={open} onClose={() => setOpen(false)} heightRatio={0.62}>
        <View style={styles.sheet}>
          <Text variant="headline" weight="700">
            {label}
          </Text>
          <Text variant="caption" color="muted2" style={styles.hint}>
            选一个颜色，或者直接输入色号。
          </Text>
          <View style={styles.grid}>
            {SWATCHES.map(c => (
              <Pressable
                key={c}
                onPress={() => {
                  setDraft(c);
                  onChange(c);
                  setOpen(false);
                }}
                scaleTo={0.9}
                accessibilityLabel={`颜色 ${c}`}
                style={[styles.swatchWrap, c === current && styles.swatchOn]}>
                <View style={[styles.swatch, {backgroundColor: c}]} />
              </Pressable>
            ))}
          </View>
          <View style={styles.inputRow}>
            <TextInput
              value={draft}
              onChangeText={setDraft}
              onSubmitEditing={confirmDraft}
              autoCapitalize="characters"
              autoCorrect={false}
              returnKeyType="done"
              placeholder="#FF5A1F"
              placeholderTextColor={colors.muted2}
              style={styles.input}
            />
            <Button
              label="确定"
              variant="primary"
              onPress={confirmDraft}
              style={styles.confirmBtn}
            />
          </View>
        </View>
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {flexDirection: 'row', alignItems: 'center', marginBottom: space.m},
  label: {width: 64},
  preview: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.s,
    paddingHorizontal: space.s,
    paddingVertical: 5,
    borderRadius: radius.sm,
    backgroundColor: colors.panel2,
  },
  disabled: {opacity: 0.5},
  dot: {width: 18, height: 18, borderRadius: 9, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line2},
  sheet: {paddingHorizontal: space.xl, paddingTop: space.l, paddingBottom: space.xl},
  hint: {marginTop: 4, marginBottom: space.m},
  grid: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s, marginBottom: space.m},
  swatchWrap: {padding: 2, borderRadius: radius.pill, borderWidth: 2, borderColor: 'transparent'},
  swatchOn: {borderColor: colors.accent},
  swatch: {width: 30, height: 30, borderRadius: 15, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line2},
  inputRow: {flexDirection: 'row', alignItems: 'center', gap: space.s},
  input: {
    flex: 1,
    height: 44,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    paddingHorizontal: space.m,
    color: colors.text,
  },
  confirmBtn: {height: 44, paddingHorizontal: space.l},
});
