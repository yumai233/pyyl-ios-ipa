/* ============================================================
   FX-1616 · 前景图「一键抠图」的纯像素算法（浏览器 + Node 共用）
   ------------------------------------------------------------
   站长 2026-11-26：上传前景图后给一个「一键抠图」，**纯 canvas**（阈值 + 羽化）；
   手机系统相册的抠图没有 Web API，所以这里只是浏览器算法，不假装是系统能力。

   做法：
     ① 取四角不透明像素的平均色当背景；四角差异太大 / 已经全透明 ⇒ 拒绝，不硬抠；
     ② 与背景色距离 ≤ threshold ⇒ alpha=0；
     ③ threshold..feather 之间按距离线性降 alpha（边缘羽化）；
     ④ 可选 1px alpha 均值平滑（只动 alpha，不动颜色）。
   返回新数组（不改入参）；失败返回 {ok:false, reason}，调用方保持原图。
   ============================================================ */

const clamp = (n, min, max) => Math.max(min, Math.min(max, n));

/**
 * @param {Uint8ClampedArray|Uint8Array|number[]} input RGBA
 * @param {number} width
 * @param {number} height
 * @param {{threshold?:number, feather?:number, smooth?:boolean}} [options]
 * @returns {{ok:true, rgba:Uint8ClampedArray, background:[number,number,number], removed:number, kept:number}
 *          |{ok:false, reason:string}}
 */
export function cutoutBackground(input, width, height, options = {}) {
  const w = Math.round(Number(width) || 0);
  const h = Math.round(Number(height) || 0);
  if (!(w > 0) || !(h > 0)) return { ok: false, reason: "尺寸不合法" };
  if (!input || input.length !== w * h * 4) return { ok: false, reason: "像素数据长度不对" };
  const threshold = clamp(Number(options.threshold) || 26, 0, 255);
  const feather = Math.max(threshold + 1, clamp(Number(options.feather) || 74, 1, 255));
  const d = new Uint8ClampedArray(input);

  const corners = [[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1]];
  const samples = [];
  for (const [x, y] of corners) {
    const i = (y * w + x) * 4;
    if (d[i + 3] < 8) continue;
    samples.push([d[i], d[i + 1], d[i + 2]]);
  }
  if (!samples.length) return { ok: false, reason: "四角已经是透明的，不需要抠图" };
  const bg = samples.reduce((acc, s) => [acc[0] + s[0], acc[1] + s[1], acc[2] + s[2]], [0, 0, 0])
    .map((v) => v / samples.length);
  const spread = Math.max(...samples.map((s) => Math.hypot(s[0] - bg[0], s[1] - bg[1], s[2] - bg[2])));
  if (spread > 48) return { ok: false, reason: "背景不是单一颜色，算法抠不干净" };

  let removed = 0;
  let kept = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 8) { removed += 1; continue; }
    const dist = Math.hypot(d[i] - bg[0], d[i + 1] - bg[1], d[i + 2] - bg[2]);
    if (dist <= threshold) {
      d[i + 3] = 0;
      removed += 1;
    } else if (dist < feather) {
      d[i + 3] = Math.round(d[i + 3] * ((dist - threshold) / (feather - threshold)));
      kept += 1;
    } else {
      kept += 1;
    }
  }

  if (options.smooth !== false && w > 2 && h > 2) {
    const alpha = new Uint8ClampedArray(w * h);
    for (let p = 0; p < w * h; p += 1) alpha[p] = d[p * 4 + 3];
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        let sum = 0;
        let n = 0;
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            const xx = x + dx;
            const yy = y + dy;
            if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
            sum += alpha[yy * w + xx];
            n += 1;
          }
        }
        d[(y * w + x) * 4 + 3] = Math.round(sum / Math.max(1, n));
      }
    }
  }

  return { ok: true, rgba: d, background: bg.map((v) => Math.round(v)), removed, kept };
}
