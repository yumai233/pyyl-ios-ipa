import React, {useEffect, useState} from 'react';
import {Linking, StyleSheet, View, AppState} from 'react-native';
import {NavigationContainer, DefaultTheme} from '@react-navigation/native';
import {colors, radius, space} from '../design/tokens';
import {Text} from '../ui/Text';
import {Button} from '../ui/Button';
import {kv} from '../data/local/kv';
import {RootNavigator} from './navigation/RootNavigator';
import {appLinking} from './navigation/linking';
import {setCrashRoute} from './crashLog';
import {OnboardingScreen} from '../features/onboarding/OnboardingScreen';
import {watchConnection} from '../ble/connection';
import {auth} from '../ble/auth';

const POLICY_KEY = 'app:version-policy';
const ONBOARDING_KEY = 'onboarding:done';
const API = 'https://pyyl.club';
/* 站长 2026-12-10：强制更新只引导去公众号，不再给网页下载页。 */
const APP_UPDATE_URL = 'https://weixin.qq.com/r/mp/OBFyatLEkI-vrZYJ90Qq';

type Policy = {
  mustUpdate: boolean;
  latest: {version: string; versionCode: number; size: number; notes?: string[]} | null;
  policy: {forceUpdate: boolean; minVersionCode: number; note: string; disabled?: boolean};
  updateUrl?: string;
  message: string;
};

const navTheme = {
  ...DefaultTheme,
  colors: {
    ...DefaultTheme.colors,
    background: colors.bg,
    card: colors.bg,
    text: colors.text,
    border: colors.line,
    primary: colors.accent,
  },
};

/**
 * 启动只做一件事：联网读版本策略。
 * - 默认允许多个版本同时用；
 * - 后台点了「强制最新」/ 设了最低 versionCode，低于它的 App 锁在更新页；
 * - 不做开屏动画；检查期间只有一块纯色底。
 */
export function AppGate({appVersion, appVersionCode}: {appVersion: string; appVersionCode: number}) {  const [state, setState] = useState<'checking' | 'ok' | 'blocked'>('checking');
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [onboarded, setOnboarded] = useState<boolean | null>(null);

  useEffect(() => {
    void kv
      .get<boolean>(ONBOARDING_KEY)
      .then(v => setOnboarded(v === true))
      .catch(() => setOnboarded(true));
  }, []);

  /* FX-2171（站长 2026-12-11）：「打开软件默认自动连接上次连接过的手表」。
     FX-2198：先把固化的高驰登录恢复回来，再连表（SystemBind 认证要用账号密钥）。 */
  useEffect(() => {
    if (onboarded !== true || state !== 'ok') return;
    let alive = true;
    (async () => {
      await auth.restore().catch(() => false);
      if (alive) void watchConnection.bootstrap();
    })();
    return () => {
      alive = false;
    };
  }, [onboarded, state]);

  /* FX-2237j：闪退/切后台再回来时，如果会话还没恢复（引擎冷启动/网络慢），回前台自动再试一次。 */
  useEffect(() => {
    if (onboarded !== true || state !== 'ok') return;
    const sub = AppState.addEventListener('change', next => {
      if (next === 'active' && !auth.isLoggedIn()) {
        void auth.restore().catch(() => false);
      }
    });
    return () => sub.remove();
  }, [onboarded, state]);

  useEffect(() => {
    let alive = true;
    const timer = setTimeout(() => {
      if (alive) setState('ok');
    }, 5000);
    (async () => {
      try {
        const res = await fetch(`${API}/api/public/app/version?versionCode=${appVersionCode}`, {
          headers: {Accept: 'application/json'},
        });
        const body = (await res.json()) as Policy & {ok?: boolean};
        if (!res.ok || body?.ok !== true) throw new Error(`HTTP ${res.status}`);
        await kv.set(POLICY_KEY, {at: Date.now(), ...body}).catch(() => {});
        if (!alive) return;
        clearTimeout(timer);
        setPolicy(body);
        setState(body.mustUpdate ? 'blocked' : 'ok');
      } catch {
        /* 断网：用上次缓存的策略；没有缓存就放行，不能把离线用户锁死。 */
        const cached = await kv.get<Policy & {at?: number}>(POLICY_KEY).catch(() => null);
        if (!alive) return;
        clearTimeout(timer);
        const required = Number(cached?.policy?.minVersionCode) || 0;
        const disabled = cached?.policy?.disabled === true;
        const must = disabled || Boolean(cached?.latest && appVersionCode > 0 && appVersionCode < required);
        if (must) {
          setPolicy(cached);
          setState('blocked');
        } else {
          setState('ok');
        }
      }
    })();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [appVersionCode]);

  if (state === 'checking') {
    return <View style={styles.checking} />;
  }

  if (state === 'blocked') {
    const latest = policy?.latest;
    return (
      <View style={styles.blocked}>
        <Text variant="headline" weight="700" align="center">
          需要更新
        </Text>
        <Text variant="caption" color="muted" align="center" style={styles.blockedText}>
          {policy?.message ||
            `当前版本 v${appVersion} 已停止服务，请更新到最新版后继续使用。`}
        </Text>
        {latest ? (
          <Text variant="label" color="muted2" align="center" style={styles.blockedMeta}>
            最新版 v{latest.version}（versionCode {latest.versionCode}）
          </Text>
        ) : null}
        {latest?.notes?.length ? (
          <View style={styles.notes}>
            <Text variant="caption" weight="600" style={styles.notesTitle}>
              这次改了什么
            </Text>
            {latest.notes.slice(0, 6).map((n, i) => (
              <Text key={`${i}-${n}`} variant="label" color="muted" style={styles.noteItem}>
                · {n}
              </Text>
            ))}
          </View>
        ) : null}
        <Button
          label="去公众号下载最新版"
          full
          onPress={() => {
            void Linking.openURL(policy?.updateUrl || APP_UPDATE_URL);
          }}
          style={styles.blockedBtn}
        />
        <Text variant="label" color="muted2" align="center" style={styles.blockedHint}>
          在微信里打开「引力表盘」公众号，下载最新版覆盖安装，不会丢数据。
        </Text>
      </View>
    );
  }

  /* 首次进入（或开发者模式重走）：先登录高驰、当场连手表，连上就进首页。 */
  if (onboarded === false) {
    return (
      <OnboardingScreen
        onDone={() => {
          setOnboarded(true);
          void kv.set(ONBOARDING_KEY, true).catch(() => {});
        }}
      />
    );
  }

  return (
    <NavigationContainer
      theme={navTheme}
      linking={appLinking}
      /* FX-2237au：把「当前页面」记下来当崩溃面包屑（只写本机）。 */
      onStateChange={state => {
        try {
          setCrashRoute(String(state?.routes?.[state.index]?.name ?? ''));
        } catch {
          /* 忽略 */
        }
      }}>
      <RootNavigator appVersion={appVersion} />
    </NavigationContainer>
  );
}

const styles = StyleSheet.create({
  checking: {flex: 1, backgroundColor: colors.bg},
  blocked: {
    flex: 1,
    backgroundColor: colors.bg,
    paddingHorizontal: space.xxl,
    paddingTop: 160,
  },
  blockedText: {marginTop: space.m, lineHeight: 22},
  blockedMeta: {marginTop: space.s},
  notes: {
    marginTop: space.l,
    alignSelf: 'stretch',
    padding: space.m,
    borderRadius: radius.md,
    backgroundColor: colors.panel,
    gap: 4,
  },
  notesTitle: {marginBottom: 2},
  noteItem: {lineHeight: 18},
  blockedBtn: {marginTop: space.xl},
  blockedHint: {marginTop: space.m},
});
