/**
 * WorkLinkStore —— 每个「作品 × 目标机型」的**分享链接账本**（FX-427）。
 *
 * ## 它为什么必须与 watchfaces 表分开
 *
 * `watchfaces` 表的每一行是「**一次 COROS 发布**」：它有自己的
 * `watchface_template_id` / `current_share_url` / `current_expire_at`。
 * 而站长的概念是「**一款作品**」（`DesignRepository.keyOf` 归出来的一个 key），
 * 一款作品下面有多个机型版本。
 *
 * 全量补齐要回答的是「**这款作品的这个机型，现在有没有一条还能用的链接**」——
 * 那是 (designKey, 目标机型代码) 这一层的事实，不是任何单独一行的属性。
 * 硬塞进 `watchfaces` 会立刻撞上两个既有语义：
 *   · FX-69 分辨率组：240/260/280 组里**多个实体机型共用一条链接**
 *     （用 W331 发布的链接 PACE 2 / PACE 3 / APEX 4 42mm 都能装）；
 *   · FX-420⑦ 母版行：组里有一行被标成母版，它是转换原稿、**整行跳过发布**。
 * 所以链接的正确键是 **分辨率组**（`ResolutionGroups.publishCodeOf` 给的代表码），
 * 而不是每个实体机型各一发 —— 重复创建 COROS 作品记录既是浪费也是站长明确反对的。
 *
 * ## 存什么（站长要求：URL 本身**不是**永久有效的）
 *
 *   长期保存的是 **站长账号下的表盘记录标识 + 服务端账本**；
 *   分享 URL 有 48 小时寿命（COROS 官方帮助 + 本项目 `OnDemandLink.LINK_VALID_MS`），
 *   因此每条记录都要留住"当前 URL + 有效期 + 目标机型 + 源记录 ID + 最近续期状态 + 历史"。
 *
 * ## 与既有续链设施的关系（复用，不另起）
 *
 *   · 状态判定 —— `OnDemandLink.classifyLink`（MISSING / UNPARSEABLE / EXPIRED / EXPIRING / VALID）
 *   · 真正续链 —— 由 server.mjs 注入的 `renew(watchfaceId)`，即
 *     `WatchfaceApplication.renew()`（含 FX-414 跨进程租约 + 乐观锁 + 原子写）
 *   本模块**只记账**，不碰 HTTP、不碰 COROS、不碰 SQLite。
 *
 * ## 安全
 *
 *   文件落在 `dataDir` 下、原子写（tmp + rename，与 `BinArtifactStore` 同一纪律）。
 *   账本里**只有** URL / 时间 / 机型码 / 表盘行 id —— 没有任何凭据、
 *   没有 userId、没有 SystemBind 材料（用户的 COROS 登录态与这里毫无关系）。
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

export const WORK_LINK_INDEX_NAME = "work-links.json";

/** 一条链接的账本状态（**与用户端展示无关** —— 那是后台运营术语，红线：不给访客看"已过期/续链中"）。 */
export const LINK_STATE_LABEL = Object.freeze({
  missing: "没有链接",
  unparseable: "到期时间不可读",
  expired: "已过期",
  expiring: "即将到期",
  valid: "有效",
});

export class WorkLinkStore {
  /** @param {string} dataDir 与服务端同一个数据目录 */
  constructor(dataDir) {
    if (!dataDir) throw new TypeError("WorkLinkStore 需要 dataDir。");
    this.dataDir = path.resolve(dataDir);
    /* ⚠ 这里刻意写 `dataDir` 而不是 `this.dataDir`：`tools/audit-cloud-config.mjs` 的扫描判据
       只认 `join(dataDir, …)` 这一个形状。写成 `this.dataDir` 的话这个账本文件对审计**隐形**
       （FX-426 的 bin-artifacts 就是这么漏掉表态的，报告里还写了「覆盖度干净」——那是假绿）。
       归属表与审计吃同一张表的前提，就是每个写进数据目录的名字都得能被扫到。 */
    this.indexPath = path.join(dataDir, WORK_LINK_INDEX_NAME);
    this._state = null;
  }

  /* ---------------- 索引读写（原子） ---------------- */

  state() {
    if (this._state) return this._state;
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(this.indexPath, "utf8")); } catch { raw = null; }
    this._state = {
      v: 1,
      links: raw?.links && typeof raw.links === "object" ? raw.links : {},
    };
    return this._state;
  }

  /** 原子写：临时文件 + rename（进程被杀不会留下半个索引）。 */
  async writeState() {
    await fsp.mkdir(this.dataDir, { recursive: true });
    const tmp = `${this.indexPath}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(this.state(), null, 2), "utf8");
    await fsp.rename(tmp, this.indexPath);
    return true;
  }

  /**
   * 记录键 = 作品 key + 分辨率组。
   * ⚠ 用**分辨率**而不是具体机型码：同组机型共用一条链接（FX-69 实测口径），
   *   按机型码存会把一条链接记成 N 条，续链时打出 N 次上游请求。
   */
  static keyOf(designKey, resolution) {
    return `${String(designKey || "").trim()}::${String(resolution || "").toLowerCase().trim()}`;
  }

  get(designKey, resolution) {
    return this.state().links[WorkLinkStore.keyOf(designKey, resolution)] || null;
  }

  /** 某作品的全部链接记录（后台"这一款每个机型什么状态"用）。 */
  list(designKey = "") {
    const k = String(designKey || "");
    return Object.values(this.state().links)
      .filter((r) => !k || String(r.designKey) === k)
      .sort((a, b) => String(a.resolution || "").localeCompare(String(b.resolution || ""), "zh"));
  }

  /**
   * 续链/发布成功后**原子落账**。
   *
   * @param {object} args
   * @param {string} args.designKey        作品 key
   * @param {string} args.resolution       分辨率组（"260x260"）
   * @param {string} args.publishCode      实际用的发布代表码（"W541"）
   * @param {string} args.url              新的分享 URL
   * @param {string} args.expireAt         新的到期时间（ISO）
   * @param {string} args.watchfaceId      站长的 COROS 表盘行 id（**源记录 ID**，字符串）
   * @param {string} [args.templateId]     COROS 模板 id（只作溯源，不参与判定）
   * @param {"issued"|"renewed"} [args.via] 这条链接是新建的还是续的（只作审计）
   * @returns {Promise<object>} 落账后的记录
   */
  async recordLink({ designKey, resolution, publishCode, url, expireAt, watchfaceId, templateId = "", via = "issued" }) {
    const key = WorkLinkStore.keyOf(designKey, resolution);
    const prev = this.state().links[key] || null;
    const now = new Date().toISOString();
    const history = Array.isArray(prev?.history) ? prev.history.slice(-19) : [];
    history.push({
      at: now,
      url: String(url || ""),
      expireAt: String(expireAt || ""),
      watchfaceId: String(watchfaceId || ""),
      via,
    });
    const rec = {
      key,
      designKey: String(designKey || ""),
      resolution: String(resolution || "").toLowerCase(),
      publishCode: String(publishCode || ""),
      /* 当前这一条 —— 续链成功才会被改写；失败时这里一个字节都不动。 */
      url: String(url || ""),
      expireAt: String(expireAt || ""),
      /* 站长的 COROS 表盘记录标识（长期保存的那一半） */
      watchfaceId: String(watchfaceId || ""),
      templateId: String(templateId || ""),
      lastRenewAt: via === "renewed" ? now : (prev?.lastRenewAt || null),
      lastRenewStatus: "ok",
      lastError: null,
      createdAt: prev?.createdAt || now,
      updatedAt: now,
      history,
    };
    this.state().links[key] = rec;
    await this.writeState();
    return rec;
  }

  /**
   * 记一次**失败**。
   *
   * ⚠ 红线：失败**绝不清掉 url / expireAt**（沿用 `renewAtomically` 只在成功时写的既有纪律）。
   *   只写 lastRenewStatus / lastError，好让后台如实显示"这一款现在续不上"，
   *   而不是把一条还能用到今天的链接显示成"没有链接"。
   */
  async recordFailure({ designKey, resolution, code, message }) {
    const key = WorkLinkStore.keyOf(designKey, resolution);
    const prev = this.state().links[key] || null;
    const now = new Date().toISOString();
    const rec = {
      key,
      designKey: String(designKey || ""),
      resolution: String(resolution || "").toLowerCase(),
      publishCode: String(prev?.publishCode || ""),
      url: String(prev?.url || ""),
      expireAt: String(prev?.expireAt || ""),
      watchfaceId: String(prev?.watchfaceId || ""),
      templateId: String(prev?.templateId || ""),
      lastRenewAt: prev?.lastRenewAt || null,
      lastRenewStatus: "failed",
      lastError: { code: String(code || "RENEW_FAILED"), message: String(message || "").slice(0, 300), at: now },
      createdAt: prev?.createdAt || now,
      updatedAt: now,
      history: Array.isArray(prev?.history) ? prev.history : [],
    };
    this.state().links[key] = rec;
    await this.writeState();
    return rec;
  }
}
