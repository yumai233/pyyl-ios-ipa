/**
 * SafeArea.mjs — 简易编辑器「安全区」几何统一入口。
 *
 * 实现位于 `SimpleHit.mjs`（多个生产 Babel 手势回归把 SimpleHit 当无依赖模块单独 eval，
 * 因此不能在那里引入相对 import）；这里统一 re-export，供 WizardScreen 画参考线、
 * 根回归与其它调用方使用唯一一份 CorosLink 0.1.76（MIT）`watchfaceSafeAreaBounds` 公式。
 */
export {
  DEFAULT_SAFE_AREA_INSET_PERCENT,
  watchfaceSafeAreaBounds,
} from './SimpleHit.mjs';