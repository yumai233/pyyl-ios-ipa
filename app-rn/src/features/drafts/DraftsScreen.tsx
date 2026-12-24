import {PageHeader} from '../../ui/PageHeader';
import {IconButton} from '../../ui/IconButton';
import React, {useCallback, useMemo, useState} from 'react';
import {Alert, Image, ScrollView, StyleSheet, TextInput, View} from 'react-native';
import {useFocusEffect} from '@react-navigation/native';
import {useSafeNavigation as useNavigation} from '../../app/navigation/useSafeNavigation';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, radius, space} from '../../design/tokens';
import {enterDelay} from '../../design/motion';
import {FadeUp} from '../../ui/Motion';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Icon} from '../../ui/Icon';
import {Button} from '../../ui/Button';
import {EmptyState} from '../../ui/EmptyState';
import {Sheet} from '../../ui/Sheet';
import {useToast} from '../../ui/Toast';
import {accountCall} from '../../web/account/client';
import {API_BASE} from '../../data/remote/RemoteMarketRepository';
import contract from '../../shared/ui-contract';
import {blockMarketUpload} from '../../app/marketUploadGate';
import {bleSession} from '../../ble/session';
import {ensureInstallPackage} from '../install/installPackage';
import {registerInstallReprepare} from '../install/installReprepare';
import {getDraft} from '../../data/local/drafts';
import {draftIdForPublishedWork, unlinkPublishedWork} from '../../data/local/publishedLinks';
import {openDraftInEditor} from '../editor/openAsEditor';
import {ResubmitDraftSheet, type ResubmitTarget} from './ResubmitDraftSheet';
import type {RootStackParamList} from '../../app/navigation/types';
import {animateNativeLayout, ensureNativeLayoutAnimation} from '../../ui/platform/nativeLayoutAnimation';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/* 2026-12-25：删草稿 / 停用后不再「突然消失」，走系统原生 LayoutAnimation 自然收起。 */
ensureNativeLayoutAnimation();
const animateDraftList = animateNativeLayout;

type Work = {
  key: string;
  name: string;
  coverUrl?: string | null;
  modelCount?: number;
  likeCount?: number;
  favorites?: number;
  installs?: number;
  views?: number;
  statsAvailable?: boolean;
  listedCount?: number;
  memberCount?: number;
  listed?: boolean;
  partiallyListed?: boolean;
  paused?: boolean;
  userHidden?: boolean;
  updatedAt?: string | null;
  installFaceId?: string;
  publish?: {state?: string; label?: string; note?: string; canSubmit?: boolean; description?: string} | null;
  /** FX-2685：App 投稿（binWorkStore）标记，未上架也可以通过账号包端点装到自己手表。 */
  sourceKind?: string;
  appKey?: string;
  bytes?: number;
  reviewNote?: string;
};

type FilterId = 'all' | 'listed' | 'review' | 'approved' | 'rejected' | 'unlisted' | 'hidden';

/**
 * 状态表 / 筛选项 / 判据都来自多端合同 `src/shared/ui-contract.js`：
 * 网页、App、未来的 iOS 读同一份；任何一端改漏，`test/fx-multi-end-contract.test.mjs` 会红。
 */
const statusKeyOf = (w: Work): string => contract.myFaceStatusKey(w);
type StatusEntry = {label: string; filter: FilterId};
const STATUS_MAP = contract.MY_FACE_STATUS as Record<string, StatusEntry>;
const statusOf = (w: Work): StatusEntry => STATUS_MAP[statusKeyOf(w)] || STATUS_MAP.unlisted;
const FILTERS = contract.MY_FACE_FILTERS as {id: FilterId; label: string}[];

const absolute = (url?: string | null) => {
  if (!url) return '';
  if (/^https?:\/\//i.test(url) || url.startsWith('data:')) return url;
  return `${API_BASE}${url.startsWith('/') ? '' : '/'}${url}`;
};

const fmtNum = (n?: number) => (n == null || !Number.isFinite(Number(n)) ? '—' : Number(n).toLocaleString('zh-CN'));

const fmtDate = (iso?: string | null) => {
  const d = new Date(String(iso || ''));
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
};

export function DraftsScreen() {
  const nav = useNavigation<Nav>();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const [works, setWorks] = useState<Work[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<FilterId>('all');
  const [busyKey, setBusyKey] = useState('');
  const [submitFor, setSubmitFor] = useState<Work | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [resubmitTarget, setResubmitTarget] = useState<ResubmitTarget | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError('');
    const res = await accountCall('GET', '/api/account/works').catch(() => null);
    setLoading(false);
    if (!res || res.status !== 200 || res.body?.ok !== true) {
      const code = String(res?.body?.code || '');
      setError(
        code === 'ACCOUNT_AUTH_REQUIRED' || code === 'ACCOUNT_LOGIN_DISABLED'
          ? '登录后可以看到你名下的表盘。'
          : String(res?.body?.message || '暂时读不到你的表盘，稍后再试。'),
      );
      setWorks([]);
      return;
    }
    setWorks(Array.isArray(res.body.works) ? (res.body.works as Work[]) : []);
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const counts = useMemo(() => {
    const out: Partial<Record<FilterId, number>> = {all: works.length};
    for (const w of works) {
      const f = statusOf(w).filter;
      out[f] = (out[f] || 0) + 1;
    }
    return out;
  }, [works]);

  const shown = useMemo(
    () => (filter === 'all' ? works : works.filter(w => statusOf(w).filter === filter)),
    [works, filter],
  );

  const summary = useMemo(() => {
    let installs = 0;
    let favorites = 0;
    let likes = 0;
    let views = 0;
    let hasStats = false;
    for (const w of works) {
      likes += Number(w.likeCount || 0);
      favorites += Number(w.favorites || 0);
      if (w.statsAvailable) {
        hasStats = true;
        installs += Number(w.installs || 0);
        views += Number(w.views || 0);
      }
    }
    return `共 ${works.length} 款 · 安装 ${hasStats ? installs.toLocaleString('zh-CN') : '—'} · 收藏 ${favorites.toLocaleString(
      'zh-CN',
    )} · 点赞 ${likes.toLocaleString('zh-CN')} · 看过 ${hasStats ? views.toLocaleString('zh-CN') : '—'}`;
  }, [works]);

  const act = useCallback(
    async (work: Work, action: 'hide' | 'show' | 'delete', confirmText?: string) => {
      setBusyKey(work.key);
      try {
        const res = await accountCall(
          'POST',
          '/api/account/works',
          {key: work.key, action, confirm: action === 'delete'},
          30000,
        );
        if (res.status !== 200 || res.body?.ok !== true) {
          throw new Error(String(res.body?.message || '没有成功，稍后再试。'));
        }
        toast.show(String(res.body?.message || '已保存'), 'ok');
        if (work.sourceKind === 'binwork' && action === 'delete') {
          void unlinkPublishedWork(work.appKey || work.key).catch(() => {});
        }
        if (action === 'delete') {
          /* 先让本地列表走原生退场动画（卡片收起 + 淡出），再静默对账，不能先切回整页 loading 让列表瞬间消失。 */
          animateDraftList();
          setWorks(prev => prev.filter(w => w.key !== work.key));
          void load(true);
        } else {
          animateDraftList();
          await load(true);
        }
      } catch (e) {
        toast.show(e instanceof Error ? e.message : confirmText || '没有成功，稍后再试。', 'err');
      } finally {
        setBusyKey('');
      }
    },
    [load, toast],
  );

  const askAction = (work: Work, action: 'hide' | 'show' | 'delete') => {
    const name = work.name || '未命名表盘';
    if (action === 'delete') {
      Alert.alert('删除这款表盘？', `「${name}」删除后不能自己恢复，请斟酌。`, [
        {text: '取消', style: 'cancel'},
        {text: '删除', style: 'destructive', onPress: () => void act(work, 'delete')},
      ]);
      return;
    }
    if (action === 'hide') {
      Alert.alert('停用这款表盘？', `停用后网页上暂时看不到「${name}」，你随时可以在这里恢复。`, [
        {text: '取消', style: 'cancel'},
        {text: '停用', onPress: () => void act(work, 'hide')},
      ]);
      return;
    }
    Alert.alert('恢复显示？', `「${name}」会重新出现在网页上。`, [
      {text: '取消', style: 'cancel'},
      {text: '恢复', onPress: () => void act(work, 'show')},
    ]);
  };

  const openSubmit = (work: Work) => {
    if (blockMarketUpload()) return;
    setTitle(work.name || '');
    setDescription(String(work.publish?.description || ''));
    setSubmitFor(work);
  };

  /* FX-2688：App 投稿改稿重提 —— 优先打开本机关联草稿；没有关联就弹出草稿选择表。 */
  const resubmit = useCallback(async (work: Work) => {
    if (blockMarketUpload()) return;
    const workKey = String(work.appKey || work.key || '').trim();
    if (!workKey) return;
    const linkedId = await draftIdForPublishedWork(workKey).catch(() => '');
    if (linkedId) {
      const draft = await getDraft(linkedId).catch(() => null);
      if (draft?.design) {
        openDraftInEditor(nav, linkedId, draft.design, false, {resubmitWorkKey: workKey});
        return;
      }
    }
    setResubmitTarget({key: workKey, name: work.name});
  }, [nav]);

  /* FX-2685：待审核 / 已驳回的 App 投稿也能作者本人安装到自己手表：
     走账号包端点取 ZIP → 本机生成安装包 → 进安装屏（不上架公开目录）。 */
  const installOwn = useCallback(async (work: Work) => {
    const targetId = bleSession.connected?.target?.id || '';
    if (!targetId) {
      toast.show('先连接手表，再安装自己的草稿表盘', 'normal');
      return;
    }
    setBusyKey(work.key);
    toast.show('正在准备草稿表盘…', 'normal');
    try {
      registerInstallReprepare({
        designId: work.key,
        key: work.key,
        name: work.name || '我的表盘',
        coverUrl: absolute(work.coverUrl),
        targetId,
        owner: true,
      });
      await ensureInstallPackage({
        designId: work.key,
        key: work.key,
        name: work.name || '我的表盘',
        coverUrl: absolute(work.coverUrl),
        targetId,
        owner: true,
      });
      nav.navigate('Install', {
        designId: work.key,
        key: work.key,
        name: work.name || '我的表盘',
        coverUrl: absolute(work.coverUrl),
        allowRename: true,
        autoStart: true,
        owner: true,
      });
    } catch (e) {
      toast.show(e instanceof Error ? e.message : '草稿表盘准备失败，请重试', 'err');
    } finally {
      setBusyKey('');
    }
  }, [nav, toast]);

  const submit = async () => {
    if (!submitFor) return;
    const t = title.trim();
    const d = description.trim();
    if (!t) {
      toast.show('先写一个表盘名', 'normal');
      return;
    }
    if (d.length < 5) {
      toast.show('简介至少 5 个字', 'normal');
      return;
    }
    setSubmitting(true);
    try {
      const res = await accountCall(
        'POST',
        '/api/account/works',
        {key: submitFor.key, action: 'submit', title: t, description: d},
        60000,
      );
      if (res.status !== 200 || res.body?.ok !== true) {
        throw new Error(String(res.body?.message || '没有提交成功，稍后再试。'));
      }
      toast.show(String(res.body?.message || '已提交，审核通过后就会出现在网页上'), 'ok');
      setSubmitFor(null);
      await load();
    } catch (e) {
      toast.show(e instanceof Error ? e.message : '没有提交成功，稍后再试。', 'err');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <PageHeader
        title="我的表盘"
        onBack={() => nav.goBack()}
        right={<IconButton name="refresh" label="刷新" onPress={() => void load()} />}
      />

      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        <Text variant="caption" color="muted" style={styles.summary}>
          {loading ? '正在读取你的表盘…' : error || summary}
        </Text>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>
          {FILTERS.filter(f => f.id === 'all' || counts[f.id]).map(f => {
            const on = filter === f.id;
            return (
              <Pressable
                key={f.id}
                onPress={() => setFilter(f.id)}
                scaleTo={0.96}
                style={[styles.filter, on && styles.filterOn]}>
                <Text variant="caption" weight="600" color={on ? 'onAccent' : 'muted'}>
                  {f.label}
                  {f.id !== 'all' && counts[f.id] ? ` ${counts[f.id]}` : f.id === 'all' ? ` ${works.length}` : ''}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {error ? (
          <EmptyState title="读不到你的表盘" body={error} actionLabel="再试一次" onAction={() => void load()} />
        ) : !loading && !shown.length ? (
          <EmptyState
            title={filter === 'all' ? '还没有表盘' : '这个分类里还没有表盘'}
            body={
              filter === 'all'
                ? '在创作中心做好一款并上传后，这里就会出现它。'
                : '换个分类看看，或者先去做一款新的。'
            }
            actionLabel="去创作"
            onAction={() => nav.navigate('Tabs', {screen: 'Create'})}
          />
        ) : (
          shown.map((w, i) => {
            const stKey = statusKeyOf(w);
            const st = statusOf(w);
            const listedNow = st.filter === 'listed';
            const isAppWork = w.sourceKind === 'binwork';
            /* FX-2685：App 投稿在待审核 / 已驳回时也能作者本人装到自己手表；
               公开上架后仍按普通作品安装。 */
            const canInstall = isAppWork
              ? (listedNow || stKey === 'review' || stKey === 'rejected' || stKey === 'approved')
              : listedNow && Boolean(w.installFaceId);
            const note = (stKey === 'rejected' || stKey === 'expired') && w.publish?.note ? String(w.publish.note).trim() : '';
            return (
              <FadeUp key={w.key} delay={enterDelay(i)}>
                <View style={[styles.card, !listedNow && styles.cardOff]}>
                  <Pressable
                    onPress={() => {
                      if (listedNow) nav.navigate('Detail', {designId: w.key});
                      else toast.show('这款还没上架，先点上架吧', 'normal');
                    }}
                    scaleTo={0.98}
                    style={styles.top}>
                    <View style={styles.cover}>
                      {w.coverUrl ? (
                        <Image source={{uri: absolute(w.coverUrl)}} style={styles.coverImg} resizeMode="cover" />
                      ) : (
                        <Icon name="dial" size={24} color="muted2" />
                      )}
                    </View>
                    <View style={styles.meta}>
                      <Text variant="secondary" weight="600" numberOfLines={1}>
                        {w.name || '未命名表盘'}
                      </Text>
                      <Text variant="label" color="muted2" numberOfLines={1} style={styles.sub}>
                        {st.label} · 更新 {fmtDate(w.updatedAt)}
                      </Text>
                      {note ? (
                        <Text variant="label" color="err" numberOfLines={2} style={styles.sub}>
                          审核意见：{note}
                        </Text>
                      ) : null}
                    </View>
                    <Icon name="chevronRight" size={16} color="muted2" />
                  </Pressable>

                  <View style={styles.stats}>
                    <Stat label="安装" value={w.statsAvailable ? fmtNum(w.installs) : '—'} />
                    <Stat label="收藏" value={fmtNum(w.favorites)} />
                    <Stat label="点赞" value={fmtNum(w.likeCount)} />
                    <Stat label="看过" value={w.statsAvailable ? fmtNum(w.views) : '—'} />
                  </View>

                  <View style={styles.actions}>
                    {canInstall ? (
                      <Action
                        label={isAppWork && !listedNow ? '装到自己手表' : '安装'}
                        onPress={() => {
                          if (isAppWork) void installOwn(w);
                          else nav.navigate('Device', {designId: w.key});
                        }}
                        disabled={busyKey === w.key}
                      />
                    ) : null}
                    {w.publish?.canSubmit ? (
                      <Action
                        label="上架"
                        primary
                        onPress={() => openSubmit(w)}
                        disabled={busyKey === w.key}
                      />
                    ) : null}
                    {!isAppWork && (w.userHidden ? (
                      <Action label="恢复显示" onPress={() => askAction(w, 'show')} disabled={busyKey === w.key} />
                    ) : listedNow ? (
                      <Action label="停用" onPress={() => askAction(w, 'hide')} disabled={busyKey === w.key} />
                    ) : null)}
                    {isAppWork ? (
                      <Action label="改稿重提" onPress={() => void resubmit(w)} disabled={busyKey === w.key} />
                    ) : null}
                    <Action label="删除" danger onPress={() => askAction(w, 'delete')} disabled={busyKey === w.key} />
                  </View>
                </View>
              </FadeUp>
            );
          })
        )}
        <View style={styles.footSpace} />
      </ScrollView>

      <Sheet visible={Boolean(submitFor)} onClose={() => setSubmitFor(null)} heightRatio={0.5}>
        <View style={styles.sheet}>
          <Text variant="headline" weight="700">
            上架到市场
          </Text>
          <Text variant="caption" color="muted" style={styles.sheetHint}>
            通过后就出现在网页和 App 的市场里。之后随时可以下架。
          </Text>
          <TextInput
            value={title}
            onChangeText={setTitle}
            placeholder="表盘名称"
            placeholderTextColor={colors.muted2}
            style={styles.input}
          />
          <TextInput
            value={description}
            onChangeText={setDescription}
            placeholder="一句话介绍（至少 5 个字）"
            placeholderTextColor={colors.muted2}
            multiline
            style={[styles.input, styles.inputArea]}
          />
          <Button label={submitting ? '正在提交…' : '提交审核'} loading={submitting} disabled={submitting} onPress={() => void submit()} full />
        </View>
      </Sheet>
      <ResubmitDraftSheet target={resubmitTarget} onClose={() => setResubmitTarget(null)} />
    </View>
  );
}

function Stat({label, value}: {label: string; value: string}) {
  return (
    <View style={styles.stat}>
      <Text variant="caption" weight="700">
        {value}
      </Text>
      <Text variant="label" color="muted2">
        {label}
      </Text>
    </View>
  );
}

function Action({
  label,
  onPress,
  primary,
  danger,
  disabled,
}: {
  label: string;
  onPress: () => void;
  primary?: boolean;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      scaleTo={0.96}
      style={[styles.action, primary && styles.actionPrimary, danger && styles.actionDanger, disabled && styles.actionOff]}>
      <Text variant="caption" weight="600" color={primary ? 'onAccent' : danger ? 'err' : 'text'}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.l,
    paddingBottom: space.s,
  },
  circle: {width: 40, height: 40, alignItems: 'center', justifyContent: 'center'},
  title: {flex: 1, textAlign: 'center'},
  body: {padding: space.screenPadding, paddingBottom: 40},
  summary: {marginBottom: space.m, lineHeight: 18},
  filters: {gap: space.s, paddingBottom: space.m},
  filter: {
    paddingHorizontal: space.m,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.panel2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  filterOn: {backgroundColor: colors.accent, borderColor: colors.accent},
  card: {
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    padding: space.m,
    marginBottom: space.m,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  cardOff: {opacity: 0.86},
  top: {flexDirection: 'row', alignItems: 'center'},
  cover: {
    width: 58,
    height: 58,
    borderRadius: radius.md,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.panel2,
  },
  coverImg: {width: '100%', height: '100%'},
  meta: {flex: 1, marginHorizontal: space.m, minWidth: 0},
  sub: {marginTop: 3},
  stats: {
    flexDirection: 'row',
    marginTop: space.m,
    paddingTop: space.m,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
  },
  stat: {flex: 1, alignItems: 'center'},
  actions: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s, marginTop: space.m},
  action: {
    paddingHorizontal: space.m,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.panel2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line2,
  },
  actionPrimary: {backgroundColor: colors.accent, borderColor: colors.accent},
  actionDanger: {backgroundColor: 'transparent'},
  actionOff: {opacity: 0.5},
  footSpace: {height: 12},
  sheet: {paddingHorizontal: space.xl, paddingTop: space.l, paddingBottom: space.xl},
  sheetHint: {marginTop: 4, marginBottom: space.m, lineHeight: 18},
  input: {
    height: 46,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    paddingHorizontal: space.m,
    color: colors.text,
    marginBottom: space.s,
  },
  inputArea: {height: 92, paddingTop: space.m, textAlignVertical: 'top'},
});
