# FORMAT.md · COROS 表盘**设计包**格式 v1

> 版本：`formatVersion = 1` ｜ 出品轮次：**R01** ｜ 读者：R10（客户端导出）、R12（服务端编译）、以及任何将来读它的人。
> 本文件是**唯一规格**。R10 导出时必须把这份文件原样放进 zip 根目录（同名 `FORMAT.md`），让包自描述。
> 校验器实现：`src/watchfaces/editor/DesignValidate.mjs`；常量与类型：`DesignSchema.mjs`；默认值：`DesignDefaults.mjs`。
> ⚠ 三者是**同一份契约的三种形态**，改格式必须同时改这三处 + 本文件 + `test/fx749-design-package-contract.test.mjs`。

---

## 1. 这是什么，不是什么

设计包 = **我们自己的中间表示（IR）**，`.zip` 容器。

- **是**：给服务端读的"母版设计"，坐标全在 **800×800 母版空间**（铁律 3）。
- **不是**：COROS 可安装包。**不含** `config.txt`、不含 `watchface_416x416` 目录、不含 BIN magic、不含任何机型分辨率坐标。
  把设计包编译成 COROS 包是 **R12** 的事（在服务器上做）。
- **不是**：工程文件（撤销历史、临时选区、缩略图缓存都不属于设计包）。

---

## 2. 目录结构

```
<faceName>.zip
├── manifest.json                     必需
├── design.json                       必需
├── preview.png                       必需（列表/审核用；建议 800×800 或 416×416 的 PNG）
├── FORMAT.md                         可选但推荐（本文件的副本，包自描述）
└── assets/
    ├── images/<assetId>.png          0..n 张，用户导入的位图
    └── fonts/<fontId>/<glyph>.png    可选：自定义点阵字库，一个字形一个文件
```

**路径规则**（校验器按字面执行）：

- 全部**相对路径**、**`/` 分隔**、**不许**前导 `/`、**不许** `..`、**不许** 反斜杠。
- 大小写敏感（`Assets/` 不被认作 `assets/`）。
- `<assetId>` / `<fontId>` 字符集 `[A-Za-z0-9_-]{1,64}`。
- 路径形状由 `DesignSchema.mjs` 的 `DESIGN_ASSET_DIRS` 定义；拼路径请调 `designAssetPath(kind, id)`，
  **不要自己写字符串**（否则将来目录改名会漏掉一处）。

---

## 3. `manifest.json`

```json
{
  "format": "coros-watchface-design",
  "formatVersion": 1,
  "id": "face-2026-10-30-001",
  "name": "我的第一版",
  "master": { "width": 800, "height": 800 },
  "model": "pace-pro",
  "createdAt": "2026-10-30T10:00:00.000Z",
  "updatedAt": "2026-10-30T10:00:00.000Z",
  "author": "yuan",
  "thumbnail": "preview.png",
  "stats": { "componentCount": 1, "assetCount": 0 }
}
```

| 键 | 类型 | 必需 | 规则 | 违反时的错误码 |
|---|---|---|---|---|
| `format` | string | ✅ | 恒 `"coros-watchface-design"` | `FORMAT_MISMATCH` |
| `formatVersion` | int | ✅ | ∈ `SUPPORTED_FORMAT_VERSIONS`（当前 `[1]`） | `FORMAT_VERSION_INVALID` / `FORMAT_VERSION_UNSUPPORTED` / 非最新只警告 `FORMAT_VERSION_NOT_LATEST` |
| `id` | string | ✅ | `[A-Za-z0-9._-]{1,80}` | `ID_INVALID` |
| `name` | string | ✅ | 去空后 1–120 字符 | `NAME_INVALID` |
| `master` | object | ✅ | **必须** `{width:800,height:800}`，别的值一律拒绝 | `MASTER_NOT_800` |
| `model` | string | ✅ | 必须是设备表 `model` 列的**字面值**（§7） | `MODEL_UNKNOWN` |
| `createdAt` / `updatedAt` | string | ✅ | ISO8601（含时区，`Z` 或 `±HH:MM`），且 `Date.parse` 可解 | `TIMESTAMP_INVALID` |
| `author` | string | ✅ | **允许空串**（投稿前未知），但键必须存在 | `AUTHOR_INVALID` |
| `thumbnail` | string | ✅ | 恒 `"preview.png"`；且包内必须有这个文件 | `THUMBNAIL_INVALID` / `THUMBNAIL_MISSING` |
| `stats` | object | ✅ | `{componentCount:int, assetCount:int}` | `STATS_MISSING` |

**未知键 = 报错**（`MANIFEST_UNKNOWN_KEY`）。这是刻意的：宁可让 R10 改格式时显式来登记，
也不要"写了个没人读的键"静静躺在包里。

`stats` 是**冗余快查值**（服务端可以不开 `design.json` 就先知道规模），但**必须为真**：

- `componentCount` 必须等于 `design.components.length` ⇒ 否则 `STATS_COMPONENT_COUNT_MISMATCH`
- `assetCount` 必须等于 `design.json` 里去重后的资源引用数 ⇒ 否则 `STATS_ASSET_COUNT_MISMATCH`

**关于 starter（R01 §2.5 的决策点）**：manifest **不放** `starterRef`。理由与代价写在 `docs/R01-STATUS.md` §2；
写成 `starterRef` 会得到专用错误码 `STARTER_REF_FORBIDDEN`（不是泛泛的"未知键"），这样误用能被立刻看懂。

---

## 4. `design.json`

```json
{
  "version": 1,
  "background": { "color": "#000000", "opacity": 1, "imageId": null, "zoom": 1 },
  "components": [
    {
      "id": "c_time_1",
      "type": "time",
      "name": "时间",
      "box": { "x": 120, "y": 300, "w": 400, "h": 160 },
      "rotation": 0,
      "opacity": 1,
      "visible": true,
      "locked": false,
      "z": 0,
      "binding": { "part": "hourMinute", "hour24": true, "showSeconds": false },
      "style": { "fontFamily": "", "fontSize": 120, "fontWeight": 700, "color": "#FFFFFF", "letterSpacing": 0, "align": "center", "italicAngle": 0 }
    }
  ],
  "modeOverrides": { "aod": { "components": [] } }
}
```

> `style.italicAngle`（-45…45，度）是可选的仿斜切角度：正值顶部向右倾。
> `style.fontStyle:"italic"` 仍是字体自带的斜体；两者不叠加 —— 滑杆写角度时会把 `fontStyle` 归零。

### 4.1 顶层

| 键 | 必需 | 规则 | 错误码 |
|---|---|---|---|
| `version` | ✅ | 恒 `1`（与 `formatVersion` 同数，各管各的文件） | `DESIGN_VERSION_UNSUPPORTED` |
| `background` | ⬜ | 见 §4.2；缺 = 用 `DEFAULT_BACKGROUND` | 见 §4.2 |
| `components` | ✅ | **数组**（可以为空 → 只警告 `COMPONENTS_EMPTY`，不失败：草稿态允许空画布） | `COMPONENTS_NOT_ARRAY` |
| `modeOverrides` | ⬜ | 见 §4.4 | 见 §4.4 |
| `editorGroups` | ⬜ | 见 §4.4a；缺 = 没有分组（旧稿行为不变） | 见 §4.4a |
| `publishMeta` | ⬜ | FX-1364：发布元信息覆盖（version 0–999 / templateId 1–20 位数字 / lineageTemplateId / mName STANDARD·DIVIDED / language / clearEmptyKeys / translateLabels）；FX-1496：`watchThemeColor` 0–13 整数（空串 = 跟随模板） | `PUBLISH_META_TYPE` / `PUBLISH_META_UNKNOWN_KEY` / `PUBLISH_META_VERSION` / `PUBLISH_META_TEMPLATE_ID` / `PUBLISH_META_M_NAME` / `PUBLISH_META_LANGUAGE` / `PUBLISH_META_CLEAR_EMPTY` / `PUBLISH_META_TRANSLATE` / `PUBLISH_META_THEME_COLOR` |
| `layerBandOrder` | ⬜ | FX-1364：三类层带顺序，必须是 backgroundElement / sprite / nativeData 的一个排列 | `LAYER_BAND_ORDER_INVALID` |
| `layerOrder` | ⬜ | FX-1368：逐层跨类换序，数组项 `component:<id>` / `sprite:<id>` / `backgroundElement:<id>` / `nativeData:<id>` | `LAYER_ORDER_TYPE` / `LAYER_ORDER_KEY_INVALID` / `LAYER_ORDER_DUPLICATE` / `LAYER_ORDER_TOO_LONG` |
| `animation` | ⬜ | FX-1496：原生精灵动画（亮屏专有）`{ enabled, x, y, width, height, frames[], delays[] }`；帧是 `data:image/png;base64,…`，上限/时长区间只认 `AnimationModel` | `ANIMATION_INVALID` / `ANIMATION_EMPTY` / `ANIMATION_TOO_MANY_FRAMES` / `ANIMATION_FRAME_INVALID` / `ANIMATION_DELAYS_MISMATCH` / `ANIMATION_DELAY_INVALID` |
| `stateFrameFills` | ⬜ | FX-1496 B5：用**本机官方素材库**填的字段状态帧 `{ uv?, aqi?, sedentary?, source? }`；每类必须正好是 `StateFrames` 里的帧数，帧是 PNG dataURL | `STATE_FILL_TYPE` / `STATE_FILL_UNKNOWN_KIND` / `STATE_FILL_FRAME_COUNT` / `STATE_FILL_FRAME_INVALID` / `STATE_FILL_SOURCE_TYPE`（警告 `STATE_FILL_SOURCE_INVALID`） |

顶层**未知键 = 报错** `DESIGN_UNKNOWN_KEY`（扩展点：`DESIGN_TOP_LEVEL_EXTRA_KEYS`）。

### 4.2 `background`

只允许这几个键（多余的报 `BACKGROUND_UNKNOWN_KEY`）：

| 键 | 缺省 | 规则 | 错误码 |
|---|---|---|---|
| `color` | `"#000000"` | `#RRGGBB`，6 位十六进制 | `BG_COLOR_INVALID` |
| `opacity` | `1` | 有限数字，`0 ≤ x ≤ 1` | `BG_OPACITY_RANGE` |
| `imageId` | `null` | `null` 或 `[A-Za-z0-9_-]{1,64}`；非 null 时包内必须有 `assets/images/<id>.png` | `ASSET_ID_INVALID` / `IMAGE_ASSET_MISSING` |
| `zoom` | `1` | 有限数字且 `> 0` | `BG_ZOOM_INVALID` |
| `offsetX` | `0` | 有限数字，`−4000 ≤ x ≤ 4000`（母版 px，右为正） | `BG_OFFSET_INVALID` |
| `offsetY` | `0` | 有限数字，`−4000 ≤ x ≤ 4000`（母版 px，下为正） | `BG_OFFSET_INVALID` |
| `cropShape` | 无 | 已废弃（FX-1690）：挂了 `imageId` 就**永远裁圆**，本键一律忽略（只为兼容已存草稿） | `BG_CROP_SHAPE_INVALID` |
| `gradient` | 无 | 对象；`enabled/type/from/to/angle/glow`，见下 | `BG_GRADIENT_*` |

**背景图永远是圆形的（FX-1680 / FX-1690，站长定）**：只要 `imageId` 不为空，
预览与发布（`background.png` / `AODbg.png`）都会裁成圆形表盘（四角透明，边缘 1px 羽化），
**没有「保持方角」这个选项**。几何唯一来源 = `DesignBackground.circleMaskGeometry` /
`circleMaskAlpha`（预览 canvas 用 `clipCirclePath` 剪同一路径）。
`cropShape` 是 FX-1680 短暂出现的旧键，现在**忽略它的值**（避免把已存草稿判成未知键）。
纯色 / 渐变背景不裁（没有照片可裁，行为与以前一个字节不变）。

**`zoom` 的绘制语义（R03 定，之前只校验了"是正数"没说它是什么意思）**：
`1` = 照片**铺满**母版（cover：短边对齐、长边溢出被画布裁掉），中心对中心；`>1` 就是在这之上再放大。
依据：`CorosLink-0.1.68/docs/watch-face-studio.md:549` 的 **Photo zoom（1×–2.25×）**——下限是 1，
所以上游没有"照片小于画布"这种形态。`zoom < 1` 不报错（我们允许 `> 0`），但渲染器会报
警告 `BG_ZOOM_BELOW_DOC_RANGE`：那是设计包能写、上游 UI 里做不出来的取值，R12 遇到时按 1× 处理。
R08 检查器的滑杆刻度请用 **1–2.25**（与上游一致），别给到 0.6 那种档。

**`gradient`（FX-1209/1210）**：`{ enabled, type:"linear"|"radial", from, to, angle, glow }`。
`enabled:true` 时 `from`/`to` 必须是 `#RRGGBB`；`angle` 0–360（仅线性）；
`glow:true` 表示径向「中心色 → 边缘色」的辉光。预览与发布共用
`DesignBackground.backgroundPixels`（逐字节一致）；图片背景优先于渐变。

⚠ `background.imageId` **也是一条资源引用**：它进 §4.7 的引用表 ⇒ 包里必须有那张图，
且算进 `manifest.stats.assetCount`。（R01 初版漏了这一条，R03 接渲染时才发现——
预览会直接空白而校验器一声不吭。）

### 4.3 `components[]`

允许的键（**白名单**，其余报 `COMPONENT_UNKNOWN_KEY`；扩展点 = `DESIGN_COMPONENT_EXTRA_KEYS`）：

| 键 | 必需 | 缺省 | 规则 | 错误码 |
|---|---|---|---|---|
| `id` | ✅ | — | `[A-Za-z0-9._-]{1,80}`，**包内唯一、且必须稳定** | `COMPONENT_ID_INVALID` / `COMPONENT_ID_DUPLICATE` |
| `type` | ✅ | — | §6 枚举内 | `COMPONENT_TYPE_UNSUPPORTED` |
| `box` | ✅ | — | §4.5 | `BOX_MISSING` / `BOX_NOT_FINITE` / `BOX_SIZE_INVALID` / `BOX_OUT_OF_MASTER`(警告) |
| `name` | ⬜ | `""` | 字符串，仅给人看；**不参与任何匹配**（匹配一律用 `id`） | — |
| `rotation` | ⬜ | `0` | 有限数字（度，顺时针；**不折叠**到 0–360，原值写入）。**只有烘焙类（text / image / shape）能整块旋转**；time/number/heartRate/date/battery/progress/stateIcon 是固件逐帧字模，rotation 会被忽略并在编译时删除 | `COMPONENT_ROTATION_INVALID` |
| `opacity` | ⬜ | `1` | 有限数字 `0–1` | `COMPONENT_OPACITY_RANGE` |
| `visible` | ⬜ | `true` | 布尔 | `COMPONENT_FLAG_TYPE` |
| `locked` | ⬜ | `false` | 布尔（编辑器行为位，不影响绘制） | `COMPONENT_FLAG_TYPE` |
| `z` | ⬜ | `0` | **整数**；**小的先画**（见 §4.6） | `COMPONENT_Z_INVALID` |
| `binding` | ⬜ | `{}` | 对象；语义由 **R02** 逐类型定义 | `COMPONENT_OBJECT_TYPE` |
| `style` | ⬜ | `{}` | 对象；缺字段用 `DesignDefaults` | `COMPONENT_OBJECT_TYPE` |

**`id` 为什么必须稳定**：撤销/重做栈按它定位、服务端 diff（"只重画改动的层"）按它配对。
每次保存重新生成 id = 让 R12 认为整张表盘都变了。客户端铸 id 的规则请写在 R02/R10 的 STATUS 里，
但**校验器只保证唯一与形状，不保证跨保存稳定** —— 后者是产品纪律。

### 4.3.1 组件语义附录（R02 填，每种一段）

**`style` 里被编译链读成固件几何的键**（其余 style 字段是编辑器/预览用，不上表）：

| 键 | 单位 | 谁读它 | 说明 |
|---|---|---|---|
| `align` | — | 编译 + 预览 | `left` / `center` / `right` → rect 第 5 段 `left|hcenter|right` |
| `alignV` | — | 编译 + 预览 | `top` / `center` / `bottom` → rect 第 5 段 `top|vcenter|bottom`（FX-1520n；真实归档 45% 的矩形是 `left|top`） |
| `iconOffsetX/Y` | 母版 px | 编译 + 预览 + 466↔800 缩放 | 图标槽位移 |
| `iconAt` | 母版 px | 编译 + 预览 + 发布 | `{ x, y, size }`：天气图标的**绝对左上角 + 原图边长**（来自 `weather_icon_pos` 与帧图尺寸） |
| `slotPos` | 母版 px | 编译（亮屏） | `{ high: {x,y}, low: {x,y} }`：时间**每个槽位自己的坐标**（源包 `time_<part>_high/low_pos`；不写就按字模宽均分，实测差 2–40px） |
| `slotFonts` | — | 预览 + 发布 | `{ high: {id,sourceDir,…}, low: {…} }`：时间的十位 / 个位各一套源字模（FX-1967）；没有就退回单一 `officialFont` |
| `slotFontDirs` | — | 编译（同分辨率） | `{ high, low }`：源 config 的**原字符串**（保留反斜杠）；目标屏 == 源包屏时编译直接写回这些目录，不再重烘 `studio\f_c_time_*` |
| `percentIconAssetId` / `percentIconSize` | — / 母版 px | 预览 | 电量百分比符号（源包 `battery_level_percent_icon`）的本机素材 + 尺寸；导出仍走未建模键透传 |
| `partRects` | 母版 px | 编译 | `{ hour: {x,y,w,h,align?,alignV?}, minute: … }`：日出/日落/运动的「时/分」两段 rect（源包给过就照抄，不让等分改变它） |

**`binding.keyFamily`（FX-1520q）**：`"control"` = 这一层在源包里属于 COROS 的
**selectable 控件槽**（`control_*` 家族，手表设置里切换显示哪一个）。编译必须按同一家族写回，
否则「按一下手表就切换一个数据」的那一格会从表上消失。

**`binding.sourceSedentaryDir`（FX-1967）**：久坐层导入时记下的源目录原字符串
（`sedentary_icon_dir`）；同分辨率编译直接写回它，不同分辨率才退回模板那套。
画布的 7 帧原图存在 `design.stateFrameFills.sedentary`（与官方字段状态帧同一条通道）。

**`binding.controlSlots`（FX-1520s）**：控件槽组件（`metric: "complication"`）里**每个指标自己的矩形**：

```jsonc
"binding": {
  "metric": "complication",
  "controlMetrics": ["heartRate", "elevation", "exercise"],
  "controlPreview": "heartRate",           // 画布/属性面板当前显示哪一项
  "controlSlots": [
    { "id": "heartRate", "rect": { "x": 385, "y": 31, "w": 82, "h": 80 },
      "align": { "align": "center" }, "fontSize": 80,
      "partRects": { "hour": {…}, "minute": {…} },   // 拆时分的那几项
      "aodRect": { … } }                              // 息屏自己的矩形
  ]
}
```

- 有 `controlSlots` 就**逐项**按自己矩形写回（固件里槽内各项本来就不等宽、常常右对齐）；
- 没有才退回旧行为（按盒宽等分）；
- 编辑器切换 `controlPreview` 时，组件盒/字号会同步成那一项 ⇒ 画布与表上同一处。
`control_*` 家族**没有 `_font_color`**
（颜色只由随包字模像素决定）。

**先说"谁画"（R02 §2.2 要求写进本文件 —— R03 渲染与 R12 编译都靠它，不许两边各判一次）**

| `renderMode` | 谁在表上画这个 | 服务端（R12）编译时做什么 | 哪些组件 |
|---|---|---|---|
| `"firmware"` | **手表固件**按 config 坐标 + 位图字库自己画，数值是活的 | 生成**位图字库 PNG**（0–9 一族）+ 写坐标/字体目录键 | `time` `analog` `number` `heartRate` `date` `battery` `progress` `stateIcon` |
| `"baked"` | **烘进背景 PNG**，导出时定死，表上不会变 | 把它们合成到 `background.png` | `text` `image` `shape` |

判定不清的组件**不进组件箱**（R02 §2.2 原话）。三种"差一点就判错"的情况已经显式定死：
改 `firmware` 组件的文字内容不改坐标 ⇒ 合法（固件每次自己画）；
改 `baked` 组件的文字 ⇒ 必须重新导出背景（R10 的 dirty 判定要看这条）；
`progress` 的 `percent` 只是**预览采样**，不是数据（真实目标百分比由固件算）。

- **time** —— `binding: { part, digits, showSeconds, showAmPmIcon, hideColon }`。
  `hideColon: true` ⇒ 编译写 `[colon_icon]=`（空）把固件冒号整体关掉；固件**没有**冒号位置键，
  位置只能交给一个独立文字层（「添加 → 冒号」，烘进背景）。证据：CorosLink-0.1.76
  `watchfaceStudio.ts` 的 `buildStaticSeparatorOverrides`（`values.colon_icon = ""`）。
  `part ∈ DESIGN_TIME_PARTS`：`"hourMinute"`（固件整块 `autoTime` 形态，`watchface_time_format === "1"` +
  `autoalign_time_rect`，CorosLink-0.1.68 `watchfaceStudio.ts:4728-4735`）/ `"hours"` / `"minutes"` / `"seconds"`。
  上游的部件真实形状是 **每部件 × 每位 high/low 两槽**（`:4544-4569`，键如 `time_hour_high_pos`）⇒ `digits: "paired"` 表示"两位一组"。
  `showSeconds` 是可选追加（doc :405-406「Seconds… Remove seconds takes them off」）。
  ★**没有 `hour24`**：12/24 是**手表设置**，表盘侧只有 AM/PM 精灵（doc :407-408；键 `am_pm_icon_pos`/`am_icon`/`pm_icon`）
  ⇒ 用 `showAmPmIcon`。工单表里的 `hour24` 属于"发明 COROS 不存在的语义"，已按证据改掉（`docs/R02-STATUS.md` 偏差 ①）。
  ⚠ R12 提醒：固件键里有个键**进** `*_pos` 会被吞符号（见 §4.5），高位低位两槽的坐标都是正数。

- **analog** —— 指针时钟。`binding: { showHour, showMinute, showSecond, handScale, handStyle }`；
  `box` 只决定**轴心**（box 中心）与命中区，`handScale` 相对 466 母版。
  `showHour/showMinute/showSecond` 默认 true；**任意一根都可以单独关掉**
  （导入"只有秒针"的表盘时只写 `time_second_icon`，绝不凭空补两根默认针）。
  编译写 `time_center_pos`（轴心，绝对像素）+ 按开关写 `time_hour_icon` / `time_minute_icon` /
  `time_second_icon`（PNG 的包内相对路径，形如 `hands/<组件id>-hour.png`）；
  AOD 配置**只写时/分针**（上游契约：AOD 每分钟刷新，秒针会停在原地）。
  固件**绕每张 PNG 的中心旋转**，所以图片必须"针尖朝 12 点、几何中心 = 轴心"。
  证据：CorosLink-0.1.68 `electron/watchfaceAiChat.ts`（analog hand 契约原话）、
  `electron/watchfaceCompiler/fields.ts`（`time_hour_icon` 0x300）、
  本机 443 个官方表盘实测（hour 70 / minute 68 / second 101 / time_center_pos 344）。

- **number** —— `binding: { metric, sampleValue, showIcon, showUnit, unit }`。
  `metric` 取值见 `DESIGN_METRICS`：固定 7 项 `battery/heartRate/steps/calories/exercise/elevation/temperature`
  （`watchfaceStudio.ts:4614-4692`）+ 可选槽里的 `floors/barometer/sunrise/sunset` + `date_year`
  + FX-1232 的 `stress/stamina/sleep_score/week_tl`（`watchfaceNativeCatalog.ts:72-81` 给出
  `stress_rect/font`、`stamina_rect/font`、`sleep_score_rect/font`、`week_tl_rect/font`；
  这四项目前只做**数值**，档位图标 `*_level_icon` 的帧序未在真机确认，不做）。
  ★这四项没有 `*_font_color` 字段：编译只写 rect/font，颜色由随包字模像素决定（会出一条 warning），
  不许凭空造颜色键。
  ★**年份走 number + `metric:"date_year"`**，不是 `date.part`：上游把 Year 与 Lunar 列为**独立 calendar 层**
  （doc :431；`nativeData.ts:24` `data.date_year`）。
  `showIcon` ⇒ 固件的 `control_<前缀>_icon`；`showUnit` ⇒ 单位在上游是**另一个精灵**（如 `today_run_unit_icon`），
  所以 `showUnit:true` 时 R12 要生成两个元素，`unit` 只是预览文本，不写真值。
  `style.iconGlyph` = 「更多图标」库的稳定 id（`FaceIconLibrary.mjs`，Material Symbols Rounded / Apache-2.0）；
  图标是**烘进 background.png** 的静态图，预览与发布共用 `drawMetricIcon`。没有/不认识的值退回 `iconStyle` 三样式。
  连续值→帧索引的映射**只有一处**：`DESIGN_STATE_RANGES` / `stateIndexOf()`（`nativeData.ts:692-698` 逐条照抄）。

- **heartRate** —— `binding: { sampleValue(默认 72), showIcon(默认 true) }`。
  上游样例值是 96（`watchfaceStudio.ts:5111-5159`），我们取 72（更常见的静息心率），差异记在注册表 `notes` 里。
  ⚠ R12 必须照抄固件的拼写：心率矩形键是 **`heartreate_level_rect`**（少一个 t，`:4630`）—— 这不是我们的笔误。

- **date** —— `binding: { part, monthFormat, showWeekday, language }`。
  `part ∈ DESIGN_DATE_PARTS` = `weekday | month | day`（`watchfaceStudio.ts:4190-4212`，只有三个）。
  数字/文字的真实字段是 `monthFormat ∈ {"digits","labels"}`（`:4119`），且**只有月份能切**；
  **日永远是数字**（doc :423-425「The day is always a number」）⇒ 对 `part:"day"` 设 `labels` 会被
  `resolveComponentValue` 忽略并给警告 `DATE_DAY_LABELS_IGNORED`（不静默转文字）。
  星期索引 **Monday = 0**（`watchfaceSpritePreview.ts:16-17`），JS 的 `getDay()` 要 `(jsDay+6)%7` 换算（`:4530-4532`）；
  月份精灵 `00 = JAN`。`language ∈ {"chinese","english"}` 对应上游 `chinese_date_*` / `english_date_*` 两套键
  （翻译按手表语言，doc :426-428）。地区会把月-日互换且**表盘设置挡不住**（doc :433-434）⇒ R12 不要为此改包内容。

- **text** —— `binding: { content }`。`baked`（doc :202-203「Text and shapes are baked into the face's artwork: they don't change on the watch」）。
  字号/字重/颜色/字距是**烘进图之前的作者意图**，改动必然导致重新导出背景。

- **image** —— `binding: { imageId, fit }`。`baked`。
  ★引用键**必须叫 `imageId`**：R01 §4.7 的资源存在性检查是按 `imageId`/`fontId` **键名**扫的，
  工单表写的 `assetId` 会被静默跳过（等于绕开一整条检查）⇒ 已改，见 STATUS 偏差 ③。
  导入侧硬事实：`maxEdge = 1400`（`watchfaceStudio.ts:3838` `MAX_ARTWORK_DIMENSION`、`:3841-3845 downscaleArtwork`）
  ⇒ R10 导入图片时**最长边压到 1400**再落 `assets/images/`，别把原图塞进包里。

- **shape** —— `binding: { shape ∈ {"rect","ellipse","line"}, radius, fillColor, fillOpacity, strokeColor, strokeWidth }`。`baked`。
  渐变与描边精度、内阴影等外观增强属 R15；本轮只保证形状本身可描述。

- **battery** —— `binding: { percent, showPercent, charging }`。`firmware`。
  图标是 **12 帧**：`00` 充电、`01` 空、`02–11` = 10%–100%（`watchfaceDefaultIndicators.ts:76-135`；
  ≤20% 填红是**素材**侧的事）。索引算法唯一来源 `batteryStateOf()`。
  ★`showPercent:true` 在 R12 侧要**多生成一个数字元素**（`battery_level_rect` / `battery_level_font`，
  `watchfaceStudio.ts:4616-4625`）—— 它不是给图标加个开关，见 STATUS 偏差 ②。

- **progress** —— `binding: { kind ∈ {"arc","bar"}, target ∈ {"calories","exercise"}, percent, startDeg, endDeg, thickness, drawRemaining, fillDirection }`。`firmware`。
  两种形态**都存在**（doc :536-540），目标只有这两种；`percent` 是"Preview fill"= 预览采样。
  相关但**不属于本组件**：`arcCut`（doc :451-454，常见形态就是"日期那道斜杠"，是一块压在进度弧/条上的黑色遮罩）
  —— 它是独立层，R02 没把它做成组件（避免"一个概念两个入口"），要遮罩请用 `shape` + `baked`。

- **stateIcon** —— `binding: { kind ∈ {"bluetooth","no_disturb"}, state ∈ {0,1}, frames: { on: {assetId,screen,width,height}, off: … } }`。`firmware`。
  官方键是 `<kind>_icon_pos` + `<kind>_icon` / `<kind>_off_icon`（`fields.ts`：bluetooth 0x2e/0x32，
  no_disturb 0x4a/0x4e）；固件按连接状态贴 on/off 两张 PNG，`state` **只影响预览**画哪一帧，不上表。
  发布时两张原图按目标分辨率烘到 `icons/<组件id>-on|off.png`，与配置里的路径同一份契约。

- **天气图标集**（不是独立组件，挂在 `number` + `metric: "weather_*"` 上）——
  `style.iconSet = { kind: "weather", day: {id}, night: {id} }` + `binding.showWeatherIcon: true` +
  `style.iconAt = {x,y,size}`。`firmware`。官方键 `weather_icon_pos` / `weather_icon_dir` /
  `weather_dark_icon_dir`（`fields.ts` 0xc4a / 0xc52 / 0xc92）；日/夜各 **41 帧**（00–40，帧序就是天气状态码，
  绝不改名）。`weather_icon_pos` 是图标**左上角**，尺寸就是帧图自身像素（导入即原图高度），
  温度文字仍在 `weather_temp_rect`。只有正好 41 帧才建模 —— CorosLink 的「部分集合覆盖」
  （`docs/watchface-weather.md`：Partial sets replace only matching states）没给的状态它靠 SIMPLE 模板兜底，
  我们存不下 ⇒ 保持 FX-1520l 的原样透传。

### 4.3.2 注册表与四处一致性（R02 留下的防漂移闸门）

组件类型一旦登记，必须同时出现在**四处**：`DESIGN_COMPONENT_TYPES`（枚举）⇄ `DESIGN_TYPE_DEFAULTS`（默认值）⇄
`COMPONENTS`（注册表：label/icon/category/renderMode/capabilities/inV1/evidence）⇄ 本节（语义段）。
判据：`test/fx750-component-registry.test.mjs` ①②③④⑤⑥ 与 `fx749` ⑤。
另外两条"不许另起名字"的约束也在 `fx750` 里：能力键只能取上游 `EditorLayerCapabilities` 那套词
（`watchfaceEditorModel.ts:69-86`），分类只能取既有分类表 `AddMenu.mjs` 的 id（扩展项只有 `design` / `dynamic` 且各带理由）。

### 4.4 `modeOverrides`

```json
"modeOverrides": { "aod": { "components": [ { "id": "c_time_1", "opacity": 0.35 } ] } }
```

- 目前只认 `aod` 这一个模式 ⇒ 别的键报 `MODE_UNSUPPORTED`。
- `aod` 覆盖**所有机型都允许保存**：`manifest.model` 是 MIP（`pace-3` / `nomad` / `vertix-2` / `vertix-2s` / `apex-4`）时，校验器给 `MODE_AOD_NOT_ALLOWED` **warning**（提醒“表上不显示”），**不是 error**；编译时 MIP 照旧不生成 AODconfig/AODbg。
- `aod.components` 若存在必须是数组，每项必须有字符串 `id`，且该 `id` **必须在主 `components` 里存在**
  （`MODE_COMPONENT_ID` / `MODE_COMPONENT_UNKNOWN_ID`）—— 覆盖不存在的组件永远写不出正确产物。
- 覆盖项里的具体字段语义（能覆盖哪些键、怎么合并）由 **R02** 定；R01 只定"配对关系必须成立"。
- FX-1370：`aod.foreground` 是**息屏前景层**（AOD 专属、不占组件表）：

  ```json
  "modeOverrides": { "aod": { "foreground": { "imageId": "fg_1" } } }
  ```

  只能是对象（`MODE_FOREGROUND_TYPE`），`imageId` 必须是字符串（`MODE_FOREGROUND_IMAGE`），
  素材引用照常进第 5 步的资源核对。旧稿没有这个字段 = 没有前景层。
  编译写既有的 `time_center_polygon_icon1=AODfg.png` + `time_center_pos={屏心}`，
  `AODfg.png` 按目标分辨率与 800 各随包一份；**亮屏不写、不随包**。

### 4.4a `editorGroups`（编辑器分组，可选）

```json
"editorGroups": [
  { "id": "g_1", "name": "组 1", "componentIds": ["c_time_1", "c_date_2"], "z": 0 }
]
```

- 组只影响**编辑器**（一起选择 / 移动），**不改变组件、渲染或发布产物**；编译器完全忽略。
- `id` 唯一，字符集同组件 id；`componentIds` 非空，每个成员必须在 `components` 里存在，
  且一个组件只能属于一个组（`EDITOR_GROUP_MEMBER_DUPLICATE`）。
- `z` 可选，非负整数（组在图层清单里的顺序）。
- 旧设计没有这个字段 = 没有分组，行为完全不变；**不需要升 `formatVersion`**。
- 错误码：`EDITOR_GROUPS_TYPE`、`EDITOR_GROUP_TYPE`、`EDITOR_GROUP_UNKNOWN_KEY`、
  `EDITOR_GROUP_ID_INVALID`、`EDITOR_GROUP_ID_DUPLICATE`、`EDITOR_GROUP_NAME_INVALID`、
  `EDITOR_GROUP_MEMBERS_TYPE`、`EDITOR_GROUP_MEMBER_INVALID`、`EDITOR_GROUP_MEMBER_UNKNOWN`、
  `EDITOR_GROUP_MEMBER_DUPLICATE`、`EDITOR_GROUP_Z_INVALID`。

#### 4.4.1 项目参考线 `editorGuides`（编辑器专用，FX-1271）

```json
"editorGuides": [
  { "id": "g1", "axis": "x", "position": 233 },
  { "id": "g2", "axis": "y", "position": 120.5 }
]
```

- `axis`: `"x"` = **竖线**（按 x 位置画）、`"y"` = **横线**；`position` 是编辑器母版坐标（有限数字）。
- 只影响**编辑器叠加层**；编译器不读 `editorGuides`，发布产物里不出现（测试钉住）。
- 草稿会保存它；旧设计没有这个字段 = 没有参考线，行为完全不变；**不需要升 `formatVersion`**。
- 错误码：`EDITOR_GUIDES_TYPE`、`EDITOR_GUIDE_TYPE`、`EDITOR_GUIDE_UNKNOWN_KEY`、
  `EDITOR_GUIDE_ID_INVALID`、`EDITOR_GUIDE_ID_DUPLICATE`、`EDITOR_GUIDE_AXIS_INVALID`、
  `EDITOR_GUIDE_POSITION_INVALID`。

#### 4.4.2 三类层 `sprites` / `backgroundElements` / `nativeData`（FX-1273）

```json
"sprites": [{ "id": "sp1", "imageId": "img_abc", "box": {"x":200,"y":300,"w":220,"h":220}, "style": {} }],
"backgroundElements": [{ "id": "be1", "kind": "rect", "box": {"x":120,"y":120,"w":300,"h":160},
  "binding": {"shape":"rect","radius":12,"fillColor":"#51e0b5"} }],
"nativeData": [{ "id": "nd1", "metric": "steps", "box": {"x":300,"y":520,"w":200,"h":80}, "style": {} }]
```

- 三个数组都是**可选**的；旧设计没有它们 = 行为完全不变（投影是恒等）。
- 数组顺序 = **从下到上**的绘制序（背景元素在精灵下面）；`nativeData` 是固件层，排在固件内容里。
- 渲染 / 编译前由 `DesignLayerModel.withProjectedLayers()` 投影成 `components`
  （`image` / `shape` / `text` / `number`），投影**只发生在内存**、不写回草稿；
  投影组件带编辑器专用 `layerClass` / `sourceLayerId`，**编译器不读**。
- `id` 与组件共用一份去重集合；`box` 规则同组件（母版坐标、宽高 > 0）。
- 错误码：`EDITOR_SPRITES_TYPE`、`EDITOR_SPRITE_TYPE`、`EDITOR_SPRITE_UNKNOWN_KEY`、
  `EDITOR_SPRITE_ID_INVALID`、`EDITOR_SPRITE_ID_DUPLICATE`、`EDITOR_SPRITE_FLAG_TYPE`、
  `EDITOR_SPRITE_IMAGE_INVALID`、`EDITOR_BACKGROUND_ELEMENTS_TYPE`、`EDITOR_BACKGROUND_ELEMENT_TYPE`、
  `EDITOR_BACKGROUND_ELEMENT_UNKNOWN_KEY`、`EDITOR_BACKGROUND_ELEMENT_ID_INVALID`、
  `EDITOR_BACKGROUND_ELEMENT_ID_DUPLICATE`、`EDITOR_BACKGROUND_ELEMENT_FLAG_TYPE`、
  `EDITOR_BACKGROUND_ELEMENT_KIND`、`EDITOR_NATIVE_DATA_LIST_TYPE`、`EDITOR_NATIVE_DATA_TYPE`、
  `EDITOR_NATIVE_DATA_UNKNOWN_KEY`、`EDITOR_NATIVE_DATA_ID_INVALID`、`EDITOR_NATIVE_DATA_ID_DUPLICATE`、
  `EDITOR_NATIVE_DATA_FLAG_TYPE`、`EDITOR_NATIVE_DATA_METRIC`。

### 4.5 `box` 与坐标（最容易出错的一节）

- **单位**：母版像素，800×800 空间的**左上角原点**。`{x, y, w, h}`，`w/h` 是**宽高不是右下方坐标**。
- 四个值都必须是**有限数字**：`NaN` / `Infinity` / `"120"`（字符串）/ `null` 一律 `BOX_NOT_FINITE`，
  错误路径精确到键（例：`[BOX_NOT_FINITE] design/components[0]/box/x: 必须是有限数字，实得 null`）。
- `w > 0` 且 `h > 0`，否则 `BOX_SIZE_INVALID`（零宽高的层画不出任何东西，留着只会在服务端产生空精灵）。
- **允许越界**（只给警告 `BOX_OUT_OF_MASTER`）：真机行为是"出界部分被裁掉，可见部分留在预览里"
  （实测依据：CorosLink-0.1.68 的 CHANGELOG 0.1.66 那一句）。所以"越界"是合法设计态，不是错误。
- **负数呢？** 允许 `x/y` 为负（把图的一部分推出画布是常规手法）。
  ⚠ 但这条只适用于**设计包**。写到 COROS `config.txt` 的 `*_pos` 时，**固件按无符号读**
  （CorosLink-0.1.68 `electron/watchfaceCompiler/config.ts:19` 的 `parsePos` 用 `\d+` 抓数字，
  且 `scripts/test-coros-watchface-compiler.mjs:128-129` 断言 `{-5,6}` → `{5,6}` 并出警告）。
  **R12 必须复刻这个行为：遇到负 `_pos` 要么换算成非负等价，要么明确警告/拒绝，不许静默写成 `{5,6}`。**

### 4.6 绘制顺序（R01 §2.3 要求本轮明确）

**`z` 小的先画**（在下面），`z` 大的后画（在上面）。`z` 相同 ⇒ **按数组顺序**破平（后面的在上）。
图层面板"最上面那一行" = `z` 最大 = 最后画。导出时数组顺序必须与面板从上到下的**逆序**一致
（数组第 0 项 = 最底层），这样 R12 可以直接按数组顺序写 COROS 的绘制序。
常量：`DESIGN_Z_ORDER = "ascending-first-drawn"`。

**这条序有一个设计包自己看不见、但编译时会丢的后果（R03 接渲染时发现的，写在这里给 R10/R12 共同守）**：

- 预览（`src/watchfaces/editor/DesignRender.mjs`）**只认 z 一条序** —— 不会先画完烘焙再画固件。
- 但 `renderMode:"baked"` 的东西到表上是**合进 `background.png` 的那一张**，
  而背景那张永远在所有固件内容之下（doc :549 原文 "The photo sits behind the time and data"）。
- ⇒ **当某个烘焙组件的 z 高于某个固件组件时**，预览里它盖在上面、表上却必须在下面 —— 复现不了。
  渲染器对这种情况报警告 `BAKED_ABOVE_FIRMWARE`（不拦保存，因为草稿里这样摆是合法的编辑中间态；
  但 R10 导出前自检要把这条列给用户看，R12 遇到时**按固件在上**编译，不要试图发明第三种叠放）。
- 反过来的情形（烘焙在下、固件在上）是真机能完整复现的叠放，也是组件箱默认排序会给出的结果。

### 4.7 资源引用（为什么没有 base64）

`design.json` 里**任何深度**上名为 `imageId` / `fontId` 的字符串键，以及 `assets` 对象的**键名**，
都被视为资源引用（校验器按键名扫，**不猜组件语义** ⇒ R02 加新组件类型不必回来改这里）。

- 图片：`assets/images/<imageId>.png` 必须存在，否则 `IMAGE_ASSET_MISSING`。
- 字库：`assets/fonts/<fontId>/` 目录下至少要有一个文件，否则 `FONT_ASSET_EMPTY`。
- **不许内联**：值以 `data:` 或 `iVBOR`（PNG base64 的头）开头 ⇒ `ASSET_INLINE_FORBIDDEN`。
  理由（铁律 1）：base64 塞进 JSON 会让"读配置"变成"在内存里造一堆大字符串"，手机上先炸的是内存。
- `design.json` 文本超过 2,000,000 字符 ⇒ 警告 `DESIGN_TOO_LARGE`（不是错误）。

**assetId 的取值建议**（不是强制）：用**字节的 sha256 hex**。
理由：与上游 CorosLink-0.1.68 的做法一致（`electron/watchfaceAutomationAssets.ts:175` 的 assetId 就是字节哈希），
并且"同图同 id"让 R12 天然去重、diff 便宜。校验器不强制哈希形状，因为哈希要在 R10 算字节时才知道。

---

### 4.8 组件 `id` 与命名纪律（R02 §4.4 要求写进规格）

**为什么单独一节**：`id` 是撤销栈、服务端 diff、R08 检查器选中态三者唯一的抓手。
它一旦不稳定，R12 会认为"整张表盘都换了"，R03/R08 的选中态会跳到别的层上。

1. **形状**：`[A-Za-z0-9._-]{1,80}`（`ID_RE`）。校验器还有一条 `COMPONENT_ID_INVALID` / `COMPONENT_ID_DUPLICATE`。
2. **推荐形状（R02 的组件箱按这个铸）**：`c_<type>_<n>`，例 `c_time_1`、`c_heartRate_2`。
   `<n>` = **同类型现有最大编号 + 1**（实现见 `createComponent`），**不是"找第一个空号"** ——
   挖洞不回收：`[1,2]` 里删掉 1，下一个仍然是 3。
3. **必须稳定**：一次铸造，跨保存、跨撤销/重做、跨"改类型内字段"都**不变**。
   - ⚠ **已知边界**：只看当前 `components` 无法知道"最大号刚被删掉"（`[1,2]` 删 2 ⇒ 新建又是 3，不会退回 2；
     但 `[1]` 删 1 ⇒ 新建会拿回 2，因为 1 已不可见）。要**真正永不复用**，调用方（R07 的撤销栈 / 回收站）
     必须把含已删除组件的 id 列表一起传进 `existing` —— 这条写在 `createComponent` 的注释里，R07 必须落实。
   - 服务端一侧的兜底纪律：**素材缓存的键必须带内容哈希**，不许只用 `(designId, componentId)`；
     否则一旦编号被回收，就会拿旧素材画新组件（表现是"改了没生效"且零报错）。
   - 允许改 `id` 的只有一件事：**改 `type`**（语义上等于换一个组件）⇒ 重新铸，
     因为 `c_time_1` 挂着 `heartRate` 会让读日志的人误判。
   - 复制一个组件 ⇒ 铸**新** id（不许 `xxx_copy` 这种带歧义的写法，直接用下一个序号）。
4. **`name` 与 `id` 是两回事**：`name` 给人看、可以随便改、可以重复、**任何匹配逻辑都不许读它**。
   （本仓反复出事的形状就叫"显示名兼作匹配键"。校验器只把 `name` 当可选字符串。）
5. **铸造在哪一侧**：客户端（R10/R09 组件箱）铸，服务端**只读不铸** ——
   服务端铸会让"同一份设计包两次上传得到两套 id"，diff 立刻失去意义。
   与 FX-746 那条纪律同源：**铸 id 的地方全站只许一处**（那边是服务端，这边因为设计包是客户端产物所以是客户端）。
6. **不要复用旧 id 的另一个理由**：R12 会按 `id` 把"这一层的字库/精灵"缓存下来；
   id 被复用 ⇒ 缓存会拿旧素材画新组件（表现是"改了没生效"，且零报错）。

---

## 5. 校验器的调用合同

```js
import { validateDesignPackage } from "/editor-core/DesignValidate.mjs"; // 浏览器（根绝对路径！见下）
// Node：import { validateDesignPackage } from "../../src/watchfaces/editor/DesignValidate.mjs";

const result = validateDesignPackage({ manifest, design, entries });
// result = { ok: boolean, errors: string[], codes: string[], warnings: string[] }
```

1. **入参是已解包的对象**，不是 zip 字节。给 `Uint8Array` / `ArrayBuffer` / 字符串 ⇒ 直接
   `{ok:false, codes:["PKG_NOT_UNZIPPED"]}`。解 zip 是 R10（导出）与 R12（服务端）各自的活，
   **校验器不含 zip 读写**（R01 §3 明令）。
2. `entries` 是包内路径清单（`string[]`）。**可以不给**：不给则跳过资源存在性与 preview 文件检查
   （给一条 `ENTRIES_MISSING` 警告），其余规则照常。这让 R02 能拿纯对象做单测。
3. `errors` 每一项格式恒为 `[CODE] 路径: 中文说明`。机器判断请用 `codes` 数组，**不要去 parse 中文**。
4. **只读**：校验器不改你传进来的对象，也不 clone。测试里用 `deepStrictEqual` 钉住这条。
5. **同构**：本模块及其依赖不许出现 `fs` / `path` / `Buffer` / `process` / `node:*` / `require(`，
   也不许 import `src/shared/**`（那条路径**没有静态路由**，浏览器一定 404）。
   前端引用一律写**根绝对** `/editor-core/<Name>.mjs` —— 相对路径在用户端版本包里会 404（FX-387 实测踩过）。
   以上由 `fx749` ⑲⑳ 两条静态判据钉住。
6. 文件名必须同时出现在 `server.mjs` 的 `/editor-core/(…)\\.mjs` 白名单里 ——
   漏加的后果是**整棵模块树 404、页面停在"正在加载…"且不报错**（FX-193 实测踩过）。`fx749` ⑳ 守这条。

---

## 6. 组件类型枚举（R02 的唯一登记处）

当前：`time` / `number` / `heartRate` / `date` / `text` / `image` / `shape`
（常量 `DESIGN_COMPONENT_TYPES`，`src/watchfaces/editor/DesignSchema.mjs`）

- 枚举外的 `type` ⇒ `COMPONENT_TYPE_UNSUPPORTED`。
- **R02 每定义一种组件语义，就回来在这里加一个值**，同时：
  ① 在 `DesignDefaults.mjs` 的 `DESIGN_TYPE_DEFAULTS` 里补该类型的 binding/style 默认；
  ② 若新增可选字段，登记 `DESIGN_COMPONENT_EXTRA_KEYS`；
  ③ `fx749` ⑤ 断言"枚举恰好等于这份列表 + 每个枚举值在默认表里都有条目"，
     所以只做其中一步会被判红（防"加了类型没加默认"这种半接线）。

各类型的 `binding` / `style` 具体键与默认值**不在本文件里发明** —— 那是 R02 的产出，
R02 完成后应把它们追加进本文件的 §4.3 附录（追加位置：`docs/R02-component-semantics.md`，由 R01-STATUS 登记）。

---

## 7. 机型标识（`manifest.model`）

值必须逐字取自下表（00.md §三）：

| `model`（**包内就用这个字面值**） | label | 屏 | 母版外的 previewSize |
|---|---|---|---|
| `pace-pro` | PACE Pro | amoled | 416 |
| `pace-4-pro` | PACE 4 Pro | amoled | 466 |
| `pace-4` | PACE 4 | amoled | 390 |
| `pace-3` | PACE 3 | mip | 240 |
| `nomad` | NOMAD | mip | 260 |
| `vertix-2` | VERTIX 2 | mip | 280 |
| `vertix-2s` | VERTIX 2S | mip | 280 |
| `apex-4` | APEX 4 | mip | 260 |

- **一个设计包只描述一个 `model`**（R01 §3：不许发明"多机型"字段）。要出多个机型是 R12 的编译输出，不是包的内容。
- 本仓的**设备表真源**是 `src/watchfaces/bincompiler/watchfaceTargets.mjs`（Node 侧）。
  `DesignSchema.mjs` 里的 `DESIGN_MODELS` 是**契约侧投影**（浏览器拿不到 Node 那份），
  两份的一致性由 `fx749` ③ 双向钉住：漏一行、多一行、`display` 或 `previewSize` 不一致都判红。

---

## 8. 演进规则

1. **加字段** = 走 §4.3 / §4.4 的登记点 + `formatVersion` 保持不变（前提：老读者能忽略它？不能 ——
   校验器对未知键是**报错**策略）。因此加字段视为 **v2**，或者在同一版本内**先扩校验器再发客户端**，
   两边必须同一轮上线。选哪条由下一轮定，并把决定写回本节。
2. **改语义而不改形状**（例：`z` 改成"大的先画"）= 必须升 `formatVersion`，老版本读者要能明确拒绝。
3. 资源目录改名 = 改 `DESIGN_ASSET_DIRS` 一处 + 升版本 + 服务端 R12 同轮跟进。
4. **不要**在包里塞"下一轮才用得到的东西"。R10 只写 R01/R02 定义过的键。

---

## 9. 错误码总表（校验器实际发出的每一个码）

格式恒为 `[CODE] 路径: 中文说明`；机器判断请用 `result.codes`，**不要 parse 中文**。
★新增码必须同时加进本表与一条测试（`fx749` ㉖ 会检查本表里出现的码都在实现里存在）。

**入参与清单**：`PKG_NOT_UNZIPPED`、`PKG_MISSING`、`ENTRIES_INVALID`、`ENTRIES_MISSING`、`ENTRY_PATH_UNSAFE`、`ENTRY_REQUIRED_MISSING`
**manifest**：`MANIFEST_MISSING`、`MANIFEST_UNKNOWN_KEY`、`STARTER_REF_FORBIDDEN`、`FORMAT_MISMATCH`、`FORMAT_VERSION_INVALID`、
`FORMAT_VERSION_UNSUPPORTED`（警告 `FORMAT_VERSION_NOT_LATEST`）、`ID_INVALID`、`NAME_INVALID`、`MASTER_NOT_800`、
`MODEL_UNKNOWN`、`TIMESTAMP_INVALID`、`AUTHOR_INVALID`、`THUMBNAIL_INVALID`、`THUMBNAIL_MISSING`、`STATS_MISSING`、
`STATS_COMPONENT_COUNT_MISMATCH`、`STATS_ASSET_COUNT_MISMATCH`
**design**：`DESIGN_MISSING`、`DESIGN_UNKNOWN_KEY`、`DESIGN_VERSION_UNSUPPORTED`、`COMPONENTS_NOT_ARRAY`（警告 `COMPONENTS_EMPTY`）、
`BACKGROUND_TYPE`、`BACKGROUND_UNKNOWN_KEY`、`BG_COLOR_INVALID`、`BG_OPACITY_RANGE`、`BG_ZOOM_INVALID`、
`BG_GRADIENT_TYPE`、`BG_GRADIENT_UNKNOWN_KEY`、`BG_GRADIENT_ENABLED`、`BG_GRADIENT_KIND`、`BG_GRADIENT_COLOR`、
`BG_GRADIENT_COLOR_REQUIRED`、`BG_GRADIENT_ANGLE`、`BG_GRADIENT_GLOW`、`EDITOR_GROUPS_TYPE`、`EDITOR_GROUP_TYPE`、
`EDITOR_GROUP_UNKNOWN_KEY`、`EDITOR_GROUP_ID_INVALID`、`EDITOR_GROUP_ID_DUPLICATE`、`EDITOR_GROUP_NAME_INVALID`、
`EDITOR_GROUP_MEMBERS_TYPE`、`EDITOR_GROUP_MEMBER_INVALID`、`EDITOR_GROUP_MEMBER_UNKNOWN`、
`EDITOR_GROUP_MEMBER_DUPLICATE`、`EDITOR_GROUP_Z_INVALID`、`EDITOR_GROUP_FLAG_TYPE`、`EDITOR_GUIDES_TYPE`、`EDITOR_GUIDE_TYPE`、
`EDITOR_GUIDE_UNKNOWN_KEY`、`EDITOR_GUIDE_ID_INVALID`、`EDITOR_GUIDE_ID_DUPLICATE`、
`EDITOR_GUIDE_AXIS_INVALID`、`EDITOR_GUIDE_POSITION_INVALID`、
`EDITOR_SPRITES_TYPE`、`EDITOR_SPRITE_TYPE`、`EDITOR_SPRITE_UNKNOWN_KEY`、`EDITOR_SPRITE_ID_INVALID`、
`EDITOR_SPRITE_ID_DUPLICATE`、`EDITOR_SPRITE_FLAG_TYPE`、`EDITOR_SPRITE_IMAGE_INVALID`、
`EDITOR_BACKGROUND_ELEMENTS_TYPE`、`EDITOR_BACKGROUND_ELEMENT_TYPE`、`EDITOR_BACKGROUND_ELEMENT_UNKNOWN_KEY`、
`EDITOR_BACKGROUND_ELEMENT_ID_INVALID`、`EDITOR_BACKGROUND_ELEMENT_ID_DUPLICATE`、
`EDITOR_BACKGROUND_ELEMENT_FLAG_TYPE`、`EDITOR_BACKGROUND_ELEMENT_KIND`、`EDITOR_NATIVE_DATA_LIST_TYPE`、
`EDITOR_NATIVE_DATA_TYPE`、`EDITOR_NATIVE_DATA_UNKNOWN_KEY`、`EDITOR_NATIVE_DATA_ID_INVALID`、
`EDITOR_NATIVE_DATA_ID_DUPLICATE`、`EDITOR_NATIVE_DATA_FLAG_TYPE`、`EDITOR_NATIVE_DATA_METRIC`、`EXERCISE_SEPARATOR_TYPE`、`EXERCISE_SEPARATOR_UNKNOWN_KEY`、`EXERCISE_SEPARATOR_ENABLED_INVALID`、
`EXERCISE_SEPARATOR_POSITION_INVALID`、`EXERCISE_SEPARATOR_SIZE_INVALID`、`EXERCISE_SEPARATOR_COLOR_INVALID`、
**设计时主题（CLINK-G13）**：`THEME_TYPE`、`THEME_UNKNOWN_KEY`、`THEME_ROWS`、`THEME_ROW`、`THEME_MAP`、`THEME_COLOR`、`THEME_ROLE`（`design.theme`；旧稿没有它 = 行为不变；固件 14 行主题色仍走 `publishMeta.watchThemeColor`）
**Remix 血统（CLINK-G15）**：`ORIGIN_INVALID`、`REMIX_OF_TYPE`、`REMIX_OF_UNKNOWN_KEY`、`REMIX_FACE_KEY_INVALID`、`REMIX_SOURCE_SHA_INVALID`、`REMIX_NAME_INVALID`、`REPLACED_PARTS_TYPE`、`REPLACED_PART_TYPE`、`REPLACED_PART_UNKNOWN_KEY`、`REPLACED_PART_ID_INVALID`、`REPLACED_PART_DUPLICATE`、`SOURCE_SHA_INVALID`、`ICON_SOURCE_INVALID`（`design.origin` / `remixOf` / `replacedParts` / `sourceSha` / `iconSource`；五个字段全部可选，旧稿缺省 = `origin:"made"`、行为不变；命令层的 `replacement.origin` / `replacement.part` 不是设计包校验码）
**久坐三风格（CLINK-G18）**：`MOVE_STYLES_TYPE`、`MOVE_STYLE_UNKNOWN`、`MOVE_STYLE_TYPE`、`MOVE_STYLE_UNKNOWN_KEY`、`MOVE_STYLE_FRAME_COUNT`、`MOVE_STYLE_FRAME_INVALID`、`MOVE_STYLE_SOURCE_INVALID`（`design.moveStyles`，只存用户从本机导入的 6 张合成 PNG；旧稿缺省 = 模板原样；三色层颜色键 BLOCKED，不写假键）
**配置图标 / 删除留痕（FX-1343）**：`CONFIG_ASSET_OVERRIDES_TYPE`、`CONFIG_ASSET_KEY_UNSUPPORTED`、`CONFIG_ASSET_OVERRIDE_TYPE`、
`CONFIG_ASSET_OVERRIDE_UNKNOWN_KEY`、`CONFIG_ASSET_OVERRIDE_ENABLED`、`CONFIG_ASSET_OVERRIDE_NATIVE_SIZE`、
`CONFIG_ASSET_OVERRIDE_SCALE`、`CONFIG_ASSET_REPLACEMENT_TYPE`、`CONFIG_ASSET_REPLACEMENT_UNKNOWN_KEY`、
`CONFIG_ASSET_DATA_URL_INVALID`（警告 `CONFIG_ASSET_DATA_URL_LARGE`）、`CONFIG_ASSET_SIZE_INVALID`、
`REMOVED_LAYERS_TYPE`、`REMOVED_LAYER_UNSUPPORTED`（警告 `REMOVED_LAYER_DUPLICATE`）、
**已移除组件快照（FX-1345）**：`REMOVED_COMPONENT_TYPE`、`REMOVED_COMPONENT_UNKNOWN_KEY`、
`REMOVED_COMPONENT_ID`、`REMOVED_COMPONENT_DUPLICATE`、`REMOVED_COMPONENT_BOX`
**太阳页素材（FX-1351，`style.sunPage`）**：`SUN_PAGE_TYPE`、`SUN_PAGE_UNKNOWN_KEY`、`SUN_PAGE_ICONS_TYPE`、
`SUN_PAGE_ICON_ROLE`、`SUN_PAGE_ICON_INVALID`（警告 `SUN_PAGE_ICON_LARGE`）、`SUN_PAGE_COLORS_TYPE`、
`SUN_PAGE_COLOR_INVALID`、`SUN_PAGE_CURVES_WIDTH`
**气压/潮汐页素材（FX-1352，`style.chartPage`）**：`CHART_PAGE_TYPE`、`CHART_PAGE_UNKNOWN_KEY`、
`CHART_PAGE_ICON_INVALID`（警告 `CHART_PAGE_ICON_LARGE`）、`CHART_PAGE_BAR_WIDTH`、
`CHART_PAGE_BAR_INTERVAL`、`CHART_PAGE_COLOR_INVALID`
**图表柱/线（FX-1353，`style.chartPage.assets` / `.plot`）**：`CHART_PAGE_ASSETS_TYPE`、`CHART_PAGE_ASSET_ROLE`、
`CHART_PAGE_ASSET_INVALID`、`CHART_PAGE_PLOT_TYPE`、`CHART_PAGE_PLOT_UNKNOWN_KEY`、`CHART_PAGE_PLOT_SIZE`、
`CHART_PAGE_PLOT_COLOR`
**组件**：`COMPONENT_TYPE`、`COMPONENT_UNKNOWN_KEY`、`COMPONENT_ID_INVALID`、`COMPONENT_ID_DUPLICATE`、`COMPONENT_TYPE_UNSUPPORTED`、
`BOX_MISSING`、`BOX_NOT_FINITE`、`BOX_SIZE_INVALID`（警告 `BOX_OUT_OF_MASTER`）、`COMPONENT_OPACITY_RANGE`、
`COMPONENT_ROTATION_INVALID`、`COMPONENT_FLAG_TYPE`、`COMPONENT_Z_INVALID`、`COMPONENT_OBJECT_TYPE`
**资源**：`ASSET_ID_INVALID`、`IMAGE_ASSET_MISSING`、`FONT_ASSET_MISSING`、`FONT_ASSET_EMPTY`（警告 `ASSET_UNREFERENCED`）、
`ASSET_INLINE_FORBIDDEN`（警告 `DESIGN_TOO_LARGE`）
> FX-1343 / FX-1344 的唯一豁免：`design/configAssetOverrides/<config:…>/replacement/dataUrl` 允许 PNG data URL
> （负号 / 值冒号 / 天气分隔这类**小尺寸图标**按合同存 dataUrl，编译时再落成 `studio/<folder>/00.png`）；其余任何 `data:` 仍然判红。
> 已登记键：`negative_sign_icon`、`control_negative_sign_icon`、`control_colon_icon`、
> `weather_temp_separator_icon`。`control_colon_icon` **没有**位置键；`weather_temp_separator_icon`
> 只用 fields.mjs 里既有的 `weather_temp_separator_icon_pos`。
**模式覆盖**：`MODE_OVERRIDES_TYPE`、`MODE_UNSUPPORTED`、`MODE_AOD_NOT_ALLOWED`、`MODE_BLOCK_TYPE`、
`MODE_COMPONENTS_TYPE`、`MODE_COMPONENT_ID`、`MODE_COMPONENT_UNKNOWN_ID`
**原生精灵动画（FX-1496，`design.animation`）**：`ANIMATION_INVALID`、`ANIMATION_EMPTY`、
`ANIMATION_TOO_MANY_FRAMES`、`ANIMATION_FRAME_INVALID`、`ANIMATION_DELAYS_MISMATCH`（警告同名）、
`ANIMATION_DELAY_INVALID`
> 帧的 `data:image/png;base64,…` 与 §9「资源不许内联」是**同一个豁免思路**：
> 它们不是组件资源，编译时按目标分辨率写成 `cl_animation_<NN>/00.png…`（MIP 还要过 64KB 适配）。
> 上限 44 帧、每帧 1–65535ms 只从 `editor/AnimationModel.mjs` 取，校验器不写第二套数字。
**字段状态帧（FX-1496 B5，`design.stateFrameFills`）**：`STATE_FILL_TYPE`、`STATE_FILL_UNKNOWN_KIND`、
`STATE_FILL_FRAME_COUNT`、`STATE_FILL_FRAME_INVALID`、`STATE_FILL_SOURCE_TYPE`（警告 `STATE_FILL_SOURCE_INVALID`）
> 这些帧来自**本机官方素材库**（`OfficialAssetLibrary`，从本机归档抽的位图），
> 编译时合进模板字模那条既有通道（`studio/wi_status_*` / 等级目录），所以同样是内联豁免。
> 帧数只认 `editor/StateFrames.mjs`（uv 6 / aqi 7 / sedentary 7）。
**安全**：`PROTO_POLLUTION_KEY`
---

## 10. 快速自检清单（R10 导出前照着过一遍）

- [ ] `manifest.json` / `design.json` / `preview.png` 都在，路径都是相对 + `/` 分隔
- [ ] `master` = 800×800；`model` 是 §7 表里的字面值；包内只有一个 `model`
- [ ] 每个组件有 `id`（唯一、跨保存稳定）+ `type`（§6 内）+ `box`（四个有限数字，w/h > 0）
- [ ] 所有 `imageId` / `fontId` 在 `assets/` 里都有对应文件；没有一个 base64
- [ ] `stats` 两个数与实际一致
- [ ] `modeOverrides.aod` 只在 AMOLED 机型出现，且覆盖项的 `id` 都存在
- [ ] 跑 `validateDesignPackage({manifest, design, entries})` 得 `ok: true`，`errors` 为空

---

## 11. FX-1169：位图字库、图标与 AOD（R12-c）

### 11.1 位图字库（`style.fontId`）

设计包新增一种**可选**资源：位图字库目录 `assets/fonts/<fontId>/<frame>.png`。
组件用 `style.fontId` 引用它（与 `imageId` 同属资源引用，校验器按目录前缀查文件）。

- 字库帧由**浏览器**按 800 母版坐标渲染（服务端没有字体/Canvas），服务端按
  `机型屏宽 / 800` 缩放到目标布局；`watchface_800x800` 保持母版尺寸。
- 帧序与固件一致：
  - 数字：`00.png`–`09.png`（0–9），至少 10 帧；
  - 星期：`<fontId>__week/00.png`–`06.png`（**周一起**），至少 7 帧；
  - 月份：`<fontId>__month/00.png`–`11.png`（**一月起**），至少 12 帧。
- 编译时 config 写成 `studio\<fontId>`（与 CorosLink 的 studio 字体同形），
  并把字库帧复制进**每个**布局目录的 `studio/<fontId>/`。
- 帧数不足 ⇒ 服务端回 `FONT_ASSETS_INCOMPLETE`，不生成缺字包。
- 没有 `fontId` 时继续用载体模板的 `01/02/03` 内置字模。

### 11.2 AOD（息屏）

- 只有 `display === "amoled"` 且设计含动态组件时生成 `AODconfig.txt` / `AODbg.png`；
  MIP 机型不生成。
- AOD 配置与当前表**同布局、同字库键**，颜色按 `AOD_DIM_FACTOR = 0.55` 压暗；
  `modeOverrides.aod.components` 的 `opacity` 会乘进压暗系数（0 = 息屏不显示）。
- 字库在 AOD 里使用 `<fontId>__aod/` 的压暗副本（避免固件对带色字模再染色）。
- `AODbg.png` 是 `background.png` 的 0.55 压暗版本；`AODconfig.txt` 里
  `[background_icon]=AODbg.png`、`[bg_color]=0x000000`。

### 11.3 图标与混排

- `number` / `heartRate` / `battery` 的 `showIcon`：预览与发布共用
  `DesignRenderIcons.mjs` 的内置几何图标；发布时浏览器把图标和烘焙元素一起
  合成进 `background.png`，固件侧不再单独生成 `control_*_icon`。
- `showUnit` 仍未接通（单位是独立精灵），发布时会明确警告。
- 烘焙组件（text/image/shape）继续由浏览器合成进背景，动态组件写 config ——
  这就是「烘焙 + 动态」的混排实现，不依赖服务端字体。

### 11.4 FX-1170：实测时间槽 / 逐语言标签 / 12 帧电量 / AOD 编辑

- **时间槽不再按盒宽均分**：服务端从设计包字库（或底包 `01/02/03`）读字形帧的
  实测宽高，按 `槽位 = 数字帧最大宽` 居中排；config 写的是真实像素坐标。
  字库帧仍是 800 母版，服务端按 `机型屏宽 / 800` 缩放后再排。
- **星期/月份逐语言字库**：浏览器生成
  `<fontId>__week_<language>/`（7 帧）与 `<fontId>__month_<language>/`（12 帧），
  语言前缀与 `DATE_LANGS` 同序；另留 `<fontId>__week/`、`<fontId>__month/` 兜底。
  服务端逐语言写 `[<language>_date_week_font]` / `[<language>_date_month_font]`。
- **12 帧电量图标**：`<fontId>__battery/00.png`–`11.png`（00 充电 / 01 空 /
  02–11 = 10%–100%）。服务端写 `[battery_icon_dir]=studio\<fontId>__battery` +
  `[battery_icon_pos]`；电量组件即使没选字体也会自动补 `fontId`，保证图标随包走。
  `showPercent:true` 时百分比数字排在图标右侧。
- **冒号 / AM-PM / 单位**：这些是静态附加物，发布时由浏览器画进 `background.png`；
  预览与表上使用同一个绘制函数（`DesignRenderExtras` 的 `drawDesignExtras`）。
- **AOD 独立编辑**：编辑器工具栏的月亮按钮进入 AOD 模式；属性面板可逐元素设置
  “息屏显示 / 息屏亮度”。数据写 `design.modeOverrides.aod.components[].{visible,opacity}`，
  服务端生成 AODconfig 时按绝对 opacity 乘 0.55；预览按同一份覆盖压暗。
  AOD 覆盖允许所有设计；MIP 只是提示“表上不显示”，`MODE_AOD_NOT_ALLOWED` 是 warning，不是硬闸；编译时 MIP 不生成 AODconfig/AODbg。

