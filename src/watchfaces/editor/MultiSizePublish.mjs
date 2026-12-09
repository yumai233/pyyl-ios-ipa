/* ============================================================
   MultiSizePublish — CLINK-G30：多尺寸发布合同（1–5 档）
   ------------------------------------------------------------
   产品决策 D3 / CL-27：
     · 一个 listing 最多 5 个尺寸；>5 => 400 PUBLISH_TOO_MANY_MODELS（不截断）；
     · 每次逐档编译，结果为 { model, ok, code, artifact, sha }；
     · 部分失败 PUBLISH_PARTIAL；全部失败 PUBLISH_FAILED；
     · 旧请求只发 model => 1 档，语义与响应字段不变。
   本模块只做解析/编排；编译由调用方注入 compileOne(model)。
   ============================================================ */

export const MAX_PUBLISH_MODELS = 5;

const MODEL_RE = /^\d+x\d+$/;

/** 解析 body.model / body.targetModels；旧单机型仍走同一份 model 数组。 */
export function normalizePublishModels(body = {}) {
  const hasTargets = Array.isArray(body.targetModels);
  if (hasTargets) {
    const raw = body.targetModels.map((item) => String(item || "").trim()).filter(Boolean);
    if (!raw.length) return { ok: false, code: "PUBLISH_MODEL_INVALID", message: "没选目标机型" };
    if (raw.some((model) => !MODEL_RE.test(model))) {
      return { ok: false, code: "PUBLISH_MODEL_INVALID", message: "机型格式必须是 WxH" };
    }
    const models = [...new Set(raw)];
    if (models.length > MAX_PUBLISH_MODELS) {
      return {
        ok: false, code: "PUBLISH_TOO_MANY_MODELS",
        message: `一次最多发布 ${MAX_PUBLISH_MODELS} 个尺寸（实际 ${models.length}）`,
        models,
      };
    }
    return { ok: true, models, multi: models.length > 1, source: "targetModels" };
  }
  const model = String(body.model || "").trim();
  if (!MODEL_RE.test(model)) {
    return { ok: false, code: "PUBLISH_MODEL_INVALID", message: "没选目标机型" };
  }
  return { ok: true, models: [model], multi: false, source: "model" };
}

/** 逐档执行；compileOne 可返回 {ok:true,code,artifact,sha} 或 {ok:false,code,message}。 */
export async function runMultiSizePublish(models, compileOne) {
  const results = [];
  for (const model of models) {
    try {
      const out = await compileOne(model);
      if (out?.ok === true) {
        results.push({
          model,
          ok: true,
          code: String(out.code || "OK"),
          artifact: String(out.artifact || ""),
          sha: String(out.sha || ""),
        });
      } else {
        results.push({
          model,
          ok: false,
          code: String(out?.code || "PUBLISH_COMPILE_FAILED"),
          message: String(out?.message || "这一档没编译成功"),
          artifact: "",
          sha: "",
        });
      }
    } catch (error) {
      results.push({
        model,
        ok: false,
        code: String(error?.code || "PUBLISH_COMPILE_FAILED"),
        message: String(error?.message || error || "这一档没编译成功"),
        artifact: "",
        sha: "",
      });
    }
  }
  return results;
}

/** 聚合状态：全成 / 部分 / 全败；逐档结果永远保留。 */
export function multiSizeEnvelope(results) {
  const list = Array.isArray(results) ? results : [];
  const failed = list.filter((item) => !item.ok);
  if (!failed.length) {
    return { ok: true, code: "PUBLISH_OK", results: list, failed: [], models: list.map((item) => item.model) };
  }
  const published = list.filter((item) => item.ok);
  return {
    ok: false,
    code: published.length ? "PUBLISH_PARTIAL" : "PUBLISH_FAILED",
    results: list,
    failed,
    models: published.map((item) => item.model),
  };
}
