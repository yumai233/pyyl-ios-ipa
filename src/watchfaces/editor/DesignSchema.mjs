/* ============================================================
   R01 · 设计包格式的**常量与类型**（唯一真源）
   ------------------------------------------------------------
   为什么单独一个模块：客户端导出前自检（R10）与服务端收到后校验（R12）必须读**同一份**
   枚举与常量。任何一边自己抄一份，就会出现"客户端写了服务端读不懂"—— 那正是 R01 §0 要防的事。

   ⚠ 本模块是**同构**的：浏览器与 Node 都直接 import，所以
     · 不许出现 `fs` / `path` / `Buffer` / `process` / `node:*` / `require(`（铁律 4）
     · 不许 import `src/shared/**`（那条路径没有静态路由，浏览器一定 404）
     · 前端引用本文件必须写**根绝对路径** `/editor-core/DesignSchema.mjs`
       （FX-387 实测：相对路径 `../../watchfaces/…` 在本机是对的，进了用户端版本包就 404）
   上面三条由 `test/fx749-design-package-contract.test.mjs` 逐条钉住，不靠自觉。
   ============================================================ */

/** 设计包格式标识（manifest.format 的固定值）。 */
export const DESIGN_FORMAT = "coros-watchface-design";

/** 当前唯一支持的格式版本。加字段/改语义 ⇒ 必须升这个数，并同步 SUPPORTED 列表。 */
export const DESIGN_FORMAT_VERSION = 1;

/** 校验器接受的版本集合。演进时只动这里。 */
export const SUPPORTED_FORMAT_VERSIONS = [1];

/** 母版尺寸（铁律 3：800×800 是唯一母版，设计包里不出现任何机型分辨率坐标）。 */
export const DESIGN_MASTER = { width: 800, height: 800 };

/**
 * 机型枚举 —— 值必须与 00.md §三 的 `model` 列**逐字相同**。
 * ⚠ 本仓已有的设备表真源是 `src/watchfaces/bincompiler/watchfaceTargets.mjs`（Node 侧，
 * 浏览器拿不到：静态白名单只放行 `/editor-core/` 下这几个纯前端模块）。
 * 所以这里是**契约侧的投影**，两份的一致性由 `test/fx749` ③ 双向钉住（漏一行/多一行/显示类型不同都判红）——
 * 与 FX-744 那张「通道表 ⇄ 服务端触发器前缀」对齐判据同一个做法。
 * 将来要把这两份真正收成一份，就把表本身搬进本目录并挂白名单，别继续加第三份。
 */
export const DESIGN_MODELS = [
  { model: "pace-pro", label: "PACE Pro", display: "amoled", previewSize: 416 },
  { model: "pace-4-pro", label: "PACE 4 Pro", display: "amoled", previewSize: 466 },
  { model: "pace-4", label: "PACE 4", display: "amoled", previewSize: 390 },
  { model: "pace-3", label: "PACE 3", display: "mip", previewSize: 240 },
  { model: "nomad", label: "NOMAD", display: "mip", previewSize: 260 },
  { model: "vertix-2", label: "VERTIX 2", display: "mip", previewSize: 280 },
  { model: "vertix-2s", label: "VERTIX 2S", display: "mip", previewSize: 280 },
  { model: "apex-4", label: "APEX 4", display: "mip", previewSize: 260 },
];

/** 只有 AMOLED 机型有 AOD 模式（00.md §三）。R01 §2.3 的 `modeOverrides.aod` 据此判。 */
export const MODEL_DISPLAY_BY_ID = DESIGN_MODELS.reduce((acc, m) => { acc[m.model] = m.display; return acc; }, {});

/**
 * FX-1335：发布机型（服务端 DEVICE_REGISTRY 的 id / code / name / resolution）
 * → 设计稿 `manifest.model`（DESIGN_MODELS 的字面量）。
 * 先按机型名精确匹配，再做前缀匹配（APEX 4 46mm → apex-4），最后按分辨率唯一匹配；
 * 分辨率撞车（260 / 280）且名字认不出时返回 null —— 宁可不转，也不猜错机型。
 */
export function designModelForPublishModel(model) {
  if (!model || typeof model !== "object") return null;
  const norm = (value) => String(value || "").toLowerCase().replace(/coros/g, "").replace(/[^a-z0-9]/g, "");
  const candidates = [model.name, model.label, model.code, model.id, model.model]
    .map(norm).filter(Boolean);
  for (const text of candidates) {
    const exact = DESIGN_MODELS.find((item) => norm(item.label) === text || item.model === text);
    if (exact) return exact;
  }
  for (const text of candidates) {
    const prefixed = DESIGN_MODELS.find((item) => text.startsWith(norm(item.label)));
    if (prefixed) return prefixed;
  }
  const screen = Number(String(model.resolution || model.screen || "").split("x")[0])
    || Number(model.previewSize) || 0;
  if (screen > 0) {
    const bySize = DESIGN_MODELS.filter((item) => item.previewSize === screen);
    if (bySize.length === 1) return bySize[0];
  }
  return null;
}

/**
 * 组件类型枚举 —— R01 只预留 00.md 裁决 2 点名的四类 + 三个通用类。
 * ★R02 每加一种组件类型，必须回来在这里登记；`fx749` ⑤ 断言"枚举恰好等于这份列表"，
 *   所以偷偷加类型会被判红（这是故意的：枚举是客户端与服务端共用的合同）。
 */
export const DESIGN_COMPONENT_TYPES = [
  "time", "analog", "number", "heartRate", "date", "text", "image", "shape", "battery", "progress", "stateIcon",
];

/** 资源目录约定（**路径形状的唯一来源**：R10 写、R12 读、校验器查存在，都从这里取）。 */
export const DESIGN_ASSET_DIRS = { images: "assets/images", fonts: "assets/fonts" };

/** 预览图在包里的固定文件名（R01 §2.1）。 */
export const DESIGN_THUMBNAIL_NAME = "preview.png";

/** 设计包根目录里必须有的三个文件（FORMAT.md 由 R10 附带，属可选自描述件）。 */
export const DESIGN_REQUIRED_ENTRIES = ["manifest.json", "design.json", DESIGN_THUMBNAIL_NAME];

/**
 * `z` 序约定（R01 §2.3 要求本轮明确）：
 * **z 小的先画**（在底下），数组顺序破平。图层面板从上到下 = z 从大到小。
 */
export const DESIGN_Z_ORDER = "ascending-first-drawn";

/**
 * @typedef {object} DesignManifest
 * @property {typeof DESIGN_FORMAT} format
 * @property {number} formatVersion
 * @property {string} id            表盘唯一 id，字符集 `[A-Za-z0-9._-]{1,80}`
 * @property {string} name          1–120 个字符
 * @property {{width:number,height:number}} master 恒 800×800
 * @property {string} model         DESIGN_MODELS 里的字面值
 * @property {string} createdAt     ISO8601
 * @property {string} updatedAt     ISO8601
 * @property {string} author        作者标识；允许空串（投稿时再补），但键必须存在
 * @property {string} thumbnail     恒 "preview.png"
 * @property {{componentCount:number,assetCount:number}} stats 冗余快查值，不是真源
 */

/**
 * @typedef {object} DesignBox 母版坐标：左上角 + 宽高
 * @property {number} x @property {number} y @property {number} w @property {number} h
 */

/**
 * @typedef {object} DesignComponent
 * @property {string} id            包内全局唯一、稳定（撤销/重做与服务端 diff 都靠它）
 * @property {string} type          DESIGN_COMPONENT_TYPES 之一
 * @property {DesignBox} box
 * @property {number} [rotation]
 * @property {number} [opacity]     0–1
 * @property {boolean} [visible]
 * @property {boolean} [locked]
 * @property {number} [z]           整数，小的先画
 * @property {string} [name]
 * @property {object} [binding]     组件特有语义（R02 逐个定义）
 * @property {object} [style]       外观（缺字段用 DesignDefaults）
 */

/**
 * @typedef {object} DesignPackage 交给 validateDesignPackage 的**已解包**形态
 * @property {DesignManifest} [manifest]
 * @property {object} [design]
 * @property {string[]} [entries]   包内路径清单，`/` 分隔、不带前导斜杠
 * @property {string} [manifestText] 可选：原文，用于体积与内联检查
 * @property {string} [designText]   可选：同上
 */
