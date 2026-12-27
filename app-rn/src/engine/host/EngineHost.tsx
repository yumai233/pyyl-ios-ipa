import React, {useCallback, useEffect, useRef, useState} from 'react';
import {StyleSheet, View} from 'react-native';
import {isAndroid} from '../../design/platform';
import {WebView} from 'react-native-webview';
import {bootEngineInPage, handleEngineMessage, markEngineReady, registerEngineInject, setEngineReloadHandler} from './client';
import {subscribeEngineHost} from './mount';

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
 */
const ENGINE_BASE_URL = 'https://pyyl.club/';

export function EngineHost() {
  const ref = useRef<WebView | null>(null);
  const [on, setOn] = useState(false);
  /* 2026-12-19：Android WebView 渲染进程崩溃/被系统回收后（大素材编译/预览时可能发生），
     旧实例已经死掉；必须换 key 重新挂载，否则后续编译/安装一直等不到 ready。 */
  const [epoch, setEpoch] = useState(0);
  /* 延迟到第一次真正挂载时才 require 1.7MB 的本地引擎 HTML，首页冷启动不解析它。
     缓存同一份 source 对象，避免普通重渲染触发 WebView 重新加载。
     2026-12-26 Android 修复：loadDataWithBaseURL 传 >1MB HTML 会撞 Binder 上限导致引擎永远不加载
     （用户看到「引擎舱还在加载，请稍后再试」）。Android 改为极小壳 HTML + onLoadEnd 后分块注入
     bundle/runtime；iOS 的 WKWebView loadHTMLString 没有该限制，继续用内联 ENGINE_HTML。 */
  const localSource = useRef<{
    html: string;
    baseUrl: string;
    boot?: {bundle: string; runtime: string};
  } | null>(null);
  const bootedEpochRef = useRef(-1);
  const getLocalEngineSource = useCallback(() => {
    if (!localSource.current) {
      if (isAndroid) {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const {ENGINE_SHELL_HTML, ENGINE_BUNDLE_JS, ENGINE_RUNTIME_JS} = require('./engine-boot.generated') as typeof import('./engine-boot.generated');
        localSource.current = {
          html: ENGINE_SHELL_HTML,
          baseUrl: ENGINE_BASE_URL,
          boot: {bundle: ENGINE_BUNDLE_JS, runtime: ENGINE_RUNTIME_JS},
        };
      } else {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const {ENGINE_HTML} = require('./engine-inline.generated') as typeof import('./engine-inline.generated');
        localSource.current = {html: ENGINE_HTML, baseUrl: ENGINE_BASE_URL};
      }
    }
    return localSource.current;
  }, []);

  useEffect(() => subscribeEngineHost(() => setOn(true)), []);

  /* 2026-12-26：引擎页报 ready 但 bundle/Account 没就绪（脚本顶层异常/旧缓存等）时，
     client 会调这里换 key 重挂 WebView 自动重试；等待中的登录/编译请求继续排队。 */
  useEffect(() => {
    setEngineReloadHandler(() => {
      registerEngineInject(null);
      setEpoch(v => v + 1);
    });
    return () => setEngineReloadHandler(null);
  }, []);

  const onMessage = useCallback((event: {nativeEvent: {data: string}}) => {
    handleEngineMessage(event.nativeEvent.data);
  }, []);

  /* 2026-12-14（真机闪退）：和 DownloadProgressBar 同因 —— 它也是 SafeAreaProvider 的直接子视图。
     引擎未启动时也必须保留外层容器（1×1、不可见），只切换里面的 WebView，
     避免在一次绘制中增删原生子视图触发 `contains null child`。 */
  return (
    <View style={styles.host} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {on ? (
        <WebView
          key={`engine-host-${epoch}`}
          ref={ref}
          source={getLocalEngineSource()}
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
          onLoadEnd={() => {
            registerEngineInject(js => ref.current?.injectJavaScript(js));
            const src = localSource.current;
            if (src?.boot && ref.current && bootedEpochRef.current !== epoch) {
              bootedEpochRef.current = epoch;
              bootEngineInPage(js => ref.current?.injectJavaScript(js), src.boot.bundle, src.boot.runtime);
            }
            /* 不在这里 markReady：页面脚本可能还没跑完；等引擎页自己 post({type:'ready'})。
               FX-2237h：callEngine 会 waitForEngineReady，早到的渲染请求会排队而不是失败。 */
          }}
          onError={() => {
            markEngineReady(false);
          }}
          /* Android WebView 进程崩溃（渲染进程 gone）同按掉线处理：挂起请求立即驳回，
             不留在 pending 里等超时。 */
          onRenderProcessGone={() => {
            markEngineReady(false);
            registerEngineInject(null);
            setEpoch(v => v + 1);
            try {
              // eslint-disable-next-line @typescript-eslint/no-var-requires
              const {recordCrash} = require('../../app/crashLog') as typeof import('../../app/crashLog');
              recordCrash('error', new Error('引擎 WebView 渲染进程崩溃/被系统回收'));
            } catch {
              /* 诊断失败不影响恢复 */
            }
          }}
          onContentProcessDidTerminate={() => {
            markEngineReady(false);
            registerEngineInject(null);
            setEpoch(v => v + 1);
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
