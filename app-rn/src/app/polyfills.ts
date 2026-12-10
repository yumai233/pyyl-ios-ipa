/**
 * polyfills.js — Hermes 缺的原生对象，在这里一次补齐（必须在任何业务模块之前 import）。
 *
 * 2026-12-09 真机：完整编辑器/草稿打开报 `Property 'structuredClone' doesn't exist`。
 * 内核（DesignKernel/EditorHistory）和我们自己的 snapshot 都用它，Hermes 没有。
 */
type Cloneable = unknown;

function clonePlain(value: Cloneable): Cloneable {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (Array.isArray(value)) return value.map(item => clonePlain(item));
  if (value instanceof Map) {
    const out = new Map();
    for (const [key, item] of value) out.set(key, clonePlain(item));
    return out;
  }
  if (value instanceof Set) {
    const out = new Set();
    for (const item of value) out.add(clonePlain(item));
    return out;
  }
  const proto = Object.getPrototypeOf(value);
  /* 只克隆普通对象；类实例保留引用（内核只克隆 design JSON）。 */
  if (proto !== Object.prototype && proto !== null) return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>)) {
    out[key] = clonePlain((value as Record<string, unknown>)[key]);
  }
  return out;
}

const g = global as unknown as {structuredClone?: (value: Cloneable) => Cloneable};

if (typeof g.structuredClone !== 'function') {
  g.structuredClone = (value: Cloneable) => clonePlain(value);
}

/* FX-2165：底栏取样不再需要 Buffer（改用 raw 像素数组，避免 PNG 解码依赖 zlib）。 */
