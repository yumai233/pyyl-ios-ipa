/**
 * @format
 */
import './src/app/polyfills';
import 'react-native-gesture-handler';
import {AppRegistry} from 'react-native';
import App from './src/app/App';
import {installCrashLog, installStallWatchdog} from './src/app/crashLog';
import {name as appName} from './app.json';

/* 先装留痕，再挂根组件：启动期的 JS 异常也要能落盘（iOS 上没有任何红屏可用）。 */
installCrashLog();
/* FX-2237av：卡死也要留痕（心跳迟到 = JS 线程被占住）。 */
installStallWatchdog();

AppRegistry.registerComponent(appName, () => App);
