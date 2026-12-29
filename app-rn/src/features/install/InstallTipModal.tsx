/**
 * FX-2807：安装成功后的打赏弹窗（仅开发者模式打开开关后出现）。
 *
 * - 文案、金额（4.88 / 6.88 / 12.88 / 18.88 / 38.88 / 88.88）、渠道（微信 / 支付宝）来自 src/shared/Appreciation.mjs；
 * - 点击「去打赏」→ POST /api/account/donation/order 创建带账号的订单 → 系统浏览器打开支付 URL；
 * - 「支付成功」只认服务端支付回调写入的 tip_orders.status='paid'，App 端只轮询账号状态，不自行标记已支付；
 * - 已打赏的账号从 /api/account/me 的 donation.paid 得知，之后不再主动弹；
 * - 「我不愿意打赏」必须等待 5 秒才能点击，点击后关闭弹窗正常返回。
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {AppState, Linking, Modal, ScrollView, StyleSheet, View} from 'react-native';
import {
  APPRECIATION_AMOUNTS_FEN,
  APPRECIATION_DECLINE_WAIT_SECONDS,
  APPRECIATION_PROVIDERS,
  APPRECIATION_TEXT,
  appreciationYuanLabel,
} from '../../../../src/shared/Appreciation.mjs';
import {accountCall} from '../../web/account/client';
import {useAccount} from '../../app/providers/AccountProvider';
import {colors, radius, shadow, space} from '../../design/tokens';
import {Button} from '../../ui/Button';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';

type Props = {
  visible: boolean;
  onClose: () => void;
};

type ProviderId = 'wechat' | 'alipay';

const PROVIDER_LABEL: Record<ProviderId, string> = {wechat: '微信', alipay: '支付宝'};

export function InstallTipModal({visible, onClose}: Props) {
  const account = useAccount();
  const [selectedFen, setSelectedFen] = useState<number>(APPRECIATION_AMOUNTS_FEN[0]);
  const [provider, setProvider] = useState<ProviderId>('wechat');
  const [remaining, setRemaining] = useState(APPRECIATION_DECLINE_WAIT_SECONDS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [methods, setMethods] = useState<{wechat: boolean; alipay: boolean} | null>(null);
  const openedAtRef = useRef(0);

  /* 每次打开都重置：默认 4.88 元 / 微信、5 秒拒绝倒计时从打开瞬间算。 */
  useEffect(() => {
    if (!visible) return;
    openedAtRef.current = Date.now();
    setSelectedFen(APPRECIATION_AMOUNTS_FEN[0]);
    setProvider('wechat');
    setRemaining(APPRECIATION_DECLINE_WAIT_SECONDS);
    setBusy(false);
    setError('');
    setMethods(null);
    /* 支付通道是否可用由服务端按凭据算出来；没开通就明确提示，不假装能跳转。 */
    void accountCall('GET', '/api/public/tip/status')
      .then(res => {
        if (res.status !== 200 || !res.body || res.body.ok !== true) return;
        setMethods({wechat: res.body.wechat === true, alipay: res.body.alipay === true});
      })
      .catch(() => {});
  }, [visible]);

  /* 5 秒等待：按真实时间差计算，退后台/切去支付再回来也不会多等或少等。 */
  useEffect(() => {
    if (!visible) return undefined;
    const tick = () => {
      const elapsed = Math.floor((Date.now() - openedAtRef.current) / 1000);
      setRemaining(Math.max(0, APPRECIATION_DECLINE_WAIT_SECONDS - elapsed));
    };
    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [visible]);

  /* 用户从微信/支付宝切回来，或仍在弹窗时，刷新账号的已打赏状态（只认服务端回调）。 */
  useEffect(() => {
    if (!visible) return undefined;
    void account.refresh();
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') void account.refresh();
    });
    const poll = setInterval(() => {
      if (account.user && account.user.hasDonated !== true) void account.refresh();
    }, 3500);
    return () => {
      sub.remove();
      clearInterval(poll);
    };
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [visible, account.user?.hasDonated]);

  /* 支付回调到账后自动收起弹窗，之后不再主动弹。 */
  useEffect(() => {
    if (visible && account.user?.hasDonated === true) onClose();
  }, [visible, account.user?.hasDonated, onClose]);

  const canDecline = remaining <= 0;
  const providerReady = useMemo(() => {
    if (!methods) return true;
    return methods[provider] === true;
  }, [methods, provider]);

  const handlePay = useCallback(async () => {
    if (busy) return;
    if (!account.user) {
      setError('请先登录引力号后再打赏，打赏会记录到你的账号。');
      return;
    }
    if (!providerReady) {
      setError(`${PROVIDER_LABEL[provider]}打赏暂未开通，请选择其他方式。`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await accountCall('POST', '/api/account/donation/order', {
        provider,
        amountFen: selectedFen,
      });
      const body = res.body || {};
      if (res.status !== 200 || body.ok !== true || !body.payUrl) {
        setError(String(body.message || '发起打赏失败，请稍后再试。'));
        return;
      }
      try {
        await Linking.openURL(String(body.payUrl));
      } catch {
        setError(`没能打开${PROVIDER_LABEL[provider]}，请稍后再试。`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '发起打赏失败，请稍后再试。');
    } finally {
      setBusy(false);
    }
  }, [account.user, busy, provider, providerReady, selectedFen]);

  if (!visible) return null;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => { if (canDecline) onClose(); }} statusBarTranslucent>
      <View style={styles.backdrop}>
        <View style={styles.card} accessible accessibilityViewIsModal>
          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
            <Text variant="title" weight="700" align="center" style={styles.title}>
              感谢你使用引力表盘
            </Text>
            <Text variant="secondary" color="muted" style={styles.body}>
              {APPRECIATION_TEXT}
            </Text>

            <Text variant="caption" weight="700" color="muted" style={styles.sectionLabel}>
              选择打赏金额
            </Text>
            <View style={styles.amountGrid}>
              {APPRECIATION_AMOUNTS_FEN.map(fen => {
                const active = selectedFen === fen;
                return (
                  <Pressable
                    key={fen}
                    onPress={() => setSelectedFen(fen)}
                    disabled={busy}
                    accessibilityRole="button"
                    accessibilityState={{selected: active, disabled: busy}}
                    accessibilityLabel={`${appreciationYuanLabel(fen)}元`}
                    style={[styles.amountBtn, active && styles.amountBtnActive]}>
                    <Text variant="secondary" weight={active ? '700' : '600'} color={active ? 'accent' : 'text'}>
                      ¥{appreciationYuanLabel(fen)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <Text variant="caption" weight="700" color="muted" style={styles.sectionLabel}>
              选择支付方式
            </Text>
            <View style={styles.providerRow}>
              {APPRECIATION_PROVIDERS.map(raw => {
                const id = raw as ProviderId;
                const active = provider === id;
                const unavailable = methods != null && methods[id] !== true;
                return (
                  <Pressable
                    key={id}
                    onPress={() => {
                      setProvider(id);
                      setError('');
                    }}
                    disabled={busy || unavailable}
                    accessibilityRole="button"
                    accessibilityState={{selected: active, disabled: busy || unavailable}}
                    accessibilityLabel={PROVIDER_LABEL[id]}
                    style={[
                      styles.providerBtn,
                      active && styles.providerBtnActive,
                      unavailable && styles.providerBtnDisabled,
                    ]}>
                    <Text variant="secondary" weight={active ? '700' : '600'} color={active ? 'accent' : 'text'}>
                      {PROVIDER_LABEL[id]}
                      {unavailable ? '（暂未开通）' : ''}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {methods && !methods.wechat && !methods.alipay ? (
              <Text variant="caption" color="muted2" style={styles.notice}>
                打赏收款暂未配置好，暂时无法跳转支付；仍然可以正常使用全部功能。
              </Text>
            ) : (
              <Text variant="caption" color="muted2" style={styles.notice}>
                支付成功后会记录到你的引力号，之后不再主动弹出。{account.user ? '' : '（请先登录引力号）'}
              </Text>
            )}
            {error ? (
              <Text variant="caption" color="err" style={styles.error} accessibilityLiveRegion="polite">
                {error}
              </Text>
            ) : null}

            <Button
              label={`去打赏 ¥${appreciationYuanLabel(selectedFen)}`}
              full
              loading={busy}
              disabled={!providerReady}
              onPress={() => void handlePay()}
              style={styles.payBtn}
            />
            <Button
              label={canDecline ? '我不愿意打赏' : `我不愿意打赏（${remaining}秒）`}
              variant="ghost"
              full
              disabled={!canDecline}
              onPress={onClose}
              style={styles.declineBtn}
            />
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: colors.overlay,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.l,
    paddingVertical: space.xxl,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    maxHeight: '92%',
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    ...shadow.card,
  },
  content: {padding: space.xl},
  title: {marginBottom: space.m},
  body: {lineHeight: 24},
  sectionLabel: {marginTop: space.l, marginBottom: space.s},
  amountGrid: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s},
  amountBtn: {
    width: '31%',
    minWidth: 88,
    flexGrow: 1,
    paddingVertical: 11,
    alignItems: 'center',
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line2,
    backgroundColor: colors.panel,
  },
  amountBtnActive: {borderColor: colors.accent, backgroundColor: colors.accentSoft},
  providerRow: {flexDirection: 'row', gap: space.s},
  providerBtn: {
    flex: 1,
    paddingVertical: 11,
    alignItems: 'center',
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line2,
    backgroundColor: colors.panel,
  },
  providerBtnActive: {borderColor: colors.accent, backgroundColor: colors.accentSoft},
  providerBtnDisabled: {opacity: 0.45},
  notice: {marginTop: space.m, lineHeight: 18},
  error: {marginTop: space.s, lineHeight: 18},
  payBtn: {marginTop: space.l},
  declineBtn: {marginTop: space.s},
});