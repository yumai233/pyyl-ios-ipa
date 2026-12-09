/* ============================================================
   ParityGate — G34L：发布前的 parity 硬闸门（唯一判据）
   ------------------------------------------------------------
   为什么要有它：矩阵（G34J/G34K）是**测试**，但发布是**按钮**。
   只要按钮不读测试结果，就会出现「测试红了还照样发出去」。
   所以把「最近一次完整 parity 运行」写成一份带源码指纹的记录，
   发布接口只认这一份记录：

     status = PASS 且 fingerprint == 当前源码指纹  → 放行
     记录不存在                                     → PARITY_GATE_MISSING
     status != PASS（跑过但红了 / 跑一半崩了）       → PARITY_GATE_FAILED
     指纹不一致（渲染/编译/预览代码改过）            → PARITY_GATE_STALE

   · 记录由 `node tools/parity-gate.mjs` 写（它会真的跑两个矩阵文件）；
   · 测试隔离实例默认种一份 PASS（否则每个发布用例都要先跑 10s 真浏览器矩阵），
     门禁本身的三种拒绝由 `test/fxCLINK28-parity-gate.test.mjs` 判红；
   · 只读文件 + sha256，不碰网络、不猜。
   ============================================================ */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PARITY_GATE_FILE = "parity-gate.json";

export const PARITY_GATE_MISSING = "PARITY_GATE_MISSING";
export const PARITY_GATE_FAILED = "PARITY_GATE_FAILED";
export const PARITY_GATE_STALE = "PARITY_GATE_STALE";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** 参与指纹的文件：只算**生产**预览/编译/帧渲染/压暗模块（不含 test/，否则云端缺测试目录会永远 STALE）。 */
export const PARITY_SOURCE_FILES = [
  "src/watchfaces/editor/DesignCorosCompile.mjs",
  "src/watchfaces/editor/DesignRender.mjs",
  "src/watchfaces/editor/DesignRenderPainters.mjs",
  "src/watchfaces/editor/DesignRenderIcons.mjs",
  "src/watchfaces/editor/DesignRenderEffects.mjs",
  "src/watchfaces/editor/ParityScene.mjs",
  "src/watchfaces/editor/EditorMaster.mjs",
  "src/watchfaces/editor/EditorClock.mjs",
  "src/watchfaces/editor/DesignModes.mjs",
  "src/watchfaces/editor/DesignLayerModel.mjs",
  "src/watchfaces/editor/DefaultFonts.mjs",
  "src/watchfaces/editor/FirmwareTextRenderer.mjs",
  "src/watchfaces/editor/FirmwareIconRenderer.mjs",
  "src/watchfaces/editor/FirmwareTone.mjs",
  "src/watchfaces/editor/AodTone.mjs",
  "src/watchfaces/editor/AodPreview.mjs",
  "src/watchfaces/editor/AodPreviewDim.mjs",
  "src/watchfaces/editor/AnalogHands.mjs",
  "src/web/components/face-editor.js",
];

export function parityGatePath(dataDir) {
  return path.join(String(dataDir || ""), PARITY_GATE_FILE);
}

/** 当前源码指纹（sha256，文件顺序固定；缺失文件也计入，避免“删掉就通过”）。 */
export function paritySourceFingerprint(root = ROOT) {
  const hash = crypto.createHash("sha256");
  for (const rel of PARITY_SOURCE_FILES) {
    hash.update(`${rel}\0`);
    try {
      hash.update(fs.readFileSync(path.join(root, rel)));
    } catch {
      hash.update("\0missing");
    }
    hash.update("\0");
  }
  return hash.digest("hex");
}

export function readParityGate(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function writeParityGate(file, record) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...record, at: new Date().toISOString() }, null, 2), "utf8");
  fs.renameSync(tmp, file);
  return readParityGate(file);
}

const gateMessage = {
  [PARITY_GATE_MISSING]: "还没有 parity 门禁记录：先在服务器上跑 `npm run parity:gate`，矩阵全绿后才能发布。",
  [PARITY_GATE_FAILED]: "最近一次 parity 矩阵没有全绿（或有 diff）：先修复并重跑 `npm run parity:gate`，再发布。",
  [PARITY_GATE_STALE]: "parity 门禁记录已过期：预览/编译/字模等源码改过，先重跑 `npm run parity:gate`。",
};

/** 发布门禁的实例策略：云端那台（运营半）不再逐次查——它的代码是**部署前**过门禁才上来的；
    本机（创作半）每次发布都必须查。理由见 docs/LINK-PARITY-REPORT.md §6。 */
export const PARITY_GATE_CLOUD_CODE_GATED = "PARITY_GATE_CLOUD_CODE_GATED";

export function publishGateFor({ role, dataDir, root = ROOT } = {}) {
  if (String(role || "") === "server") {
    return {
      ok: true,
      code: PARITY_GATE_CLOUD_CODE_GATED,
      message: "云端代码在部署前已过本机 parity 门禁（部署接口会检查）。",
    };
  }
  return checkParityGate({ dataDir, root });
}

/** 发布前唯一判据。`ok:false` 时调用方必须拒绝发布。 */
export function checkParityGate({ dataDir, root = ROOT } = {}) {
  if (!dataDir) return { ok: false, code: PARITY_GATE_MISSING, message: gateMessage[PARITY_GATE_MISSING] };
  const file = parityGatePath(dataDir);
  const record = readParityGate(file);
  if (!record) return { ok: false, code: PARITY_GATE_MISSING, message: gateMessage[PARITY_GATE_MISSING], file };
  if (String(record.status || "") !== "PASS") {
    return {
      ok: false, code: PARITY_GATE_FAILED, file,
      message: gateMessage[PARITY_GATE_FAILED],
      detail: `status=${String(record.status || "?")}${record.detail ? ` ${String(record.detail).slice(0, 300)}` : ""}`,
    };
  }
  /* 指纹先判：源码改过就是 STALE（比“记录内容不完整”更能指导用户）。 */
  const current = paritySourceFingerprint(root);
  if (String(record.fingerprint || "") !== current) {
    return {
      ok: false, code: PARITY_GATE_STALE, file,
      message: gateMessage[PARITY_GATE_STALE],
      detail: `recorded=${String(record.fingerprint || "").slice(0, 12)} current=${current.slice(0, 12)}`,
    };
  }
  /* PASS 必须带真实矩阵计数，且两个矩阵都 0 个 >0 —— 手写的 PASS 或旧工具记录不能混过去。 */
  const matrix = record.matrix;
  const goldenCells = Number(matrix?.golden?.cells);
  const packageCells = Number(matrix?.package?.cells);
  const nonzero = Number(matrix?.golden?.nonzero) + Number(matrix?.package?.nonzero);
  if (!(goldenCells > 0 && packageCells > 0) || nonzero !== 0) {
    return {
      ok: false, code: PARITY_GATE_FAILED, file,
      message: gateMessage[PARITY_GATE_FAILED],
      detail: matrix
        ? `matrix cells=${Number.isFinite(goldenCells) ? goldenCells : "?"}/${Number.isFinite(packageCells) ? packageCells : "?"} nonzero=${Number.isFinite(nonzero) ? nonzero : "?"}`
        : "PASS 记录没有矩阵计数",
    };
  }
  return { ok: true, file, record };
}
