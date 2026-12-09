/**
 * BinArtifactStore —— BIN 产物的唯一账本（FX-426）。
 *
 * 职责边界：只管「产物本身」，不管编译（BinCompiler）也不管发布（发布链另有其人）。
 * 它回答四个问题：这个作品×机型现在有没有 BIN？新鲜吗？能上公网吗？能删吗？
 *
 * 状态机（**四态互不合并**，站长明确要求）：
 *   missing            从没编译过
 *   compiling          正在编译（同一指纹的任务不重复排队）
 *   failed             编译失败 —— 记**真实原因**（错误码 + 原文），可重试
 *   ready              产物在、指纹当前、**无警告** ⇒ 可进发布清单
 *   ready_with_warnings产物在、指纹当前、但**有编译警告** ⇒ 记账可见、可人工放行，
 *                      **绝不会自动**变成「可公开安装」（红线③）
 *   stale              产物在但指纹已变（ZIP 换了 / 目标配置变了 / 编译器升级了）⇒ 需重编译
 *   unsupported        目标机型不在可编译目标表内，或项目机型注册表未收录
 *
 * 「已生成 BIN / 机型已上架 / 实时预览已开」是三件独立的事，本文件**只**回答第一件。
 *
 * 落盘：索引 JSON 原子写（tmp + rename），BIN 按**内容哈希**命名（同内容只存一份）。
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { BIN_COMPILER_VERSION, freshnessOf } from "./BinCompiler.mjs";

export const ARTIFACT_INDEX_NAME = "bin-artifacts.json";
export const ARTIFACT_DIR_NAME = "bin-artifacts";

/** 产物状态的展示口径（后台 UI 与用户端共用同一张表，不许各写一份）。 */
export const BIN_STATUS = Object.freeze({
  missing: { label: "未生成", tone: "idle", installable: false },
  compiling: { label: "生成中", tone: "busy", installable: false },
  failed: { label: "生成失败", tone: "bad", installable: false },
  ready: { label: "可安装", tone: "ok", installable: true },
  ready_with_warnings: { label: "有警告", tone: "warn", installable: false },
  stale: { label: "需重新生成", tone: "warn", installable: false },
  unsupported: { label: "机型不支持", tone: "idle", installable: false },
});

export class BinArtifactStore {
  /** @param {string} dataDir 云端/本地统一的数据目录（server.mjs 的 dataDir） */
  constructor(dataDir) {
    if (!dataDir) throw new TypeError("BinArtifactStore 需要 dataDir。");
    this.dataDir = path.resolve(dataDir);
    /* ⚠ 与 WorkLinkStore 同一条教训：刻意写 `dataDir` 而不是 `this.dataDir` ——
       `tools/audit-cloud-config.mjs` 的扫描判据只认 `join(dataDir, …)` 这一个形状。
       写成 `this.dataDir` 的话这两个文件对审计**隐形**（FX-426 就是这么漏掉表态的）。 */
    this.dir = path.join(dataDir, ARTIFACT_DIR_NAME);
    this.indexPath = path.join(dataDir, ARTIFACT_INDEX_NAME);
    this._state = null;
    /** 正在跑的任务：键 = 指纹，值 = Promise。去重口径与新鲜度指纹**同一个**（ZIP+目标+编译器版本）。 */
    this._running = new Map();
  }

  /* ---------------- 索引读写 ---------------- */

  state() {
    if (this._state) return this._state;
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(this.indexPath, "utf8")); } catch { raw = null; }
    this._state = {
      v: 1,
      artifacts: raw?.artifacts && typeof raw.artifacts === "object" ? raw.artifacts : {},
    };
    return this._state;
  }

  /** 原子写：临时文件 + rename（进程被杀也不会留下半个索引）。 */
  async writeState() {
    await fsp.mkdir(this.dir, { recursive: true });
    const tmp = `${this.indexPath}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(this.state(), null, 2), "utf8");
    await fsp.rename(tmp, this.indexPath);
    return true;
  }

  binPath(binSha256) {
    return path.join(this.dir, `${String(binSha256)}.bin`);
  }

  /* ---------------- 写入 ---------------- */

  /** BIN 内容落盘（内容哈希命名 ⇒ 同内容只存一份，天然去重）。 */
  async writeBin(bin) {
    const sha256 = crypto.createHash("sha256").update(bin).digest("hex");
    const file = this.binPath(sha256);
    await fsp.mkdir(this.dir, { recursive: true });
    if (!fs.existsSync(file)) {
      const tmp = `${file}.${process.pid}.tmp`;
      await fsp.writeFile(tmp, bin);
      await fsp.rename(tmp, file);
    }
    return { path: file, sha256, size: bin.length };
  }

  /**
   * 产物记录的 id = 新鲜度指纹（ZIP 哈希 + 目标配置 + 编译器版本）。
   * 三者任一变化就是**另一件产物**，旧的自动变 stale —— 不靠人工判断。
   */
  static idOf({ zipSha256, targetModel, modelCode, layout }) {
    return freshnessOf({ zipSha256, targetModel, modelCode, layout });
  }

  /** 记录一次成功编译。 */
  async put({ designKey, watchfaceId, source, target, bin, compiler, listedOnSite = false }) {
    const binSha = crypto.createHash("sha256").update(bin).digest("hex");
    const stored = await this.writeBin(bin);
    const id = BinArtifactStore.idOf({
      zipSha256: source.zipSha256,
      targetModel: target.model,
      modelCode: target.modelCode,
      layout: target.layout,
    });
    const prev = this.state().artifacts[id] || null;
    const rec = {
      id,
      designKey: String(designKey || ""),
      watchfaceId: watchfaceId ? String(watchfaceId) : null,
      source: {
        archivePath: String(source.archivePath || ""),
        archiveName: String(source.archiveName || ""),
        zipSha256: String(source.zipSha256 || ""),
        zipBytes: Number(source.zipBytes || 0),
      },
      target: {
        model: String(target.model),
        modelCode: String(target.modelCode || ""),
        firmwareType: String(target.firmwareType || ""),
        label: String(target.label || ""),
        resolution: String(target.resolution || ""),
        display: String(target.display || ""),
        layout: String(target.layout || ""),
        magic: String(target.magic || ""),
      },
      bin: {
        path: stored.path,
        sha256: stored.sha256,
        size: stored.size,
        faceId: Number(compiler?.faceId || 0),
        faceIdHex: `0x${Number(compiler?.faceId || 0).toString(16).toUpperCase()}`,
      },
      compiler: {
        version: BIN_COMPILER_VERSION,
        builtAt: new Date().toISOString(),
        status: "ok",
        warnings: Array.isArray(compiler?.warnings) ? compiler.warnings : [],
        durationMs: Number(compiler?.durationMs || 0),
      },
      listedOnSite: !!listedOnSite,
      /* 被哪些 Beta / 正式版本引用（发布链写入，删除保护靠它） */
      releases: Array.isArray(prev?.releases) ? prev.releases : [],
      /* FX-433：批准**不继承**。产物重新生成过（哪怕指纹没变）就意味着"被批的那一份"
         已经不是现在这一份，旧批必须当场作废、重新审。显式写死比"靠对象字面量没抄上一项"
         可靠 —— 后者是没有写明的不变量，改一行就会静默失效。 */
      approved: false,
      approvedAt: null,
      approval: null,
      createdAt: prev?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    if (binSha !== stored.sha256) throw new Error("BIN 内容哈希自校验失败。");
    this.state().artifacts[id] = rec;
    await this.writeState();
    return rec;
  }

  /** 记录一次失败（**真实原因**必须留下，否则后台只能显示"失败"两个字的空壳）。 */
  async markFailed({ designKey, watchfaceId, source, target, error, listedOnSite = false }) {
    const id = BinArtifactStore.idOf({
      zipSha256: source?.zipSha256 || "",
      targetModel: target?.model || "",
      modelCode: target?.modelCode || "",
      layout: target?.layout || "",
    });
    const prev = this.state().artifacts[id] || null;
    const rec = {
      id,
      designKey: String(designKey || ""),
      watchfaceId: watchfaceId ? String(watchfaceId) : null,
      source: {
        archivePath: String(source?.archivePath || ""),
        archiveName: String(source?.archiveName || ""),
        zipSha256: String(source?.zipSha256 || ""),
        zipBytes: Number(source?.zipBytes || 0),
      },
      target: {
        model: String(target?.model || ""),
        modelCode: String(target?.modelCode || ""),
        firmwareType: String(target?.firmwareType || ""),
        label: String(target?.label || ""),
        resolution: String(target?.resolution || ""),
        display: String(target?.display || ""),
        layout: String(target?.layout || ""),
        magic: String(target?.magic || ""),
      },
      /* 失败时**不能**保留旧 bin 字段 —— 否则后台会拿上一份产物冒充当前产物 */
      bin: null,
      compiler: {
        version: BIN_COMPILER_VERSION,
        builtAt: new Date().toISOString(),
        status: "failed",
        errorCode: String(error?.code || "UNKNOWN"),
        errorMessage: String(error?.message || error || ""),
        warnings: [],
      },
      listedOnSite: !!listedOnSite,
      releases: Array.isArray(prev?.releases) ? prev.releases : [],
      /* 失败重写同样清批准（同 put：被批的那一份已经不在账上了）。 */
      approved: false,
      approvedAt: null,
      approval: null,
      createdAt: prev?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.state().artifacts[id] = rec;
    await this.writeState();
    return rec;
  }

  /* ---------------- 查询 ---------------- */

  list(designKey = "") {
    const all = Object.values(this.state().artifacts);
    const k = String(designKey || "");
    return (k ? all.filter((a) => String(a.designKey) === k) : all)
      .sort((a, b) => String(a.target?.modelCode || "").localeCompare(String(b.target?.modelCode || ""), "zh"));
  }

  get(id) {
    return this.state().artifacts[String(id || "")] || null;
  }

  findByTarget(designKey, modelCode) {
    const k = String(designKey || ""), m = String(modelCode || "").toUpperCase();
    return this.list(k).find((a) => String(a.target?.modelCode || "").toUpperCase() === m) || null;
  }

  /**
   * 当前状态（**算出来的**，不是存出来的 —— 存一份状态就会和产物本身不同步）。
   * @param {object} record
   * @param {string} currentFingerprint 此刻的指纹（ZIP 哈希 + 目标 + 编译器版本）
   */
  static statusOf(record, currentFingerprint) {
    if (!record) return "missing";
    if (record.compiler?.status === "failed") return "failed";
    if (record.target?.unsupported) return "unsupported";
    if (!record.bin?.path || !fs.existsSync(record.bin.path)) return "missing";
    if (String(record.id) !== String(currentFingerprint)) return "stale";
    if (String(record.compiler?.version || "") !== BIN_COMPILER_VERSION) return "stale";
    const warnings = Array.isArray(record.compiler?.warnings) ? record.compiler.warnings : [];
    return warnings.length ? "ready_with_warnings" : "ready";
  }

  /** 可进发布清单（**自动**口径）：只有 ready。带警告的一律不算，必须人工放行。 */
  static autoInstallable(record, currentFingerprint) {
    return BinArtifactStore.statusOf(record, currentFingerprint) === "ready";
  }

  /**
   * 一条批准记录**必须绑定的证据**（FX-433）。
   *
   * 少了任何一项，「批准」都只剩一个没有主语的布尔值 —— 产物换了、源 ZIP 换了、
   * 编译器升级了，旧批还亮着，那就等于"带警告的内容可以靠一次点击永久放行"。
   * 这里列的九项就是「被批的到底是哪一份」的完整回答。
   */
  static approvalEvidenceOf(record) {
    const warnings = Array.isArray(record?.compiler?.warnings) ? record.compiler.warnings.map(String) : [];
    return {
      artifactId: String(record?.id || ""),
      designKey: String(record?.designKey || ""),
      modelCode: String(record?.target?.modelCode || ""),
      layout: String(record?.target?.layout || ""),
      magic: String(record?.target?.magic || ""),
      zipSha256: String(record?.source?.zipSha256 || ""),
      binSha256: String(record?.bin?.sha256 || ""),
      compilerVersion: String(record?.compiler?.version || ""),
      /* 警告集合按**内容**比较（顺序无关），否则上游调一下 Set 的插入顺序就会误判 */
      warnings: warnings.slice().sort(),
    };
  }

  /**
   * 这条批准**现在**还算不算数。任一项证据与当前记录不符 ⇒ 立刻失效（返回 false）。
   * 注意它不回答"能不能装"，只回答"批准有没有过期"。
   */
  static approvalValid(record) {
    const ap = record?.approval;
    if (!ap || typeof ap !== "object") return false;
    const was = ap.evidence;
    if (!was || typeof was !== "object") return false;
    const now = BinArtifactStore.approvalEvidenceOf(record);
    const sameArr = (a, b) => Array.isArray(a) && Array.isArray(b)
      && a.length === b.length && a.every((x, i) => String(x) === String(b[i]));
    return String(was.artifactId || "") === now.artifactId
      && String(was.designKey || "") === now.designKey
      && String(was.modelCode || "") === now.modelCode
      && String(was.layout || "") === now.layout
      && String(was.magic || "") === now.magic
      && String(was.zipSha256 || "") === now.zipSha256
      && String(was.binSha256 || "") === now.binSha256
      && String(was.compilerVersion || "") === now.compilerVersion
      && sameArr(was.warnings, now.warnings);
  }

  /** 「待审阅」= 产物在、有警告、且当前没有任何**仍然有效**的批准。 */
  static awaitingApproval(record, currentFingerprint) {
    if (BinArtifactStore.statusOf(record, currentFingerprint) !== "ready_with_warnings") return false;
    return !(record?.approved === true && BinArtifactStore.approvalValid(record));
  }

  /**
   * 最终「可公开安装」判定。
   * 无警告 ⇒ 自动可装；**有警告 ⇒ 必须有站长显式批准，且那次批准的证据与现在这一份逐项相符**。
   * 这条是红线③的落点：自动流程永远走不到「带警告却悄悄上线」；
   * FX-433 补上的另一半是 —— 批准**会过期**（产物/源 ZIP/编译器版本/警告集合任一变化即失效）。
   */
  static isInstallable(record, currentFingerprint) {
    const st = BinArtifactStore.statusOf(record, currentFingerprint);
    if (st === "ready") return true;
    if (st === "ready_with_warnings") {
      return record?.approved === true && BinArtifactStore.approvalValid(record);
    }
    return false;
  }

  /**
   * 站长显式批准 / 撤回批准（只影响带警告的产物；无警告的本就可装）。
   *
   * @param {string} id 产物指纹
   * @param {boolean} on
   * @param {object} [who] 审核留痕：`by` 审核人标签、`at` 时间、`via` 鉴权方式、`ip` 来源。
   *        ⚠ 这四项只是留痕，**不是**安全边界：真正的鉴权在 HTTP 路由（管理端闸门）那一层，
   *          本方法假定调用方已经过闸门（与 FullBackfill 同一条纪律）。
   */
  async setApproved(id, on, { by = "admin", at = "", via = "", ip = "" } = {}) {
    const rec = this.get(id);
    if (!rec) return null;
    const when = String(at || "") || new Date().toISOString();
    rec.approved = !!on;
    rec.approvedAt = on ? when : null;
    rec.approval = on
      ? {
          by: String(by || "admin").slice(0, 60),
          at: when,
          via: String(via || "").slice(0, 20),
          ip: String(ip || "").slice(0, 60),
          evidence: BinArtifactStore.approvalEvidenceOf(rec),
        }
      : null;
    rec.updatedAt = new Date().toISOString();
    await this.writeState();
    return rec;
  }

  /* ---------------- 删除保护 ---------------- */

  /**
   * 这个产物能不能删。
   * 被 Beta / 正式 / 回滚任一版本引用 ⇒ 不许删（删了线上就断链）。
   */
  canDelete(id) {
    const rec = this.get(id);
    if (!rec) return { ok: false, reason: "产物不存在。" };
    const refs = Array.isArray(rec.releases) ? rec.releases : [];
    if (refs.length) {
      return { ok: false, reason: `仍被 ${refs.length} 个发布版本引用（${refs.join("、")}），删除会让线上断链。` };
    }
    return { ok: true, reason: "" };
  }

  /** 发布链登记 / 撤销引用。kind: "beta" | "formal" | "rollback"。 */
  async setReleaseRef(id, kind, versionId, on = true) {
    const rec = this.get(id);
    if (!rec) return null;
    const key = `${kind}:${versionId}`;
    const set = new Set(Array.isArray(rec.releases) ? rec.releases : []);
    if (on) set.add(key); else set.delete(key);
    rec.releases = [...set].sort();
    rec.updatedAt = new Date().toISOString();
    await this.writeState();
    return rec;
  }

  /**
   * 删除产物（只删这一个，且只在没人引用时）。
   * 「删作品」不等于「删产物」—— 清理入口必须显式调这里并逐个检查。
   */
  async remove(id) {
    const chk = this.canDelete(id);
    if (!chk.ok) return { ok: false, reason: chk.reason };
    const rec = this.get(id);
    const binPath = rec?.bin?.path || "";
    try { if (binPath && fs.existsSync(binPath)) await fsp.unlink(binPath); } catch { /* 文件已不在 ⇒ 只清账 */ }
    delete this.state().artifacts[String(id)];
    await this.writeState();
    return { ok: true, removed: String(id) };
  }

  /** 只清账不删文件的孤儿回收（BIN 文件已丢失的记录）。 */
  async pruneMissing() {
    const st = this.state();
    const dead = Object.values(st.artifacts).filter((a) => a.bin?.path && !fs.existsSync(a.bin.path));
    for (const d of dead) delete st.artifacts[d.id];
    if (dead.length) await this.writeState();
    return dead.map((d) => d.id);
  }

  /* ---------------- 任务去重 ---------------- */

  /**
   * 同一指纹只跑一次：已在跑就返回同一个 Promise，跑完自动清除。
   * 去重口径与新鲜度指纹同源（ZIP 哈希 + 目标 + 编译器版本）—— 换任意一项就是新任务。
   */
  runDedup(fingerprint, task) {
    const key = String(fingerprint);
    const hit = this._running.get(key);
    if (hit) return hit;
    const p = Promise.resolve()
      .then(task)
      .finally(() => { this._running.delete(key); });
    this._running.set(key, p);
    return p;
  }

  runningCount() { return this._running.size; }
}
