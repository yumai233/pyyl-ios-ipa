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
  validateOfficialPolicy,
  type PolicyShape,
} from './updatePolicy';

const ONBOARDING_KEY = 'onboarding:done';
const API = OFFICIAL_API_BASE;
const CHECK_TIMEOUT_MS = 10000;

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
 * 启动先联网校验版本，再决定进主界面 / 更新提示 / 重试页。
 * - 2026-12-24 站长新口径：每次启动都必须实时联网核对，不允许用本地缓存或断网放行绕过；
 * - 低于最低 versionCode、被后台禁用或强制更新时，显示后台可配置的提示内容；
 * - 网络失败/响应不可信 ⇒ 停在重试页，不进入主界面；
 * - 校验通过后正常进入 App；不做开屏动画。
 */
export function AppGate({appVersion, appVersionCode}: {appVersion: string; appVersionCode: number}) {
  const [state, setState] = useState<'checking' | 'ok' | 'blocked' | 'error'>('checking');
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [retryKey, setRetryKey] = useState(0);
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
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
    (async () => {
      try {
        /* FX-SECURITY-P1：先用本机安装包身份核对官方更新元数据（包名 / 签名证书指纹 / SHA-256 / 防回退）。
           FX-2764：每次启动实时联网校验，cache: 'no-store' + 时间戳，不读本地策略缓存，失败也不放行。 */
        const integrity = await readAppIntegrity().catch(() => null);
        const local = identityFromIntegrity(integrity, {versionCode: appVersionCode});
        const res = await fetch(`${API}/api/public/app/version?versionCode=${appVersionCode}&_=${Date.now()}`, {
          headers: {Accept: 'application/json', 'Cache-Control': 'no-cache'},
          cache: 'no-store',
          signal: controller.signal,
        });
        const body = (await res.json()) as Policy & {ok?: boolean};
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const checked = validateOfficialPolicy(body, local);
        if (!checked.ok) throw new Error(`policy rejected: ${checked.reason}`);
        if (!alive) return;
        clearTimeout(timer);
        setPolicy(checked.policy);
        setState(checked.policy.mustUpdate ? 'blocked' : 'ok');
      } catch {
        if (!alive) return;
        clearTimeout(timer);
        setPolicy(null);
        setState('error');
      }
    })();
    return () => {
      alive = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [appVersionCode, retryKey]);

  const retryCheck = () => {
    setPolicy(null);
    setState('checking');
    setRetryKey(k => k + 1);
  };

  if (state === 'checking') {
    return (
      <View style={styles.checking}>
        <Text variant="label" color="muted2" align="center">
          正在检查版本…
        </Text>
      </View>
    );
  }

  if (state === 'error') {
    return (
      <View style={styles.blocked}>
        <Text variant="headline" weight="700" align="center">
          无法验证版本
        </Text>
        <Text variant="caption" color="muted" align="center" style={styles.blockedText}>
          当前无法联网核对版本信息，请检查网络后重试。
        </Text>
        <Button
          label="重新检查"
          full
          onPress={retryCheck}
          style={styles.blockedBtn}
        />
      </View>
    );
  }

  if (state === 'blocked') {
    const latest = policy?.latest;
    const promptTitle = policy?.prompt?.title || '需要更新';
    const promptMessage =
      policy?.message || policy?.prompt?.message || `当前版本 v${appVersion} 已停止服务，请更新到最新版后继续使用。`;
    const promptButton = policy?.prompt?.buttonLabel || '去官网下载最新版';
    return (
      <View style={styles.blocked}>
        <Text variant="headline" weight="700" align="center">
          {promptTitle}
        </Text>
        <Text variant="caption" color="muted" align="center" style={styles.blockedText}>
          {promptMessage}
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
          label={promptButton}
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
  checking: {flex: 1, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center'},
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
