let appVersion = '';

/** 2026-12-14：诊断日志分享需要版本号；由 RootNavigator 在启动时写入（同一个值也传给设置页）。 */
export function setAppVersion(v: string): void {
  appVersion = String(v || '');
}

export function getAppVersion(): string {
  return appVersion;
}
