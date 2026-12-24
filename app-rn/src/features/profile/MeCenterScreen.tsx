import {PageHeader} from '../../ui/PageHeader';
import React, {useCallback, useEffect, useState} from 'react';
import {ScrollView, StyleSheet, TextInput, View} from 'react-native';
import {useSafeNavigation as useNavigation} from '../../app/navigation/useSafeNavigation';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, radius, space} from '../../design/tokens';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Button} from '../../ui/Button';
import {Avatar} from '../../ui/Avatar';
import {useToast} from '../../ui/Toast';
import {openLoginPrompt} from '../../app/loginPrompt';
import {launchImageLibrary} from 'react-native-image-picker';
import {accountCall} from '../../web/account/client';
import {useAccount} from '../../app/providers/AccountProvider';
import {photoDataUrl} from '../editor/panels/photoData';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;

function avatarMime(type?: string): string {
  const t = String(type || '').toLowerCase();
  if (t === 'image/png') return 'image/png';
  if (t === 'image/webp') return 'image/webp';
  if (t === 'image/gif') return 'image/gif';
  return 'image/jpeg';
}

/** 「账号资料」：头像、昵称、简介、密码、退出（与网页端同一套账号接口）。 */
export function MeCenterScreen() {
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const toast = useToast();
  const account = useAccount();
  const [name, setName] = useState('');
  const [bio, setBio] = useState('');
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [oldPwd, setOldPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [pwdStep, setPwdStep] = useState<'old' | 'new'>('old');
  const [changingPwd, setChangingPwd] = useState(false);
  const [saving, setSaving] = useState(false);

  /* 账号资料回来/刷新后把当前昵称与简介填进输入框，用户可以直接改，不是空白框。 */
  useEffect(() => {
    setName(account.user?.displayName || '');
    setBio(account.user?.bio || '');
  }, [account.user?.displayName, account.user?.bio]);

  const pickAvatar = useCallback(async () => {
    if (uploadingAvatar) return;
    try {
      const result = await launchImageLibrary({
        mediaType: 'photo',
        selectionLimit: 1,
        maxWidth: 256,
        maxHeight: 256,
        quality: 0.8,
        includeBase64: true,
      });
      if (result.didCancel) return;
      if (result.errorCode) throw new Error(result.errorMessage || '没有打开相册，请检查相册权限');
      const asset = result.assets?.[0];
      if (!asset) throw new Error('没有选中图片');
      /* 先走原生优化（HEIC → PNG/JPEG、修正方向、压到 256）；过大再回退选图器压好的 base64。 */
      let data = await photoDataUrl(asset, 'icon').catch(() => '');
      if (!data || data.length > 350_000) {
        const b64 = String(asset.base64 || '');
        if (!b64) throw new Error('没有读到图片内容，请换一张 JPG / PNG 再试');
        data = `data:${avatarMime(asset.type)};base64,${b64}`;
      }
      setUploadingAvatar(true);
      const r = await accountCall('POST', '/api/account/avatar', {data}, 30000);
      if (r.status !== 200 || r.body?.ok !== true) {
        throw new Error(String(r.body?.message || '上传失败'));
      }
      toast.show(String(r.body?.message || '头像已更新'), 'ok');
      await account.refresh();
    } catch (e) {
      toast.show(e instanceof Error ? e.message : '头像上传失败，请重试', 'err');
    } finally {
      setUploadingAvatar(false);
    }
  }, [account, toast, uploadingAvatar]);

  const saveProfile = useCallback(() => {
    if (!account.user || saving) return;
    const nextName = name.trim();
    const nextBio = bio.trim();
    if (!nextName) {
      toast.show('昵称不能为空', 'err');
      return;
    }
    if (nextName === (account.user.displayName || '') && nextBio === (account.user.bio || '')) {
      toast.show('昵称和简介没有改动', 'normal');
      return;
    }
    setSaving(true);
    accountCall('POST', '/api/account/profile', {name: nextName, bio: nextBio}, 30000)
      .then(async res => {
        if (res.status !== 200 || res.body?.ok !== true) {
          throw new Error(String(res.body?.message || '提交失败'));
        }
        toast.show(String(res.body?.message || '资料已更新'), 'ok');
        await account.refresh();
      })
      .catch(e => toast.show(e instanceof Error ? e.message : '提交失败', 'err'))
      .finally(() => setSaving(false));
  }, [account, bio, name, saving, toast]);

  const dirty =
    !!account.user &&
    (name.trim() !== (account.user.displayName || '') || bio.trim() !== (account.user.bio || ''));

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <PageHeader title="账号资料" onBack={() => nav.goBack()} />

      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        {!account.user ? (
          <View style={styles.card}>
            <Text variant="secondary" weight="600">
              还没有登录
            </Text>
            <Text variant="caption" color="muted" style={styles.gapTop}>
              账号资料需要登录引力号。
            </Text>
            <Button label="登录引力号" onPress={() => openLoginPrompt('账号资料需要登录引力号')} full />
          </View>
        ) : (
          <>
            <View style={styles.card}>
              <View style={styles.profileRow}>
                <Avatar name={account.user.displayName} uri={account.user.avatarUrl || undefined} size={64} />
                <View style={styles.profileMeta}>
                  <Text variant="secondary" weight="700" numberOfLines={1}>
                    {account.user.displayName}
                  </Text>
                  <Text variant="caption" color="muted" numberOfLines={1} style={{marginTop: 4}}>
                    @{account.user.handle}
                    {account.user.regNo ? ` · 第 ${account.user.regNo} 位注册` : ''}
                  </Text>
                  <Button
                    label={uploadingAvatar ? '正在上传…' : '更换头像'}
                    variant="secondary"
                    size="small"
                    loading={uploadingAvatar}
                    disabled={uploadingAvatar}
                    style={{marginTop: 10, alignSelf: 'flex-start'}}
                    onPress={() => void pickAvatar()}
                  />
                </View>
              </View>
              <Text variant="label" color="muted2" style={styles.gapTop}>
                支持 JPG / PNG / WebP，会自动裁成头像尺寸并立即生效。
              </Text>
            </View>

            <View style={styles.card}>
              <View style={styles.cardTitleRow}>
                <Text variant="caption" weight="600">
                  昵称与简介
                </Text>
                <Text variant="label" color="muted2">
                  {name.trim().length}/40
                </Text>
              </View>
              <Text variant="label" color="muted2" style={styles.gapTop}>
                昵称全站唯一，修改后立即生效。
              </Text>
              <TextInput
                value={name}
                onChangeText={setName}
                placeholder="你的昵称"
                placeholderTextColor={colors.muted2}
                maxLength={40}
                returnKeyType="done"
                style={[styles.input, styles.gapTop]}
              />
              <TextInput
                value={bio}
                onChangeText={setBio}
                placeholder="个人简介（可选，最多 300 字）"
                placeholderTextColor={colors.muted2}
                maxLength={300}
                multiline
                style={[styles.input, styles.bioInput, styles.gapTop]}
              />
              <Button
                label={saving ? '保存中…' : '保存资料'}
                size="small"
                loading={saving}
                disabled={!dirty || saving || !name.trim()}
                onPress={saveProfile}
                style={styles.gapTop}
              />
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
                label={pwdStep === 'old' ? '下一步' : changingPwd ? '提交中…' : '更新密码（其他设备会退出）'}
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

            <Button
              label="退出引力号"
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
  body: {padding: space.screenPadding, gap: space.m, paddingBottom: 96},
  card: {backgroundColor: colors.panel, borderRadius: radius.lg, padding: space.l, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line},
  profileRow: {flexDirection: 'row', alignItems: 'center'},
  profileMeta: {flex: 1, marginLeft: space.m},
  cardTitleRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  gapTop: {marginTop: space.s},
  input: {
    minHeight: 40,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    paddingHorizontal: space.m,
    paddingVertical: 9,
    color: colors.text,
    borderWidth: 1,
    borderColor: colors.line2,
  },
  bioInput: {minHeight: 82, textAlignVertical: 'top'},
});