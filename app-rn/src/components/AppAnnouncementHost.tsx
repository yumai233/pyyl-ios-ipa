import React, {useCallback, useEffect, useRef, useState} from 'react';
import {AppState, Image, Modal, ScrollView, StyleSheet, View} from 'react-native';
import {colors, radius, shadow, space} from '../design/tokens';
import {Text} from '../ui/Text';
import {Pressable} from '../ui/Pressable';
import {Button} from '../ui/Button';
import {useToast} from '../ui/Toast';
import {accountCall} from '../web/account/client';
import {getAnnounceDeviceId} from '../data/local/announceDevice';
import {API_BASE} from '../data/remote/RemoteMarketRepository';

type AnnItem = {
  id: string;
  title: string;
  body: string;
  buttonLabel?: string;
  mode?: 'confirm' | 'timed' | 'qr' | string;
  seconds?: number;
  qrImageUrl?: string;
};

function absoluteUrl(raw: string): string {
  const s = String(raw || '');
  if (!s) return '';
  if (/^https?:\/\//i.test(s) || s.startsWith('data:')) return s;
  return `${API_BASE}${s.startsWith('/') ? '' : '/'}${s}`;
}

/**
 * 2026-12-25 云端公告弹窗宿主：
 *   · 每 15 秒 + 回到前台时拉 `/api/account/announcements`；
 *   · 服务端在返回时记「已送达」，用户点确认后才 POST ack 记「已读」；
 *   · 支持普通确认 / 必须阅读 N 秒后确认 / 展示二维码后点击确认三种模式；
 *   · 挂在 NavigationContainer 里，所有页面之上强制弹出。
 */
export function AppAnnouncementHost() {
  const toast = useToast();
  const [queue, setQueue] = useState<AnnItem[]>([]);
  const [acking, setAcking] = useState(false);
  const [remaining, setRemaining] = useState(0);
  const fetchingRef = useRef(false);
  const ackedRef = useRef<Set<string>>(new Set());
  const current = queue[0] || null;

  const fetchActive = useCallback(async () => {
    if (fetchingRef.current) return;
    fetchingRef.current = true;
    try {
      const deviceId = await getAnnounceDeviceId();
      const res = await accountCall('GET', `/api/account/announcements?deviceId=${encodeURIComponent(deviceId)}`, undefined, 15000);
      if (res.status !== 200 || res.body?.ok !== true) return;
      const list: AnnItem[] = Array.isArray(res.body.items) ? res.body.items : [];
      if (!list.length) return;
      setQueue(prev => {
        const have = new Set(prev.map(x => x.id));
        const add = list.filter(it => it && it.id && !have.has(it.id) && !ackedRef.current.has(it.id));
        return add.length ? [...prev, ...add] : prev;
      });
    } catch { /* 网络失败不影响 App 使用，下次轮询再试 */ }
    finally { fetchingRef.current = false; }
  }, []);

  useEffect(() => {
    void fetchActive();
    const timer = setInterval(() => { void fetchActive(); }, 15000);
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') void fetchActive();
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [fetchActive]);

  const curId = current?.id || '';
  const curSeconds = Math.max(1, Math.round(Number(current?.seconds) || 3));
  useEffect(() => {
    if (!curId) return;
    if (current?.mode !== 'timed') {
      setRemaining(0);
      return;
    }
    setRemaining(curSeconds);
    const timer = setInterval(() => {
      setRemaining(prev => {
        if (prev <= 1) {
          clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [curId, current?.mode, curSeconds]);

  const confirmRead = useCallback(async () => {
    if (!current || acking) return;
    if (current.mode === 'timed' && remaining > 0) return;
    setAcking(true);
    try {
      const deviceId = await getAnnounceDeviceId();
      const res = await accountCall('POST', '/api/account/announcements/ack', {id: current.id, deviceId}, 15000);
      if (res.status !== 200 || res.body?.ok !== true) {
        throw new Error(String(res.body?.message || '确认失败，请重试'));
      }
      ackedRef.current.add(current.id);
      setQueue(prev => prev.filter(x => x.id !== current.id));
    } catch (e) {
      toast.show(e instanceof Error ? e.message : '确认失败，请重试', 'err');
    } finally {
      setAcking(false);
    }
  }, [acking, current, remaining, toast]);

  const waitTimed = current?.mode === 'timed' && remaining > 0;
  const isQr = current?.mode === 'qr';
  const buttonText = acking
    ? '确认中…'
    : waitTimed
      ? `请阅读 ${remaining} 秒后确认`
      : isQr
        ? (current?.buttonLabel && current.buttonLabel !== '我知道了' ? current.buttonLabel : '我已扫码，确认已读')
        : (current?.buttonLabel || '我知道了');

  return (
    <Modal
      visible={Boolean(current)}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => { /* 强制阅读：返回键不关闭，必须点按钮确认 */ }}>
      <View style={styles.stage}>
        {current ? (
          <View style={styles.card} accessible accessibilityViewIsModal>
            <View style={styles.badgeRow}>
              <View style={styles.badge}>
                <View style={styles.badgeDot} />
                <Text variant="label" weight="700" color="accent">
                  公告
                </Text>
              </View>
            </View>
            <Text variant="headline" weight="800" style={styles.title} numberOfLines={3}>
              {current.title || '公告'}
            </Text>
            {(isQr || current.qrImageUrl) && current.qrImageUrl ? (
              <View style={styles.qrWrap}>
                <Pressable
                  onPress={() => { if (!acking) void confirmRead(); }}
                  disabled={acking}
                  accessibilityRole="button"
                  accessibilityLabel="点击二维码确认已读"
                  style={styles.qrTap}>
                  <Image
                    source={{uri: absoluteUrl(current.qrImageUrl)}}
                    style={styles.qrImg}
                    resizeMode="contain"
                  />
                </Pressable>
              </View>
            ) : null}
            <ScrollView style={styles.bodyScroll} contentContainerStyle={styles.bodyInner} showsVerticalScrollIndicator={false}>
              <Text variant="secondary" color="muted" style={styles.bodyText}>
                {current.body || ''}
              </Text>
            </ScrollView>
            {isQr ? (
              <Text variant="label" color="muted2" style={styles.hint}>
                点击二维码（或扫码 / 长按识别后点下方按钮）即确认已读。
              </Text>
            ) : current.mode === 'timed' ? (
              <Text variant="label" color="muted2" style={styles.hint}>
                {remaining > 0 ? `请先阅读内容，${remaining} 秒后才能确认。` : '已可确认，感谢阅读。'}
              </Text>
            ) : null}
            <Button
              label={buttonText}
              loading={acking}
              disabled={acking || waitTimed}
              onPress={() => void confirmRead()}
              full
              style={styles.btn}
            />
          </View>
        ) : null}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  stage: {
    flex: 1,
    backgroundColor: 'rgba(16,14,12,0.56)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.l,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    maxHeight: '82%',
    backgroundColor: colors.panel,
    borderRadius: radius.xl,
    padding: space.xl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    ...shadow.float,
  },
  badgeRow: {flexDirection: 'row', marginBottom: space.s},
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: colors.accentSoft,
  },
  badgeDot: {width: 6, height: 6, borderRadius: 3, backgroundColor: colors.accent},
  title: {lineHeight: 30},
  qrWrap: {alignItems: 'center', marginTop: space.m, marginBottom: space.xs},
  qrTap: {borderRadius: radius.md, padding: 4, backgroundColor: colors.panel2},
  qrImg: {width: 196, height: 196, borderRadius: radius.md, backgroundColor: colors.panel2},
  bodyScroll: {marginTop: space.m, flexGrow: 0},
  bodyInner: {paddingBottom: space.xs},
  bodyText: {lineHeight: 23},
  hint: {marginTop: space.s, textAlign: 'center'},
  btn: {marginTop: space.l},
});