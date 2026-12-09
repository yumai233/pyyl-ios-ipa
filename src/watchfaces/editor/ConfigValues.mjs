/* ============================================================
   FX-195：config 值语义解析（`{x,y}` / `{x0,y0,x1,y1[,flags]}` / 弧线）
   ------------------------------------------------------------
   为什么要单独抽成一个**浏览器也能加载**的模块：
   这些解析器原本只写在 `watchfaces/EditorPack.mjs`（服务端模块，**不在静态白名单里**），
   于是前端要解析就得自己抄一份。实测就抄出事了：
     · `hexColorOf(...)` —— 前端调了一个**全项目从未定义**的名字，点选任何带字色的元素
       都抛 ReferenceError，属性面板渲染中断 → 表现为"点一下闪一下、什么都拖不动"；
     · `parseConfigRect(...)` —— 同类：只有服务端有，前端调用即崩（中文引用开关）。
   抽到这里 + 挂到 `/editor-core/` 白名单之后，前后端**共用同一份实现**，
   再也不会出现"一端有、另一端忘了抄"。

   ⚠ 形状约定（踩过坑）：`align` 一律是**数组**。
   编辑器里 `el.rect.align` 全程按数组用（`.length` / `.join("|")`），
   若换成返回字符串的版本，会在 `align.join is not a function` 上炸掉。
   ============================================================ */

/** `{x,y}` → 左上角坐标；非法返回 null */
export function parseConfigPos(raw) {
  const m = /^\{\s*(-?\d+)\s*,\s*(-?\d+)\s*\}$/.exec(String(raw ?? "").trim());
  return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
}

/** `{x0,y0,x1,y1[,flags]}` → 矩形（x1/y1 是**边界**，不是宽高）；非法返回 null。`align` 为数组。 */
export function parseConfigRect(raw) {
  const m = /^\{\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*(?:,\s*([^}]*?)\s*)?\}$/.exec(String(raw ?? "").trim());
  if (!m) return null;
  return {
    x0: Number(m[1]), y0: Number(m[2]), x1: Number(m[3]), y1: Number(m[4]),
    align: (m[5] || "").split(/[|,\s]+/).map((s) => s.trim()).filter(Boolean),
  };
}

/** 弧线 `{cx,cy,rx,ry,start,end,width,enabled}`（FX-71c 实测形状） */
export function parseConfigArc(raw) {
  const m = /^\{\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*\}$/.exec(String(raw ?? "").trim());
  if (!m) return null;
  const n = m.slice(1).map(Number);
  return { cx: n[0], cy: n[1], rx: n[2], ry: n[3], start: n[4], end: n[5], width: n[6], enabled: n[7] };
}
