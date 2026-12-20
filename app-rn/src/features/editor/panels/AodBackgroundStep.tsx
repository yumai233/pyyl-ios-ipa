/**
 * panels/AodBackgroundStep.tsx —— 向导「选择息屏壁纸」步骤
 *
 * 2026-12-19（站长 FX-2657）：
 *   「确认之后，用户就可以去选择壁纸了，而不是说让用户就选那么几个颜色。
 *    未来反正就去掉那些几个颜色，只保留一个黑色。然后用户如果说硬要选壁纸的话，
 *    就弹一个强提醒。那个强提醒我觉得目前还不够强，不够醒目，不够让用户知道，那会烧屏。」
 *
 * 现在：
 *   · 默认且推荐的只有「纯黑」一张卡（不再给一排彩色/深色色点）；
 *   · 点「选择壁纸」先弹全屏级红黑烧屏强提醒（大字「会烧屏」+ 永久残影/频闪/耗电 + 红色危险按钮），
 *     用户明确点「我已了解会烧屏，仍要选择壁纸」后才打开相册选图；
 *   · 已选息屏壁纸时显示缩略图与一个「移除壁纸，恢复纯黑」的纠正入口。
 *
 * 息屏壁纸存 `design.aod.backgroundImage`（data URL）；
 * 预览/编译由 `designFromEditor` 写成 `modeOverrides.aod.background.imageId = aod_bg_photo`。
 */
import React, {useState} from 'react';
import {Image, Modal, StyleSheet, View} from 'react-native';
import {launchImageLibrary} from 'react-native-image-picker';
import {colors, radius, space} from '../../../design/tokens';
import type {EditorDesign} from '../../../domain/types';
import {Text} from '../../../ui/Text';
import {Pressable} from '../../../ui/Pressable';
import {Button} from '../../../ui/Button';
import {Icon} from '../../../ui/Icon';
import {photoDataUrl} from './photoData';

type Props = {
  design: EditorDesign;
  onChange: (patch: Partial<EditorDesign['aod']>) => void;
  mip: boolean;
};

export function AodBackgroundStep({design, onChange, mip}: Props) {
  const current = String(design.aod.backgroundColor || '#000000').toLowerCase();
  const isBlack = current === '#000000' || current === '#000';
  const currentImage = String(design.aod.backgroundImage || '');
  const legacyColor = !currentImage && !isBlack ? String(design.aod.backgroundColor || '') : '';
  /* 强提醒默认关；只有用户点「选择壁纸」才弹，且必须再点一次红色危险按钮才进相册。 */
  const [confirmOpen, setConfirmOpen] = useState(false);

  const pickWallpaper = () => {
    void launchImageLibrary(
      {mediaType: 'photo', includeBase64: true, maxWidth: 800, maxHeight: 800, quality: 0.9},
      res => {
        const asset = res.assets?.[0];
        void photoDataUrl(asset).then(data => {
          if (!data) return;
          onChange({
            backgroundImage: data,
            backgroundColor: '#000000',
            mode: 'custom',
            /* FX-2658：新选的息屏壁纸和亮屏壁纸同一套 15% 拖动余量，1× 就能拖。 */
            backgroundZoom: 1,
            backgroundX: 0,
            backgroundY: 0,
            backgroundOverscan: true,
          });
        });
      },
    );
  };

  return (
    <View style={styles.root}>
      {mip ? (
        <Text variant="label" color="warn" style={styles.mip}>
          你当前选择的是 M 屏（MIP）：可以继续编辑息屏，但装到你的手表上不会显示；这些内容可用于以后上架网页供 A 屏用户下载。
        </Text>
      ) : null}

      {/* 唯一安全选项：纯黑。不再摆一排颜色让用户随手点。 */}
      <View style={[styles.safeCard, !currentImage && isBlack && styles.safeCardOn]}>
        <View style={styles.safeDot} />
        <View style={styles.safeText}>
          <Text variant="secondary" weight="800">
            纯黑（默认 · 最安全）
          </Text>
          <Text variant="caption" color="muted2" style={styles.note}>
            息屏常亮只建议纯黑：省电、不频闪、不会烧屏。
          </Text>
        </View>
        {!currentImage && isBlack ? (
          <View style={styles.safeCheck}>
            <Icon name="check" size={14} color="onAccent" />
          </View>
        ) : null}
      </View>

      {currentImage ? (
        <View style={styles.photoBox}>
          <Image source={{uri: currentImage}} style={styles.photo} resizeMode="cover" />
          <View style={styles.photoSide}>
            <Text variant="label" weight="700" color="err">
              已选择息屏壁纸（有烧屏风险）
            </Text>
            <Text variant="caption" color="muted2" style={styles.note}>
              息屏常亮会长时间显示同一张图，可能留下永久残影。建议换回纯黑。
            </Text>
            <Text variant="label" weight="700" color="text" style={styles.note}>
              在表盘上拖动壁纸调整位置；双指可以放大缩小。
            </Text>
            <Button
              label="移除壁纸，恢复纯黑"
              variant="secondary"
              size="small"
              onPress={() => onChange({backgroundImage: undefined, backgroundColor: '#000000', mode: 'custom', backgroundZoom: 1, backgroundX: 0, backgroundY: 0, backgroundOverscan: false})}
            />
          </View>
        </View>
      ) : null}

      {legacyColor ? (
        <View style={styles.legacyBox}>
          <Text variant="caption" color="warn" style={styles.note}>
            旧草稿的息屏底色：{legacyColor}（非纯黑有烧屏/频闪风险）
          </Text>
          <Button
            label="改为纯黑"
            variant="secondary"
            size="small"
            onPress={() => onChange({backgroundImage: undefined, backgroundColor: '#000000', mode: 'custom'})}
          />
        </View>
      ) : null}

      <Button
        label="选择壁纸"
        variant="secondary"
        full
        onPress={() => setConfirmOpen(true)}
      />
      <Text variant="caption" color="muted2" style={styles.hint}>
        点「选择壁纸」会先弹出烧屏强提醒；确认后可从相册选择图片。
      </Text>

      <Modal
        visible={confirmOpen}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setConfirmOpen(false)}>
        <View style={styles.modalMask}>
          <View style={styles.modalCard}>
            <View style={styles.modalHead}>
              <View style={styles.modalIcon}>
                <Text style={styles.modalIconText}>!</Text>
              </View>
              <Text style={styles.modalTitle}>息屏壁纸会烧屏！</Text>
              <Text style={styles.modalSub}>请认真看完再决定</Text>
            </View>
            <View style={styles.modalBody}>
              <Text style={styles.modalDanger}>会烧屏 · 会频闪 · 更耗电</Text>
              <Text style={styles.modalText}>
                息屏常亮时，屏幕会长时间停在同一个画面上。亮色、彩色或大面积图片会让屏幕像素老化不均，留下
                <Text style={styles.modalStrong}> 永久残影 / 烧屏 </Text>
                ，一旦出现无法恢复。
              </Text>
              <View style={styles.modalBullets}>
                <Text style={styles.modalBullet}>• 永久烧屏、残影（不可逆）</Text>
                <Text style={styles.modalBullet}>• 屏幕频闪，伤眼</Text>
                <Text style={styles.modalBullet}>• 耗电明显增加</Text>
              </View>
              <Text style={styles.modalAdvice}>强烈建议保持纯黑（默认，最安全）。</Text>
            </View>
            <View style={styles.modalActions}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="保持纯黑（推荐）"
                onPress={() => setConfirmOpen(false)}
                scaleTo={0.98}
                style={styles.modalSafeBtn}>
                <Icon name="check" size={18} color="onAccent" />
                <Text variant="secondary" weight="800" color="onAccent">
                  保持纯黑（推荐）
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="我已了解会烧屏，仍要选择壁纸"
                onPress={() => {
                  setConfirmOpen(false);
                  setTimeout(pickWallpaper, 280);
                }}
                scaleTo={0.98}
                style={styles.modalDangerBtn}>
                <Text variant="label" weight="800" color="err">
                  我已了解会烧屏，仍要选择壁纸
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {paddingHorizontal: 12, paddingTop: space.s, gap: space.s},
  hint: {lineHeight: 18},
  mip: {marginBottom: space.s},
  note: {lineHeight: 18},
  safeCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.m,
    padding: space.m,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line2,
    backgroundColor: colors.panel,
  },
  safeCardOn: {borderWidth: 2, borderColor: colors.accent, backgroundColor: colors.panel},
  safeDot: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#000000',
    borderWidth: 1,
    borderColor: colors.line2,
  },
  safeText: {flex: 1, minWidth: 0, gap: 2},
  safeCheck: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  photoBox: {flexDirection: 'row', gap: space.m, alignItems: 'flex-start'},
  photoSide: {flex: 1, gap: space.s},
  photo: {width: 96, height: 96, borderRadius: radius.md, backgroundColor: colors.panel2},
  legacyBox: {gap: space.s, padding: space.m, borderRadius: radius.md, backgroundColor: colors.accentSoft},
  modalMask: {
    flex: 1,
    backgroundColor: 'rgba(15,8,6,0.86)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.l,
  },
  modalCard: {
    width: '100%',
    maxWidth: 440,
    borderRadius: radius.xl,
    backgroundColor: colors.bg,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: colors.err,
  },
  modalHead: {
    alignItems: 'center',
    paddingHorizontal: space.l,
    paddingTop: space.xl,
    paddingBottom: space.l,
    backgroundColor: colors.err,
    gap: 4,
  },
  modalIcon: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.onAccent,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  modalIconText: {color: colors.err, fontSize: 38, fontWeight: '900', lineHeight: 42},
  modalTitle: {color: colors.onAccent, fontSize: 26, fontWeight: '900', lineHeight: 32, textAlign: 'center'},
  modalSub: {color: colors.onAccent, fontSize: 14, fontWeight: '700', opacity: 0.95},
  modalBody: {paddingHorizontal: space.l, paddingTop: space.l, paddingBottom: space.s, gap: space.s},
  modalDanger: {color: colors.err, fontSize: 18, fontWeight: '900'},
  modalText: {color: colors.text, fontSize: 15, lineHeight: 22},
  modalStrong: {color: colors.err, fontWeight: '900'},
  modalBullets: {gap: 6, paddingTop: 2},
  modalBullet: {color: colors.text, fontSize: 15, fontWeight: '700'},
  modalAdvice: {color: colors.ok, fontSize: 14, fontWeight: '800'},
  modalActions: {padding: space.l, paddingTop: space.s, gap: space.s},
  modalSafeBtn: {
    height: 50,
    borderRadius: radius.pill,
    backgroundColor: colors.ok,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  modalDangerBtn: {
    height: 46,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    borderColor: colors.err,
    backgroundColor: colors.panel,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.m,
  },
});
