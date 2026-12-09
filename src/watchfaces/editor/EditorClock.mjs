/* ============================================================
   EditorClock —— FX-1206：时钟样式（Link 的「数字 / 上下排列」）
   ------------------------------------------------------------
   Link 的时钟页给四种样式：一行时:分 / 上下两行 / 只显示小时 / 只显示分钟。
   我们的模型只有一份 `time` 组件 + `binding.part`，所以：
     · 「上下两行」= 当前组件改成 hours，再配一个 minutes 组件紧贴下方；
       配对关系记在 minutes 的 `binding.stackOf = <hours id>`（校验器只要求 binding 是对象，
       不限制键名；编译链只读它认识的键，未知键不影响发布）。
     · 「只显示小时 / 只显示分钟 / 一行」只改 part 与 visible，**不删用户的组件**。
   本模块是纯函数：只算命令，不碰 DOM、不碰内核；壳层拿到命令后一次 `run()` = 一条撤销记录。
   ============================================================ */
export const CLOCK_STYLES = [
  /* Link 的五项（G11）：Analog / Digital / Stacked / Big numbers / Under the clock。
     Big numbers / Under the clock 没有固件新键（G02 取证），这里只是**编辑器预设**：
       · bigNumbers：只改字号（+ binding.clockPreset 标记），不假造固件版式键；
       · underClock：只落预设标记，真正的自动排行由 G14 接。
     CLINK-G23：Small hours & minutes（指针下方小号时/分）**没有固件键**（G02 §2 0 命中），
       ⇒ 只加预览层（binding.previewOnly），不进发布包；状态 BLOCKED。
     旧的「只显示小时 / 只显示分钟」保留为 legacy，放在时钟卡的「更多样式」里。 */
  { id: "analog", label: "Analog", zh: "指针", kind: "analog", preview: "analog", desc: "指针时/分，复用现有指针", card: true },
  { id: "hourMinute", label: "Digital", zh: "一行时:分", kind: "digital", preview: "digital", desc: "一行时:分", card: true },
  { id: "stack", label: "Stacked", zh: "上下两行", kind: "stack", preview: "stack", desc: "时在上、分在下", card: true },
  { id: "underClock", label: "Under the clock", zh: "时间下方", kind: "preset", preview: "under", desc: "接 G14 自动排行", card: true },
  { id: "hours", label: "只显示小时", kind: "legacy", card: false },
  { id: "minutes", label: "只显示分钟", kind: "legacy", card: false },
];

/* ============================================================
   CLINK-G23：指针下方小号时/分（subdial）
   ------------------------------------------------------------
   证据（docs/LINK-KEY-EVIDENCE.md §2）：
     `subdial` / `under the hands` / `small hours` 在 0.1.80 里 **0 命中**；
     `corosBinLayout.ts` 只有一组 `time_hour_*` / `time_minute_*` 位置键。
   ⇒ 没有“第二组时间位置键”或 `time_subdial_*`；复用主时间键会与主时间抢同一组
     位置（固件先写先得），所以本轮只做**编辑器预览层**，不进发布包。
   ============================================================ */
export const SUBDIAL = Object.freeze({
  status: "BLOCKED",
  preset: "underHands",
  labelZh: "指针下方小号时/分",
  missingLabel: "缺一组独立的小号时/分位置键（现有时间键只能放一套）",
  missingKeys: [
    "独立的第二组 time_hour_* / time_minute_* 位置键（或 time_subdial_*）",
  ],
  reason: "G02 §2：0.1.80 与固件字段表只有一组 time_hour_* / time_minute_*；没有证据支持第二组小号时/分位置键。复用主时间键会与主时间抢同一个槽，所以只做预览层，不写配置。",
});
const CLOCK_COMMAND_STYLES = new Set(["hourMinute", "stack", "hours", "minutes"]);

/* FX-1270：一键把「时:分」拆成左右两块独立时间层（同一盒宽一分为二）。
   与「上下两行」同一个配对口径（minutes.binding.stackOf = hours.id），
   但两块**并排**，方便各自贴到表盘不同位置。 */
function splitBoxes(box, gapOverride = 0) {
  const source = isObject(box) ? box : {};
  const width = Math.max(16, Number(source.w) || 200);
  /* FX-1339：默认拆时/分时给冒号留一条真正的空档（以前 2% 会让冒号压字）。 */
  const gap = Math.max(2, Math.round(Number(gapOverride) || width * 0.02));
  const half = Math.max(8, Math.round((width - gap) / 2));
  const x = Number(source.x) || 0;
  const y = Number(source.y) || 0;
  const h = Number(source.h) || 80;
  return {
    hours: { ...source, x, y, w: half, h },
    minutes: { ...source, x: x + half + gap, y, w: half, h },
  };
}

/**
 * FX-1339：新建稿默认就把时间拆成「小时 / 分钟」两层（冒号另成一层）。
 * 只改这一份设计副本，不动原对象；已有拆分/没有时间层时原样返回。
 */
export function splitTimeDesign(design, { newId = "" } = {}) {
  if (!isObject(design) || !Array.isArray(design.components)) return design;
  const index = design.components.findIndex((component) =>
    component && component.type === "time" && String(component.binding?.part || "hourMinute") === "hourMinute");
  if (index < 0) return design;
  const next = typeof structuredClone === "function" ? structuredClone(design) : JSON.parse(JSON.stringify(design));
  const time = next.components[index];
  const fontSize = Math.max(8, Number(time?.style?.fontSize) || 96);
  const { hours, minutes } = splitBoxes(time.box, Math.max(8, Math.round(fontSize * 0.4)));
  const used = new Set(next.components.map((component) => String(component?.id || "")));
  let id = String(newId || "");
  if (!id) {
    let n = next.components.length + 1;
    while (used.has(`c_time_${n}`)) n += 1;
    id = `c_time_${n}`;
  }
  const style = { ...(time.style || {}), fontId: null };
  time.box = hours;
  time.name = "时钟·小时";
  time.style = style;
  time.binding = { ...(time.binding || {}), part: "hours", hideColon: true, clockPreset: "" };
  const minute = {
    ...(JSON.parse(JSON.stringify(time))),
    id,
    name: "时钟·分钟",
    box: minutes,
    style: { ...style },
    binding: { ...(time.binding || {}), part: "minutes", hideColon: true, stackOf: time.id, clockPreset: "" },
  };
  next.components.splice(index + 1, 0, minute);
  return next;
}

/* ============================================================
   FX-1361：时间的「固件槽位」——一个表盘上每组时间键只能有一个写入者
   ------------------------------------------------------------
   站长 2026-11-18 现场：「时间放两个，浏览器上都在，装到表上只显示一个」。
   固件的 `time_hour_*` / `time_minute_*` 是**同一组位置键**：编译时先写先得
   （`emit` 的 used 集合），第二层会被静默跳过 —— 所以必须从源头不让放。
     · hourMinute = 时 + 分（勾了秒还有秒）
     · hours / minutes / seconds = 各自一格
   ============================================================ */
const TIME_SLOT_LABELS = { hour: "时", minute: "分", second: "秒" };

/** 这个时间层占哪几组固件槽（空数组 = 不是时间层）。 */
export function timeOccupancy(component) {
  if (!component || component.type !== "time") return [];
  /* CLINK-G23：预览层没有固件槽，不参与“时间只能有一个”的占位冲突。 */
  if (component.binding?.previewOnly === true) return [];
  const part = String(component.binding?.part || "hourMinute");
  if (part === "hours") return ["hour"];
  if (part === "minutes") return ["minute"];
  if (part === "seconds") return ["second"];
  return component.binding?.showSeconds === true ? ["hour", "minute", "second"] : ["hour", "minute"];
}

/** 两个占位是否冲突（交集非空）。 */
export function timeOccupancyConflicts(a, b) {
  if (!a?.length || !b?.length) return false;
  return a.some((slot) => b.includes(slot));
}

/**
 * 设计里所有**可见**时间层的槽位冲突（同槽多人写 ⇒ 只有第一个上表）。
 * @returns {Array<{slots:string[], ids:string[]}>}
 */
export function timeLayerConflicts(design) {
  const owners = new Map();
  for (const component of (Array.isArray(design?.components) ? design.components : [])) {
    if (!component || component.type !== "time" || component.visible === false) continue;
    for (const slot of timeOccupancy(component)) {
      if (!owners.has(slot)) owners.set(slot, []);
      owners.get(slot).push(String(component.id || ""));
    }
  }
  const grouped = new Map();
  for (const [slot, ids] of owners) {
    if (ids.length < 2) continue;
    const key = ids.join("|");
    if (!grouped.has(key)) grouped.set(key, { slots: [], ids: ids.slice() });
    grouped.get(key).slots.push(slot);
  }
  return [...grouped.values()];
}

/** 要删掉的重复时间层（每个槽保留**数组里第一个**，与编译「先写先得」同序）。 */
export function duplicateTimeLayerIds(design) {
  const seen = new Set();
  const drop = [];
  for (const component of (Array.isArray(design?.components) ? design.components : [])) {
    if (!component || component.type !== "time" || component.visible === false) continue;
    const slots = timeOccupancy(component);
    if (slots.some((slot) => seen.has(slot))) {
      drop.push(String(component.id || ""));
      continue;
    }
    for (const slot of slots) seen.add(slot);
  }
  return drop.filter(Boolean);
}

/** 给人看的一句话（哪个槽被谁占了）。 */
export function timeConflictText(design, candidate) {
  const occupancy = timeOccupancy(candidate);
  const hit = (Array.isArray(design?.components) ? design.components : [])
    .filter((component) => component && component.type === "time" && component.visible !== false)
    .find((component) => timeOccupancyConflicts(timeOccupancy(component), occupancy));
  if (!hit) return "";
  const slots = timeOccupancy(hit).map((slot) => TIME_SLOT_LABELS[slot] || slot).join("、");
  return `时间只能放一个：已经有一个时间层占着「${slots}」。要拆开时/分，用「时钟样式 → 分开时钟跟分钟」。`;
}

/**
 * 「分开时分」：把当前时间层拆成 hour + minute 两个组件（并排），一次 run() = 一条撤销。
 * 命题键：hours → `time_hour_*`，minutes → `time_minute_*`（编译链既有口径）。
 * @returns {Array<object>|null}
 */
export function buildSplitTimeCommands(design, componentId, options = {}) {
  const { hours, minutes } = clockPair(design, componentId);
  if (!hours) return null;
  const fontSize = Math.max(8, Number(hours.style?.fontSize) || 96);
  const withSeconds = options.withSeconds === true;
  const secondsId = withSeconds ? String(options.newIdSeconds || "").trim() : "";
  if (withSeconds && !secondsId) return null;
  /* FX-1718（站长 2026-11-30）：「秒拆开就直接叠出来了」——
     以前秒层放在分的**正下方**（同 x、y+h+gap），在并排时分会直接压住下面的元素。
     现在按官方「一行时:分(:秒)」的口径：把原盒宽**均分成 N 列**（时 / 分 / 秒），
     三块同 y、同 h、同字号，各自独立可拖 —— 拆开即让位，不再叠。 */
  const columnCount = withSeconds ? 3 : 2;
  const gapPx = Math.max(8, Math.round(fontSize * 0.4));
  const boxes = splitBoxesCount(hours.box, columnCount, gapPx);
  const hoursBox = boxes[0];
  const minutesBox = boxes[1];
  const secondsBox = withSeconds ? boxes[2] : null;
  const sharedStyle = { ...(isObject(hours.style) ? hours.style : {}), fontId: null };
  const binding = { ...(hours.binding || {}) };
  const commands = [{
    op: "update_component",
    id: hours.id,
    patch: {
      name: hours.name || "时钟·小时",
      visible: true,
      box: hoursBox,
      style: sharedStyle,
      binding: { ...binding, part: "hours", hideColon: true, clockPreset: "" },
    },
  }];
  if (minutes) {
    commands.push({
      op: "update_component",
      id: minutes.id,
      patch: {
        name: minutes.name || "时钟·分钟",
        visible: true,
        box: minutesBox,
        style: sharedStyle,
        binding: { ...(minutes.binding || {}), part: "minutes", hideColon: true, stackOf: hours.id, clockPreset: "" },
      },
    });
  } else {
    const newId = String(options.newId || "").trim();
    if (!newId) return null;
    commands.push({
      op: "add_component",
      component: {
        id: newId,
        type: "time",
        name: "时钟·分钟",
        box: minutesBox,
        style: sharedStyle,
        binding: { ...binding, part: "minutes", hideColon: true, stackOf: hours.id, clockPreset: "" },
        rotation: 0,
        opacity: 1,
        visible: true,
        locked: false,
      },
    });
  }
  /* FX-1500（站长 2026-11-23）：「选了时分秒，它们三个分别都成为可独立编辑位置/大小的元素。」 */
  if (withSeconds) {
    commands.push({
      op: "add_component",
      component: {
        id: secondsId,
        type: "time",
        name: "时钟·秒",
        box: secondsBox,
        style: sharedStyle,
        binding: { ...binding, part: "seconds", hideColon: true, stackOf: hours.id, clockPreset: "" },
        rotation: 0,
        opacity: 1,
        visible: true,
        locked: false,
      },
    });
  }
  /* 独立冒号层：跟随新的时/分几何（并显示）。 */
  const colon = (Array.isArray(design?.components) ? design.components : [])
    .find((item) => item && item.type === "text" && item.name === "冒号");
  if (colon) {
    commands.push({
      op: "update_component",
      id: colon.id,
      patch: { visible: true, binding: { ...(colon.binding || {}), followTime: true } },
    });
  }
  return commands;
}

/** 把原盒宽均分成 n 列（时 / 分 / 秒…），同 y、同 h；中间留 gap。 */
function splitBoxesCount(box, count = 2, gapPx = 8) {
  const source = isObject(box) ? box : {};
  const width = Math.max(24, Number(source.w) || 200);
  const n = Math.max(2, Math.min(4, Number(count) || 2));
  const gap = Math.max(2, Math.round(Number(gapPx) || 8));
  const cell = Math.max(8, Math.floor((width - gap * (n - 1)) / n));
  const x = Number(source.x) || 0;
  const y = Number(source.y) || 0;
  const h = Number(source.h) || 80;
  return Array.from({ length: n }, (_, index) => ({
    ...source,
    x: Math.round(x + index * (cell + gap)),
    y,
    w: cell,
    h,
  }));
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function timeList(design) {
  return (Array.isArray(design?.components) ? design.components : [])
    .filter((component) => component && component.type === "time");
}

/**
 * 找这一对「小时 / 分钟」。
 * 选中分钟层时返回父层；选中小时层时返回它配的分钟层。
 * @returns {{hours:object|null, minutes:object|null}}
 */
export function clockPair(design, componentId) {
  const components = timeList(design);
  const selected = components.find((component) => component.id === componentId) || null;
  if (!selected) return { hours: null, minutes: null };
  const parentId = String(selected.binding?.stackOf || "");
  if (parentId) {
    const parent = components.find((component) => component.id === parentId) || null;
    if (parent) return { hours: parent, minutes: selected };
  }
  const partner = components.find((component) => String(component.binding?.stackOf || "") === selected.id) || null;
  return { hours: selected, minutes: partner };
}

/** 当前是四种样式里的哪一种（用于 UI 高亮）。 */
export function clockStyleState(design, componentId) {
  const { hours, minutes } = clockPair(design, componentId);
  if (!hours) return "";
  const preset = String(hours.binding?.clockPreset || "");
  if (preset === "bigNumbers") return "bigNumbers";
  if (preset === "underClock") return "underClock";
  if (preset === "underHands") return "underHands";
  const part = String(hours.binding?.part || "hourMinute");
  const minutesVisible = Boolean(minutes && minutes.visible !== false);
  /* FX-1718（站长 2026-11-30）：「默认新时钟写着『上下两行』，其实是一行两分」——
     以前只要有「时 + 可见的分」就判成 stack，而新稿默认是**并排**两层 ⇒ 卡片永远亮在错的那一项。
     现在按几何判：分块真的在时块**下方**（y 过半）才是 stack；并排就仍是一行。 */
  if (minutes && minutesVisible && part === "hours") {
    const hb = isObject(hours.box) ? hours.box : {};
    const mb = isObject(minutes.box) ? minutes.box : {};
    const stacked = Number(mb.y) >= Number(hb.y || 0) + Number(hb.h || 0) * 0.5;
    return stacked ? "stack" : "hourMinute";
  }
  if (part === "hourMinute") return "hourMinute";
  if (part === "hours") return "hours";
  if (part === "minutes") return "minutes";
  return "";
}

/**
 * 生成应用某个时钟样式所需的命令。
 * @param {object} design
 * @param {string} componentId 当前选中的 time 组件
 * @param {"hourMinute"|"stack"|"hours"|"minutes"} style
 * @param {{newId?:string}} [options] `stack` 需要新建分钟层时使用的 id
 * @returns {Array<object>|null} 命令数组（壳层一次 applyCommands = 一条撤销）；失败返回 null
 */
export function buildClockStyleCommands(design, componentId, style, options = {}) {
  if (!CLOCK_COMMAND_STYLES.has(style)) return null;
  const { hours, minutes } = clockPair(design, componentId);
  if (!hours) return null;
  const selectedIsHours = hours.id === componentId;
  const bindingOf = (component) => ({ ...(component.binding || {}) });
  const commands = [];
  /* FX-1718：独立冒号层要跟着样式走（以前只在添加那一刻算一次位置）。
     · 一行时:分 → 由固件画冒号，隐藏独立层；
     · 上下两行 / 分开时·分 → 独立层跟随两层几何。 */
  const colon = (Array.isArray(design?.components) ? design.components : [])
    .find((item) => item && item.type === "text" && item.name === "冒号");
  const setColon = (visible) => {
    if (!colon) return;
    commands.push({
      op: "update_component",
      id: colon.id,
      patch: { visible, binding: { ...(colon.binding || {}), followTime: true } },
    });
  };

  if (style === "stack") {
    const box = isObject(hours.box) ? { ...hours.box } : {};
    const gap = Math.max(2, Math.round(Number(box.h || 80) * 0.06));
    const minutesNow = isObject(minutes?.box) ? minutes.box : null;
    const minutesBox = {
      ...box,
      x: Math.round(Number(box.x || 0) + ((Number(box.w) || 0) - (Number(minutesNow?.w) || Number(box.w) || 0)) / 2),
      y: Number(box.y || 0) + Number(box.h || 0) + gap,
      w: Number(minutesNow?.w) || Number(box.w) || 0,
      h: Number(minutesNow?.h) || Number(box.h) || 0,
    };
    /* 同一份字体/颜色/描边：上下两行必须看起来是一套时钟。fontId 是个体资源 id，不复制；
       发布时 withFontIds 会按 style 给分钟层重新生成它自己的字库。 */
    const sharedStyle = { ...(isObject(hours.style) ? hours.style : {}), fontId: null };
    commands.push({
      op: "update_component",
      id: hours.id,
      patch: {
        name: hours.name || "时钟·小时", visible: true,
        binding: { ...bindingOf(hours), part: "hours", hideColon: true, clockPreset: "" },
      },
    });
    if (minutes) {
      commands.push({
        op: "update_component",
        id: minutes.id,
        patch: {
          name: minutes.name || "时钟·分钟",
          visible: true,
          box: minutesBox,
          style: sharedStyle,
          binding: { ...bindingOf(minutes), part: "minutes", hideColon: true, stackOf: hours.id, clockPreset: "" },
        },
      });
    } else {
      const newId = String(options.newId || "").trim();
      if (!newId) return null;
      commands.push({
        op: "add_component",
        component: {
          id: newId,
          type: "time",
          name: "时钟·分钟",
          box: minutesBox,
          style: sharedStyle,
          binding: { ...bindingOf(hours), part: "minutes", hideColon: true, stackOf: hours.id, clockPreset: "" },
          rotation: 0,
          opacity: 1,
          visible: true,
          locked: false,
        },
      });
    }
    /* FX-1926（站长 2026-12-04）：「上下两行排时钟，中间就不要默认加那个冒号了，非常难看」
       ⇒ 上下两排不再显示独立冒号层（固件在分行版式里也没有冒号）。层保留但隐藏，
       以后切回「一行 时:分:秒」还能直接复用。 */
    setColon(false);
    return commands;
  }

  const part = style === "hourMinute" ? "hourMinute" : style === "hours" ? "hours" : "minutes";
  /* 一行时:分：冒号回到固件（`hideColon:false`），独立层隐藏，避免画两个冒号。 */
  const colonFlag = part === "hourMinute" ? false : true;
  if (selectedIsHours) {
    commands.push({ op: "update_component", id: hours.id, patch: { visible: true, binding: { ...bindingOf(hours), part, hideColon: colonFlag, clockPreset: "" } } });
    if (minutes) commands.push({ op: "update_component", id: minutes.id, patch: { visible: false } });
    setColon(colonFlag);
    return commands;
  }
  /* 选中的是分钟层：让“选中的那层”保持可见，另一层按样式隐藏。 */
  if (style === "minutes") {
    commands.push({ op: "update_component", id: hours.id, patch: { visible: false } });
    commands.push({ op: "update_component", id: componentId, patch: { visible: true, binding: { ...bindingOf(minutes), part: "minutes", hideColon: true, clockPreset: "" } } });
    setColon(true);
    return commands;
  }
  commands.push({ op: "update_component", id: componentId, patch: { visible: false } });
  commands.push({ op: "update_component", id: hours.id, patch: { visible: true, binding: { ...bindingOf(hours), part, hideColon: colonFlag } } });
  setColon(colonFlag);
  return commands;
}
