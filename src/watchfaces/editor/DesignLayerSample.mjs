/* ============================================================
   R04 · 图层样例（`fixtures/layerDump.sample.json` 的来源，也是 R05 回放测试的输入）
   ------------------------------------------------------------
   为什么不是又一份 demo：底座就是 R03 展示页那一份 `buildDemoDesign()`（同一份设计，不复制），
   只补它缺的三个组件类型（number / battery / progress）—— 那样九个类型全在清单里，
   "每种组件在面板里落在哪一组、有哪些能力位"才有东西可量。
   另起一份手写设计 = 第二个真源，R03 改 demo 时这里不会跟着变。

   ⚠ 这份样例只服务图层 / 回放类判据，不追求好看。**它故意带着叠放**：
     demo 的底图 / 两个圆 / 时间本来就互相覆盖（那是 R03 用来验 z 序的），
     正好让命中判据量"面积最小者胜"；而"每个组件中心点命中自己"的那几条，
     取的是只被底图盖住的点（详见 `test/fx752` ⑦ 的注释）。
   ============================================================ */

import { buildDemoDesign } from "./DesignRenderDemo.mjs";
import { createComponent } from "./DesignComponents.mjs";
import {
  DESIGN_FORMAT,
  DESIGN_FORMAT_VERSION,
  DESIGN_MASTER,
  DESIGN_REQUIRED_ENTRIES,
  DESIGN_THUMBNAIL_NAME,
} from "./DesignSchema.mjs";
import { designAssetRefs } from "./DesignValidate.mjs";

/**
 * demo 的七个组件 + number / battery / progress = 十个。
 * id 一律带 `_demo` 后缀，与 demo 保持同一套命名习惯（`c_<type>_<n>` 的厂牌来自 `createComponent`）。
 */
export function buildLayerSampleDesign() {
  const design = buildDemoDesign();
  const components = design.components;
  const add = (type, patch) => {
    const component = createComponent({ type, existing: components, ...patch });
    Object.assign(component, patch.meta || {});
    components.push(component);
    return component;
  };

  add("number", {
    box: { x: 268, y: 448, w: 264, h: 64 },
    binding: { metric: "steps", sampleValue: 8200, showIcon: false, showUnit: false, unit: "" },
    style: { fontSize: 48, fontWeight: 700, color: "#7FD1FF", letterSpacing: 0, align: "center" },
    meta: { id: "c_number_demo", name: "步数（固件）", z: 7 },
  });
  add("battery", {
    box: { x: 340, y: 176, w: 120, h: 44 },
    binding: { percent: 62, showPercent: true, states: 12 },
    style: { color: "#C8FACC", fontSize: 36, fontWeight: 700, align: "center" },
    meta: { id: "c_battery_demo", name: "电量百分比（固件）", z: 8 },
  });
  add("progress", {
    box: { x: 112, y: 112, w: 128, h: 128 },
    binding: {
      kind: "arc", target: "exercise", percent: 60, startDeg: -90, endDeg: 270,
      thickness: 10, drawRemaining: true, fillDirection: "bottomUp",
    },
    style: { color: "#FF6A2B", trackColor: "#333333" },
    meta: { id: "c_progress_demo", name: "目标进度弧（固件）", z: 9 },
  });

  return design;
}

/** 样例包的固定 id（回放测试与 R10 打包都读它，不许各自再写一个字面量）。 */
export const LAYER_SAMPLE_PACKAGE_ID = "layer-sample";
export const LAYER_SAMPLE_MODEL = "pace-4";
export const LAYER_SAMPLE_AT = "2026-03-16T09:41:00.000Z";

/**
 * R05 回放用的**完整设计包**（R01 的 `{manifest, design, entries}` 形状）。
 * 为什么不在测试里手拼 manifest：那会让"基线"变成第二个真源 ——
 * `fixtures/layerDump.sample.json` 是这份 design 的投影，manifest 也必须是同一份设计的投影。
 * `stats` 由 `designAssetRefs`（校验器同款）算出来，不手写数字。
 */
export function buildLayerSamplePackage() {
  const design = buildLayerSampleDesign();
  const assets = designAssetRefs(design);
  return {
    manifest: {
      format: DESIGN_FORMAT,
      formatVersion: DESIGN_FORMAT_VERSION,
      id: LAYER_SAMPLE_PACKAGE_ID,
      name: "图层样例（R04 回放基线）",
      master: { width: DESIGN_MASTER.width, height: DESIGN_MASTER.height },
      model: LAYER_SAMPLE_MODEL,
      createdAt: LAYER_SAMPLE_AT,
      updatedAt: LAYER_SAMPLE_AT,
      author: "",
      thumbnail: DESIGN_THUMBNAIL_NAME,
      stats: { componentCount: design.components.length, assetCount: assets.unique },
    },
    design,
    // 资源清单包含 demo 引用的两张图（背景 + 烘焙图），否则校验器会判 IMAGE_ASSET_MISSING。
    entries: [...DESIGN_REQUIRED_ENTRIES, ...assets.refs.filter((ref) => !ref.bad).map((ref) => ref.path)],
  };
}
