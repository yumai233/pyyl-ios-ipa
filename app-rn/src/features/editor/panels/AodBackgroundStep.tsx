/**
 * panels/AodBackgroundStep.tsx —— 向导「息屏壁纸」步骤
 *
 * 2026-12-14（站长）：「这一步应该跟第二步（选壁纸）的布局一样；
 * 纯黑里六个颜色的布局很乱，后面那个按钮也没有衬托，下面的解释删掉。」
 *
 * 息屏只支持**纯色底**（`aod.backgroundColor`，引擎/固件同一份），没有照片字段；
 * 所以版式照第二步：一句用途在顶、下面就是一排色点 —— 不再用卡片 + 说明 + 尾注。
 */
import React from 'react';
import {StyleSheet, View} from 'react-native';
import {colors, space} from '../../../design/tokens';
import type {EditorDesign} from '../../../domain/types';
import {Text} from '../../../ui/Text';
import {Pressable} from '../../../ui/Pressable';

type Props = {
  design: EditorDesign;
  onChange: (patch: Partial<EditorDesign['aod']>) => void;
  mip: boolean;
};

/* 只给深色：AOD 下亮色/照片容易频闪、烧屏，也费电（与网页同一建议，不写成段落）。 */
const DARK = ['#000000', '#101A26', '#122019', '#241713', '#1E1B2E', '#2A2A2E'];

export function AodBackgroundStep({design, onChange, mip}: Props) {
  const current = String(design.aod.backgroundColor || '#000000').toLowerCase();
  return (
    <View style={styles.root}>
      {mip ? (
        <Text variant="label" color="warn" style={styles.mip}>
          你当前选择的是 M 屏（MIP）：可以继续编辑息屏，但装到你的手表上不会显示；这些内容可用于以后上架网页供 A 屏用户下载。
        </Text>
      ) : null}

      <Text variant="label" weight="700" style={styles.section}>颜色</Text>
      <View style={styles.solidRow}>
        {DARK.map(color => {
          const on = current === color.toLowerCase();
          return (
            <Pressable
              key={color}
              onPress={() => onChange({backgroundColor: color, mode: 'custom'})}
              accessibilityLabel={`息屏底色 ${color}`}
              accessibilityState={{selected: on}}
              style={[styles.dot, {backgroundColor: color}, on && styles.dotOn]}
            />
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {paddingHorizontal: 12, paddingTop: space.s, gap: space.s},
  hint: {lineHeight: 20},
  mip: {marginBottom: space.s},
  section: {marginTop: space.m},
  solidRow: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s},
  dot: {width: 40, height: 40, borderRadius: 20, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line2},
  dotOn: {borderColor: colors.accent, borderWidth: 2},
});
