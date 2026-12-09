/* ============================================================
   EntryMatrix —— FX-1298：**可见入口 × 是否可用 × 理由**（唯一一份）
   ------------------------------------------------------------
   站长批次 8 的原话：
     「三类层（精灵 / 背景元素 / 原生数据）目前只能从导入设计来，界面上却能选中 —— 这是逻辑不通。
       二选一：A 补新建入口 / B 本版本先不开放，图层里标『来自导入的设计』并隐藏不可用的编辑项。
       图表页同理：BLOCKED 的页面必须灰掉并写缺什么，不许可点。」

   本版本选 **B**，理由写在这里（代码与文档共用，不在别处再抄一遍）：
     · 内核其实已经有 `add_sprite` / `add_element` / `add_native_field`（DesignKernelSchema: implemented），
       但编辑器**没有把编辑写回层**：三类层是**投影**出来的组件（DesignLayerModel），
       面板上的改 box/字号走的是 `update_component`，写不到 `design.sprites[]` —— 做 A 会得到
       「能加、加完改不动」的假入口，比现在的「不能加」更坏。
     · 做 A 需要三件事一起做：写回路由（三类层各自的 update_* 命令）+ 精灵选图（imageId 落到层上）
       + 原生数据的指标绑定；这是下一轮的量，不该用半个入口占位。

   所以本版本：
     · 添加面板不提供这三类层的「新建」（灰掉 + 一句缺什么）；
     · 图层里给它们打「导入」标记；选中它们时给**只读卡**（只保留真的能用的三个动作：
       显示/隐藏、锁定/解锁、删除 —— 它们走各自层的 update_x / remove_x，不是 update_component）；
     · 图表页（`chart_page`）在没有 `nativeData.chart.readouts` 页规则前是 BLOCKED：
       添加面板与指标下拉里都灰掉并写明缺什么；已经导入进设计的仍然可见（用户得能删掉它）。
   ============================================================ */

export const ENTRY_STATUS = Object.freeze({
  READY: "ready",          // 现在就能用
  IMPORTED_ONLY: "imported-only", // 只能来自导入的设计（本版本不开放新建）
  BLOCKED: "blocked",      // 被上游事实挡住（缺键/缺素材/缺真机）
});

/**
 * 三类层的只读说明 + 每类真正可用的命令名（写回层而不是投影组件）。
 * `op` 前缀是内核命令，改这里之前先看 DesignKernelSchema 的 kind=layers 那一组。
 */
export const LAYER_CLASS_INFO = Object.freeze({
  sprite: {
    label: "精灵",
    base: "sprite",
    update: "update_sprite",
    remove: "remove_sprite",
    why: "精灵是美术件（图片 + 位置），本版本只随导入的设计进来；编辑器还不能把改动写回这一层。",
  },
  backgroundElement: {
    label: "背景元素",
    base: "element",
    update: "update_element",
    remove: "remove_element",
    why: "背景元素（矩形/椭圆/线/文字）本版本只随导入的设计进来；编辑器还不能把改动写回这一层。",
  },
  nativeData: {
    label: "原生数据",
    base: "field",
    update: "update_native_field",
    remove: "remove_native_field",
    why: "原生数据层是按字段直出的读数；本版本可改指标 / 名称 / 样例与显隐，页规则与 state 变体仍缺固件键。",
  },
});

/** 入口矩阵（文档与界面共用）：available=false 的条目**必须**有 reason。 */
export const ENTRY_MATRIX = Object.freeze([
  /* ---- 本版本真的能用（代表项，不是全集；全集就是添加面板里那些亮着的） ---- */
  { id: "add.time", label: "时间", status: ENTRY_STATUS.READY, reason: "" },
  { id: "add.date", label: "日期", status: ENTRY_STATUS.READY, reason: "" },
  { id: "add.steps", label: "步数 / 心率 / 卡路里", status: ENTRY_STATUS.READY, reason: "" },
  { id: "add.text", label: "文字 / 形状 / 图片 / 进度", status: ENTRY_STATUS.READY, reason: "" },
  { id: "add.analog", label: "指针时钟", status: ENTRY_STATUS.READY, reason: "" },
  /* ---- 只能来自导入（选 B） ---- */
  {
    id: "add.sprite", label: "精灵（美术件）", status: ENTRY_STATUS.IMPORTED_ONLY,
    reason: "本版本不开放新建：编辑器还不能把改动写回精灵层（只有导入的设计里才会出现）。",
  },
  {
    id: "add.backgroundElement", label: "背景元素（矩形 / 椭圆 / 线 / 文字）", status: ENTRY_STATUS.IMPORTED_ONLY,
    reason: "本版本不开放新建：编辑器还不能把改动写回背景元素层（只有导入的设计里才会出现）。",
  },
  {
    id: "add.nativeData", label: "原生数据（指标行）", status: ENTRY_STATUS.IMPORTED_ONLY,
    reason: "本版本不开放新建：编辑器还不能把改动写回原生数据层（只有导入的设计里才会出现）。",
  },
  /* ---- 被上游事实挡住 ---- */
  {
    id: "metric.chart_page", label: "图表页（每日数据 A）", status: ENTRY_STATUS.BLOCKED,
    reason: "缺上游页规则：443 个官方包里 0 处 nativeData.chart.readouts，无法确证读数与图线怎么换页。",
  },
]);

/** 图层/面板用：这一层是三类层吗？返回对应的只读信息（普通组件返回 null）。 */
export function layerInfoOf(component) {
  const key = String(component?.layerClass || "");
  return LAYER_CLASS_INFO[key] ? { key, ...LAYER_CLASS_INFO[key] } : null;
}

/** 入口矩阵里某个 id 的条目（界面按 id 取，避免文案两处写）。 */
export function entryOf(id) {
  return ENTRY_MATRIX.find((item) => item.id === id) || null;
}

/** 机器检查用：不可用的条目必须写清理由；可用条目不许带理由（免得文案自相矛盾）。 */
export function entryMatrixProblems() {
  const problems = [];
  for (const item of ENTRY_MATRIX) {
    if (!item.id || !item.label) problems.push(`条目缺 id/label：${JSON.stringify(item)}`);
    if (item.status === ENTRY_STATUS.READY && item.reason) problems.push(`${item.id} 可用却写了理由`);
    if (item.status !== ENTRY_STATUS.READY && !String(item.reason || "").trim()) problems.push(`${item.id} 不可用但没写理由`);
  }
  return problems;
}
