/**
 * panels/AodStep.tsx —— 向导「息屏元素」步骤
 *
 * 2026-12-14（站长）：
 *   「自定义息屏元素，不用让用户去确认那个按钮。第七步点开就是去修改息屏元素；
 *     但是我们的息屏元素没有采用上一层（亮屏）的界面，反而重新又给了一套字体。」
 *
 * 现在息屏默认**自动沿用亮屏**的元素与字号/字体/颜色（WizardScreen 进入息屏步骤时镜像一份，
 * id 用 `aod:` 前缀区分），这里不再有「跟随亮屏」开关，也没有任何确认按钮：
 * 直接列出息屏现有的元素，点哪个就是选中哪个（第 7 步改样式）。
 */
import React from 'react';
import {StyleSheet, useWindowDimensions, View} from 'react-native';
import {colors, radius, space} from '../../../design/tokens';
import type {EditorDesign, LayerKind} from '../../../domain/types';
import {Text} from '../../../ui/Text';
import {Pressable} from '../../../ui/Pressable';
import {Icon} from '../../../ui/Icon';
import {Button} from '../../../ui/Button';

type Props = {
  design: EditorDesign;
  selectedId?: string | null;
  onAddAodLayer: (kind: LayerKind) => void;
  onSelect?: (id: string) => void;
  /** 把亮屏元素铺到息屏（用户主动点）。 */
  onFollowLight?: () => void;
  mip: boolean;
};

/* 2026-12-18（站长：息屏能添加的东西太少）：以前只有 8 种、且一种只能加一个。
   现在跟亮屏对齐 —— 编译端 `componentsOfLayer` 对 time/hours/minutes/seconds/date/weekday/
   steps/calories/heart/battery/progress/slot/text/shape 全部支持，所以这里一个不少地列出来；
   同一种也可以加多个（点一下加一个，加过的会显示已加几个）。 */
const KINDS: {kind: LayerKind; label: string; icon: 'clock' | 'dial' | 'heart' | 'battery' | 'text' | 'shape' | 'sliders'}[] = [
  {kind: 'time', label: '时间', icon: 'clock'},
  {kind: 'hours', label: '小时', icon: 'clock'},
  {kind: 'minutes', label: '分钟', icon: 'clock'},
  {kind: 'seconds', label: '秒', icon: 'clock'},
  {kind: 'date', label: '日期', icon: 'dial'},
  {kind: 'weekday', label: '星期', icon: 'dial'},
  {kind: 'steps', label: '步数', icon: 'dial'},
  {kind: 'calories', label: '卡路里', icon: 'dial'},
  {kind: 'heart', label: '心率', icon: 'heart'},
  {kind: 'battery', label: '电量', icon: 'battery'},
  {kind: 'progress', label: '目标进度', icon: 'dial'},
  {kind: 'slot', label: '控件槽', icon: 'sliders'},
  {kind: 'text', label: '文字', icon: 'text'},
  {kind: 'shape', label: '形状', icon: 'shape'},
];

export function AodStep({design, selectedId, onAddAodLayer, onSelect, onFollowLight, mip}: Props) {
  const {width} = useWindowDimensions();
  const gap = 8;
  const available = width - 24;
  const columns = Math.max(2, Math.floor((available + gap) / (132 + gap)));
  const chipWidth = (available - gap * (columns - 1)) / columns;
  const current = design.aod.layers.find(l => l.id === selectedId) ?? null;

  return (
    <View style={styles.root}>
      {mip ? (
        <Text variant="label" color="warn" style={styles.mip}>
          你当前选择的是 M 屏（MIP）：可以继续编辑息屏，但装到你的手表上不会显示；这些内容可用于以后上架网页供 A 屏用户下载。
        </Text>
      ) : null}

      {onFollowLight ? (
        <Button label="将亮屏元素迁移至息屏" accessibilityHint="跟随亮屏：把亮屏元素铺到息屏" variant="secondary" full onPress={onFollowLight} style={styles.followBtn} />
      ) : null}

      {current ? (
        <View style={styles.currentRow}>
          <Text variant="caption" color="muted2" numberOfLines={1} style={styles.currentName}>
            正在改：{current.name}
          </Text>
        </View>
      ) : null}

      <View style={styles.grid}>
        {KINDS.map(k => {
          /* FX-2666：源稿里 visible:false 的隐藏覆盖不是息屏元素 —— 不计数、不能被选中，
             否则一进「添加息屏元素」就看到「控件槽 已加 1 个」，其实画面里根本没有。 */
          const count = design.aod.layers.filter(l => l.kind === k.kind && l.visible !== false).length;
          return (
            <Pressable
              key={k.kind}
              onPress={() => onAddAodLayer(k.kind)}
              onLongPress={() => {
                /* 长按 = 选中已有的那一个（跟亮屏一样：点加新的，长按改旧的）。 */
                const existing = design.aod.layers.find(l => l.kind === k.kind && l.visible !== false);
                if (existing && onSelect) onSelect(existing.id);
              }}
              scaleTo={0.97}
              accessibilityLabel={count ? `${k.label}，已加 ${count} 个，点击再加一个` : `添加息屏${k.label}`}
              style={[styles.chip, {width: chipWidth}, count > 0 && styles.chipOn]}>
              <View style={styles.chipMain}>
                <View style={[styles.chipIcon, count > 0 && styles.chipIconOn]}>
                  <Icon name={k.icon} size={14} color={count > 0 ? 'onAccent' : 'accent'} />
                </View>
                <Text variant="caption" weight="600" numberOfLines={1} style={[styles.chipLabel, count > 0 && styles.chipLabelOn]}>
                  {k.label}
                </Text>
                {count > 1 ? (
                  <Text variant="label" weight="700" color="accent">×{count}</Text>
                ) : null}
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {paddingHorizontal: 12, paddingTop: 10},
  mip: {marginBottom: space.s},
  note: {marginBottom: space.s, lineHeight: 17},
  followBtn: {marginBottom: space.m},
  currentRow: {flexDirection: 'row', alignItems: 'center', marginBottom: space.s},
  currentName: {flex: 1, minWidth: 0},
  grid: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  chip: {
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.line2,
    backgroundColor: colors.panel2,
  },
  chipOn: {borderColor: colors.accent, backgroundColor: colors.accentSoft},
  chipMain: {flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0},
  chipIcon: {
    width: 22, height: 22, borderRadius: 6,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: colors.accentSoft,
  },
  chipIconOn: {backgroundColor: colors.accent},
  chipLabel: {flexShrink: 1},
  chipLabelOn: {color: colors.accent},
});
