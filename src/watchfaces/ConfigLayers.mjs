/**
 * FX-80：表盘元素的**层级关系**（z-order）
 * ============================================================
 *
 * ## 结论（两处证据）
 * 1. **真实归档**：config.txt / AODconfig.txt 里键的先后顺序就是**绘制顺序** —— 越靠后越靠上。
 *    实测 390 屏一份归档的键序：
 *      background_icon_pos → background_icon → bg_color → battery… → control… →
 *      sunrise/sunset → time_hour/minute/second → heartreate → step → kcal → exercise
 *    正是"背景最底、时间数字居中、运动数据最上"。
 * 2. **CorosLink 0.1.36**：`watchfaceArtworkLayers.ts` 里写着
 *    "Returns authored artwork in **bottom-to-top paint order**"，且 `reorder_layer`
 *    只允许改"自绘素材/背景元素"（固件元素它也不让调）。
 *
 * 所以：**改层级 = 改 config.txt 里键的先后顺序**（保持 `[键]=值` 原文不变）。
 *
 * ## 安全约束
 * · 只在字节层（latin1）操作，绝不按 UTF-8 读写（config.txt 是 GBK）；
 * · 注释行/空行**跟着它下面的那个键**一起搬家，不留在原地；
 * · 换行符（\r\n 还是 \n）原样保留；
 * · 顺序里没提到的键，按原顺序排在最后（不会因为漏传就丢键）。
 */

/** 一行的分类：键 / 注释 / 空 / 其它 */
export function classifyLine(line) {
  if (/^\s*$/.test(line)) return "blank";
  const m = line.match(/^\s*\[([^\]]+)\]\s*=\s*(.*)$/);
  if (m) return "key";
  if (/^\s*[#;]/.test(line)) return "comment";
  return "other";
}

/**
 * 解析出"键 → 它上面挂着的注释/空行 + 键行"的分组（按文件顺序）。
 * @returns {{groups: Array<{key:string, value:string, lines:string[]}>, lead:string[], lineEnding:string}}
 */
export function parseConfigGroups(text) {
  const src = String(text ?? "");
  const lineEnding = /\r\n/.test(src) ? "\r\n" : /\r/.test(src) ? "\r" : "\n";
  const lines = src.split(/\r\n|\r|\n/);
  const groups = [];
  const lead = [];
  let pending = [];                       // 尚未归属的注释/空行
  for (const line of lines) {
    const kind = classifyLine(line);
    if (kind === "key") {
      const m = line.match(/^\s*\[([^\]]+)\]\s*=\s*(.*)$/);
      groups.push({ key: m[1], value: m[2], lines: [...pending, line] });
      pending = [];
    } else if (kind === "other" || kind === "comment" || kind === "blank") {
      /* 文件开头的非键行单独保存；中间的挂到下一个键上 */
      if (!groups.length) lead.push(line);
      else pending.push(line);
    }
  }
  /* 末尾没归属的行：挂到最后一个键后面（不丢内容） */
  if (pending.length && groups.length) groups[groups.length - 1].lines.push(...pending);
  else if (pending.length) lead.push(...pending);
  return { groups, lead, lineEnding };
}

/** 按文件顺序取键名（= 自下而上的绘制顺序） */
export function configKeyOrder(text) {
  return parseConfigGroups(text).groups.map((g) => g.key);
}

/**
 * **纯函数**：按给定顺序重排键（含各自挂着的注释），返回新文本。
 * @param {string} text 原文（latin1）
 * @param {string[]} order 期望的键顺序（自下而上）
 * @returns {{text:string, changed:boolean, moved:string[]}}
 */
export function reorderConfigKeys(text, order) {
  const { groups, lead, lineEnding } = parseConfigGroups(text);
  const wanted = (order || []).map(String);
  /* ⚠ 一个键在 config 里**可能出现多次**（实测 390 屏一份归档 214 行里有 2 个重复键）。
     旧实现用 `Map<key, group>` + `used` 去重，会把重复行**整行吃掉** —— 重排后键从 214 变 212。
     那是静默丢内容（违反"不丢任何元素"），所以这里按 key → **全部出现**收集，一次全部搬走。 */
  const byKey = new Map();
  for (const g of groups) {
    if (!byKey.has(g.key)) byKey.set(g.key, []);
    byKey.get(g.key).push(g);
  }
  const out = [];
  const placed = new Set();               // 只标记"被 order 点到过的键"
  for (const k of wanted) {
    if (placed.has(k)) continue;
    const gs = byKey.get(k);
    if (!gs) continue;
    out.push(...gs);
    placed.add(k);
  }
  /* 顺序里没提到的键，按原顺序补在最后（含它们的重复行）—— 不会因为漏传就丢键 */
  for (const g of groups) if (!placed.has(g.key)) out.push(g);
  const oldOrder = groups.map((g) => g.key);
  const newOrder = out.map((g) => g.key);
  const moved = newOrder.filter((k, i) => oldOrder[i] !== k);
  const lines = [...lead];
  for (const g of out) lines.push(...g.lines);
  return { text: lines.join(lineEnding), changed: moved.length > 0, moved };
}

/** 把某个键往上/往下挪一位（+1 = 更靠上层） */
export function moveConfigKey(text, key, delta) {
  const order = configKeyOrder(text);
  const i = order.indexOf(key);
  if (i < 0) return { text, changed: false, moved: [] };
  const j = Math.max(0, Math.min(order.length - 1, i + delta));
  if (i === j) return { text, changed: false, moved: [] };
  const next = [...order];
  next.splice(i, 1);
  next.splice(j, 0, key);
  return reorderConfigKeys(text, next);
}

/**
 * 给 UI 用的层级清单（自下而上）。
 * @returns {Array<{key:string, value:string, kind:"pos"|"rect"|"image"|"font"|"color"|"other", ref:string|null}>}
 */
export function configLayerList(text) {
  const { groups } = parseConfigGroups(text);
  return groups.map((g) => {
    const v = String(g.value || "").trim();
    let kind = "other";
    let ref = null;
    if (/^\{[^}]*\}/.test(v)) {
      /* 数字个数区分：两个 = 坐标 {x,y}，四个 = 矩形 {x,y,w,h} */
      const nums = v.match(/-?\d+/g) || [];
      if (nums.length >= 4) kind = "rect";
      else if (nums.length === 2) kind = "pos";
    } else if (/\.(png|jpe?g|bmp|webp)$/i.test(v)) { kind = "image"; ref = v.replace(/\\/g, "/"); }
    /* 颜色（0xRRGGBB）必须在字号（NxM）之前：否则 0x112233 会被 \d+x\d+ 误判 */
    else if (/^0x[0-9a-f]{6}$/i.test(v)) kind = "color";
    else if (/^\d+x\d+$/i.test(v)) kind = "font";
    return { key: g.key, value: v, kind, ref };
  });
}
