/* ============================================================
   FX-2807：安装完成后的打赏弹窗（App 开发者开关 + 账号打赏记录）
   ------------------------------------------------------------
   唯一真源：金额、渠道、文案、10 秒等待、账号已打赏汇总都在这里。
   App 端只 import 本文件，后台与 /api/account/me 也读同一份判据。
   只有支付回调能把 tip_orders 改成 paid；前端说“我付好了”一律不算。
   ============================================================ */

export const APPRECIATION_AMOUNTS_FEN = Object.freeze([488, 688, 1288, 1888, 3888, 8888]);
export const APPRECIATION_PROVIDERS = Object.freeze(["wechat", "alipay"]);
export const APPRECIATION_DECLINE_WAIT_SECONDS = 10;

/** FX-2809：弹窗最上方大字标题；正文去掉重复的标题前缀，拼起来仍是完整固定文案。 */
export const APPRECIATION_TITLE = "本软件免费营运";
export const APPRECIATION_BODY_TEXT =
  "服务器费用和维护费用均由本人的工资承担，如果你觉得不错，可以打赏支持，让这个软件能活的更久，变得更好。当然，也不必勉强，即使不愿意打赏也没有关系，你仍然可以使用本软件。我只是希望大家能用的开心，期待和大家一起让高驰生态越来越好。";
export const APPRECIATION_TEXT = `${APPRECIATION_TITLE}，${APPRECIATION_BODY_TEXT}`;

export function appreciationYuanLabel(fen) {
  const n = Math.max(0, Math.round(Number(fen) || 0));
  return (n / 100).toFixed(2);
}

export function isAppreciationAmountFen(value) {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    APPRECIATION_AMOUNTS_FEN.includes(value)
  );
}

export function isAppreciationProvider(value) {
  return typeof value === "string" && APPRECIATION_PROVIDERS.includes(value);
}

/** 某账号已完成的打赏汇总（只认 status='paid' —— 支付回调写入的状态）。 */
export function appreciationSummaryFromDriver(driver, userId) {
  const uid = String(userId || "").trim();
  const empty = {paid: false, totalFen: 0, count: 0, lastPaidAt: ""};
  if (!uid || !driver?.prepare) return empty;
  try {
    const row = driver.prepare(
      "SELECT COUNT(*) AS count, COALESCE(SUM(amount_fen), 0) AS totalFen, MAX(paid_at) AS lastPaidAt FROM tip_orders WHERE user_id = ? AND status = 'paid'",
    ).get(uid);
    const count = Math.max(0, Number(row?.count || 0));
    const totalFen = Math.max(0, Number(row?.totalFen || 0));
    return {
      paid: count > 0 && totalFen > 0,
      totalFen,
      count,
      lastPaidAt: row?.lastPaidAt ? String(row.lastPaidAt) : "",
    };
  } catch {
    return empty;
  }
}
