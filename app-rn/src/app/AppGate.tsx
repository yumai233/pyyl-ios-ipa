import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Animated, AppState, Clipboard, Linking, Modal, Pressable as RNPressable, ScrollView, StyleSheet, View} from 'react-native';
import {NavigationContainer, DefaultTheme} from '@react-navigation/native';
import {colors, radius, space} from '../design/tokens';
import {dur} from '../design/motion';
import {isAndroid} from '../design/platform';
import {Text} from '../ui/Text';
import {Button} from '../ui/Button';
import {kv} from '../data/local/kv';
import {RootNavigator} from './navigation/RootNavigator';
import {appLinking} from './navigation/linking';
import {setCrashRoute, primeCrashNotice} from './crashLog';
import {setStatsAppVersion, trackAppLaunch, trackAppLaunchDone, noteAppPage, noteAppForegroundChange} from './appStats';
import {recordScreen} from './recorder/recorder';
import {OnboardingScreen} from '../features/onboarding/OnboardingScreen';
import {watchConnection} from '../ble/connection';
import {auth} from '../ble/auth';
import {readAppIntegrity, identityFromIntegrity} from './appIntegrity';
import {DEFAULT_FOLLOW_CONFIG, WECHAT_OA_NAME} from './follow-links';
import {
  DEFAULT_PROMPT_BUTTON,
  DEFAULT_PROMPT_TITLE,
  OFFICIAL_API_BASE,
  validateOfficialPolicy,
  type PolicyShape,
} from './updatePolicy';

const ONBOARDING_KEY = 'onboarding:done';
/* 2026-12-25：首次打开 App 的 10 秒告知弹窗，只弹一次（本机记录，重装/清数据后才会再弹）。 */
const FIRST_NOTICE_KEY = 'notice:firstLaunch:20261225';
const FIRST_NOTICE_SECONDS = 10;
const API = OFFICIAL_API_BASE;
const CHECK_TIMEOUT_MS = 8000;
/* 静默检查节奏：启动一次；前台每 60 秒一次；每次回前台立即补查（后台禁用/提示保存后切回 App 立刻生效）。 */
const PERIODIC_CHECK_MS = 60 * 1000;
const INTEGRITY_TIMEOUT_MS = 1500;
const WECHAT_OA = WECHAT_OA_NAME || DEFAULT_FOLLOW_CONFIG.wechatName;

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
 * 启动闸门（2026-12-24 站长新口径）：
 * - 不再阻塞启动（不显示任何版本检查/校验页面）；用户直接进入 App；
 * - 版本检查在后台静默执行：启动一次 + 前台周期检查（回前台也会补查），
 *   请求走 `lite=1`：服务端判定无需更新时返回 204 空正文，只有必须更新才回一小段策略；
 * - 网络失败 / 服务器不可达 / 响应不可信 ⇒ 直接忽略，本次正常使用；
 * - 只有成功连上服务器且明确 `mustUpdate` 时，才弹不可关闭的强更新弹窗，
 *   引导用户去微信公众号「跑有引力」更新。不做开屏动画。
 */
export function AppGate({appVersion, appVersionCode}: {appVersion: string; appVersionCode: number}) {
  const [mustUpdatePolicy, setMustUpdatePolicy] = useState<Policy | null>(null);
  const [onboarded, setOnboarded] = useState<boolean | null>(null);
  const [copiedHint, setCopiedHint] = useState(false);
  const [firstNoticeVisible, setFirstNoticeVisible] = useState(false);
  const [noticeLeft, setNoticeLeft] = useState(FIRST_NOTICE_SECONDS);
  const modalOpacity = useRef(new Animated.Value(0)).current;
  const modalScale = useRef(new Animated.Value(0.96)).current;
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
    if (onboarded !== true) return;
    const timer = setTimeout(() => trackAppLaunchDone(), 0);
    return () => clearTimeout(timer);
  }, [onboarded]);
  /* 启动时静默记录本次启动时间，并把「上次运行留下的卡死/闪退记录」留在内存里给设置页用（不弹横幅）。 */
  useEffect(() => {
    void primeCrashNotice();
  }, []);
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
    void kv
      .get<boolean>(FIRST_NOTICE_KEY)
      .then(seen => {
        if (seen !== true) setFirstNoticeVisible(true);
      })
      .catch(() => {});
  }, []);

  /* 首次告知弹窗：必须等满 10 秒才允许点「我知道了」；点完写入本机，此后不再弹。 */
  useEffect(() => {
    if (!firstNoticeVisible || onboarded !== true) return;
    setNoticeLeft(FIRST_NOTICE_SECONDS);
    const timer = setInterval(() => {
      setNoticeLeft(prev => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [firstNoticeVisible, onboarded]);

  /* FX-2667（站长：「App 打开后不会自己连手表，非得我手动；机制我希望和 Link 一样」）：
     启动顺序 = 先恢复高驰登录与本机记住的设备列表（先有账号密钥，自动连上才能做 SystemBind），
     再静默连回上次记住的手表（watchConnection.bootstrap）。不弹权限、不挡首屏；
     没有权限 / 不在范围 / 身份不符时安静失败，设备页仍可手动重连或扫描。 */
  useEffect(() => {
    if (onboarded !== true) return;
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
  }, [onboarded]);

  /* FX-2791：退后台/划掉前把高驰凭据再读回校验落盘一次，防止偶发写盘失败导致下次打开登录消失。 */
  useEffect(() => {
    if (onboarded !== true) return;
    const sub = AppState.addEventListener('change', next => {
      if (next !== 'active' && auth.isLoggedIn()) {
        void auth.flushCredential().catch(() => false);
      }
    });
    return () => sub.remove();
  }, [onboarded]);

  /* 回前台：先恢复登录态（如果掉了），再静默连回上次的手表（60 秒冷却，不会频繁轰炸蓝牙）。 */
  useEffect(() => {
    if (onboarded !== true) return;
    const sub = AppState.addEventListener('change', next => {
      if (next !== 'active') return;
      if (!auth.isLoggedIn()) {
        void auth.restore().catch(() => false).finally(() => { void watchConnection.connectSilently(); });
        return;
      }
      void watchConnection.connectSilently();
    });
    return () => sub.remove();
  }, [onboarded]);

  /* 静默版本检查：绝不影响首屏，也绝不显示「检查中/校验失败」。 */
  const checkingRef = useRef(false);
  const lastCheckAtRef = useRef(0);
  const silentCheck = useCallback(async () => {
    if (checkingRef.current) return;
    checkingRef.current = true;
    lastCheckAtRef.current = Date.now();
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      /* 本机身份读取限时 1.5s：原生模块异常/挂起时不能拖死版本检查（checkingRef 永不复位曾经导致再也不查）。 */
      const integrity = await Promise.race([
        readAppIntegrity().catch(() => null),
        new Promise<null>(resolve => setTimeout(() => resolve(null), INTEGRITY_TIMEOUT_MS)),
      ]);
      const local = identityFromIntegrity(integrity, {versionCode: appVersionCode});
      const controller = new AbortController();
      timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
      const qs =
        `lite=1&platform=${isAndroid ? 'android' : 'ios'}` +
        `&versionCode=${encodeURIComponent(String(appVersionCode))}` +
        `&versionName=${encodeURIComponent(String(appVersion || ''))}&_=${Date.now()}`;
      const res = await fetch(`${API}/api/public/app/version?${qs}`, {
        headers: {Accept: 'application/json', 'Cache-Control': 'no-cache'},
        cache: 'no-store',
        signal: controller.signal,
      });
      /* 204 = 已是最新 / 无需更新：服务端不下发任何正文，流量最小。 */
      if (res.status === 204) return;
      if (!res.ok) return;
      const knownFrom = (raw: any): {version: string; versionCode: number} | null => {
        const k = raw && typeof raw === 'object' ? raw : null;
        const vc = Number(k?.versionCode) || 0;
        return vc > 0 ? {version: String(k?.version || ''), versionCode: vc} : null;
      };
      const body = (await res.json()) as Policy & {ok?: boolean};
      const latestKnown = knownFrom((body as any)?.latestKnown);
      const checked = validateOfficialPolicy(body, local);
      if (checked.ok) {
        if (checked.policy.mustUpdate) setMustUpdatePolicy({...checked.policy, latestKnown});
        return;
      }
      /* 2026-12-25：后台「禁用版本」必须绝对生效。最新版元数据缺失/过期/与当前包身份不一致时
         validateOfficialPolicy 会整份拒绝；但禁用标记本身来自官方 HTTPS 策略接口，仍要拦截。
         只取禁用/提示字段，不信任其中的下载地址或包信息。 */
      const raw = body as any;
      const rawPolicy = raw?.policy && typeof raw.policy === 'object' ? raw.policy : {};
      if (raw?.ok === true && rawPolicy.disabled === true) {
        const rawPrompt = raw?.prompt && typeof raw.prompt === 'object' ? raw.prompt : {};
        setMustUpdatePolicy({
          ok: true,
          mustUpdate: true,
          latest: null,
          latestKnown: knownFrom(raw?.latestKnown),
          policy: {
            forceUpdate: false,
            minVersionCode: 0,
            note: String(rawPolicy.note || ''),
            promptTitle: String(rawPolicy.promptTitle || ''),
            promptButton: String(rawPolicy.promptButton || ''),
            updatedAt: String(rawPolicy.updatedAt || ''),
            disabled: true,
          },
          prompt: {
            title: String(rawPrompt.title || rawPolicy.promptTitle || DEFAULT_PROMPT_TITLE).trim().slice(0, 60),
            message: String(rawPrompt.message || rawPolicy.note || raw?.message || '').trim().slice(0, 500),
            buttonLabel: String(rawPrompt.buttonLabel || rawPolicy.promptButton || DEFAULT_PROMPT_BUTTON).trim().slice(0, 30),
            hint: String(rawPrompt.hint || rawPolicy.promptHint || '').trim().slice(0, 200),
          },
          updateUrl: `${OFFICIAL_API_BASE}/download`,
          downloadUrl: `${OFFICIAL_API_BASE}/download/latest.apk`,
          message: String(raw?.message || rawPolicy.note || ''),
        });
      }
    } catch {
      /* 没网 / 超时 / 服务器维护：彻底静默，正常让用户用。 */
    } finally {
      if (timer) clearTimeout(timer);
      checkingRef.current = false;
    }
  }, [appVersion, appVersionCode]);

  useEffect(() => {
    void silentCheck();
    const interval = setInterval(() => {
      if (AppState.currentState === 'active') void silentCheck();
    }, PERIODIC_CHECK_MS);
    const sub = AppState.addEventListener('change', next => {
      if (next === 'active') void silentCheck();
    });
    return () => {
      clearInterval(interval);
      sub.remove();
    };
  }, [silentCheck]);

  const copyWechat = useCallback(() => {
    try {
      Clipboard.setString(WECHAT_OA);
      setCopiedHint(true);
    } catch {
      /* 忽略 */
    }
  }, []);

  useEffect(() => {
    if (!mustUpdatePolicy) return;
    setCopiedHint(false);
    modalOpacity.setValue(0);
    modalScale.setValue(0.96);
    Animated.parallel([
      Animated.timing(modalOpacity, {toValue: 1, duration: dur.normal, useNativeDriver: true}),
      Animated.spring(modalScale, {toValue: 1, damping: 20, stiffness: 220, mass: 0.7, useNativeDriver: true}),
    ]).start();
  }, [mustUpdatePolicy, modalOpacity, modalScale]);

  /* 2026-12-25：只留一个橙色主按钮，点击直接复制「跑有引力」；文案/标题/正文/下方说明全由后台下发。 */
  const promptButtonLabel = mustUpdatePolicy?.prompt?.buttonLabel || DEFAULT_PROMPT_BUTTON;
  const promptHint = mustUpdatePolicy?.prompt?.hint || `请前往微信公众号「${WECHAT_OA}」更新版本：在微信搜索并关注公众号，按菜单提示下载安装最新版。`;
  const promptGuideWechat = /公众号|微信/.test(promptButtonLabel) || /公众号|微信/.test(promptHint);
  const latestKnown = mustUpdatePolicy?.latestKnown || (mustUpdatePolicy?.latest ? {version: mustUpdatePolicy.latest.version, versionCode: mustUpdatePolicy.latest.versionCode} : null);

  const updateModal = (
    <Modal
      visible={Boolean(mustUpdatePolicy)}
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={() => {
        /* 强更新弹窗不允许返回键跳过 */
      }}>
      <Animated.View style={[styles.modalMask, {opacity: modalOpacity}]}>
        <RNPressable style={StyleSheet.absoluteFill} onPress={() => {}} accessibilityLabel="需要更新" />
        <Animated.View style={[styles.modalCard, {transform: [{scale: modalScale}]}]} accessibilityViewIsModal>
          <Text variant="headline" weight="800" align="center">
            {mustUpdatePolicy?.prompt?.title || DEFAULT_PROMPT_TITLE}
          </Text>
          <Text variant="secondary" color="muted" align="center" style={styles.modalMsg}>
            {mustUpdatePolicy?.prompt?.message ||
              mustUpdatePolicy?.message ||
              `当前版本 v${appVersion} 已停止服务，请更新到最新版后继续使用。`}
          </Text>
          <View style={styles.modalVersions}>
            <Text variant="label" color="muted2" align="center">
              云端最新版本：{latestKnown?.version ? `v${latestKnown.version}` : '—'}{latestKnown?.versionCode ? `（versionCode ${latestKnown.versionCode}）` : ''}
            </Text>
            <Text variant="label" color="muted2" align="center">
              当前版本：v{appVersion}（versionCode {appVersionCode}）
            </Text>
          </View>
          {promptGuideWechat ? (
            <View style={styles.modalGuide}>
              <Text variant="caption" color="muted" align="center" style={styles.modalGuideHint}>
                {promptHint}
              </Text>
            </View>
          ) : null}
          <Button label={promptButtonLabel} full onPress={copyWechat} />
          {copiedHint ? (
            <Text variant="label" color="ok" align="center">
              已复制「{WECHAT_OA}」，去微信搜索关注即可
            </Text>
          ) : null}
        </Animated.View>
      </Animated.View>
    </Modal>
  );

  /* 首次打开的 10 秒告知（只弹一次，存本机）。 */
  const firstNoticeModal = (
    <Modal visible={firstNoticeVisible && onboarded === true} transparent animationType="fade" statusBarTranslucent onRequestClose={() => {}}>
      <View style={styles.modalMask}>
        <View style={styles.modalCard} accessibilityViewIsModal>
          <Text variant="headline" weight="800" align="center">
            欢迎使用跑有引力
          </Text>
          <ScrollView style={styles.noticeScroll} showsVerticalScrollIndicator={false}>
            <Text variant="secondary" color="muted" style={styles.noticeText}>
              这个 App 刚开始构建，还有很多不足，欢迎大家多多提建议，一块帮我们把它建设得更好。
            </Text>
            <Text variant="secondary" color="muted" style={styles.noticeText}>
              未来网页端会逐步下线，App 端才是以后的安装方式。最主要的原因是网页太容易崩，服务器一旦出问题就没办法下载安装，所以还是希望大家能够在手机上安装。
            </Text>
            <Text variant="secondary" color="muted" style={styles.noticeText}>
              我们的上游来自 CorosLink，感谢 Andy 老师的技术成果。
            </Text>
          </ScrollView>
          <Button
            label={noticeLeft > 0 ? `请稍候 ${noticeLeft}s` : '我知道了'}
            disabled={noticeLeft > 0}
            full
            onPress={() => {
              setFirstNoticeVisible(false);
              void kv.set(FIRST_NOTICE_KEY, true).catch(() => {});
            }}
          />
        </View>
      </View>
    </Modal>
  );

/* 本地引导状态还没读出来（通常几十毫秒）：保持同一块底色，避免"先白一下再进"。
     版本检查完全在后台静默执行，这里不显示任何检查/校验页面。 */
  if (onboarded === null) {
    return <View style={styles.checking} />;
  }

  /* 首次进入（或开发者模式重走）：先登录高驰、当场连手表，连上就进首页。 */
  if (onboarded === false) {
    return (
      <>
        <OnboardingScreen
          onDone={() => {
            setOnboarded(true);
            void kv.set(ONBOARDING_KEY, true).catch(() => {});
          }}
        />
        {updateModal}
      </>
    );
  }

  return (
    <>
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
      {firstNoticeModal}
      {updateModal}
    </>
  );
}

const styles = StyleSheet.create({
  checking: {flex: 1, backgroundColor: colors.bg},
  modalMask: {
    flex: 1,
    backgroundColor: 'rgba(20,14,10,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.xxl,
  },
  modalCard: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: colors.panel,
    borderRadius: radius.xl,
    padding: space.xl,
    gap: space.m,
  },
  modalMsg: {lineHeight: 22},
  modalVersions: {gap: 2},
  modalGuide: {
    marginTop: space.xs,
    padding: space.m,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    gap: 4,
  },
  modalGuideHint: {lineHeight: 18},
  noticeScroll: {maxHeight: 300},
  noticeText: {lineHeight: 22, marginBottom: space.s},
});