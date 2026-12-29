/**
 * DetailFeedbackSheet.tsx —— 表盘详情页「反馈 / 举报」（FX-2815）
 *
 * 反馈：必须填写 ≥10 字详细说明 + 至少 1 张「当前安装到手表上的实际照片」。
 * 举报：必须填写 ≥10 字详细说明，照片选填。
 * 图片上传走 `/api/public/work-feedback/image`（raw 字节，≤2MB），提交走 `/api/account/work-feedback`。
 */
import React, {useEffect, useState} from 'react';
import {Image, ScrollView, StyleSheet, TextInput, View} from 'react-native';
import {launchImageLibrary} from 'react-native-image-picker';
import {colors, radius, space} from '../../design/tokens';
import {Text} from '../../ui/Text';
import {Button} from '../../ui/Button';
import {Pressable} from '../../ui/Pressable';
import {Sheet} from '../../ui/Sheet';
import {accountCall} from '../../web/account/client';
import {decodeBase64} from '../../data/local/base64';
import {API_BASE} from '../../data/remote/RemoteMarketRepository';
import {openLoginPrompt} from '../../app/loginPrompt';

export type DetailFeedbackMode = 'feedback' | 'report' | null;

export type DetailFeedbackSheetProps = {
  visible: boolean;
  mode: DetailFeedbackMode;
  workKey: string;
  workName: string;
  model?: string;
  onClose: () => void;
  onSubmitted?: (message: string) => void;
};

export function DetailFeedbackSheet({
  visible,
  mode,
  workKey,
  workName,
  model,
  onClose,
  onSubmitted,
}: DetailFeedbackSheetProps) {
  const [content, setContent] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const isFb = mode !== 'report';
  const kindLabel = isFb ? '反馈' : '举报';

  useEffect(() => {
    if (!visible) return;
    setContent('');
    setImageUrl('');
    setMessage('');
    setBusy('');
  }, [visible, mode]);

  const uploadOne = async (asset: {base64?: string; type?: string}) => {
    const base64 = String(asset.base64 || '');
    if (!base64) throw new Error('这张照片读不到内容，请重选一张');
    const type = String(asset.type || 'image/jpeg');
    const bytes = decodeBase64(base64);
    if (bytes.length > 2 * 1024 * 1024) throw new Error('照片超过 2MB，请换一张小一点的照片');
    return new Promise<string>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${API_BASE}/api/public/work-feedback/image`);
      xhr.timeout = 30000;
      xhr.setRequestHeader('Content-Type', type);
      xhr.setRequestHeader('X-App-Client', 'pyyl-app');
      xhr.onload = () => {
        let json: {url?: string; message?: string} = {};
        try {
          json = JSON.parse(xhr.responseText || '{}') as {url?: string; message?: string};
        } catch {
          json = {};
        }
        if (xhr.status === 201 && json.url) {
          resolve(String(json.url));
          return;
        }
        reject(new Error(String(json.message || `照片上传失败（${xhr.status}）`)));
      };
      xhr.onerror = () => reject(new Error('网络错误，照片没传上去，请检查网络后重试'));
      xhr.ontimeout = () => reject(new Error('上传超时，请重试'));
      try {
        (xhr as unknown as {send: (body: Uint8Array) => void}).send(bytes);
      } catch (e) {
        reject(new Error(String((e as Error)?.message || e)));
      }
    });
  };

  const pick = () => {
    void launchImageLibrary(
      {
        mediaType: 'photo',
        selectionLimit: 1,
        includeBase64: true,
        maxWidth: 1600,
        maxHeight: 1600,
        quality: 0.8,
      },
      response => {
        const asset = response.assets?.[0];
        if (!asset?.base64) return;
        setBusy('image');
        setMessage('正在上传照片…');
        void uploadOne(asset)
          .then(url => {
            setImageUrl(url);
            setMessage('');
          })
          .catch(error => setMessage(String((error as Error).message ?? error)))
          .finally(() => setBusy(''));
      },
    );
  };

  const submit = () => {
    const text = content.trim();
    if (text.length < 10) {
      setMessage('请填写至少 10 个字的详细说明（哪里出了问题、什么机型、什么现象）。');
      return;
    }
    if (isFb && !imageUrl) {
      setMessage('反馈必须上传一张当前安装到手表上的实际照片。');
      return;
    }
    if (!workKey) {
      setMessage('缺少表盘标识，请返回后重新打开。');
      return;
    }
    setBusy('send');
    setMessage('正在提交…');
    void (async () => {
      try {
        const res = await accountCall('POST', '/api/account/work-feedback', {
          kind: isFb ? 'feedback' : 'report',
          key: workKey,
          content: text,
          images: imageUrl ? [imageUrl] : [],
          model: String(model || ''),
        });
        if (res.status === 401) {
          openLoginPrompt(`登录后才能提交${kindLabel}（和主站同一个账号）`);
          setMessage('请先登录引力号。');
          return;
        }
        if (res.status === 200 || res.status === 201) {
          const ok = res.body && typeof res.body === 'object' ? res.body.ok === true : false;
          if (ok) {
            const msg = isFb ? '反馈已提交，感谢你帮我们改进表盘' : '举报已提交，我们会尽快核查';
            setMessage('');
            onClose();
            onSubmitted?.(msg);
            return;
          }
        }
        setMessage(String(res.body?.message || res.body?.error || res.error || `提交失败（${res.status}）`));
      } catch (e) {
        setMessage(String((e as Error)?.message || e || '网络没通，请稍后再试。'));
      } finally {
        setBusy('');
      }
    })();
  };

  return (
    <Sheet visible={visible} onClose={onClose} heightRatio={0.72} expandable>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text variant="headline" weight="800">{kindLabel} · {workName || '这款表盘'}</Text>
        <Text variant="label" color="muted">
          {isFb
            ? '发现表盘显示有问题？请写清哪里不对、什么机型、什么现象，并上传一张当前安装到手表上的实际照片（必填）。'
            : '发现违规、抄袭或不适内容？请写清具体问题（至少 10 个字）。'}
        </Text>

        <TextInput
          value={content}
          onChangeText={setContent}
          placeholder={isFb ? '例如：Pace 4 上心率数字位置偏左，秒数显示重叠……' : '例如：该表盘疑似搬运他人作品，原链接……'}
          placeholderTextColor={colors.muted2}
          multiline
          style={styles.textarea}
          maxLength={2000}
        />

        <Text variant="label" weight="700" color="ink">
          {isFb ? '当前安装到手表上的实际照片（必填）' : '相关照片（选填）'}
        </Text>
        <View style={styles.imageRow}>
          {imageUrl ? (
            <View style={styles.previewWrap}>
              <Image source={{uri: imageUrl.startsWith('http') ? imageUrl : `${API_BASE}${imageUrl}`}} style={styles.thumb} />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="移除照片"
                onPress={() => setImageUrl('')}
                style={styles.removeBtn}>
                <Text variant="caption" weight="700" color="muted">移除</Text>
              </Pressable>
            </View>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="添加照片"
              disabled={busy === 'image'}
              onPress={pick}
              style={styles.addImage}>
              <Text variant="label" color="muted2">{busy === 'image' ? '上传中…' : '＋ 添加照片'}</Text>
              <Text variant="caption" color="muted2">{isFb ? '必填 1 张实拍' : '选填'}</Text>
            </Pressable>
          )}
        </View>

        {message ? <Text variant="label" color="muted">{message}</Text> : null}

        <View style={styles.row}>
          <Button label="取消" variant="ghost" onPress={onClose} />
          <Button
            label={busy === 'send' ? '提交中…' : `提交${kindLabel}`}
            onPress={submit}
            loading={busy === 'send'}
            disabled={busy === 'image'}
          />
        </View>
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  content: {paddingHorizontal: space.l, gap: space.s, paddingBottom: 40},
  textarea: {
    minHeight: 110,
    borderRadius: radius.md,
    backgroundColor: colors.sand,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: colors.text,
    fontSize: 14,
    textAlignVertical: 'top',
  },
  imageRow: {flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'center', paddingVertical: 4},
  previewWrap: {alignItems: 'center', gap: 4},
  thumb: {width: 88, height: 88, borderRadius: radius.md, backgroundColor: colors.sand},
  removeBtn: {paddingHorizontal: 10, paddingVertical: 2},
  addImage: {
    width: 120,
    height: 72,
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