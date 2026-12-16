/**
 * AnnouncementDialog — 首页 Banner 公告 / 外链确认的站内自绘弹窗（2026-12-16）。
 *
 * 站长：安卓 / iOS 点开公告都用自己的一套样式，不再调纯原生 Alert（太丑）。
 * 形态对齐网页公告弹窗（圆角卡片 + 标题 + 可滚动正文 + 主按钮），
 * 可选 Banner 图片与「去看看」外链按钮；外链确认也复用同一张卡片。
 */
import React, {useEffect, useState} from 'react';
import {Image, Modal, ScrollView, StyleSheet, View, useWindowDimensions} from 'react-native';
import {colors, radius, shadow, space} from '../design/tokens';
import {Button} from '../ui/Button';
import {Icon} from '../ui/Icon';
import {Pressable} from '../ui/Pressable';
import {Text} from '../ui/Text';

export type AnnouncementDialogProps = {
  visible: boolean;
  title: string;
  body: string;
  /** 公告配图（没有 / 加载失败就不占位）。 */
  imageUrl?: string;
  /** 次按钮（「取消」或「去看看」）；不传就只显示主按钮。 */
  secondaryLabel?: string;
  onSecondary?: () => void;
  primaryLabel?: string;
  onPrimary: () => void;
  onClose: () => void;
};

export function AnnouncementDialog({
  visible,
  title,
  body,
  imageUrl,
  secondaryLabel,
  onSecondary,
  primaryLabel = '知道了',
  onPrimary,
  onClose,
}: AnnouncementDialogProps) {
  const {height} = useWindowDimensions();
  const [imageFailed, setImageFailed] = useState(false);
  useEffect(() => {
    setImageFailed(false);
  }, [imageUrl, visible]);

  const cleanTitle = String(title || '').trim() || '公告';
  const cleanBody = String(body || '').trim();
  const showImage = Boolean(imageUrl) && !imageFailed;
  const bodyMaxHeight = Math.max(160, Math.min(360, Math.round(height * 0.38)));
  const showSecondary = Boolean(secondaryLabel && onSecondary);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.stage}>
        <Pressable containerStyle={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="关闭弹窗" />
        <View accessible accessibilityViewIsModal style={styles.card}>
          <View style={styles.head}>
            <Text variant="headline" weight="800" style={styles.title} numberOfLines={2}>
              {cleanTitle}
            </Text>
            <Pressable
              onPress={onClose}
              accessibilityLabel="关闭"
              accessibilityRole="button"
              hitSlop={8}
              style={styles.closeBtn}>
              <View style={styles.closeCircle}>
                <Icon name="close" size={15} color="muted" />
              </View>
            </Pressable>
          </View>

          {showImage ? (
            <Image
              source={{uri: imageUrl}}
              style={styles.image}
              resizeMode="cover"
              onError={() => setImageFailed(true)}
            />
          ) : null}

          {cleanBody ? (
            <ScrollView
              style={{maxHeight: bodyMaxHeight}}
              showsVerticalScrollIndicator={false}
              bounces={false}>
              <Text variant="secondary" color="muted" style={styles.body}>
                {cleanBody}
              </Text>
            </ScrollView>
          ) : null}

          <View style={styles.actions}>
            {showSecondary ? (
              <View style={styles.actionSlot}>
                <Button label={secondaryLabel as string} variant="secondary" onPress={onSecondary} full />
              </View>
            ) : null}
            <View style={styles.actionSlot}>
              <Button label={primaryLabel} onPress={onPrimary} full />
            </View>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  stage: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.screenPadding,
    backgroundColor: colors.overlay,
  },
  card: {
    width: '100%',
    maxWidth: 430,
    borderRadius: radius.xl,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    padding: space.l,
    gap: space.m,
    ...shadow.card,
  },
  head: {flexDirection: 'row', alignItems: 'flex-start', gap: space.s},
  title: {flex: 1, lineHeight: 28},
  closeBtn: {width: 32, height: 32, alignItems: 'center', justifyContent: 'center'},
  closeCircle: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.panel2,
  },
  image: {
    width: '100%',
    aspectRatio: 2.35,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
  },
  body: {lineHeight: 24},
  actions: {flexDirection: 'row', gap: space.s},
  actionSlot: {flex: 1},
});
