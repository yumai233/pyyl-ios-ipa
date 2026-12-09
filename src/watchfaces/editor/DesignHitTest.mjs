/* ============================================================
   R04 · 命中测试（点画布上的 (x,y)，回答"选中的是谁"）
   ------------------------------------------------------------
   移植自 `CorosLink-0.1.68/src/watchfaces/watchfaceEditorGeometry.ts`：
     · `editorLayerAtPoint`（:79-98）—— 规则**逐条照抄**：
       过滤「可见 + 非背景 + 有包围盒」→ 点落在盒内（**含边界**）→ **面积最小者胜** → 都不中回落 `background`
     · `boxArea`（:100-103）
     · `rotatedCenterBounds`（:31-77）—— 带旋转/斜切的中心式包围盒（斜切上限 ±80° 也照抄）
     · `watchfaceEditorSelectionExists`（:19-29）—— 选中 id 消失时的回落判据

   ★与上游的一处**语义差异**（有意的，见 docs/R04-STATUS.md 偏差 ②）：
     上游同时有两套坐标（固件层用预览分辨率 px 算，自由元素在 800 空间再换算，`WatchfaceEditor.tsx:4558-4572`），
     我们只有 **800 母版**一套（铁律 3）。所以这里所有函数**只认母版坐标**；
     外壳拿到的事件坐标先过 `canvasPointToMaster(x, y, scale)`。
     两套空间不是"多一层保险"，是上游有模板、我们没有模板的产物 —— 照搬会造出第二套坐标真源。

   ★命中用**声明盒**（`box`），不用 R03 的 `paint`（墨迹包围盒）：文字留白、圆弧四角都会出现
     "看得见点不着"。R03 §2 交给 R04 的原话就是这个。
   ============================================================ */

/**
 * 带旋转 / 斜切的中心式包围盒（轴对齐，中心不变）。
 * 逐字移植 `watchfaceEditorGeometry.ts:31-77`：
 * 有斜切时先把四个角做斜切再旋转；无斜切走"宽高投影"快路径。
 * @param {number} x 中心 x  @param {number} y 中心 y
 * @param {number} width 未旋转的宽  @param {number} height 未旋转的高
 * @param {number} rotation 角度（顺时针为正，与 ctx.rotate 一致）
 * @param {number} [skewX]  @param {number} [skewY]
 * @returns {{x0:number,y0:number,x1:number,y1:number}}
 */
export function rotatedCenterBounds(x, y, width, height, rotation, skewX = 0, skewY = 0) {
  const radians = (Number(rotation) * Math.PI) / 180;
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  if (Math.abs(skewX) > 0.001 || Math.abs(skewY) > 0.001) {
    const clamp = (deg) => Math.max(-80, Math.min(80, deg));
    const tangentX = Math.tan((clamp(skewX) * Math.PI) / 180);
    const tangentY = Math.tan((clamp(skewY) * Math.PI) / 180);
    const points = [
      [-width / 2, -height / 2],
      [width / 2, -height / 2],
      [width / 2, height / 2],
      [-width / 2, height / 2],
    ].map(([localX, localY]) => {
      const skewedX = localX + localY * tangentX;
      const skewedY = localY + localX * tangentY;
      return {
        x: x + skewedX * cosine - skewedY * sine,
        y: y + skewedX * sine + skewedY * cosine,
      };
    });
    return {
      x0: Math.min(...points.map((point) => point.x)),
      y0: Math.min(...points.map((point) => point.y)),
      x1: Math.max(...points.map((point) => point.x)),
      y1: Math.max(...points.map((point) => point.y)),
    };
  }
  const rotatedWidth = Math.abs(width * cosine) + Math.abs(height * sine);
  const rotatedHeight = Math.abs(width * sine) + Math.abs(height * cosine);
  return {
    x0: x - rotatedWidth / 2,
    y0: y - rotatedHeight / 2,
    x1: x + rotatedWidth / 2,
    y1: y + rotatedHeight / 2,
  };
}

/** 是否是一个可用的包围盒（四个有限数且不翻转）。**空盒不算碰**（见 `boundsContainsPoint`）。 */
export function isBounds(value) {
  return Boolean(value) && ["x0", "y0", "x1", "y1"].every((key) => Number.isFinite(value[key]));
}

/** `box{x,y,w,h}` → `bounds{x0,y0,x1,y1}`（母版坐标）。box 不合法返回 null。 */
export function boundsFromBox(box) {
  if (!box || typeof box !== "object") return null;
  const { x, y, w, h } = box;
  if (![x, y, w, h].every((value) => Number.isFinite(value))) return null;
  return { x0: x, y0: y, x1: x + w, y1: y + h };
}

/** `bounds` → `box{x,y,w,h}`（dump / 检查器显示用；与 `boundsFromBox` 是同一组换算的两个方向）。 */
export function boxFromBounds(bounds) {
  if (!isBounds(bounds)) return null;
  return { x: bounds.x0, y: bounds.y0, w: bounds.x1 - bounds.x0, h: bounds.y1 - bounds.y0 };
}

/** 面积。翻转的盒按 0 算（不该出现；出现了也绝不能因为负数面积拿到"最小"而抢占命中）。 */
export function boundsArea(bounds) {
  if (!isBounds(bounds)) return 0;
  return Math.max(0, bounds.x1 - bounds.x0) * Math.max(0, bounds.y1 - bounds.y0);
}

/** 上游 `boxArea`（:100-103）：吃**图层**，用它的 bounds。 */
export function boxArea(layer) {
  return boundsArea(layer?.bounds);
}

/** 点是否在盒内，**含边界**（上游 :90-93 用 >= / <=）。精确到边界的 0 面积盒也算碰。 */
export function boundsContainsPoint(bounds, x, y) {
  if (!isBounds(bounds) || !Number.isFinite(x) || !Number.isFinite(y)) return false;
  return x >= bounds.x0 && x <= bounds.x1 && y >= bounds.y0 && y <= bounds.y1;
}

/**
 * 命中测试（上游 `editorLayerAtPoint` 的同名移植）。
 * `layers` 必须是**面板序**（前 → 后，`deriveEditorLayers` 的返回值），
 * 因为面积打平时靠数组顺序定胜负（JS 的 sort 自 2019 起保证稳定）。
 * @param {Array} layers
 * @param {number} x 母版坐标  @param {number} y 母版坐标
 * @returns {object|null} 命中的图层；有背景层时**永不返回 null**
 */
export function editorLayerAtPoint(layers, x, y) {
  const list = Array.isArray(layers) ? layers : [];
  const hits = list.filter(
    (layer) =>
      layer?.kind !== "background" &&
      layer.visible !== false &&
      layer.bounds !== null &&
      layer.bounds !== undefined &&
      boundsContainsPoint(layer.bounds, x, y),
  );
  if (hits.length === 0) return list.find((layer) => layer?.kind === "background") ?? null;
  // 面积最小者胜；面积相同时保持数组顺序（面板序 = 前的先），这不是"再排一遍序"，是稳定排序的定义。
  return hits.sort((left, right) => boxArea(left) - boxArea(right))[0];
}

/**
 * 选中 id 是否还活着（上游 `watchfaceEditorSelectionExists`）。
 * ★我们**没有** `bgel:` 前缀（偏差 ①）：上游要它是因为固件组 id（`hours`）与自由元素 id 会长在一个命名空间里；
 *   我们的 id 一律 `c_<type>_<n>`（R02 `createComponent`）且校验器查重（FORMAT §4.8），
 *   再加一层前缀 = 同一个组件两个 id 形状 —— 那正是本仓反复出事的"两份名单"。
 */
export function watchfaceSelectionExists(selectedId, layers) {
  if (typeof selectedId !== "string" || selectedId === "") return false;
  return (Array.isArray(layers) ? layers : []).some((layer) => layer?.id === selectedId);
}

/**
 * 画布像素 → 母版坐标。`scale` 是 R03 `masterScale()` 给的那个（canvas.width / 800）。
 * 拿不到合法 scale 时按 1（宁可算错，也不返回 NaN 把整条命中链变成"永远不中"）。
 */
export function canvasPointToMaster(x, y, scale) {
  const factor = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return { x: Number(x) / factor, y: Number(y) / factor };
}
