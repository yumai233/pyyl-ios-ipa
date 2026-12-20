/* ============================================================
   MaskFrame.mjs —— 「黑底白字」蒙版字模的像素换算（FX-1968）
   ------------------------------------------------------------
   官方导入的蒙版字模有两套像素形态（真实归档实测）：
     · 透明底 + 白/灰笔画（时间 group-09 / 月份 group-06）；
     · **不透明黑底 + 白笔画**（步数 group-13 / 心率 group-10 / 日号 group-07）。
   第二类如果直接贴图再按 alpha 染色，黑色背景也是不透明 ⇒ 整块白方块。
   这里把亮度当 alpha（黑=透明、白=不透明），再把 RGB 替换成目标颜色。

   纯函数（只吃 Uint8ClampedArray）⇒ Node 里可逐像素钉住，不依赖 canvas。
   ============================================================ */

/**
 * FX-2012：边框是不是大部分「不透明且接近黑」——日期这类黑底蒙版的角可能半透明，
 * 只看四角会漏判；边框一圈仍是黑底，用它兜底。
 */
function hasDarkOpaqueBorder(rgba, width, height) {
  if (!rgba || !(width > 1) || !(height > 1)) return false;
  let dark = 0;
  let total = 0;
  const at = (x, y) => {
    const o = ((y * width) + x) * 4;
    total += 1;
    if (rgba[o + 3] > 200 && rgba[o] + rgba[o + 1] + rgba[o + 2] < 90) dark += 1;
  };
  for (let x = 0; x < width; x += 1) { at(x, 0); at(x, height - 1); }
  for (let y = 1; y < height - 1; y += 1) { at(0, y); at(width - 1, y); }
  return total > 0 && dark / total >= 0.5;
}

/** 角上是不是「不透明且接近黑」——判断这帧是不是黑底蒙版。 */
export function hasDarkOpaqueCorner(rgba, width, height) {
  if (!rgba || !(width > 0) || !(height > 0) || rgba.length < 4) return false;
  const points = [
    0,
    ((width - 1) * 4),
    (((height - 1) * width) * 4),
    ((((height - 1) * width) + (width - 1)) * 4),
  ];
  let dark = 0;
  for (const offset of points) {
    const a = rgba[offset + 3];
    const sum = rgba[offset] + rgba[offset + 1] + rgba[offset + 2];
    if (a > 200 && sum < 90) dark += 1;
  }
  return dark >= 3;
}

/**
 * 把蒙版就地换成「亮度 = alpha、颜色 = color」。
 * 不依赖“黑底检测”：透明底 + 白/灰笔画也安全（透明像素亮度为 0 ⇒ alpha 0）。
 * 之前只在四角实心黑时执行，日期数字（黑底但边缘半透明）漏判 ⇒ 整块白方块。
 * @param {Uint8ClampedArray} rgba 就地修改
 * @param {number} width
 * @param {number} height
 * @param {{r:number,g:number,b:number}} color
 * @returns {boolean} 是否真的改过
 */
export function keyMaskLuminance(rgba, width, height, color) {
  if (!rgba || !(width > 0) || !(height > 0)) return false;
  /* FX-2012（站长 2026-12-06）：官方归档里还有第三种字模 —— **透明底 + 黑笔画**
     （步数/心率/日号实测都是这种）。它已经被上成黑色，不是「黑底白字蒙版」；
     再按亮度当 alpha 会把黑笔画整段抹成透明（表现就是“加了字但画布上没有数字”）。
     只有确实是黑底（角或边框大部分不透明黑）才走亮度键；透明底先看笔画亮度：
     白/灰笔画可以键，黑/深灰笔画保持原 alpha，让正常染色路径去改色。 */
  const darkBackground = hasDarkOpaqueCorner(rgba, width, height) || hasDarkOpaqueBorder(rgba, width, height);
  if (!darkBackground) {
    let opaque = 0;
    let lumSum = 0;
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i + 3] <= 40) continue;
      lumSum += (rgba[i] * 299 + rgba[i + 1] * 587 + rgba[i + 2] * 114) / 1000;
      opaque += 1;
      if (opaque >= 4000) break;
    }
    /* FX-2662（星期预览像素化/发虚）：透明底字模的轮廓**本来就写在 alpha 通道里**。
       以前只把「平均亮度 < 100」的透明底帧放行（当已上色），而真实官方星期字模是
       **中灰 104 不透明笔画 + 透明底**（FOCUS 390 实测 group-17/18 avgLum≈104）——
       刚好越过阈值被当黑底蒙版按亮度转 alpha ⇒ 笔画 alpha 只剩 105/255、抗锯齿像素
       alpha 1–2 直接被抹成 0，预览里的「周六」就糊成像素块/半透明鬼影。
       透明底帧只有**真正白/近白笔画**才继续走亮度键（结果与 alpha 形状等价）；
       其余（灰/深灰/黑笔画）保留原 alpha，由正常染色路径（source-in）改色 ——
       与 CorosLink 直接贴源 PNG 的形状逐像素一致。全透明空白帧维持旧返回值 true。 */
    if (opaque > 0 && lumSum / opaque < 240) return false;
  }
  const r = Math.max(0, Math.min(255, Math.round(Number(color?.r) || 0)));
  const g = Math.max(0, Math.min(255, Math.round(Number(color?.g) || 0)));
  const b = Math.max(0, Math.min(255, Math.round(Number(color?.b) || 0)));
  for (let i = 0; i < rgba.length; i += 4) {
    const alpha = rgba[i + 3];
    const lum = (rgba[i] * 299 + rgba[i + 1] * 587 + rgba[i + 2] * 114) / 1000;
    rgba[i] = r;
    rgba[i + 1] = g;
    rgba[i + 2] = b;
    rgba[i + 3] = Math.round(lum * (alpha / 255));
  }
  return true;
}
