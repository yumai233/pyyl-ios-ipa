/* SafeClone —— 老 Android System WebView / 老浏览器没有 structuredClone 时的统一深拷贝。
   2026-12-26：真机编译报 `structuredClone is not defined`（第 8 步 84%），
   根因是老 WebView 缺这个 API，AOD 合并 applyModeOverrides 直接调用它。
   所有编辑器/编译模块都走这里，不允许再直接裸调 structuredClone。 */

function clonePlain(value, seen) {
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return seen.get(value);
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof RegExp) {
    const out = new RegExp(value.source, value.flags);
    out.lastIndex = value.lastIndex;
    return out;
  }
  if (typeof ArrayBuffer === "function" && value instanceof ArrayBuffer) return value.slice(0);
  if (typeof ArrayBuffer === "function" && ArrayBuffer.isView && ArrayBuffer.isView(value)) {
    if (typeof value.slice === "function") return value.slice(0);
    return new value.constructor(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
  }
  if (Array.isArray(value)) {
    const out = new Array(value.length);
    seen.set(value, out);
    for (let i = 0; i < value.length; i += 1) out[i] = clonePlain(value[i], seen);
    return out;
  }
  if (typeof Map === "function" && value instanceof Map) {
    const out = new Map();
    seen.set(value, out);
    for (const [key, item] of value) out.set(clonePlain(key, seen), clonePlain(item, seen));
    return out;
  }
  if (typeof Set === "function" && value instanceof Set) {
    const out = new Set();
    seen.set(value, out);
    for (const item of value) out.add(clonePlain(item, seen));
    return out;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const out = {};
  seen.set(value, out);
  for (const key of Object.keys(value)) out[key] = clonePlain(value[key], seen);
  return out;
}

/**
 * 深拷贝一份 design/命令值。优先用浏览器原生 structuredClone，缺失或失败时走纯 JS 兜底。
 * @param {*} value
 * @returns {*}
 */
export function cloneDeep(value) {
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value);
    } catch {
      /* 含函数等不可结构化克隆的值时退回纯 JS 拷贝 */
    }
  }
  return clonePlain(value, new Map());
}