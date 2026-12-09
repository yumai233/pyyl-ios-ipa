/* ============================================================
   R05 · 命令内核的 schema：上限 / 危险键 / **唯一一份命令表**
   ------------------------------------------------------------
   上游出处（CorosLink-0.1.68）：
     · `watchfaceAutomationSchema.ts:29-35` —— `WATCHFACE_AUTOMATION_LIMITS` 五个上限，逐字照抄
     · `watchfaceAutomationSchema.ts:281` —— `DANGEROUS_KEYS = new Set(["__proto__","prototype","constructor"])`
     · `watchfaceAutomationCommands.ts:308-464` —— `applySemantic` 的操作清单
     · `watchfaceAutomationLayoutCommands.ts:30-34` —— 四个布局命令的字段表

   ★为什么这张表是本轮的中心：R07/R08 的 UI **只许发出这里的 implemented 命令**
     （工单 §6：「清单里没有的能力，UI 里就不要出现按钮」）。
     所以"哪些命令存在 / 实现到什么程度"必须是一张**机器可读**的表：
     分派（`DesignKernelCommands.mjs`）读它、覆盖率清单读它、判据读它 —— 三处各写一份就是下一轮漂移。

   ★命名偏差（见 docs/R05-STATUS.md 偏差 ①；FX-1273 起已收敛）：
     上游把美术件拆成 `designSprites` / `backgroundElements` / `nativeData` 三类层。
     FX-1273 起我们的 design.json 也有这三个**可选**数组，命令表直接用上游名字
     （`add_sprite` / `add_element` / `add_native_field` …，kind 统一为 `layers`）；
     投影成 `components` 的规则在 `DesignLayerModel.mjs`，旧稿没有这三个数组时行为不变。
   ============================================================ */

/** 工单 §2.3 的第一个护栏。**逐字**移植上游 `WATCHFACE_AUTOMATION_LIMITS`，一个数都不改。 */
export const KERNEL_LIMITS = {
  maximumCommands: 200,
  maximumDepth: 64,
  maximumNodes: 50_000,
  maximumStringLength: 16 * 1024 * 1024,
  maximumCollectionLength: 10_000,
};

/** 工单 §2.3 的第二个护栏。与 R01 校验器的 `POLLUTED_KEYS` 是**同一组词**（那边查文档，这边查命令）。 */
export const KERNEL_DANGEROUS_KEYS = new Set(["__proto__", "prototype", "constructor"]);

/**
 * 指针命令允许的根（RFC 6901 的第一段）。
 * 上游是 `/design` + `/projectName`；我们的文档是 `{manifest, design}`，
 * 所以"改名"落在 `/manifest/name` —— 语义一一对应，路径随我们的 IR 走。
 */
export const KERNEL_DOCUMENT_ROOTS = ["design", "manifest"];

/** RFC 6901 的段长度上限（上游 `decodePointer` 同值）。 */
export const KERNEL_POINTER_MAX_LENGTH = 2048;

/** `place_layers` 的 9 种锚点 → 包围盒内的归一化落点（上游 layout :103-107 逐字）。 */
export const KERNEL_PLACEMENT_ANCHORS = {
  "top-left": [0, 0], top: [0.5, 0], "top-right": [1, 0],
  left: [0, 0.5], center: [0.5, 0.5], right: [1, 0.5],
  "bottom-left": [0, 1], bottom: [0.5, 1], "bottom-right": [1, 1],
};

/** `align_layers` 的 6 种对齐（上游 `watchfaceEditorLayout.ts:56-79`）。 */
export const KERNEL_ALIGNMENTS = ["left", "center-x", "right", "top", "center-y", "bottom"];

/** `distribute_layers` 的两个方向。 */
export const KERNEL_DISTRIBUTIONS = ["horizontal", "vertical"];

/** `reorder_layer` 的两个落点（相对参照层的哪一侧）。 */
export const KERNEL_REORDER_PLACEMENTS = ["before", "after"];

/* FX-1336：自动化命令协议的对外目录（唯一一份；界面与测试都读这里）。
   九个域对应 CorosLink 的 9 个 automation 模块，但只暴露我们内核真的实现的 ops，
   不伪造上游没有落地的能力。 */
export const AUTOMATION_DOMAINS = [
  { id: "schema", title: "协议与上限", summary: "describe()：可用域、允许的 ops 与硬上限" },
  { id: "commands", title: "批量命令", summary: "run(commands)：白名单内核命令，一条撤销" },
  { id: "placement", title: "位置与尺寸", summary: "set / align / distribute：盒子与对齐" },
  { id: "pixels", title: "像素读取", summary: "sample / palette：读画布像素，不写设计" },
  { id: "visibility", title: "显示与锁定", summary: "set(id,{visible,locked})" },
  { id: "layout", title: "布局", summary: "grid / stack：把选中层排成网格或竖排" },
  { id: "imageTools", title: "图片工具", summary: "importDataUrl：导入本机图片并加为图片层" },
  { id: "assetContracts", title: "素材契约", summary: "list / limits：本机素材 id 与大小上限" },
  { id: "nativeData", title: "原生数据层", summary: "list / update：原生数据层的指标与补丁" },
];

export const AUTOMATION_LIMITS = {
  maxCommands: 100,
  maxTextLength: 200,
  maxImageBytes: 3 * 1024 * 1024,
  maxComponents: KERNEL_LIMITS.maximumCollectionLength,
  coordinate: [0, 800],
  safeOpsOnly: true,
};

/**
 * 命令状态三档：
 *   · `implemented` —— 真的改得动文档，R07/R08 可以出按钮
 *   · `stub`        —— 接口与字段表已定，**调用会明确失败**（R07/R08 不许出按钮）
 *   · `unsupported` —— 我们的 IR 里根本没有对应存储（或已有替身命令），**永远不做**
 * `stub` 与 `unsupported` 都必须带 `reason`，否则下一个人会以为是漏做。
 */
export const KERNEL_OP_STATUS = {
  IMPLEMENTED: "implemented",
  STUB: "stub",
  UNSUPPORTED: "unsupported",
};

/**
 * 命令表（**唯一一份**：分派 / 覆盖率清单 / 判据都读它）。
 * `keys` = 该命令允许出现的字段（含 `op`），多一个字段就 `command.unknown_field` —— 上游 `assertExactKeys`。
 */
export const KERNEL_OPS = [
  /* ---- 1. 通用 JSON-Pointer（上游 applyPointer :466-491） ---- */
  { op: "set", kind: "pointer", status: "implemented", keys: ["op", "path", "value"],
    summary: "把 value 写到 path（父级必须已存在；数组只能改已存在的下标）" },
  { op: "unset", kind: "pointer", status: "implemented", keys: ["op", "path"],
    summary: "删掉 path 上的键；数组用 splice（后继元素前移，不留空洞）" },
  { op: "merge", kind: "pointer", status: "implemented", keys: ["op", "path", "value"],
    summary: "把 value 的每个键浅合并进 path 指向的对象（只合并一层，与上游一致）" },
  { op: "array_insert", kind: "pointer", status: "implemented", keys: ["op", "path", "index", "value"],
    summary: "在数组 path 的 index 处插入 value（index 省略 = 追加到末尾）" },
  { op: "array_remove", kind: "pointer", status: "implemented", keys: ["op", "path", "index"],
    summary: "删掉数组 path 的 index 项" },
  { op: "array_move", kind: "pointer", status: "implemented", keys: ["op", "path", "from", "to"],
    summary: "把数组 path 的 from 项移到 to（先摘后插）" },
  { op: "replace_design", kind: "pointer", status: "implemented", keys: ["op", "design"],
    summary: "整块替换 design（整批仍按同一套前后校验，不会绕过护栏）" },

  /* ---- 2. 组件增删改查（上游 add_sprite / add_element 等的**单一替身**） ---- */
  { op: "add_component", kind: "component", status: "implemented", keys: ["op", "component"],
    summary: "追加一个组件（缺 z 时排到最上；id 必须由调用方铸好且不与现有重复）",
    replaces: ["add_sprite", "add_element", "add_native_field"] },
  { op: "update_component", kind: "component", status: "implemented", keys: ["op", "id", "patch"],
    summary: "浅合并 patch 进该组件（id / type 不可改；嵌套字段请用指针命令）" },
  { op: "remove_component", kind: "component", status: "implemented", keys: ["op", "id", "removedAt"],
    summary: "删掉组件，并清掉 modeOverrides 里指向它的覆盖项" },
  { op: "duplicate_component", kind: "component", status: "implemented", keys: ["op", "id", "newId", "offset"],
    summary: "复制组件到 newId（默认偏移 16px，排到最上）" },
  { op: "reorder_layer", kind: "component", status: "implemented", keys: ["op", "id", "targetId", "placement"],
    summary: "把 id 移到 targetId 的上/下方（before = 更靠前），重排后按绘制序重编 z" },

  /* ---- 3. 布局（上游 watchfaceAutomationLayoutCommands.ts 四个） ---- */
  { op: "move_layer", kind: "layout", status: "implemented", keys: ["op", "id", "dx", "dy"],
    summary: "按母版像素平移一层（dx/dy 可负）" },
  { op: "place_layers", kind: "layout", status: "implemented", keys: ["op", "layerIds", "x", "y", "anchor"],
    summary: "把一组层的联合包围盒按锚点落到 (x,y)；x/y 可只给一个" },
  { op: "align_layers", kind: "layout", status: "implemented", keys: ["op", "layerIds", "alignment", "reference"],
    summary: "6 种对齐 × 参考（canvas / selection / {layerId}）" },
  { op: "distribute_layers", kind: "layout", status: "implemented", keys: ["op", "layerIds", "direction", "gap"],
    summary: "等距分布（≥3 层）或用固定 gap 顺序铺开（≥2 层）" },

  /* ---- 4. 结构 ---- */
  { op: "set_locked", kind: "structure", status: "implemented", keys: ["op", "id", "locked"],
    summary: "改组件的锁定标记（锁定层不能被其它命令改动）" },
  { op: "set_visibility", kind: "structure", status: "implemented", keys: ["op", "id", "visible"],
    summary: "显示/隐藏组件（隐藏的图层仍在清单里，R04 不删层）" },
  { op: "group", kind: "structure", status: "implemented", keys: ["op", "id", "name", "layerIds"],
    summary: "把 ≥2 个图层持久化为一组（design.editorGroups；只影响编辑器，不改变渲染 / 发布）" },
  { op: "ungroup", kind: "structure", status: "implemented", keys: ["op", "id"],
    summary: "删除组（只删组，不动组件；组内组件仍保留）" },
  { op: "update_group", kind: "structure", status: "implemented", keys: ["op", "id", "patch"],
    summary: "改组名 / 组锁定 / 组隐藏（FX-1347）" },
  /* CLINK-G15：Remix 替换语义（只记录 + 隐藏原部件，不做 UI）。 */
  { op: "add_part_with_replacement", kind: "structure", status: "implemented", keys: ["op", "part", "originalId"],
    summary: "仅 Remix 稿：加一个新部件并隐藏 originalId，同时在 design.replacedParts 记 { originalId, newId }" },
  { op: "restore_replaced_part", kind: "structure", status: "implemented", keys: ["op", "originalId"],
    summary: "仅 Remix 稿：移除替换件、恢复原部件，并删掉对应的 replacedParts 记录（toggle 回去）" },

  /* ---- 5. 样式 / 模式 ---- */
  { op: "set_style", kind: "style", status: "implemented", keys: ["op", "id", "patch"],
    summary: "浅合并 patch 进 component.style（颜色 / 字号 / 字重 / 对齐…）" },
  { op: "set_mode_overrides", kind: "style", status: "implemented", keys: ["op", "mode", "overrides", "copyFrom"],
    summary: "写 design.modeOverrides.aod（overrides=null 删除）；copyFrom:\"current\" 以当前组件快照为底" },
  /* CLINK-G13：设计时主题（与固件 14 行主题色无关）。 */
  { op: "apply_theme", kind: "theme", status: "implemented", keys: ["op", "rows", "groupColors", "roleColors"],
    summary: "整体替换 design.theme = { rows, groupColors, roleColors }（一次撤销）" },
  { op: "set_group_color", kind: "theme", status: "implemented", keys: ["op", "groupId", "color"],
    summary: "设置 / 清除一个组的颜色（写在 design.theme.groupColors）" },
  { op: "set_role_color", kind: "theme", status: "implemented", keys: ["op", "role", "color"],
    summary: "设置 / 清除一个颜色角色的颜色（写在 design.theme.roleColors）" },

  /* ---- 6. 三类层（FX-1273：design.sprites / backgroundElements / nativeData） ---- */
  { op: "add_sprite", kind: "layers", status: "implemented", keys: ["op", "sprite"],
    summary: "追加一个美术精灵（design.sprites[]；数组顺序 = 从下到上的绘制序）" },
  { op: "update_sprite", kind: "layers", status: "implemented", keys: ["op", "id", "patch"],
    summary: "浅合并精灵字段（id 不可改；imageId / box / style / rotation / opacity / visible / locked）" },
  { op: "remove_sprite", kind: "layers", status: "implemented", keys: ["op", "id"],
    summary: "删掉精灵（同时清掉组引用与 AOD 覆盖）" },
  { op: "duplicate_sprite", kind: "layers", status: "implemented", keys: ["op", "id", "newId", "offset"],
    summary: "复制精灵到 newId（默认偏移 16px，落在数组最上）" },
  { op: "add_element", kind: "layers", status: "implemented", keys: ["op", "element"],
    summary: "追加一个背景元素（design.backgroundElements[]；rect/ellipse/line/text）" },
  { op: "update_element", kind: "layers", status: "implemented", keys: ["op", "id", "patch"],
    summary: "浅合并背景元素字段（kind / binding / box / style / rotation / opacity / visible / locked）" },
  { op: "remove_element", kind: "layers", status: "implemented", keys: ["op", "id"],
    summary: "删掉背景元素" },
  { op: "duplicate_element", kind: "layers", status: "implemented", keys: ["op", "id", "newId", "offset"],
    summary: "复制背景元素到 newId" },
  { op: "add_native_field", kind: "layers", status: "implemented", keys: ["op", "id", "x", "y", "box", "metric", "style"],
    summary: "追加一个原生数据层（design.nativeData[]；投影为 number 组件，metric 决定画哪个指标）" },
  { op: "update_native_field", kind: "layers", status: "implemented", keys: ["op", "id", "patch"],
    summary: "浅合并原生数据层字段（metric / binding / box / style / visible / locked）" },
  { op: "remove_native_field", kind: "layers", status: "implemented", keys: ["op", "id"],
    summary: "删掉原生数据层" },
  { op: "duplicate_native_field", kind: "layers", status: "implemented", keys: ["op", "id", "newId", "offset"],
    summary: "复制原生数据层到 newId" },
  { op: "import_raster_font", kind: "unsupported", status: "stub", keys: ["op", "folder", "target", "mode", "tint"],
    reason: "字库字节属于资源写入（R10 导出 / R12 落盘），内核这轮不碰字节；接口先占位" },
  { op: "add_guide", kind: "unsupported", status: "unsupported", keys: ["op", "guide"],
    reason: "参考线已进 `design.editorGuides`（FX-1271），但界面走指针 `set`；语义命令这轮不新增" },
  { op: "update_guide", kind: "unsupported", status: "unsupported", keys: ["op", "id", "patch"],
    reason: "同上" },
  { op: "remove_guide", kind: "unsupported", status: "unsupported", keys: ["op", "id"],
    reason: "同上" },
];

/** op → 表项（分派唯一入口；表里没有 = `command.op`）。 */
export const KERNEL_OP_BY_NAME = new Map(KERNEL_OPS.map((entry) => [entry.op, entry]));

/**
 * FX-1277：op 的**短中文名**（4–6 字），只用于「编辑历史」面板的可读操作名。
 * 与 KERNEL_OPS 同文件=同一个真源；表里没有的 op 由 `kernelOpTitle()` 退化，
 * 绝不在这里另造第二份命令清单。
 */
export const KERNEL_OP_TITLES = {
  set: "修改字段",
  unset: "删除字段",
  merge: "合并字段",
  array_insert: "插入一项",
  array_remove: "删除一项",
  array_move: "调整顺序",
  replace_design: "替换设计",
  add_component: "添加图层",
  update_component: "修改图层",
  remove_component: "删除图层",
  duplicate_component: "复制图层",
  reorder_layer: "调整层序",
  move_layer: "移动图层",
  place_layers: "摆放图层",
  align_layers: "对齐图层",
  distribute_layers: "分布图层",
  set_locked: "锁定 / 解锁",
  set_visibility: "显示 / 隐藏",
  group: "编组",
  ungroup: "解组",
  add_part_with_replacement: "加部件并替换原部件",
  restore_replaced_part: "显示原部件（撤销替换）",
  set_style: "修改样式",
  set_mode_overrides: "修改息屏覆盖",
  apply_theme: "套用主题",
  set_group_color: "改组颜色",
  set_role_color: "改角色颜色",
  add_sprite: "添加精灵",
  update_sprite: "修改精灵",
  remove_sprite: "删除精灵",
  duplicate_sprite: "复制精灵",
  add_element: "添加背景元素",
  update_element: "修改背景元素",
  remove_element: "删除背景元素",
  duplicate_element: "复制背景元素",
  add_native_field: "添加原生数据",
  update_native_field: "修改原生数据",
  remove_native_field: "删除原生数据",
  duplicate_native_field: "复制原生数据",
};

/** 取一条 op 的短名：没登记的 op 退化成 op 本身（不猜、不编）。 */
export function kernelOpTitle(op) {
  const name = String(op ?? "");
  return KERNEL_OP_TITLES[name] || name || "";
}

/** 查一条命令的定义（未登记返回 null —— 叫"未知命令"，不要猜一个默认行为）。 */
export function kernelOp(op) {
  return KERNEL_OP_BY_NAME.get(String(op)) ?? null;
}

/** 某档状态的命令名（R07/R08 的面板只遍历 `implementedKernelOps()`）。 */
export function kernelOpsByStatus(status) {
  return KERNEL_OPS.filter((entry) => entry.status === status).map((entry) => entry.op);
}

export function implementedKernelOps() { return kernelOpsByStatus(KERNEL_OP_STATUS.IMPLEMENTED); }
export function stubKernelOps() { return kernelOpsByStatus(KERNEL_OP_STATUS.STUB); }
export function unsupportedKernelOps() { return kernelOpsByStatus(KERNEL_OP_STATUS.UNSUPPORTED); }

/**
 * 读回方法（总线 `request(method, params)` 的分派表，不是 apply_commands 的命令）。
 * 工单 §3：`render_preview` / `check_contrast` / `sample_color` **留桩**（要画布），R10 之后接。
 */
export const KERNEL_READ_OPS = [
  { method: "get_document", status: "implemented", summary: "当前文档 {manifest, design} 的克隆" },
  { method: "get_geometry", status: "implemented", summary: "R04 的图层清单 + 母版尺寸（R07 画布与面板直接吃）" },
  { method: "validate", status: "implemented", summary: "跑一遍 R01 校验器并原样返回结果" },
  { method: "apply_commands", status: "implemented", summary: "applyCommands 的总线形态（params.commands）" },
  { method: "undo", status: "implemented", summary: "撤销一步，返回是否真的撤了" },
  { method: "redo", status: "implemented", summary: "重做一步，返回是否真的做了" },
  { method: "render_preview", status: "stub", reason: "要画布（R03 渲染器 + ImageBitmap），R10 之后接" },
  { method: "check_contrast", status: "stub", reason: "要真实像素采样，同上" },
  { method: "sample_color", status: "stub", reason: "要真实像素采样，同上" },
];

export const KERNEL_READ_BY_METHOD = new Map(KERNEL_READ_OPS.map((entry) => [entry.method, entry]));
