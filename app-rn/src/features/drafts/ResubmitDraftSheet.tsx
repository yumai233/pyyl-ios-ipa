/**
 * ResubmitDraftSheet — FX-2688 App 投稿「改稿重提」：选择本机草稿后带 workKey 进编辑器。
 *
 * 服务器发布口 `/api/editor/publish-package` 收到 workKey 时会校验归属、覆盖原设计包并把
 * 投稿重新置为待审核（见 BinWorkStore.replacePackageWork）。这里只负责选稿与导航。
 */
import React, {useCallback, useEffect, useState} from 'react';
import {ScrollView, StyleSheet, View} from 'react-native';
import {useSafeNavigation as useNavigation} from '../../app/navigation/useSafeNavigation';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, space} from '../../design/tokens';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {EmptyState} from '../../ui/EmptyState';
import {Sheet} from '../../ui/Sheet';
import {useToast} from '../../ui/Toast';
import {getDraft, listDrafts} from '../../data/local/drafts';
import {openDraftInEditor} from '../editor/openAsEditor';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;

export type ResubmitTarget = {key: string; name?: string};

type DraftMeta = {
  id: string;
  name?: string;
  updatedAt?: string;
  editorMode?: string;
  elements?: number;
};

export function ResubmitDraftSheet({
  target,
  onClose,
}: {
  target: ResubmitTarget | null;
  onClose: () => void;
}) {
  const nav = useNavigation<Nav>();
  const toast = useToast();
  const [items, setItems] = useState<DraftMeta[]>([]);
  const [loading, setLoading] = useState(false);
  const [picking, setPicking] = useState('');

  const load = useCallback(async () => {
    if (!target) return;
    setLoading(true);
    try {
      const rows = await listDrafts();
      setItems(Array.isArray(rows) ? (rows as DraftMeta[]) : []);
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [target]);

  useEffect(() => {
    if (target) void load();
  }, [target, load]);

  const pick = async (meta: DraftMeta) => {
    if (!target || picking) return;
    setPicking(meta.id);
    try {
      const draft = await getDraft(meta.id).catch(() => null);
      if (!draft?.design) {
        toast.show('这份草稿读不出来，请换一份', 'err');
        return;
      }
      onClose();
      openDraftInEditor(nav, meta.id, draft.design, false, {resubmitWorkKey: target.key});
    } finally {
      setPicking('');
    }
  };

  return (
    <Sheet visible={Boolean(target)} onClose={onClose} heightRatio={0.72}>
      <View style={styles.sheet}>
        <Text variant="headline" weight="700">
          改稿重提
        </Text>
        <Text variant="caption" color="muted" style={styles.hint}>
          {target ? `选择要重新提交给「${target.name || '这款投稿'}」的草稿；编辑器里发布时会覆盖原投稿并重新进入审核。` : ''}
        </Text>
        {loading ? (
          <Text variant="caption" color="muted" style={styles.hint}>
            正在读取本机草稿…
          </Text>
        ) : !items.length ? (
          <EmptyState
            title="本机还没有草稿"
            body="先去创作中心做一份并保存草稿，再回来改稿重提。"
            actionLabel="去创作"
            onAction={() => {
              onClose();
              nav.navigate('Tabs', {screen: 'Create'});
            }}
          />
        ) : (
          <ScrollView style={styles.list} showsVerticalScrollIndicator={false}>
            {items.map((item) => (
              <Pressable
                key={item.id}
                onPress={() => void pick(item)}
                disabled={Boolean(picking)}
                style={[styles.row, picking === item.id && styles.rowBusy]}>
                <View style={styles.rowMain}>
                  <Text variant="secondary" weight="600" numberOfLines={1}>
                    {item.name || '未命名草稿'}
                  </Text>
                  <Text variant="label" color="muted2" numberOfLines={1} style={styles.rowMeta}>
                    {item.editorMode === 'advanced' ? '完整编辑器' : '简易编辑器'}
                    {item.updatedAt ? ` · ${String(item.updatedAt).slice(0, 10)}` : ''}
                    {item.elements ? ` · ${item.elements} 个元素` : ''}
                  </Text>
                </View>
                <Text variant="label" color="accent" weight="700">
                  {picking === item.id ? '正在打开…' : '选这份'}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        )}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  sheet: {flex: 1, paddingHorizontal: space.xl, paddingTop: space.l, paddingBottom: space.xl},
  hint: {marginTop: 4, marginBottom: space.m, lineHeight: 18},
  list: {flex: 1},
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.m,
    paddingVertical: space.m,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  rowBusy: {opacity: 0.6},
  rowMain: {flex: 1, minWidth: 0},
  rowMeta: {marginTop: 3},
});
