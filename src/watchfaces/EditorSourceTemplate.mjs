/* ============================================================
   FX-1224：发布底版（源模板 ID）的挑选规则
   ------------------------------------------------------------
   高驰发布必须挂在一个已有表盘上。用户的表盘库里可能只有**别的机型**的底版
   （例如他在某机型上编辑，却要发另一台表），以前这种情况直接
   `PUBLISH_TEMPLATE_REQUIRED`，表现就是「换机型发不出去」。

   规则（按优先级）：
     ① 同固件 + 带合法源模板 ID 的本机表盘 —— 正常路径；
     ② 任意带合法源模板 ID 的本机表盘 —— 退路（`via:"fallback"`，
        调用方必须向用户如实说明「已用另一机型模板作底版」）；
     ③ 都没有 → null，交给账号目录再查一次，最后才拒绝。

   为什么单独成文件：这段规则以前埋在 server.mjs 的闭包里，
   除了「源码里有 via:'fallback' 这几个字」之外没法被测试真正钉住。
   ============================================================ */

const TEMPLATE_ID = /^\d{1,20}$/;

/** 固件/机型比较口径：去 `COROS ` 前缀、转大写、去空白。 */
export function normalizeFirmware(value) {
  return String(value || "").trim().replace(/^COROS\s+/i, "").toUpperCase();
}

/** 一条表盘记录上的源模板 ID（两种历史字段名都认）。 */
export function sourceTemplateIdOf(row) {
  return String((row && (row.source_template_id || row.sourceTemplateId)) || "").trim();
}

/** 只看本机表盘库：同型优先，没有同型退到任意可用底版。 */
export function pickLocalSourceTemplate(rows, firmware) {
  const fw = normalizeFirmware(firmware);
  const list = Array.isArray(rows) ? rows : [];
  if (!fw || !list.length) return null;
  const hit = list.find((w) => normalizeFirmware(w && (w.firmware_type || w.firmwareType)) === fw
    && TEMPLATE_ID.test(sourceTemplateIdOf(w)));
  if (hit) return { sourceTemplateId: sourceTemplateIdOf(hit), via: "local", wf: hit };
  const any = list.find((w) => TEMPLATE_ID.test(sourceTemplateIdOf(w)));
  if (any) return { sourceTemplateId: sourceTemplateIdOf(any), via: "fallback", wf: any };
  return null;
}
