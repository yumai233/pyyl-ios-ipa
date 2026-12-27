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

export type FeedbackPackagePayload = {
  name?: string;
  design: Record<string, unknown>;
  manifest?: Record<string, unknown>;
  assets?: Record<string, string>;
  fonts?: {id: string; frames: {name: string; dataUrl: string}[]}[];
  previewPng?: string;
  sourceFiles?: {name: string; dataUrl: string}[];
  /** FX-2707：编译后的 COROS 表盘 ZIP（base64）——与网页同口径，高驰能读懂、能直接编译/安装。 */
  archiveBase64?: string;
  /** FX-2790：编辑器按目标屏真分辨率渲染的亮屏 / 息屏预览（data:image/png;base64,…）。 */
  previewBright?: string;
  previewAod?: string;
  /** FX-2790：完整诊断包（设备/系统/高驰 App/蓝牙/草稿/崩溃/当前编辑器状态等）。 */
  diagnostics?: Record<string, unknown>;
};

export type FeedbackSheetProps = {
  visible: boolean;
  onClose: () => void;
  /** FX-2704：提交反馈前先把当前草稿打成 ZIP 附到 Bug（后台可下载草稿包）。 */
  feedbackProvider?: () => FeedbackPackagePayload | null | Promise<FeedbackPackagePayload | null>;
};

export function FeedbackSheet({visible, onClose, feedbackProvider}: FeedbackSheetProps) {
  const [content, setContent] = useState('');
  const [images, setImages] = useState<string[]>([]);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');

  const uploadOne = async (asset: {base64?: string; type?: string; uri?: string}) => {
    const base64 = String(asset.base64 || '');
    if (!base64) throw new Error('这张图片读不到内容，请重选一张');
    const type = String(asset.type || 'image/png');
    const bytes = decodeBase64(base64);
    /* FX-2322：React Native 的 Blob 不支持 ArrayBuffer/Uint8Array（实测报
       「Creating blobs from 'ArrayBuffer' and 'ArrayBufferView' are not supported」）。
       改走 XMLHttpRequest.send(Uint8Array)：RN 原生网络层 convertRequestBody 会把它
       转成 base64 真字节发给服务端，不经过 Blob。 */
    return new Promise<string>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${API_BASE}/api/public/feedback/image`);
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
        reject(new Error(String(json.message || `上传失败（${xhr.status}）`)));
      };
      xhr.onerror = () => reject(new Error('网络错误，图片没传上去，请检查网络后重试'));
      xhr.ontimeout = () => reject(new Error('上传超时，请重试'));
      try {
        (xhr as unknown as {send: (body: Uint8Array) => void}).send(bytes);
      } catch (e) {
        reject(new Error(String((e as Error)?.message || e)));
      }
    });
  };

  /** FX-2790：把 dataURL 形式的内置预览图转成真字节上传，拿回 /feedback-media/… 地址。 */
  const uploadDataUrl = async (raw: unknown): Promise<string> => {
    const text = String(raw || '');
    const m = /^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i.exec(text);
    if (!m) return '';
    const type = `image/${m[1].toLowerCase() === 'jpg' ? 'jpeg' : m[1].toLowerCase()}`;
    return uploadOne({base64: m[2], type});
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
    setMessage('正在打包草稿并提交…');
    void (async () => {
      let attach = '';
      let attachName = '';
      let packageNote = '';
      let previewBright = '';
      let previewAod = '';
      let diagnostics: Record<string, unknown> | undefined;
      if (feedbackProvider) {
        try {
          const draft = await Promise.resolve(feedbackProvider());
          diagnostics = draft?.diagnostics;
          /* FX-2790：亮屏 / 息屏预览图随反馈上传到后台（上传失败不挡反馈）。 */
          if (draft?.previewBright) {
            try { previewBright = await uploadDataUrl(draft.previewBright); } catch { /* 忽略，继续 */ }
          }
          if (draft?.previewAod) {
            try { previewAod = await uploadDataUrl(draft.previewAod); } catch { /* 忽略，继续 */ }
          }
          /* FX-2707：首选上传编译后的 COROS 表盘 ZIP（与网页反馈包同一种文件，高驰能读懂、能编译）；
             没有编译包或上传失败时才退回旧的设计源包，不能挡反馈提交。 */
          const uploadSource = async () => {
            if (!draft || !draft.design || typeof draft.design !== 'object') return;
            const pkgRes = await accountCall(
              'POST',
              '/api/editor/feedback-package?for=editor',
              {
                name: String(draft.name || '草稿'),
                design: draft.design,
                ...(draft.manifest ? {manifest: draft.manifest} : null),
                ...(draft.assets && Object.keys(draft.assets).length ? {assets: draft.assets} : null),
                ...(Array.isArray(draft.fonts) && draft.fonts.length ? {fonts: draft.fonts} : null),
                ...(draft.previewPng ? {previewPng: draft.previewPng} : null),
                ...(Array.isArray(draft.sourceFiles) && draft.sourceFiles.length ? {sourceFiles: draft.sourceFiles} : null),
              },
              30000,
            );
            const pkg = pkgRes.body?.feedbackPackage as {ok?: boolean; file?: string; name?: string; message?: string} | undefined;
            if (pkgRes.status === 200 && pkg?.ok === true && pkg.file) {
              attach = String(pkg.file);
              attachName = String(pkg.name || draft.name || '草稿').replace(/\.zip$/i, '');
            } else {
              packageNote = String(pkg?.message || pkgRes.body?.message || pkgRes.error || '草稿包没打出来');
            }
          };
          const archiveBase64 = String(draft?.archiveBase64 || '').trim();
          if (draft && archiveBase64) {
            try {
              setMessage('正在上传可安装草稿包…');
              const pkgRes = await accountCall(
                'POST',
                '/api/editor/feedback-package?for=editor',
                {
                  name: String(draft.name || '草稿'),
                  kind: 'coros-archive',
                  archiveBase64,
                },
                90000,
              );
              const pkg = pkgRes.body?.feedbackPackage as {ok?: boolean; file?: string; name?: string; message?: string; kind?: string} | undefined;
              if (pkgRes.status === 200 && pkg?.ok === true && pkg.file) {
                attach = String(pkg.file);
                attachName = String(pkg.name || draft.name || '草稿').replace(/\.zip$/i, '');
              } else {
                packageNote = String(pkg?.message || pkgRes.body?.message || pkgRes.error || '表盘包没传上去');
              }
            } catch (error) {
              packageNote = String((error as Error)?.message || error || '表盘包上传失败');
            }
            if (!attach && draft.design) {
              try { await uploadSource(); } catch (error) {
                if (!packageNote) packageNote = String((error as Error)?.message || error || '草稿包上传失败');
              }
            }
          } else if (draft && draft.design && typeof draft.design === 'object') {
            await uploadSource();
          } else {
            packageNote = '草稿还没生成';
          }
        } catch (error) {
          packageNote = String((error as Error)?.message || error || '草稿包上传失败');
        }
      }
      setMessage(attach ? '正在提交（已附可安装表盘 ZIP）…' : '正在提交…');
      const res = await accountCall('POST', '/api/account/bugs', {
        content: text,
        images,
        source: 'editor',
        ...(attach ? {attach, attachName} : null),
        ...(previewBright ? {previewBright} : null),
        ...(previewAod ? {previewAod} : null),
        ...(diagnostics ? {diagnostics} : null),
      });
      if (res.status === 401) {
        openLoginPrompt('登录后才能提交 Bug（和主站同一个账号）');
        setMessage('请先登录引力号。');
        return;
      }
      if ((res.status !== 200 && res.status !== 201) || res.body?.ok === false) {
        setMessage(String(res.body?.message || res.error || '提交失败，稍后再试。'));
        return;
      }
      setContent('');
      setImages([]);
      const savedAttach = res.body?.attachFile || attach;
      setMessage(
        savedAttach
          ? '已提交（草稿 ZIP 已随 Bug 上传，后台可下载）。'
          : packageNote
            ? `已提交，但草稿包没有附上：${packageNote}`
            : '已提交。',
      );
      onClose();
    })()
      .catch(error => setMessage(String((error as Error).message ?? error ?? '提交失败，请检查网络后重试。')))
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
