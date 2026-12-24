/**
 * EarlyTestModal.tsx —— 进入编辑器时的早期测试版本强提示（2026-12-24 站长）。
 *
 * 只做提醒：文案固定为「早期测试版本 / 字不对版、大小混乱、排版异常 / 右上角反馈」，
 * 必须点底部按钮关闭，点遮罩和系统返回键都不关。
 */
import React from 'react';
import {Modal, Pressable, StyleSheet, View} from 'react-native';
import {colors, radius, space} from '../design/tokens';
import {Text} from './Text';
import {Button} from './Button';

export function EarlyTestModal({visible, onClose}: {visible: boolean; onClose: () => void}) {
  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent onRequestClose={() => {}}>
      <View style={styles.mask}>
        <Pressable style={StyleSheet.absoluteFill} onPress={() => {}} />
        <View style={styles.card} accessibilityViewIsModal>
          <Text variant="title" weight="800" align="center">
            早期测试版本
          </Text>
          <Text variant="body" color="muted2" style={styles.body}>
            当前处于早期测试版本，安装后可能出现字不对版、大小混乱、排版异常的情况，请及时通过右上角反馈按钮向我们反馈。
          </Text>
          <Button label="我知道了，继续编辑" onPress={onClose} style={styles.btn} />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  mask: {
    flex: 1,
    backgroundColor: colors.overlay,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.xxl,
  },
  card: {
    width: '100%',
    maxWidth: 340,
    backgroundColor: colors.surface,
    borderRadius: radius.card,
    paddingHorizontal: space.xl,
    paddingTop: space.xxl,
    paddingBottom: space.xl,
  },
  body: {
    marginTop: space.m,
    lineHeight: 21,
    textAlign: 'center',
  },
  btn: {
    marginTop: space.xl,
  },
});