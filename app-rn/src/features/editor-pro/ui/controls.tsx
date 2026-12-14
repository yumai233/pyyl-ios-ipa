/**
 * controls.tsx — 完整模式的字段控件（原生，Material/HIG 各自外观由 platform 决定）
 *
 * 设计约束（任务书 §6.2）：控件外观允许平台差异；**字段/取值/单位/取整规则**必须与 C-LINK 一致。
 * 所以这里只管「长什么样」，解析与写回由 `editor-core` 决定。
 */
import React, {useEffect, useState} from 'react';
import {StyleSheet, Switch, TextInput, View} from 'react-native';
import {colors, radius, space} from '../../../design/tokens';
import {shape} from '../../../design/platform';
import {Pressable} from '../../../ui/Pressable';
import {Text, textChildren} from '../../../ui/Text';

export function parsePoint(value: string | undefined): {x: number; y: number} {
  const match = /^\{\s*(-?\d+)\s*,\s*(-?\d+)\s*\}$/.exec(String(value ?? '').trim());
  return match ? {x: Number(match[1]), y: Number(match[2])} : {x: 0, y: 0};
}

export function formatPoint(x: number, y: number): string {
  return `{${Math.round(x)},${Math.round(y)}}`;
}

export function parseRect(value: string | undefined): {x: number; y: number; w: number; h: number} {
  const match = /^\{\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)/.exec(String(value ?? "").trim());
  return match ? {x: Number(match[1]), y: Number(match[2]), w: Number(match[3]), h: Number(match[4])} : {x: 0, y: 0, w: 0, h: 0};
}

export function formatRect(rect: {x: number; y: number; w: number; h: number}): string {
  return `{${Math.round(rect.x)},${Math.round(rect.y)},${Math.round(rect.w)},${Math.round(rect.h)}}`;
}

type RowProps = {label: string; stacked?: boolean; children: React.ReactNode};

/**
 * 一行一个字段：标签在左、控件在右（`stacked` 时标签在上、控件整行铺开）。
 * 2026-12-14（站长反馈）：以前标签下面再占一行放控件、还挂着 `style.xxx` 这种英文路径，
 * 又长又难懂 —— 这里只留中文标签，控件紧跟其后。
 */
export function FieldRow({label, stacked = false, children}: RowProps) {
  return (
    <View style={[styles.row, stacked && styles.rowStacked]}>
      <Text
        variant="secondary"
        weight="600"
        numberOfLines={1}
        style={[styles.rowLabel, stacked ? styles.rowLabelStacked : null]}>
        {label}
      </Text>
      <View style={[styles.rowBody, stacked && styles.rowBodyStacked]}>{textChildren(children)}</View>
    </View>
  );
}

type TextFieldProps = {value: string; onCommit: (value: string) => void; placeholder?: string; keyboard?: 'default' | 'numeric'};

export function TextField({value, onCommit, placeholder, keyboard = 'default'}: TextFieldProps) {
  const [draft, setDraft] = useState(String(value ?? ''));
  useEffect(() => setDraft(String(value ?? '')), [value]);
  return (
    <View style={styles.inputWrap}>
      <TextInput
        style={styles.input}
        value={draft}
        placeholder={placeholder}
        placeholderTextColor={colors.muted2}
        keyboardType={keyboard === 'numeric' ? 'numbers-and-punctuation' : 'default'}
        autoCapitalize="none"
        autoCorrect={false}
        onChangeText={setDraft}
        onEndEditing={() => {
          if (draft !== String(value ?? '')) onCommit(draft);
        }}
        accessibilityLabel={placeholder}
      />
    </View>
  );
}

export function NumberField({value, onCommit, step = 1, unit}: {value: number; onCommit: (value: number) => void; step?: number; unit?: string}) {
  return (
    <View style={styles.numberRow}>
      <Pressable accessibilityRole="button" accessibilityLabel="减小" onPress={() => onCommit(Number(value) - step)} style={styles.stepButton}>
        <Text weight="800">−</Text>
      </Pressable>
      <Text weight="700" style={styles.numberValue}>
        {String(value)}
        {unit ? ` ${unit}` : ''}
      </Text>
      <Pressable accessibilityRole="button" accessibilityLabel="增大" onPress={() => onCommit(Number(value) + step)} style={styles.stepButton}>
        <Text weight="800">+</Text>
      </Pressable>
    </View>
  );
}

export function PointField({value, onCommit}: {value: string | undefined; onCommit: (value: string) => void}) {
  const point = parsePoint(value);
  return (
    <View style={styles.groupRow}>
      <Text variant="caption" color="muted">
        x
      </Text>
      <TextInput
        style={[styles.input, styles.inputTiny]}
        keyboardType="numbers-and-punctuation"
        defaultValue={String(point.x)}
        onEndEditing={event => onCommit(formatPoint(Number(event.nativeEvent.text) || 0, point.y))}
        accessibilityLabel="x"
      />
      <Text variant="caption" color="muted">
        y
      </Text>
      <TextInput
        style={[styles.input, styles.inputTiny]}
        keyboardType="numbers-and-punctuation"
        defaultValue={String(point.y)}
        onEndEditing={event => onCommit(formatPoint(point.x, Number(event.nativeEvent.text) || 0))}
        accessibilityLabel="y"
      />
    </View>
  );
}

export function RectField({value, onCommit}: {value: string | undefined; onCommit: (value: string) => void}) {
  const rect = parseRect(value);
  const cell = (label: keyof typeof rect, current: number) => (
    <View style={styles.cell}>
      <Text variant="caption" color="muted">
        {label}
      </Text>
      <TextInput
        style={[styles.input, styles.inputTiny]}
        keyboardType="numbers-and-punctuation"
        defaultValue={String(current)}
        onEndEditing={event => onCommit(formatRect({...rect, [label]: Number(event.nativeEvent.text) || 0}))}
        accessibilityLabel={label}
      />
    </View>
  );
  return (
    <View style={styles.groupRow}>
      {cell('x', rect.x)}
      {cell('y', rect.y)}
      {cell('w', rect.w)}
      {cell('h', rect.h)}
    </View>
  );
}

export function ColorField({value, onCommit}: {value: string | undefined; onCommit: (value: string) => void}) {
  const text = String(value ?? '').trim();
  const valid = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(text);
  return (
    <View style={styles.groupRow}>
      <View style={[styles.swatch, {backgroundColor: valid ? text : colors.sand}]} />
      <View style={styles.grow}>
        <TextField value={text} onCommit={onCommit} placeholder="#RRGGBB" />
      </View>
    </View>
  );
}

export function Segmented({
  value,
  options,
  labels,
  onCommit,
}: {
  value: string;
  options: string[];
  labels?: string[];
  onCommit: (value: string) => void;
}) {
  return (
    <View style={styles.segmented}>
      {options.map((option, index) => {
        const active = option === value;
        return (
          <Pressable
            key={option}
            accessibilityRole="button"
            accessibilityState={{selected: active}}
            onPress={() => onCommit(option)}
            style={[styles.segment, active && styles.segmentActive]}>
            <Text variant="caption" weight={active ? '700' : '500'} color={active ? 'accent' : 'muted'}>
              {labels?.[index] ?? option}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function ToggleField({value, onCommit, label}: {value: boolean; onCommit: (value: boolean) => void; label: string}) {
  return (
    <Switch
      value={value}
      onValueChange={onCommit}
      trackColor={{false: colors.sandDeep, true: colors.accentSoft}}
      thumbColor={value ? colors.accent : colors.panel}
      accessibilityLabel={label}
    />
  );
}

export function SectionTitle({title, subtitle, count}: {title: string; subtitle?: string; count?: number}) {
  return (
    <View style={styles.section}>
      <View style={styles.sectionHead}>
        <Text variant="headline" weight="800">
          {title}
        </Text>
        {typeof count === 'number' ? (
          <Text variant="caption" color="muted">
            {count} 项
          </Text>
        ) : null}
      </View>
      {subtitle ? (
        <Text variant="caption" color="muted2">
          {subtitle}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.s,
    minHeight: 44,
    paddingVertical: 3,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  rowStacked: {flexDirection: 'column', alignItems: 'stretch', paddingVertical: 6},
  rowLabel: {width: 84, flexShrink: 0},
  rowLabelStacked: {width: 'auto'},
  rowBody: {flex: 1, alignItems: 'flex-end'},
  rowBodyStacked: {alignItems: 'stretch', marginTop: 6},
  inputWrap: {flexGrow: 1, flexShrink: 1, minWidth: 0},
  input: {
    minHeight: 36,
    borderRadius: shape.field,
    borderWidth: 1,
    borderColor: colors.line,
    paddingHorizontal: space.s,
    paddingVertical: 5,
    color: colors.text,
    backgroundColor: colors.panel,
    fontSize: 14,
  },
  inputTiny: {minWidth: 54, flexGrow: 1, textAlign: 'center'},
  groupRow: {flexDirection: 'row', alignItems: 'center', gap: 8},
  grow: {flex: 1, minWidth: 0},
  cell: {flex: 1},
  numberRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 6},
  numberValue: {minWidth: 54, textAlign: 'center'},
  stepButton: {
    width: 32,
    height: 32,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.line,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.panel,
  },
  swatch: {width: 28, height: 28, borderRadius: 8, borderWidth: 1, borderColor: colors.line},
  segmented: {flexDirection: 'row', gap: 6, flexWrap: 'wrap'},
  segment: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill,
    backgroundColor: colors.sand,
  },
  segmentActive: {backgroundColor: colors.accentPill},
  section: {paddingTop: 12, paddingBottom: 2},
  sectionHead: {flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between'},
});
