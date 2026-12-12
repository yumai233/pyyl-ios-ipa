/**
 * downloadBytes.ts —— 表盘 ZIP / BIN 等大文件的下载（FX-2237c）
 *
 * 站长 2026-12-12：「下载表盘也需要读条提示，不要显示具体有多大，只需要百分比。」
 *
 * 所以这里只管两件事：
 *   · 用 XHR 的 `loaded / total` 报**百分比**（拿不到总大小就显示不确定态）；
 *   · 驱动全局唯一浮层 `DownloadProgressBar`，不打印 MB / 字节数。
 *
 * 与 `fonts.ts` 的字体下载分开：字体下载要按多字体合并进度，这里是一份文件一份进度。
 */
import {
  beginDownloadProgress,
  endDownloadProgress,
  hideDownloadProgress,
  updateDownloadProgress,
} from './downloadProgress';

export type DownloadResult = {
  ok: boolean;
  status: number;
  bytes: Uint8Array | null;
  error?: string;
};

type Options = {
  label?: string;
  headers?: Record<string, string>;
  /** 额外观察者（例如界面自己也要显示百分比）；不传也照样驱动全局浮层。 */
  onProgress?: (ratio: number | null) => void;
  /** true = 不弹全局浮层，由调用方在按钮里自己画进度（表盘下载/打包用）。 */
  silent?: boolean;
};

export function downloadBytesWithProgress(url: string, options: Options = {}): Promise<DownloadResult> {
  const label = String(options.label || '正在下载…');
  const silent = options.silent === true;
  const report = (ratio: number | null) => {
    if (!silent) updateDownloadProgress(ratio, label);
    options.onProgress?.(ratio);
  };
  if (!silent) beginDownloadProgress(label, 0);

  if (typeof XMLHttpRequest === 'undefined') {
    return fetch(url, {headers: options.headers})
      .then(async res => {
        if (!res.ok) {
          if (!silent) hideDownloadProgress();
          return {ok: false, status: res.status, bytes: null};
        }
        const bytes = new Uint8Array(await res.arrayBuffer());
        report(1);
        if (!silent) endDownloadProgress();
        return {ok: true, status: res.status, bytes};
      })
      .catch((error: unknown) => {
        if (!silent) hideDownloadProgress();
        return {ok: false, status: 0, bytes: null, error: String((error as Error)?.message ?? error)};
      });
  }

  return new Promise<DownloadResult>(resolve => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', url);
    xhr.responseType = 'arraybuffer';
    xhr.timeout = 120000;
    if (options.headers) {
      for (const [key, value] of Object.entries(options.headers)) {
        try {
          xhr.setRequestHeader(key, value);
        } catch {
          /* 个别头被 WebView 禁止时忽略，不影响下载 */
        }
      }
    }
    xhr.onprogress = event => {
      if (event.lengthComputable && event.total > 0) report(event.loaded / event.total);
      else report(null);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300 && xhr.response) {
        report(1);
        if (!silent) endDownloadProgress();
        resolve({ok: true, status: xhr.status, bytes: new Uint8Array(xhr.response as ArrayBuffer)});
        return;
      }
      if (!silent) hideDownloadProgress();
      resolve({ok: false, status: xhr.status, bytes: null});
    };
    xhr.onerror = () => {
      if (!silent) hideDownloadProgress();
      resolve({ok: false, status: 0, bytes: null, error: '网络错误'});
    };
    xhr.ontimeout = () => {
      if (!silent) hideDownloadProgress();
      resolve({ok: false, status: 0, bytes: null, error: '下载超时'});
    };
    xhr.send();
  });
}
