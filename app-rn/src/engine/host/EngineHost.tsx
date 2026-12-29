import React, {useCallback, useEffect, useRef, useState} from 'react';
import {StyleSheet, View} from 'react-native';
import {isAndroid} from '../../design/platform';
import {WebView} from 'react-native-webview';
import {
  bootEngineInPage,
  handleEngineMessage,
  handleEngineNavUrl,
  isEngineReady,
  markEngineReady,
  registerEngineInject,
  rejectEngineWaiters,
  setEngineBootError,
  setEngineReloadHandler,
} from './client';
import {subscribeEngineHost} from './mount';
import {logRuntime} from '../../app/diagnostics/runtimeLog';

/**
 * 隐藏引擎舱：1×1、不可点，**按需挂载**。
 * 只做编译 BIN / 登录 COROS / 挑战签名；不渲染任何 UI。
 *
 * 2026-12-14：以前常驻在 App 根部，首页也要付一个远程 WebView 的启动开销；
 * 现在只有 callEngine 第一次被调用时才挂（编辑器预览 / 编译 / 登录）。
 * FX-2720：不再联网拉远端 engine 页面 —— 直接加载包内
 * engine-inline.generated.ts 的 ENGINE_HTML（与 App assets / src/web/engine 同源构建），
 * 用 HTTPS baseUrl 让 WebView 走 loadDataWithBaseURL / loadHTMLString:baseURL:，
 * 保证 window.isSecureContext === true 且 crypto.subtle 可用（离线也能登录恢复/签名）。
 *
 * 2026-12-28（鸿蒙卓易通登录卡「引擎舱还在加载」）：
 * 卓易通兼容层上 loadDataWithBaseURL 小壳 + evaluateJavascript 注入 / JS Interface 桥可能失效。
 * Android 增加两重兜底：
 *   ① 7~8 秒等不到 ready 就换成 APK 内的自包含文件页 file:///android_asset/engine/engine-host.html
 *      （WebView.loadUrl 不走 Binder，脚本随页面自己执行，不靠注入启动）；
 *      file 页若报 WebCrypto 不可用会自动再切回 HTTPS 壳模式，两种交替重试。
 *   ② 引擎页发现 window.ReactNativeWebView 不存在时，用 pyyl-engine:// 隐藏 iframe 发消息，
 *      这里通过 onShouldStartLoadWithRequest 拦截并拼回（不依赖 addJavascriptInterface）。
 */
const ENGINE_BASE_URL = 'https://pyyl.club/';
const ENGINE_FILE_URI = 'file:///android_asset/engine/engine-host.html';
const MAX_BOOT_ATTEMPTS = 6;

type EngineMode = 'inject' | 'file' | 'inline';
type EngineSource =
  | {kind: 'file'; uri: string}
  | {kind: 'html'; html: string; baseUrl: string; boot?: {bundle: string; runtime: string}};

export function EngineHost() {
  const ref = useRef<WebView | null>(null);
  const [on, setOn] = useState(false);
  /* 2026-12-19：Android WebView 渲染进程崩溃/被系统回收后（大素材编译/预览时可能发生），
     旧实例已经死掉；必须换 key 重新挂载，否则后续编译/安装一直等不到 ready。 */
  const [epoch, setEpoch] = useState(0);
  const epochRef = useRef(0);
  /* 2026-12-28 二次修复：Android 默认直接走 APK 内的自包含文件页（脚本随页面加载执行），
     不再先依赖 loadDataWithBaseURL 壳 + evaluateJavascript 注入 —— VIVO / 鸿蒙卓易通等
     机型上 onLoadEnd 时机的注入或 JS Interface 不可靠，会直接卡/秒报「引擎舱还在加载」。
     文件页若报 WebCrypto 不可用 / 加载失败，再切换回 HTTPS 壳注入，两种互为兜底。 */
  const modeRef = useRef<EngineMode>(isAndroid ? 'file' : 'inline');
  const sourceCacheRef = useRef<Partial<Record<EngineMode, EngineSource>>>({});
  const bootedEpochRef = useRef(-1);
  const watchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stageRef = useRef({loaded: false, failures: 0, error: ''});

  const getEngineSource = useCallback((mode: EngineMode): EngineSource => {
    const cached = sourceCacheRef.current[mode];
    if (cached) return cached;
    let source: EngineSource;
    if (mode === 'file') {
      source = {kind: 'file', uri: ENGINE_FILE_URI};
    } else if (mode === 'inject') {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const {ENGINE_SHELL_HTML, ENGINE_BUNDLE_JS, ENGINE_RUNTIME_JS} =
        require('./engine-boot.generated') as typeof import('./engine-boot.generated');
      source = {
        kind: 'html',
        html: ENGINE_SHELL_HTML,
        baseUrl: ENGINE_BASE_URL,
        boot: {bundle: ENGINE_BUNDLE_JS, runtime: ENGINE_RUNTIME_JS},
      };
    } else {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const {ENGINE_HTML} = require('./engine-inline.generated') as typeof import('./engine-inline.generated');
      source = {kind: 'html', html: ENGINE_HTML, baseUrl: ENGINE_BASE_URL};
    }
    sourceCacheRef.current[mode] = source;
    return source;
  }, []);

  const advanceMode = useCallback((reason: string, countFailure = true) => {
    const stage = stageRef.current;
    if (countFailure) stage.failures += 1;
    if (reason) stage.error = reason;
    logRuntime('engine', 'advance-mode', {
      reason,
      countFailure,
      failures: stage.failures,
      mode: modeRef.current,
      loaded: stage.loaded,
      epoch: epochRef.current,
    });
    if (countFailure && stage.failures >= MAX_BOOT_ATTEMPTS) {
      const detail = `引擎页一直没就绪（尝试 ${stage.failures} 次；最后模式=${modeRef.current}，页面加载=${stage.loaded ? '是' : '否'}，原因=${stage.error || '未知'}）`;
      setEngineBootError(detail);
      rejectEngineWaiters(detail);
      /* 不把 WebView 永久停在坏状态：过一会儿把计数清零再轮换两种加载方式，
         用户下次点登录/编译时仍有机会成功（偶发初始化卡住可自愈）。 */
      if (retryRef.current) clearTimeout(retryRef.current);
      retryRef.current = setTimeout(() => {
        retryRef.current = null;
        if (isEngineReady()) return;
        stage.failures = 0;
        stage.error = '';
        advanceMode('自动重试', false);
      }, 10000);
      return;
    }
    registerEngineInject(null);
    stage.loaded = false;
    if (isAndroid) modeRef.current = modeRef.current === 'inject' ? 'file' : 'inject';
    epochRef.current += 1;
    setEpoch(epochRef.current);
  }, []);

  useEffect(() => subscribeEngineHost(() => setOn(true)), []);

  useEffect(() => () => {
    if (watchdogRef.current) clearTimeout(watchdogRef.current);
    if (retryRef.current) clearTimeout(retryRef.current);
  }, []);

  /* 2026-12-26：引擎页报 ready 但 bundle/Account 没就绪（脚本顶层异常/旧缓存等）时，
     或者 2026-12-28 WebCrypto 不可用（file:// 上下文异常）时，client 会调这里切换加载方式重试；
     等待中的登录/编译请求继续排队，用户无感。 */
  useEffect(() => {
    setEngineReloadHandler(() => {
      advanceMode('引擎页 ready 异常，切换加载方式', false);
    });
    return () => setEngineReloadHandler(null);
  }, [advanceMode]);

  /* 启动看门狗：等不到 ready 就换另一种加载方式（HTTPS 壳注入 ⇄ 本地自包含文件页）。
     每次 epoch 变化都会重新计时；ready 到了以后定时器触发时会看到 isEngineReady() 直接返回。 */
  useEffect(() => {
    if (!on) return undefined;
    if (watchdogRef.current) {
      clearTimeout(watchdogRef.current);
      watchdogRef.current = null;
    }
    const delay = modeRef.current === 'file' ? 6000 : 7000;
    logRuntime('engine', 'watchdog-start', {mode: modeRef.current, delay, epoch});
    watchdogRef.current = setTimeout(() => {
      watchdogRef.current = null;
      if (isEngineReady()) {
        stageRef.current.failures = 0;
        stageRef.current.error = '';
        return;
      }
      const stage = stageRef.current;
      const reason = `等待 ready 超时（模式=${modeRef.current}，页面加载=${stage.loaded ? '是' : '否'}${stage.error ? '，' + stage.error : ''}）`;
      logRuntime('engine', 'watchdog-timeout', {mode: modeRef.current, loaded: stage.loaded, error: stage.error, epoch});
      setEngineBootError(reason);
      advanceMode(reason, true);
    }, delay);
    return () => {
      if (watchdogRef.current) {
        clearTimeout(watchdogRef.current);
        watchdogRef.current = null;
      }
    };
  }, [on, epoch, advanceMode]);

  const onMessage = useCallback((event: {nativeEvent: {data: string}}) => {
    if (epoch !== epochRef.current) return;
    handleEngineMessage(event.nativeEvent.data);
  }, [epoch]);

  /* 鸿蒙卓易通兜底：引擎页 window.ReactNativeWebView 不存在时用隐藏 iframe 发
     pyyl-engine://m/<id>/<seq>/<total>/<chunk>，这里拦截（返回 false 不真的导航）。 */
  const onShouldStartLoadWithRequest = useCallback((event: {url?: string; nativeEvent?: {url?: string}}) => {
    const url = String(event?.url || event?.nativeEvent?.url || '');
    if (url.startsWith('pyyl-engine://')) {
      try {
        handleEngineNavUrl(url);
      } catch {
        /* 单条坏消息不阻塞后续 */
      }
      return false;
    }
    return true;
  }, []);

  const mode: EngineMode = isAndroid ? modeRef.current : 'inline';
  const source = getEngineSource(mode);
  const webviewSource = source.kind === 'file' ? {uri: source.uri} : {html: source.html, baseUrl: source.baseUrl};

  /* 2026-12-14（真机闪退）：和 DownloadProgressBar 同因 —— 它也是 SafeAreaProvider 的直接子视图。
     引擎未启动时也必须保留外层容器（1×1、不可见），只切换里面的 WebView，
     避免在一次绘制中增删原生子视图触发 `contains null child`。 */
  return (
    <View style={styles.host} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {on ? (
        <WebView
          key={`engine-host-${mode}-${epoch}`}
          ref={ref}
          source={webviewSource}
          /* FX-2236：隐藏引擎舱不参与滚动/回弹，走硬件层，少一层合成开销。 */
          scrollEnabled={false}
          focusable={false}
          importantForAccessibility="no"
          overScrollMode="never"
          androidLayerType="hardware"
          contentInsetAdjustmentBehavior="never"
          showsVerticalScrollIndicator={false}
          originWhitelist={['*']}
          javaScriptEnabled
          domStorageEnabled={false}
          allowFileAccess
          allowFileAccessFromFileURLs
          allowUniversalAccessFromFileURLs
          mixedContentMode="always"
          cacheEnabled={false}
          onMessage={onMessage}
          onShouldStartLoadWithRequest={onShouldStartLoadWithRequest}
          onLoadStart={() => {
            if (epoch === epochRef.current) {
              stageRef.current.loaded = false;
              logRuntime('engine', 'load-start', {mode: modeRef.current, epoch});
            }
          }}
          onLoadEnd={() => {
            if (epoch !== epochRef.current) return;
            stageRef.current.loaded = true;
            logRuntime('engine', 'load-end', {mode: modeRef.current, epoch});
            registerEngineInject(js => ref.current?.injectJavaScript(js));
            const currentMode: EngineMode = isAndroid ? modeRef.current : 'inline';
            const currentSource = getEngineSource(currentMode);
            if (currentMode === 'inject' && currentSource.kind === 'html' && currentSource.boot && ref.current && bootedEpochRef.current !== epoch) {
              bootedEpochRef.current = epoch;
              logRuntime('engine', 'inject-boot-start', {epoch, bundleLen: currentSource.boot.bundle.length, runtimeLen: currentSource.boot.runtime.length});
              bootEngineInPage(
                js => ref.current?.injectJavaScript(js),
                currentSource.boot.bundle,
                currentSource.boot.runtime,
              );
            }
            /* 不在这里 markReady：页面脚本可能还没跑完；等引擎页自己 post({type:'ready'})。
               FX-2237h：callEngine 会 waitForEngineReady，早到的渲染请求会排队而不是失败。 */
          }}
          onError={event => {
            if (epoch !== epochRef.current) return;
            stageRef.current.loaded = false;
            const desc = String(
              event?.nativeEvent?.description || event?.nativeEvent?.code || '未知错误',
            );
            stageRef.current.error = `WebView 页面加载失败：${desc}`;
            logRuntime('engine', 'load-error', {mode: modeRef.current, desc, epoch});
            markEngineReady(false);
            advanceMode('WebView 页面加载失败', true);
          }}
          /* Android WebView 进程崩溃（渲染进程 gone）同按掉线处理：挂起请求立即驳回，
             不留在 pending 里等超时。 */
          onRenderProcessGone={() => {
            if (epoch !== epochRef.current) return;
            logRuntime('engine', 'render-process-gone', {mode: modeRef.current, epoch});
            markEngineReady(false);
            registerEngineInject(null);
            try {
              // eslint-disable-next-line @typescript-eslint/no-var-requires
              const {recordCrash} = require('../../app/crashLog') as typeof import('../../app/crashLog');
              recordCrash('error', new Error('引擎 WebView 渲染进程崩溃/被系统回收'));
            } catch {
              /* 诊断失败不影响恢复 */
            }
            advanceMode('引擎 WebView 渲染进程崩溃/被系统回收', true);
          }}
          onContentProcessDidTerminate={() => {
            if (epoch !== epochRef.current) return;
            logRuntime('engine', 'content-process-terminate', {mode: modeRef.current, epoch});
            markEngineReady(false);
            registerEngineInject(null);
            advanceMode('引擎 WebView 内容进程被终止', true);
          }}
          style={styles.web}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  host: {position: 'absolute', left: -2, bottom: -2, width: 1, height: 1, opacity: 0.01},
  web: {width: 1, height: 1, backgroundColor: 'transparent'},
});