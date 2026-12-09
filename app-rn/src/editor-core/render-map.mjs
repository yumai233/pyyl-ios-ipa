/* ============================================================
   editor-core/render-map.mjs — 图层类型 → 画布渲染器（唯一映射表）
   ------------------------------------------------------------
   为什么单独一张表：ADR 选了 react-native-svg，但「哪些类型走哪个渲染器」
   必须机器可判（少一种类型 = 少一层画面 = 用户说"少东西"）。
   类型清单来自 `DesignComponents.COMPONENTS`，不在这里另写一份。
   ============================================================ */
import { COMPONENTS, COMPONENT_BY_TYPE } from "../../../src/watchfaces/editor/DesignComponents.mjs";

/**
 * 渲染器语义：
 *   text    —— SVG Text（可带渐变/描边/发光）
 *   image   —— 包内 PNG 帧（scene.imageUri）
 *   shape   —— Rect / Ellipse / Line（含渐变、圆角、描边）
 *   analog  —— 指针（按 scene 给出的盒画时/分/秒指针）
 *   battery —— 12 帧电量（scene.imageUri 或内置 12 帧）
 *   progress—— 进度弧/条（arc_cut / kcal_progress / exercise_progress）
 */
export const LAYER_RENDERERS = {
  time: "text",
  analog: "analog",
  number: "image",
  heartRate: "text",
  date: "text",
  text: "text",
  image: "image",
  shape: "shape",
  battery: "battery",
  progress: "progress",
  stateIcon: "image",
};

export const RENDERER_FALLBACK = "text";

export function rendererFor(type) {
  return LAYER_RENDERERS[type] ?? RENDERER_FALLBACK;
}

/** 上游声明了但没映射的类型（判据用；正常应为空）。 */
export function unmappedTypes() {
  return COMPONENTS.map((component) => component.type ?? component).filter((type) => !(type in LAYER_RENDERERS));
}

export function componentTypeOf(type) {
  return COMPONENT_BY_TYPE[type] ?? null;
}
