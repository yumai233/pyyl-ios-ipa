/* ============================================================
   editor-core/scene.mjs — 画布渲染模型（原生 UI 只画这份）
   ------------------------------------------------------------
   唯一几何真源：`ParityScene.mjs`（预览与编译共用同一个 scene，G34C/D/E）。
   这里不重算坐标，只做三件事：
     1. 把 scene 的 layer 与 design 的 component 对上（拿样式/绑定）；
     2. 把包内 PNG 解析成 data URI（SVG/Image 能直接画）；
     3. 提供命中测试（点选）与选中框（手柄）。
   AOD = 同一函数换 mode；不另写一套几何（任务书 §3.1「唯一真源」）。
   ============================================================ */
import { buildParityScene } from "../../../src/watchfaces/editor/ParityScene.mjs";
import { designAssetPath } from "../../../src/watchfaces/editor/DesignValidate.mjs";
import { boundsContainsPoint } from "../../../src/watchfaces/editor/DesignHitTest.mjs";
import { DESIGN_MASTER } from "../../../src/watchfaces/editor/DesignSchema.mjs";
import { EDITOR_MASTER, toEditorCoords } from "../../../src/watchfaces/editor/EditorMaster.mjs";
import { dataUriOf } from "./bytes.mjs";

export { DESIGN_MASTER, EDITOR_MASTER };

function entryIndex(project) {
  const byPath = new Map();
  const bySuffix = new Map();
  for (const entry of project.entries) {
    byPath.set(entry.path, entry);
    bySuffix.set(entry.path, entry);
  }
  return {
    find(asset) {
      if (!asset) return null;
      const text = String(asset).replace(/\\/g, "/");
      if (byPath.has(text)) return byPath.get(text);
      for (const [path, entry] of byPath) {
        if (path.endsWith(`/${text}`) || path.endsWith(text)) return entry;
      }
      return null;
    },
  };
}

function assetIdOf(component) {
  const binding = component?.binding ?? {};
  const style = component?.style ?? {};
  return String(binding.imageId || style.iconAssetId || style.fontId || "");
}

/** 把 design 的素材 id 解析成包内条目（图片 → data URI）。 */
export function resolveAsset(project, asset) {
  const index = entryIndex(project);
  const text = String(asset ?? "");
  if (!text) return null;
  const direct = index.find(text);
  if (direct) return direct;
  for (const kind of ["images", "fonts"]) {
    const path = designAssetPath(kind, text);
    if (!path) continue;
    const entry = index.find(path);
    if (entry) return entry;
  }
  return null;
}

/**
 * 生成画布模型。
 * @param {object} project
 * @param {{target?:number, mode?:'bright'|'aod', sample?:object, withImages?:boolean}} [options]
 */
export function buildScene(project, options = {}) {
  const target = Number(options.target ?? 390) || 390;
  const mode = options.mode === "aod" ? "aod" : "bright";
  /* 与编译链（DesignCorosCompile）**同一条口径**：
     源包本来就是 800 母版（importMeta.sourceConfig.screen === 800）⇒ 直接 800；
     其它 App 设计 ⇒ 先转 466 编辑器坐标再算 scene。
     这样预览和装到表上的盒子是同一套取整，不会出现「编辑里对、装机偏 1px」。 */
  const importSrc = project.design?.importMeta?.sourceConfig || null;
  const authoringNative = Boolean(importSrc && Number(importSrc.screen) === 800);
  const sceneDesign = authoringNative ? project.design : toEditorCoords(project.design);
  const scene = buildParityScene(sceneDesign, {
    target,
    mode,
    sample: options.sample,
    master: authoringNative ? DESIGN_MASTER : EDITOR_MASTER,
  });
  const components = new Map();
  for (const component of project.design.components ?? []) components.set(component.id, component);
  for (const layer of project.design.sprites ?? []) components.set(layer.id, layer);
  for (const layer of project.design.backgroundElements ?? []) components.set(layer.id, layer);
  for (const layer of project.design.nativeData ?? []) components.set(layer.id, layer);

  /* 背景：颜色 / 渐变 / 包内背景图（C-LINK 的「背景」卡就是改这三样）。 */
  const rawBackground = project.design.background && typeof project.design.background === "object" ? project.design.background : {};
  const backgroundImage = rawBackground.imageId ? resolveAsset(project, rawBackground.imageId) : null;
  const background = {
    color: String(rawBackground.color || "#000000"),
    opacity: Number.isFinite(Number(rawBackground.opacity)) ? Number(rawBackground.opacity) : 1,
    gradient: rawBackground.gradient && typeof rawBackground.gradient === "object" ? rawBackground.gradient : null,
    imageUri:
      rawBackground.dataUri && options.withImages !== false
        ? String(rawBackground.dataUri)
        : backgroundImage && options.withImages !== false
          ? dataUriOf(backgroundImage.data)
          : null,
  };

  const withImages = options.withImages !== false;
  const official = options.officialFont && options.officialFont.id ? options.officialFont : null;
  const sampleDate = (() => {
    const raw = options.sample && options.sample.at ? options.sample.at : null;
    const at = raw ? new Date(raw) : new Date(0);
    return Number.isNaN(at.getTime()) ? new Date(0) : at;
  })();
  const weekdayIndex = (sampleDate.getUTCDay() + 6) % 7; /* Monday = 0 */
  const monthIndex = sampleDate.getUTCMonth(); /* 0–11 */
  function officialFrameIndexFor(component) {
    if (!official) return null;
    const binding = component && component.binding ? component.binding : {};
    const kind = String(official.kind || "");
    const part = binding.showWeekday === true ? "weekday" : String(binding.part || "");
    if (kind === "week" && part === "weekday") return { index: weekdayIndex, kind };
    /* FX-2721：renderer/compile 只认 labels（旧值 words 兼容）。COROS 官方月份帧 00=DEC，
       日历月 11（12 月）→ 帧 00；与 DesignRenderPainters.corosMonthSpriteIndex 同一映射。 */
    if (kind === "month" && part === "month" && ["labels", "words"].includes(String(binding.monthFormat || ""))) {
      return { index: ((monthIndex + 1) % 12 + 12) % 12, kind };
    }
    return null;
  }
  const layers = scene.layers.map((layer) => {
    const component = components.get(layer.id) ?? null;
    let asset = layer.asset || assetIdOf(component);
    /* FX-2237l：状态图标（蓝牙 / 勿扰）的图在 `binding.frames.on/off` 里，
       没有 binding.imageId / style.iconAssetId；自绘画布按当前状态取那一帧。 */
    if (!asset && layer.type === "stateIcon") {
      const binding = component?.binding || {};
      const frames = binding.frames && typeof binding.frames === "object" ? binding.frames : {};
      const slot = Number(binding.state) === 1 && frames.off ? "off" : frames.on ? "on" : "off";
      asset = String(frames[slot]?.assetId || "");
    }
    let imageUri = null;
    let iconUri = null;
    if (withImages && asset && (layer.type === "image" || layer.type === "progress" || layer.type === "stateIcon")) {
      const entry = resolveAsset(project, asset);
      if (entry) imageUri = dataUriOf(entry.data);
    }
    /* 数据图标的「官方图标」是真实 PNG：style.iconAssetId → 包内素材。 */
    const iconAssetId = String(component?.style?.iconAssetId || "");
    if (withImages && iconAssetId) {
      const entry = resolveAsset(project, iconAssetId);
      if (entry) iconUri = dataUriOf(entry.data);
    }
    return {
      id: layer.id,
      type: layer.type,
      box: layer.box,
      visible: layer.visible !== false,
      order: layer.order,
      text: layer.text ?? "",
      color: layer.color ?? null,
      role: layer.role ?? null,
      effects: layer.effects ?? null,
      asset,
      imageUri,
      iconUri,
      style: component?.style ?? null,
      binding: component?.binding ?? null,
      rotation: Number(component?.rotation ?? 0) || 0,
      // design 里 opacity 是 0..1（DesignComponents.createComponent 的默认值），画布直接用它
      opacity: Number(component?.opacity ?? 1),
      locked: Boolean(component?.locked),
      /* 官方字模：同一字段（style.officialFont.id）命中时把整帧交给画布。 */
      glyphFrames:
        official && String(component?.style?.officialFont?.id || "") === official.id ? official.frames : null,
      glyphFrameIndex:
        official && String(component?.style?.officialFont?.id || "") === official.id
          ? officialFrameIndexFor(component)?.index ?? null
          : null,
    };
  });
  return { target, mode, master: scene.master ?? EDITOR_MASTER, layers, background, scene };
}

/** 画布坐标（已按 scale 映射到 target）→ 命中的 layer（最上层优先）。 */
export function hitTest(scene, x, y) {
  const hits = scene.layers
    .filter((layer) => layer.visible)
    .filter((layer) => {
      const box = layer.box;
      if (!box) return false;
      return boundsContainsPoint({ x0: box.x, y0: box.y, x1: box.x + box.w, y1: box.y + box.h }, x, y);
    });
  if (!hits.length) return null;
  /* 2026-12-14（站长）：「选完时间样式后选不中别的元素」。
     时间被拆成时/分/秒后盒子仍然很大，按 z 取最上层会把整片画布都判给时间层。
     这里改成**点中的元素里取面积最小的那个**（更具体的优先），同面积再按 z 从上到下。 */
  hits.sort((a, b) => {
    const area = (layer) => Math.max(1, Number(layer.box?.w) || 1) * Math.max(1, Number(layer.box?.h) || 1);
    const byArea = area(a) - area(b);
    return byArea !== 0 ? byArea : b.order - a.order;
  });
  return hits[0];
}

/** 选中框（含旋转后的包围盒只用于显示，编辑仍按未旋转盒子，和 Web 端一致）。 */
export function selectionBox(scene, id) {
  const layer = scene.layers.find((item) => item.id === id);
  if (!layer) return null;
  return { ...layer.box, rotation: layer.rotation, opacity: layer.opacity };
}

/** AOD 预览用的同一份 scene（亮屏 → 常亮只换 mode）。 */
export function buildAodScene(project, options = {}) {
  return buildScene(project, { ...options, mode: "aod" });
}

/** 画布显示的宽高比固定 1:1（COROS 全系圆形屏；C-LINK 同）。 */
export function sceneSize(scene, viewWidth) {
  return { width: viewWidth, height: viewWidth, scale: viewWidth / scene.target };
}
