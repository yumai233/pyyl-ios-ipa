/* ============================================================
   FX-114：表盘场景编译器（FaceScene）—— 预览系统的唯一真相源
   ------------------------------------------------------------
   为什么重写（用户原话）：「不管是在编辑器里面预览，还是详情页预览，
   实时预览肯定没办法运行，直接就是黑屏或者到处乱错位……请你完完全全地重写
   这里面的核心底层，说到底这个预览系统就是 config 文件夹加上各种图片的引用」

   ——— 旧实现为什么必然黑屏/错位（113 个真实归档实测取证）———
   ① 素材路径只按 config 字面值拼，不做递归定位。
      config 写 `[germany_date_week_font]=de_week`，而素材真实位置是
      `<res>/battery/de_week/00.png` —— 直接拼 `<res>/de_week/00.png` 永远 404。
      实测：881 / 6978 个元素因此被静默丢弃。
   ② 缺 `_pos` 也缺 `_rect` 的元素被整体丢弃。
      `control_sunrise` / `control_sunset` 只有 `_hour_rect` / `_minute_rect`
      **没有** `_rect` 本体，旧逻辑要求 `_rect` 存在才建元素 → 653 个元素凭空消失。
   ③ 图标只有 `_icon` 没有 `_icon_pos` 时丢弃（`control_colon_icon` 等 697 个）。
   ④ 素材加载失败只写 `rec.ok=false`，**画布上什么都不画**、**也不报错** →
      背景图一旦没加载出来，用户看到的就是纯黑。
   ⑤ 数字精灵目录里是 `00.png`…`09.png`（**单数字**），旧代码用
      `String(value).padStart(2,"0")` 去取 `10.png` 这种不存在的文件。
   ⑥ `rect` 型数字串被当作"单图居中"或"从左到右平铺"，与固件的
      hcenter/vcenter 语义不一致 → 位置整体漂移。

   ——— 本模块的设计（刻意不照搬 CorosLink）———
   · **纯函数**：不碰 DOM、不用 Buffer、不读文件，可在 node --test 直接跑。
   · 输入 = 归档条目清单 + 各 config 文本 + 一个 `(path) => boolean` 的存在性探针。
   · 输出 = **场景树**：一组绝对坐标的绘制指令（image / spriteText / builtinText / hand / arc）。
     浏览器只负责"照着画"，服务端也能用它做校验 —— 两端共用一套语义，不可能再错位。
   · **三级素材定位**：精确路径 → 相对分辨率目录 → 全目录递归按目录名匹配。
     这是修掉"week 素材全丢"的关键。
   · 缺素材不再静默：编译期就产出 `missingAssets` 清单，UI 可以明说"哪几张图没找到"。
   ============================================================ */

/* ---------------- 常量与语义 ---------------- */

/** 语言前缀 → 中文标签。顺序敏感：chinese_tw 必须在 chinese 之前。 */
export const LANGS = [
  { prefix: "chinese_tw", label: "繁体中文" },
  { prefix: "chinese", label: "中文" },
  { prefix: "english", label: "英文" },
  { prefix: "germany", label: "德语" },
  { prefix: "spanish", label: "西班牙语" },
  { prefix: "french", label: "法语" },
  { prefix: "japanese", label: "日语" },
  { prefix: "thai", label: "泰语" },
  { prefix: "polish", label: "波兰语" },
  { prefix: "portugal", label: "葡萄牙语" },
  { prefix: "italian", label: "意大利语" },
  { prefix: "korean", label: "韩语" },      /* FX-324f：CorosLink 12 语言表 */
  { prefix: "russian", label: "俄语" },
];

/** 预览绘制的语言优先级：简体中文优先于繁体中文（用户明确要求星期等默认显示简体）。
 *  ⚠ 与 LANGS 的**解析顺序**不同：LANGS 必须 chinese_tw 在前，否则 langOf() 会把
 *    `chinese_tw_week` 误判成 chinese 前缀（rest 变成 `_tw_week`）。
 *    但**绘制选语言**时要简体在前 —— 两套顺序分开，互不干扰。 */
const LANG_PREFERENCE = ["chinese", "chinese_tw", "english", "germany", "spanish", "french", "japanese", "thai", "polish", "portugal", "italian", "korean", "russian"];

/** 元素目录（中文标签）。match 优先，suffix 兜底。 */
export const ELEMENT_CATALOG = [
  { match: /^time_(hour|minute|second)_high/, label: "时·高位" },
  { match: /^time_hour_high/, label: "时·高位" },
  { match: /^time_hour_low/, label: "时·低位" },
  { match: /^time_minute_high/, label: "分·高位" },
  { match: /^time_minute_low/, label: "分·低位" },
  { match: /^time_second_high/, label: "秒·高位" },
  { match: /^time_second_low/, label: "秒·低位" },
  { match: /^time_(hour|minute|second)_icon$/, label: "指针" },
  { match: /^time_center/, label: "指针中心" },
  { match: /^battery_level/, label: "电量数字" },
  { match: /^control_colon/, label: "冒号" },
  { match: /^control_negative_sign/, label: "负号" },
  { match: /^control_bluetooth|^bluetooth/, label: "蓝牙图标" },
  { match: /^control_no_disturb|^no_disturb/, label: "免打扰图标" },
  { match: /^control_touch_lock|^touch_lock/, label: "锁表图标" },
  { match: /^control_sunrise/, label: "日出" },
  { match: /^control_sunset/, label: "日落" },
  { match: /^control_elevation/, label: "海拔" },
  { match: /^control_floor/, label: "楼层" },
  { match: /^control_temperature|^control_temp\b/, label: "温度" },
  { match: /^control_humid/, label: "湿度" },
  { match: /^control_uv/, label: "紫外线" },
  { match: /^control_wind/, label: "风力" },
  { match: /^control_pressure|^control_barometer/, label: "气压" },
  { match: /^control_step/, label: "步数" },
  { match: /^control_kcal/, label: "卡路里" },
  { match: /^control_hr|^heartreate|^hr_/, label: "心率" },
  { match: /^control_exercise|^exercise/, label: "运动时长" },
  { match: /^control_sedentary/, label: "久坐提醒" },
  { match: /^control_weather|^weather/, label: "天气" },
  { match: /^control_point/, label: "定位点" },
  { match: /^arc_cut/, label: "弧形裁切" },
  { suffix: "background", label: "背景" },
  { suffix: "thmb", label: "缩略图" },
  { match: /(^|_)step(_|$)/, label: "步数" },
  { match: /(^|_)kcal(_|$)/, label: "卡路里" },
  { match: /_week/, label: "星期" },
  { match: /_month/, label: "月份" },
  { match: /_day/, label: "日期" },
  { match: /am_pm|^am_icon|^pm_icon|^ampm/, label: "上/下午" },
  { match: /colon/, label: "冒号" },
  { match: /slash/, label: "斜杠" },
];

/** 语言/日期部分后缀（用于生成 "英文·日期" 这样的标签） */
const PART_LABEL = { _month: "月份", _week: "星期", _day: "日期" };

/** 互斥控件槽（control 组件）的中文标签，与编辑器 CONTROL_SLOT_LABEL 同步。
 *  用于"控件:日出（点击切换）"这类预览提示，以及组件清单。 */
export const CONTROL_WIDGET_LABEL = {
  step: "步数", hr: "心率", kcal: "千卡", floor: "楼层", elevation: "海拔",
  sunrise: "日出", sunset: "日落", exercise: "运动", temperature: "温度",
  humidity: "湿度", uv: "紫外线", wind: "风力", pressure: "气压",
  weather: "天气", distance: "距离", speed: "速度",
};

export function langOf(key) {
  const hit = LANGS.find((l) => String(key).startsWith(l.prefix));
  return hit || null;
}
/** 去掉语言前缀后的主体（"english_date_week" → "date_week"） */
export function baseOf(key) {
  const lang = langOf(key);
  return lang ? String(key).slice(lang.prefix.length) : String(key);
}
export function labelFor(key) {
  const lang = langOf(key);
  const rest = baseOf(key);
  const hit = ELEMENT_CATALOG.find((c) => c.match?.test(rest)) || ELEMENT_CATALOG.find((c) => c.suffix && rest.includes(c.suffix));
  const part = Object.keys(PART_LABEL).find((p) => rest.includes(p));
  const body = hit?.label || (part ? PART_LABEL[part] : "本地化");
  return lang ? `${lang.label}·${body}` : body;
}

/** 内置固件字号（"02"/"03"/"01A"…）：归档里没有对应精灵目录，需按尺寸近似绘制 */
export const isBuiltinFontRef = (v) => /^[0-9]{1,2}[A-Z]?$/.test(String(v ?? "").trim());

/** 内置字号 → 相对于表盘边长的比例（FX-114 实测标定，见 test/fx114-scene.test.mjs） */
export const BUILTIN_FONT_SCALE = {
  "01": 0.118,   // 时间大数字（390 屏实测墨迹高约 46px）
  "01A": 0.100,
  "02": 0.072,   // 运动数据行
  "03": 0.059,   // 日期/月份
  "04": 0.090,
};
export const builtinFontSize = (ref, side) => Math.max(6, Math.round((BUILTIN_FONT_SCALE[String(ref).trim()] || 0.07) * side));

/** config 里的路径分隔符是 `\`，统一成 `/` 并去掉前导 `./` */
export const normalizePath = (v) => String(v ?? "").trim().replace(/\\/g, "/").replace(/^\.?\//, "");
/** 是否像"一个图片文件" */
export const looksLikeImage = (v) => typeof v === "string" && /\.(png|jpg|jpeg|webp|bmp)$/i.test(String(v).trim());

/* ---------------- config 解析 ---------------- */

/** 与上游 `parseWatchfaceConfigText` 同一条正则：允许 `=` 两侧空白、去掉值尾空白。 */
const KEY_LINE = /^\s*\[([^\]]+)\]\s*=\s*(.*?)\s*$/;

/** 逐行解析（注释/垃圾行原样保留在 lines 里，供编辑器回写）。
 *
 * ⚠ 2026-10-25 对齐 CorosLink 0.1.63：`parseWatchfaceConfigText` 是**后出现者覆盖**
 *   （`entries[key] = value`），本项目此前取**第一条**。真实归档里有 104 份 config
 *   的重复键值不同（例如 `weather_icon_pos` 先 `{280,128}` 后空、`chinese_date_week_rect`
 *   先 `{0,0,1,35}` 后真实矩形）——取第一条会把表盘画到左上角或在已关掉的元素上
 *   凭空画图标。这里改成与上游一致的 last-wins（`lines` 仍原样保留，回写不受影响）。 */
export function parseConfigLines(text) {
  const lines = String(text ?? "").split(/\r?\n/).map((raw) => {
    const m = KEY_LINE.exec(raw);
    return m ? { raw, key: m[1], value: m[2] } : { raw, key: null, value: null };
  });
  const values = new Map();
  for (const l of lines) if (l.key) values.set(l.key, l.value);
  return { lines, values };
}

/** `{x,y}` */
export function parsePos(raw) {
  const m = /^\{\s*(-?\d+)\s*,\s*(-?\d+)\s*\}$/.exec(String(raw ?? "").trim());
  return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
}
/** `{x0,y0,x1,y1[,flags]}` —— x1/y1 是**边界**不是宽高（CorosLink 源注释佐证） */
export function parseRect(raw) {
  const m = /^\{\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*(?:,\s*([^}]*?)\s*)?\}$/.exec(String(raw ?? "").trim());
  if (!m) return null;
  return {
    x0: Number(m[1]), y0: Number(m[2]), x1: Number(m[3]), y1: Number(m[4]),
    align: (m[5] || "").split(/[|,\s]+/).map((s) => s.trim()).filter(Boolean),
  };
}
/**
 * `{cx,cy,rx,ry,start,end,width,background}`
 *
 * ⚠ 上游 CorosLink `parseKcalProgressArc()` 对第 8 个字段的命名是 **background**
 * （`Number(match[8]) === 1`），不是 enabled：它只决定这一笔画"剩余轨道"
 * （background=1，从当前进度画到 end）还是"已完成部分"（0，从 start 画到当前进度）。
 * 弧线本身**存在即启用**（再要求 rx/ry/width > 0），不存在第 8 位 == 1 才画的规则。
 * 旧实现把它当 enabled 且要求 === 1 ⇒ 只画背景轨道、把正常进度弧整条丢掉。
 */
export function parseArc(raw) {
  const m = /^\{\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*\}$/.exec(String(raw ?? "").trim());
  if (!m) return null;
  const n = m.slice(1).map(Number);
  return { cx: n[0], cy: n[1], rx: n[2], ry: n[3], start: n[4], end: n[5], width: n[6], background: n[7] === 1 };
}
/**
 * 0xRRGGBB → #rrggbb
 *
 * ⚠ FX-114 实测坑：真实 config 里 `[bg_color]=0x00000` —— **5 位**（前导 0 被省），
 * 严格 6 位正则会把黑色判成"无效颜色"，于是预览底色直接掉到兜底色。
 * 这里按"右侧补零到 6 位"处理（0x00000 = 0x000000 = 黑），同时仍接受裸 6 位 hex。
 */
export function parseColor(raw) {
  const t = String(raw ?? "").trim();
  const m = /^0x([0-9a-f]{1,8})$/i.exec(t);
  if (m) {
    const h = m[1].toLowerCase().padStart(6, "0").slice(-6);
    return `#${h}`;
  }
  if (/^[0-9a-f]{6}$/i.test(t)) return `#${t.toLowerCase()}`;
  return "";
}

/* ---------------- 素材定位（修掉"week 全丢"的核心） ---------------- */

/**
 * 素材索引：把归档条目整理成可按"目录名"快速定位的结构。
 *
 * ⚠ FX-114 实测坑：一个包里常同时存在多个分辨率目录（如 `watchface_800x800` +
 * `watchface_240x240`），而 `icon/step.png` 这类公共图标**只被打进其中一个**。
 * 实测 143 处属于"本目录没有、兄弟分辨率目录里有"——旧实现直接判丢失。
 * 因此索引额外记录 `sibling`：兄弟分辨率目录 → 该目录下的相对路径 → 解析尺寸，
 * 供 resolveAsset 做**跨目录回退**（绘制时按边长比例缩放，视觉上等价）。
 *
 * @param {Array<{name:string}>} entries 归档条目（相对路径）
 * @param {string} resDir 本分辨率目录名，如 `watchface_390x390`
 */
export function buildAssetIndex(entries, resDir) {
  const prefix = `${resDir}/`;
  const exact = new Set();                  // 完整相对路径（不含 resDir 前缀）
  const byDirName = new Map();              // 目录名 → 该目录文件列表（相对 resDir 的完整子路径）
  const dirs = new Set();                   // 全部目录（相对 resDir）
  const sibling = new Map();                // 其它分辨率目录 → Set(相对该目录的路径)
  const allResDirs = new Set();             // 包里全部 watchface_* 目录
  for (const e of entries || []) {
    const name = typeof e === "string" ? e : e?.name;
    if (!name || name.endsWith("/")) continue;
    const other = /^(watchface_\d+x\d+)\/(.+)$/.exec(name);
    if (!other) continue;
    allResDirs.add(other[1]);
    if (!name.startsWith(prefix)) {
      if (!sibling.has(other[1])) sibling.set(other[1], new Set());
      sibling.get(other[1]).add(other[2]);
      continue;
    }
    /* ⚠ 目录名可能含中文（如 "禁止显示step"）与 `#`，一律保留原样 */
    const rel = name.slice(prefix.length);
    exact.add(rel);
    const parts = rel.split("/");
    parts.pop();
    let cur = "";
    for (const seg of parts) { cur = cur ? `${cur}/${seg}` : seg; dirs.add(cur); }
    const dir = parts.join("/");
    const dname = parts[parts.length - 1];
    if (dname) {
      if (!byDirName.has(dname)) byDirName.set(dname, []);
      byDirName.get(dname).push(rel);
    }
    if (dir) {
      if (!byDirName.has(dir)) byDirName.set(dir, []);
      byDirName.get(dir).push(rel);
    }
  }
  /* 目录名 → 目录内按文件排序的清单（供数字精灵按位取图） */
  const filesIn = new Map();
  for (const [k, list] of byDirName) filesIn.set(k, [...new Set(list)].sort());
  return { resDir, exact, dirs, byDirName, filesIn, sibling, allResDirs: [...allResDirs] };
}

/** 从一组候选里挑出"数字精灵"文件（00.png / 06.png …）；找不到就返回全部图片 */
export function spriteFilesOf(index, dirRef) {
  const key = normalizePath(dirRef).replace(/\/$/, "");
  if (!key) return [];
  let list = index.filesIn.get(key);
  /* 直接命中失败 → 用"目录名"在全树里找（这是 week 素材得救的地方） */
  if (!list) {
    const leaf = key.split("/").pop();
    list = index.filesIn.get(leaf);
  }
  if (!list) return [];
  const imgs = list.filter((p) => /\.(png|jpg|jpeg|webp)$/i.test(p));
  const numbered = imgs.filter((p) => /(^|\/)(\d{1,2})\.png$/i.test(p));
  return (numbered.length ? numbered : imgs).slice();
}

/**
 * 精灵目录 → **可直接 fetch 的完整路径数组**（带 `resDir` 前缀），并附带跨目录缩放系数。
 * 数组上挂了 `scale` 属性（JS 数组可挂属性），调用方无感。
 */
export function spritePathsOf(index, dirRef) {
  const raw = normalizePath(dirRef);
  if (!raw) return [];
  let list = spriteFilesOf(index, raw);
  let dir = index.resDir, scale = 1;
  if (!list.length) {
    /* 本目录没有 → 去兄弟分辨率目录找同名目录（实测 143 处属于这种情况） */
    const leaf = raw.replace(/\/$/, "");
    for (const [sibDir, set] of index.sibling) {
      const hit = [...set].filter((p) => /\.(png|jpg|jpeg|webp)$/i.test(p) && /(^|\/)(\d{1,2})\.png$/i.test(p)
        && (p.startsWith(leaf) || p.includes(`/${leaf}/`)));
      if (hit.length) { list = hit.sort(); dir = sibDir; scale = scaleBetween(index, sibDir, index.resDir); break; }
    }
  }
  if (!list.length) return [];
  const out = list.map((p) => `${dir}/${p}`);
  out.scale = scale;
  out.dir = dir;
  return out;
}

/**
 * 三级素材定位：返回 `{path, scale, source}` 或 null。
 *   path   —— **可直接拿去 fetch 的完整归档路径**（含 resDir 前缀）
 *   scale  —— 跨分辨率回退时的缩放系数（同目录命中恒为 1）
 *   source —— "exact" | "dir" | "sibling"，供 UI 说明"这张是从别的分辨率借的"
 *
 * ① 字面精确  ② 相对分辨率目录（含目录名递归）  ③ 兄弟分辨率目录回退
 */
export function resolveAsset(index, ref, hint = {}) {
  const raw = normalizePath(ref);
  if (!raw) return null;
  const wrap = (rel, scale = 1, source = "exact") => ({ path: `${index.resDir}/${rel}`, rel, scale, source });

  /* ① 完整相对路径已存在 */
  if (index.exact.has(raw)) {
    const base = index.resDir;
    return wrap(raw, scaleBetween(index, base, index.resDir));
  }
  /* ② 当作"目录引用"（`studio\current_cl_hh_xxx` / `de_week` / `icon`） */
  const files = spriteFilesOf(index, raw);
  if (files.length) return wrap(files[0]);
  /* ③ 末级是文件名 → 在全树里按文件名找 */
  const leaf = raw.split("/").pop();
  if (/\.(png|jpg|jpeg|webp)$/i.test(leaf)) {
    for (const [, list] of index.filesIn) {
      const hit = list.find((p) => p.split("/").pop() === leaf);
      if (hit) return wrap(hit);
    }
    /* ④ 兄弟分辨率目录回退（`icon\step.png` 只在 240 目录里时） */
    for (const [sibDir, set] of index.sibling) {
      if (!set.has(raw)) continue;
      return { path: `${sibDir}/${raw}`, rel: raw, scale: scaleBetween(index, sibDir, index.resDir), source: "sibling" };
    }
    /* ⑤ 兄弟目录里按"目录名/文件名"松散匹配（路径前缀不同但同名） */
    for (const [sibDir, set] of index.sibling) {
      for (const p of set) {
        if (p.split("/").pop() !== leaf) continue;
        return { path: `${sibDir}/${p}`, rel: p, scale: scaleBetween(index, sibDir, index.resDir), source: "sibling" };
      }
    }
  }
  return null;
}

/** 兄弟目录 → 本目录的尺寸比（拿去缩放借来的素材）。解析不出尺寸时按 1 处理。 */
function scaleBetween(index, fromDir, toDir) {
  if (fromDir === toDir) return 1;
  const dim = (d) => {
    const m = /^watchface_(\d+)x(\d+)$/.exec(d);
    return m ? Number(m[1]) : 0;
  };
  const f = dim(fromDir), t = dim(toDir);
  return f > 0 && t > 0 ? t / f : 1;
}

/* ---------------- 样例值（预览用；实时渲染时由调用方覆盖） ---------------- */

export const SAMPLE = {
  hour: 10, minute: 8, second: 56,
  day: 21, month: 9, weekday: 1,
  battery: 80, steps: 12345, kcal: 350, hr: 96,
  floors: 12, elevation: 350, temperature: 26, distance: 3200,
  exerciseHour: 1, exerciseMinute: 25,
  sunriseHour: 6, sunriseMinute: 12, sunsetHour: 18, sunsetMinute: 24,
  weather: 26,
  /* FX-236(B3) */ temperatureMin: 12, temperatureMax: 24,
  /* FX-237：原生数据目录组件样例（CorosLink watchfaceNativeCatalog 同构） */
  year: 2026, wind: 14, rainfall: 35, humidity: 62, uv: 4, baro: 1013,
  weekTl: 420, todayRun: 12, todayBike: 12, todaySwim: 12, todayElev: 240,
  weekRun: 45, weekBike: 45, weekSwim: 45, weekElev: 1200,
  stamina: 82, stress: 28, sleepScore: 86, sunAngle: 36, moonPercent: 72,
};

/** 数字串宽度比例（内置字号）：见 BUILTIN_FONT_SCALE 的推导 */
function digitsOf(v, width = 2) {
  const s = String(Math.abs(Math.trunc(Number(v) || 0)));
  return s.padStart(width, "0").slice(-width);
}

/* FX-266⑤：状态图标目录（`X_icon_dir`）原先恒取目录首帧（00.png）——电量条永远显示 0% 那一帧。
   现按当前状态值在帧序列里选对应帧。仅对语义明确为「0~100 比值」的元素生效：
   电量 / 体力 / 压力 / 睡眠分 / 月相 / 日照角度；其余（步数目标环、未知自定义目录等）
   保持"取首帧"原行为，避免动到尚未确认的帧约定。 */
const DIR_FRAME_RATIO = [
  [/battery|电量/, "battery"], [/stamina|体力/, "stamina"], [/stress|压力/, "stress"],
  [/sleep|睡眠/, "sleepScore"], [/moon|月相/, "moonPercent"], [/sun_angle|sunangle|日照/, "sunAngle"],
];
function pickDirFrame(base, frames, S) {
  if (!frames || frames.length <= 1) return null;
  const b = String(base || "");
  const hit = DIR_FRAME_RATIO.find(([re]) => re.test(b));
  if (!hit) return null;
  const pct = Math.min(100, Math.max(0, Number(S?.[hit[1]]) || 0));
  let idx;
  if (hit[1] === "battery") {
    /* CorosLink 0.1.63 watchfaceBatteryStates：12 帧是固件顺序
       00=充电、01=0%、02=10% … 11=100%；其它帧数按 10 档近似。
       旧实现统一 round(pct/100*(n-1)) → 0% 会画成"充电"帧。 */
    if (frames.length === 12) idx = 1 + Math.floor(pct / 10);
    else {
      const levels = Math.max(1, Math.min(10, frames.length));
      idx = Math.min(levels - 1, Math.floor((pct / 100) * levels));
    }
  } else {
    idx = Math.round((pct / 100) * (frames.length - 1));
  }
  return { rel: frames[Math.min(frames.length - 1, Math.max(0, idx))], from: hit[1], ratio: pct, frames: frames.length };
}

/**
 * `rect_controlN_pos` —— control 组件子元素的坐标系原点。
 *
 * CorosLink 0.1.63（watchfaceStudio.ts:9866 / 10033）把**每一个** `control_*`
 * 子元素的 `_icon_pos` / `_rect` 都加上这个原点；本项目此前完全忽略。
 * 实测 5,164 份 config 带该键，其中 443 份原点非零（390 档常见 `{6,0}`，
 * 800 档 `{12,0}` / `{13,0}`）—— 忽略原点会让整个 control 控件相对正确位置
 * 左移/上移 6~13px。原点为 0 时行为不变。
 */
function controlOriginOf(V) {
  for (const key of V.keys()) {
    if (!/^rect_control\d+_pos$/.test(key)) continue;
    const p = parsePos(V.get(key));
    return p || { x: 0, y: 0 };
  }
  return { x: 0, y: 0 };
}
const isControlChild = (base) => /^control_/.test(String(base || ""));
function offsetRect(r, dx, dy) {
  if (!r || (!dx && !dy)) return r;
  return { ...r, x0: r.x0 + dx, y0: r.y0 + dy, x1: r.x1 + dx, y1: r.y1 + dy };
}
function offsetRects(rects, dx, dy) {
  if (!rects || (!dx && !dy)) return rects;
  return {
    main: offsetRect(rects.main, dx, dy),
    pieces: rects.pieces ? rects.pieces.map((p) => ({ ...p, rect: offsetRect(p.rect, dx, dy) })) : rects.pieces,
  };
}

/* ---------------- 场景编译 ---------------- */

/**
 * 把一份 config 编译成场景树。
 * @param {object} p
 * @param {string} p.resDir      分辨率目录名（watchface_390x390）
 * @param {number} p.width       逻辑宽
 * @param {number} p.height      逻辑高
 * @param {string} p.configText  config.txt / AODconfig.txt 全文
 * @param {string} p.configFile  "config.txt" | "AODconfig.txt"
 * @param {object} p.index       buildAssetIndex 产物
 * @param {object} [p.sample]    样例值覆盖（默认 SAMPLE）
 * @returns {{items:Array, missing:Array, warnings:Array, stats:object}}
 */
export function compileScene({ resDir, width, height, configText, configFile = "config.txt", index, sample, lang = "" }) {
  const S = { ...SAMPLE, ...(sample || {}) };
  const { values: V } = parseConfigLines(configText);
  const has = (k) => V.has(k);
  const get = (k) => String(V.get(k) ?? "");
  const controlOrigin = controlOriginOf(V);
  const items = [];
  const missing = [];
  const warnings = [];

  /* 语言选择：同一个"日期/星期"有多语言版本，同时画会全部叠在一起。
     策略：优先中文系 → 英文 → 其余，只画一个（与手表实际行为一致：手表只显示当前语言）。 */
  const preferredLang = "chinese";

  /* —— 预处理：收集所有 *_font / *_icon 引用，判断哪个语言族该被画 —— */
  const langGroups = new Map();  // 前缀 → keys
  for (const key of V.keys()) {
    const m = /^(?:time|control)?_?([a-z_]+)_(?:date|time)_/.exec(key);
    const lang = langOf(key);
    if (lang) {
      if (!langGroups.has(lang.prefix)) langGroups.set(lang.prefix, new Set());
      langGroups.get(lang.prefix).add(key);
    }
    void m;
  }
  /* FX-492：允许**预览**指定要绘制的语言（只加参数，不改默认行为）。
     不传 `lang` 时行为与从前逐字一致：按 LANG_PREFERENCE 挑第一个现存语言。
     传了但该语言在这份 config 里根本没有日期表 ⇒ **回落到原逻辑**（不硬造、不报错），
     这样「全语言预览」切到某个包里不存在的语言时，画面仍然有东西可看。 */
  const wantLang = String(lang || "");
  const chosenLang = (wantLang && langGroups.has(wantLang))
    ? wantLang
    : ([...langGroups.keys()].sort((a, b) => {
      const order = LANG_PREFERENCE;
      return order.indexOf(a) - order.indexOf(b);
    })[0] || null);
  void preferredLang;

  /** 每个"元素"（语言前缀之后的主体，如 `date_week_font`）选出要绘制的语言变体。
   *  规则：优先 chosenLang；若该元素没有 chosenLang 变体，则取"语言优先级最高"的现存变体。
   *  这样：① 中/英/德日期不会全部叠在一起；② 手表只显示一种语言；
   *  ③ 若表盘只提供 `chinese_date_*`（简体）而预览默认目标是 chinese（简体），
   *     仍会绘制简体星期/日期；若只提供 `chinese_tw_date_*`（繁体）则回退绘制繁体 —— 不会因
   *     "语言前缀不匹配"把整组元素丢弃（FX-155 实机反馈："星期必须引用中文路径下的星期图标"）。
   *     FX-164：默认目标由 chinese_tw 改为 chinese（用户要求星期等默认走简体中文）。 */
  const langRank = (p) => { const i = LANG_PREFERENCE.indexOf(p); return i < 0 ? 999 : i; };
  const elementSel = new Map();
  for (const key of V.keys()) {
    const lang = langOf(key);
    if (!lang) continue;
    const eb = key.slice(lang.prefix.length);
    const cur = elementSel.get(eb);
    if (cur == null) { elementSel.set(eb, lang.prefix); continue; }
    const newIsChosen = lang.prefix === chosenLang;
    const curIsChosen = cur === chosenLang;
    if (newIsChosen && !curIsChosen) elementSel.set(eb, lang.prefix);
    else if (newIsChosen === curIsChosen && langRank(lang.prefix) < langRank(cur)) elementSel.set(eb, lang.prefix);
  }

  /** 该键是否因"语言不匹配"而被跳过（按元素选出的语言变体判断，不再是整族一刀切） */
  const langSkipped = (key) => {
    const lang = langOf(key);
    if (!lang) return false;
    return elementSel.get(key.slice(lang.prefix.length)) !== lang.prefix;
  };

  /* —— ① 背景 —— */
  if (has("background_icon")) {
    const asset = resolveAsset(index, get("background_icon"), { prefer: "background" });
    const pos = parsePos(get("background_icon_pos")) || { x: 0, y: 0 };
    if (asset) {
      items.push({ kind: "image", role: "background", path: asset.path, scale: asset.scale, source: asset.source, x: pos.x, y: pos.y, label: "背景" });
    } else if (get("background_icon").trim()) {
      missing.push({ key: "background_icon", ref: get("background_icon"), why: "背景图未找到" });
    }
  }
  if (has("bg_color")) {
    const c = parseColor(get("bg_color"));
    if (c) items.unshift({ kind: "fill", role: "bgColor", color: c, label: "底色" });
  }

  /* —— ⑤b 判定：温度区间是否"两个读数都在" ——
     上游 nativeData.minMaxTemperatureRun 只在 min 与 max **都启用**时才折叠成一个读数；
     只有一个时，那一个要按**普通数字层**画在自己的 rect 上。
     （旧实现无条件把这两个 _font 键跳过 → 只启用最低或只启用最高时，整层在预览里凭空消失。） */
  const tempRangeMerged = Boolean(
    parseRect(get("weather_temp_min_rect")) && parseRect(get("weather_temp_max_rect"))
    && get("weather_temp_min_font").trim() && get("weather_temp_max_font").trim()
  );

  /** 时间数字的绘制参数（供冒号定位用）：与 ④ 的 sprite-first 判据保持一致。 */
  const digitSpecOf = (base) => {
    const pos = parsePos(get(`${base}_pos`));
    const raw = get(`${base}_font`).trim();
    if (!pos || !raw) return null;
    const sprites = spritePathsOf(index, raw);
    if (sprites.length) return { kind: "sprite", sprites, scale: sprites.scale, x: pos.x, y: pos.y, base };
    if (isBuiltinFontRef(raw)) return { kind: "builtin", fontSize: builtinFontSize(raw, Math.max(width, height)), x: pos.x, y: pos.y, base };
    return null;
  };

  /* —— ② 图标类（image）：`X_icon` + `X_icon_pos`；FX-237 增加状态表目录键 `X_icon_dir` —— */
  for (const key of V.keys()) {
    const isDirIcon = key.endsWith("_icon_dir");
    if (!isDirIcon && (!key.endsWith("_icon") || key.endsWith("_icon_pos"))) continue;
    if (key === "background_icon" || key === "watchface_thmb_icon") continue;
    /* FX-236(B3)：温度区间的分隔符 / 单位° 由 ⑤b tempRange 统一连排绘制，不进普通图标循环，
       否则会在推导位置多画一份（CorosLink nativeHasIcon 同样排除 weather_temp*）。
       FX-325a：只有"两个读数都在"时才交给 tempRange；单独一个时 ° 要照常画出来。
       分隔符则**一直**不由本循环画 —— 上游只合并读取时才画分隔符，单读数时把它删掉。 */
    if (key === "weather_temp_separator_icon") continue;
    if (tempRangeMerged && key === "weather_temp_max_min_dgree_icon") continue;
    if (langSkipped(key)) continue;
    const raw = get(key).trim();
    if (!raw) continue;                                   // 空值 = 该元素不启用，正常
    const base = isDirIcon ? key.replace(/_icon_dir$/, "") : key.replace(/_icon$/, "");
    /* ⚠ 2026-10-25（CorosLink 0.1.63）：`control_colon_icon` / `control_point_icon`
       是 **control 数值内部的分隔符**（日出 06:12、气压 1013.2），不是时间冒号。
       旧实现把它俩当普通图标、按 time_hour_low/time_minute_high 中点推导位置，
       实测 4,681 份只有 control_colon 的 config 会在时间数字上凭空多一个冒号，
       且 x 落在小时数字内部（见下方 timeColon）。这里不再单独绘制，
       只在 control 的 hour/minute 分段之间使用。 */
    if (key === "control_colon_icon" || key === "control_point_icon") continue;
    /* 时间冒号：上游只在 `colon_icon` 存在且四个时间数字都有 pos 时画，
       位置 = 小时个位右缘与分钟十位左缘的中点（需要图片实际宽度，绘制时算）。 */
    if (base === "colon" && !parsePos(get("colon_icon_pos"))) {
      const asset = resolveAsset(index, raw);
      if (!asset) { missing.push({ key, ref: raw, why: "冒号图未找到" }); continue; }
      const hourLow = digitSpecOf("time_hour_low");
      const minuteHigh = digitSpecOf("time_minute_high");
      if (!hourLow || !minuteHigh) continue;
      items.push({ kind: "timeColon", role: "icon", path: asset.path, scale: asset.scale, label: "冒号", key, hourLow, minuteHigh });
      continue;
    }
    /* FX-155：负号（control_negative_sign）只在关联字段为负值时出现（海拔/温度/天气）。
       以往无条件画在第一个 rect 左侧 → 预览里凭空多一条"横线"（用户实机反馈：
       "电池左边的 icon 变成横线"）。正值预览不画负号。 */
    if (base === "control_negative_sign") {
      const neg = (S.elevation < 0) || (S.temperature < 0) || (S.weather < 0);
      if (!neg) continue;
    }
    /* ⚠ 坐标键名未必是 `${base}_icon_pos`：CorosLink / studio 生成的表盘里
       `am_icon` / `pm_icon` 的坐标键是**共享的** `am_pm_icon_pos`（实测 coros-archive-6d94d44740751f7f）。
       只认 `${base}_icon_pos` 会把这类包的两个图标全判成"无坐标"。 */
    const posAliases = [
      `${base}_icon_pos`,
      `${base}_pos`,
      base === "am" || base === "pm" ? "am_pm_icon_pos" : null,
    ].filter(Boolean);
    let pos = null, posKey = "";
    for (const cand of posAliases) {
      const p = parsePos(get(cand));
      if (p) { pos = p; posKey = cand; break; }
    }
    void posKey;
    if (!pos) {
      /* ⚠ 旧实现这里直接丢弃 → 冒号/负号/蓝牙图标全没（实测 650 处）。
         这些键在 config 里**确实没有坐标**（`control_colon_icon` / `control_negative_sign_icon`
         只在文件头部出现一次，全表共用）。正确做法不是丢弃，而是**按关联字段推导位置**：
           · colon / negative_sign → 挂在时间数字之间（用 time_hour_low / time_minute_high 的锚点夹出中点）
           · 蓝牙/免打扰/锁表     → 无关联字段时退到"角落状态栏"，由 UI 层决定是否显示
         这里统一产出 anchor:"derived" 的项，并带上推导依据，绘制层照做即可。 */
      const derived = deriveIconAnchor(base, V, width, height);
      let asset = resolveAsset(index, raw);
      /* FX-266⑤：状态目录图标按当前状态值选帧（仅已映射语义的元素） */
      let dirFrame = null;
      if (asset && isDirIcon) { dirFrame = pickDirFrame(base, [...spriteFilesOf(index, raw)].sort(), S); if (dirFrame) asset = { ...asset, rel: dirFrame.rel, path: `${index.resDir}/${dirFrame.rel}` }; }
      if (!asset) { missing.push({ key, ref: raw, why: "图标未找到" }); continue; }
      if (!derived) {
        /* 真的推不出来 → 明确记 warning，UI 上会告诉用户"这个图标没找到位置" */
        warnings.push({ key, why: "有图标但既无 `_icon_pos` 也无法推导位置，已跳过" });
        continue;
      }
      items.push({
        kind: "image", role: "icon", anchor: "derived", derivedFrom: derived.from,
        path: asset.path, scale: asset.scale, source: asset.source,
        x: derived.x, y: derived.y, label: labelFor(base), key,
        ...(base === "am" ? { ampm: "am" } : base === "pm" ? { ampm: "pm" } : {}),
        ...(dirFrame ? { frameFrom: dirFrame.from, frameRatio: dirFrame.ratio, frameCount: dirFrame.frames } : {}),
      });
      continue;
    }
    let asset2 = resolveAsset(index, raw);
    let frame2 = null;
    if (asset2 && isDirIcon) { frame2 = pickDirFrame(base, [...spriteFilesOf(index, raw)].sort(), S); if (frame2) asset2 = { ...asset2, rel: frame2.rel, path: `${index.resDir}/${frame2.rel}` }; }
    /* control 组件子元素坐标相对 `rect_controlN_pos`（CorosLink 9866/9944）。
       原点为零时 x/y 不变，因此对绝大多数包行为不变。 */
    const cx = isControlChild(base) ? pos.x + controlOrigin.x : pos.x;
    const cy = isControlChild(base) ? pos.y + controlOrigin.y : pos.y;
    if (asset2) items.push({ kind: "image", role: "icon", path: asset2.path, scale: asset2.scale, source: asset2.source, x: cx, y: cy, label: labelFor(base), key,
      ...(base === "am" ? { ampm: "am" } : base === "pm" ? { ampm: "pm" } : {}),
      ...(frame2 ? { frameFrom: frame2.from, frameRatio: frame2.ratio, frameCount: frame2.frames } : {}) });
    else missing.push({ key, ref: raw, why: "图标未找到" });
  }

  /* —— ③ 指针 / 中心 —— */
  const center = parsePos(get("time_center_pos"));
  for (const hk of ["time_hour_icon", "time_minute_icon", "time_second_icon"]) {
    const raw = get(hk).trim();
    if (!looksLikeImage(raw)) continue;
    const asset = resolveAsset(index, raw);
    if (!asset) { missing.push({ key: hk, ref: raw, why: "指针图未找到" }); continue; }
    items.push({
      kind: "hand", role: "hand", path: asset.path, scale: asset.scale,
      center: center || { x: width / 2, y: height / 2 },
      handKey: hk, label: { time_hour_icon: "时针", time_minute_icon: "分针", time_second_icon: "秒针" }[hk],
    });
  }
  if (has("time_center_polygon_icon2") && get("time_center_polygon_icon2").trim()) {
    const asset = resolveAsset(index, get("time_center_polygon_icon2"));
    if (asset) items.push({ kind: "image", role: "center", path: asset.path, scale: asset.scale, x: center?.x ?? 0, y: center?.y ?? 0, anchor: "center", label: "指针中心", key: "time_center_polygon_icon2" });
  }

  /* —— ④ 数字位（`X_font` + `X_pos`）：时/分/秒的高低位 —— */
  for (const key of V.keys()) {
    if (!key.endsWith("_font")) continue;
    if (langSkipped(key)) continue;
    const base = key.replace(/_font$/, "");
    const raw = get(key).trim();
    if (!raw) continue;
    const pos = parsePos(get(`${base}_pos`));
    if (!pos) continue;                                   // 交给 ⑤ 的 rect 分支处理
    const color = parseColor(get(`${base}_font_color`));
    const px = isControlChild(base) ? pos.x + controlOrigin.x : pos.x;
    const py = isControlChild(base) ? pos.y + controlOrigin.y : pos.y;
    /* ⚠ 2026-10-25：先找精灵目录，**再**退回内置字号。
       旧实现只要引用长得像 `01`/`02`/`03` 就直接当内置字号 —— 但真实归档里
       1,851 / 3,359 份非 AOD config 的 `01`/`02`/`03` 其实是**真实字模目录**
       （`watchface_390x390/03/00.png…09.png`，实测 10 帧）。这会把表盘自带
       的时间/日期/步数字形整个换成系统 sans-serif（CorosLink 的
       findSpriteFolder 只认真实目录，从不认"内置字号"）。 */
    const sprites = spritePathsOf(index, raw);
    if (sprites.length) {
      items.push({
        kind: "spriteDigit", role: "digit", sprites, spriteScale: sprites.scale,
        digit: digitFor(base, S), x: px, y: py, align: "tl",
        label: labelFor(base), key, spriteRef: normalizePath(raw),
      });
      continue;
    }
    if (isBuiltinFontRef(raw)) {
      items.push({
        kind: "builtinText", role: "digit", text: digitFor(base, S), x: px, y: py,
        fontSize: builtinFontSize(raw, Math.max(width, height)), color: color || "#ffffff",
        align: "tl", label: labelFor(base), key, builtinRef: raw,
      });
      continue;
    }
    missing.push({ key, ref: raw, why: "数字素材目录未找到" });
  }

  /* —— ⑤ 文本/数字串（`X_font` + `X_rect`）—— */
  for (const key of V.keys()) {
    if (!key.endsWith("_font")) continue;
    if (langSkipped(key)) continue;
    const base = key.replace(/_font$/, "");
    const raw = get(key).trim();
    if (!raw) continue;
    if (parsePos(get(`${base}_pos`))) continue;           // 已由 ④ 处理
    /* FX-236(B3) / FX-325a：合并读数时由 ⑤b 连排，跳过以免重复；
       只有一个读数时**不能跳**，否则那一半在预览里凭空消失。 */
    if (tempRangeMerged && (key === "weather_temp_min_font" || key === "weather_temp_max_font")) continue;
    /* ⚠ 关键修复：旧实现只认 `X_rect`。真实包里 `control_sunrise` 只有
       `_hour_rect` / `_minute_rect`（分两个框画 HH 和 MM），本体没有 `_rect`。
       这里改为：① 有 `_rect` 用它；② 否则找 `_hour_rect`/`_minute_rect` 等"子框"合并。 */
    const rects = offsetRects(collectRects(V, base), isControlChild(base) ? controlOrigin.x : 0, isControlChild(base) ? controlOrigin.y : 0);
    if (!rects) continue;
    const color = parseColor(get(`${base}_font_color`));
    /* ⚠ 2026-10-25：同 ④ —— 真实字模目录优先于"内置字号"猜测。 */
    const sprites = spritePathsOf(index, raw);
    if (sprites.length) {
      /* 星期字体目录是 7 帧（00..06），按星期几选帧，不是按字符找"日.png"。
         COROS 官方周字库为周一起始：00=周一 … 06=周日。JS Date: Sun=0..Sat=6。
         月份另有 12 帧"标签"目录（COROS: 00=JAN … 11=DEC，见 corosMonthSpriteIndex），
         此时必须按"月份-1"取整帧，不能按字符找 9.png（那会画成 OCT）。 */
      const isWeek = /_week$/.test(base);
      const monthFrame = /date_month$/.test(base) && sprites.length === 12
        && sprites.every((p) => /(0[0-9]|1[01])\.png$/i.test(p));
      /* control 数值分段（日出/日落 hour+minute）之间的分隔符。上游用
         control_colon_icon（气压用 control_point_icon），位置取两段矩形中点；
         旧实现完全没有插入分隔符 ⇒ 预览显示 "0612" 而不是 "06:12"。 */
      const hasHourPiece = rects.pieces?.some((p) => /hour/.test(p.suffix));
      const hasMinutePiece = rects.pieces?.some((p) => /minute/.test(p.suffix));
      const sepAsset = isControlChild(base) && hasHourPiece && hasMinutePiece
        ? resolveAsset(index, /baro|press/.test(base) ? get("control_point_icon") : get("control_colon_icon"))
        : null;
      items.push({
        kind: "spriteText", role: "text", sprites, spriteScale: sprites.scale,
        text: isWeek ? String((S.weekday + 6) % 7)
          : monthFrame ? String((Number(S.month) || 1) - 1)
          : textFor(base, S),
        weekGlyph: isWeek, monthFrame, rect: rects.main, pieces: rects.pieces,
        sepPath: sepAsset?.path ?? null, sepScale: sepAsset?.scale ?? 1,
        label: labelFor(base), key, spriteRef: normalizePath(raw),
      });
      continue;
    }
    if (isBuiltinFontRef(raw)) {
      items.push({
        kind: "builtinText", role: "text", text: textFor(base, S), rect: rects.main,
        pieces: rects.pieces, fontSize: builtinFontSize(raw, Math.max(width, height)),
        color: color || "#ffffff", label: labelFor(base), key, builtinRef: raw,
      });
      continue;
    }
    missing.push({ key, ref: raw, why: "文本素材目录未找到" });
  }

  /* —— ⑤b 温度区间（weather_temp_min + weather_temp_max 合并绘制，CorosLink nativeData 同构）——
     手表画法：最低值(own rect) → 分隔符 → 最高值(紧跟分隔符，忽略自身 rect) → 单个单位°。
     编辑器预览按该语义连排；max 的 rect 仅用于检查器编辑尺寸/样式（真机同样忽略它）。
     只有一个读数时不走这里 —— 由 ②/⑤ 的普通图标 / 数字循环画（上游 minMaxTemperatureRun 返回 null）。 */
  const minR = parseRect(get("weather_temp_min_rect"));
  const maxR = parseRect(get("weather_temp_max_rect"));
  const minRawT = get("weather_temp_min_font").trim();
  const maxRawT = get("weather_temp_max_font").trim();
  if (tempRangeMerged) {
    /* 同 ④/⑤：真实字模目录优先于"内置字号"猜测（上游 findSpriteFolder 从不认内置字号）。
       否则 `weather_temp_min_font=02` 且包里真有 `02/00.png…` 时，温度区间会被画成系统字体。 */
    const minSpritesT = spritePathsOf(index, minRawT);
    const maxSpritesT = spritePathsOf(index, maxRawT);
    const minBuiltinT = !minSpritesT.length && isBuiltinFontRef(minRawT);
    const maxBuiltinT = !maxSpritesT.length && isBuiltinFontRef(maxRawT);
    if (!minSpritesT.length && !minBuiltinT) missing.push({ key: "weather_temp_min_font", ref: minRawT, why: "温度区间最低值数字目录未找到" });
    if (!maxSpritesT.length && !maxBuiltinT) missing.push({ key: "weather_temp_max_font", ref: maxRawT, why: "温度区间最高值数字目录未找到" });
    const sepRawT = get("weather_temp_separator_icon").trim();
    const sepAssetT = sepRawT ? resolveAsset(index, sepRawT) : null;
    if (sepRawT && !sepAssetT) missing.push({ key: "weather_temp_separator_icon", ref: sepRawT, why: "温度分隔符图标未找到" });
    const dgreeRawT = get("weather_temp_max_min_dgree_icon").trim() || get("weather_dgree_icon").trim();
    const dgreeAssetT = dgreeRawT ? resolveAsset(index, dgreeRawT) : null;
    items.push({
      kind: "tempRange", role: "text", label: "温度区间（最低/最高）",
      minRect: minR, maxRect: maxR,
      minText: textFor("weather_temp_min", S), maxText: textFor("weather_temp_max", S),
      minFont: normalizePath(minRawT), maxFont: normalizePath(maxRawT),
      minBuiltin: minBuiltinT, maxBuiltin: maxBuiltinT,
      minSprites: minSpritesT, maxSprites: maxSpritesT,
      minColor: parseColor(get("weather_temp_min_font_color")) || null,
      maxColor: parseColor(get("weather_temp_max_font_color")) || null,
      sepPath: sepAssetT?.path ?? null, sepScale: sepAssetT?.scale ?? 1,
      dgreePath: dgreeAssetT?.path ?? null, dgreeScale: dgreeAssetT?.scale ?? 1,
      key: "weather_temp_min_rect",
    });
  }

  /* —— ⑥ 弧线进度 ——
   * 上游只画 `kcal_progress_arc` / `exercise_progress_arc`，颜色取
   * `<base>_progress_arc_color`（exercise 再回落 `<base>_progress_color`）。
   * 弧线存在即启用；第 8 位是 background（轨道/进度），不是开关。 */
  for (const key of V.keys()) {
    if (!/_progress_arc$/.test(key) && !/_arc$/.test(key)) continue;
    const arc = parseArc(get(key));
    if (!arc || !(arc.rx > 0) || !(arc.ry > 0) || !(arc.width > 0)) continue;
    const base = key.replace(/_progress_arc$|_arc$/, "");
    const colorRaw = get(`${base}_progress_arc_color`).trim()
      || get(`${base}_arc_color`).trim()
      || get(`${base}_progress_color`).trim()
      || get(`${base}_color`).trim();
    items.push({
      kind: "arc", role: "arc", arc, color: parseColor(colorRaw) || null,
      label: labelFor(base), key,
    });
  }

  /* 依 config 键顺序 → 绘制顺序（FX-80 铁律：键顺序 = 图层顺序，自下而上） */
  const orderIndex = new Map();
  let i = 0;
  for (const l of parseConfigLines(configText).lines) if (l.key && !orderIndex.has(l.key)) orderIndex.set(l.key, i++);
  items.sort((a, b) => {
    const ai = a.key ? (orderIndex.get(a.key) ?? 1e9) : -1;
    const bi = b.key ? (orderIndex.get(b.key) ?? 1e9) : -1;
    return ai - bi;
  });

  /* —— ⑦ 互斥控件槽（control 组件动态切换）——
   *  COROS 的 control 组件是一组可一键切换的数据位（sunrise/sunset/floor/step/hr/kcal…），
   *  手表上同一时刻只显示一个，点右下角循环切换。这里把同族 control_* 归到一个槽，
   *  逐个打标 controlWidget / controlSlot / controlGroup，绘制层按 controlActive 只画当前那个。
   *  冒号/负号/蓝牙/免打扰/锁表是"常驻状态图标"，不是可切换控件，不计入槽。 */
  const CONTROL_STATUS = new Set(["colon", "negative_sign", "bluetooth", "no_disturb", "touch_lock", "point"]);
  const controlWidgetOf = (key) => {
    const m = /^control_([a-z]+)/.exec(key || "");
    if (!m) return null;
    return CONTROL_STATUS.has(m[1]) ? null : m[1];
  };
  const cwSeen = new Set();
  const cwOrder = [];
  for (const it of items) {
    const w = controlWidgetOf(it.key);
    if (w && !cwSeen.has(w)) { cwSeen.add(w); cwOrder.push(w); }
  }
  const cwIndex = new Map(cwOrder.map((w, i) => [w, i]));
  for (const it of items) {
    const w = controlWidgetOf(it.key);
    if (w) { it.controlWidget = w; it.controlSlot = cwIndex.get(w); it.controlGroup = "control"; }
  }
  const controlGroups = cwOrder.length
    ? [{ name: "control", widgets: cwOrder.map((w, i) => ({ index: i, name: w, label: CONTROL_WIDGET_LABEL[w] || w })) }]
    : [];

  /* warnings 统一成字符串：内部用 {key, why} 便于调试，但 UI / 测试 / 接口
     一律消费字符串，否则前端 String(w) 会打印成 "[object Object]"（FX-114 实测踩到）。 */
  const warningTexts = warnings.map((w) =>
    typeof w === "string" ? w : `[${w?.key ?? "?"}] ${w?.why ?? ""}`.trim()
  );

  return {
    resDir, width, height, configFile,
    items, missing, warnings: warningTexts, controlGroups,
    stats: {
      items: items.length,
      missing: missing.length,
      warnings: warningTexts.length,
      byKind: items.reduce((m, it) => (m[it.kind] = (m[it.kind] || 0) + 1, m), {}),
    },
  };
}

/**
 * 给"有图标值但 config 里没有坐标"的键推导一个合理落点。
 *
 * 实测这些键（`control_colon_icon` 586 次 / `control_negative_sign_icon` 586 次 /
 * 蓝牙、免打扰、锁表）都是**全表共用的状态图标**，config 只声明"用哪张图"，
 * 位置由固件按排版规则决定。这里的推导规则：
 *   · colon（冒号）      → 夹在「时·低位」右缘与「分·高位」左缘之间，纵向对齐时间行
 *   · negative_sign（负号）→ 挂在数据字段左侧（有 rect 的取 rect.x0 左退，否则用中心偏左）
 *   · bluetooth / no_disturb / touch_lock → 顶部状态栏（右侧小图标位）
 * 推不出依据时返回 null（调用方会记 warning，不静默）。
 *
 * @returns {{x:number,y:number,from:string}|null}
 */
export function deriveIconAnchor(base, V, width, height) {
  const posOf = (k) => parsePos(V.get(k));
  const rectOf = (k) => parseRect(V.get(k));
  const b = String(base);

  if (/colon/.test(b)) {
    const lo = posOf("time_hour_low_pos"), hi = posOf("time_minute_high_pos");
    if (lo && hi) return { x: Math.round((lo.x + hi.x) / 2), y: lo.y, from: "time_hour_low_pos/time_minute_high_pos" };
    /* 只有 rect 型时间（部分表盘）→ 用 rect 夹 */
    const mh = rectOf("time_minute_high_rect"), hl = rectOf("time_hour_low_rect");
    if (mh && hl) return { x: Math.round((hl.x1 + mh.x0) / 2), y: hl.y0, from: "time rect 中点" };
    /* 兜底：屏幕水平中心、纵向 40% */
    return { x: Math.round(width * 0.5), y: Math.round(height * 0.4), from: "兜底(中心)" };
  }

  if (/negative_sign/.test(b)) {
    /* 负号挂在"会取负值"的字段左侧：海拔/温度/天气优先，其次任意 rect */
    for (const k of ["elevation_rect", "temperature_rect", "weather_rect"]) {
      const r = rectOf(k);
      if (r) return { x: r.x0 - 18, y: r.y0, from: `${k} 左侧(负号)` };
    }
    for (const k of V.keys()) {
      if (!/_rect$/.test(k)) continue;
      const r = rectOf(k);
      if (r) return { x: r.x0 - 18, y: r.y0, from: `${k} 左侧` };
    }
    return null;
  }

  if (/bluetooth|no_disturb|touch_lock/.test(b)) {
    /* 顶部状态栏：右上角依次排开（i 由调用方按顺序微调，这里给基准位） */
    return { x: Math.round(width * 0.78), y: Math.round(height * 0.04), from: "顶部状态栏(推导)" };
  }

  /* —— 天气 / AM-PM 后缀图标（实测 16 处 warning 全部来自这两族）——
     这些图标是**跟在数值后面的后缀**（°C 的度数符号、负号、AM/PM），
     固件按"数值右缘再右移一点"排版，config 只给图不给坐标。
     策略：优先贴着同族数值 rect 的右缘，退而求其次贴"最后一个已知 rect"。 */
  if (/^(weather_|am_|pm_|ampm)/.test(b) || /dgree|negasign|am_pm/.test(b)) {
    /* 找同族前缀的 rect（weather_* 找 weather_*，am_/pm_ 找 time 相关） */
    const family = /^weather_/.test(b) ? "weather_" : "";
    for (const k of V.keys()) {
      if (!/_rect$/.test(k)) continue;
      if (family && !k.startsWith(family)) continue;
      const r = rectOf(k);
      if (r) return { x: r.x1 + 4, y: r.y0, from: `${k} 右缘(后缀位)` };
    }
    /* 同族没有 rect → 用任意一个数据 rect 的右缘，避免直接丢弃 */
    for (const k of V.keys()) {
      if (!/_rect$/.test(k)) continue;
      const r = rectOf(k);
      if (r) return { x: r.x1 + 4, y: r.y0, from: `${k} 右缘(兜底后缀位)` };
    }
    return null;
  }
  return null;
}

/** 收集 `base` 的绘制矩形：本体 `_rect` 优先；否则合并 `_hour_rect`/`_minute_rect` 之类 */function collectRects(V, base) {
  const has = (k) => V.has(k);
  const main = has(`${base}_rect`) ? parseRect(V.get(`${base}_rect`)) : null;
  const pieces = [];
  for (const key of V.keys()) {
    if (!key.startsWith(`${base}_`) || !key.endsWith("_rect")) continue;
    if (key === `${base}_rect`) continue;
    const r = parseRect(V.get(key));
    if (r) pieces.push({ key, rect: r, suffix: key.slice(base.length + 1, -"_rect".length) });
  }
  if (main) return { main, pieces: pieces.length ? pieces : null };
  if (pieces.length) {
    /* 没有本体框 → 用子框的并集作为主框（只用于显示与命中，实际按 pieces 分段绘制） */
    const x0 = Math.min(...pieces.map((p) => p.rect.x0));
    const y0 = Math.min(...pieces.map((p) => p.rect.y0));
    const x1 = Math.max(...pieces.map((p) => p.rect.x1));
    const y1 = Math.max(...pieces.map((p) => p.rect.y1));
    const align = pieces[0].rect.align;
    return { main: { x0, y0, x1, y1, align }, pieces };
  }
  return null;
}

/** 时间/日期类元素的样例文本（与 base 名对应） */
/**
 * FX-1493 R20：指标**没有数据**时显示 `--`，不是 0、也不是空白。
 *
 * 口径来源：官方 `config.txt` 的全局键 `negative_sign_icon` ——
 * 上游说明就是「Sleep Score / Stress 不可用时显示 `--`」（见
 * `CHANGES/2026-11-18_FX1343_配置资产覆盖与负号.md`）。编译侧靠这个官方键，
 * 预览侧（本函数）在样例值为 null/undefined/空串/NaN 时直接给 `--`，两边语义一致。
 *
 * ⚠ 绝不把「没有数据」写成 0：0 是一个真实读数，含义完全不同。
 */
export function metricText(v) {
  if (v === null || v === undefined) return "--";
  if (typeof v === "number" && !Number.isFinite(v)) return "--";
  if (typeof v === "string" && !v.trim()) return "--";
  return String(v);
}

export function textFor(base, S) {
  const b = String(base);
  /* FX-237：原生数据目录组件样例（须在通用正则之前，避免误命中 week/day 等） */
  if (/date_year/.test(b)) return String(S.year);
  if (/sunriseset_hour/.test(b)) return String(S.sunriseHour).padStart(2, "0");
  if (/sunriseset_minute/.test(b)) return String(S.sunriseMinute).padStart(2, "0");
  if (/chart_stress/.test(b)) return String(S.stress);
  if (/chart_stamina/.test(b)) return String(S.stamina);
  if (/chart_step/.test(b)) return String(S.steps);
  if (/chart_kcal/.test(b)) return String(S.kcal);
  if (/chart_elevation/.test(b)) return String(S.elevation);
  if (/chart_baro/.test(b)) return String(S.baro);
  if (/chart_sunrise/.test(b)) return `${String(S.sunriseHour).padStart(2, "0")}:${String(S.sunriseMinute).padStart(2, "0")}`;
  if (/chart_moonrise/.test(b)) return `${String(S.sunsetHour).padStart(2, "0")}:${String(S.sunsetMinute).padStart(2, "0")}`;
  if (/chart_moon_percent/.test(b)) return String(S.moonPercent);
  if (/chart_moon/.test(b)) return "7";
  if (/chart_tide/.test(b)) return "2.1";
  if (/chart_sun_angle/.test(b)) return String(S.sunAngle);
  if (/weather_wind/.test(b)) return String(S.wind);
  if (/weather_rainfall/.test(b)) return String(S.rainfall);
  if (/weather_humidity/.test(b)) return String(S.humidity);
  if (/weather_uv/.test(b)) return String(S.uv);
  if (/baro/.test(b)) return String(S.baro);
  if (/week_tl/.test(b)) return String(S.weekTl);
  if (/today_run/.test(b)) return String(S.todayRun);
  if (/today_bike/.test(b)) return String(S.todayBike);
  if (/today_swim/.test(b)) return String(S.todaySwim);
  if (/today_elev/.test(b)) return String(S.todayElev);
  if (/week_run/.test(b)) return String(S.weekRun);
  if (/week_bike/.test(b)) return String(S.weekBike);
  if (/week_swim/.test(b)) return String(S.weekSwim);
  if (/week_elev/.test(b)) return String(S.weekElev);
  if (/stamina/.test(b)) return metricText(S.stamina);
  if (/stress/.test(b)) return metricText(S.stress);
  if (/sleep_score/.test(b)) return metricText(S.sleepScore);
  if (/_week/.test(b)) return WEEK_TEXT[S.weekday % 7] ?? String(S.weekday);
  if (/_month/.test(b)) return String(S.month);
  if (/_day/.test(b)) return String(S.day);
  if (/battery/.test(b)) return String(S.battery);
  if (/sunrise/.test(b)) return `${String(S.sunriseHour).padStart(2, "0")}:${String(S.sunriseMinute).padStart(2, "0")}`;
  if (/sunset/.test(b)) return `${String(S.sunsetHour).padStart(2, "0")}:${String(S.sunsetMinute).padStart(2, "0")}`;
  if (/exercise/.test(b)) return `${String(S.exerciseHour).padStart(2, "0")}:${String(S.exerciseMinute).padStart(2, "0")}`;
  if (/step/.test(b)) return String(S.steps);
  if (/kcal/.test(b)) return String(S.kcal);
  if (/hr|heart/.test(b)) return String(S.hr);
  if (/floor/.test(b)) return String(S.floors);
  if (/elevation/.test(b)) return String(S.elevation);
  if (/weather_temp_min/.test(b)) return String(S.temperatureMin ?? S.temperature);
  if (/weather_temp_max/.test(b)) return String(S.temperatureMax ?? S.temperature);
  if (/temperature|temp/.test(b)) return String(S.temperature);
  if (/distance/.test(b)) return (S.distance / 1000).toFixed(2);
  if (/weather/.test(b)) return String(S.weather);
  return "88";
}
/** 单数字位（时/分/秒高地位）的样例字符 */
export function digitFor(base, S) {
  const b = String(base);
  if (/hour_high/.test(b)) return String(Math.floor(S.hour / 10));
  if (/hour_low/.test(b)) return String(S.hour % 10);
  if (/minute_high/.test(b)) return String(Math.floor(S.minute / 10));
  if (/minute_low/.test(b)) return String(S.minute % 10);
  if (/second_high/.test(b)) return String(Math.floor(S.second / 10));
  if (/second_low/.test(b)) return String(S.second % 10);
  const t = textFor(b, S);
  return t.length ? t[0] : "0";
}

/* ============================================================
   FX-569：实时预览「取哪一档分辨率」—— 唯一判据
   ------------------------------------------------------------
   站长口径（2026-10-20 原话）：
     「不需要用户去手动首选，他点开表盘详情页，不需要选机型就能直接预览」
     「一旦点击实时预览，就按 466 / 416 / 390 这样往下挑」
     「屏蔽 watchface_800x800 以及 800x80 之内，只认我说的几个分辨率」

   所以判据只有三条，写在这一处，前后台 + 公开端共用：
     ① 只认顶层目录 `watchface_<W>x<H>/`；
     ② **必须是正方形**（W === H）—— `watchface_800x80` 那种宽条草图目录因此出局；
     ③ 边长必须 ∈ PREVIEW_DEVICE_RESOLUTIONS —— `watchface_800x800`
        （分享页/定制页大图 + 防盗载体，见 FX-151）因此出局。
   命中多个时取**边长最大**的一档（466 → 416 → 390 → 280 → 260 → 240 → 218）。

   ⚠ 这里**不是**第二份"哪些机型存在"的清单：它只是"哪些面板尺寸允许参与渲染"的准入集合，
     与 `CorosDeviceRegistry` 的 resolution 真源由
     `test/fx536-preview-resolution.test.mjs` 逐项钉死（注册表新增机型而这里没跟 ⇒ 测试红）。
   ============================================================ */

/** 允许参与实时预览的设备分辨率（px，正方形），**按优先级从大到小**。 */
export const PREVIEW_DEVICE_RESOLUTIONS = [466, 416, 390, 280, 260, 240, 218];

/**
 * `watchface_390x390` → 390；非正方形 / 格式不对 → null（不猜）。
 * @param {string} dir
 * @returns {number|null}
 */
export function resSideOfDir(dir) {
  const m = /^watchface_(\d+)x(\d+)$/.exec(String(dir || ""));
  if (!m) return null;
  const w = Number(m[1]);
  const h = Number(m[2]);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || w !== h) return null;
  return w;
}

/**
 * 归档里**可参与渲染**的分辨率目录，按边长从大到小。
 * 入参兼容两种形状：`[{ name }]`（服务端 entries）与 `["a/b.png"]`（纯路径）。
 * @param {Array<{name?:string}|string>} entries
 * @returns {string[]} 形如 ["watchface_466x466", "watchface_390x390"]
 */
export function deviceResDirsOf(entries) {
  const set = new Set();
  for (const e of entries || []) {
    const name = String((e && typeof e === "object" ? e.name : e) || "");
    const dir = name.split("/")[0];
    if (!/^watchface_\d+x\d+$/.test(dir)) continue;
    const side = resSideOfDir(dir);
    if (side === null) continue;
    if (!PREVIEW_DEVICE_RESOLUTIONS.includes(side)) continue;
    set.add(dir);
  }
  return [...set].sort((a, b) => resSideOfDir(b) - resSideOfDir(a));
}

/**
 * 实时预览该用哪一档分辨率目录（最高优先级那档）。
 * 没有任何合法设备目录 → null（调用方回退封面，绝不拿 800×800 顶替）。
 * @param {Array<{name?:string}|string>} entries
 * @returns {string|null}
 */
export function pickPreviewResDir(entries) {
  return deviceResDirsOf(entries)[0] || null;
}
export const WEEK_TEXT = ["日", "一", "二", "三", "四", "五", "六"];
