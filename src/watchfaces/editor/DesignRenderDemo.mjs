/* ============================================================
   R03 · 展示页用的手工 design.json（R03 §2.8 要的"最小展示页"的数据）
   ------------------------------------------------------------
   为什么放进内核目录而不是写在页面里：这一份设计同时被三个地方要用 ——
   展示页（人眼看）、`test/fx751-*.test.mjs`（Node 断言）、
   `tools/verify-fx751-*.mjs`（真浏览器验收）。写在页面里 = 三处各一份 = 迟早不一样。
   组件全部由 R02 的 `createComponent()` 出厂（不手抄默认值），
   只改 id / z / box / binding，这样 R02 调默认值时这里自动跟着走。
   ============================================================ */

import { createComponent } from "./DesignComponents.mjs";

/** 展示页素材的固定 id：外壳只需为这两个 id 提供字节。 */
export const DEMO_ASSET_IDS = ["demo_bg", "demo_art"];

/**
 * 时间 + 心率 + 日期（点名的三个）+ 底图 + 两个圆（验叠放）+ 一行文字。
 * z 序刻意排成「所有烘焙都在固件之下」—— 那是真机能复现的叠放（见 `BAKED_ABOVE_FIRMWARE`）。
 * @param {{at?:string}} [options] `at` 只用于注释与标题，真正的预览时间由渲染入参给
 */
export function buildDemoDesign(options = {}) {
  const components = [];
  const add = (type, patch = {}) => {
    const component = createComponent({ type, existing: components, ...patch });
    Object.assign(component, patch.meta || {});
    components.push(component);
    return component;
  };

  add("image", {
    box: { x: 96, y: 96, w: 608, h: 608 },
    binding: { imageId: DEMO_ASSET_IDS[1], fit: "contain" },
    meta: { id: "c_image_demo", name: "底图（烘焙）", z: 0 },
  });
  add("shape", {
    box: { x: 256, y: 256, w: 288, h: 288 },
    binding: { shape: "ellipse", fillColor: "#10243A", fillOpacity: 0.95, strokeColor: null, strokeWidth: 0 },
    meta: { id: "c_shape_back", name: "大圆（烘焙 z 小）", z: 1 },
  });
  add("shape", {
    box: { x: 384, y: 384, w: 176, h: 176 },
    binding: { shape: "ellipse", fillColor: "#FF6A2B", radius: 88 },
    meta: { id: "c_shape_front", name: "小圆（烘焙 z 大，盖住大圆）", z: 2 },
  });
  add("text", {
    binding: { content: "COROS" },
    box: { x: 300, y: 148, w: 200, h: 48 },
    style: { fontSize: 34, fontWeight: 600, color: "#8A97A6", letterSpacing: 0.18, align: "center" },
    meta: { id: "c_text_demo", name: "文字（烘焙）", z: 3 },
  });
  add("date", {
    box: { x: 300, y: 226, w: 200, h: 52 },
    style: { fontSize: 40, fontWeight: 600, color: "#9FEAC8" },
    meta: { id: "c_date_demo", name: "日期（固件）", z: 4 },
  });
  add("time", {
    box: { x: 160, y: 300, w: 480, h: 168 },
    style: { fontSize: 150, fontWeight: 700, color: "#FFFFFF", letterSpacing: 0 },
    meta: { id: "c_time_demo", name: "时间（固件）", z: 5 },
  });
  add("heartRate", {
    box: { x: 300, y: 540, w: 200, h: 84 },
    binding: { sampleValue: 72, showIcon: false },
    meta: { id: "c_hr_demo", name: "心率（固件）", z: 6 },
  });

  return {
    version: 1,
    // 背景也引一张素材：这样 §4.2 的 `imageId + zoom` 路径与两个资源在展示页里都被真跑到
    background: { color: "#05070A", opacity: 1, imageId: DEMO_ASSET_IDS[0], zoom: 1 },
    components,
    ...(options.at ? { note: `预览时间见渲染入参 at=${options.at}` } : {}),
  };
}

/** 验收 ② 要来回切的三个时刻（`11:11` / `08:08` / `00:00`，R03 §4 原文）。 */
export const DEMO_TIME_PROBES = [
  { label: "11:11", at: "2026-03-16T11:11:11" },
  { label: "08:08", at: "2026-03-16T08:08:08" },
  { label: "00:00", at: "2026-03-16T00:00:00" },
];
