/* ============================================================
   起步模板（用户第一次打开表盘编辑器看到的那一份）
   ------------------------------------------------------------
   为什么单独成模块而不是写在 `web/components/face-editor.js` 里：
     它必须**随时可被校验器验一遍**。模板带错字段的后果不是"难看"，是
     「用户第一次点生成包必然被自己的模板挡住」—— 那种"永远发不出去"最难查，
     因为报错指向的是设计包，而错在模板。
     放进 /editor-core/ 之后，`test/fx1148-editor-draft.test.mjs` 能直接
     `validateDesignPackage(starterDesign())` 断言零 error，浏览器和测试读的是同一份。

   四个字段**一个都不能省**（2026-11-09 实测，见下方各自注释）：
     manifest.master / manifest.createdAt / manifest.updatedAt / design.version

   两个默认值**必须覆盖**，否则用户一进来就少东西或看警告：
     · 电量默认 `showPercent:false` ⇒ 预览里什么都不画（12 帧图标素材不在设计包里）
     · 数字默认 `showIcon:true`     ⇒ 恒带一条 ICON_SLOT_UNSUPPORTED 警告
   ============================================================ */
import { DESIGN_MASTER, DESIGN_FORMAT, DESIGN_FORMAT_VERSION } from "./DesignSchema.mjs";
import { DESIGN_TYPE_DEFAULTS } from "./DesignComponentDefaults.mjs";

/** `id` 字符集 [A-Za-z0-9._-]、长度 1–80（校验器 ID_INVALID）。 */
export function starterId(seed = Date.now()) {
  return `face-${Number(seed).toString(36)}`;
}

/**
 * 一份能直接用的起步模板：日期 + 时间 + 电量 + 步数，全在母版坐标里。
 * @param {{model?:string, now?:Date, name?:string, seed?:number}} [options]
 * @returns {{manifest:object, design:object}} 完整设计包（manifest + design）
 */
export function starterDesign({ model = "pace-4", now = new Date(), name = "我的表盘", seed = Date.now() } = {}) {
  const stamp = now instanceof Date ? now.toISOString() : String(now);
  const mk = (type, extra) => {
    const base = DESIGN_TYPE_DEFAULTS[type] || {};
    return {
      id: `c_${type}_${extra.n}`,
      type,
      name: extra.name || type,
      box: { ...(base.box || { x: 200, y: 200, w: 400, h: 120 }), ...(extra.box || {}) },
      binding: { ...(base.binding || {}), ...(extra.binding || {}) },
      style: { ...(base.style || {}), ...(extra.style || {}) },
      rotation: 0, opacity: 1, visible: true, locked: false, z: extra.n,
    };
  };
  const components = [
    mk("date", {
      n: 1, name: "日期",
      box: { x: 300, y: 210, w: 200, h: 60 },
      style: { fontSize: 44, color: "#9aa6b8" },
    }),
    mk("time", {
      n: 2, name: "时间",
      box: { x: 150, y: 290, w: 500, h: 190 },
      style: { fontSize: 150, fontWeight: 700 },
    }),
    mk("battery", {
      n: 3, name: "电量",
      box: { x: 300, y: 540, w: 200, h: 64 },
      /* showPercent 见文件头第 2 条：不打开就一行字都不画。 */
      binding: { showPercent: true, percent: 62 },
      style: { fontSize: 40, color: "#7fd1a8" },
    }),
    mk("number", {
      n: 4, name: "步数",
      /* FX-1604：盒高 64 → 78。图标槽 = min(盒高×0.72, 盒宽×0.28)，64 时只有**脸高的 5.7%**，
         而上游 CorosLink 的默认指标图标是 **7%**（`watchfaceDefaultIndicators.ts:63`）——
         站长说「默认图标比 Link 小很多」就是它。78 时两条约束正好都落在 32.6/466 = 7.0%。 */
      box: { x: 300, y: 630, w: 200, h: 78 },
      /* showIcon 见文件头第 2 条：打开就恒带警告，起步模板要"零警告"。 */
      binding: { metric: "steps", showIcon: true, sampleValue: 8200 },
      style: { fontSize: 40, color: "#8ab4ff" },
    }),
  ];
  return {
    manifest: {
      format: DESIGN_FORMAT,
      formatVersion: DESIGN_FORMAT_VERSION,
      id: starterId(seed),
      name,
      /* 铁律 3：母版恒为 800×800。省掉它 = MASTER_NOT_800。 */
      master: { width: DESIGN_MASTER.width, height: DESIGN_MASTER.height },
      model,
      author: "",
      /* 省掉 = TIMESTAMP_INVALID。 */
      createdAt: stamp,
      updatedAt: stamp,
      thumbnail: "preview.png",
      stats: { componentCount: components.length, assetCount: 0 },
    },
    design: {
      /* 省掉 = DESIGN_VERSION_UNSUPPORTED。 */
      version: DESIGN_FORMAT_VERSION,
      background: { color: "#000000", opacity: 1, imageId: null, zoom: 1 },
      components,
      /* FX-1343：配置图标覆盖层（旧稿缺省 = {}；新稿显式给出）。
         负号等图标是模板 config 的图标替换，不是可拖动组件。 */
      configAssetOverrides: {},
      /* FX-1343：删除留痕（本单只有负号入口；完整恢复见 FX-1345）。 */
      removedLayers: [],
      /* CLINK-G15：全新草稿 = made；remix / import / gallery 由各自入口写入。 */
      origin: "made",
      remixOf: null,
      replacedParts: [],
      sourceSha: "",
    },
  };
}
