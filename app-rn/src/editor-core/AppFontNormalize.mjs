/**
 * AppFontNormalize.mjs — FX-2665：App 编译入口的动态文字字库口径（纯函数，Node 可直测）。
 *
 * 站长 2026-12-20：「当前这个编辑器，未来我希望它在安装之后能够跟预览器上面完全一致，
 * 因为经常都会出现安装之后时间、星期、步数那些字体变得特别特别小。」
 *
 * 两种情况预览按默认字体（Archivo）原字号画、旧编译却让固件退回内置小字模 df_01/02/03：
 *  ① 完整编辑器在官方模板上新加的时间/日期/星期/步数等动态文字默认 fontSource:"template"、
 *     无 officialFont / fontId / fontFamily；有源模板时 withFontIds 的 fallbackToCustom=false，
 *     于是 fontId=null ⇒ 表上退回内置小字模；
 *  ② 官方字模种类不匹配（如给星期层选了数字字模）：引擎预览按无官方字模退回默认字，
 *     编译却丢掉引用后同样退回内置小字模。
 * App 编译入口统一把这两类改成 fontSource:"custom"（去掉无效 officialFont），让引擎按
 * 设计字号现栅格随包位图字库，预览与表上同字号同字形。
 * ⚠ 只改 App 编译副本，不动网页 / 模板的 withFontIds 默认口径（FX-1180 / FX-1192 契约）。
 */
import {officialKindFor} from '../../../src/watchfaces/editor/DesignFontExport.mjs';

/* FX-2677：电量**数字层**也要按自定义字体现栅格（站长：电池的字体不正确）。
   以前整个 battery 被排除：导入/源稿上的电量数字层 fontSource 仍是 template/open，
   withFontIds 给 fontId=null ⇒ 表上退回内置 df_02 小字模。电量**图标层**（iconOnly）
   仍不碰（12 帧图标/静态图标由电池专用链路带来），只在上面统一跳过 iconOnly。 */
const DYNAMIC_TEXT_TYPES = new Set(['time', 'number', 'heartRate', 'date', 'battery']);

export function normalizeAppTemplateDefaultFonts(design) {
  if (!design || typeof design !== 'object') return design;
  const fixList = (list) => {
    if (!Array.isArray(list)) return;
    for (const component of list) {
      if (!component || typeof component !== 'object') continue;
      if (component.binding?.iconOnly === true) continue;
      if (!DYNAMIC_TEXT_TYPES.has(String(component.type || ''))) continue;
      const style = component.style && typeof component.style === 'object' ? component.style : null;
      if (!style) continue;
      const official = style.officialFont && typeof style.officialFont === 'object' ? style.officialFont : null;
      if (official && String(official.id || '').trim()) {
        const need = officialKindFor(component);
        if (!need || String(official.kind || '') !== need) {
          const {officialFont: _dropOfficial, ...rest} = style;
          component.style = {...rest, fontSource: 'custom'};
        }
        continue;
      }
      if (String(style.fontId || '').trim() || String(style.fontFamily || '').trim()) continue;
      const source = String(style.fontSource || '').trim();
      if (source === 'custom') continue;
      if (source === 'template' || source === '' || source === 'open') {
        component.style = {...style, fontSource: 'custom'};
      }
    }
  };
  fixList(design.components);
  fixList(design.modeOverrides?.aod?.components);
  fixList(design.aod?.components);
  return design;
}
