/* ============================================================
   EditorCopy —— 用户可见提示的统一口径（FX-1519）
   ------------------------------------------------------------
   规则（站长 2026-11-22）：
     用户可见提示 = 原因 + 下一步。
     英文只允许：格式名（PNG / JPG / WebP / HEIC / TTF / OTF）、单位（MB / KB / ms）、MIP。
     内部键名 / 错误码 / HTTP 状态码 / 纯英文异常只进控制台。

   这里是一个**纯函数**（不碰 DOM、不读全局），编辑器与发布层共用同一份；
   任何新提示先过它，避免又出现 `PUBLISH_*`、`QuotaExceededError`、`HTTP 403`、`dateSlash` 这类黑话。
   ============================================================ */

const FALLBACK = "操作没有完成。再试一次；还不行就刷新页面。";

export function humanizeEditorText(raw, { fallback = FALLBACK, context = "editor" } = {}) {
  const original = String(raw == null ? "" : raw).trim();
  if (!original) return fallback;
  if (/HTTP\s*429/i.test(original)) return "操作太频繁了：等一分钟再试。";
  if (/HTTP\s*(401|403)\b/i.test(original)) return "登录状态不对或没有权限：重新登录后再试。";
  if (/HTTP\s*5\d\d/i.test(original)) return "服务器暂时没响应：等几分钟再试；一直不行就联系站长。";
  let text = original
    /* AM-PM / AM/PM 一律说中文。 */
    .replace(/AM\s*[\/-]\s*PM/gi, "上午/下午")
    .replace(/\bAM\b/g, "上午")
    .replace(/\bPM\b/g, "下午")
    /* 用户侧不再出现 AOD / JSON 这类缩写。 */
    .replace(/\bAOD\b/g, "息屏")
    .replace(/\bJSON\b/gi, "备份文件")
    /* 错误码 / 状态码 / 内部键名：只留在控制台。 */
    .replace(/\bHTTP\s*\d{3}\b/gi, "")
    .replace(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g, "")
    .replace(/\b(?:dateSlash|time_center_polygon_icon\d*|chart_\*|chart_[a-z_]+|battery_icon_(?:dir|pos)|cl_animation_[a-z_]+)\b/g, "")
    .replace(/\b(?:QuotaExceededError|StorageQuotaError)\b/g, "存储空间不足")
    .replace(/\bid\b/gi, "")
    .replace(/总共?\s*\d+\s*帧|帧数/g, "")
    /* FX-1747：技术术语换成日常说法 —— 用户不需要知道原理。 */
    .replace(/服务端|后台|云端/g, "我们")
    .replace(/本机|本地存储|本地/g, "这台设备")
    .replace(/缓存/g, "临时数据")
    .replace(/分辨率/g, "尺寸")
    .replace(/机型代码/g, "机型")
    .replace(/接口|API/g, "功能")
    .replace(/字段|参数/g, "选项")
    .replace(/配置/g, "设置")
    .replace(/编译/g, "生成")
    .replace(/解析/g, "读取")
    .replace(/同步/g, "更新")
    .replace(/模板/g, "样式")
    .replace(/链路/g, "流程")
    .replace(/错误码\s*[:：]?\s*[A-Za-z]?\d*/gi, "")
    .replace(/\s{2,}/g, " ")
    .replace(/[（(]\s*[)）]/g, "")
    .replace(/^[\s:：·—\-]+|[\s:：·—\-]+$/g, "")
    .trim();
  /* 清完只剩英文/标点 = 不给用户看；原因与下一步都用中文兜底。 */
  if (text.length < 4 || !/[\u3400-\u9fff]/.test(text)) {
    try { console.info(`[${context}] 原始提示（只进控制台）：`, original); } catch { /* ignore */ }
    return fallback;
  }
  if (text !== original) {
    try { console.info(`[${context}] 原始提示（只进控制台）：`, original); } catch { /* ignore */ }
  }
  return text;
}
