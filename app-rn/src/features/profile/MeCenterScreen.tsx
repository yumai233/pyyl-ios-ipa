import React, {useCallback, useState} from 'react';
import {ScrollView, StyleSheet, TextInput, View} from 'react-native';
import {useFocusEffect, useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, space} from '../../design/tokens';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Icon} from '../../ui/Icon';
import {Button} from '../../ui/Button';
import {Divider} from '../../ui/Divider';
import {Skeleton} from '../../ui/Skeleton';
import {useToast} from '../../ui/Toast';
import {launchImageLibrary} from 'react-native-image-picker';
import {accountCall} from '../../web/account/client';
import {useAccount} from '../../app/providers/AccountProvider';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;
type Item = {id: string; title: string; meta: string};

function pickArray(body: Record<string, unknown>, keys: string[]): unknown[] {
  for (const key of keys) {
    const v = body[key];
    if (Array.isArray(v)) return v;
  }
  return [];
}

function toItem(raw: unknown, i: number): Item {
  const o = (raw ?? {}) as Record<string, unknown>;
  const title = String(o.title ?? o.name ?? o.content ?? o.designKey ?? o.handle ?? o.id ?? `条目 ${i + 1}`);
  const metaParts = [o.status, o.fixStatusLabel ?? o.fixStatus, o.reviewNote, o.createdAt ? String(o.createdAt).slice(0, 10) : '']
    .map(x => (x == null ? '' : String(x)))
    .filter(Boolean);
  return {id: String(o.id ?? o.key ?? i), title, meta: metaParts.join(' · ')};
}

function Section({title, items, empty}: {title: string; items: Item[]; empty: string}) {
  return (
    <View style={styles.card}>
      <View style={styles.cardHead}>
        <Text variant="caption" weight="600">
          {title}
        </Text>
        <Text variant="label" color="muted2">
          {items.length}
        </Text>
      </View>
      {items.length ? (
        items.slice(0, 8).map((it, i) => (
          <View key={it.id}>
            {i > 0 ? <Divider /> : null}
            <View style={styles.row}>
              <Text variant="caption" numberOfLines={1} style={styles.rowTitle}>
                {it.title}
              </Text>
              {it.meta ? (
                <Text variant="label" color="muted2" style={styles.rowMeta}>
                  {it.meta}
                </Text>
              ) : null}
            </View>
          </View>
        ))
      ) : (
        <Text variant="label" color="muted2">
          {empty}
        </Text>
      )}
    </View>
  );
}

/** 原生「个人中心」：账号资料、我的提交/作品/云收藏/登录设备。 */
import {useSafeAreaInsets} from 'react-native-safe-area-context';
export function MeCenterScreen() {
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const toast = useToast();
  const account = useAccount();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [subs, setSubs] = useState<Item[]>([]);
  const [works, setWorks] = useState<Item[]>([]);
  const [favs, setFavs] = useState<Item[]>([]);
  const [sessions, setSessions] = useState<Item[]>([]);
  const [name, setName] = useState('');
  const [oldPwd, setOldPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [pwdStep, setPwdStep] = useState<'old' | 'new'>('old');
  const [changingPwd, setChangingPwd] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    if (!account.user) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [subRes, workRes, favRes, sesRes] = await Promise.all([
        accountCall('GET', '/api/account/submissions'),
        accountCall('GET', '/api/account/works'),
        accountCall('GET', '/api/account/favorites'),
        accountCall('GET', '/api/account/sessions'),
      ]);
      setSubs(pickArray(subRes.body, ['submissions']).map(toItem));
      setWorks(pickArray(workRes.body, ['works', 'items', 'faces']).map(toItem));
      setFavs(pickArray(favRes.body, ['favorites', 'items']).map(toItem));
      setSessions(pickArray(sesRes.body, ['sessions', 'items']).map(toItem));
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [account.user]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const saveName = () => {
    if (!name.trim()) return;
    setSaving(true);
    accountCall('POST', '/api/account/profile', {name: name.trim()})
      .then(res => {
        if (res.status !== 200 || res.body?.ok !== true) {
          throw new Error(String(res.body?.message || '提交失败'));
        }
        toast.show(String(res.body?.message || '已提交审核'), 'ok');
        setName('');
        void account.refresh();
      })
      .catch(e => toast.show(e instanceof Error ? e.message : '提交失败', 'err'))
      .finally(() => setSaving(false));
  };

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()} accessibilityLabel="返回" scaleTo={0.9} style={styles.back}>
          <Icon name="back" size={20} color="text" />
        </Pressable>
        <Text variant="headline" weight="700">
          个人中心
        </Text>
        <View style={styles.back} />
      </View>

      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        {!account.user ? (
          <View style={styles.card}>
            <Text variant="secondary" weight="600">
              还没有登录
            </Text>
            <Text variant="caption" color="muted" style={styles.gapTop}>
              个人中心需要网页账号。回到「我的」页点登录。
            </Text>
            <Button label="去登录" onPress={() => nav.goBack()} full />
          </View>
        ) : (
          <>
            <View style={styles.card}>
              <Text variant="secondary" weight="600">
                {account.user.displayName}
              </Text>
              <Text variant="caption" color="muted" style={styles.gapTop}>
                @{account.user.handle}
                {account.user.uid ? ` · UID ${account.user.uid}` : ''}
                {account.user.regNo ? ` · 第 ${account.user.regNo} 位注册` : ''}
              </Text>
              {account.user.email ? (
                <Text variant="label" color="muted2" style={styles.gapTop}>
                  {account.user.email}
                  {account.user.emailVerified ? ' · ✓ 已验证' : ' · 未验证'}
                </Text>
              ) : null}
              <Button
                label="更换头像（提交审核）"
                variant="secondary"
                size="small"
                style={styles.gapTop}
                onPress={() =>
                  launchImageLibrary(
                    {mediaType: 'photo', maxWidth: 256, maxHeight: 256, includeBase64: true, quality: 0.9},
                    res => {
                      const asset = res.assets?.[0];
                      if (!asset?.base64) return;
                      const data = `data:${asset.type || 'image/jpeg'};base64,${asset.base64}`;
                      accountCall('POST', '/api/account/avatar', {data})
                        .then(r => {
                          if (r.status !== 200 || r.body?.ok !== true) {
                            throw new Error(String(r.body?.message || '上传失败'));
                          }
                          toast.show(String(r.body?.message || '头像已提交审核'), 'ok');
                          void account.refresh();
                        })
                        .catch(e => toast.show(e instanceof Error ? e.message : '上传失败', 'err'));
                    },
                  )
                }
              />
              {account.user.authorReview ? (
                <Text variant="label" color="muted2" style={styles.gapTop}>
                  作者资料：{account.user.authorReview.status || '—'}
                  {account.user.authorReview.note ? ` · ${account.user.authorReview.note}` : ''}
                </Text>
              ) : null}
            </View>

            <View style={styles.card}>
              <Text variant="caption" weight="600">
                修改昵称
              </Text>
              <Text variant="label" color="muted2" style={styles.gapTop}>
                网页端规则：改名会提交作者资料审核，审核期间继续显示旧名字。
              </Text>
              <View style={styles.nameRow}>
                <TextInput
                  value={name}
                  onChangeText={setName}
                  placeholder={account.user.displayName}
                  placeholderTextColor={colors.muted2}
                  style={styles.input}
                />
                <Button
                  label={saving ? '提交中…' : '提交'}
                  size="small"
                  disabled={!name.trim() || saving}
                  onPress={saveName}
                />
              </View>
            </View>

            <View style={styles.card}>
              <Text variant="caption" weight="600">
                修改密码
              </Text>
              {/* iOS 26：同一个屏幕挂两个 secureTextEntry，点非密码输入框会崩（RN #54658）。
                  这里做成两步，屏幕上永远只有一个密码框。 */}
              {pwdStep === 'old' ? (
                <TextInput
                  value={oldPwd}
                  onChangeText={setOldPwd}
                  placeholder="当前密码"
                  placeholderTextColor={colors.muted2}
                  secureTextEntry
                  textContentType="oneTimeCode"
                  autoComplete="off"
                  style={[styles.input, styles.gapTop]}
                />
              ) : (
                <>
                  <TextInput
                    value={newPwd}
                    onChangeText={setNewPwd}
                    placeholder="新密码（至少 8 位）"
                    placeholderTextColor={colors.muted2}
                    secureTextEntry
                    textContentType="oneTimeCode"
                    autoComplete="off"
                    style={[styles.input, styles.gapTop]}
                  />
                  <Pressable
                    onPress={() => {
                      setPwdStep('old');
                      setOldPwd('');
                      setNewPwd('');
                    }}
                    scaleTo={0.97}
                    style={styles.gapTop}>
                    <Text variant="label" color="muted2">
                      重新输入当前密码
                    </Text>
                  </Pressable>
                </>
              )}
              <Button
                label={
                  pwdStep === 'old' ? '下一步' : changingPwd ? '提交中…' : '更新密码（其他设备会退出）'
                }
                variant="secondary"
                size="small"
                disabled={changingPwd || (pwdStep === 'old' ? !oldPwd : newPwd.length < 8)}
                onPress={() => {
                  if (pwdStep === 'old') {
                    setPwdStep('new');
                    return;
                  }
                  setChangingPwd(true);
                  accountCall('POST', '/api/account/password', {oldPassword: oldPwd, newPassword: newPwd})
                    .then(res => {
                      if (res.status !== 200 || res.body?.ok !== true) {
                        throw new Error(String(res.body?.message || '修改失败'));
                      }
                      toast.show(String(res.body?.message || '密码已更新'), 'ok');
                      setOldPwd('');
                      setNewPwd('');
                      setPwdStep('old');
                    })
                    .catch(e => toast.show(e instanceof Error ? e.message : '修改失败', 'err'))
                    .finally(() => setChangingPwd(false));
                }}
                style={styles.gapTop}
              />
            </View>

            {loading ? (
              <View style={styles.card}>
                <Skeleton height={16} width={'40%'} />
                <Skeleton height={40} style={styles.gapTop} />
              </View>
            ) : error ? (
              <View style={styles.card}>
                <Text variant="caption" color="err">
                  {error}
                </Text>
                <Button label="重试" variant="secondary" size="small" onPress={() => void load()} style={styles.gapTop} />
              </View>
            ) : (
              <>
                <Section title="我的提交" items={subs} empty="还没有投稿记录" />
                <Section title="我的作品" items={works} empty="还没有上架作品" />
                <Section title="云收藏" items={favs} empty="还没有云端收藏" />
                <View style={styles.card}>
                  <View style={styles.cardHead}>
                    <Text variant="caption" weight="600">
                      登录设备
                    </Text>
                    <Text variant="label" color="muted2">
                      {sessions.length}
                    </Text>
                  </View>
                  {sessions.length ? (
                    sessions.map((s, i) => (
                      <View key={s.id}>
                        {i > 0 ? <Divider /> : null}
                        <View style={styles.row}>
                          <View style={styles.rowTitle}>
                            <Text variant="caption" numberOfLines={1}>
                              {s.title}
                            </Text>
                            {s.meta ? (
                              <Text variant="label" color="muted2">
                                {s.meta}
                              </Text>
                            ) : null}
                          </View>
                          <Button
                            label="退出"
                            variant="ghost"
                            size="small"
                            onPress={() => {
                              accountCall('POST', '/api/account/sessions/revoke', {id: s.id})
                                .then(() => {
                                  toast.show('已退出该设备', 'ok');
                                  void load();
                                })
                                .catch(() => toast.show('操作失败', 'err'));
                            }}
                          />
                        </View>
                      </View>
                    ))
                  ) : (
                    <Text variant="label" color="muted2">
                      没有其他登录设备
                    </Text>
                  )}
                </View>
              </>
            )}

            <Button
              label="退出网页账号"
              variant="danger"
              onPress={() => {
                void account.logout().then(() => {
                  toast.show('已退出', 'ok');
                  nav.goBack();
                });
              }}
              full
            />
          </>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  header: {height: 52, flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.l},
  back: {width: 36, height: 36, alignItems: 'center', justifyContent: 'center'},
  body: {padding: space.screenPadding, gap: space.m, paddingBottom: 96},
  card: {backgroundColor: colors.panel, borderRadius: radius.lg, padding: space.l},
  cardHead: {flexDirection: 'row', justifyContent: 'space-between', marginBottom: space.s},
  row: {flexDirection: 'row', alignItems: 'center', paddingVertical: space.s},
  rowTitle: {flex: 1, marginRight: space.m},
  rowMeta: {maxWidth: 120},
  gapTop: {marginTop: space.s},
  nameRow: {flexDirection: 'row', alignItems: 'center', gap: space.s, marginTop: space.s},
  input: {
    flex: 1,
    height: 40,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    paddingHorizontal: space.m,
    color: colors.text,
    borderWidth: 1,
    borderColor: colors.line2,
  },
});
