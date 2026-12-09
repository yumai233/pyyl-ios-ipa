/* ============================================================
   PublishCopy —— FX-1296：发布失败文案 = 「下一步做什么」
   ------------------------------------------------------------
   站长批次 6 的两条要求：
     · 「错误文案统一成『下一步做什么』（不要 code 黑话）」；
     · 「构造 4 种失败（未登录/无机型/无底稿/坏素材），每种都有明确文案」。

   所以这里是一张**纯数据表**（code → 一句人话），不碰 DOM、不碰网络：
     · 服务端 message 是给日志与别的端看的，界面这一层必须翻译；
     · 没收录的 code 才退回服务端原文（不许自己编一个"成功"或空字符串）。

   测试（test/fx1296-publish-preflight.test.mjs）逐条断言：
     ① 每个 code 都有一句「下一步做什么」（含动词：先/再/把/重新/取消/选/写/关掉）；
     ② 四种失败的 code 都在表里：登录 / 机型 / 底稿 / 素材。
   ============================================================ */

export const PUBLISH_ERROR_COPY = Object.freeze({
  /* 未登录 / 会话过期 */
  ACCOUNT_AUTH_REQUIRED: "登录过期了：关掉这个弹层，重新登录一次再发布。",
  ACCOUNT_LOGIN_REQUIRED: "还没登录：先在弹层里登录（用系统账号），登录后会自动回到发布。",
  ACCOUNT_NOT_MEMBER: "这个账号暂时还不能发布：请联系我们开通后再试。",
  /* 机型 */
  PUBLISH_MODEL_INVALID: "还没选表款：回到发布页，选你自己那块表，再确认发布。",
  /* 参照表盘 */
  PUBLISH_TEMPLATE_REQUIRED: "这块表还不能发：先在手机 App 里装一块同尺寸的表盘，再回来发布。",
  PUBLISH_TEMPLATE_INVALID: "发布前缺一份参照：先装一块同尺寸的表盘，再回来发布。",
  /* 素材 */
  DESIGN_ASSET_MISSING: "有元素用到的图片没带上：重新添加那张图（或删掉这个元素），再发布。",
  IMAGE_ASSET_UNAVAILABLE: "有图片已经读不到了：重新添加那张图，或删掉用到它的元素，再发布。",
  /* FX-1375：底稿包缺失（上游编译找不到素材）；FX-1646：先给「重新导入原链接」这条能一步走通的路；
     FX-1660：不再让人重新导入（那会新建草稿、丢掉已改内容）——发布弹层里就地「补上原包」。 */
  PUBLISH_SOURCE_MISSING: "这次会自动补上素材继续生成，不需要你补图；如果仍然失败，请再点一次或联系我们。",
  /* 设计稿 */
  PUBLISH_DESIGN_INVALID: "这份草稿没读出来：点「保存」存一次，再重新发布；还不行就返回草稿列表重进。",
  MASTER_NOT_800: "这份草稿打不开：返回草稿列表重新打开，再发布。",
  PUBLISH_BODY_TOO_LARGE: "内容太大了：把背景图换小一点，或少放几张图片，再发布。",
  /* FX-1761：高驰图库接口偶发「Service exceptions」（上游问题，不是你的包）。
     服务端已自动重试 3 次；仍失败时让用户再点一次就行，不要让他以为稿子坏了。 */
  COROS_CATALOG_REJECTED: "高驰那边刚刚忙了一下，你的表盘没问题：再点一次「确认发布」；还是不行就等几分钟再发。",
  /* 表单 */
  PUBLISH_AUTHOR_REQUIRED: "勾了「上传到网页」就要填作者：在发布弹层把作者写上，或取消勾选。",
  PUBLISH_DESCRIPTION_REQUIRED: "勾了「上传到网页」简介至少写 10 个字：写清这是什么表盘（风格 / 适合场景）。",
});

/** 服务端错误 → 一句「下一步做什么」；没有收录的 code 才退回服务端原文。 */
export function nextStepOf(payload, fallback = "这次没发出去：稍等几秒再点一次；一直不行就联系我们。") {
  const code = String(payload?.code || "").trim();
  if (code && PUBLISH_ERROR_COPY[code]) return PUBLISH_ERROR_COPY[code];
  const raw = String(payload?.message || payload?.error || "").trim();
  /* 服务端原文也可能带 code 前缀（`CODE: 说明`）—— 有中文就当成说明用，纯英文码不留。 */
  if (raw && /[\u3400-\u9fff]/.test(raw)) return raw;
  return fallback;
}

/** 四种「发布前就该拦住」的失败（验收用语 → code），界面与测试共用一份。 */
export const PUBLISH_BLOCKERS = Object.freeze({
  login: ["ACCOUNT_AUTH_REQUIRED", "ACCOUNT_LOGIN_REQUIRED", "ACCOUNT_NOT_MEMBER"],
  model: ["PUBLISH_MODEL_INVALID"],
  baseTemplate: ["PUBLISH_TEMPLATE_REQUIRED", "PUBLISH_TEMPLATE_INVALID"],
  asset: ["DESIGN_ASSET_MISSING", "IMAGE_ASSET_UNAVAILABLE"],
});
