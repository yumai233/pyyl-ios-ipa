/**
 * WorkJumpStore —— 每个**作品**的「安装前外部跳转」配置（FX-484）。
 *
 * ## 为什么与既有存储分开
 *   · `watchfaces` 每行是「一次 COROS 发布」，不是「一款作品」；
 *   · `designs` 表放的是作品元数据（名称/作者/标签…），`saveMeta` 的字段是**固定白名单**，
 *     硬塞一个新结构进去要么改表、要么污染既有语义；
 *   · 因此按 `WorkLinkStore`（FX-427）已经立好的范式：**一款作品一条 JSON**，
 *     落到 `dataDir/work-jumps.json`，原子写（tmp + rename）。
 *
 * ## 数据归属
 *   文件在 `dataDir` 下、**登记进 DATA_ITEMS**，因此随既有整库同步/发布通道走
 *   —— 这正是工单要求的「按项目现有数据归属与云端流程保存」。
 *   ⚠ 文件里**不含任何凭据**：抖音的 schema 是服务端按需生成的，配置里最多只留
 *     目标账号标识与一条 https 回退链接。
 *
 * ## 一条配置长什么样
 *   {
 *     enabled: boolean,        // 默认 false —— 不开就等于这个功能不存在
 *     kind: "douyin"|"https",  // 目标类型
 *     url: string,             // https 目标，或抖音的回退链接
 *     account: string,         // 抖音目标账号标识（仅服务端使用，不进公开接口）
 *     authorSlug: string,      // 归属作者（服务端写入，不信客户端）
 *     updatedAt: string,
 *     updatedBy: string,       // "author:<slug>" | "admin"
 *   }
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { validateWorkJump, jumpConfigVersion, publicJumpView } from "../shared/JumpTarget.mjs";

export const WORK_JUMP_INDEX_NAME = "work-jumps.json";

export class WorkJumpStore {
  /** @param {string} dataDir 与服务端同一个数据目录 */
  constructor(dataDir) {
    if (!dataDir) throw new TypeError("WorkJumpStore 需要 dataDir。");
    this.dataDir = path.resolve(dataDir);
    /* ⚠ 必须写成 `path.join(dataDir, …)`：`tools/audit-cloud-config.mjs` 只认这个形状。
       写成 this.dataDir 的话这个文件对审计隐形（WorkLinkStore 的注释里记过这次教训）。 */
    this.indexPath = path.join(dataDir, WORK_JUMP_INDEX_NAME);
    this._state = null;
  }

  state() {
    if (this._state) return this._state;
    try {
      const raw = JSON.parse(fs.readFileSync(this.indexPath, "utf8"));
      const works = raw && typeof raw.works === "object" && raw.works ? raw.works : {};
      this._state = { v: 1, works };
    } catch {
      this._state = { v: 1, works: {} };
    }
    return this._state;
  }

  async persist() {
    const st = this.state();
    await fsp.mkdir(this.dataDir, { recursive: true });
    const tmp = `${this.indexPath}.tmp-${process.pid}-${Date.now()}`;
    await fsp.writeFile(tmp, JSON.stringify(st, null, 2), "utf8");
    await fsp.rename(tmp, this.indexPath);
    return st;
  }

  /** 单条原始配置（找不到回 null）。 */
  get(designKey) {
    const k = String(designKey || "").trim();
    if (!k) return null;
    const row = this.state().works[k];
    return row && typeof row === "object" ? { ...row } : null;
  }

  /** 全部（管理员列表用）。 */
  all() {
    return Object.entries(this.state().works).map(([key, cfg]) => ({ key, ...cfg }));
  }

  /**
   * 写一条（**服务端校验过**才调用）。
   * @param {string} designKey
   * @param {object} input 原始输入（未经校验也可，本函数内部会校验）
   * @param {{authorSlug?:string, updatedBy?:string}} meta
   * @returns {{ok:boolean, code?:string, message?:string, value?:object}}
   */
  async set(designKey, input, { authorSlug = "", updatedBy = "" } = {}) {
    const k = String(designKey || "").trim();
    if (!k) return { ok: false, code: "WORK_KEY_REQUIRED", message: "缺少作品标识。" };
    const v = validateWorkJump(input);
    if (!v.ok) return v;
    const row = {
      ...v.value,
      authorSlug: String(authorSlug || "").trim().slice(0, 60),
      updatedAt: new Date().toISOString(),
      updatedBy: String(updatedBy || "").slice(0, 60),
    };
    row.version = jumpConfigVersion(row);
    const st = this.state();
    /* 关闭 + 无目标 ⇒ 直接删条目，不给文件里留垃圾行。 */
    if (!row.enabled) delete st.works[k];
    else st.works[k] = row;
    await this.persist();
    return { ok: true, value: row };
  }

  /** 删除一条（管理员强制清除用）。 */
  async remove(designKey) {
    const k = String(designKey || "").trim();
    const st = this.state();
    if (!st.works[k]) return { ok: false, reason: "NOT_FOUND" };
    delete st.works[k];
    await this.persist();
    return { ok: true };
  }

  /**
   * 公开投影：**只返回已上架作品当前生效的配置**。
   * @param {string} designKey
   * @param {{isPublic:boolean, hasDouyin?:boolean}} opts
   */
  publicView(designKey, { isPublic = false, hasDouyin = false } = {}) {
    /* 未上架作品一律不给 —— 未发布的草稿配置不能暴露给访客。 */
    if (!isPublic) return null;
    const cfg = this.get(designKey);
    return publicJumpView(cfg, { hasDouyin });
  }
}
