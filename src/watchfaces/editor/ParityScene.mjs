/* ============================================================
   ParityScene — G34C：预览 / 编译共用的**有序场景**（纯函数，不碰 DOM）
   ------------------------------------------------------------
   契约：docs/LINK-PARITY-CONTRACT.md（L1 结构 / L3 动态）
   分叉：docs/LINK-PARITY-GAPS.md（GAP-01/02 叠放、GAP-17 取整）
   调用方：编辑器预览与编译链都从这里取同一份 layers，避免各算一套。

   输入：
     design  设计态（**编辑器母版坐标**，默认 466 / EditorMaster.EDITOR_MASTER）
     options.target   目标分辨率：number | "390x390" | {resolution|screen|previewSize}
     options.mode     "bright" | "aod"
     options.sample   { at?, values?, scenarioId? }（可省；**省略时用 epoch**，不读系统时间）
     options.remix    { origin?, replacedParts? }（可省；缺省读 design.origin / design.replacedParts）

   输出（**只返回数据，不返回函数/DOM**）：
     { target, mode, origin, master, layers: [ { id, type, box, visible, order, asset, text, color, effects, role } ] }

   三条硬规则：
     1. **只做一次缩放**：`box × (target/master)`，`Math.round` 只在最后一步；
        不经过 authoring 800（GAP-17 的累计误差就从这里来）。
     2. **顺序只认一处**：mode 覆盖 → 三类层投影 → 主题解析 → 按 z（同 z 用数组下标）排序，
        与 `DesignRender.orderComponentsForPaint` 同一条规则（直接复用，不抄第二份）。
     3. **不假装**：非法 box 的层不进入 scene（预览/编译同样画不出来）；
        没有颜色语义的层 `color = ""`，不编造默认色。

   复用（不另写实现）：
     applyModeOverrides（DesignModes）· withProjectedLayers（DesignLayerModel）·
     componentHiddenByGroup（EditorGroups）· normalizeReplacedParts / normalizeOrigin /
     designOriginOf（RemixModel）· applyThemeToDesign / resolveComponentColor /
     roleOfComponent / themeColorHex（DesignTheme）· normalizeEffects（DesignRenderEffects）·
     innerShadowStack（DesignRenderInnerShadow）· resolveComponentValue / sampleContextOf
     （DesignSample）· aodExplicitColorIds（AodTone）· orderComponentsForPaint（DesignRender）。

   `role` = 颜色角色（DesignTheme.roleOfComponent：Clock / Date / Hands / Number / Live data / Piece），
   不是渲染模式；渲染模式可从 `type` + DesignComponents 注册表推导，避免第二份枚举。
   ============================================================ */
import { EDITOR_MASTER, toAuthoringCoords } from "./EditorMaster.mjs";
import { applyModeOverrides } from "./DesignModes.mjs";
import { withProjectedLayers } from "./DesignLayerModel.mjs";
import { applyThemeToDesign, resolveComponentColor, roleOfComponent, themeColorHex } from "./DesignTheme.mjs";
import { componentHiddenByGroup } from "./EditorGroups.mjs";
import { designOriginOf, normalizeOrigin, normalizeReplacedParts } from "./RemixModel.mjs";
import { normalizeEffects } from "./DesignRenderEffects.mjs";
import { innerShadowStack } from "./DesignRenderInnerShadow.mjs";
import { resolveComponentValue, sampleContextOf } from "./DesignSample.mjs";
import { aodExplicitColorIds } from "./AodTone.mjs";
import { orderComponentsForPaint } from "./DesignRender.mjs";

const TARGET_ERROR = "PARITY_SCENE_TARGET_INVALID";
const SAMPLE_ERROR = "PARITY_SCENE_SAMPLE_INVALID";

const finite = (value) => Number.isFinite(Number(value));

function fail(code, message) {
  const error = new Error(`${code}: ${message}`);
  error.code = code;
  return error;
}

/** number | "390x390" | {resolution|screen|previewSize|code} → 正整数像素。 */
export function targetScreenOf(target) {
  const parse = (value) => Number(String(value).split(/[^0-9.]/)[0]);
  let screen = NaN;
  if (typeof target === "number") screen = target;
  else if (typeof target === "string") screen = parse(target);
  else if (target && typeof target === "object") {
    const raw = target.resolution ?? target.screen ?? target.previewSize ?? target.code;
    screen = raw == null ? NaN : parse(raw);
  }
  if (!finite(screen) || screen <= 0) throw fail(TARGET_ERROR, `目标分辨率无法识别：${JSON.stringify(target)}`);
  const rounded = Math.round(screen);
  if (!Number.isFinite(rounded) || rounded <= 0) throw fail(TARGET_ERROR, `目标分辨率必须是正数：${screen}`);
  return rounded;
}

/** 场景是纯函数：不读系统时间；没有 sample 就用 epoch（调用方必须显式传 at）。 */
function sampleContextOfInput(sample) {
  if (sample == null) return sampleContextOf({ at: new Date(0) });
  const raw = sample.at;
  const at = raw instanceof Date ? new Date(raw.getTime())
    : raw == null ? new Date(0)
      : new Date(raw);
  if (Number.isNaN(at.getTime())) throw fail(SAMPLE_ERROR, `样例时间不是合法日期：${JSON.stringify(raw)}`);
  return sampleContextOf({ at, values: sample.values, scenarioId: sample.scenarioId });
}

function targetBox(box, scale) {
  if (!box || !["x", "y", "w", "h"].every((axis) => finite(box[axis]))) return null;
  return {
    x: Math.round(Number(box.x) * scale),
    y: Math.round(Number(box.y) * scale),
    w: Math.round(Number(box.w) * scale),
    h: Math.round(Number(box.h) * scale),
  };
}

function assetOf(component) {
  const binding = component?.binding || {};
  const style = component?.style || {};
  /* 一条层只报**主素材引用**：图片 > 图标素材 > 字库（字体也是随包资产）。 */
  return String(binding.imageId || style.iconAssetId || style.fontId || "");
}

export function buildParityScene(design, options = {}) {
  if (!design || typeof design !== "object") throw fail("PARITY_SCENE_DESIGN_INVALID", "design 必须是对象");
  const target = targetScreenOf(options.target);
  const mode = String(options.mode || "bright") === "aod" ? "aod" : "bright";
  const master = options.master && finite(options.master.width) && options.master.width > 0
    ? { width: Number(options.master.width), height: Number(options.master.height || options.master.width) }
    : EDITOR_MASTER;
  const scale = target / master.width;
  const sample = sampleContextOfInput(options.sample);

  /* remix 信息：显式参数优先；缺省读设计稿自己的字段。 */
  const remix = options.remix && typeof options.remix === "object" && !Array.isArray(options.remix) ? options.remix : {};
  const replacements = normalizeReplacedParts(
    Array.isArray(options.remix) ? options.remix : (remix.replacedParts ?? design.replacedParts),
  );
  const replacedIds = new Set(replacements.map((item) => item.originalId));
  const origin = normalizeOrigin(remix.origin) || designOriginOf(design);

  /* AOD 显式颜色：编译端不压暗这一批；scene 必须报同一个最终色。 */
  const explicitAodIds = mode === "aod" ? aodExplicitColorIds(design) : new Set();
  const explicitAodColor = new Map();
  if (explicitAodIds.size) {
    const list = Array.isArray(design?.modeOverrides?.aod?.components) ? design.modeOverrides.aod.components : [];
    for (const item of list) {
      if (!item || !explicitAodIds.has(String(item.id || ""))) continue;
      const color = themeColorHex(item.style?.color);
      if (color) explicitAodColor.set(String(item.id), color);
    }
  }

  const baseDesign = mode === "aod" ? applyModeOverrides(design, "aod") : design;
  const projected = withProjectedLayers(baseDesign);
  const themed = applyThemeToDesign(projected);
  const ordered = orderComponentsForPaint(themed.components);

  const layers = [];
  for (const { component } of ordered) {
    const id = String(component?.id || "");
    const box = targetBox(component?.box, scale);
    if (!id || !box) continue;   /* 预览与编译都画不出非法 box：scene 也不假装 */
    const style = component?.style || {};
    const visible = component?.visible !== false
      && !componentHiddenByGroup(themed, id)
      && !replacedIds.has(id);
    const value = resolveComponentValue(component, sample);
    const explicitColor = explicitAodColor.get(id) || "";
    layers.push({
      id,
      type: String(component?.type || ""),
      box,
      visible,
      order: layers.length,
      asset: assetOf(component),
      text: value?.text == null ? "" : String(value.text),
      color: explicitColor || String(resolveComponentColor(themed, component) || ""),
      effects: { ...normalizeEffects(style), innerShadows: innerShadowStack(style) },
      role: String(roleOfComponent(component) || ""),
    });
  }

  return { target, mode, origin, master, layers };
}

/**
 * FX-2784：供预览日期层用的「编译同源目标屏整数盒」（组件 id → 设备 px 盒）。
 * 800 母版源稿（importMeta.sourceConfig.screen===800）与编译 buildCorosConfig 一样走
 * toAuthoringCoords(exact) + master 800 的 authoringNative 场景；其余沿用 466 场景。
 */
export function targetDeviceBoxesOf(design, { target, mode = "bright", sample, nativeMaster = false } = {}) {
  const s = Number(target) || 0;
  if (!(s > 0) || !design || !Array.isArray(design.components)) return null;
  const sceneDesign = nativeMaster ? toAuthoringCoords(design, { exact: true }) : design;
  const scene = buildParityScene(sceneDesign, {
    target: s,
    mode,
    ...(sample ? { sample } : {}),
    ...(nativeMaster ? { master: { width: 800, height: 800 } } : {}),
  });
  const out = {};
  for (const layer of scene.layers || []) {
    if (!layer || layer.visible === false || !layer.box) continue;
    out[String(layer.id)] = { ...layer.box };
  }
  return Object.keys(out).length ? out : null;
}
