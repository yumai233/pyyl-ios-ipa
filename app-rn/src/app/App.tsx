import React, {useEffect} from 'react';
import {AppState, StatusBar} from 'react-native';
import {GestureHandlerRootView} from 'react-native-gesture-handler';
import {SafeAreaProvider} from 'react-native-safe-area-context';
import {colors} from '../design/tokens';
import {setMotionLevel, type MotionLevel} from '../design/motion';
import {kv} from '../data/local/kv';
import {DataSourceProvider} from './providers/DataSourceProvider';
import {FavoritesProvider} from './providers/FavoritesProvider';
import {AccountProvider} from './providers/AccountProvider';
import {SiteConfigProvider} from './providers/SiteConfigProvider';
import {ToastProvider} from '../ui/Toast';
import {AppGate} from './AppGate';
import {ErrorBoundary} from './ErrorBoundary';
import {EngineHost} from '../engine/host/EngineHost';
import {DownloadProgressBar} from '../components/DownloadProgressBar';
import {RecordModeOverlay} from './recorder/RecordModeOverlay';
import {hydrateRecorder, setRecorderAppVersion} from './recorder/recorder';
import {bleSession} from '../ble/session';

export const APP_VERSION = '26.12.29(6)';
export const APP_VERSION_CODE = 382;

/**
 * App 根：GestureHandlerRootView → SafeAreaProvider → 数据/收藏/Toast → AppGate。
 * AppGate 决定先进「连接手表」引导还是直接进主界面；引擎舱常驻，不受引导影响。
 */
export default function App() {
  useEffect(() => {
    void kv.get<MotionLevel>('settings:motionLevel').then(v => {
      if (v === 'standard' || v === 'minimal' || v === 'off') setMotionLevel(v);
    });
    void hydrateRecorder();
    setRecorderAppVersion(APP_VERSION);
  }, []);

  useEffect(() => {
    /* FX-2775：App 退到后台就断开蓝牙，把连接让给高驰官方 App 同步运动记录。
       本 App 不读运动记录、也不阻止官方 App 在前台同步，但不能一直占着手表的 BLE 连接。
       正在认证/装表（transport.busy）时不打断，等装完用户自行切后台时再断开。 */
    const sub = AppState.addEventListener('change', next => {
      if (next === 'active') return;
      if (bleSession.connected && !bleSession.transport.busy) {
        void bleSession.disconnect().catch(() => {});
      }
    });
    return () => sub.remove();
  }, []);

  return (
    <GestureHandlerRootView style={{flex: 1}}>
      <SafeAreaProvider>
        <StatusBar barStyle="dark-content" backgroundColor={colors.bg} />
        <DataSourceProvider>
          <SiteConfigProvider>
            <FavoritesProvider>
              <AccountProvider>
                <ToastProvider>
                  <ErrorBoundary>
                    <RecordModeOverlay>
                      <AppGate appVersion={APP_VERSION} appVersionCode={APP_VERSION_CODE} />
                    </RecordModeOverlay>
                  </ErrorBoundary>
                  <EngineHost />
                  <DownloadProgressBar />
                </ToastProvider>
              </AccountProvider>
            </FavoritesProvider>
          </SiteConfigProvider>
        </DataSourceProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
