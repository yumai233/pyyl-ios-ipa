/**
 * ConvertReviewStore —— **图像转换人工确认**的批准账本（FX-438）。
 *
 * ## 为什么非要有这个文件
 *
 * `TargetZipBuilder.buildTargetZip()` 遇到「疑似满屏但差得太多」的素材时，
 * 全量补齐**没有人可问**，于是它有且只有两种正当处理：
 *   · 默认 ⇒ `needsReview`：**不生成 ZIP、不编译 BIN**（这是对的，绝不能悄悄自己决定）；
 *   · 调用方传 `approveReview:true` ⇒ 按"钉成精确屏幕尺寸"处理。
 *
 * 问题在于：`approveReview` 在此之前是**一次性调用参数**，没有任何地方把它记下来 ——
 * 于是后台出现「5 个分辨率卡在待人工确认、7 个机型被跳过」，而管理员**没有任何入口**
 * 去表达"我看过了，这张图可以钉"。唯一的出路是把 true 写死在某条调用里，
 * 那就是"悄悄替所有人批准"，正是本项目明令禁止的做法。
 *
 * 本文件把批准变成**可持久化、绑定证据、会过期**的记录。
 *
 * ## 三个独立状态不许混淆（这是本项目最容易出事的地方）
 *
 *   ① **图像转换审核**（本文件）：允许把某张素材钉成精确屏幕尺寸去生成目标 ZIP；
 *   ② **BIN 编译警告批准**（`BinArtifactStore`）：允许带警告的产物进公开清单；
 *   ③ **BIN 发布登记**（`syncBinReleaseRefs`）：让某个版本的用户端看得到它。
 * 批准 ① **不会**自动批准 ②，也不会自动做 ③ —— 三条各走各的闸门，谁也不能越权。
 *
 * ## 失效规则（宁可过期，不可沿用）
 *
 * 批准绑定：作品 / 分辨率 / 素材路径 + **素材内容指纹** + **母版 ZIP 指纹** +
 *           源尺寸 / 目标尺寸 + **转换规则版本**。
 * 母版换了、素材换了、目标尺寸变了、转换规则改了 ⇒ 旧批准**立刻失效**，必须重新审。
 */
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { TARGET_ZIP_RULE_VERSION } from "./TargetZipBuilder.mjs";

export const REVIEW_INDEX_NAME = "convert-review.json";

/** 状态字典（后台与测试共用同一份，不许各写一份）。 */
export const REVIEW_STATE = Object.freeze({
  pending: { label: "待人工确认", tone: "warn" },
  approved: { label: "已批准转换", tone: "ok" },
  expired: { label: "批准已失效（需重审）", tone: "warn" },
});

const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");

export class ConvertReviewStore {
  /**
   * @param {string} dataDir 云端/本地统一的数据目录
   * ⚠ 必须是 `path.join(dataDir, …)` —— `tools/audit-cloud-config.mjs` 只认这种写法
   *   （写 `this.dataDir` 扫不出来，会被判"未登记的数据文件"）。
   */
  constructor(dataDir) {
    this.file = path.join(dataDir, REVIEW_INDEX_NAME);
    this.cache = null;
  }

  async readAll() {
    if (this.cache) return this.cache;
    try {
      const txt = await fsp.readFile(this.file, "utf8");
      const j = JSON.parse(txt);
      this.cache = j && typeof j === "object" && Array.isArray(j.items) ? j : { version: 1, items: [] };
    } catch {
      this.cache = { version: 1, items: [] };
    }
    return this.cache;
  }

  async writeAll(all) {
    this.cache = all;
    /* 原子写：先写临时文件再改名 —— 与 BinArtifactStore 同一条纪律，
       半途断电也不该留下一个"半份批准"。 */
    const tmp = `${this.file}.tmp`;
    await fsp.mkdir(path.dirname(this.file), { recursive: true });
    await fsp.writeFile(tmp, JSON.stringify(all, null, 2), "utf8");
    await fsp.rename(tmp, this.file);
  }

  /** 一条批准的身份 = 作品 + 分辨率 + 素材路径（三者定一条，不掺时间戳）。 */
  static idOf({ designKey, resolution, assetPath } = {}) {
    return sha(`${String(designKey || "")}|${String(resolution || "").toLowerCase()}|${String(assetPath || "")}`);
  }

  /**
   * 批准是否**现在仍然有效**。
   * 判据只在这里写一份 —— 路由与 UI 都调用它，不许各处自己比一遍。
   * @param {object} rec 已存的批准记录
   * @param {{masterZipSha256:string, assetSha256:string, sourceSide:number, targetSide:number}} cur 当前实际值
   */
  static valid(rec, cur = {}) {
    if (!rec || rec.revoked === true) return false;
    if (String(rec.masterZipSha256 || "") !== String(cur.masterZipSha256 || "")) return false;
    if (String(rec.assetSha256 || "") !== String(cur.assetSha256 || "")) return false;
    if (Number(rec.sourceSide) !== Number(cur.sourceSide)) return false;
    if (Number(rec.targetSide) !== Number(cur.targetSide)) return false;
    /* 转换规则版本：planImage / 缩放 / 根文件策略一改就变 ⇒ 旧批准整批过期 */
    if (String(rec.ruleVersion || "") !== String(TARGET_ZIP_RULE_VERSION)) return false;
    return true;
  }

  /**
   * 取某作品某分辨率下**仍然有效**的已批准素材路径集合。
   * @returns {Promise<Set<string>>}
   */
  async approvedPathsOf(designKey, resolution, cur = {}) {
    const all = await this.readAll();
    const key = String(designKey || "");
    const res = String(resolution || "").toLowerCase();
    const out = new Set();
    for (const it of all.items) {
      if (String(it.designKey || "") !== key) continue;
      if (String(it.resolution || "").toLowerCase() !== res) continue;
      /* 素材指纹是**逐条**比对的，所以这里必须带上当前这一条的 assetSha256 ——
         少了它就会变成"整组放行"，那正是我们要避免的。 */
      if (!ConvertReviewStore.valid(it, cur)) continue;
      out.add(String(it.assetPath || ""));
    }
    return out;
  }

  /** 逐条比对（给预览界面用：哪些已批、哪些过期）。 */
  async stateOfItems(designKey, resolution, items = []) {
    const all = await this.readAll();
    const key = String(designKey || "");
    const res = String(resolution || "").toLowerCase();
    const byPath = new Map(all.items
      .filter((it) => String(it.designKey || "") === key && String(it.resolution || "").toLowerCase() === res)
      .map((it) => [String(it.assetPath || ""), it]));
    return items.map((it) => {
      const rec = byPath.get(String(it.path || ""));
      if (!rec || rec.revoked === true) return { ...it, state: "pending", approved: false };
      const cur = { masterZipSha256: it.masterZipSha256, assetSha256: it.assetSha256, sourceSide: it.sourceSide, targetSide: it.targetSide };
      return { ...it, state: ConvertReviewStore.valid(rec, cur) ? "approved" : "expired", approved: ConvertReviewStore.valid(rec, cur), approvedAt: rec.approvedAt || "", by: rec.by || "" };
    });
  }

  /**
   * 记录批准。**只记传入的那几条**，不默认全选、不自动批准整组。
   * @param {{designKey:string, resolution:string, items:Array<{path:string, sha256:string}>,
   *          masterZipSha256:string, sourceSide:number, targetSide:number, by?:string, via?:string}} args
   */
  async approve(args = {}) {
    const key = String(args.designKey || "");
    const res = String(args.resolution || "").toLowerCase();
    if (!key || !res) { const e = new Error("缺少作品 key 或分辨率。"); e.code = "REVIEW_KEY_REQUIRED"; throw e; }
    const list = Array.isArray(args.items) ? args.items : [];
    if (!list.length) { const e = new Error("没有要批准的素材（不许空批准）。"); e.code = "REVIEW_EMPTY"; throw e; }
    const all = await this.readAll();
    const at = new Date().toISOString();
    const written = [];
    for (const it of list) {
      const assetPath = String(it.path || "");
      if (!assetPath) continue;
      const id = ConvertReviewStore.idOf({ designKey: key, resolution: res, assetPath });
      const rec = {
        id,
        designKey: key,
        resolution: res,
        assetPath,
        assetSha256: String(it.sha256 || ""),
        masterZipSha256: String(args.masterZipSha256 || ""),
        sourceSide: Number(args.sourceSide),
        targetSide: Number(args.targetSide),
        ruleVersion: TARGET_ZIP_RULE_VERSION,
        approvedAt: at,
        by: String(args.by || "admin"),
        via: String(args.via || ""),
        revoked: false,
      };
      const at2 = all.items.findIndex((x) => x.id === id);
      if (at2 >= 0) all.items[at2] = rec; else all.items.push(rec);
      written.push(assetPath);
    }
    if (!written.length) { const e = new Error("没有有效的素材路径。"); e.code = "REVIEW_EMPTY"; throw e; }
    await this.writeAll(all);
    return { ok: true, approved: written, at, ruleVersion: TARGET_ZIP_RULE_VERSION };
  }

  /** 撤回某作品某分辨率的全部批准（改主意 / 母版重做时用）。 */
  async revoke({ designKey, resolution } = {}) {
    const key = String(designKey || "");
    const res = String(resolution || "").toLowerCase();
    const all = await this.readAll();
    let n = 0;
    for (const it of all.items) {
      if (String(it.designKey || "") !== key) continue;
      if (res && String(it.resolution || "").toLowerCase() !== res) continue;
      it.revoked = true;
      it.revokedAt = new Date().toISOString();
      n += 1;
    }
    if (n) await this.writeAll(all);
    return { ok: true, revoked: n };
  }

  /** 某作品的全部记录（后台展示 / 测试用）。 */
  async listOf(designKey) {
    const all = await this.readAll();
    const key = String(designKey || "");
    return all.items.filter((it) => String(it.designKey || "") === key);
  }
}
