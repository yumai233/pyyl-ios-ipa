/**
 * downloadBytes.ts —— 表盘 ZIP / BIN 等大文件的下载（FX-2237c；2026-12-25 P0 增加错误码/诊断）。
 *
 * 站长 2026-12-12：「下载表盘也需要读条提示，不要显示具体有多大，只需要百分比。」
 *
 * 所以这里只管两件事：
 *   · 用 XHR 的 `loaded / total` 报**百分比**（拿不到总大小就显示不确定态）；
 *   · 驱动全局唯一浮层 `DownloadProgressBar`，不打印 MB / 字节数。
 *
 * 2026-12-25 P0：非 2xx 响应保留 HTTP 状态、服务端 JSON 的 code/message、响应 Content-Type、
 * X-Archive-Sha256 等服务端头，供上层区分「路由不存在 / 未上架 / 归档缺失 / 损坏 / 权限 / 5xx」。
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
  /** 服务端 JSON 错误码（如 NOT_FOUND / WORK_NOT_LISTED / ARCHIVE_FILE_MISSING / ARCHIVE_CHECKSUM_MISMATCH）。 */
  code?: string;
  /** 内部诊断：HTTP 状态 + 错误码 + 响应内容类型/摘要（不直接展示给用户，可用于埋点/反馈）。 */
  detail?: string;
  /** 成功响应的 X-Archive-Sha256（如服务端提供）。 */
  serverSha256?: string;
  contentType?: string;
  url?: string;
};

type Options = {
  label?: string;
  headers?: Record<string, string>;
  /** 额外观察者（例如界面自己也要显示百分比）；不传也照样驱动全局浮层。 */
  onProgress?: (ratio: number | null) => void;
  /** true = 不弹全局浮层，由调用方在按钮里自己画进度（表盘下载/打包用）。 */
  silent?: boolean;
};

function safeHeader(xhr: XMLHttpRequest, name: string): string {
  try {
    return String(xhr.getResponseHeader(name) || '');
  } catch {
    return '';
  }
}

function decodeU8(view: Uint8Array): string {
  try {
    if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8').decode(view);
  } catch {
    /* Hermes 旧版本没有 TextDecoder 时走下面的 UTF-8 手工解码 */
  }
  let s = '';
  for (let i = 0; i < view.length; i += 1) s += String.fromCharCode(view[i]);
  try {
    return decodeURIComponent(escape(s));
  } catch {
    return s;
  }
}

function bytesToText(input: unknown): string {
  try {
    if (!input) return '';
    if (typeof input === 'string') return input;
    if (input instanceof ArrayBuffer) return decodeU8(new Uint8Array(input));
    if (ArrayBuffer.isView(input)) return decodeU8(input as Uint8Array);
    return String(input);
  } catch {
    return '';
  }
}

export function parseErrorBody(text: string): {code?: string; message?: string} {
  const raw = String(text || '').trim();
  if (!raw) return {};
  try {
    const j = JSON.parse(raw);
    if (j && typeof j === 'object') {
      const code = typeof j.code === 'string' && j.code ? j.code : '';
      const message = typeof j.message === 'string' && j.message ? j.message : '';
      return {...(code ? {code} : {}), ...(message ? {message} : {})};
    }
  } catch {
    /* 非 JSON（例如旧后台直接回 HTML/纯文本）：保留纯文本作为 message 的前 120 字符。 */
    return {message: raw.slice(0, 120)};
  }
  return {};
}

function buildFailureDetail(status: number, code: string, contentType: string, url: string, msg: string): string {
  return `status=${status || 'network'};code=${code || '-'};contentType=${contentType || '-'};url=${url || '-'};message=${msg || '-'}`;
}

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
        const contentType = String(res.headers?.get?.('content-type') || '');
        const serverSha256 = String(res.headers?.get?.('x-archive-sha256') || '').toLowerCase();
        if (!res.ok) {
          if (!silent) hideDownloadProgress();
          const text = bytesToText(await res.arrayBuffer().catch(() => new ArrayBuffer(0)));
          const parsed = parseErrorBody(text);
          const code = parsed.code || (res.status === 404 ? 'NOT_FOUND' : '');
          const error = parsed.message || res.statusText || `HTTP ${res.status}`;
          return {
            ok: false,
            status: res.status,
            bytes: null,
            error,
            code,
            contentType,
            url: res.url || url,
            detail: buildFailureDetail(res.status, code, contentType, res.url || url, error),
          };
        }
        const bytes = new Uint8Array(await res.arrayBuffer());
        report(1);
        if (!silent) endDownloadProgress();
        return {ok: true, status: res.status, bytes, ...(serverSha256 ? {serverSha256} : {}), contentType, url};
      })
      .catch((error: unknown) => {
        if (!silent) hideDownloadProgress();
        const msg = String((error as Error)?.message ?? error);
        return {ok: false, status: 0, bytes: null, error: msg, detail: buildFailureDetail(0, '', '', url, msg), url};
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
      const contentType = safeHeader(xhr, 'Content-Type');
      const serverSha256 = safeHeader(xhr, 'X-Archive-Sha256').toLowerCase();
      if (xhr.status >= 200 && xhr.status < 300 && xhr.response) {
        report(1);
        if (!silent) endDownloadProgress();
        resolve({
          ok: true,
          status: xhr.status,
          bytes: new Uint8Array(xhr.response as ArrayBuffer),
          ...(serverSha256 ? {serverSha256} : {}),
          contentType,
          url: xhr.responseURL || url,
        });
        return;
      }
      if (!silent) hideDownloadProgress();
      const text = bytesToText(xhr.response);
      const parsed = parseErrorBody(text);
      const code = parsed.code || (xhr.status === 404 ? 'NOT_FOUND' : '');
      const error = parsed.message || xhr.statusText || `HTTP ${xhr.status}`;
      resolve({
        ok: false,
        status: xhr.status,
        bytes: null,
        error,
        code,
        contentType,
        url: xhr.responseURL || url,
        detail: buildFailureDetail(xhr.status, code, contentType, xhr.responseURL || url, error),
      });
    };
    xhr.onerror = () => {
      if (!silent) hideDownloadProgress();
      resolve({ok: false, status: 0, bytes: null, error: '网络错误', code: 'NETWORK_ERROR', detail: buildFailureDetail(0, 'NETWORK_ERROR', '', url, '网络错误')});
    };
    xhr.ontimeout = () => {
      if (!silent) hideDownloadProgress();
      resolve({ok: false, status: 0, bytes: null, error: '下载超时', code: 'NETWORK_TIMEOUT', detail: buildFailureDetail(0, 'NETWORK_TIMEOUT', '', url, '下载超时')});
    };
    xhr.send();
  });
}