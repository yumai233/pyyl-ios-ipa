import React, {useCallback, useRef} from 'react';
import {Platform, StyleSheet, View} from 'react-native';
import {WebView} from 'react-native-webview';
import {handleEngineMessage, markEngineReady, registerEngineInject} from './client';
import {ENGINE_HTML} from './engine-inline.generated';

/**
 * 隐藏引擎舱：1×1、不可点、常驻在 App 根部。
 * 只做编译 BIN / 登录 COROS / 挑战签名；不渲染任何 UI。
 *
 * Android：读 file:///android_asset/engine/engine.html（快，不占 JS 堆）。
 * iOS：WKWebView 读不到 android_asset，用脚本生成的 ENGINE_HTML（bundle 已内联）。
 */
export function EngineHost() {
  const ref = useRef<WebView | null>(null);

  const onMessage = useCallback((event: {nativeEvent: {data: string}}) => {
    handleEngineMessage(event.nativeEvent.data);
  }, []);

  /* FX-2231：登录要用 crypto.subtle，它只在安全上下文可用。
   file:// / loadHTMLString 在真机上都拿不到 subtle（截图报错就是它）⇒
   引擎页改由 **https 公开地址**加载（页面本身仍是同一份 JS，不含凭据）。 */
const source = {uri: 'https://pyyl.club/download/engine.html'};

  return (
    <View style={styles.host} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <WebView
        ref={ref}
        source={source}
        /* FX-2236：隐藏引擎舱不参与滚动/回弹，走硬件层，少一层合成开销。 */
        scrollEnabled={false}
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
          /* 不在这里 markReady：页面脚本可能还没跑完；等引擎页自己 post({type:'ready'})。
             FX-2237h：callEngine 会 waitForEngineReady，早到的渲染请求会排队而不是失败。 */
        }}
        onError={() => {
          markEngineReady(false);
        }}
        style={styles.web}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  host: {position: 'absolute', left: -2, bottom: -2, width: 1, height: 1, opacity: 0.01},
  web: {width: 1, height: 1, backgroundColor: 'transparent'},
});
