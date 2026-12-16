/**
 * appStats.ts — App-side lightweight telemetry (launch / dwell / pages / install flow).
 *
 * Rules:
 *  - Optional: every call is fire-and-forget and never blocks or crashes the App.
 *  - Privacy: only whitelisted short fields (no device id, no account token, no file bytes).
 *  - Server classifies these as platform=app via X-App-Client / sourcePlatform.
 */
import {Platform} from 'react-native';

const API_BASE = 'https://pyyl.club';
const OS = Platform.OS === 'ios' ? 'ios' : 'android';
const PROCESS_START_AT = Date.now();

let appVersion = '';
let coldTracked = false;
let launchDoneTracked = false;
let foreground = true;
let currentPage = '';
let pageStartedAt = 0;
let crashSent = 0;

export function setStatsAppVersion(version: string): void {
  appVersion = String(version || '').slice(0, 32);
}

function send(event: string, detail?: Record<string, unknown>, extra?: {watchfaceId?: string | null; firmwareType?: string | null}): void {
  try {
    const body: Record<string, unknown> = {event, sourcePlatform: 'app'};
    if (extra?.watchfaceId) body.watchfaceId = String(extra.watchfaceId).slice(0, 64);
    if (extra?.firmwareType) body.firmwareType = String(extra.firmwareType).slice(0, 32);
    if (detail && Object.keys(detail).length) body.detail = detail;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => { try { controller.abort(); } catch {} }, 6000) : null;
    fetch(`${API_BASE}/api/public/stats`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-App-Client': 'pyyl-app',
      },
      body: JSON.stringify(body),
      ...(controller ? {signal: controller.signal} : null),
    })
      .catch(() => {})
      .finally(() => { if (timer) clearTimeout(timer); });
  } catch {
    /* telemetry must never break the App */
  }
}

function flushPageDwell(now: number): void {
  if (!foreground || !currentPage || pageStartedAt <= 0) return;
  const ms = now - pageStartedAt;
  pageStartedAt = now;
  if (ms >= 500) {
    send('app_dwell', {ms: Math.min(ms, 24 * 3600 * 1000), p: currentPage.slice(0, 32)});
  }
}

export function trackAppLaunch(kind: 'cold' | 'warm' = 'cold'): void {
  if (kind === 'cold') {
    if (coldTracked) return;
    coldTracked = true;
    foreground = true;
    pageStartedAt = Date.now();
  }
  send('app_launch', {k: kind, v: appVersion, os: OS});
}

export function trackAppLaunchDone(): void {
  if (launchDoneTracked) return;
  launchDoneTracked = true;
  const ms = Math.max(0, Math.min(120000, Date.now() - PROCESS_START_AT));
  send('app_launch_done', {ms});
}

export function noteAppPage(routeName: string): void {
  const next = String(routeName || '').trim().slice(0, 32);
  if (!next) return;
  const now = Date.now();
  if (foreground && pageStartedAt > 0 && currentPage) flushPageDwell(now);
  if (next === currentPage) {
    if (foreground && pageStartedAt <= 0) pageStartedAt = now;
    return;
  }
  currentPage = next;
  pageStartedAt = now;
  send('app_page', {p: next});
}

export function noteAppForegroundChange(active: boolean): void {
  const now = Date.now();
  if (!active) {
    if (!foreground) return;
    flushPageDwell(now);
    pageStartedAt = 0;
    foreground = false;
    return;
  }
  if (foreground) return;
  foreground = true;
  pageStartedAt = now;
  trackAppLaunch('warm');
}

export function trackInstallStep(
  step: string,
  opts: {
    ok?: boolean;
    ms?: number;
    message?: string;
    mode?: string;
    watchfaceId?: string | null;
    firmwareType?: string | null;
  } = {},
): void {
  const detail: Record<string, unknown> = {st: String(step || '').slice(0, 32)};
  if (opts.ok !== undefined) detail.ok = opts.ok ? 1 : 0;
  if (opts.ms !== undefined && Number.isFinite(opts.ms)) detail.ms = Math.max(0, Math.min(24 * 3600 * 1000, Math.round(opts.ms)));
  if (opts.message) detail.m = String(opts.message).slice(0, 140);
  if (opts.mode) detail.mode = String(opts.mode).slice(0, 32);
  send('app_install_step', detail, {watchfaceId: opts.watchfaceId, firmwareType: opts.firmwareType});
}

export function trackAppError(kind: string, message: string, route?: string): void {
  if (crashSent >= 10) return;
  crashSent += 1;
  send('err', {
    w: String(route || 'app').slice(0, 32),
    m: String(message || 'unknown').slice(0, 140),
    k: String(kind || 'error').slice(0, 32),
  });
}
