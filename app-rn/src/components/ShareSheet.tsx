import React, {useEffect, useState} from 'react';
import {Clipboard, Image, Linking, ScrollView, Share, StyleSheet, View} from 'react-native';
import {SvgXml} from 'react-native-svg';
import {colors, radius, space} from '../design/tokens';
import {API_BASE} from '../data/remote/RemoteMarketRepository';
import {Sheet} from '../ui/Sheet';
import {Text} from '../ui/Text';
import {Pressable} from '../ui/Pressable';
import {Button} from '../ui/Button';
import {Icon} from '../ui/Icon';
import {Skeleton} from '../ui/Skeleton';
import {useToast} from '../ui/Toast';

/**
 * ShareSheet —全 App 唯一分享面板（2026-12-16）。
 *
 * 站长口径：所有分享入口统一成「二维码 + 下方手机 App 图标/按钮，点击跳转对应 App 分享」。
 *   · 二维码与网页端共用 `/api/public/qr` 同一张码面；
 *   · 下方一排 App 按钮：微信 / 朋友圈 / QQ / 微博 / 系统分享；
 *   · 没有第三方 SDK 时，点击先把分享文案复制到剪贴板，再打开对应 App（去粘贴即可发送）；
 *     设备上没有该 App / 无法打开时，自动回退到系统分享面板（系统会列出可用的 App）；
 *   · 仍保留「一键分享 / 复制链接 / 在浏览器打开」三个既有动作。
 */
type TargetId = 'wechat' | 'moments' | 'qq' | 'weibo' | 'system';

type ShareTarget = {
  id: TargetId;
  label: string;
  mark: string;
  color: string;
  /** 对应 App 的 scheme；空串 = 直接走系统分享。 */
  scheme: string;
};

const TARGETS: ShareTarget[] = [
  {id: 'wechat', label: '微信', mark: '微', color: colors.shareWechat, scheme: 'weixin://'},
  {id: 'moments', label: '朋友圈', mark: '圈', color: colors.shareMoments, scheme: 'weixin://'},
  {id: 'qq', label: 'QQ', mark: 'Q', color: colors.shareQq, scheme: 'mqq://'},
  {id: 'weibo', label: '微博', mark: '博', color: colors.shareWeibo, scheme: 'sinaweibo://'},
  {id: 'system', label: '系统分享', mark: '⋯', color: colors.accent, scheme: ''},
];

function svgFromDataUri(uri: string): string {
  const text = String(uri || '');
  const comma = text.indexOf(',');
  if (comma < 0) return '';
  const head = text.slice(0, comma);
  const body = text.slice(comma + 1);
  if (/;base64/i.test(head)) {
    try {
      const bin = globalThis.atob ? globalThis.atob(body) : '';
      return bin ? decodeURIComponent(escape(bin)) : '';
    } catch {
      return '';
    }
  }
  try {
    return decodeURIComponent(body);
  } catch {
    return body;
  }
}

export type ShareSheetProps = {
  visible: boolean;
  onClose: () => void;
  url: string;
  /** 标题（默认「分享」）；表盘详情用「分享这款表盘」 */
  title?: string;
  /** 标题下的一行副标题（表盘名 / 作者名） */
  subtitle?: string;
  /** 系统分享时的标题 */
  shareTitle?: string;
  /** 复制/系统分享的完整文案（默认：shareTitle + 链接） */
  shareText?: string;
  qrCaption?: string;
  onOpenBrowser?: () => void;
};

export function ShareSheet({
  visible,
  onClose,
  url,
  title = '分享',
  subtitle,
  shareTitle,
  shareText,
  qrCaption = '手机扫码查看详情',
  onOpenBrowser,
}: ShareSheetProps) {
  const toast = useToast();
  const [qrXml, setQrXml] = useState('');
  const [qrUri, setQrUri] = useState('');
  const [qrLoading, setQrLoading] = useState(false);
  const [qrError, setQrError] = useState('');
  const cleanUrl = String(url || '').trim();
  const cleanTitle = String(shareTitle || subtitle || title || '').trim();
  const message = String(shareText || (cleanUrl ? `${cleanTitle ? `${cleanTitle}\n` : ''}${cleanUrl}` : cleanTitle)).trim();

  useEffect(() => {
    if (!visible || !cleanUrl) return;
    let alive = true;
    setQrLoading(true);
    setQrError('');
    setQrXml('');
    setQrUri('');
    fetch(`${API_BASE}/api/public/qr?text=${encodeURIComponent(cleanUrl)}`, {headers: {Accept: 'application/json'}})
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((j: {qrCode?: string}) => {
        if (!alive) return;
        const code = String(j?.qrCode || '');
        if (!code) throw new Error('二维码为空');
        if (code.startsWith('data:image/svg+xml')) {
          const xml = svgFromDataUri(code);
          if (xml) setQrXml(xml);
          else setQrUri(code);
        } else {
          setQrUri(code);
        }
      })
      .catch(() => {
        if (alive) setQrError('二维码生成失败，请稍后再试');
      })
      .finally(() => {
        if (alive) setQrLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [visible, cleanUrl]);

  const systemShare = async () => {
    try {
      await Share.share({
        ...(cleanTitle ? {title: cleanTitle} : null),
        message: message || cleanUrl,
        ...(cleanUrl && /^https?:\/\//i.test(cleanUrl) ? {url: cleanUrl} : null),
      });
    } catch {
      /* 用户取消分享 */
    }
  };

  const shareTo = async (target: ShareTarget) => {
    if (target.id === 'system' || !target.scheme) {
      await systemShare();
      return;
    }
    if (message) Clipboard.setString(message);
    try {
      const canOpen = await Linking.canOpenURL(target.scheme).catch(() => false);
      if (canOpen) {
        await Linking.openURL(target.scheme);
        toast.show(
          target.id === 'moments'
            ? '分享内容已复制，去朋友圈粘贴发送'
            : `分享内容已复制，去${target.label}粘贴发送`,
          'ok',
        );
        return;
      }
    } catch {
      /* 打不开就回退系统分享 */
    }
    toast.show(`没有直接打开${target.label}，已切换系统分享`, 'normal');
    await systemShare();
  };

  return (
    <Sheet visible={visible} onClose={onClose} heightRatio={0.78}>
      <ScrollView contentContainerStyle={styles.sheet} showsVerticalScrollIndicator={false}>
        <Text variant="headline" weight="700" align="center">
          {title}
        </Text>
        {subtitle ? (
          <Text variant="caption" color="muted2" align="center" numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
        <View style={styles.qrBox}>
          {qrLoading ? (
            <Skeleton width={180} height={180} borderRadius={radius.md} />
          ) : qrError ? (
            <Text variant="label" color="muted2" align="center">
              {qrError}
            </Text>
          ) : qrXml ? (
            <SvgXml xml={qrXml} width={180} height={180} />
          ) : qrUri ? (
            <Image source={{uri: qrUri}} style={styles.qrImage} resizeMode="contain" />
          ) : (
            <Skeleton width={180} height={180} borderRadius={radius.md} />
          )}
        </View>
        <Text variant="label" color="muted2" align="center">
          {qrCaption}
        </Text>

        <View style={styles.apps}>
          {TARGETS.map(target => (
            <Pressable
              key={target.id}
              accessibilityRole="button"
              accessibilityLabel={`分享到${target.label}`}
              onPress={() => void shareTo(target)}
              style={styles.appBtn}>
              <View style={[styles.appIcon, {backgroundColor: target.color}]}>
                <Text variant="secondary" weight="800" color="onAccent" style={styles.appMark}>
                  {target.mark}
                </Text>
              </View>
              <Text variant="label" weight="600" color="muted" numberOfLines={1}>
                {target.label}
              </Text>
            </Pressable>
          ))}
        </View>

        <Button label="一键分享" full onPress={() => void systemShare()} />
        <View style={styles.rowBtns}>
          <Button
            label="复制链接"
            variant="secondary"
            onPress={() => {
              if (!cleanUrl) return;
              Clipboard.setString(cleanUrl);
              toast.show('链接已复制', 'ok');
            }}
            style={styles.halfBtn}
          />
          <Button
            label="在浏览器打开"
            variant="secondary"
            onPress={() => {
              if (onOpenBrowser) {
                onClose();
                onOpenBrowser();
                return;
              }
              if (!cleanUrl) return;
              onClose();
              void Linking.openURL(cleanUrl).catch(() => {});
            }}
            style={styles.halfBtn}
          />
        </View>
        <Button label="取消" variant="ghost" full onPress={onClose} />
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  sheet: {paddingHorizontal: space.l, paddingBottom: space.l, gap: space.s},
  qrBox: {
    alignSelf: 'center',
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    padding: space.m,
    minWidth: 196,
    minHeight: 196,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qrImage: {width: 180, height: 180},
  apps: {flexDirection: 'row', justifyContent: 'space-around', alignItems: 'flex-start', paddingVertical: space.s},
  appBtn: {alignItems: 'center', gap: 6, minWidth: 52},
  appIcon: {width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center'},
  appMark: {lineHeight: 22},
  rowBtns: {flexDirection: 'row', gap: space.s},
  halfBtn: {flex: 1},
});
