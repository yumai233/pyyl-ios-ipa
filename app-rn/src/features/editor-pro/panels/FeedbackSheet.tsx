/**
 * FeedbackSheet.tsx —— 顶栏「反馈 Bug」（与网页同一个收件箱）
 *
 * 站长 2026-12-14（网页截图顶栏）：反馈 Bug 要能提交到共创中心的 Bug 页。
 * 口径与网页一致：登录后才可提交；描述 ≥2 字；**必须带 1 张图**（source=editor）。
 * 图片走 `/api/public/feedback/image`（原图字节），文字走 `/api/account/bugs`。
 */
import React, {useState} from 'react';
import {Image, ScrollView, StyleSheet, TextInput, View} from 'react-native';
import {launchImageLibrary} from 'react-native-image-picker';
import {colors, radius, space} from '../../../design/tokens';
import {Text} from '../../../ui/Text';
import {Button} from '../../../ui/Button';
import {Pressable} from '../../../ui/Pressable';
import {Sheet} from '../../../ui/Sheet';
import {accountCall} from '../../../web/account/client';
import {decodeBase64} from '../../../data/local/base64';
import {API_BASE} from '../../../data/remote/RemoteMarketRepository';
import {openLoginPrompt} from '../../../app/loginPrompt';

export function FeedbackSheet({visible, onClose}: {visible: boolean; onClose: () => void}) {
  const [content, setContent] = useState('');
  const [images, setImages] = useState<string[]>([]);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');

  const uploadOne = async (asset: {base64?: string; type?: string; uri?: string}) => {
    const base64 = String(asset.base64 || '');
    if (!base64) return '';
    const type = String(asset.type || 'image/png');
    const bytes = decodeBase64(base64);
    const blob = new Blob([bytes as any], {type} as any);
    const res = await fetch(`${API_BASE}/api/public/feedback/image`, {
      method: 'POST',
      headers: {'Content-Type': type, 'X-App-Client': 'pyyl-app'},
      body: blob,
    });
    const json = (await res.json().catch(() => ({}))) as {url?: string; message?: string};
    if (res.status !== 201 || !json.url) {
      throw new Error(String(json.message || `上传失败（${res.status}）`));
    }
    return String(json.url);
  };

  const pick = () => {
    void launchImageLibrary({mediaType: 'photo', selectionLimit: 1, includeBase64: true}, response => {
      const asset = response.assets?.[0];
      if (!asset?.base64) return;
      setBusy('image');
      setMessage('正在上传截图…');
      void uploadOne(asset)
        .then(url => {
          setImages(list => [...list, url]);
          setMessage('');
        })
        .catch(error => setMessage(String((error as Error).message ?? error)))
        .finally(() => setBusy(''));
    });
  };

  const submit = () => {
    const text = content.trim();
    if (images.length < 1) {
      setMessage('请先添加 1 张截图（编辑器反馈必须带图）。');
      return;
    }
    if (text.length < 2) {
      setMessage('描述太短了，至少写两个字。');
      return;
    }
    setBusy('send');
    setMessage('正在提交…');
    void accountCall('POST', '/api/account/bugs', {content: text, images, source: 'editor'})
      .then(res => {
        if (res.status === 401) {
          openLoginPrompt('登录后才能提交 Bug（和主站同一个账号）');
          setMessage('请先登录引力号。');
          return;
        }
        if (res.status !== 200 || res.body?.ok !== true) {
          setMessage(String(res.body?.message || '提交失败，稍后再试。'));
          return;
        }
        setContent('');
        setImages([]);
        setMessage('已提交，审核通过后会在「共创中心 · Bug」出现。');
        onClose();
      })
      .catch(error => setMessage(String((error as Error).message ?? error)))
      .finally(() => setBusy(''));
  };

  return (
    <Sheet visible={visible} onClose={onClose} heightRatio={0.72} expandable>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text variant="headline" weight="800">反馈 Bug</Text>
        <Text variant="label" color="muted2">
          在编辑器里遇到的问题写在这里；提交后归到共创中心的 Bug 页（和主站同一个收件箱）。
        </Text>

        <TextInput
          value={content}
          onChangeText={setContent}
          placeholder="描述现象：做了什么操作、看到什么、期望是什么…"
          placeholderTextColor={colors.muted2}
          multiline
          style={styles.textarea}
          maxLength={3000}
        />

        <View style={styles.imageRow}>
          {images.map(url => (
            <Image key={url} source={{uri: url.startsWith('http') ? url : `${API_BASE}${url}`}} style={styles.thumb} />
          ))}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="添加图片"
            disabled={busy === 'image'}
            onPress={pick}
            style={styles.addImage}>
            <Text variant="label" color="muted2">{busy === 'image' ? '上传中…' : '＋ 添加图片'}</Text>
            <Text variant="label" color="muted2">必填 1 张</Text>
          </Pressable>
        </View>

        {message ? <Text variant="label" color="muted">{message}</Text> : null}

        <View style={styles.row}>
          <Button label="取消" variant="ghost" onPress={onClose} />
          <Button label={busy === 'send' ? '提交中…' : '提交 Bug'} onPress={submit} loading={busy === 'send'} />
        </View>
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  content: {paddingHorizontal: space.l, gap: space.s, paddingBottom: 40},
  textarea: {
    minHeight: 120,
    borderRadius: radius.md,
    backgroundColor: colors.sand,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: colors.text,
    fontSize: 14,
    textAlignVertical: 'top',
  },
  imageRow: {flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'center', paddingVertical: 4},
  thumb: {width: 64, height: 64, borderRadius: radius.md, backgroundColor: colors.sand},
  addImage: {
    width: 96,
    height: 64,
    borderRadius: radius.md,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.line,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  row: {flexDirection: 'row', justifyContent: 'flex-end', gap: space.s, paddingTop: 6},
});
