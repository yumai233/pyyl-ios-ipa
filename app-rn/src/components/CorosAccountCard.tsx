/**
 * CorosAccountCard.tsx — 设备页里的「高驰账号」卡片（FX-2678 / FX-2689）
 *
 * 站长 2026-12-21：把设置页的「账号与设备」卡移到设备页（设备信息下方），
 * 重新设计得简约、好看、易懂：只保留账号是谁 / 云端会话 / 手表密钥。
 * FX-2689：所有账号按钮（登录 / 切换账号 / 退出云端会话 / 移除手表密钥）收进「更多」，
 * 卡片上不再裸露一排操作按钮。
 */
import React, {useCallback, useEffect, useState} from 'react';
import {Alert, Modal, StyleSheet, View} from 'react-native';
import {useFocusEffect} from '@react-navigation/native';
import {colors, radius, space} from '../design/tokens';
import {Text} from '../ui/Text';
import {Icon} from '../ui/Icon';
import {Pressable} from '../ui/Pressable';
import {auth, COROS_LOGIN_REGIONS, type CorosAccountSummary} from '../ble/auth';
import {corosUserStatus} from '../data/remote/corosAccount';
import {CorosLoginPanel} from '../features/editor-pro/ui/CorosLoginModal';

function whenOf(ms?: number): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function CorosAccountCard() {
  const [summary, setSummary] = useState<CorosAccountSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  const refresh = useCallback(async () => {
    await auth.restore().catch(() => false);
    const local = auth.getSummary();
    setSummary(local);
    const status = await corosUserStatus().catch(() => null);
    /* 被挤下线：服务器明确说云端会话不在了，只丢云端会话；手表密钥仍保留。 */
    if (status?.ok && !status.loggedIn && local.hasSession) {
      await auth.dropCloudSession().catch(() => {});
      setSummary(auth.getSummary());
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [open, refresh]);

  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );

  const confirmLogout = useCallback(() => {
    Alert.alert(
      '退出高驰账号',
      '只退出云端会话；本机保存的手表认证密钥会保留，仍可蓝牙连接手表、读槽位和装表盘。之后要同步官方目录时再重新登录即可。',
      [
        {text: '取消', style: 'cancel'},
        {
          text: '退出云端会话',
          style: 'destructive',
          onPress: () => {
            setBusy(true);
            void auth.logout().catch(() => {}).finally(async () => {
              await refresh();
              setBusy(false);
            });
          },
        },
      ],
    );
  }, [refresh]);

  const confirmForgetKey = useCallback(() => {
    Alert.alert(
      '移除手表密钥',
      '会删除本机保存的手表认证密钥（云端会话保留）。移除后蓝牙读槽位 / 装表盘前需要重新登录高驰账号；手表上已有的表盘不受影响。',
      [
        {text: '取消', style: 'cancel'},
        {
          text: '移除密钥',
          style: 'destructive',
          onPress: () => {
            setBusy(true);
            void auth.forgetWatchKey().catch(() => {}).finally(async () => {
              await refresh();
              setBusy(false);
            });
          },
        },
      ],
    );
  }, [refresh]);

  const regionLabel = COROS_LOGIN_REGIONS.find(r => r.id === summary?.region)?.label || '中国';
  const signedIn = Boolean(summary?.hasSession || summary?.hasWatchKey);
  const accountLabel = summary?.accountEmail
    || (summary?.accountIdTail ? `账号 •••• ${summary.accountIdTail}` : '未登录');

  const closeMenu = () => setMenuOpen(false);
  /* FX-2697：菜单与登录共用同一个原生 Modal（只切换内部内容，不关一个再开一个），
     避免「点切换账号没反应、整页被残留 Modal 卡住」。 */
  const openLogin = () => {
    setMenuOpen(false);
    setOpen(true);
  };
  const closeOverlay = () => {
    if (open) setOpen(false);
    else closeMenu();
  };
  const logoutFromMenu = () => {
    closeMenu();
    setTimeout(confirmLogout, 180);
  };
  const forgetKeyFromMenu = () => {
    closeMenu();
    setTimeout(confirmForgetKey, 180);
  };

  return (
    <View style={styles.card}>
      <View style={styles.head}>
        <View style={styles.headIcon}>
          <Icon name="profile" size={17} color="accent" />
        </View>
        <View style={styles.headMeta}>
          <Text variant="secondary" weight="700">高驰账号</Text>
          <Text variant="label" color="muted2" numberOfLines={1}>{accountLabel}</Text>
        </View>
        <Pressable
          onPress={() => setMenuOpen(true)}
          scaleTo={0.94}
          accessibilityRole="button"
          accessibilityLabel="账号更多操作"
          style={styles.moreBtn}>
          <Text variant="label" weight="600" color="accent">更多</Text>
          <Icon name="chevronDown" size={14} color="accent" />
        </Pressable>
      </View>

      <View style={styles.statusBox}>
        <View style={styles.statusRow}>
          <View style={[styles.dot, summary?.hasSession ? styles.dotOn : styles.dotOff]} />
          <Text variant="caption" weight="600" style={styles.statusLabel}>云端会话</Text>
          <Text variant="label" color={summary?.hasSession ? 'ok' : 'muted2'} numberOfLines={1} style={styles.statusValue}>
            {summary?.hasSession ? `已登录 · ${regionLabel}区` : '未登录'}
          </Text>
        </View>
        <View style={styles.sep} />
        <View style={styles.statusRow}>
          <View style={[styles.dot, summary?.hasWatchKey ? styles.dotOn : styles.dotOff]} />
          <Text variant="caption" weight="600" style={styles.statusLabel}>手表密钥</Text>
          <Text variant="label" color={summary?.hasWatchKey ? 'ok' : 'warn'} numberOfLines={1} style={styles.statusValue}>
            {summary?.hasWatchKey ? `已保存 · ${summary.keyId || '—'}` : '未保存'}
          </Text>
        </View>
        {summary?.hasWatchKey && summary.lastUsed ? (
          <>
            <View style={styles.sep} />
            <View style={styles.statusRow}>
              <View style={[styles.dot, styles.dotOff]} />
              <Text variant="caption" weight="600" style={styles.statusLabel}>上次认证</Text>
              <Text variant="label" color="muted2" numberOfLines={1} style={styles.statusValue}>
                {summary.lastUsed.watch} · {whenOf(summary.lastUsed.at)}
              </Text>
            </View>
          </>
        ) : null}
      </View>

      {summary?.problem ? (
        <View style={styles.warnBox}>
          <Text variant="label" weight="700" color="warn">
            {summary.problem.result === 'mismatch'
              ? `手表里保存的是另一把密钥（手表 ${summary.problem.watchKeyId || '—'}，本机 ${summary.keyId || '—'}）。请重新登录这只表绑定的高驰账号获取当前密钥。`
              : '手表没有接受这把密钥。请先用 COROS App 连接一次手表，再回来重新登录高驰账号。'}
          </Text>
          <Text variant="label" color="muted2" style={styles.warnMeta}>
            {summary.problem.watch} · {whenOf(summary.problem.at)}
          </Text>
        </View>
      ) : summary?.hasWatchKey ? (
        <Text variant="label" color="muted2" style={styles.note}>
          手表密钥保存在本机，不会过期；在 COROS App 里重新配对或重置手表后，需要重新登录获取新密钥。退出账号不会删它。
        </Text>
      ) : null}

      <Modal transparent visible={menuOpen || open} animationType="fade" onRequestClose={closeOverlay}>
        <View style={styles.menuStage}>
          <Pressable containerStyle={StyleSheet.absoluteFill} onPress={closeOverlay} accessibilityLabel={open ? '关闭登录' : '关闭账号操作'} />
          {open ? (
            <CorosLoginPanel
              onClose={() => setOpen(false)}
              onBound={() => {
                setOpen(false);
                void refresh();
              }}
            />
          ) : (
            <View style={styles.menuCard} accessibilityRole="menu">
              <Text variant="label" color="muted2" style={styles.menuTitle}>高驰账号</Text>
              {!signedIn ? (
                <MenuRow label="登录高驰" onPress={openLogin} />
              ) : (
                <MenuRow label="切换账号" onPress={openLogin} />
              )}
              {summary?.hasSession ? (
                <MenuRow label="退出云端会话" danger disabled={busy} onPress={logoutFromMenu} />
              ) : null}
              {summary?.hasWatchKey ? (
                <MenuRow label="移除手表密钥" danger disabled={busy} onPress={forgetKeyFromMenu} />
              ) : null}
              <MenuRow label="取消" onPress={closeMenu} />
            </View>
          )}
        </View>
      </Modal>
    </View>
  );
}

function MenuRow({
  label,
  onPress,
  danger = false,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      scaleTo={0.98}
      style={[styles.menuRow, disabled && styles.menuRowDisabled]}
      accessibilityRole="menuitem"
      accessibilityLabel={label}>
      <Text variant="secondary" weight="600" color={danger ? 'err' : 'text'}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: space.screenPadding,
    marginTop: space.m,
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    padding: space.l,
  },
  head: {flexDirection: 'row', alignItems: 'center', gap: space.s},
  /* FX-2695：与设备页「手表上的表盘 / 设备信息」卡片同一套标题行：17px 线性图标直接放行首，不再加圆形底托。 */
  headIcon: {width: 17, height: 17, alignItems: 'center', justifyContent: 'center'},
  headMeta: {flex: 1, minWidth: 0, gap: 1},
  moreBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.panel2,
  },
  statusBox: {
    marginTop: space.m,
    borderRadius: radius.lg,
    backgroundColor: colors.panel2,
    paddingHorizontal: space.m,
  },
  statusRow: {flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10},
  dot: {width: 7, height: 7, borderRadius: 4},
  dotOn: {backgroundColor: colors.ok},
  dotOff: {backgroundColor: colors.line2},
  statusLabel: {width: 68},
  statusValue: {flex: 1, textAlign: 'right'},
  sep: {height: StyleSheet.hairlineWidth, backgroundColor: colors.line},
  warnBox: {
    marginTop: space.m,
    padding: space.m,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.warn,
    gap: 2,
  },
  warnMeta: {marginTop: 2},
  note: {marginTop: space.m, lineHeight: 16},
  menuStage: {
    flex: 1,
    backgroundColor: colors.overlay,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.xl,
  },
  menuCard: {
    width: '100%',
    maxWidth: 340,
    borderRadius: radius.xl,
    backgroundColor: colors.panel,
    paddingVertical: space.s,
    overflow: 'hidden',
  },
  menuTitle: {paddingHorizontal: space.l, paddingVertical: space.s},
  menuRow: {
    paddingHorizontal: space.l,
    paddingVertical: 15,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
  },
  menuRowDisabled: {opacity: 0.5},
});
