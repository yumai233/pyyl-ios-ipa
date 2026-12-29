import {PageHeader} from '../../ui/PageHeader';
import React, {useCallback, useState} from 'react';
import {ScrollView, StyleSheet, TextInput, View} from 'react-native';
import {useFocusEffect} from '@react-navigation/native';
import {useSafeNavigation as useNavigation} from '../../app/navigation/useSafeNavigation';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, space} from '../../design/tokens';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Icon} from '../../ui/Icon';
import {SpinningAvatar} from '../../ui/Avatar';
import {Button} from '../../ui/Button';
import {Skeleton} from '../../ui/Skeleton';
import {EmptyState} from '../../ui/EmptyState';
import {openLoginPrompt} from '../../app/loginPrompt';
import {accountCall} from '../../web/account/client';
import {useAccount} from '../../app/providers/AccountProvider';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;

type AuthorProfile = {
  name: string;
  slug: string;
  uid: number | null;
  avatarUrl: string;
  bio: string;
  verified: boolean;
  verifiedNote: string;
  links: {type: string; url: string}[];
};

/**
 * 我的作者主页 —— 与网页「我的 → 我的作者主页」同一个入口。
 * 只读接口 `/api/account/author-profile`；审核中 / 被退回都如实显示，不伪造主页。
 */
import {useSafeAreaInsets} from 'react-native-safe-area-context';
export function AuthorHomeScreen() {
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const account = useAccount();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [profile, setProfile] = useState<AuthorProfile | null>(null);
  const [reviewStatus, setReviewStatus] = useState('none');
  const [reviewNote, setReviewNote] = useState('');
  const [message, setMessage] = useState('');
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState('');
  const [editBio, setEditBio] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    if (!account.user) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await accountCall('GET', '/api/account/author-profile');
      if (res.status !== 200 || res.body?.ok !== true) {
        throw new Error(String(res.body?.message || '读取作者资料失败'));
      }
      const p = res.body.profile as AuthorProfile | null;
      /* 头像地址带 v 参数仍可能撞同秒缓存，补一次 _t 保证作者主页刷新后立刻换图。 */
      if (p && p.avatarUrl && /\/api\/public\/author-avatar/.test(p.avatarUrl)) {
        p.avatarUrl = `${p.avatarUrl}${p.avatarUrl.includes('?') ? '&' : '?'}_t=${Date.now()}`;
      }
      setProfile(p);
      setReviewStatus(String(res.body.reviewStatus || 'none'));
      setReviewNote(String(res.body.reviewNote || ''));
      setMessage(String(res.body.message || ''));
      setEditName(String(p?.name || account.user?.displayName || ''));
      setEditBio(String(p?.bio || ''));
    } catch (e) {
      setError(e instanceof Error ? e.message : '读取失败');
    } finally {
      setLoading(false);
    }
  }, [account.user]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const name = profile?.name || account.user?.displayName || '未登录';
  const handle = account.user?.handle || '';
  const avatarUri = profile?.avatarUrl
    ? /^https?:\/\//i.test(profile.avatarUrl)
      ? profile.avatarUrl
      : `https://pyyl.club${profile.avatarUrl.startsWith('/') ? '' : '/'}${profile.avatarUrl}`
    : undefined;

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <PageHeader title="我的作者主页" onBack={() => nav.goBack()} />

      {!account.user ? (
        <EmptyState
          title="还没有登录"
          body="作者主页需要登录引力号。"
          actionLabel="登录引力号"
          onAction={() => openLoginPrompt('作者主页需要登录引力号')}
        />
      ) : loading ? (
        <View style={styles.body}>
          <View style={styles.card}>
            <Skeleton width={64} height={64} style={{borderRadius: 32}} />
            <Skeleton width={'55%'} height={18} style={styles.gapTop} />
            <Skeleton width={'80%'} height={14} style={styles.gapTop} />
          </View>
        </View>
      ) : error ? (
        <EmptyState title="读取失败" body={error} actionLabel="重试" onAction={() => void load()} />
      ) : (
        <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
          <View style={styles.card}>
            <View style={styles.identity}>
              <SpinningAvatar name={name} size={64} uri={avatarUri} />
              <View style={styles.identityMeta}>
                <View style={styles.nameRow}>
                  <Text variant="headline" weight="700" numberOfLines={1} style={styles.name}>
                    {name}
                  </Text>
                  {profile?.verified ? (
                    <Text variant="label" color="ok" weight="700">
                      已认证
                    </Text>
                  ) : null}
                </View>
                {handle ? (
                  <Text variant="caption" color="muted" style={styles.gapTop}>
                    @{handle}
                    {profile?.uid ? ` · UID ${profile.uid}` : ''}
                  </Text>
                ) : null}
                {profile?.verifiedNote ? (
                  <Text variant="label" color="muted2" style={styles.gapTop}>
                    {profile.verifiedNote}
                  </Text>
                ) : null}
              </View>
            </View>

            {profile?.bio ? (
              <Text variant="caption" color="muted" style={styles.bio}>
                {profile.bio}
              </Text>
            ) : (
              <Text variant="caption" color="muted2" style={styles.bio}>
                还没有填写作者简介。作者主页会显示名字、头像、简介和你公开的作品。
              </Text>
            )}

            {profile?.links?.length ? (
              <View style={styles.links}>
                {profile.links.map((link, i) => (
                  <View key={`${link.url}-${i}`} style={styles.linkPill}>
                    <Icon name="forward" size={14} color="accent" />
                    <Text variant="label" color="accent" weight="600" numberOfLines={1} style={styles.linkText}>
                      {link.type || '链接'}
                    </Text>
                  </View>
                ))}
              </View>
            ) : null}

            {editing ? (
              <View style={styles.editBox}>
                <Text variant="label" color="muted2">
                  作者名称
                </Text>
                <TextInput
                  value={editName}
                  onChangeText={setEditName}
                  placeholder="作者名称"
                  placeholderTextColor={colors.muted2}
                  style={styles.input}
                />
                <Text variant="label" color="muted2" style={styles.gapTop}>
                  作者简介
                </Text>
                <TextInput
                  value={editBio}
                  onChangeText={setEditBio}
                  placeholder="一句话介绍你自己"
                  placeholderTextColor={colors.muted2}
                  multiline
                  style={[styles.input, styles.inputArea]}
                />
                <Button
                  label={saving ? '保存中…' : '保存资料'}
                  size="small"
                  disabled={!editName.trim() || saving}
                  onPress={() => {
                    setSaving(true);
                    accountCall('POST', '/api/account/profile', {name: editName.trim(), bio: editBio.trim()})
                      .then(res => {
                        if (res.status !== 200 || res.body?.ok !== true) {
                          throw new Error(String(res.body?.message || '提交失败'));
                        }
                        if (res.body?.profile) account.applyProfile?.(res.body.profile as Record<string, unknown>);
                        setMessage(String(res.body?.message || '资料已更新。'));
                        setEditing(false);
                        void account.refresh();
                        void load();
                      })
                      .catch(e => setMessage(e instanceof Error ? e.message : '提交失败'))
                      .finally(() => setSaving(false));
                  }}
                />
              </View>
            ) : null}
          </View>

          {!profile ? (
            <View style={styles.card}>
              <Text variant="secondary" weight="600">
                {reviewStatus === 'pending' ? '作者资料审核中' : reviewStatus === 'rejected' ? '作者资料被退回' : '还没有作者主页'}
              </Text>
              <Text variant="caption" color="muted" style={styles.gapTop}>
                {message ||
                  (reviewStatus === 'rejected'
                    ? '按退回原因修改后可以重新提交。'
                    : '提交作者资料并通过审核后，这里会显示公开主页。')}
              </Text>
              {reviewNote ? (
                <Text variant="label" color="err" style={styles.gapTop}>
                  审核备注：{reviewNote}
                </Text>
              ) : null}
              <Button
                label={editing ? '收起编辑' : '填写作者资料'}
                variant="secondary"
                size="small"
                style={styles.gapTop}
                onPress={() => setEditing(v => !v)}
              />
            </View>
          ) : null}

          {profile ? (
            <Button
              label={editing ? '收起编辑' : '编辑作者资料'}
              variant="secondary"
              onPress={() => setEditing(v => !v)}
              full
              style={styles.gapTop}
            />
          ) : null}

          <Button
            label="管理我的表盘"
            variant="secondary"
            onPress={() => nav.navigate('Drafts')}
            full
            style={styles.gapTop}
          />
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  header: {height: 52, flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.l},
  back: {width: 36, height: 36, alignItems: 'center', justifyContent: 'center'},
  body: {padding: space.screenPadding, gap: space.m, paddingBottom: 48},
  card: {backgroundColor: colors.panel, borderRadius: radius.lg, padding: space.l, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line},
  identity: {flexDirection: 'row', alignItems: 'center'},
  identityMeta: {flex: 1, marginLeft: space.m, minWidth: 0},
  nameRow: {flexDirection: 'row', alignItems: 'center', gap: space.s},
  name: {flexShrink: 1},
  bio: {marginTop: space.m, lineHeight: 20},
  links: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s, marginTop: space.m},
  linkPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: space.m,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.accentSoft,
  },
  linkText: {maxWidth: 220},
  editBox: {marginTop: space.l, paddingTop: space.m, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line},
  input: {
    marginTop: 6,
    minHeight: 42,
    borderRadius: 12,
    backgroundColor: colors.panel2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line2,
    paddingHorizontal: space.m,
    paddingVertical: space.s,
    color: colors.text,
  },
  inputArea: {minHeight: 88, textAlignVertical: 'top'},
  gapTop: {marginTop: space.s},
});
