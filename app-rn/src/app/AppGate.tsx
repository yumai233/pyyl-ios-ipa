import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Linking, StyleSheet, View, AppState} from 'react-native';
import {NavigationContainer, DefaultTheme} from '@react-navigation/native';
import {colors, radius, space} from '../design/tokens';
import {Text} from '../ui/Text';
import {Button} from '../ui/Button';
import {kv} from '../data/local/kv';
import {RootNavigator} from './navigation/RootNavigator';
import {appLinking} from './navigation/linking';
import {setCrashRoute} from './crashLog';
import {setStatsAppVersion, trackAppLaunch, trackAppLaunchDone, noteAppPage, noteAppForegroundChange} from './appStats';
import {recordScreen} from './recorder/recorder';
import {OnboardingScreen} from '../features/onboarding/OnboardingScreen';
import {watchConnection} from '../ble/connection';
import {auth} from '../ble/auth';
import {readAppIntegrity, identityFromIntegrity} from './appIntegrity';
import {
  OFFICIAL_API_BASE,
  OFFICIAL_DOWNLOAD_URL,
  computeMustUpdate,
  validateOfficialPolicy,
  type PolicyShape,
} from './updatePolicy';

const POLICY_KEY = 'app:version-policy';
const ONBOARDING_KEY = 'onboarding:done';
const API = OFFICIAL_API_BASE;

type Policy = PolicyShape;

function routeNameOf(state: any): string {
  try {
    let r = state?.routes?.[state.index];
    let name = String(r?.name || '');
    let guard = 0;
    while (r?.state && guard < 6) {
      guard += 1;
      const nested = r.state;
      const nr = nested?.routes?.[nested.index];
      if (!nr) break;
      r = nr;
      name = String(nr.name || name);
    }
    return name;
  } catch {
    return '';
  }
}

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
export function AppGate({appVersion, appVersionCode}: {appVersion: string; appVersionCode: number}) {
  /* 2026-12-14（站长「不能秒开、先灰屏再白屏」）：
     启动**不再等版本接口**。以前 `state` 从 checking 开始，要等网络（最长 5s）才进主界面，
     期间只有一块纯色底 —— 看起来就是灰屏/白屏。现在先用本机缓存策略直接进，
     后台再核对；只有确实需要强制更新时才切到更新页。 */
  const [state, setState] = useState<'checking' | 'ok' | 'blocked'>('ok');
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [onboarded, setOnboarded] = useState<boolean | null>(null);
  /* 2026-12-15（FX-2290 收尾）：冷启动先进引导页时 NavigationContainer 还没挂载，
     React Navigation 的 Linking 监听还没开始；这期间到达的深链（pyyl://face/<key>）
     会丢。这里从第一帧就抓住首链 + 监听 url 事件，挂载时通过 getInitialURL 交回。 */
  const initialUrlRef = useRef<Promise<string | null> | null>(null);
  if (initialUrlRef.current === null) {
    initialUrlRef.current = Linking.getInitialURL().catch(() => null);
  }
  const pendingUrlRef = useRef<string | null>(null);
  const navRef = useRef<any>(null);
  useEffect(() => {
    const sub = Linking.addEventListener('url', ({url}) => {
      if (url) pendingUrlRef.current = url;
    });
    return () => sub.remove();
  }, []);
  /* 2026-12-16: App telemetry lifecycle — launch (cold/warm), foreground dwell flush. Optional, never blocks. */
  useEffect(() => {
    setStatsAppVersion(appVersion);
    trackAppLaunch('cold');
    const sub = AppState.addEventListener('change', next => {
      noteAppForegroundChange(next === 'active');
    });
    return () => sub.remove();
  }, [appVersion]);
  useEffect(() => {
    if (state !== 'ok' || onboarded !== true) return;
    const timer = setTimeout(() => trackAppLaunchDone(), 0);
    return () => clearTimeout(timer);
  }, [state, onboarded]);
  const linking = useMemo(
    () => ({
      ...appLinking,
      getInitialURL: async () => {
        if (pendingUrlRef.current) {
          const url = pendingUrlRef.current;
          pendingUrlRef.current = null;
          return url;
        }
        const initial = await initialUrlRef.current;
        if (initial) return initial;
        return Linking.getInitialURL().catch(() => null);
      },
    }),
    [],
  );

  useEffect(() => {
    void kv
      .get<boolean>(ONBOARDING_KEY)
      .then(v => setOnboarded(v === true))
      .catch(() => setOnboarded(true));
  }, []);

  /* FX-2667（站长：「App 打开后不会自己连手表，非得我手动；机制我希望和 Link 一样」）：
     启动顺序 = 先恢复高驰登录与本机记住的设备列表（先有账号密钥，自动连上才能做 SystemBind），
     再静默连回上次记住的手表（watchConnection.bootstrap）。不弹权限、不挡首屏；
     没有权限 / 不在范围 / 身份不符时安静失败，设备页仍可手动重连或扫描。 */
  useEffect(() => {
    if (onboarded !== true || state !== 'ok') return;
    let alive = true;
    (async () => {
      await auth.restore().catch(() => false);
      if (!alive) return;
      await watchConnection.refreshKnown().catch(() => []);
      if (alive) void watchConnection.bootstrap();
    })();
    return () => {
      alive = false;
    };
  }, [onboarded, state]);

  /* 回前台：先恢复登录态（如果掉了），再静默连回上次的手表（60 秒冷却，不会频繁轰炸蓝牙）。 */
  useEffect(() => {
    if (onboarded !== true || state !== 'ok') return;
    const sub = AppState.addEventListener('change', next => {
      if (next !== 'active') return;
      if (!auth.isLoggedIn()) {
        void auth.restore().catch(() => false).finally(() => { void watchConnection.connectSilently(); });
        return;
      }
      void watchConnection.connectSilently();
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
        /* FX-SECURITY-P1：先用本机安装包身份核对官方更新元数据（包名 / 签名证书指纹 / SHA-256 / 防回退）。 */
        const integrity = await readAppIntegrity().catch(() => null);
        const local = identityFromIntegrity(integrity, {versionCode: appVersionCode});
        const res = await fetch(`${API}/api/public/app/version?versionCode=${appVersionCode}`, {
          headers: {Accept: 'application/json'},
        });
        const body = (await res.json()) as Policy & {ok?: boolean};
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const checked = validateOfficialPolicy(body, local);
        if (!checked.ok) throw new Error(`policy rejected: ${checked.reason}`);
        const clean = checked.policy;
        await kv.set(POLICY_KEY, {at: Date.now(), ...clean}).catch(() => {});
        if (!alive) return;
        clearTimeout(timer);
        setPolicy(clean);
        setState(clean.mustUpdate ? 'blocked' : 'ok');
      } catch {
        /* 断网或响应不可信：只使用上次已校验的缓存策略；没有合法缓存就放行，不能把离线用户锁死。 */
        const cached = await kv.get<Policy & {at?: number}>(POLICY_KEY).catch(() => null);
        if (!alive) return;
        clearTimeout(timer);
        const integrity = await readAppIntegrity().catch(() => null);
        const local = identityFromIntegrity(integrity, {versionCode: appVersionCode});
        const checked = validateOfficialPolicy(cached, local);
        if (checked.ok && computeMustUpdate(checked.policy, appVersionCode)) {
          setPolicy(checked.policy);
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
          label="去官网下载最新版"
          full
          onPress={() => {
            void Linking.openURL(policy?.updateUrl || OFFICIAL_DOWNLOAD_URL);
          }}
          style={styles.blockedBtn}
        />
        <Text variant="label" color="muted2" align="center" style={styles.blockedHint}>
          请只通过官方渠道 pyyl.club 下载最新版。若系统提示签名不一致，请先回草稿页导出草稿与预览图备份，再卸载重装并重新导入。
        </Text>
      </View>
    );
  }

  /* 本地引导状态还没读出来（通常几十毫秒）：保持同一块底色，避免"先白一下再进"。 */
  if (onboarded === null) {
    return <View style={styles.checking} />;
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
      ref={navRef}
      theme={navTheme}
      linking={linking}
      onReady={() => {
        try {
          const r = navRef.current?.getCurrentRoute?.();
          const name = String(r?.name || 'Home');
          noteAppPage(name);
          recordScreen(name);
        } catch {
          /* 忽略 */
        }
      }}
      /* FX-2237au：把「当前页面」记下来当崩溃面包屑（只写本机）。 */
      onStateChange={state => {
        try {
          const name = routeNameOf(state);
          if (name) {
            setCrashRoute(name);
            noteAppPage(name);
            recordScreen(name);
          }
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
