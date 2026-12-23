/**
 * COROS 设备注册表（Device Registry）—— 全项目唯一的「内部型号代码 ↔ 官方产品名」映射源。
 *
 * 铁律：
 *   1. 内部型号代码（modelCode，如 W336）**不是**产品名称，绝不直接展示给用户；
 *   2. 只有本表收录且来源可追溯的代码，才允许显示为正式产品名；
 *   3. 未收录的代码一律走「未识别设备」路径，**禁止**用 `COROS + 代码` 造出伪产品名；
 *   4. 同产品不同内部代码（PACE 4 = W335/W336）在前台合并为一条；
 *      同系列不同实际规格（APEX 4 42mm / 46mm）必须保持两条可独立选择。
 *
 * FX-378 命名口径（站长定的）：**展示用的 `displayName` 一律不带品牌词 "COROS"**
 *   （"PACE 3"、"APEX 4 46mm"、"VERTIX 2S"）—— 本项目整站就是 COROS 表盘站，品牌在每个徽章上
 *   重复一遍只是噪音。三条边界要守住：
 *     · **存储态与 COROS API 的 `COROS <代码>`（`normalizeFirmwareType` / `apiValue`）一字不改**，
 *       那是接口值不是产品名，改了会破坏发布与持久化；
 *     · 外部原文（飞书 D 列 "COROS PACE 3"、文件名 "coros-pace-3.zip"）仍然要认得 ——
 *       一切匹配走 `normalizeCode` / `deviceKeyOf`（它们会剥品牌），**不许**在调用方各自 `replace(/^COROS/)`
 *       （那就是第二份清单）；
 *     · 型号代码注解（`firmwareLabel` 的 `（COROS W331）`）保留 —— 那是代码，不是产品名。
 *
 * 来源与置信度（source 字段，禁止臆造）：
 *   - "android-v25"      : 移植自项目历史 Android V25 `data/remote/FirmwareTypes.kt`（经 COROS catalog API 探测确认）
 *   - "user-confirmed"   : 用户明确确认的映射（W335/W336 → PACE 4；W541/W542 → APEX 4）
 *   - "official-site"    : COROS 官网可核实的**产品名称与尺寸/分辨率**（如 APEX 4 官方确有 42mm/46mm 两种规格，
 *                          https://coros.com/apex4/specs ）
 *
 * 分辨率与共享链接（FX-22，2026-09-11 经官方规格页核实）：
 *   - PACE 2  240×240  https://coros.com/pace2/specs
 *   - PACE 3  240×240  https://coros.com/pace3/specs
 *   - APEX 4 42mm 240×240（COROS 官方规格/授权渠道表；46mm 为 260×260）
 *   - PACE 4  390×390 AMOLED；PACE Pro 416×416 AMOLED；VERTIX 2S 280×280
 *   - PACE 4 Pro 466×466（FX-113；分辨率由用户提供，型号代码可溯源至印尼 DJID 认证）
 *   - 同分辨率 → 表盘链接通用（SharedLinkGroups 由此派生，见 SharedLinkGroups.mjs）
 *
 * 注意：COROS 未公开手表内部型号代码与产品名的对照表，因此**型号代码侧**只能依据上述可追溯来源；
 * 我们不新增任何无来源的代码。
 */

/** @typedef {{ modelCode: string, displayName: string, series: string, size: string|null, resolution: string|null, generation: number|null, status: "current"|"legacy", watchFace: boolean, source: string, note?: string }} DeviceEntry */

/** @type {DeviceEntry[]} */
export const DEVICE_REGISTRY = [
  // ---------- PACE ----------
  /* FX-113（2026-09-22 新增）：PACE 4 Pro = W337，466×466。
     来源分层（严格遵守「不臆造」铁律）：
       · 型号代码 W337 / 产品名 COROS PACE 4 PRO / 证书号 125116/DJID/2026 ——
         印尼 e-Sertifikasi DJID(SDPPI) 官方认证库，2026-08-05 备案，
         申请人 PT Denka Pratama Indonesia，原产国 China。多来源可交叉核实
         （wearablefans / the5krunner / chinesesmartwatches 均逐字引用同一证书字段）。
       · **466×466 分辨率由用户提供（user-confirmed）** —— 公开渠道截至 2026-09-22
         （即官方发布会当日）尚未公布屏幕规格，故**不标 official-site**。
         待官方规格页可核实后应升级来源标注。 */
  { modelCode: "W337", displayName: "PACE 4 Pro", series: "PACE", size: null, resolution: "466x466", generation: 4, status: "current", watchFace: true, source: "user-confirmed", note: "PACE 4 Pro（2026-09-22 发布）。型号代码 W337 与产品名可溯源至印尼 e-Sertifikasi DJID 证书 125116/DJID/2026（2026-08-05 备案）。**466×466 由用户提供**：公开渠道尚未公布屏幕规格，待官方规格页可核实后升级来源标注。**466×466 组的唯一机型 → 默认发布代表码**" },
  { modelCode: "W336", displayName: "PACE 4", series: "PACE", size: null, resolution: "390x390", generation: 4, status: "current", watchFace: true, source: "user-confirmed", note: "与 W335 属同一产品，前台合并展示；390×390 见官方规格/评测表" },
  { modelCode: "W335", displayName: "PACE 4", series: "PACE", size: null, resolution: "390x390", generation: 4, status: "current", watchFace: true, source: "user-confirmed", note: "与 W336 属同一产品，前台合并展示" },
  { modelCode: "W331", displayName: "PACE 3", series: "PACE", size: null, resolution: "240x240", generation: 3, status: "legacy", watchFace: true, source: "user-confirmed", note: "240×240（用户提供代号表 2026-09-20；https://coros.com/pace3/specs）。**240×240 组的默认发布代表码**：用户实测用 W331 发布的链接 PACE 2 / PACE 3 / APEX 4 42mm 均可安装" },
  { modelCode: "W332", displayName: "PACE Pro", series: "PACE", size: null, resolution: "416x416", generation: null, status: "legacy", watchFace: true, source: "user-confirmed", note: "416×416 AMOLED（用户提供代号表 2026-09-20）" },
  { modelCode: "B18", displayName: "PACE 2", series: "PACE", size: null, resolution: "240x240", generation: 2, status: "legacy", watchFace: true, source: "user-confirmed", note: "用户提供代号表 2026-09-20（✅ 确认）：B18 = PACE 2，240×240。同组默认用 W331 发布（用户实测可覆盖 PACE 2）" },
  { modelCode: "PACEM1", displayName: "PACE M1", series: "PACE", size: null, resolution: "240x240", generation: 1, status: "legacy", watchFace: true, source: "user-confirmed", note: "用户提供代号表 2026-09-20（✅ 确认）：PACEM1 = PACE M1（2017），240×240" },
  { modelCode: "PACE2", displayName: "PACE 2", series: "PACE", size: null, resolution: "240x240", generation: 2, status: "legacy", watchFace: true, source: "official-site", note: "240×240：https://coros.com/pace2/specs。历史「手动归类」用条目；**真实固件代码为 B18**，新数据请用 B18" },

  // ---------- APEX ----------
  { modelCode: "W541", displayName: "APEX 4 46mm", series: "APEX", size: "46mm", resolution: "260x260", generation: 4, status: "current", watchFace: true, source: "user-confirmed", note: "官方确有 42/46mm 两种规格，两型号必须可分；46mm 260×260。**260×260 组的默认发布代表码**（与 APEX 2 Pro / NOMAD 同组）" },
  { modelCode: "W542", displayName: "APEX 4 42mm", series: "APEX", size: "42mm", resolution: "240x240", generation: 4, status: "current", watchFace: true, source: "user-confirmed", note: "42mm 240×240（与 PACE 2/3 同分辨率，表盘链接通用）" },
  { modelCode: "W522", displayName: "APEX 2", series: "APEX", size: null, resolution: "240x240", generation: 2, status: "legacy", watchFace: true, source: "user-confirmed", note: "用户提供代号表 2026-09-20（✅ 确认）：W522 = APEX 2，**240×240**（注意：历史合并条目 W317 记为 260×260，已不准，见 W317 注释）" },
  { modelCode: "W521", displayName: "APEX 2 Pro", series: "APEX", size: null, resolution: "260x260", generation: 2, status: "legacy", watchFace: true, source: "user-confirmed", note: "用户提供代号表 2026-09-20（✅ 确认）：W521 = APEX 2 Pro，260×260" },
  { modelCode: "W521B", displayName: "APEX 2 Pro", series: "APEX", size: null, resolution: "260x260", generation: 2, status: "current", watchFace: true, source: "user-confirmed", note: "用户提供代号表 2026-09-20（✅ 确认）：W521B = APEX 2 Pro（2024 revision），260×260；与 W521 同产品" },
  { modelCode: "W317", displayName: "APEX 2 / APEX 2 Pro", series: "APEX", size: null, resolution: null, generation: 2, status: "legacy", watchFace: true, source: "android-v25", note: "⚠ 历史合并条目，机型未细分且分辨率已证伪：APEX 2=W522(240×240)、APEX 2 Pro=W521(260×260)。分辨率置空（不做错误自检），新数据请改用细分代码" },
  { modelCode: "B17", displayName: "APEX Pro", series: "APEX", size: null, resolution: "240x240", generation: null, status: "legacy", watchFace: true, source: "user-confirmed", note: "用户提供代号表 2026-09-20（✅ 确认）：B17 = APEX Pro（2019），240×240" },
  { modelCode: "B15", displayName: "APEX 46mm", series: "APEX", size: "46mm", resolution: "240x240", generation: 1, status: "legacy", watchFace: true, source: "user-confirmed", note: "用户提供代号表 2026-09-20（✅ 确认）：B15 = APEX 46mm（2018），240×240" },
  { modelCode: "B13", displayName: "APEX 42mm", series: "APEX", size: "42mm", resolution: "218x218", generation: 1, status: "legacy", watchFace: true, source: "user-confirmed", note: "用户提供代号表 2026-09-20（✅ 确认）：B13 = APEX 42mm（2018），**218×218**（全系唯一 218 分辨率）" },
  { modelCode: "W310", displayName: "APEX", series: "APEX", size: null, resolution: null, generation: 1, status: "legacy", watchFace: true, source: "android-v25", note: "历史条目（对应 B13 42mm / B15 46mm）；分辨率未细分，置空" },

  // ---------- VERTIX ----------
  { modelCode: "B19", displayName: "VERTIX 2", series: "VERTIX", size: null, resolution: "280x280", generation: 2, status: "legacy", watchFace: true, source: "user-confirmed", note: "用户提供代号表 2026-09-20（✅ 确认）：B19 = VERTIX 2（2021），280×280" },
  { modelCode: "B19S", displayName: "VERTIX 2S", series: "VERTIX", size: null, resolution: "280x280", generation: 2, status: "legacy", watchFace: true, source: "user-confirmed", note: "用户提供代号表 2026-09-20（✅ 确认）：B19S = VERTIX 2S（2024），280×280。**280×280 组的默认发布代表码**" },
  { modelCode: "B16", displayName: "VERTIX", series: "VERTIX", size: null, resolution: "240x240", generation: 1, status: "legacy", watchFace: true, source: "user-confirmed", note: "用户提供代号表 2026-09-20（✅ 确认）：B16 = VERTIX（2019），240×240" },
  { modelCode: "W280", displayName: "VERTIX 2", series: "VERTIX", size: null, resolution: "280x280", generation: 2, status: "legacy", watchFace: true, source: "android-v25", note: "历史条目（对应 B19），280×280" },
  { modelCode: "W270", displayName: "VERTIX", series: "VERTIX", size: null, resolution: null, generation: 1, status: "legacy", watchFace: true, source: "android-v25", note: "历史条目（对应 B16），分辨率置空" },

  // ---------- NOMAD ----------
  { modelCode: "W942", displayName: "NOMAD", series: "NOMAD", size: null, resolution: "260x260", generation: 1, status: "current", watchFace: true, source: "user-confirmed", note: "用户提供代号表 2026-09-20（✅ 确认）：W942 = NOMAD（2025），**260×260** → 与 APEX 4 46mm / APEX 2 Pro 同组，可用 W541 发布的链接覆盖" },
  { modelCode: "W942B", displayName: "NOMAD", series: "NOMAD", size: null, resolution: "260x260", generation: 1, status: "current", watchFace: true, source: "user-confirmed", note: "用户提供代号表 2026-09-20（✅ 确认）：W942B = NOMAD（revision），260×260；与 W942 同产品" },

  // ---------- KIPRUN（Decathlon × COROS 联名款）----------
  /* FX-1114（2026-11-06 新增）：KIPRUN GPS 500 BY COROS = Decathlon 与 COROS 联名跑步表，
     硬件即 PACE 2 平台（1.2" 240×240 64 色 MiP 屏、48g；COROS 官方支持站 support.coros.com
     有独立固件 Release Notes，属 COROS 体系内设备）。分辨率经官方零售规格页核实为 240×240
     （sportraining.es / decathlon.ae / decathlon.com.hk 商品页逐字一致）。站长确认与 PACE 2 通用
     ⇒ 归入 240×240 组，与 PACE 2 / PACE 3 / APEX 4 42mm 共用默认发布代表码 W331 的表盘链接
     （"把 PACE 2 配对到那儿去" 在分辨率共享模型下即自动成立）。 */
  { modelCode: "KIPRUN", displayName: "KIPRUN GPS 500", series: "KIPRUN", size: null, resolution: "240x240", generation: 1, status: "current", watchFace: true, source: "user-confirmed", note: "Decathlon × COROS 联名款（约 2021–2022，商品名 GPS 500 BY COROS）。240×240（1.2\" MiP 64 色，多家零售规格页核实）。硬件同 PACE 2 平台，与 PACE 2/3、APEX 4 42mm 同分辨率 → 表盘链接通用（默认发布代表码 W331）。COROS 官方支持站有独立固件 Release Notes（support.coros.com/hc/.../KIPRUN-GPS-500-Release-Notes）。型号代码 KIPRUN 为产品标识，非 Decathlon SKU 8736273；若日后查到 COROS 内部固件代码再回补，发布仍走 240×240 组代表码 W331。" },

  // ---------- 已知存在但不支持自定义表盘（官方产品体系内，非手表表盘目标） ----------
  /* FX-378：去品牌后如果只留 "DURA"，展示名就塌成了型号代码本身（注册表完整性测试就是这么防的）。
     它本来也不是表盘设备（watchFace:false，界面里永远归进「非表盘设备」），
     所以这里给的是"名字 + 它到底是什么"，不新造任何产品名。 */
  { modelCode: "DURA", displayName: "DURA 骑行码表", series: "DURA", size: null, generation: null, status: "current", watchFace: false, source: "official-site", note: "骑行码表，不参与手表表盘设备列表" },
];

const BY_CODE = new Map(DEVICE_REGISTRY.map((d) => [d.modelCode.toUpperCase(), d]));

/** 去掉 "COROS " 前缀并大写，得到内部型号代码 */
export function normalizeCode(value) {
  return String(value ?? "").trim().replace(/^COROS\s+/i, "").toUpperCase();
}

/** 品牌词 —— 展示名一律不带它（FX-378），但**输入**随时可能带（飞书 D 列原文、文件名、用户手打）。 */
export const DEVICE_BRAND = "COROS";

/**
 * 剥掉品牌词，得到展示用名称。
 * 只在这一处实现 —— 任何地方要"去前缀"都必须调它，不许再手写 `replace(/^COROS/)`
 * （本仓库反复出事的就是这种"每个调用点各抄一遍规则"）。
 * 品牌词可能出现在合并条目（"COROS APEX 2 / APEX 2 Pro"）的开头，也可能被用户写成小写。
 */
export function stripBrand(name) {
  return String(name ?? "").trim().replace(new RegExp(`^${DEVICE_BRAND}\\s+`, "i"), "").trim();
}

/**
 * FX-381⑩：**写入口径**（与显示口径分开的第二个词汇表，站长十项待定第 10 项）。
 *
 * 问题：FX-378 把 `displayName` 去品牌之后，绑定弹窗下拉的 value 也跟着变成 `PACE 4`，
 * 于是新写的 `feishu_bindings.device` 与站长**在线表格 D 列里的历史行**（`COROS PACE 4`）不再是同一种文本。
 * 表格是他对外分享的东西 —— 显示层去品牌没问题，**导出/落库那一份不该跟着改**。
 *
 * 规则（只在这一处，两个词汇表各自有唯一函数）：
 *   显示 = `stripBrand` / `displayNameOf`；写入 = 本函数。
 *   · 认得的机型 ⇒ `COROS <展示名>`（已经带品牌的不重复加）；
 *   · 组合行原文（"P2/P3" 这类 LEGACY_COMBO_ROWS 写法）⇒ **原样返回**，那是表格里的既有写法，不加工；
 *   · 认不出来的输入 ⇒ 原样返回（红线：不猜一个官方名）。
 *   空 ⇒ 空串。
 * 匹配侧不受影响：`deviceKeyOf` 本来就把品牌词剥掉再比，老行新行都认得。
 */
export function sheetDeviceTextOf(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  if (comboKeyOf(raw)) return raw;                       /* 组合行是表格里既有的写法，原样 */
  /* 认两种输入：型号代码（W336）或显示名（PACE 4）。
     ⚠ 显示名**不唯一**（W335/W336 都叫 PACE 4），但那两条的 displayName 相同 ⇒ 结果确定，
        这里不需要"挑一个代表码"（挑了就等于又引入哪条优先的第二套规则）。
     BY_CODE 只按代码索引，所以这里扫 DEVICE_REGISTRY，不新建第三份映射表。 */
  const upper = stripBrand(raw).toUpperCase();
  const hit = DEVICE_REGISTRY.find((d) => String(d.modelCode).toUpperCase() === upper
    || String(d.displayName).toUpperCase() === upper);
  if (!hit) return raw;                                  /* 认不出来 ⇒ 原样返回，不猜一个官方名 */
  return `${DEVICE_BRAND} ${hit.displayName}`;
}

/**
 * FX-87 → FX-378：老表格里「一行覆盖多机型」的组合行写法。
 * 这里同时是**唯一**的组合行定义处：`deviceKeyOf` 用它识别组合行，`deviceKeysCompatible`
 * 用它展开成员 —— 成员存的是**型号代码**（不是显示名），所以改名不会破坏兼容判断。
 * 新增一种组合行写法：只加一条，别在别处再写正则。
 */
export const LEGACY_COMBO_ROWS = [
  /* 行首写法后面还能带别的机型（"P2/P3/APEX(42mm)" 也归到这一行），所以第一段不锚死结尾 */
  { key: "P2/P3", pattern: /^p2\s*\/\s*p3|^p2p3$/i, codes: ["B18", "PACE2", "W331"] },
];

/** 文本是否是某个组合行写法（是 → 返回它的 key） */
export function comboKeyOf(label) {
  const t = String(label ?? "").trim();
  if (!t) return null;
  const hit = LEGACY_COMBO_ROWS.find((c) => c.pattern.test(t));
  return hit ? hit.key : null;
}

/** 组合行 key → 它覆盖的设备归一键（= 各成员代码的显示名）；不是组合行 → [] */
export function comboMemberKeys(key) {
  const hit = LEGACY_COMBO_ROWS.find((c) => c.key === key);
  if (!hit) return [];
  /* 同产品多代码（B18 与历史条目 PACE2 都是 PACE 2）去重，免得组合行展开出一样的成员 */
  return [...new Set(hit.codes.map((c) => displayNameOf(c)).filter(Boolean))];
}

/** 查注册表；未收录返回 null（调用方必须走「未识别」分支，不得猜测） */
export function deviceOf(value) {
  const code = normalizeCode(value);
  if (!code) return null;
  return BY_CODE.get(code) ?? null;
}

export function isKnownDevice(value) {
  return deviceOf(value) != null;
}

/** 是否支持自定义表盘（只有 watchFace=true 的型号才可进入表盘设备列表） */
export function supportsWatchFace(value) {
  const d = deviceOf(value);
  return !!d && d.watchFace === true;
}

/* ------------------------------------------------------------------ *
 * FX-68：用户登记的型号代码（真实故障驱动）
 *
 * 背景：COROS 账号里会出现本表未收录的型号代码（实测 B18 / R4），
 * 而**同分辨率的不同机型在 COROS 侧可能是不同的固件代码**
 * （PACE 2 / PACE 3 同为 240×240，却被观测到分属不同代码）。
 * 若把 A 机型的表盘用 B 机型的代码发布，另一机型的用户安装时就会提示「不支持该设备」。
 *
 * 铁律不变：**绝不臆造对应关系**。未收录的代码只能由用户显式登记
 * （机型名 + 分辨率），登记后才会进入发布链路与分类视图。
 * ------------------------------------------------------------------ */

/** 登记（或更新）一个用户自定义型号代码；返回写入的条目。 */
export function registerUserDevice(input) {
  const code = String(input?.modelCode ?? "").trim().toUpperCase();
  if (!code) return null;
  const entry = {
    modelCode: code,
    displayName: stripBrand(input.displayName) || `自定义设备 ${code}`,
    series: String(input.series || "自定义").trim() || "自定义",
    size: input.size ?? null,
    resolution: input.resolution ? String(input.resolution).trim() : null,
    generation: null,
    status: "current",
    watchFace: input.watchFace !== false,
    source: "user-registered",
    note: String(input.note || "用户登记（来源：本人确认）"),
  };
  const i = DEVICE_REGISTRY.findIndex((d) => d.modelCode.toUpperCase() === code);
  if (i >= 0) DEVICE_REGISTRY[i] = entry;
  else DEVICE_REGISTRY.push(entry);
  BY_CODE.set(code, entry);
  syncFirmwareTypes();
  return entry;
}

/** 批量装载（服务启动时从持久化文件读入）。 */
export function loadUserDevices(list = []) {
  const out = [];
  for (const d of list || []) { const e = registerUserDevice(d); if (e) out.push(e); }
  return out;
}

/** 是否用户登记的条目（UI 标注用）。 */
export function isUserRegistered(value) {
  return deviceOf(value)?.source === "user-registered";
}

/**
 * 分辨率兼容自检：归档里是否含有该设备所需分辨率的目录。
 * 不含 → 该机型用户安装时很可能提示「不支持该设备」（FX-68 真实故障）。
 * @returns {{ok:boolean|null, required:string|null, present:string[], missing:string|null, reason:string}}
 *   ok=null 表示该设备分辨率未登记（无法判断，**不报警**）。
 */
export function checkArchiveResolutions(firmwareType, archiveResolutions = []) {
  const need = resolutionOf(firmwareType);
  const present = (archiveResolutions || []).map((r) => String(r).toLowerCase()).filter(Boolean);
  if (!need) return { ok: null, required: null, present, missing: null, reason: "该设备分辨率未登记，无法自检" };
  const dir = `watchface_${need}`;
  const hit = present.includes(dir.toLowerCase());
  return { ok: hit, required: need, present, missing: hit ? null : dir, reason: hit ? "" : `归档里没有 ${dir} 目录` };
}

/**
 * 用户可见名称。**未知代码绝不返回 "COROS <代码>"**（FX-22 §九：内部代号不得作为用户可见产品名）。
 * @returns {string} 正式产品名，或「未识别设备」（型号代号只进日志/诊断，见 diagnosticLabelOf）
 */
export function displayNameOf(value) {
  const code = normalizeCode(value);
  if (!code) return "未选择设备";
  const d = BY_CODE.get(code);
  return d ? d.displayName : "未识别设备";
}

/** 诊断/日志用标签：含原始型号代号（**只允许**出现在日志、title 提示与控制台，不得作为产品名渲染） */
export function diagnosticLabelOf(value) {
  const code = normalizeCode(value);
  if (!code) return "未选择设备";
  const d = BY_CODE.get(code);
  return d ? `${d.displayName}（${d.modelCode}）` : `未识别设备（型号代码 ${code}）`;
}

/** 带代码的展示（技术场景，如设置里的固件下拉）：COROS PACE 4（W336） */
export function displayNameWithCode(value) {
  const code = normalizeCode(value);
  if (!code) return "未选择设备";
  const d = BY_CODE.get(code);
  return d ? `${d.displayName}（${d.modelCode}）` : `未识别设备（型号代码 ${code}）`;
}

/**
 * 前台分组键（表盘设备工作区用）：
 *   - 已收录且支持表盘 → 同产品不同代码合并（W335/W336 → COROS PACE 4）
 *   - 已收录但**不支持表盘**（如 DURA 骑行码表）→ 非表盘设备（型号代码 X），不混进表盘分类
 *   - 未收录 → 未识别设备（型号代码 X）
 */
export function groupKeyOf(value) {
  const code = normalizeCode(value);
  if (!code) return "未选择设备";
  const d = BY_CODE.get(code);
  if (!d) return "未识别设备";
  return d.watchFace ? d.displayName : "非表盘设备";
}

/**
 * 侧边栏/筛选用的设备分组。
 * @param {{firmwareType?: string, firmware_type?: string}[]} watchfaces
 * @returns {{series: string, items: {key: string, label: string, codes: string[], count: number}[]}[]}
 */
export function groupDevicesForUI(watchfaces = []) {
  const byKey = new Map();
  for (const w of watchfaces) {
    const code = normalizeCode(w?.firmwareType ?? w?.firmware_type);   // 兼容 Repository 行（snake_case）与 view（camelCase）
    if (!code) continue;
    const d = BY_CODE.get(code);
    const key = groupKeyOf(code);
    const series = !d ? "UNKNOWN" : (d.watchFace ? d.series : "NON_WATCH");
    if (!byKey.has(key)) {
      byKey.set(key, { key, label: key, codes: [], count: 0, series });
    }
    const item = byKey.get(key);
    if (!item.codes.includes(code)) item.codes.push(code);
    item.count += 1;
  }
  const seriesOrder = ["PACE", "APEX", "VERTIX", "KIPRUN", "UNKNOWN", "NON_WATCH"];
  const groups = new Map();
  for (const item of byKey.values()) {
    if (!groups.has(item.series)) groups.set(item.series, []);
    groups.get(item.series).push(item);
  }
  return [...groups.entries()]
    .sort((a, b) => seriesOrder.indexOf(a[0]) - seriesOrder.indexOf(b[0]))
    .map(([series, items]) => ({ series, items: items.sort((a, b) => a.label.localeCompare(b.label, "zh")) }));
}

/** 分辨率（官方规格核实；未收录/未公开 → null） */
export function resolutionOf(value) {
  const d = deviceOf(value);
  return d?.resolution ?? null;
}

/** 手动设备选择器选项（FX-22 §九：识别失败时提供手动选择设备；含全部支持表盘的型号） */
export function manualDeviceOptions() {
  return DEVICE_REGISTRY
    .filter((d) => d.watchFace)
    .map((d) => ({ value: d.modelCode, label: d.displayName, resolution: d.resolution, source: d.source }));
}

/* ------------------------------------------------------------------ *
 * FX-732：访客表单用的机型下拉 —— **列产品名，不列型号代码**
 *
 * 站长 2026-10-29 原话：「未来希望直接列出所有机型，注意是列**机型名字**，
 * 不是 W336、W331 这种看不懂的代号。比如高驰 PACE3、PACE4 可以列，
 * 但不要列 W 开头 B 开头的。」
 *
 * 与前一个函数的差别只有「按什么去重」：
 *   · `manualDeviceOptions()` 按**型号代码**一行一个（发布/适配要精确到代码，
 *     W335 与 W336 是两行，因为发布时确实要选一个代码）；
 *   · `feedbackDeviceOptions()` 按**产品名**一行一个（访客只认产品，不认代码）。
 * 两者都从 `DEVICE_REGISTRY` 派生 —— **没有第二份机型名单**。
 *
 * 同名多代码（PACE 4 = W335/W336）用哪一行代表？优先 `status === "current"`，
 * 同状态取注册表里先出现的那个。这是**发送/存库用的代码**，不是展示给访客的东西；
 * 访客看到的永远是 `label`（产品名）。
 * ------------------------------------------------------------------ */

/** 产品名 → 代表型号代码（同名多代码合并成一条）。
 *  2026-11-02：额外带 `series` / `status` / `ambiguous` 三个**派生字段**，供用户端按系列分组
 *  （站长：「按系列来分，不要折叠」）。它们同样只从 DEVICE_REGISTRY 派生，不是第二份名单。
 *  `ambiguous=true` = 注册表里**分辨率已置空**的历史合并桶（如 W317「APEX 2 / APEX 2 Pro」、
 *  W310「APEX」）—— 它们指向的机器都已有各自独立条目，所以放在系列最后、样式更淡，
 *  **不隐藏**（站长 2026-11-02：「那也是机型，不要排除」）。 */
function buildFeedbackDeviceOptions() {
  const byName = new Map();
  for (const d of DEVICE_REGISTRY) {
    if (!d.watchFace) continue;
    const name = d.displayName;
    const prev = byName.get(name);
    if (!prev) {
      byName.set(name, {
        value: name, label: name, code: d.modelCode, current: d.status === "current",
        series: d.series || "OTHER",
        status: d.status === "current" ? "current" : "legacy",
        ambiguous: !d.resolution,
      });
      continue;
    }
    if (!prev.current && d.status === "current") {
      prev.code = d.modelCode; prev.current = true;
      prev.status = "current"; prev.ambiguous = !d.resolution;
    }
  }
  return [...byName.values()].map((o) => ({
    value: o.value, label: o.label, code: o.code,
    series: o.series, status: o.status, ambiguous: o.ambiguous === true,
  }));
}

/** 访客机型下拉（产品名口径）。每次现算 —— 用户登记新设备后 `DEVICE_REGISTRY` 会变长。 */
export function feedbackDeviceOptions() {
  return buildFeedbackDeviceOptions();
}

/**
 * 把访客提交的机型值解析成**型号代码**（存库口径）。
 * 接受三种输入（历史与表单混在一起，必须都认）：
 *   ① 型号代码（`W336` / `COROS W336`）—— 老表单发出的值；
 *   ② 产品名（`PACE 4` / `COROS PACE 4`）—— 新表单发出的值；
 *   ③ 其它无法识别的自由文本 → 返回 `""`（调用方按"不在名单内"拒绝）。
 * @returns {string} 型号代码；认不出回空串
 */
export function feedbackDeviceCodeOf(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  if (isKnownDevice(raw)) return normalizeCode(raw);
  const name = stripBrand(raw).toLowerCase();
  if (!name) return "";
  const hit = buildFeedbackDeviceOptions().find((o) => o.label.toLowerCase() === name);
  return hit ? hit.code : "";
}

/**
 * 展示口径：**历史行里可能是代码、也可能是产品名、也可能是当年的自由文本**。
 * 能认就翻成产品名（且顺手剥掉品牌词），认不出就原样返回 ——
 * 绝不把"未识别设备"盖到一条真实历史记录上（FX-732：历史自由文本映射不了就原样展示）。
 */
export function feedbackDeviceLabelOf(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  const code = feedbackDeviceCodeOf(raw);
  return code ? displayNameOf(code) : raw;
}

/** 兼容视图：供 /api/firmwares 与导入选择器使用（firmwareType / apiValue / device / sheetText）。
    FX-381⑩：`device` 是**显示口径**（去品牌，站长界面上看到的），
    `sheetText` 是**写入 / 落库口径**（官方全名 `COROS PACE 4`，与他在线表格 D 列的历史行同一种文本）。
    两个词汇表都由这一处下发 —— 浏览器侧不许自己再拼一次品牌前缀。 */
/** 由注册表派生（用户登记新设备后会重新生成，见 syncFirmwareTypes）。 */
const buildFirmwareTypes = () => DEVICE_REGISTRY
  .filter((d) => d.watchFace)
  .map((d) => ({
    firmwareType: d.modelCode,
    apiValue: `COROS ${d.modelCode}`,
    device: d.displayName,           // 显示口径：正式产品名，不带品牌词（FX-378 站长定的）
    sheetText: sheetDeviceTextOf(d.displayName),   // FX-381⑩：写入 / 落库口径：官方全名（带品牌）
    series: d.series,
    size: d.size,
    resolution: d.resolution,
    status: d.status,
    source: d.source,
  }));

/** 兼容视图：供 /api/firmwares 与导入选择器使用（firmwareType / apiValue / device / resolution）。
 *  数组引用恒定（用户登记设备时**原地**刷新内容，各 import 方自动可见）。 */
export const FIRMWARE_TYPES = buildFirmwareTypes();
function syncFirmwareTypes() {
  FIRMWARE_TYPES.length = 0;
  FIRMWARE_TYPES.push(...buildFirmwareTypes());
}

/** 归一化为 API 需要的 "COROS <CODE>" 形式；未知固件原样加前缀，不猜测设备名。 */
export function normalizeFirmwareType(value) {
  const code = normalizeCode(value);
  return code ? `COROS ${code}` : "";
}

/** 单行描述（日志/诊断用）：正式产品名（COROS 代码） */
export function firmwareLabel(value) {
  const code = normalizeCode(value);
  if (!code) return "";
  const d = BY_CODE.get(code);
  return d ? `${d.displayName}（COROS ${d.modelCode}）` : `未识别设备（型号代码 ${code}）`;
}

export function isSupportedFirmware(value) {
  return isKnownDevice(value);
}

/* ------------------------------------------------------------------ *
 * FX-87：设备标签归一键 —— 三端统一语义的唯一权威实现
 *
 * 服务端（FeishuCellParser）直接 re-export 本函数；Web 前端（core.js）以
 * FIRMWARE_TYPES 下发数据做同语义注入式实现。
 * ⚠ 原本还有第三端 —— iPhone Scriptable 生成器（内嵌 __FIRMWARE_DATA__）；
 *   那条链路已于 2026-10-29 整链删除，现在只有两端对拍（fx87-coupling.test.mjs）。
 * ------------------------------------------------------------------ */

/**
 * 设备匹配 key：把表格 D 列 / 绑定记录里的各种写法归一为「注册表展示名」（展示仍用原文）。
 *   - 组合行变体（"P2/P3"、"P2P3"、"P2/P3/APEX(42mm)"）→ "P2/P3"（老表格一行覆盖两机型，无单一机型对应）
 *   - 全名 / 去尺寸 / 系列缩写 / 型号代码 → 唯一展示名（"Pace3"/"w331"/"COROS PACE 3" → "PACE 3"）
 *   - 同产品多代码合并（W335/W336 → "PACE 4"）；斜杠合并条目（"APEX 2 / APEX 2 Pro"）只做整名匹配
 *   - 命中多个机型（纯 "APEX4" 分不清 42/46mm）或未收录 → null（绝不猜）
 * ⚠ FX-378：归一键跟着展示名走（去掉品牌前缀）。**带前缀的外部原文仍然认**——
 *   下面的 `squash` 会剥掉它，所以旧飞书行 "COROS PACE 3" 归一成 "PACE 3"，与代码侧同键、匹配不破。
 * @returns {string|null} 归一键；无法归一 → null（此时只能按原文精确匹配）
 */
export function deviceKeyOf(label) {
  const text = label == null ? "" : String(label).trim();
  if (!text) return null;
  const t = text.toLowerCase().replace(/\s+/g, " ");
  const combo = comboKeyOf(text);
  if (combo) return combo;
  const firms = FIRMWARE_TYPES;
  const squash = (s) => String(s ?? "").toLowerCase().replace(/^coros\s+/, "").replace(/[\s()（）]+/g, "");
  const target = squash(text);
  if (!target) return null;
  const whole = new Set(), partial = new Set();
  for (const f of firms) {
    const dev = String(f.device ?? "");
    if (squash(dev) === target) { whole.add(dev); continue; }
    if (String(f.firmwareType || "").toLowerCase() === target) { partial.add(dev); continue; }
    /* 斜杠合并条目（历史遗留、细分条目已存在）只做整名匹配，不拆分参与别名匹配 */
    if (dev.includes("/")) continue;
    let matched = false;
    const trimmed = dev.trim().toLowerCase().replace(/^coros\s+/, "");
    const noSize = trimmed.replace(/\s*\d+\s*mm\s*$/i, "").trim();
    const base = noSize && noSize !== trimmed ? noSize : trimmed;
    if (squash(base) === target) matched = true;
    else {
      const m = /^(pace|apex|vertix|nomad|trex|t rex|the mode)\s*(\d+)\s*(pro|s)?$/.exec(base);
      if (m && (m[1][0] + m[2] + (m[3] || "")) === target) matched = true;
    }
    if (matched) partial.add(dev);
  }
  if (whole.size === 1) return [...whole][0];
  if (whole.size > 1) return null;
  if (partial.size === 1) return [...partial][0];
  if (partial.size > 1) return null;
  /* 历史缩写兜底（注册表已含对应条目时返回正式名，理论上不会落到旧键） */
  if (/^p4$|^pace\s*4$/.test(t)) return firms.map((f) => String(f.device)).find((d) => /pace\s*4/i.test(d)) || "P4";
  if (/^pro$|^pace\s*pro$/.test(t)) return firms.map((f) => String(f.device)).find((d) => /pace\s*pro/i.test(d)) || "Pro";
  return null;
}

/**
 * FX-87：两个归一键是否指同一设备（或组合行包含成员机型）。
 * 组合行 "P2/P3" 是老表格里「一行覆盖 PACE 2/3 两机型」的合集写法：
 * 绑定 PACE 2（归一为 "COROS PACE 2"）写入 "P2/P3" 行是合法的，反之亦然 ——
 * 设备一致性校验必须放行，否则注册表归一越准、误拦越多（FX-41R 真实场景）。
 * 服务端 FeishuSyncService 与本函数同语义（iPhone Scriptable 那一端 2026-10-29 已删）。
 */
export function deviceKeysCompatible(a, b) {
  if (a == null || b == null) return false;
  if (a === b) return true;
  /* FX-378：成员由 LEGACY_COMBO_ROWS 的**型号代码**派生，不再硬编码显示名 ——
     否则改一次名字就得同时改这里和 iPhone 内嵌那份（那正是它此前的状态）。 */
  const membersOf = (k) => {
    const list = comboMemberKeys(k);
    return list.length ? list : [k];
  };
  const A = membersOf(a), B = membersOf(b);
  return A.some((x) => B.includes(x));
}
