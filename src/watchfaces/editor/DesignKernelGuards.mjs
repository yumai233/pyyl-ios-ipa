/* ============================================================
   R05 · 护栏（工单 §2.3 的三道闸，前两道在这里；第三道在 DesignKernel.mjs）
   ------------------------------------------------------------
   上游出处：`watchfaceAutomationSchema.ts:303-327` 的 `validateSafeTree`（逐条照抄语义）
     · 节点数 5 万 / 深度 64 / 单串 16MB / 数组 1 万 / 非有限数字 / 环 / 危险键
   为什么这些数**照抄不改**：它们是"这个进程还能活着"的边界，不是一个审美选择。
   改小会把合法设计挡掉，改大会先 OOM 再报错（那时已经救不回来了）。

   ★三条实现纪律：
     ① **纯函数**：只读入参，不 try/catch 别人的代码，不做 JSON 往返（往返本身就会吃掉 16MB 内存）。
     ② 危险键与上下限**同一次遍历**报出来（上游同结构），因为第二个闸不能建立在"第一个闸已通过"的假设上 ——
        分两次走 = 两处各有一套"哪些键算危险"的判断。
     ③ 命中即记录但**不中断遍历**（除了节点数超限），一次把问题全报出来；但最多收 `MAX_REPORTED` 条，
        免得一份恶意输入把错误数组也撑爆。
   ============================================================ */

import { KERNEL_DANGEROUS_KEYS, KERNEL_LIMITS } from "./DesignKernelSchema.mjs";

/** 一次扫描最多报多少条（错的是输入，不是我们的耐心；但错误数组也不许无限长）。 */
export const KERNEL_MAX_REPORTED = 20;

/**
 * 扫一棵命令 / 文档树，返回护栏违例。
 * @param {unknown} value
 * @param {{maxReported?:number}} [options]
 * @returns {{ok:boolean, violations:Array<{code:string, where:string, message:string}>}}
 */
export function scanKernelLimits(value, options = {}) {
  const maxReported = Number.isFinite(options.maxReported) ? options.maxReported : KERNEL_MAX_REPORTED;
  const violations = [];
  const push = (code, where, message) => {
    if (violations.length < maxReported) violations.push({ code, where, message });
  };
  let nodes = 0;
  // 用"当前路径上的祖先集合"判环：兄弟之间重复引用同一个对象是合法的（JSON 里不会出现，但 JS 入参可能）。
  const ancestors = new Set();
  const walk = (node, where, depth) => {
    nodes += 1;
    if (nodes > KERNEL_LIMITS.maximumNodes) {
      push("limit.nodes", where, `值的个数超过上限 ${KERNEL_LIMITS.maximumNodes}`);
      return;
    }
    if (depth > KERNEL_LIMITS.maximumDepth) {
      push("limit.depth", where, `嵌套深度超过上限 ${KERNEL_LIMITS.maximumDepth}`);
      return;
    }
    if (typeof node === "number" && !Number.isFinite(node)) {
      push("number.nonfinite", where, `数字必须是有限值，实得 ${String(node)}`);
      return;
    }
    if (typeof node === "string" && node.length > KERNEL_LIMITS.maximumStringLength) {
      push("limit.string", where, `字符串长度超过上限 ${KERNEL_LIMITS.maximumStringLength}`);
      return;
    }
    if (typeof node !== "object" || node === null) return;
    if (ancestors.has(node)) {
      push("object.cycle", where, "出现了环（对象引用了自己的祖先）");
      return;
    }
    ancestors.add(node);
    if (Array.isArray(node)) {
      if (node.length > KERNEL_LIMITS.maximumCollectionLength) {
        push("limit.array", where, `数组长度超过上限 ${KERNEL_LIMITS.maximumCollectionLength}`);
      }
      node.forEach((child, index) => walk(child, `${where}/${index}`, depth + 1));
    } else {
      for (const key of Object.keys(node)) {
        if (KERNEL_DANGEROUS_KEYS.has(key)) {
          push("object.dangerous_key", `${where}/${key}`, `键 ${key} 不在允许范围内（原型污染防护）`);
        }
        walk(node[key], `${where}/${key}`, depth + 1);
      }
    }
    ancestors.delete(node);
  };
  walk(value, "", 0);
  return { ok: violations.length === 0, violations };
}

/** 违例 → R01 同款字符串（`[CODE] where: 中文说明`），调用方只展示，不 parse。 */
export function kernelViolationMessages(violations) {
  return (Array.isArray(violations) ? violations : [])
    .map((item) => `[${item.code}] ${item.where || "value"}: ${item.message}`);
}

/**
 * 一批命令的条数闸（单独一个函数：它不遍历内容，`applyCommands` 要在**做任何拷贝之前**先问它）。
 * @returns {{ok:boolean, code:string|null, message:string|null}}
 */
export function checkKernelCommandCount(commands) {
  if (!Array.isArray(commands) || commands.length === 0) {
    return { ok: false, code: "commands.count", message: `一次至少给 1 条命令（实得 ${Array.isArray(commands) ? commands.length : typeof commands}）` };
  }
  if (commands.length > KERNEL_LIMITS.maximumCommands) {
    return { ok: false, code: "commands.count", message: `一次最多 ${KERNEL_LIMITS.maximumCommands} 条命令（实得 ${commands.length}）` };
  }
  return { ok: true, code: null, message: null };
}

/** 文档里被锁定的组件 id（锁在**组件自己身上**，不是另一张 lockedLayerIds 清单）。 */
export function lockedComponentIds(design) {
  const components = Array.isArray(design?.components) ? design.components : [];
  return components.filter((component) => component?.locked === true).map((component) => String(component.id));
}
