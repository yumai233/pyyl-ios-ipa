import React, {useState} from 'react';
import {ScrollView, StyleSheet, TextInput, View} from 'react-native';
import {useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, radius, space} from '../../design/tokens';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Icon} from '../../ui/Icon';
import {Button} from '../../ui/Button';
import {useToast} from '../../ui/Toast';
import {openLoginPrompt} from '../../app/loginPrompt';
import {launchImageLibrary} from 'react-native-image-picker';
import {accountCall} from '../../web/account/client';
import {useAccount} from '../../app/providers/AccountProvider';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** 「账号资料」：只放头像、昵称、密码、退出。其它内容各有独立页面。 */
export function MeCenterScreen() {
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const toast = useToast();
  const account = useAccount();
  const [name, setName] = useState('');
  const [oldPwd, setOldPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [pwdStep, setPwdStep] = useState<'old' | 'new'>('old');
  const [changingPwd, setChangingPwd] = useState(false);
  const [saving, setSaving] = useState(false);

  const saveName = () => {
    if (!name.trim()) return;
    setSaving(true);
    accountCall('POST', '/api/account/profile', {name: name.trim()})
      .then(res => {
        if (res.status !== 200 || res.body?.ok !== true) {
          throw new Error(String(res.body?.message || '提交失败'));
        }
        toast.show(String(res.body?.message || '已更新'), 'ok');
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
          账号资料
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
              账号资料需要登录引力号。
            </Text>
            <Button label="登录引力号" onPress={() => openLoginPrompt('账号资料需要登录引力号')} full />
          </View>
        ) : (
          <>
            <View style={styles.card}>
              <Text variant="secondary" weight="600">
                {account.user.displayName}
              </Text>
              <Text variant="caption" color="muted" style={styles.gapTop}>
                @{account.user.handle}
                {account.user.regNo ? ` · 第 ${account.user.regNo} 位注册` : ''}
              </Text>
              <Button
                label="更换头像"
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
                          toast.show(String(r.body?.message || '头像已更新'), 'ok');
                          void account.refresh();
                        })
                        .catch(e => toast.show(e instanceof Error ? e.message : '上传失败', 'err'));
                    },
                  )
                }
              />
            </View>

            <View style={styles.card}>
              <Text variant="caption" weight="600">
                修改昵称
              </Text>
              <Text variant="label" color="muted2" style={styles.gapTop}>
                改名会立即生效；作者名称全站唯一。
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
  header: {height: 52, flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.l},
  back: {width: 36, height: 36, alignItems: 'center', justifyContent: 'center'},
  body: {padding: space.screenPadding, gap: space.m, paddingBottom: 96},
  card: {backgroundColor: colors.panel, borderRadius: radius.lg, padding: space.l},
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
